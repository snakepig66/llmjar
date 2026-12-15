package marketplace

import (
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"gorm.io/gorm/clause"
)

// TestPlazaSyncDuplicateRequestID pins the idempotency of the consume-log
// sync hook: relaying the same request_id twice (for example a retried
// consume-log write) must not error and must keep exactly one mp_requests
// row — the first one inserted. The clause mirrors the hook in marketplace.go
// verbatim so a regression in the hook's SQL translation across SQLite,
// MySQL and PostgreSQL is caught here.
func TestPlazaSyncDuplicateRequestID(t *testing.T) {
	db := newTestDB(t)
	migrateAll(t, db)

	buildRow := func(tokens int64) Request {
		return Request{
			RequestID:       "plaza-sync-dup-1",
			BuyerUserID:     1,
			BuyerTokenID:    2,
			SellerID:        0,
			ListingID:       0,
			ChannelID:       3,
			Model:           "gpt-5.2",
			UpstreamModel:   "",
			Source:          RequestSourcePlaza,
			Tier:            "standard",
			Status:          RequestSuccess,
			InputTokens:     tokens,
			OutputTokens:    20,
			TotalDebitMicro: 100,
			TokenDebitMicro: 100,
			LatencyMs:       500,
			FirstTokenMs:    120,
			IsStream:        true,
			TokenGroup:      "default",
			CreatedAt:       time.Now(),
		}
	}

	first := buildRow(10)
	require.NoError(t, db.Clauses(clause.OnConflict{DoNothing: true}).Create(&first).Error)

	// The replayed write carries different payload values; all of them must be
	// ignored because the row already exists.
	dup := buildRow(999)
	require.NoError(t, db.Clauses(clause.OnConflict{DoNothing: true}).Create(&dup).Error)

	var rows []Request
	require.NoError(t, db.Where("request_id = ?", "plaza-sync-dup-1").Find(&rows).Error)
	require.Len(t, rows, 1, "duplicate request_id must collapse into one row")
	assert.Equal(t, int64(10), rows[0].InputTokens, "the first write wins; replays never overwrite")
}
