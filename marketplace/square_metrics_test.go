package marketplace

// square_metrics_test.go — 广场可靠性指标聚合的单测：窗口分桶、状态色、
// 延迟/缓存命中/TPS 推导、以及无样本时返回 -1（前端隐藏）。

import (
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"gorm.io/gorm"
)

func insertRequest(t *testing.T, db *gorm.DB, model string, listingID int64, status string, at time.Time, latencyMs, input, output, cacheRead int64) {
	t.Helper()
	rec := Request{
		RequestID:       uniqueTestKey("req-" + model + "-" + at.Format("150405.000000000")),
		BuyerUserID:     1,
		BuyerTokenID:    1,
		SellerID:        9,
		ListingID:       listingID,
		Model:           model,
		Tier:            TierFlat,
		Status:          status,
		LatencyMs:       latencyMs,
		InputTokens:     input,
		OutputTokens:    output,
		CacheReadTokens: cacheRead,
		CreatedAt:       at,
	}
	require.NoError(t, db.Create(&rec).Error)
}

func TestSquareMetrics(t *testing.T) {
	db := newListingTestDB(t)

	now := time.Now()
	// model-a: 3 requests in the last hour (2 ok, 1 fail), one older success
	// inside 24h, one success 3 days ago. Latency 100/200/300 → avg 200.
	insertRequest(t, db, "model-a", 1, "success", now.Add(-10*time.Minute), 100, 100, 20, 50)
	insertRequest(t, db, "model-a", 1, "success", now.Add(-20*time.Minute), 200, 100, 20, 50)
	insertRequest(t, db, "model-a", 1, "failed", now.Add(-30*time.Minute), 300, 0, 0, 0)
	insertRequest(t, db, "model-a", 1, "success", now.Add(-2*time.Hour), 200, 100, 20, 50)
	insertRequest(t, db, "model-a", 1, "success", now.Add(-72*time.Hour), 0, 100, 20, 0)
	// model-b: only one failure in 24h.
	insertRequest(t, db, "model-b", 2, "failed", now.Add(-5*time.Minute), 0, 0, 0, 0)

	metrics, err := loadSquareModelMetrics(db, now)
	require.NoError(t, err)

	a := metrics["model-a"]
	require.NotNil(t, a)
	assert.Equal(t, int64(666), a.SuccessRate1hMilli, "2/3 in the last hour")
	assert.Equal(t, int64(750), a.SuccessRate24hMilli, "3/4 in 24h")
	assert.Equal(t, int64(800), a.SuccessRate7dMilli, "4/5 in 7d")
	assert.Equal(t, int64(4), a.Requests24h)
	assert.Equal(t, int64(200), a.LatencyMs, "avg of the three measured 24h rows")
	// TPS matches new-api's completion_tokens / use_time over successful rows:
	// 24h successes are 20+20+20 tokens in 100+200+200 ms → 60 tokens/s ×1000.
	assert.Equal(t, int64(120000), a.TpsPermille)
	// cache read 150 / (input 300 + cache 150) → 333.
	assert.Equal(t, int64(333), a.CacheHitPermille)
	assert.Equal(t, SquareStatusOffline, a.Status, "80% success falls below the 90% degraded floor")
	require.NotNil(t, a.LastSuccessAt)

	b := metrics["model-b"]
	require.NotNil(t, b)
	assert.Equal(t, int64(0), b.SuccessRate1hMilli)
	assert.Equal(t, int64(0), b.SuccessRate24hMilli)
	assert.Equal(t, SquareStatusOffline, b.Status)
	assert.Nil(t, b.LastSuccessAt)
}

func TestSquareMetricsEmptyBucketsAreMinusOne(t *testing.T) {
	db := newListingTestDB(t)
	now := time.Now()
	// A request 8 days old is outside every window: no metrics row at all.
	insertRequest(t, db, "model-old", 1, "success", now.Add(-8*24*time.Hour), 100, 10, 10, 0)
	metrics, err := loadSquareModelMetrics(db, now)
	require.NoError(t, err)
	assert.Nil(t, metrics["model-old"], "outside the 7d window means no entry, not a fake zero")
	assert.Equal(t, int64(-1), rateMilli(0, 0))
}

func TestSquareChannelMetrics(t *testing.T) {
	db := newListingTestDB(t)
	now := time.Now()

	listing, err := CreateListing(db, CreateListingInput{
		SellerID:        10023,
		VendorID:        SeedVendorDeepSeek,
		APIKey:          uniqueTestKey("sk-metrics-channel"),
		Models:          []string{"deepseek-flash"},
		MultiplierMilli: 500,
	})
	require.NoError(t, err)

	insertRequest(t, db, "deepseek-flash", listing.ID, "success", now.Add(-10*time.Minute), 120, 10, 5, 0)
	insertRequest(t, db, "deepseek-flash", listing.ID, "failed", now.Add(-20*time.Minute), 0, 0, 0, 0)

	metrics, err := loadSquareChannelMetrics(db, "deepseek-flash", now)
	require.NoError(t, err)
	m := metrics[SeedVendorDeepSeek]
	require.NotNil(t, m)
	assert.Equal(t, int64(500), m.SuccessRate24hMilli)
	assert.Equal(t, int64(2), m.Requests24h)
	assert.Equal(t, int64(120), m.LatencyMs)
	assert.Equal(t, SquareStatusOffline, m.Status, "50% success is offline")
	assert.NotNil(t, m.LastSuccessAt)
}

func TestSquareMetricsTPSMatchesNewAPIRowRules(t *testing.T) {
	db := newListingTestDB(t)
	now := time.Now()

	// Same rule as new-api: completion_tokens / use_time, only when both are
	// positive and the request succeeded. The aggregate is duration-weighted:
	// (100+20) tokens / (1s+1s) = 60 tokens/s.
	insertRequest(t, db, "tps-model", 1, "success", now.Add(-10*time.Minute), 1000, 10, 100, 0)
	insertRequest(t, db, "tps-model", 1, "success", now.Add(-20*time.Minute), 1000, 10, 20, 0)
	// Must not inflate the numerator: success with output but no measured time.
	insertRequest(t, db, "tps-model", 1, "success", now.Add(-30*time.Minute), 0, 10, 100, 0)
	// Must not dilute the denominator: success with no generated output.
	insertRequest(t, db, "tps-model", 1, "success", now.Add(-40*time.Minute), 10_000, 10, 0, 0)
	// Failed requests never contribute, even if an upstream reported tokens.
	insertRequest(t, db, "tps-model", 1, "failed", now.Add(-50*time.Minute), 100_000, 10, 10_000, 0)

	metrics, err := loadSquareModelMetrics(db, now)
	require.NoError(t, err)
	require.NotNil(t, metrics["tps-model"])
	assert.Equal(t, int64(60_000), metrics["tps-model"].TpsPermille)
}
