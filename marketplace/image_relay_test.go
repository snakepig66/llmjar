package marketplace_test

// image_relay_test.go — OpenAI-compatible image generation/editing through the
// marketplace relay with per-call pricing. Every case drives the real
// middleware chain + controller.Relay + ImageHelper against a mock upstream,
// then checks the delivered-image settlement, ledger identities and buyer
// balance (the same three-way reconciliation as relay_integration_test.go).

import (
	"bytes"
	"fmt"
	"io"
	"mime/multipart"
	"net/http"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/constant"
	"github.com/QuantumNous/new-api/marketplace"
	"github.com/QuantumNous/new-api/model"
	relayconstant "github.com/QuantumNous/new-api/relay/constant"
)

const (
	itImageModel    = "gpt-image-1"
	itImageUpstream = "gpt-image-1-upstream"
	// itImageUnit is the model pool's official per-call price in 微元/次
	// (¥2.00 per image).
	itImageUnit = 2_000_000
)

// addImageModel registers the per-call image model in the model pool.
func (h *mpHarness) addImageModel(modelName string, unit int64) {
	h.t.Helper()
	require.NoError(h.t, h.db.Create(&marketplace.ModelPool{
		Name:                 modelName,
		OriginVendor:         "openai",
		Capabilities:         `["image"]`,
		Aliases:              `[]`,
		VerifyPrompt:         "",
		Status:               marketplace.PoolStatusActive,
		PerCallPriceMicro:    unit,
		PlazaMultiplierMilli: 1000,
	}).Error)
}

// addImageKey adds the image model to the buyer key with an optional price cap.
func (h *mpHarness) addImageKey(modelName string, capMilli int64) {
	h.t.Helper()
	require.NoError(h.t, h.db.Create(&marketplace.KeyModel{
		TokenID:       int64(h.tokenID),
		Model:         modelName,
		PriceCapMilli: capMilli,
	}).Error)
}

// addImageChannel registers an OpenAI-adaptor channel pool row plus the image
// model's verified sellable qualification. protocols is the mp_channels
// protocols JSON; passthrough selects raw JSON body forwarding.
func (h *mpHarness) addImageChannel(slug, upstreamModel string, coefficientMilli int64, protocols string, passthrough bool) {
	h.t.Helper()
	require.NoError(h.t, h.db.Create(&marketplace.ChannelPool{
		Slug:            slug,
		Name:            slug,
		Kind:            marketplace.ChannelKindOfficial,
		Protocols:       protocols,
		Adaptor:         marketplace.VendorAdaptorOpenAI,
		PassthroughBody: passthrough,
		Status:          marketplace.PoolStatusActive,
	}).Error)
	require.NoError(h.t, h.db.Create(&marketplace.ChannelModel{
		ChannelSlug:      slug,
		UpstreamModel:    upstreamModel,
		Model:            itImageModel,
		CoefficientMilli: coefficientMilli,
		Verified:         true,
		FingerprintRatio: 1.0,
		Status:           marketplace.PoolStatusActive,
	}).Error)
}

// addImageListing creates one live listing for the image model with the
// standard-model → upstream-model mapping installed as CreateListing does.
func (h *mpHarness) addImageListing(vendor, mockURL, sellerKey, upstreamModel string, multiplierMilli int64) marketplace.Listing {
	h.t.Helper()
	return h.addListingWithMapping(vendor, itImageModel, mockURL, sellerKey, multiplierMilli,
		map[string]string{itImageModel: upstreamModel})
}

// imageMarket is the smallest working supply: the pool model, an OpenAI-adaptor
// official channel with a verified qualification, and the buyer key entry.
func (h *mpHarness) imageMarket(mockURL, sellerKey, upstreamModel string, coefficientMilli, multiplierMilli, unit int64) marketplace.Listing {
	h.t.Helper()
	h.addImageModel(itImageModel, unit)
	h.addImageKey(itImageModel, 0)
	h.addImageChannel("openai", upstreamModel, coefficientMilli,
		`{"openai":"https://api.openai.com/v1"}`, true)
	return h.addImageListing("openai", mockURL, sellerKey, upstreamModel, multiplierMilli)
}

// --- mock upstreams ---------------------------------------------------------

func imageDataArray(count int) string {
	items := make([]string, count)
	for i := range count {
		items[i] = fmt.Sprintf(`{"url":"https://cdn.example/image-%d.png"}`, i)
	}
	return "[" + strings.Join(items, ",") + "]"
}

// writeImageSuccess answers an OpenAI Images response with count url payloads.
func writeImageSuccess(count int) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = fmt.Fprintf(w, `{"created":1730000000,"data":%s}`, imageDataArray(count))
	}
}

// writeImageSuccessWithUsage is writeImageSuccess plus an image usage object.
func writeImageSuccessWithUsage(count, inputTokens, outputTokens int) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = fmt.Fprintf(w, `{"created":1730000000,"model":%q,"data":%s,`+
			`"usage":{"input_tokens":%d,"output_tokens":%d,"total_tokens":%d}}`,
			itImageUpstream, imageDataArray(count), inputTokens, outputTokens, inputTokens+outputTokens)
	}
}

// writeImageObjectData answers with a single object-shaped data payload.
func writeImageObjectData() http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, `{"created":1730000000,"data":{"url":"https://cdn.example/one.png"}}`)
	}
}

// writeImageEmptySuccess answers with no image payload at all.
func writeImageEmptySuccess() http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, `{"created":1730000000,"data":[]}`)
	}
}

// writeImageStream answers an image SSE stream with count completed events and
// optionally the [DONE] terminator (done=false simulates a truncated stream).
func writeImageStream(count int, done bool) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/event-stream")
		w.WriteHeader(http.StatusOK)
		fl, _ := w.(http.Flusher)
		for i := range count {
			_, _ = fmt.Fprintf(w, "event: image_generation.completed\n"+
				"data: {\"type\":\"image_generation.completed\",\"b64_json\":\"image-%d\"}\n\n", i)
			if fl != nil {
				fl.Flush()
			}
		}
		if done {
			_, _ = io.WriteString(w, "data: [DONE]\n\n")
			if fl != nil {
				fl.Flush()
			}
		}
	}
}

// --- requests ---------------------------------------------------------------

func imageGenerationBody(n int) string {
	return fmt.Sprintf(`{"model":%q,"prompt":"a cat wearing a hat","n":%d,"size":"1024x1024"}`, itImageModel, n)
}

func imageEditJSONBody(n int) string {
	return fmt.Sprintf(`{"model":%q,"prompt":"add a hat","images":[{"image_url":"https://cdn.example/in.png"}],"n":%d}`, itImageModel, n)
}

func (h *mpHarness) doImageGeneration(body string) chatResult {
	h.t.Helper()
	return h.doRelayURL(h.server.URL+"/v1/images/generations", body, nil)
}

func (h *mpHarness) doImageEditJSON(body string) chatResult {
	h.t.Helper()
	return h.doRelayURL(h.server.URL+"/v1/images/edits", body, nil)
}

// doImageEditMultipart posts a real multipart image edit (model/prompt/n/image).
func (h *mpHarness) doImageEditMultipart(n int) chatResult {
	h.t.Helper()
	var buf bytes.Buffer
	writer := multipart.NewWriter(&buf)
	require.NoError(h.t, writer.WriteField("model", itImageModel))
	require.NoError(h.t, writer.WriteField("prompt", "add a hat"))
	require.NoError(h.t, writer.WriteField("n", strconv.Itoa(n)))
	part, err := writer.CreateFormFile("image", "input.png")
	require.NoError(h.t, err)
	_, err = part.Write([]byte("fake-png-bytes"))
	require.NoError(h.t, err)
	require.NoError(h.t, writer.Close())

	req, err := http.NewRequest(http.MethodPost, h.server.URL+"/v1/images/edits", &buf)
	require.NoError(h.t, err)
	req.Header.Set("Content-Type", writer.FormDataContentType())
	req.Header.Set("Authorization", "Bearer sk-"+h.tokenKey)
	resp, err := h.client.Do(req)
	require.NoError(h.t, err)
	defer resp.Body.Close()
	data, err := io.ReadAll(resp.Body)
	require.NoError(h.t, err)
	return chatResult{status: resp.StatusCode, requestID: resp.Header.Get(common.RequestIdKey), body: data}
}

// --- expected pricing / reconciliation --------------------------------------

// imagePricingContext mirrors marketplace.pricingContext for the image model.
func (h *mpHarness) imagePricingContext(listing marketplace.Listing) (originVendor string, coefficientMilli int64) {
	h.t.Helper()
	originVendor, coefficientMilli = listing.Vendor, 1000
	if m, ok := marketplace.ModelPoolByName(h.db, itImageModel); ok && m.OriginVendor != "" {
		originVendor = m.OriginVendor
	}
	if cm, ok := marketplace.ChannelModelFor(h.db, listing.Vendor, itImageModel); ok && cm.CoefficientMilli > 0 {
		coefficientMilli = cm.CoefficientMilli
	}
	return originVendor, coefficientMilli
}

// expectedImageQuote recomputes the single Quote function's per-call answer for
// the recorded request (count delivered images, pinned unit price).
func (h *mpHarness) expectedImageQuote(rec marketplace.Request, listing marketplace.Listing, unit, count int64) marketplace.QuoteResult {
	h.t.Helper()
	cal, err := marketplace.LoadCalendar(h.db)
	require.NoError(h.t, err)
	origin, coefficient := h.imagePricingContext(listing)
	quote, err := marketplace.Quote(h.db, cal, marketplace.QuoteInput{
		Model:                itImageModel,
		Vendor:               listing.Vendor,
		OriginVendor:         origin,
		CoefficientMilli:     coefficient,
		MultiplierMilli:      rec.MultiplierMilli,
		ModelMultiplierMilli: rec.ModelMultiplierMilli,
		At:                   rec.CreatedAt,
		ImageCount:           count,
		PerCallPriceMicro:    unit,
	})
	require.NoError(h.t, err)
	return quote
}

// reconcileImageSuccess asserts the per-call image success invariants:
// mp_requests priced by the single Quote function with ToolDebit carrying the
// per-call charge, the four-row ledger identity, and the buyer wallet debited by
// exactly the quote total.
func (h *mpHarness) reconcileImageSuccess(requestID string, listing marketplace.Listing, unit, count int64) marketplace.Request {
	h.t.Helper()
	rec := h.recordOf(requestID)
	assert.Equal(h.t, marketplace.RequestSuccess, rec.Status)
	assert.Equal(h.t, listing.ID, rec.ListingID)
	assert.Equal(h.t, itImageModel, rec.Model)
	assert.Equal(h.t, listing.MultiplierMilli, rec.MultiplierMilli)
	assert.Equal(h.t, marketplace.TierFlat, rec.Tier)
	assert.Zero(h.t, rec.PriceVersion, "per-call pricing pins no token price-book version")
	assert.Zero(h.t, rec.TokenDebitMicro, "per-call images have no token debit")
	assert.Zero(h.t, rec.SearchCount)
	assert.Zero(h.t, rec.FetchCount)

	quote := h.expectedImageQuote(rec, listing, unit, count)
	assert.Equal(h.t, quote.ModelMultiplierMilli, rec.ModelMultiplierMilli)
	assert.Zero(h.t, quote.TokenDebit)
	assert.Equal(h.t, int64(quote.ToolDebit), rec.ToolDebitMicro)
	assert.Equal(h.t, int64(quote.TotalDebit), rec.TotalDebitMicro)
	assert.Equal(h.t, int64(quote.OfficialCost), rec.OfficialCostMicro)
	assert.Equal(h.t, count*unit, int64(quote.OfficialCost), "official cost is count × the model pool per-call price")
	fee, credit, err := marketplace.SplitPlatformFee(quote.TotalDebit)
	require.NoError(h.t, err)
	assert.Equal(h.t, int64(fee), rec.PlatformFeeMicro)
	assert.Equal(h.t, int64(credit), rec.SellerCreditMicro)

	var rows map[string]marketplace.LedgerEntry
	require.Eventually(h.t, func() bool {
		rows = h.ledgerOf(requestID)
		return len(rows) == 4
	}, 10*time.Second, 20*time.Millisecond, "ledger rows never settled to 4")
	buyerDebit, ok := rows[marketplace.EntryBuyerDebit]
	require.True(h.t, ok, "buyer_debit row missing")
	assert.Zero(h.t, buyerDebit.AmountMicro, "per-call images carry no token debit")
	toolDebit, ok := rows[marketplace.EntryToolDebit]
	require.True(h.t, ok, "tool_debit row carries the per-call image charge")
	assert.Equal(h.t, -int64(quote.ToolDebit), toolDebit.AmountMicro)
	assert.Equal(h.t, marketplace.BuyerAccount(int64(h.buyerID)), toolDebit.Account)
	sellerCredit, ok := rows[marketplace.EntrySellerCredit]
	require.True(h.t, ok)
	assert.Equal(h.t, int64(credit), sellerCredit.AmountMicro)
	platformFee, ok := rows[marketplace.EntryPlatformFee]
	require.True(h.t, ok)
	assert.Equal(h.t, int64(fee), platformFee.AmountMicro)
	var signedSum int64
	for _, r := range rows {
		signedSum += r.AmountMicro
	}
	assert.Zero(h.t, signedSum, "ledger signed sum must be zero")
	assert.Equal(h.t, int64(quote.TokenDebit)+int64(quote.ToolDebit), int64(credit)+int64(fee),
		"buyer_debit+tool_debit = seller_credit+platform_fee")

	require.Eventually(h.t, func() bool {
		return h.buyerQuota() == h.startQuota-int(quote.TotalDebit)
	}, 10*time.Second, 20*time.Millisecond, "buyer quota never converged to initial − debit")
	return rec
}

// ---------------------------------------------------------------------------
// generation: requested vs delivered quantity
// ---------------------------------------------------------------------------

func TestRelayIT_ImageGenerationPerCallPricing(t *testing.T) {
	h := newMPHarness(t, itBuyerQuota)
	upstream := newMockUpstream(t, writeImageSuccessWithUsage(2, 1000, 100))
	listing := h.imageMarket(upstream.url(), "sk-seller-image", itImageUpstream, 500, 800, itImageUnit)
	body := fmt.Sprintf(`{"model":%q,"prompt":"a cat wearing a hat","n":2,"size":"1024x1024","user":"buyer-1"}`, itImageModel)
	res := h.doImageGeneration(body)

	require.Equal(t, http.StatusOK, res.status, string(res.body))
	require.Equal(t, 1, upstream.callCount())
	assert.Equal(t, "/v1/images/generations", upstream.path(0))
	assert.Equal(t, "Bearer sk-seller-image", upstream.auth(0))
	assert.Contains(t, upstream.body(0), `"model":"`+itImageUpstream+`"`, "the mapped upstream model id must be sent")
	assert.NotContains(t, upstream.body(0), "sk-seller-image")
	assert.NotContains(t, string(res.body), "sk-seller-image")
	assert.NotContains(t, string(res.body), h.tokenKey)
	assert.NotContains(t, upstream.body(0), `"stream_options"`, "chat-only fields must not be injected into an image body")
	assert.NotContains(t, upstream.body(0), "buyer-1", "the buyer-supplied user must be pseudonymized")
	assert.NotContains(t, upstream.body(0), `"store"`, "the Images API has no store field; none may be injected")
	assert.Contains(t, string(res.body), "https://cdn.example/image-0.png")
	assert.Contains(t, string(res.body), "https://cdn.example/image-1.png")
	assert.Contains(t, string(res.body), `"model":"`+itImageModel+`"`, "the upstream model id must be rewritten to the standard id")
	assert.NotContains(t, string(res.body), itImageUpstream)

	// 2 images × ¥2.00 × 0.8 listing × 0.5 coefficient = ¥1.60.
	rec := h.reconcileImageSuccess(res.requestID, listing, itImageUnit, 2)
	assert.Equal(t, string(relayconstant.EndpointOpenAIImageGeneration), rec.Endpoint)
	assert.Equal(t, int64(1000), rec.InputTokens)
	assert.Equal(t, int64(100), rec.OutputTokens)
	assert.False(t, rec.UsageEstimated)
	assert.Equal(t, itImageUpstream, rec.UpstreamModel)
	assert.Contains(t, hopEvents(hopsOf(t, rec)), marketplace.HopEventImageCount)
}

func TestRelayIT_ImageSettlementUsesDeliveredCount(t *testing.T) {
	type tc struct {
		name       string
		requestN   int
		handler    http.HandlerFunc
		delivered  int64
		success    bool
		wantCapped int64
	}
	cases := []tc{
		{name: "one requested one delivered", requestN: 1, handler: writeImageSuccess(1), delivered: 1, success: true},
		{name: "two requested two delivered", requestN: 2, handler: writeImageSuccess(2), delivered: 2, success: true},
		{name: "two requested one delivered refunds the difference", requestN: 2, handler: writeImageSuccess(1), delivered: 1, success: true},
		{name: "object-shaped data counts one image", requestN: 2, handler: writeImageObjectData(), delivered: 1, success: true},
		// The delivered count rises to 3 above the 2 frozen images: the
		// marketplace settlement cap charges only the pre-freeze and the
		// platform absorbs the excess (capped_micro records it).
		{name: "raised count is capped at the pre-freeze", requestN: 2, handler: writeImageSuccess(3), delivered: 3, success: true, wantCapped: 1},
		{name: "empty response charges nothing", requestN: 2, handler: writeImageEmptySuccess(), delivered: 0, success: false},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			h := newMPHarness(t, itBuyerQuota)
			upstream := newMockUpstream(t, c.handler)
			listing := h.imageMarket(upstream.url(), "sk-seller-count", itImageUpstream, 1000, 1000, itImageUnit)
			res := h.doImageGeneration(imageGenerationBody(c.requestN))
			require.Equal(t, http.StatusOK, res.status, string(res.body))
			require.Equal(t, 1, upstream.callCount())

			if !c.success {
				rec := h.reconcileFailed(res.requestID)
				assert.Contains(t, hopEvents(hopsOf(t, rec)), marketplace.HopEventZeroOutput)
				assert.Contains(t, hopEvents(hopsOf(t, rec)), marketplace.HopEventImageCount)
				assert.Zero(t, rec.TokenDebitMicro)
				assert.Zero(t, rec.ToolDebitMicro)
				assert.Zero(t, rec.TotalDebitMicro)
				return
			}
			rec := h.recordOf(res.requestID)
			assert.Equal(t, marketplace.RequestSuccess, rec.Status)
			quote := h.expectedImageQuote(rec, listing, itImageUnit, c.delivered)
			if c.wantCapped > 0 {
				frozen := h.expectedImageQuote(rec, listing, itImageUnit, int64(c.requestN))
				assert.Equal(t, int64(frozen.TotalDebit), rec.TotalDebitMicro)
				assert.Equal(t, int64(quote.OfficialCost), rec.OfficialCostMicro)
				assert.Equal(t, int64(quote.TotalDebit)-int64(frozen.TotalDebit), rec.CappedMicro)
				assert.Contains(t, hopEvents(hopsOf(t, rec)), marketplace.HopEventSettleCapped)
				// Buyer paid exactly the frozen amount; the wallet has no residual freeze.
				require.Eventually(t, func() bool {
					return h.buyerQuota() == h.startQuota-int(frozen.TotalDebit)
				}, 10*time.Second, 20*time.Millisecond)
				return
			}
			h.reconcileImageSuccess(res.requestID, listing, itImageUnit, c.delivered)
		})
	}
}

// ---------------------------------------------------------------------------
// model multiplier, channel coefficient and key price cap
// ---------------------------------------------------------------------------

func TestRelayIT_ImageModelMultiplierOverride(t *testing.T) {
	h := newMPHarness(t, itBuyerQuota)
	upstream := newMockUpstream(t, writeImageSuccess(1))
	// Listing base multiplier 1000; the per-model override is 400.
	listing := h.imageMarket(upstream.url(), "sk-seller-model-mult", itImageUpstream, 500, 1000, itImageUnit)
	require.NoError(t, h.db.Create(&marketplace.ListingModel{
		ListingID:       listing.ID,
		Model:           itImageModel,
		MultiplierMilli: 400,
		Enabled:         true,
	}).Error)

	res := h.doImageGeneration(imageGenerationBody(1))
	require.Equal(t, http.StatusOK, res.status, string(res.body))
	// 1 image × ¥2.00 × 0.4 override × 0.5 coefficient = ¥0.40.
	rec := h.reconcileImageSuccess(res.requestID, listing, itImageUnit, 1)
	assert.Equal(t, int64(400), rec.ModelMultiplierMilli)
	assert.Equal(t, int64(1000), rec.MultiplierMilli)
	assert.Equal(t, int64(400_000), rec.TotalDebitMicro)
}

func TestRelayIT_ImageKeyPriceCap(t *testing.T) {
	h := newMPHarness(t, itBuyerQuota)
	upstream := newMockUpstream(t, writeImageSuccess(1))
	h.addImageModel(itImageModel, itImageUnit)
	// Listing 1000 × coefficient 500 = effective 500; cap 400 rejects it.
	h.addImageKey(itImageModel, 400)
	h.addImageChannel("openai", itImageUpstream, 500, `{"openai":"https://api.openai.com/v1"}`, true)
	h.addImageListing("openai", upstream.url(), "sk-seller-cap", itImageUpstream, 1000)

	res := h.doImageGeneration(imageGenerationBody(1))
	assert.Equal(t, http.StatusServiceUnavailable, res.status, string(res.body))
	assert.Equal(t, 0, upstream.callCount(), "a listing over the key price cap must not be called")
	assert.Equal(t, h.startQuota, h.buyerQuota())

	// Raising the cap to the effective multiplier lets the same listing serve.
	require.NoError(t, h.db.Model(&marketplace.KeyModel{}).
		Where("token_id = ? AND model = ?", h.tokenID, itImageModel).
		Update("price_cap_milli", 500).Error)
	res = h.doImageGeneration(imageGenerationBody(1))
	require.Equal(t, http.StatusOK, res.status, string(res.body))
	assert.Equal(t, 1, upstream.callCount())
	// 1 image × ¥2.00 × 1.0 × 0.5 = ¥1.00.
	fee, credit, err := marketplace.SplitPlatformFee(1_000_000)
	require.NoError(t, err)
	rec := h.recordOf(res.requestID)
	assert.Equal(t, marketplace.RequestSuccess, rec.Status)
	assert.Equal(t, int64(1_000_000), rec.TotalDebitMicro)
	assert.Equal(t, int64(2_000_000), rec.OfficialCostMicro, "official cost is the full ¥2.00 per-call price")
	assert.Equal(t, int64(fee), rec.PlatformFeeMicro)
	assert.Equal(t, int64(credit), rec.SellerCreditMicro)
	require.Eventually(t, func() bool {
		return h.buyerQuota() == h.startQuota-1_000_000
	}, 10*time.Second, 20*time.Millisecond)
}

// ---------------------------------------------------------------------------
// balance / failure / retry
// ---------------------------------------------------------------------------

func TestRelayIT_ImageInsufficientBalance(t *testing.T) {
	h := newMPHarness(t, 1_000) // far below one image's ¥2.00 pre-freeze
	upstream := newMockUpstream(t, writeImageSuccess(1))
	h.imageMarket(upstream.url(), "sk-seller-poor", itImageUpstream, 1000, 1000, itImageUnit)

	res := h.doImageGeneration(imageGenerationBody(1))
	assert.Equal(t, http.StatusPaymentRequired, res.status, string(res.body))
	assert.Contains(t, string(res.body), `"error"`, "the error must use the OpenAI error format (§3.10)")
	assert.Equal(t, 0, upstream.callCount(), "nothing may reach the upstream")

	rec := h.recordOf(res.requestID)
	assert.Equal(t, marketplace.RequestFailed, rec.Status)
	assert.Zero(t, rec.TotalDebitMicro)
	assert.Contains(t, hopEvents(hopsOf(t, rec)), marketplace.HopEventEarlyExit)
	var ledgerCount int64
	require.NoError(t, h.db.Model(&marketplace.LedgerEntry{}).Count(&ledgerCount).Error)
	assert.Zero(t, ledgerCount, "a 402 writes no ledger rows")
	assert.Equal(t, h.startQuota, h.buyerQuota())
}

func TestRelayIT_ImageUpstreamFailureRefunds(t *testing.T) {
	h := newMPHarness(t, itBuyerQuota)
	upstream := newMockUpstream(t, writeUpstreamError(http.StatusInternalServerError, "image backend broke", "server_error"))
	listing := h.imageMarket(upstream.url(), "sk-seller-img-fail", itImageUpstream, 1000, 1000, itImageUnit)

	res := h.doImageGeneration(imageGenerationBody(2))
	assert.Equal(t, http.StatusServiceUnavailable, res.status, string(res.body))
	// One initial attempt plus the single in-place retry (§3.7).
	assert.Equal(t, 2, upstream.callCount())
	assert.Equal(t, "/v1/images/generations", upstream.path(0))
	assert.Equal(t, "/v1/images/generations", upstream.path(1))
	assert.NotContains(t, string(res.body), "sk-seller-img-fail")

	rec := h.reconcileFailed(res.requestID)
	assert.Equal(t, listing.ID, rec.ListingID)
	assert.Contains(t, hopEvents(hopsOf(t, rec)), marketplace.HopEventInPlaceRetry)
}

func TestRelayIT_ImageSwitchListingOn500(t *testing.T) {
	h := newMPHarness(t, itBuyerQuota)
	first := newMockUpstream(t, writeUpstreamError(http.StatusInternalServerError, "first broke", "server_error"))
	second := newMockUpstream(t, writeImageSuccess(2))
	h.addImageModel(itImageModel, itImageUnit)
	h.addImageKey(itImageModel, 0)
	h.addImageChannel("openai", itImageUpstream, 500, `{"openai":"https://api.openai.com/v1"}`, true)
	// Selector picks the cheaper listing first.
	h.addImageListing("openai", first.url(), "sk-seller-first", itImageUpstream, 500)
	listingB := h.addImageListing("openai", second.url(), "sk-seller-second", itImageUpstream, 1000)

	res := h.doImageGeneration(imageGenerationBody(2))
	require.Equal(t, http.StatusOK, res.status, string(res.body))
	assert.Equal(t, 1, first.callCount())
	assert.Equal(t, 1, second.callCount())
	assert.Equal(t, "/v1/images/generations", second.path(0))
	assert.Equal(t, "Bearer sk-seller-second", second.auth(0))
	assert.NotContains(t, string(res.body), "sk-seller-second")

	// 2 images × ¥2.00 × 1.0 × 0.5 = ¥2.00 on the winning listing.
	rec := h.reconcileImageSuccess(res.requestID, listingB, itImageUnit, 2)
	assert.Equal(t, listingB.ID, rec.ListingID)
	assert.Equal(t, int64(2_000_000), rec.TotalDebitMicro)
	hops := hopsOf(t, rec)
	assert.Contains(t, hopEvents(hops), marketplace.HopEventSwitch)
	seen := map[int64]bool{}
	for _, hop := range hops {
		if hop.ListingID != 0 {
			seen[hop.ListingID] = true
		}
	}
	assert.True(t, seen[listingB.ID])
}

// ---------------------------------------------------------------------------
// validation and unsupported supply / endpoint
// ---------------------------------------------------------------------------

func TestRelayIT_ImageRejectsUnsupportedChannelAndEndpoint(t *testing.T) {
	t.Run("deepseek adaptor cannot serve images", func(t *testing.T) {
		h := newMPHarness(t, itBuyerQuota)
		upstream := newMockUpstream(t, writeImageSuccess(1))
		h.addImageModel(itImageModel, itImageUnit)
		h.addImageKey(itImageModel, 0)
		require.NoError(t, h.db.Create(&marketplace.ChannelModel{
			ChannelSlug: "deepseek", UpstreamModel: itImageUpstream, Model: itImageModel,
			CoefficientMilli: 1000, Verified: true, FingerprintRatio: 1.0, Status: marketplace.PoolStatusActive,
		}).Error)
		h.addListingAs("deepseek", itImageModel, upstream.url(), "sk-seller-deepseek", 1000)

		res := h.doImageGeneration(imageGenerationBody(1))
		assert.Equal(t, http.StatusServiceUnavailable, res.status, string(res.body))
		assert.Equal(t, 0, upstream.callCount())
		assert.Equal(t, h.startQuota, h.buyerQuota())
	})
	t.Run("channel with only an anthropic base serves no image endpoint", func(t *testing.T) {
		h := newMPHarness(t, itBuyerQuota)
		upstream := newMockUpstream(t, writeImageSuccess(1))
		h.addImageModel(itImageModel, itImageUnit)
		h.addImageKey(itImageModel, 0)
		h.addImageChannel("anthropic-only", itImageUpstream, 1000,
			`{"anthropic":"https://api.anthropic.com"}`, true)
		h.addImageListing("anthropic-only", upstream.url(), "sk-seller-anth", itImageUpstream, 1000)

		res := h.doImageGeneration(imageGenerationBody(1))
		assert.Equal(t, http.StatusServiceUnavailable, res.status, string(res.body))
		assert.Equal(t, 0, upstream.callCount())
		assert.Equal(t, h.startQuota, h.buyerQuota())
	})
}

func TestRelayIT_ImageRequiresPerCallPrice(t *testing.T) {
	h := newMPHarness(t, itBuyerQuota)
	upstream := newMockUpstream(t, writeImageSuccess(1))
	// Model pool row exists but has PerCallPriceMicro = 0: image requests must
	// fail loudly instead of falling back to token pricing.
	h.addImageModel(itImageModel, 0)
	h.addImageKey(itImageModel, 0)
	h.addImageChannel("openai", itImageUpstream, 1000, `{"openai":"https://api.openai.com/v1"}`, true)
	h.addImageListing("openai", upstream.url(), "sk-seller-noprice", itImageUpstream, 1000)

	res := h.doImageGeneration(imageGenerationBody(1))
	assert.Equal(t, http.StatusBadRequest, res.status, string(res.body))
	assert.Contains(t, string(res.body), "no covering price")
	assert.Equal(t, 0, upstream.callCount())
	assert.Equal(t, h.startQuota, h.buyerQuota())
	rec := h.recordOf(res.requestID)
	assert.Equal(t, marketplace.RequestFailed, rec.Status)
	assert.Zero(t, rec.TotalDebitMicro)
}

func TestRelayIT_ImageRejectsOutOfRangeN(t *testing.T) {
	h := newMPHarness(t, itBuyerQuota)
	upstream := newMockUpstream(t, writeImageSuccess(1))
	h.imageMarket(upstream.url(), "sk-seller-n", itImageUpstream, 1000, 1000, itImageUnit)

	for _, body := range []string{
		fmt.Sprintf(`{"model":%q,"prompt":"x","n":129}`, itImageModel),
		fmt.Sprintf(`{"model":%q,"prompt":"x","n":1,"parameters":{"n":129}}`, itImageModel),
	} {
		res := h.doImageGeneration(body)
		assert.Equal(t, http.StatusBadRequest, res.status, string(res.body))
		assert.Contains(t, string(res.body), "128")
	}
	assert.Equal(t, 0, upstream.callCount())
	assert.Equal(t, h.startQuota, h.buyerQuota())
}

// A channel parameter override can change the outbound n after the pre-freeze
// estimate. The marketplace image hook re-validates the outbound quantity,
// raises the freeze under the same balance check and settles the delivered
// images; an override above dto.MaxImageN is rejected and the freeze refunded.
func TestRelayIT_ImageChannelParamOverrideAdjustsFreeze(t *testing.T) {
	t.Run("override raises n and re-freezes", func(t *testing.T) {
		h := newMPHarness(t, itBuyerQuota)
		upstream := newMockUpstream(t, writeImageSuccess(3))
		h.addImageModel(itImageModel, 1_000_000)
		h.addImageKey(itImageModel, 0)
		// Conversion path (passthrough off) so the channel override is applied.
		h.addImageChannel("img-conv", itImageUpstream, 1000,
			`{"openai":"https://api.example.com/v1"}`, false)
		listing := h.addImageListing("img-conv", upstream.url(), "sk-seller-override", itImageUpstream, 1000)
		require.NoError(t, h.db.Model(&model.Channel{}).
			Where("id = ?", listing.ChannelID).
			Update("param_override", `{"n":3}`).Error)

		res := h.doImageGeneration(imageGenerationBody(1))
		require.Equal(t, http.StatusOK, res.status, string(res.body))
		require.Equal(t, 1, upstream.callCount())
		assert.Contains(t, upstream.body(0), `"n":3`)
		// 3 images × ¥1.00 × 1.0 × 1.0 = ¥3.00; the freeze moved from 1 to 3.
		rec := h.reconcileImageSuccess(res.requestID, listing, 1_000_000, 3)
		assert.Equal(t, int64(3_000_000), rec.TotalDebitMicro)
	})
	t.Run("override above MaxImageN is rejected and refunded", func(t *testing.T) {
		h := newMPHarness(t, itBuyerQuota)
		upstream := newMockUpstream(t, writeImageSuccess(1))
		h.addImageModel(itImageModel, 1_000_000)
		h.addImageKey(itImageModel, 0)
		h.addImageChannel("img-conv", itImageUpstream, 1000,
			`{"openai":"https://api.example.com/v1"}`, false)
		listing := h.addImageListing("img-conv", upstream.url(), "sk-seller-override-bad", itImageUpstream, 1000)
		require.NoError(t, h.db.Model(&model.Channel{}).
			Where("id = ?", listing.ChannelID).
			Update("param_override", `{"n":129}`).Error)

		res := h.doImageGeneration(imageGenerationBody(1))
		assert.Equal(t, http.StatusBadRequest, res.status, string(res.body))
		assert.Contains(t, string(res.body), "128")
		assert.Equal(t, 0, upstream.callCount())
		rec := h.reconcileFailed(res.requestID)
		assert.Zero(t, rec.TotalDebitMicro)
		assert.Equal(t, h.startQuota, h.buyerQuota())
	})
}

// ---------------------------------------------------------------------------
// JSON edits and multipart edits
// ---------------------------------------------------------------------------

func TestRelayIT_ImageJSONEdit(t *testing.T) {
	h := newMPHarness(t, itBuyerQuota)
	upstream := newMockUpstream(t, writeImageSuccess(1))
	listing := h.imageMarket(upstream.url(), "sk-seller-json-edit", itImageUpstream, 1000, 1000, itImageUnit)

	res := h.doImageEditJSON(imageEditJSONBody(1))
	require.Equal(t, http.StatusOK, res.status, string(res.body))
	require.Equal(t, 1, upstream.callCount())
	assert.Equal(t, "/v1/images/edits", upstream.path(0))
	assert.Equal(t, "Bearer sk-seller-json-edit", upstream.auth(0))
	assert.Contains(t, upstream.body(0), `"model":"`+itImageUpstream+`"`)
	assert.Contains(t, upstream.body(0), `"images":[{"image_url":"https://cdn.example/in.png"}]`)
	assert.Contains(t, upstream.body(0), `"prompt":"add a hat"`)

	rec := h.reconcileImageSuccess(res.requestID, listing, itImageUnit, 1)
	assert.Equal(t, string(relayconstant.EndpointOpenAIImageEdit), rec.Endpoint)
	assert.Equal(t, int64(2_000_000), rec.TotalDebitMicro)
	assert.Zero(t, rec.InputTokens, "a response without usage records no placeholder tokens")
	assert.Zero(t, rec.OutputTokens)
	assert.False(t, rec.UsageEstimated)
}

func TestRelayIT_ImageMultipartEdit(t *testing.T) {
	h := newMPHarness(t, itBuyerQuota)
	upstream := newMockUpstream(t, writeImageSuccess(2))
	// openai official forwards JSON bodies raw; the multipart edit must still be
	// rebuilt by the adaptor so the mapped upstream model id is sent.
	listing := h.imageMarket(upstream.url(), "sk-seller-multipart", itImageUpstream, 500, 800, itImageUnit)

	res := h.doImageEditMultipart(2)
	require.Equal(t, http.StatusOK, res.status, string(res.body))
	require.Equal(t, 1, upstream.callCount())
	assert.Equal(t, "/v1/images/edits", upstream.path(0))
	assert.Equal(t, "Bearer sk-seller-multipart", upstream.auth(0))
	assert.Contains(t, upstream.header(0, "Content-Type"), "multipart/form-data")
	body := upstream.body(0)
	assert.Contains(t, body, `name="model"`)
	assert.Contains(t, body, itImageUpstream, "the converted multipart body must carry the mapped model")
	assert.NotContains(t, body, "\r\n\r\n"+itImageModel+"\r\n")
	assert.Contains(t, body, `name="prompt"`)
	assert.Contains(t, body, `name="image"; filename="input.png"`)
	assert.Contains(t, body, "fake-png-bytes")

	// 2 images × ¥2.00 × 0.8 × 0.5 = ¥1.60.
	rec := h.reconcileImageSuccess(res.requestID, listing, itImageUnit, 2)
	assert.Equal(t, string(relayconstant.EndpointOpenAIImageEdit), rec.Endpoint)
}

// ---------------------------------------------------------------------------
// streaming images
// ---------------------------------------------------------------------------

func TestRelayIT_ImageStreamCompletedAndTruncated(t *testing.T) {
	t.Run("completed stream bills the completed images", func(t *testing.T) {
		h := newMPHarness(t, itBuyerQuota)
		upstream := newMockUpstream(t, writeImageStream(2, true))
		listing := h.imageMarket(upstream.url(), "sk-seller-stream", itImageUpstream, 1000, 1000, itImageUnit)
		body := fmt.Sprintf(`{"model":%q,"prompt":"a cat","n":2,"stream":true}`, itImageModel)
		res := h.doImageGeneration(body)
		require.Equal(t, http.StatusOK, res.status, string(res.body))
		require.Equal(t, 1, upstream.callCount())
		assert.Contains(t, upstream.body(0), `"stream":true`)
		assert.Contains(t, string(res.body), "image_generation.completed")
		rec := h.reconcileImageSuccess(res.requestID, listing, itImageUnit, 2)
		// 2 images × ¥2.00 × 1.0 × 1.0 = ¥4.00.
		assert.Equal(t, int64(4_000_000), rec.TotalDebitMicro)
	})
	t.Run("EOF counts as upstream finished and trusts the lower count", func(t *testing.T) {
		h := newMPHarness(t, itBuyerQuota)
		// One completed event then EOF (no [DONE]): billing.md treats done/eof
		// as finished, so the delivered count (1) is billed and the unused
		// pre-freeze for the second image is refunded.
		upstream := newMockUpstream(t, writeImageStream(1, false))
		listing := h.imageMarket(upstream.url(), "sk-seller-eof", itImageUpstream, 1000, 1000, itImageUnit)
		body := fmt.Sprintf(`{"model":%q,"prompt":"a cat","n":2,"stream":true}`, itImageModel)
		res := h.doImageGeneration(body)
		require.Equal(t, http.StatusOK, res.status, string(res.body))
		require.Equal(t, 1, upstream.callCount())
		rec := h.reconcileImageSuccess(res.requestID, listing, itImageUnit, 1)
		assert.Equal(t, int64(2_000_000), rec.TotalDebitMicro)
		assert.NotContains(t, hopEvents(hopsOf(t, rec)), marketplace.HopEventStreamCut)
	})
	t.Run("stream timeout fails and refunds", func(t *testing.T) {
		oldTimeout := constant.StreamingTimeout
		constant.StreamingTimeout = 1
		t.Cleanup(func() { constant.StreamingTimeout = oldTimeout })

		h := newMPHarness(t, itBuyerQuota)
		upstream := newMockUpstream(t, func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Type", "text/event-stream")
			w.WriteHeader(http.StatusOK)
			fl, _ := w.(http.Flusher)
			_, _ = io.WriteString(w, "data: {\"type\":\"image_generation.completed\",\"b64_json\":\"image-0\"}\n\n")
			if fl != nil {
				fl.Flush()
			}
			select {
			case <-r.Context().Done():
			case <-time.After(3 * time.Second):
			}
		})
		h.imageMarket(upstream.url(), "sk-seller-timeout", itImageUpstream, 1000, 1000, itImageUnit)
		body := fmt.Sprintf(`{"model":%q,"prompt":"a cat","n":2,"stream":true}`, itImageModel)
		res := h.doImageGeneration(body)
		require.Equal(t, http.StatusOK, res.status, string(res.body))
		rec := h.reconcileFailed(res.requestID)
		assert.Contains(t, hopEvents(hopsOf(t, rec)), marketplace.HopEventStreamCut)
		assert.Contains(t, hopEvents(hopsOf(t, rec)), marketplace.HopEventImageCount)
	})
}
