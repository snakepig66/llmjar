package marketplace

import (
	"net/http"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func TestSellerModelsEndpoint(t *testing.T) {
	f := newSellerAPIFixture(t)
	listing, err := CreateListing(f.db, CreateListingInput{
		SellerID:        f.sellerID,
		VendorID:        SeedVendorDeepSeek,
		APIKey:          uniqueTestKey("sk-models-endpoint"),
		Models:          []string{"deepseek-flash", "deepseek-v4-pro"},
		MultiplierMilli: 400,
	})
	require.NoError(t, err)

	w := f.do(t, http.MethodGet, "/api/marketplace/seller/listings/"+itoa(listing.ID)+"/models", nil, int(f.sellerID))
	require.Equal(t, http.StatusOK, w.Code)
	data, ok := decodeSellerBody(t, w)["data"].(map[string]any)
	require.True(t, ok)
	items, ok := data["items"].([]any)
	require.True(t, ok)
	require.Len(t, items, 2)
	row := items[0].(map[string]any)
	assert.EqualValues(t, MultiplierOfficialMinMilli, row["multiplier_min_milli"])
	assert.EqualValues(t, MultiplierAbsoluteMaxMilli, row["multiplier_max_milli"])
	official, ok := row["official_prices"].(map[string]any)
	require.True(t, ok)
	assert.NotEmpty(t, official)
	buyer, ok := row["buyer_prices"].(map[string]any)
	require.True(t, ok)
	assert.NotEmpty(t, buyer)
	assert.EqualValues(t, PlatformFeePercent, data["platform_fee_percent"])
}

func TestSellerMultiplierBoundsEndpoint(t *testing.T) {
	f := newSellerAPIFixture(t)
	w := f.do(t, http.MethodGet, "/api/marketplace/seller/multiplier-bounds", nil, int(f.sellerID))
	require.Equal(t, http.StatusOK, w.Code)
	data, ok := decodeSellerBody(t, w)["data"].(map[string]any)
	require.True(t, ok)
	assert.EqualValues(t, MultiplierAbsoluteMinMilli, data["absolute_min_milli"])
	assert.EqualValues(t, MultiplierAbsoluteMaxMilli, data["absolute_max_milli"])
	kinds, ok := data["kinds"].(map[string]any)
	require.True(t, ok)
	official, ok := kinds[ChannelKindOfficial].(map[string]any)
	require.True(t, ok)
	assert.EqualValues(t, MultiplierOfficialMinMilli, official["min_milli"])
}

func TestSellerModelStateEndpoints(t *testing.T) {
	f := newSellerAPIFixture(t)
	listing, err := CreateListing(f.db, CreateListingInput{
		SellerID:        f.sellerID,
		VendorID:        SeedVendorDeepSeek,
		APIKey:          uniqueTestKey("sk-model-state-api"),
		Models:          []string{"deepseek-flash", "deepseek-v4-pro"},
		MultiplierMilli: 600,
	})
	require.NoError(t, err)
	base := "/api/marketplace/seller/listings/" + itoa(listing.ID)

	// A decrease is immediate.
	w := f.do(t, http.MethodPut, base+"/models/deepseek-flash",
		map[string]any{"multiplier_milli": 500}, int(f.sellerID))
	require.Equal(t, http.StatusOK, w.Code)

	// An increase is staged.
	w = f.do(t, http.MethodPut, base+"/models/deepseek-flash",
		map[string]any{"multiplier_milli": 600}, int(f.sellerID))
	require.Equal(t, http.StatusOK, w.Code)
	row := decodeSellerBody(t, w)["data"].(map[string]any)
	assert.EqualValues(t, 500, row["multiplier_milli"])
	assert.EqualValues(t, 600, row["pending_multiplier_milli"])

	// A second increase while one is pending is a 409 with per-row detail.
	w = f.do(t, http.MethodPut, base+"/models/deepseek-flash",
		map[string]any{"multiplier_milli": 700}, int(f.sellerID))
	require.Equal(t, http.StatusConflict, w.Code)

	// Batch over both models: one is disabled (no price change) and the other
	// is re-enabled in the same call.
	w = f.do(t, http.MethodPut, base+"/models",
		map[string]any{"models": []string{"deepseek-v4-pro"}, "enabled": false}, int(f.sellerID))
	require.Equal(t, http.StatusOK, w.Code)
}

func TestSellerBatchModelsEndpoint(t *testing.T) {
	f := newSellerAPIFixture(t)
	first, err := CreateListing(f.db, CreateListingInput{
		SellerID:        f.sellerID,
		VendorID:        SeedVendorDeepSeek,
		APIKey:          uniqueTestKey("sk-batch-a"),
		Models:          []string{"deepseek-flash"},
		MultiplierMilli: 400,
	})
	require.NoError(t, err)
	second, err := CreateListing(f.db, CreateListingInput{
		SellerID:        f.sellerID,
		VendorID:        SeedVendorDeepSeek,
		APIKey:          uniqueTestKey("sk-batch-b"),
		Models:          []string{"deepseek-flash"},
		MultiplierMilli: 400,
	})
	require.NoError(t, err)

	w := f.do(t, http.MethodPost, "/api/marketplace/seller/listings/batch-models", map[string]any{
		"listing_ids":      []int64{first.ID, second.ID},
		"multiplier_milli": 500,
	}, int(f.sellerID))
	require.Equal(t, http.StatusOK, w.Code)

	// An increase on top of the staged one is rejected for the whole batch.
	w = f.do(t, http.MethodPost, "/api/marketplace/seller/listings/batch-models", map[string]any{
		"listing_ids":      []int64{first.ID, second.ID},
		"multiplier_milli": 600,
	}, int(f.sellerID))
	require.Equal(t, http.StatusConflict, w.Code)
	body := decodeSellerBody(t, w)
	items, ok := body["items"].([]any)
	require.True(t, ok)
	assert.Len(t, items, 2)
}

func TestCreateListingRejectsBelowKindFloor(t *testing.T) {
	f := newSellerAPIFixture(t)
	_, err := CreateListing(f.db, CreateListingInput{
		SellerID:        f.sellerID,
		VendorID:        SeedVendorDeepSeek,
		APIKey:          uniqueTestKey("sk-below-floor"),
		Models:          []string{"deepseek-flash"},
		MultiplierMilli: MultiplierOfficialMinMilli - 1,
	})
	require.Error(t, err)
}

// TestPerCallImageModelSellableAndListing proves the seller catalogue and
// listing validation accept a model that only has PerCallPriceMicro (no token
// price book row), while token models still require an effective official
// price.
func TestPerCallImageModelSellableAndListing(t *testing.T) {
	f := newSellerAPIFixture(t)
	seedPerCallImageModel(t, f.db, "gpt-image-sell", SeedVendorDeepSeek, 2_000_000)

	mp, ok := sellableModelPrice(f.db, "gpt-image-sell", time.Now())
	require.True(t, ok, "a per-call model is sellable without a token price book")
	assert.Equal(t, int64(2_000_000), mp.PerCallPriceMicro)

	pool := sellablePoolModels(f.db, time.Now())
	var found *poolModelView
	for i := range pool {
		if pool[i].Model == "gpt-image-sell" {
			found = &pool[i]
			break
		}
	}
	require.NotNil(t, found, "the per-call model must be in the seller catalogue")
	assert.EqualValues(t, 2_000_000, found.PerCallPriceMicro)
	assert.Zero(t, found.Price.InputMicroPerMTok, "no token price book row exists")

	// Token models without an effective official price are still refused.
	require.NoError(t, f.db.Create(&ModelPool{
		Name: "token-unpriced", OriginVendor: SeedVendorDeepSeek,
		Capabilities: `["text"]`, Aliases: `[]`, Status: PoolStatusActive,
	}).Error)
	_, ok = sellableModelPrice(f.db, "token-unpriced", time.Now())
	assert.False(t, ok)
	_, err := CreateListing(f.db, CreateListingInput{
		SellerID:        f.sellerID,
		VendorID:        SeedVendorDeepSeek,
		APIKey:          uniqueTestKey("sk-token-unpriced"),
		Models:          []string{"token-unpriced"},
		MultiplierMilli: 400,
	})
	require.Error(t, err)
	assert.Contains(t, err.Error(), "not a priced platform model")

	listing, err := CreateListing(f.db, CreateListingInput{
		SellerID:        f.sellerID,
		VendorID:        SeedVendorDeepSeek,
		APIKey:          uniqueTestKey("sk-percall-create"),
		Models:          []string{"gpt-image-sell"},
		MultiplierMilli: 400,
	})
	require.NoError(t, err)
	assert.Contains(t, listing.Models, "gpt-image-sell")
}

// TestPerCallAudioModelSellableAndListing proves the shared seller catalogue
// and listing validation accept a per-call audio model (capabilities ["audio"],
// PerCallPriceMicro set, no token price book row), which is the sellable path
// the OpenAI-adaptor audio relay relies on.
func TestPerCallAudioModelSellableAndListing(t *testing.T) {
	f := newSellerAPIFixture(t)
	seedPerCallAudioModel(t, f.db, "gpt-audio-sell", SeedVendorDeepSeek, 1_500_000)

	mp, ok := sellableModelPrice(f.db, "gpt-audio-sell", time.Now())
	require.True(t, ok, "a per-call audio model is sellable without a token price book")
	assert.Equal(t, int64(1_500_000), mp.PerCallPriceMicro)

	pool := sellablePoolModels(f.db, time.Now())
	var found *poolModelView
	for i := range pool {
		if pool[i].Model == "gpt-audio-sell" {
			found = &pool[i]
			break
		}
	}
	require.NotNil(t, found, "the per-call audio model must be in the seller catalogue")
	assert.EqualValues(t, 1_500_000, found.PerCallPriceMicro)

	listing, err := CreateListing(f.db, CreateListingInput{
		SellerID:        f.sellerID,
		VendorID:        SeedVendorDeepSeek,
		APIKey:          uniqueTestKey("sk-percall-audio-create"),
		Models:          []string{"gpt-audio-sell"},
		MultiplierMilli: 400,
	})
	require.NoError(t, err)
	assert.Contains(t, listing.Models, "gpt-audio-sell")
}

// TestSellerModelsPerCallPricePreviewAndCap proves the per-call price preview
// uses the same single-rounding Quote the image relay settles with (per-model
// multiplier × channel coefficient, round up once), that effective_multiplier
// is the factor the buyer price cap compares, and that edit/batch paths
// reprice per-call rows.
func TestSellerModelsPerCallPricePreviewAndCap(t *testing.T) {
	f := newSellerAPIFixture(t)
	const modelName = "gpt-image-preview"
	seedPerCallImageModel(t, f.db, modelName, SeedVendorDeepSeek, 2_000_000)
	// A verified, active qualification supplies the 0.5x channel coefficient.
	require.NoError(t, f.db.Create(&ChannelModel{
		ChannelSlug: SeedVendorDeepSeek, UpstreamModel: modelName, Model: modelName,
		CoefficientMilli: 500, Verified: true, FingerprintRatio: 1.0, Status: PoolStatusActive,
	}).Error)

	// Per-model multiplier override 333 (listing default 500), coefficient 500:
	// exact per-call charge = ceil(1 × 2,000,000 × 333 × 500 / 1,000,000) =
	// 333,000. Rounding the effective multiplier up first would wrongly produce
	// 334,000, so this pins the preview to the settlement formula.
	listing, err := CreateListing(f.db, CreateListingInput{
		SellerID:         f.sellerID,
		VendorID:         SeedVendorDeepSeek,
		APIKey:           uniqueTestKey("sk-percall-preview"),
		Models:           []string{modelName},
		MultiplierMilli:  500,
		ModelMultipliers: map[string]int64{modelName: 333},
	})
	require.NoError(t, err)
	require.NoError(t, f.db.Model(&Listing{}).Where("id = ?", listing.ID).Update("status", ListingLive).Error)

	w := f.do(t, http.MethodGet, "/api/marketplace/seller/listings/"+itoa(listing.ID)+"/models", nil, int(f.sellerID))
	require.Equal(t, http.StatusOK, w.Code)
	data, ok := decodeSellerBody(t, w)["data"].(map[string]any)
	require.True(t, ok)
	items, ok := data["items"].([]any)
	require.True(t, ok)
	require.Len(t, items, 1)
	row := items[0].(map[string]any)
	assert.EqualValues(t, 2_000_000, row["per_call_price_micro"])
	assert.EqualValues(t, 333_000, row["buyer_per_call_price_micro"])
	assert.EqualValues(t, 167, row["effective_multiplier_milli"], "ceil(333 × 500 / 1000) is the cap factor")
	official, ok := row["official_prices"].(map[string]any)
	require.True(t, ok)
	assert.Empty(t, official, "a per-call-only model has no token official price")
	buyer, ok := row["buyer_prices"].(map[string]any)
	require.True(t, ok)
	assert.Empty(t, buyer, "a per-call-only model has no token buyer price")

	// The key price cap compares the same effective multiplier the preview
	// reports: 166 rejects the listing, 167 admits it.
	_, err = NewSelector().Select(f.db, SelectInput{Model: modelName, MaxMultiplierMilli: 166})
	assert.ErrorIs(t, err, ErrNoListingAvailable, "the per-call listing must respect the buyer price cap")
	got, err := NewSelector().Select(f.db, SelectInput{Model: modelName, MaxMultiplierMilli: 167})
	require.NoError(t, err)
	assert.Equal(t, listing.ID, got.ID)

	// Batch edit across two listings: the decrease applies immediately; an
	// increase (first listing) is staged and does not change its preview yet.
	second, err := CreateListing(f.db, CreateListingInput{
		SellerID:        f.sellerID,
		VendorID:        SeedVendorDeepSeek,
		APIKey:          uniqueTestKey("sk-percall-preview-b"),
		Models:          []string{modelName},
		MultiplierMilli: 400,
	})
	require.NoError(t, err)
	w = f.do(t, http.MethodPost, "/api/marketplace/seller/listings/batch-models", map[string]any{
		"listing_ids":      []int64{listing.ID, second.ID},
		"models":           []string{modelName},
		"multiplier_milli": 350,
	}, int(f.sellerID))
	require.Equal(t, http.StatusOK, w.Code, w.Body.String())
	w = f.do(t, http.MethodGet, "/api/marketplace/seller/listings/"+itoa(second.ID)+"/models", nil, int(f.sellerID))
	require.Equal(t, http.StatusOK, w.Code)
	row = decodeSellerBody(t, w)["data"].(map[string]any)["items"].([]any)[0].(map[string]any)
	// 350 × 500 / 1000 = 175 effective; ceil(2,000,000 × 350 × 500 / 1,000,000) = 350,000.
	assert.EqualValues(t, 350_000, row["buyer_per_call_price_micro"])
	assert.EqualValues(t, 175, row["effective_multiplier_milli"])

	// Single-model edit to 300: 150 effective, ceil(...) = 300,000.
	w = f.do(t, http.MethodPut, "/api/marketplace/seller/listings/"+itoa(listing.ID)+"/models/"+modelName,
		map[string]any{"multiplier_milli": 300}, int(f.sellerID))
	require.Equal(t, http.StatusOK, w.Code, w.Body.String())
	w = f.do(t, http.MethodGet, "/api/marketplace/seller/listings/"+itoa(listing.ID)+"/models", nil, int(f.sellerID))
	require.Equal(t, http.StatusOK, w.Code)
	row = decodeSellerBody(t, w)["data"].(map[string]any)["items"].([]any)[0].(map[string]any)
	assert.EqualValues(t, 300_000, row["buyer_per_call_price_micro"])
	assert.EqualValues(t, 150, row["effective_multiplier_milli"])
}
