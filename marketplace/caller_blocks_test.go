package marketplace

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strconv"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/QuantumNous/new-api/common"
)

func decodeCallerBlockData(t *testing.T, w *httptest.ResponseRecorder, out any) {
	t.Helper()
	var envelope struct {
		Success bool            `json:"success"`
		Data    json.RawMessage `json:"data"`
	}
	require.NoError(t, common.Unmarshal(w.Body.Bytes(), &envelope))
	require.True(t, envelope.Success)
	require.NoError(t, common.Unmarshal(envelope.Data, out))
}

func TestSellerCallerBlocksAPI(t *testing.T) {
	f := newSellerAPIFixture(t)
	listing := Listing{
		SellerID:         f.sellerID,
		ChannelID:        1,
		Vendor:           SeedVendorDeepSeek,
		Models:           []string{"deepseek-flash"},
		MultiplierMilli:  100,
		ConcurrencyLimit: 5,
		Status:           ListingLive,
		KeyFingerprint:   uniqueTestKey("fp-caller-block-listing"),
		Version:          1,
	}
	require.NoError(t, f.db.Create(&listing).Error)

	base := "/api/marketplace/seller/listings/" + strconv.FormatInt(listing.ID, 10) + "/caller-blocks"

	w := f.do(t, http.MethodGet, base, nil, int(f.sellerID))
	require.Equal(t, http.StatusOK, w.Code)
	var empty struct {
		Blocks []ListingCallerBlock `json:"blocks"`
	}
	decodeCallerBlockData(t, w, &empty)
	assert.Empty(t, empty.Blocks)

	// Invalid codes and notes are rejected before any row is written.
	w = f.do(t, http.MethodPost, base, map[string]any{"buyer_code": "zzzzzzzz"}, int(f.sellerID))
	assert.Equal(t, http.StatusBadRequest, w.Code)
	w = f.do(t, http.MethodPost, base, map[string]any{"buyer_code": "abcd"}, int(f.sellerID))
	assert.Equal(t, http.StatusBadRequest, w.Code)
	w = f.do(t, http.MethodDelete, base+"/zzzzzzzz", nil, int(f.sellerID))
	assert.Equal(t, http.StatusBadRequest, w.Code)

	w = f.do(t, http.MethodPost, base, map[string]any{"buyer_code": "A1B2C3D4", "note": "noisy"}, int(f.sellerID))
	require.Equal(t, http.StatusOK, w.Code)
	var created ListingCallerBlock
	decodeCallerBlockData(t, w, &created)
	assert.Equal(t, "a1b2c3d4", created.BuyerCode)
	assert.Equal(t, listing.ID, created.ListingID)
	assert.Equal(t, "noisy", created.Note)

	// Re-adding the same code updates the note idempotently.
	w = f.do(t, http.MethodPost, base, map[string]any{"buyer_code": "a1b2c3d4", "note": "updated"}, int(f.sellerID))
	require.Equal(t, http.StatusOK, w.Code)
	var rows []ListingCallerBlock
	require.NoError(t, f.db.Where("listing_id = ?", listing.ID).Find(&rows).Error)
	require.Len(t, rows, 1)
	assert.Equal(t, "updated", rows[0].Note)

	w = f.do(t, http.MethodGet, base, nil, int(f.sellerID))
	require.Equal(t, http.StatusOK, w.Code)
	var listed struct {
		Blocks []ListingCallerBlock `json:"blocks"`
	}
	decodeCallerBlockData(t, w, &listed)
	require.Len(t, listed.Blocks, 1)
	assert.Equal(t, "a1b2c3d4", listed.Blocks[0].BuyerCode)

	// Another account cannot see this listing's blocklist (404, no existence leak).
	w = f.do(t, http.MethodGet, base, nil, int(f.stranger))
	assert.Equal(t, http.StatusNotFound, w.Code)

	w = f.do(t, http.MethodDelete, base+"/deadbeef", nil, int(f.sellerID))
	assert.Equal(t, http.StatusNotFound, w.Code)
	w = f.do(t, http.MethodDelete, base+"/a1b2c3d4", nil, int(f.sellerID))
	require.Equal(t, http.StatusOK, w.Code)

	w = f.do(t, http.MethodGet, base, nil, int(f.sellerID))
	require.Equal(t, http.StatusOK, w.Code)
	decodeCallerBlockData(t, w, &empty)
	assert.Empty(t, empty.Blocks)
}

func TestSelectSkipsCallerBlockedListing(t *testing.T) {
	db := newTestDB(t)
	migrateAll(t, db)
	preserveAnonSecret(t)
	SetAnonSecret("caller-block-selector-test")

	cheap := addSelectorListing(t, db, "fp-caller-cheap", func(l *Listing) { l.MultiplierMilli = 100 })
	fallback := addSelectorListing(t, db, "fp-caller-fallback", func(l *Listing) { l.MultiplierMilli = 300 })

	const buyerID int64 = 20001
	code, err := AnonBuyerCode(cheap.SellerID, buyerID)
	require.NoError(t, err)
	require.NoError(t, db.Create(&ListingCallerBlock{
		ListingID: cheap.ID,
		SellerID:  cheap.SellerID,
		BuyerCode: code,
		CreatedAt: time.Now(),
	}).Error)

	now := time.Date(2026, 10, 23, 12, 0, 0, 0, time.UTC)

	// The blocked buyer falls through to another live listing from the same seller.
	s := NewSelector()
	got, err := s.Select(db, SelectInput{Model: "deepseek-flash", Now: now, BuyerID: buyerID})
	require.NoError(t, err)
	assert.Equal(t, fallback.ID, got.ID)
	s.Slots.Release(got.ID)

	// A different buyer still sees the cheaper listing.
	other := NewSelector()
	got, err = other.Select(db, SelectInput{Model: "deepseek-flash", Now: now, BuyerID: 20002})
	require.NoError(t, err)
	assert.Equal(t, cheap.ID, got.ID)
	other.Slots.Release(got.ID)

	// A buyer-scoped filter is disabled without a buyer identity.
	anon := NewSelector()
	got, err = anon.Select(db, SelectInput{Model: "deepseek-flash", Now: now})
	require.NoError(t, err)
	assert.Equal(t, cheap.ID, got.ID)
	anon.Slots.Release(got.ID)
}
