package marketplace

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func TestPlazaModelsListAndFiltering(t *testing.T) {
	gin.SetMode(gin.TestMode)
	db := newTestDB(t)
	migrateAll(t, db)
	require.NoError(t, SeedPrices(db))
	cal, err := LoadCalendar(db)
	require.NoError(t, err)

	relayStateMu.Lock()
	oldDB, oldCal := relayDB, defaultCalendar
	relayDB, defaultCalendar = db, cal
	relayStateMu.Unlock()
	t.Cleanup(func() {
		relayStateMu.Lock()
		relayDB, defaultCalendar = oldDB, oldCal
		relayStateMu.Unlock()
	})

	// The price book is the plaza's only price source, so the listable model
	// needs a covering price; an unpriced model is hidden.
	require.NoError(t, db.Create(&PriceBook{
		Model: "plaza-model-1", Vendor: "deepseek", Tier: TierFlat, Version: 1,
		InputMicroPerMTok: 1_000_000, OutputMicroPerMTok: 4_000_000,
		CacheReadMicroPerMTok: 20_000, CacheWriteMicroPerMTok: 0,
		EffectiveAt: time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC),
	}).Error)

	// Add test models to mp_models
	m1 := ModelPool{Name: "plaza-model-1", OriginVendor: "deepseek", Status: PoolStatusActive, EnablePlaza: true,
		Capabilities: `["text","reasoning","tools"]`}
	m2 := ModelPool{Name: "plaza-model-2", OriginVendor: "deepseek", Status: PoolStatusActive, EnablePlaza: false}
	m3 := ModelPool{Name: "plaza-model-retired", OriginVendor: "deepseek", Status: PoolStatusRetired, EnablePlaza: true}
	require.NoError(t, db.Create(&m1).Error)
	require.NoError(t, db.Create(&m2).Error)
	require.NoError(t, db.Create(&m3).Error)
	m4 := ModelPool{Name: "plaza-model-nochan", OriginVendor: "deepseek", Status: PoolStatusActive, EnablePlaza: true}
	m5 := ModelPool{Name: "plaza-model-mponly", OriginVendor: "deepseek", Status: PoolStatusActive, EnablePlaza: true}
	require.NoError(t, db.Create(&m4).Error)
	require.NoError(t, db.Create(&m5).Error)

	// Native channel 1 serves plaza-model-1; seller channel 2 (mp:) serves
	// plaza-model-mponly; disabled native channel 3 serves plaza-model-nochan.
	require.NoError(t, db.Exec("CREATE TABLE IF NOT EXISTS channels (id INTEGER PRIMARY KEY, name TEXT, status INTEGER)").Error)
	require.NoError(t, db.Exec("CREATE TABLE IF NOT EXISTS abilities (\"group\" TEXT, model TEXT, channel_id INTEGER, enabled NUMERIC)").Error)
	require.NoError(t, db.Exec("INSERT INTO channels (id, name, status) VALUES (1, 'native', 1), (2, 'mp:seller:1', 1), (3, 'dead', 2)").Error)
	require.NoError(t, db.Exec("INSERT INTO abilities (\"group\", model, channel_id, enabled) VALUES ('default', 'plaza-model-1', 1, 1), ('default', 'plaza-model-mponly', 2, 1), ('default', 'plaza-model-nochan', 3, 1)").Error)

	engine := gin.New()
	RegisterPlazaRoutes(engine.Group("/api/marketplace"))

	req := httptest.NewRequest(http.MethodGet, "/api/marketplace/plaza/models", nil)
	rec := httptest.NewRecorder()
	engine.ServeHTTP(rec, req)

	require.Equal(t, http.StatusOK, rec.Code)
	var resp struct {
		Success bool `json:"success"`
		Data    struct {
			Items []PlazaModel `json:"items"`
		} `json:"data"`
	}
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &resp))
	require.True(t, resp.Success)

	// Check items
	found1 := false
	found2 := false
	found3 := false
	for _, it := range resp.Data.Items {
		if it.Model == "plaza-model-1" {
			found1 = true
			assert.True(t, it.EnablePlaza)
			assert.Equal(t, []string{"text", "reasoning", "tools"}, it.Capabilities,
				"plaza models expose their capability tags")
			// Base price equals the flat price book (multiplier 1).
			require.NotNil(t, it.BasePrices)
			assert.EqualValues(t, 1_000_000, it.BasePrices.InputMicroPerMTok)
			assert.EqualValues(t, 4_000_000, it.BasePrices.OutputMicroPerMTok)
		}
		if it.Model == "plaza-model-2" {
			found2 = true
		}
		if it.Model == "plaza-model-retired" {
			found3 = true
		}
	}
	assert.True(t, found1, "active plaza model must be listed")
	assert.False(t, found2, "plaza model with enable_plaza=false must not be listed")
	assert.False(t, found3, "retired model must not be listed")
	for _, it := range resp.Data.Items {
		assert.NotEqual(t, "plaza-model-nochan", it.Model, "model whose only native channel is disabled must not be listed")
		assert.NotEqual(t, "plaza-model-mponly", it.Model, "model served only by seller channels must not be listed")
	}

	// Also test IsPlazaModel helper
	assert.True(t, IsPlazaModel(db, "plaza-model-1"))
	assert.False(t, IsPlazaModel(db, "plaza-model-2"))
	assert.False(t, IsPlazaModel(db, "plaza-model-retired"))
	assert.False(t, IsPlazaModel(db, "non-existent"))
}

func TestPlazaModelsListPerCallPrice(t *testing.T) {
	gin.SetMode(gin.TestMode)
	db := newTestDB(t)
	migrateAll(t, db)
	cal, err := LoadCalendar(db)
	require.NoError(t, err)

	relayStateMu.Lock()
	oldDB, oldCal := relayDB, defaultCalendar
	relayDB, defaultCalendar = db, cal
	relayStateMu.Unlock()
	t.Cleanup(func() {
		relayStateMu.Lock()
		relayDB, defaultCalendar = oldDB, oldCal
		relayStateMu.Unlock()
	})

	// A token-priced model keeps the old price book path.
	require.NoError(t, db.Create(&PriceBook{
		Model: "plaza-token", Vendor: "deepseek", Tier: TierFlat, Version: 1,
		InputMicroPerMTok: 1_000_000, OutputMicroPerMTok: 4_000_000,
		CacheReadMicroPerMTok: 20_000, CacheWriteMicroPerMTok: 0,
		EffectiveAt: time.Now().Add(-time.Minute),
	}).Error)

	rows := []ModelPool{
		{Name: "plaza-token", OriginVendor: "deepseek", Status: PoolStatusActive, EnablePlaza: true,
			Capabilities: `["text"]`},
		// 2.00 元 × 1.5x = 3.00 元/次.
		{Name: "plaza-percall-exact", OriginVendor: "aliyun-bailian", Status: PoolStatusActive, EnablePlaza: true,
			PerCallPriceMicro: 2_000_000, PlazaMultiplierMilli: 1500, Capabilities: `["image"]`},
		// 0.333333 元 × 1.5x = 0.4999995 元/次, rounded up once to 500_000 微元.
		{Name: "plaza-percall-round", OriginVendor: "aliyun-bailian", Status: PoolStatusActive, EnablePlaza: true,
			PerCallPriceMicro: 333_333, PlazaMultiplierMilli: 1500, Capabilities: `["image"]`},
		{Name: "plaza-percall-off", OriginVendor: "aliyun-bailian", Status: PoolStatusActive, EnablePlaza: false,
			PerCallPriceMicro: 2_000_000, Capabilities: `["image"]`},
		{Name: "plaza-percall-unserved", OriginVendor: "aliyun-bailian", Status: PoolStatusActive, EnablePlaza: true,
			PerCallPriceMicro: 2_000_000, Capabilities: `["image"]`},
		{Name: "plaza-percall-mponly", OriginVendor: "aliyun-bailian", Status: PoolStatusActive, EnablePlaza: true,
			PerCallPriceMicro: 2_000_000, Capabilities: `["image"]`},
		{Name: "plaza-percall-retired", OriginVendor: "aliyun-bailian", Status: PoolStatusRetired, EnablePlaza: true,
			PerCallPriceMicro: 2_000_000, Capabilities: `["image"]`},
		{Name: "plaza-unpriced", OriginVendor: "deepseek", Status: PoolStatusActive, EnablePlaza: true,
			Capabilities: `["text"]`},
	}
	for i := range rows {
		require.NoError(t, db.Create(&rows[i]).Error)
	}

	// Native channel 1 serves everything except the seller-only, unserved and
	// retired rows; seller channel 2 (mp:) only serves plaza-percall-mponly.
	require.NoError(t, db.Exec("CREATE TABLE IF NOT EXISTS channels (id INTEGER PRIMARY KEY, name TEXT, status INTEGER)").Error)
	require.NoError(t, db.Exec("CREATE TABLE IF NOT EXISTS abilities (\"group\" TEXT, model TEXT, channel_id INTEGER, enabled NUMERIC)").Error)
	require.NoError(t, db.Exec("INSERT INTO channels (id, name, status) VALUES (1, 'native', 1), (2, 'mp:seller:1', 1)").Error)
	require.NoError(t, db.Exec(`INSERT INTO abilities ("group", model, channel_id, enabled) VALUES
		('default', 'plaza-token', 1, 1),
		('default', 'plaza-percall-exact', 1, 1),
		('default', 'plaza-percall-round', 1, 1),
		('default', 'plaza-percall-off', 1, 1),
		('default', 'plaza-percall-retired', 1, 1),
		('default', 'plaza-unpriced', 1, 1),
		('default', 'plaza-percall-mponly', 2, 1)`).Error)

	engine := gin.New()
	RegisterPlazaRoutes(engine.Group("/api/marketplace"))

	req := httptest.NewRequest(http.MethodGet, "/api/marketplace/plaza/models", nil)
	rec := httptest.NewRecorder()
	engine.ServeHTTP(rec, req)

	require.Equal(t, http.StatusOK, rec.Code)
	var resp struct {
		Success bool `json:"success"`
		Data    struct {
			Items []map[string]any `json:"items"`
		} `json:"data"`
	}
	require.NoError(t, json.Unmarshal(rec.Body.Bytes(), &resp))
	require.True(t, resp.Success)

	byModel := make(map[string]map[string]any, len(resp.Data.Items))
	for _, item := range resp.Data.Items {
		name, ok := item["model"].(string)
		require.True(t, ok)
		byModel[name] = item
	}
	assert.Len(t, byModel, 3, "only priced, enabled, served models are listed: %v", resp.Data.Items)

	// Per-call model: per_call_price_micro carries the plaza multiplier, prices
	// is the zero object and base_prices is omitted.
	perCall := byModel["plaza-percall-exact"]
	require.NotNil(t, perCall)
	assert.EqualValues(t, 3_000_000, apiNum(t, perCall, "per_call_price_micro"))
	assert.Equal(t, "aliyun-bailian", perCall["vendor"])
	assert.Equal(t, []any{"image"}, perCall["capabilities"])
	prices, ok := perCall["prices"].(map[string]any)
	require.True(t, ok, "prices must be present as an object")
	assert.EqualValues(t, 0, apiNum(t, prices, "input_micro_per_mtok"))
	assert.EqualValues(t, 0, apiNum(t, prices, "output_micro_per_mtok"))
	assert.EqualValues(t, 0, apiNum(t, prices, "cache_read_micro_per_mtok"))
	assert.EqualValues(t, 0, apiNum(t, prices, "cache_write_micro_per_mtok"))
	_, hasBase := perCall["base_prices"]
	assert.False(t, hasBase, "per-call models have no token base price")

	// 333_333 × 1.5x = 499_999.5 微元, rounded up once to 500_000.
	round := byModel["plaza-percall-round"]
	require.NotNil(t, round)
	assert.EqualValues(t, 500_000, apiNum(t, round, "per_call_price_micro"))

	// Token model regression: token prices stay unchanged and per_call_price_micro
	// is not emitted.
	token := byModel["plaza-token"]
	require.NotNil(t, token)
	_, hasPerCall := token["per_call_price_micro"]
	assert.False(t, hasPerCall, "token models must omit per_call_price_micro")
	tokenPrices, ok := token["prices"].(map[string]any)
	require.True(t, ok)
	assert.EqualValues(t, 1_000_000, apiNum(t, tokenPrices, "input_micro_per_mtok"))
	assert.EqualValues(t, 4_000_000, apiNum(t, tokenPrices, "output_micro_per_mtok"))
	base, hasBase := token["base_prices"]
	require.True(t, hasBase, "token models keep base_prices")
	basePrices, ok := base.(map[string]any)
	require.True(t, ok)
	assert.EqualValues(t, 1_000_000, apiNum(t, basePrices, "input_micro_per_mtok"))

	for _, excluded := range []string{
		"plaza-percall-off",      // enable_plaza=false
		"plaza-percall-unserved", // no enabled platform channel
		"plaza-percall-mponly",   // only served by a marketplace seller channel
		"plaza-percall-retired",  // retired
		"plaza-unpriced",         // neither per-call nor token price
	} {
		assert.NotContains(t, byModel, excluded)
	}

	// The listed per-call price matches the ModelPrice the plaza ratio sync
	// writes for the same model (2.00 元 × 1.5x = 3.00 元/次).
	ratioSet, ok, err := plazaRatiosFor(db, cal, rows[1], time.Now())
	require.NoError(t, err)
	require.True(t, ok)
	assert.True(t, ratioSet.PerCall)
	assert.InDelta(t, 3.0, ratioSet.ModelPrice, 1e-9)
}
