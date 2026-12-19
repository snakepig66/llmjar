package marketplace_test

// audio_relay_test.go — OpenAI-compatible audio speech/transcription/translation
// through the marketplace relay with per-call pricing. Every case drives the
// real middleware chain + controller.Relay + AudioHelper against a mock
// upstream, then checks the per-call settlement, ledger identities and buyer
// balance (the same three-way reconciliation as relay_integration_test.go and
// image_relay_test.go).

import (
	"bytes"
	"encoding/binary"
	"fmt"
	"io"
	"mime/multipart"
	"net/http"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/marketplace"
	relayconstant "github.com/QuantumNous/new-api/relay/constant"
)

const (
	itAudioSpeechModel    = "gpt-4o-mini-tts"
	itAudioSpeechUpstream = "gpt-4o-mini-tts-upstream"
	itAudioASRModel       = "whisper-1"
	itAudioASRUpstream    = "whisper-1-upstream"
	// itAudioUnit is the model pool's official per-call price in 微元/次
	// (¥1.50 per call).
	itAudioUnit = 1_500_000
)

// audioTestMP3 is a minimal MP3 payload (ID3 header + one frame sync). It is
// enough for the TTS handler and the marketplace empty/usable observation.
var audioTestMP3 = []byte("ID3\x04\x00\x00\x00\x00\x00\x00\xff\xfb\x90\x00\x00\x00\x00")

// audioTestWAV builds a minimal 16-bit PCM mono WAV body used as the uploaded
// file of the transcription request.
func audioTestWAV() []byte {
	const sampleRate = 8000
	const frames = 800
	dataSize := frames * 2
	raw := make([]byte, 44+dataSize)
	copy(raw[0:4], "RIFF")
	binary.LittleEndian.PutUint32(raw[4:8], uint32(36+dataSize))
	copy(raw[8:12], "WAVE")
	copy(raw[12:16], "fmt ")
	binary.LittleEndian.PutUint32(raw[16:20], 16)
	binary.LittleEndian.PutUint16(raw[20:22], 1) // PCM
	binary.LittleEndian.PutUint16(raw[22:24], 1) // mono
	binary.LittleEndian.PutUint32(raw[24:28], sampleRate)
	binary.LittleEndian.PutUint32(raw[28:32], sampleRate*2)
	binary.LittleEndian.PutUint16(raw[32:34], 2)
	binary.LittleEndian.PutUint16(raw[34:36], 16)
	copy(raw[36:40], "data")
	binary.LittleEndian.PutUint32(raw[40:44], uint32(dataSize))
	return raw
}

// addAudioModel registers the audio model in the model pool with the canonical
// audio capability and a per-call unit.
func (h *mpHarness) addAudioModel(modelName string, unit int64) {
	h.t.Helper()
	require.NoError(h.t, h.db.Create(&marketplace.ModelPool{
		Name:                 modelName,
		OriginVendor:         "openai",
		Capabilities:         `["audio"]`,
		Aliases:              `[]`,
		VerifyPrompt:         "",
		Status:               marketplace.PoolStatusActive,
		PerCallPriceMicro:    unit,
		PlazaMultiplierMilli: 1000,
	}).Error)
}

// addAudioKey adds the audio model to the buyer key.
func (h *mpHarness) addAudioKey(modelName string, capMilli int64) {
	h.t.Helper()
	require.NoError(h.t, h.db.Create(&marketplace.KeyModel{
		TokenID:       int64(h.tokenID),
		Model:         modelName,
		PriceCapMilli: capMilli,
	}).Error)
}

// addAudioChannel registers an OpenAI-adaptor channel pool row plus the audio
// model's verified sellable qualification.
func (h *mpHarness) addAudioChannel(slug, modelName, upstreamModel string, coefficientMilli int64, protocols string, passthrough bool) {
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
		Model:            modelName,
		CoefficientMilli: coefficientMilli,
		Verified:         true,
		FingerprintRatio: 1.0,
		Status:           marketplace.PoolStatusActive,
	}).Error)
}

// addAudioListing creates one live listing for the audio model with the
// standard-model → upstream-model mapping installed as CreateListing does.
func (h *mpHarness) addAudioListing(vendor, modelName, mockURL, sellerKey, upstreamModel string, multiplierMilli int64) marketplace.Listing {
	h.t.Helper()
	return h.addListingWithMapping(vendor, modelName, mockURL, sellerKey, multiplierMilli,
		map[string]string{modelName: upstreamModel})
}

// audioMarket is the smallest working supply for one audio model: the pool
// model, a verified OpenAI-adaptor official channel, the buyer key entry and a
// live listing.
func (h *mpHarness) audioMarket(modelName, mockURL, sellerKey, upstreamModel string, coefficientMilli, multiplierMilli, unit int64) marketplace.Listing {
	h.t.Helper()
	h.addAudioModel(modelName, unit)
	h.addAudioKey(modelName, 0)
	h.addAudioChannel("openai", modelName, upstreamModel, coefficientMilli,
		`{"openai":"https://api.openai.com/v1"}`, true)
	return h.addAudioListing("openai", modelName, mockURL, sellerKey, upstreamModel, multiplierMilli)
}

// --- mock upstream handlers -------------------------------------------------

// writeAudioSpeechSuccess answers a speech call with a real audio payload.
func writeAudioSpeechSuccess() http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "audio/mpeg")
		_, _ = w.Write(audioTestMP3)
	}
}

// writeAudioSpeechEmpty answers a 2xx with an empty audio body.
func writeAudioSpeechEmpty() http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "audio/mpeg")
		w.WriteHeader(http.StatusOK)
	}
}

// writeAudioSpeechJSONError answers a 2xx whose body is a JSON error, not audio.
func writeAudioSpeechJSONError() http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, `{"error":{"message":"not audio"}}`)
	}
}

const audioTranscriptionSuccessBody = `{"text":"hello world","model":"whisper-1-upstream","usage":{"prompt_tokens":37,"completion_tokens":3,"total_tokens":40}}`

// writeAudioTranscriptionSuccess answers a transcription/translation call with
// a JSON transcript and usage tokens (display data only for per-call billing).
func writeAudioTranscriptionSuccess() http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, audioTranscriptionSuccessBody)
	}
}

// writeAudioTranscriptionEmptyText answers a 2xx JSON transcript with empty text.
func writeAudioTranscriptionEmptyText() http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = io.WriteString(w, `{"text":"   "}`)
	}
}

// --- requests ---------------------------------------------------------------

func audioSpeechBody(modelName string, n int) string {
	return fmt.Sprintf(`{"model":%q,"input":"hello there","voice":"alloy","n":%d,"stream_options":{"include_usage":true}}`,
		modelName, n)
}

func (h *mpHarness) doAudioSpeech(body string) chatResult {
	h.t.Helper()
	return h.doRelayURL(h.server.URL+"/v1/audio/speech", body, nil)
}

// newAudioMultipart builds the multipart body the buyer posts to
// /v1/audio/transcriptions or /v1/audio/translations.
func newAudioMultipart(t *testing.T, modelName, responseFormat string) (*bytes.Buffer, string) {
	t.Helper()
	var buf bytes.Buffer
	writer := multipart.NewWriter(&buf)
	require.NoError(t, writer.WriteField("model", modelName))
	if responseFormat != "" {
		require.NoError(t, writer.WriteField("response_format", responseFormat))
	}
	part, err := writer.CreateFormFile("file", "speech.wav")
	require.NoError(t, err)
	_, err = part.Write(audioTestWAV())
	require.NoError(t, err)
	require.NoError(t, writer.Close())
	return &buf, writer.FormDataContentType()
}

func (h *mpHarness) doAudioTranscription(modelName, responseFormat string) chatResult {
	h.t.Helper()
	body, contentType := newAudioMultipart(h.t, modelName, responseFormat)
	req, err := http.NewRequest(http.MethodPost, h.server.URL+"/v1/audio/transcriptions", body)
	require.NoError(h.t, err)
	req.Header.Set("Content-Type", contentType)
	req.Header.Set("Authorization", "Bearer sk-"+h.tokenKey)
	resp, err := h.client.Do(req)
	require.NoError(h.t, err)
	defer resp.Body.Close()
	data, err := io.ReadAll(resp.Body)
	require.NoError(h.t, err)
	return chatResult{status: resp.StatusCode, requestID: resp.Header.Get(common.RequestIdKey), body: data}
}

func (h *mpHarness) doAudioTranslation(modelName, responseFormat string) chatResult {
	h.t.Helper()
	body, contentType := newAudioMultipart(h.t, modelName, responseFormat)
	req, err := http.NewRequest(http.MethodPost, h.server.URL+"/v1/audio/translations", body)
	require.NoError(h.t, err)
	req.Header.Set("Content-Type", contentType)
	req.Header.Set("Authorization", "Bearer sk-"+h.tokenKey)
	resp, err := h.client.Do(req)
	require.NoError(h.t, err)
	defer resp.Body.Close()
	data, err := io.ReadAll(resp.Body)
	require.NoError(h.t, err)
	return chatResult{status: resp.StatusCode, requestID: resp.Header.Get(common.RequestIdKey), body: data}
}

// --- expected pricing / reconciliation --------------------------------------

// audioPricingContext mirrors marketplace.pricingContext for one audio model.
func (h *mpHarness) audioPricingContext(listing marketplace.Listing, modelName string) (originVendor string, coefficientMilli int64) {
	h.t.Helper()
	originVendor, coefficientMilli = listing.Vendor, 1000
	if m, ok := marketplace.ModelPoolByName(h.db, modelName); ok && m.OriginVendor != "" {
		originVendor = m.OriginVendor
	}
	if cm, ok := marketplace.ChannelModelFor(h.db, listing.Vendor, modelName); ok && cm.CoefficientMilli > 0 {
		coefficientMilli = cm.CoefficientMilli
	}
	return originVendor, coefficientMilli
}

// expectedAudioQuote recomputes the single Quote function's per-call answer for
// the recorded request (one call, pinned unit price).
func (h *mpHarness) expectedAudioQuote(rec marketplace.Request, listing marketplace.Listing, modelName string, unit int64) marketplace.QuoteResult {
	h.t.Helper()
	cal, err := marketplace.LoadCalendar(h.db)
	require.NoError(h.t, err)
	origin, coefficient := h.audioPricingContext(listing, modelName)
	quote, err := marketplace.Quote(h.db, cal, marketplace.QuoteInput{
		Model:                modelName,
		Vendor:               listing.Vendor,
		OriginVendor:         origin,
		CoefficientMilli:     coefficient,
		MultiplierMilli:      rec.MultiplierMilli,
		ModelMultiplierMilli: rec.ModelMultiplierMilli,
		At:                   rec.CreatedAt,
		CallCount:            1,
		PerCallPriceMicro:    unit,
	})
	require.NoError(h.t, err)
	return quote
}

// reconcileAudioSuccess asserts the per-call audio success invariants:
// mp_requests priced by the single Quote function with ToolDebit carrying the
// per-call charge, the four-row ledger identity, and the buyer wallet debited by
// exactly the quote total.
func (h *mpHarness) reconcileAudioSuccess(requestID string, listing marketplace.Listing, modelName string, unit int64) marketplace.Request {
	h.t.Helper()
	rec := h.recordOf(requestID)
	assert.Equal(h.t, marketplace.RequestSuccess, rec.Status)
	assert.Equal(h.t, listing.ID, rec.ListingID)
	assert.Equal(h.t, modelName, rec.Model)
	assert.Equal(h.t, listing.MultiplierMilli, rec.MultiplierMilli)
	assert.Equal(h.t, marketplace.TierFlat, rec.Tier)
	assert.Zero(h.t, rec.PriceVersion, "per-call pricing pins no token price-book version")
	assert.Zero(h.t, rec.TokenDebitMicro, "per-call audio has no token debit")
	assert.Zero(h.t, rec.SearchCount)
	assert.Zero(h.t, rec.FetchCount)

	quote := h.expectedAudioQuote(rec, listing, modelName, unit)
	assert.Equal(h.t, quote.ModelMultiplierMilli, rec.ModelMultiplierMilli)
	assert.Zero(h.t, quote.TokenDebit)
	assert.Equal(h.t, int64(quote.ToolDebit), rec.ToolDebitMicro)
	assert.Equal(h.t, int64(quote.TotalDebit), rec.TotalDebitMicro)
	assert.Equal(h.t, int64(quote.OfficialCost), rec.OfficialCostMicro)
	assert.Equal(h.t, unit, int64(quote.OfficialCost), "official cost is one call × the model pool per-call price")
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
	assert.Zero(h.t, buyerDebit.AmountMicro, "per-call audio carries no token debit")
	toolDebit, ok := rows[marketplace.EntryToolDebit]
	require.True(h.t, ok, "tool_debit row carries the per-call audio charge")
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
// speech and transcription per-call pricing
// ---------------------------------------------------------------------------

func TestRelayIT_AudioSpeechPerCallPricing(t *testing.T) {
	h := newMPHarness(t, itBuyerQuota)
	upstream := newMockUpstream(t, writeAudioSpeechSuccess())
	listing := h.audioMarket(itAudioSpeechModel, upstream.url(), "sk-seller-audio-speech", itAudioSpeechUpstream, 500, 800, itAudioUnit)
	// The unknown n/stream_options/max_tokens fields in the speech body are not
	// audio multipliers: the request is billed exactly once and those chat-only
	// fields never reach the upstream.
	res := h.doAudioSpeech(audioSpeechBody(itAudioSpeechModel, 3))

	require.Equal(t, http.StatusOK, res.status, string(res.body))
	require.Equal(t, 1, upstream.callCount())
	assert.Equal(t, "/v1/audio/speech", upstream.path(0))
	assert.Equal(t, "Bearer sk-seller-audio-speech", upstream.auth(0))
	assert.Equal(t, "application/json", upstream.header(0, "Content-Type"))
	upBody := upstream.body(0)
	assert.Contains(t, upBody, `"model":"`+itAudioSpeechUpstream+`"`, "the mapped upstream model id must be sent")
	assert.Contains(t, upBody, `"input":"hello there"`)
	assert.Contains(t, upBody, `"voice":"alloy"`)
	assert.NotContains(t, upBody, `"stream_options"`, "chat-only fields must not be injected into an audio body")
	assert.NotContains(t, upBody, `"n":`, "n is not an audio multiplier and must not be forwarded")
	assert.NotContains(t, upBody, `"max_tokens"`)
	assert.NotContains(t, upBody, "sk-seller-audio-speech")
	assert.NotContains(t, string(res.body), "sk-seller-audio-speech")
	assert.NotContains(t, string(res.body), h.tokenKey)
	assert.Equal(t, audioTestMP3, res.body, "the audio bytes must pass through unchanged")

	// 1 call × ¥1.50 × 0.8 listing × 0.5 coefficient = ¥0.60.
	rec := h.reconcileAudioSuccess(res.requestID, listing, itAudioSpeechModel, itAudioUnit)
	assert.Equal(t, string(relayconstant.EndpointOpenAIAudioSpeech), rec.Endpoint)
	assert.Equal(t, int64(600_000), rec.TotalDebitMicro)
	assert.Empty(t, rec.UpstreamModel, "binary audio carries no upstream model echo")
	assert.Zero(t, rec.InputTokens, "per-call audio records no token estimate")
	// The TTS handler estimates a display-only output token count from the
	// audio bytes; it never enters the per-call charge.
	assert.Equal(t, int64(1), rec.OutputTokens)
	assert.False(t, rec.UsageEstimated)
	hops := hopEvents(hopsOf(t, rec))
	assert.Contains(t, hops, marketplace.HopEventCallCount)
}

func TestRelayIT_AudioTranscriptionAndTranslationPerCall(t *testing.T) {
	cases := []struct {
		name          string
		path          string
		endpoint      string
		doRequest     func(h *mpHarness) chatResult
		speechUpModel string
	}{
		{
			name: "transcriptions multipart", path: "/v1/audio/transcriptions",
			endpoint: string(relayconstant.EndpointOpenAIAudioTranscription),
			doRequest: func(h *mpHarness) chatResult {
				return h.doAudioTranscription(itAudioASRModel, "json")
			},
			speechUpModel: itAudioASRUpstream,
		},
		{
			name: "translations multipart", path: "/v1/audio/translations",
			endpoint: string(relayconstant.EndpointOpenAIAudioTranslation),
			doRequest: func(h *mpHarness) chatResult {
				return h.doAudioTranslation(itAudioASRModel, "json")
			},
			speechUpModel: itAudioASRUpstream,
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			h := newMPHarness(t, itBuyerQuota)
			upstream := newMockUpstream(t, writeAudioTranscriptionSuccess())
			listing := h.audioMarket(itAudioASRModel, upstream.url(), "sk-seller-audio-asr", itAudioASRUpstream, 1000, 1000, itAudioUnit)
			res := tc.doRequest(h)

			require.Equal(t, http.StatusOK, res.status, string(res.body))
			require.Equal(t, 1, upstream.callCount())
			assert.Equal(t, tc.path, upstream.path(0))
			assert.Equal(t, "Bearer sk-seller-audio-asr", upstream.auth(0))
			assert.Contains(t, upstream.header(0, "Content-Type"), "multipart/form-data")
			upBody := upstream.body(0)
			assert.Contains(t, upBody, `name="model"`)
			assert.Contains(t, upBody, itAudioASRUpstream, "the converted multipart body must carry the mapped model")
			assert.NotContains(t, upBody, "\r\n\r\n"+itAudioASRModel+"\r\n")
			assert.Contains(t, upBody, `name="file"; filename="speech.wav"`)
			assert.Contains(t, upBody, `name="response_format"`)
			assert.NotContains(t, string(res.body), "sk-seller-audio-asr")
			assert.Contains(t, string(res.body), `"text":"hello world"`)
			assert.Contains(t, string(res.body), `"model":"`+itAudioASRModel+`"`, "the upstream model id must be rewritten to the standard id")
			assert.NotContains(t, string(res.body), itAudioASRUpstream)

			// Usage tokens are display-only; 1 call × ¥1.50 × 1.0 × 1.0 = ¥1.50.
			rec := h.reconcileAudioSuccess(res.requestID, listing, itAudioASRModel, itAudioUnit)
			assert.Equal(t, tc.endpoint, rec.Endpoint)
			assert.Equal(t, int64(itAudioUnit), rec.TotalDebitMicro)
			assert.Equal(t, itAudioASRUpstream, rec.UpstreamModel)
			assert.Equal(t, int64(37), rec.InputTokens)
			assert.Equal(t, int64(3), rec.OutputTokens)
			assert.False(t, rec.UsageEstimated)
			assert.Contains(t, hopEvents(hopsOf(t, rec)), marketplace.HopEventCallCount)
		})
	}
}

// ---------------------------------------------------------------------------
// model multiplier / channel coefficient
// ---------------------------------------------------------------------------

func TestRelayIT_AudioModelMultiplierOverride(t *testing.T) {
	h := newMPHarness(t, itBuyerQuota)
	upstream := newMockUpstream(t, writeAudioSpeechSuccess())
	// Listing base multiplier 1000; the per-model override is 400.
	listing := h.audioMarket(itAudioSpeechModel, upstream.url(), "sk-seller-audio-mult", itAudioSpeechUpstream, 500, 1000, itAudioUnit)
	require.NoError(t, h.db.Create(&marketplace.ListingModel{
		ListingID:       listing.ID,
		Model:           itAudioSpeechModel,
		MultiplierMilli: 400,
		Enabled:         true,
	}).Error)

	res := h.doAudioSpeech(audioSpeechBody(itAudioSpeechModel, 1))
	require.Equal(t, http.StatusOK, res.status, string(res.body))
	// 1 call × ¥1.50 × 0.4 override × 0.5 coefficient = ¥0.30.
	rec := h.reconcileAudioSuccess(res.requestID, listing, itAudioSpeechModel, itAudioUnit)
	assert.Equal(t, int64(400), rec.ModelMultiplierMilli)
	assert.Equal(t, int64(1000), rec.MultiplierMilli)
	assert.Equal(t, int64(300_000), rec.TotalDebitMicro)
	assert.Equal(t, int64(itAudioUnit), rec.OfficialCostMicro)
}

// ---------------------------------------------------------------------------
// empty response / upstream failure / balance / supply constraints
// ---------------------------------------------------------------------------

func TestRelayIT_AudioEmptyResponsesRefund(t *testing.T) {
	t.Run("empty speech body refunds", func(t *testing.T) {
		h := newMPHarness(t, itBuyerQuota)
		upstream := newMockUpstream(t, writeAudioSpeechEmpty())
		listing := h.audioMarket(itAudioSpeechModel, upstream.url(), "sk-seller-audio-empty", itAudioSpeechUpstream, 1000, 1000, itAudioUnit)
		res := h.doAudioSpeech(audioSpeechBody(itAudioSpeechModel, 1))
		require.Equal(t, http.StatusOK, res.status, string(res.body))
		rec := h.reconcileFailed(res.requestID)
		assert.Equal(t, listing.ID, rec.ListingID)
		assert.Contains(t, hopEvents(hopsOf(t, rec)), marketplace.HopEventZeroOutput)
		assert.Contains(t, hopEvents(hopsOf(t, rec)), marketplace.HopEventCallCount)
		assert.Zero(t, rec.InputTokens)
		assert.Zero(t, rec.OutputTokens)
	})

	t.Run("2xx JSON error body that is not audio refunds", func(t *testing.T) {
		h := newMPHarness(t, itBuyerQuota)
		upstream := newMockUpstream(t, writeAudioSpeechJSONError())
		h.audioMarket(itAudioSpeechModel, upstream.url(), "sk-seller-audio-json", itAudioSpeechUpstream, 1000, 1000, itAudioUnit)
		res := h.doAudioSpeech(audioSpeechBody(itAudioSpeechModel, 1))
		require.Equal(t, http.StatusOK, res.status, string(res.body))
		rec := h.reconcileFailed(res.requestID)
		assert.Contains(t, hopEvents(hopsOf(t, rec)), marketplace.HopEventZeroOutput)
	})

	t.Run("transcription with empty text refunds", func(t *testing.T) {
		h := newMPHarness(t, itBuyerQuota)
		upstream := newMockUpstream(t, writeAudioTranscriptionEmptyText())
		h.audioMarket(itAudioASRModel, upstream.url(), "sk-seller-audio-empty-asr", itAudioASRUpstream, 1000, 1000, itAudioUnit)
		res := h.doAudioTranscription(itAudioASRModel, "json")
		require.Equal(t, http.StatusOK, res.status, string(res.body))
		rec := h.reconcileFailed(res.requestID)
		assert.Contains(t, hopEvents(hopsOf(t, rec)), marketplace.HopEventZeroOutput)
		assert.Contains(t, hopEvents(hopsOf(t, rec)), marketplace.HopEventCallCount)
	})
}

func TestRelayIT_AudioUpstreamFailureRefunds(t *testing.T) {
	h := newMPHarness(t, itBuyerQuota)
	upstream := newMockUpstream(t, writeUpstreamError(http.StatusInternalServerError, "audio backend broke", "server_error"))
	listing := h.audioMarket(itAudioSpeechModel, upstream.url(), "sk-seller-audio-fail", itAudioSpeechUpstream, 1000, 1000, itAudioUnit)

	res := h.doAudioSpeech(audioSpeechBody(itAudioSpeechModel, 1))
	assert.Equal(t, http.StatusServiceUnavailable, res.status, string(res.body))
	// One initial attempt plus the single in-place retry (§3.7).
	assert.Equal(t, 2, upstream.callCount())
	assert.Equal(t, "/v1/audio/speech", upstream.path(0))
	assert.Equal(t, "/v1/audio/speech", upstream.path(1))
	assert.NotContains(t, string(res.body), "sk-seller-audio-fail")

	rec := h.reconcileFailed(res.requestID)
	assert.Equal(t, listing.ID, rec.ListingID)
	assert.Contains(t, hopEvents(hopsOf(t, rec)), marketplace.HopEventInPlaceRetry)
}

func TestRelayIT_AudioSwitchListingOn500(t *testing.T) {
	h := newMPHarness(t, itBuyerQuota)
	first := newMockUpstream(t, writeUpstreamError(http.StatusInternalServerError, "first broke", "server_error"))
	second := newMockUpstream(t, writeAudioSpeechSuccess())
	h.addAudioModel(itAudioSpeechModel, itAudioUnit)
	h.addAudioKey(itAudioSpeechModel, 0)
	h.addAudioChannel("openai", itAudioSpeechModel, itAudioSpeechUpstream, 500, `{"openai":"https://api.openai.com/v1"}`, true)
	// Selector picks the cheaper listing first.
	h.addAudioListing("openai", itAudioSpeechModel, first.url(), "sk-seller-audio-first", itAudioSpeechUpstream, 500)
	listingB := h.addAudioListing("openai", itAudioSpeechModel, second.url(), "sk-seller-audio-second", itAudioSpeechUpstream, 1000)

	res := h.doAudioSpeech(audioSpeechBody(itAudioSpeechModel, 1))
	require.Equal(t, http.StatusOK, res.status, string(res.body))
	assert.Equal(t, 1, first.callCount())
	assert.Equal(t, 1, second.callCount())
	assert.Equal(t, "/v1/audio/speech", second.path(0))
	assert.Equal(t, "Bearer sk-seller-audio-second", second.auth(0))
	assert.NotContains(t, string(res.body), "sk-seller-audio-second")

	// 1 call × ¥1.50 × 1.0 × 0.5 = ¥0.75 on the winning listing.
	rec := h.reconcileAudioSuccess(res.requestID, listingB, itAudioSpeechModel, itAudioUnit)
	assert.Equal(t, listingB.ID, rec.ListingID)
	assert.Equal(t, int64(750_000), rec.TotalDebitMicro)
	hops := hopsOf(t, rec)
	assert.Contains(t, hopEvents(hops), marketplace.HopEventSwitch)
	assert.Contains(t, hopEvents(hops), marketplace.HopEventCallCount)
}

func TestRelayIT_AudioInsufficientBalance(t *testing.T) {
	h := newMPHarness(t, 1_000) // far below one audio call's ¥1.50 pre-freeze
	upstream := newMockUpstream(t, writeAudioSpeechSuccess())
	h.audioMarket(itAudioSpeechModel, upstream.url(), "sk-seller-audio-poor", itAudioSpeechUpstream, 1000, 1000, itAudioUnit)

	res := h.doAudioSpeech(audioSpeechBody(itAudioSpeechModel, 1))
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

func TestRelayIT_AudioRequiresPerCallPrice(t *testing.T) {
	h := newMPHarness(t, itBuyerQuota)
	upstream := newMockUpstream(t, writeAudioSpeechSuccess())
	// Model pool row exists but has PerCallPriceMicro = 0: audio requests must
	// fail loudly instead of falling back to token pricing.
	h.addAudioModel(itAudioSpeechModel, 0)
	h.addAudioKey(itAudioSpeechModel, 0)
	h.addAudioChannel("openai", itAudioSpeechModel, itAudioSpeechUpstream, 1000, `{"openai":"https://api.openai.com/v1"}`, true)
	h.addAudioListing("openai", itAudioSpeechModel, upstream.url(), "sk-seller-audio-noprice", itAudioSpeechUpstream, 1000)

	res := h.doAudioSpeech(audioSpeechBody(itAudioSpeechModel, 1))
	assert.Equal(t, http.StatusBadRequest, res.status, string(res.body))
	assert.Contains(t, string(res.body), "no covering price")
	assert.Equal(t, 0, upstream.callCount())
	assert.Equal(t, h.startQuota, h.buyerQuota())
	rec := h.recordOf(res.requestID)
	assert.Equal(t, marketplace.RequestFailed, rec.Status)
	assert.Zero(t, rec.TotalDebitMicro)
}

func TestRelayIT_AudioRejectsUnsupportedChannelAndEndpoint(t *testing.T) {
	t.Run("deepseek adaptor cannot serve audio", func(t *testing.T) {
		h := newMPHarness(t, itBuyerQuota)
		upstream := newMockUpstream(t, writeAudioSpeechSuccess())
		h.addAudioModel(itAudioSpeechModel, itAudioUnit)
		h.addAudioKey(itAudioSpeechModel, 0)
		require.NoError(t, h.db.Create(&marketplace.ChannelModel{
			ChannelSlug: "deepseek", UpstreamModel: itAudioSpeechUpstream, Model: itAudioSpeechModel,
			CoefficientMilli: 1000, Verified: true, FingerprintRatio: 1.0, Status: marketplace.PoolStatusActive,
		}).Error)
		h.addAudioListing("deepseek", itAudioSpeechModel, upstream.url(), "sk-seller-audio-deepseek", itAudioSpeechUpstream, 1000)

		res := h.doAudioSpeech(audioSpeechBody(itAudioSpeechModel, 1))
		assert.Equal(t, http.StatusServiceUnavailable, res.status, string(res.body))
		assert.Equal(t, 0, upstream.callCount())
		assert.Equal(t, h.startQuota, h.buyerQuota())
	})
	t.Run("channel with only an anthropic base serves no audio endpoint", func(t *testing.T) {
		h := newMPHarness(t, itBuyerQuota)
		upstream := newMockUpstream(t, writeAudioSpeechSuccess())
		h.addAudioModel(itAudioSpeechModel, itAudioUnit)
		h.addAudioKey(itAudioSpeechModel, 0)
		h.addAudioChannel("anthropic-only", itAudioSpeechModel, itAudioSpeechUpstream, 1000,
			`{"anthropic":"https://api.anthropic.com"}`, true)
		h.addAudioListing("anthropic-only", itAudioSpeechModel, upstream.url(), "sk-seller-audio-anth", itAudioSpeechUpstream, 1000)

		res := h.doAudioSpeech(audioSpeechBody(itAudioSpeechModel, 1))
		assert.Equal(t, http.StatusServiceUnavailable, res.status, string(res.body))
		assert.Equal(t, 0, upstream.callCount())
		assert.Equal(t, h.startQuota, h.buyerQuota())
	})
	t.Run("workbuddy adaptor is excluded from audio selection", func(t *testing.T) {
		h := newMPHarness(t, itBuyerQuota)
		upstream := newMockUpstream(t, writeAudioSpeechSuccess())
		h.addAudioModel(itAudioSpeechModel, itAudioUnit)
		h.addAudioKey(itAudioSpeechModel, 0)
		require.NoError(t, h.db.Create(&marketplace.ChannelModel{
			ChannelSlug: marketplace.VendorWorkBuddy, UpstreamModel: itAudioSpeechUpstream, Model: itAudioSpeechModel,
			CoefficientMilli: 1000, Verified: true, FingerprintRatio: 1.0, Status: marketplace.PoolStatusActive,
		}).Error)
		h.addAudioListing(marketplace.VendorWorkBuddy, itAudioSpeechModel, upstream.url(), "sk-seller-audio-wb", itAudioSpeechUpstream, 1000)

		res := h.doAudioSpeech(audioSpeechBody(itAudioSpeechModel, 1))
		assert.Equal(t, http.StatusServiceUnavailable, res.status, string(res.body))
		assert.Equal(t, 0, upstream.callCount(), "WorkBuddy only aggregates streamed chat and cannot serve audio")
		assert.Equal(t, h.startQuota, h.buyerQuota())
	})
}
