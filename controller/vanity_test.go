package controller

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/QuantumNous/new-api/marketplace"
	"github.com/QuantumNous/new-api/middleware"
	"github.com/QuantumNous/new-api/model"

	"github.com/gin-gonic/gin"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// Vanity numbers (渠道靓号) tests.
//
// Contracts asserted here:
//   - pattern detection classifies repdigit, straight, palindrome, ABAB,
//     repeated, round and plain numbers
//   - the configuration validates codes, names, patterns, min length and price,
//     requires one priced tier when enabled and audits the change
//   - the quote prices a number for the caller without writing, reports
//     availability and never invents a price for an unpriced pattern
//   - buying debits SC once (ledger ref vanity:<number>), reserves the number
//     globally, refuses a second buyer, refuses an unpriced number, refuses a
//     listing the caller does not own and a listing that already carries one,
//     and returns the remaining balance
//   - the showcase lists bought numbers bound to a listing only
//
// The harness reuses the SC environment (buyers, SC accounts and the option
// map) and adds the marketplace listing plus vanity tables.

func setupVanityTestEnv(t *testing.T) *scTestEnv {
	t.Helper()
	env := setupSCTestEnv(t, "sqlite", "")
	require.NoError(t, model.DB.AutoMigrate(&marketplace.Listing{}, &model.VanityNumber{}))
	return env
}

func vanityRouter(env *scTestEnv) *gin.Engine {
	gin.SetMode(gin.TestMode)
	router := gin.New()
	api := router.Group("/api")
	userRoute := api.Group("/user", middleware.UserAuth())
	userRoute.GET("/vanity/quote", GetVanityQuote)
	userRoute.GET("/vanity", GetVanityNumbers)
	userRoute.POST("/vanity/purchase", PurchaseVanity)
	userRoute.GET("/vanity/showcase", GetVanityShowcase)
	root := api.Group("/growth", middleware.RootAuth())
	root.GET("/vanity-config", GetVanityConfig)
	root.PUT("/vanity-config", UpdateVanityConfig)
	return router
}

func vanityConfigBody(t *testing.T, config model.VanityConfig) string {
	t.Helper()
	return scBody(t, config)
}

func vanityPurchase(t *testing.T, router *gin.Engine, token, body string) *httptest.ResponseRecorder {
	t.Helper()
	return adSlotsRequest(router, http.MethodPost, "/api/user/vanity/purchase", token, body)
}

func TestVanityPatternDetection(t *testing.T) {
	cases := map[string]string{
		"8888":       model.VanityPatternRepdigit,
		"111111":     model.VanityPatternRepdigit,
		"4567":       model.VanityPatternStraight,
		"7890":       model.VanityPatternStraight,
		"9876":       model.VanityPatternStraight,
		"1221":       model.VanityPatternPalindrome,
		"1313":       model.VanityPatternABAB,
		"123123":     model.VanityPatternRepeated,
		"12341234":   model.VanityPatternRepeated,
		"8800":       model.VanityPatternRound,
		"20261234":   model.VanityPatternPlain,
		"5555":       model.VanityPatternRepdigit,
		"456456":     model.VanityPatternRepeated,
		"2000200020": model.VanityPatternPlain,
	}
	for number, want := range cases {
		assert.Equal(t, want, model.DetectVanityPattern(number), number)
	}
}

func TestVanityConfigValidationAndPurchase(t *testing.T) {
	env := setupVanityTestEnv(t)
	root := vanityRouter(env)

	// Disabled by default: nothing is for sale and buying is refused.
	adSlotsDecodeSuccess[model.VanityConfig](t,
		adSlotsRequest(root, http.MethodGet, "/api/growth/vanity-config", env.rootToken, ""))
	adSlotsExpectError(t, vanityPurchase(t, root, env.buyerToken, scBody(t, map[string]any{"number": "8888"})),
		http.StatusBadRequest, "This number is not for sale")

	valid := model.VanityConfig{
		Enabled: true,
		Tiers: []model.VanityTier{
			{Code: "legend", Name: "五位数靓号", Patterns: []string{model.VanityPatternRepdigit}, MinLen: 4, PriceSC: 500},
			{Code: "nice", Name: "顺子靓号", Patterns: []string{model.VanityPatternStraight, model.VanityPatternABAB}, MinLen: 4, PriceSC: 120},
		},
	}
	saved := adSlotsDecodeSuccess[model.VanityConfig](t,
		adSlotsRequest(root, http.MethodPut, "/api/growth/vanity-config", env.rootToken, vanityConfigBody(t, valid)))
	require.True(t, saved.Enabled)
	require.Len(t, saved.Tiers, 2)

	invalid := []struct {
		name    string
		body    string
		message string
	}{
		{"malformed json", `{"enabled":`, "Invalid vanity config payload"},
		{"null body", `null`, "Invalid vanity config payload"},
		{"too many tiers", vanityConfigBody(t, model.VanityConfig{Enabled: false, Tiers: tooManyVanityTiers()}), "tiers must contain at most 12 entries"},
		{"enabled without priced tier", vanityConfigBody(t, model.VanityConfig{Enabled: true, Tiers: []model.VanityTier{
			{Code: "free", Name: "免费", Patterns: []string{model.VanityPatternRound}, MinLen: 4, PriceSC: 0},
		}}), "at least one tier must be priced when vanity numbers are enabled"},
		{"unknown pattern", vanityConfigBody(t, model.VanityConfig{Enabled: false, Tiers: []model.VanityTier{
			{Code: "x", Name: "X", Patterns: []string{"lucky"}, MinLen: 4, PriceSC: 10},
		}}), "tier pattern at index 1 must be a known pattern"},
		{"duplicate pattern", vanityConfigBody(t, model.VanityConfig{Enabled: false, Tiers: []model.VanityTier{
			{Code: "a", Name: "A", Patterns: []string{model.VanityPatternRound}, MinLen: 4, PriceSC: 10},
			{Code: "b", Name: "B", Patterns: []string{model.VanityPatternRound}, MinLen: 4, PriceSC: 20},
		}}), "tier pattern at index 2 is already priced by another tier"},
		{"duplicate code", vanityConfigBody(t, model.VanityConfig{Enabled: false, Tiers: []model.VanityTier{
			{Code: "dup", Name: "A", Patterns: []string{model.VanityPatternRound}, MinLen: 4, PriceSC: 10},
			{Code: "DUP", Name: "B", Patterns: []string{model.VanityPatternPlain}, MinLen: 4, PriceSC: 20},
		}}), "tier code at index 2 is duplicated"},
		{"short min_len", vanityConfigBody(t, model.VanityConfig{Enabled: false, Tiers: []model.VanityTier{
			{Code: "a", Name: "A", Patterns: []string{model.VanityPatternRound}, MinLen: 2, PriceSC: 10},
		}}), "tier min_len at index 1 must be between 4 and 12"},
		{"negative price", vanityConfigBody(t, model.VanityConfig{Enabled: false, Tiers: []model.VanityTier{
			{Code: "a", Name: "A", Patterns: []string{model.VanityPatternRound}, MinLen: 4, PriceSC: -1},
		}}), "tier price_sc at index 1 must be between 0 and 1000000000000"},
	}
	for _, tc := range invalid {
		t.Run("invalid "+tc.name, func(t *testing.T) {
			adSlotsExpectError(t, adSlotsRequest(root, http.MethodPut, "/api/growth/vanity-config", env.rootToken, tc.body),
				http.StatusBadRequest, tc.message)
		})
	}
	// A rejected payload keeps the saved configuration.
	current := adSlotsDecodeSuccess[model.VanityConfig](t,
		adSlotsRequest(root, http.MethodGet, "/api/growth/vanity-config", env.rootToken, ""))
	require.Len(t, current.Tiers, 2)
	audits := growthAudits(t, "growth.vanity.config")
	require.Len(t, audits, 1)
	assert.Equal(t, "2", adSlotsAuditParam(t, audits[0].Other.Op.Params, "tiers"))

	// Quoting prices a repdigit and reports an unpriced pattern.
	quote := adSlotsDecodeSuccess[model.VanityQuote](t,
		adSlotsRequest(root, http.MethodGet, "/api/user/vanity/quote?number=8888", env.buyerToken, ""))
	assert.Equal(t, model.VanityPatternRepdigit, quote.Pattern)
	assert.Equal(t, "legend", quote.TierCode)
	assert.Equal(t, int64(500), quote.PriceSC)
	assert.True(t, quote.ForSale)

	unpriced := adSlotsDecodeSuccess[model.VanityQuote](t,
		adSlotsRequest(root, http.MethodGet, "/api/user/vanity/quote?number=8800", env.buyerToken, ""))
	assert.Equal(t, model.VanityPatternRound, unpriced.Pattern)
	assert.False(t, unpriced.ForSale)
	assert.Zero(t, unpriced.PriceSC)
	adSlotsExpectError(t, adSlotsRequest(root, http.MethodGet, "/api/user/vanity/quote?number=12ab", env.buyerToken, ""),
		http.StatusBadRequest, "number must contain digits only")
	adSlotsExpectError(t, adSlotsRequest(root, http.MethodGet, "/api/user/vanity/quote?number=123", env.buyerToken, ""),
		http.StatusBadRequest, "number must be 4 to 12 digits")

	// Buying reserves the number, debits SC once and reports the balance.
	scSetBalance(t, env.buyerID, 600)
	bought := adSlotsDecodeSuccess[struct {
		Number  model.VanityNumber `json:"number"`
		Balance int64              `json:"balance"`
	}](t, vanityPurchase(t, root, env.buyerToken, scBody(t, map[string]any{"number": "8888"})))
	assert.Equal(t, "8888", bought.Number.Number)
	assert.Equal(t, int64(100), bought.Balance)
	assert.Zero(t, bought.Number.ListingId)
	assert.Equal(t, 1, len(scLedgerRows(t, env.buyerID)))
	assert.Equal(t, model.SCReasonVanityPurchase, scLedgerRows(t, env.buyerID)[0].Reason)
	assert.Equal(t, "vanity:8888", scLedgerRows(t, env.buyerID)[0].Ref)

	owned := adSlotsDecodeSuccess[struct {
		Numbers []model.VanityNumber `json:"numbers"`
	}](t, adSlotsRequest(root, http.MethodGet, "/api/user/vanity", env.buyerToken, ""))
	require.Len(t, owned.Numbers, 1)
	assert.Equal(t, "8888", owned.Numbers[0].Number)

	// A second buyer cannot take the same number, and an unpriced number is not
	// for sale at all.
	scSetBalance(t, env.otherID, 600)
	adSlotsExpectError(t, vanityPurchase(t, root, env.otherToken, scBody(t, map[string]any{"number": "8888"})),
		http.StatusConflict, "This vanity number is already taken")
	adSlotsExpectError(t, vanityPurchase(t, root, env.otherToken, scBody(t, map[string]any{"number": "8800"})),
		http.StatusBadRequest, "This number is not for sale")

	// An insufficient balance is refused and reserves nothing.
	scSetBalance(t, env.otherID, 10)
	adSlotsExpectError(t, vanityPurchase(t, root, env.otherToken, scBody(t, map[string]any{"number": "7777"})),
		http.StatusPaymentRequired, "Insufficient SC balance")
	var taken int64
	require.NoError(t, model.DB.Model(&model.VanityNumber{}).Where("number = ?", "7777").Count(&taken).Error)
	assert.Zero(t, taken)

	// A number can be bound to one of the buyer's own listings only.
	listing := createVanityListing(t, env.buyerID)
	scSetBalance(t, env.buyerID, 600)
	bound := adSlotsDecodeSuccess[struct {
		Number  model.VanityNumber `json:"number"`
		Balance int64              `json:"balance"`
	}](t, vanityPurchase(t, root, env.buyerToken, scBody(t, map[string]any{"number": "4567", "listing_id": listing.ID})))
	assert.Equal(t, listing.ID, bound.Number.ListingId)
	assert.Equal(t, "nice", bound.Number.TierCode)

	foreign := createVanityListing(t, env.otherID)
	scSetBalance(t, env.buyerID, 600)
	adSlotsExpectError(t, vanityPurchase(t, root, env.buyerToken, scBody(t, map[string]any{"number": "1313", "listing_id": foreign.ID})),
		http.StatusBadRequest, "Listing does not belong to the caller")
	adSlotsExpectError(t, vanityPurchase(t, root, env.buyerToken, scBody(t, map[string]any{"number": "7890", "listing_id": listing.ID})),
		http.StatusBadRequest, "The listing already has a vanity number")

	// The showcase lists only numbers bound to a channel.
	showcase := adSlotsDecodeSuccess[struct {
		Numbers []model.VanityNumber `json:"numbers"`
	}](t, adSlotsRequest(root, http.MethodGet, "/api/user/vanity/showcase", env.buyerToken, ""))
	require.Len(t, showcase.Numbers, 1)
	assert.Equal(t, "4567", showcase.Numbers[0].Number)
	assert.Equal(t, listing.ID, showcase.Numbers[0].ListingId)
}

func tooManyVanityTiers() []model.VanityTier {
	tiers := make([]model.VanityTier, 0, model.VanityMaxTiers+1)
	patterns := []string{model.VanityPatternPlain, model.VanityPatternRound}
	for i := range model.VanityMaxTiers + 1 {
		tiers = append(tiers, model.VanityTier{
			Code:     fmt.Sprintf("t%d", i),
			Name:     fmt.Sprintf("T%d", i),
			Patterns: []string{patterns[0]},
			MinLen:   4,
			PriceSC:  10,
		})
	}
	return tiers
}

func createVanityListing(t *testing.T, sellerID int64) marketplace.Listing {
	t.Helper()
	listing := marketplace.Listing{
		SellerID:         sellerID,
		ChannelID:        sellerID + 1000,
		Vendor:           "openai",
		Models:           []string{"gpt-4o-mini"},
		MultiplierMilli:  1000,
		ConcurrencyLimit: 1,
		Status:           marketplace.ListingLive,
		KeyFingerprint:   fmt.Sprintf("fp-vanity-%d-%s", sellerID, strings.Repeat("a", 8)),
	}
	require.NoError(t, model.DB.Create(&listing).Error)
	return listing
}
