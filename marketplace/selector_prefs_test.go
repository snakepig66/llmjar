package marketplace

import (
	"math/rand"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"gorm.io/gorm"
)

// addProbe records one verify/patrol probe outcome for a listing so the
// stability ranking has evidence to work on. Rows are inserted with rising
// ids so "most recent" ordering is the insertion order.
func addProbe(t *testing.T, db *gorm.DB, listingID int64, ok bool) {
	t.Helper()
	require.NoError(t, db.Create(&Probe{ListingID: listingID, Type: ProbeTypePatrol, OK: ok, LatencyMs: 100}).Error)
}

func TestSelectKeyRoutingPrefs(t *testing.T) {
	loc := shanghaiLocation(t)
	now := time.Date(2026, 10, 23, 12, 0, 0, 0, loc)

	newSelector := func() *Selector {
		s := NewSelector()
		s.Rand = rand.New(rand.NewSource(1))
		return s
	}

	t.Run("a blocked seller never serves the key", func(t *testing.T) {
		db := newTestDB(t)
		migrateAll(t, db)
		blocked := addSelectorListing(t, db, "fp-a", func(l *Listing) {
			l.SellerID = 10
			l.MultiplierMilli = 100 // cheapest, so only the block list can skip it
		})
		other := addSelectorListing(t, db, "fp-b", func(l *Listing) {
			l.SellerID = 11
			l.MultiplierMilli = 400
		})
		s := newSelector()
		got, err := s.Select(db, SelectInput{Model: "deepseek-flash", Now: now, BlockSellerIDs: []int64{10}})
		require.NoError(t, err)
		assert.Equal(t, other.ID, got.ID, "§3.6 拉黑名单: the blocked seller's listing must be skipped")
		assert.Equal(t, 0, s.Slots.InFlight(blocked.ID), "a blocked listing takes no concurrency slot")
	})

	t.Run("blocking every seller leaves no listing", func(t *testing.T) {
		db := newTestDB(t)
		migrateAll(t, db)
		addSelectorListing(t, db, "fp-a", func(l *Listing) { l.SellerID = 10 })
		s := newSelector()
		_, err := s.Select(db, SelectInput{Model: "deepseek-flash", Now: now, BlockSellerIDs: []int64{10}})
		assert.ErrorIs(t, err, ErrNoListingAvailable)
	})

	t.Run("the block list also applies on a retry", func(t *testing.T) {
		db := newTestDB(t)
		migrateAll(t, db)
		addSelectorListing(t, db, "fp-a", func(l *Listing) { l.SellerID = 10 })
		blocked := addSelectorListing(t, db, "fp-b", func(l *Listing) {
			l.SellerID = 11
			l.MultiplierMilli = 100 // cheapest, so only the block list can skip it
		})
		s := newSelector()
		got, err := s.Select(db, SelectInput{
			Model:             "deepseek-flash",
			Now:               now,
			BlockSellerIDs:    []int64{11},
			ExcludeListingIDs: []int64{},
		})
		require.NoError(t, err)
		assert.NotEqual(t, blocked.ID, got.ID, "a retry must not fall back onto a blocked seller")
	})

	t.Run("an only-seller key never leaves its seller", func(t *testing.T) {
		db := newTestDB(t)
		migrateAll(t, db)
		addSelectorListing(t, db, "fp-a", func(l *Listing) {
			l.SellerID = 10
			l.MultiplierMilli = 100 // cheaper, but not the chosen seller
		})
		chosen := addSelectorListing(t, db, "fp-b", func(l *Listing) {
			l.SellerID = 11
			l.MultiplierMilli = 400
		})
		s := newSelector()
		got, err := s.Select(db, SelectInput{Model: "deepseek-flash", Now: now, OnlySellerID: 11})
		require.NoError(t, err)
		assert.Equal(t, chosen.ID, got.ID, "§3.6 只用某一家: price must not override the buyer's choice")
	})

	t.Run("an unavailable only-seller leaves no listing", func(t *testing.T) {
		db := newTestDB(t)
		migrateAll(t, db)
		addSelectorListing(t, db, "fp-a", func(l *Listing) { l.SellerID = 10 })
		s := newSelector()
		_, err := s.Select(db, SelectInput{Model: "deepseek-flash", Now: now, OnlySellerID: 11})
		assert.ErrorIs(t, err, ErrNoListingAvailable)
	})

	t.Run("a preferred seller wins over a cheaper one", func(t *testing.T) {
		db := newTestDB(t)
		migrateAll(t, db)
		addSelectorListing(t, db, "fp-a", func(l *Listing) {
			l.SellerID = 10
			l.MultiplierMilli = 100
		})
		preferred := addSelectorListing(t, db, "fp-b", func(l *Listing) {
			l.SellerID = 11
			l.MultiplierMilli = 400
		})
		s := newSelector()
		got, err := s.Select(db, SelectInput{Model: "deepseek-flash", Now: now, PreferSellerIDs: []int64{11}})
		require.NoError(t, err)
		assert.Equal(t, preferred.ID, got.ID, "§3.6 优选名单 outranks price")
	})

	t.Run("a preferred seller is skipped when it breaks the price cap", func(t *testing.T) {
		db := newTestDB(t)
		migrateAll(t, db)
		affordable := addSelectorListing(t, db, "fp-a", func(l *Listing) {
			l.SellerID = 10
			l.MultiplierMilli = 100
		})
		addSelectorListing(t, db, "fp-b", func(l *Listing) {
			l.SellerID = 11
			l.MultiplierMilli = 900 // over the cap
		})
		s := newSelector()
		got, err := s.Select(db, SelectInput{
			Model:              "deepseek-flash",
			Now:                now,
			PreferSellerIDs:    []int64{11},
			MaxMultiplierMilli: 500,
		})
		require.NoError(t, err)
		assert.Equal(t, affordable.ID, got.ID, "the prefer list never bypasses the price cap")
	})

	t.Run("the cheapest strategy ignores stability", func(t *testing.T) {
		db := newTestDB(t)
		migrateAll(t, db)
		cheap := addSelectorListing(t, db, "fp-a", func(l *Listing) { l.MultiplierMilli = 200 })
		stable := addSelectorListing(t, db, "fp-b", func(l *Listing) { l.MultiplierMilli = 300 })
		for range 5 {
			addProbe(t, db, cheap.ID, false)
			addProbe(t, db, stable.ID, true)
		}
		s := newSelector()
		got, err := s.Select(db, SelectInput{Model: "deepseek-flash", Now: now, Strategy: StrategyCheapest})
		require.NoError(t, err)
		assert.Equal(t, cheap.ID, got.ID)
	})

	t.Run("the stable strategy prefers the listing with better probe success", func(t *testing.T) {
		db := newTestDB(t)
		migrateAll(t, db)
		flaky := addSelectorListing(t, db, "fp-a", func(l *Listing) { l.MultiplierMilli = 200 })
		steady := addSelectorListing(t, db, "fp-b", func(l *Listing) { l.MultiplierMilli = 300 })
		for range 5 {
			addProbe(t, db, flaky.ID, false)
			addProbe(t, db, steady.ID, true)
		}
		s := newSelector()
		got, err := s.Select(db, SelectInput{Model: "deepseek-flash", Now: now, Strategy: StrategyStable})
		require.NoError(t, err)
		assert.Equal(t, steady.ID, got.ID, "§3.6 最稳: probe success rate outranks price")
	})

	t.Run("the balanced strategy stays on price across a wide gap", func(t *testing.T) {
		db := newTestDB(t)
		migrateAll(t, db)
		cheap := addSelectorListing(t, db, "fp-a", func(l *Listing) { l.MultiplierMilli = 200 })
		addSelectorListing(t, db, "fp-b", func(l *Listing) { l.MultiplierMilli = 900 })
		for range 5 {
			addProbe(t, db, cheap.ID, false)
		}
		s := newSelector()
		got, err := s.Select(db, SelectInput{Model: "deepseek-flash", Now: now, Strategy: StrategyBalanced})
		require.NoError(t, err)
		assert.Equal(t, cheap.ID, got.ID)
	})

	t.Run("the balanced strategy prefers stability within one price band", func(t *testing.T) {
		db := newTestDB(t)
		migrateAll(t, db)
		flaky := addSelectorListing(t, db, "fp-a", func(l *Listing) { l.MultiplierMilli = 200 })
		steady := addSelectorListing(t, db, "fp-b", func(l *Listing) { l.MultiplierMilli = 250 })
		for range 5 {
			addProbe(t, db, flaky.ID, false)
			addProbe(t, db, steady.ID, true)
		}
		s := newSelector()
		got, err := s.Select(db, SelectInput{Model: "deepseek-flash", Now: now, Strategy: StrategyBalanced})
		require.NoError(t, err)
		assert.Equal(t, steady.ID, got.ID, "a marginally cheaper but unreliable listing must not win under balanced")
	})

	t.Run("no strategy keeps the previous price-first ranking", func(t *testing.T) {
		db := newTestDB(t)
		migrateAll(t, db)
		cheap := addSelectorListing(t, db, "fp-a", func(l *Listing) { l.MultiplierMilli = 200 })
		addSelectorListing(t, db, "fp-b", func(l *Listing) { l.MultiplierMilli = 250 })
		for range 5 {
			addProbe(t, db, cheap.ID, false)
		}
		s := newSelector()
		got, err := s.Select(db, SelectInput{Model: "deepseek-flash", Now: now})
		require.NoError(t, err)
		assert.Equal(t, cheap.ID, got.ID, "a key with no saved strategy routes exactly as before")
	})
}
