package marketplace

import (
	"net/http"
	"net/http/httptest"
	"net/url"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/QuantumNous/new-api/relaykit/types"
)

func TestClassifyModelUnavailable(t *testing.T) {
	cases := []struct {
		name string
		err  *types.NewAPIError
		want relayErrorClass
	}{
		{"404 without a code", types.WithOpenAIError(types.OpenAIError{Message: "not found"}, http.StatusNotFound), relayErrorClassModelUnavailable},
		{"explicit model_not_found", types.WithOpenAIError(types.OpenAIError{Message: "model not found", Code: "model_not_found"}, http.StatusBadRequest), relayErrorClassModelUnavailable},
		{"dashscope model.accessdenied", types.WithOpenAIError(types.OpenAIError{Message: "access denied", Code: "Model.AccessDenied"}, http.StatusForbidden), relayErrorClassModelUnavailable},
		{"zhipu 1211", types.WithOpenAIError(types.OpenAIError{Message: "model not exist", Code: "1211"}, http.StatusBadRequest), relayErrorClassModelUnavailable},
		{"buyer tools 400 is not a model failure", types.WithOpenAIError(types.OpenAIError{
			Message: "This model does not support tools", Type: "invalid_request_error", Code: "invalid_request_error",
		}, http.StatusBadRequest), relayErrorClassContent},
		{"buyer image 400 is not a model failure", types.WithOpenAIError(types.OpenAIError{
			Message: "This model does not support image input", Type: "invalid_request_error", Code: "invalid_request_error",
		}, http.StatusBadRequest), relayErrorClassContent},
		{"403 insufficient balance stays balance", types.WithOpenAIError(types.OpenAIError{
			Message: "insufficient balance", Code: "insufficient_quota",
		}, http.StatusForbidden), relayErrorClassBalance},
		{"401 stays auth", types.WithOpenAIError(types.OpenAIError{
			Message: "invalid api key", Type: "authentication_error", Code: "invalid_api_key",
		}, http.StatusUnauthorized), relayErrorClassAuth},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			assert.Equal(t, tc.want, classifyRelayError(tc.err))
		})
	}
}

func TestProbeIndicatesModelUnavailable(t *testing.T) {
	cases := []struct {
		name    string
		status  int
		message string
		want    bool
	}{
		{"404 always", http.StatusNotFound, "", true},
		{"model not found text", http.StatusBadRequest, "model not found", true},
		{"model not activated", http.StatusBadRequest, "模型未开通", true},
		{"tools unsupported text is buyer-parameter wording", http.StatusBadRequest, "model does not support tools", false},
		{"balance is not a model failure", http.StatusForbidden, "insufficient balance", false},
		{"rate limit is not a model failure", http.StatusTooManyRequests, "rate limit exceeded", false},
		{"auth is not a model failure", http.StatusUnauthorized, "invalid api key", false},
		{"unrelated 500", http.StatusInternalServerError, "internal error", false},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			assert.Equal(t, tc.want, probeIndicatesModelUnavailable(tc.status, tc.message))
		})
	}
}

func TestSanitizeUpstreamMessage(t *testing.T) {
	raw := `{"error":{"message":"model not found for sk-abcdefgh12345678\n"}}`
	got := sanitizeUpstreamMessage(raw, "sk-abcdefgh12345678")
	assert.Equal(t, "model not found for sk-***", got)
	assert.NotContains(t, got, "\n")
	assert.NotContains(t, got, "sk-abcdefgh")
}

func TestDisableAndRestoreModel(t *testing.T) {
	db := newListingTestDB(t)
	key := uniqueTestKey("sk-model-health")
	listing, err := CreateListing(db, CreateListingInput{
		SellerID:        10023,
		VendorID:        SeedVendorDeepSeek,
		APIKey:          key,
		Models:          []string{"deepseek-flash"},
		MultiplierMilli: 500,
	})
	require.NoError(t, err)
	require.NoError(t, db.Model(&Listing{}).Where("id = ?", listing.ID).
		Update("status", ListingLive).Error)

	now := time.Now()
	require.NoError(t, DisableListingModel(db, listing.ID, "deepseek-flash", "model_not_found",
		"not found", http.StatusNotFound, "model not found upstream", now))

	var row ListingModel
	require.NoError(t, db.Where("listing_id = ? AND model = ?", listing.ID, "deepseek-flash").Take(&row).Error)
	assert.False(t, row.Enabled)
	assert.True(t, row.AutoDisabled)
	assert.Equal(t, "model_not_found", row.DisabledReason)
	assert.Equal(t, http.StatusNotFound, row.DisabledHTTPStatus)
	assert.Equal(t, "model not found upstream", row.DisabledUpstreamMessage)

	// The model is gone from the buyer-facing supply.
	overrides := loadListingModelOverrides(db, []int64{listing.ID}, now)
	assert.False(t, overrides.modelEnabled(listing.ID, "deepseek-flash"))

	// Restore runs a platform probe; the mock answers 200.
	h := allGreenHandler()
	h.wantAuth = "Bearer " + key
	srv, _ := newVendorServer(t, h)
	target, err := url.Parse(srv.URL)
	require.NoError(t, err)
	restore := setSellerVerifyClientForTest(&http.Client{Transport: rewriteTransport{target: target}})
	t.Cleanup(restore)

	result, err := RestoreAutoDisabledModels(db, listing.ID, listing.SellerID, time.Now())
	require.NoError(t, err)
	assert.Equal(t, 1, result.Restored)
	assert.Empty(t, result.StillFailing)
	require.NoError(t, db.Where("listing_id = ? AND model = ?", listing.ID, "deepseek-flash").Take(&row).Error)
	assert.True(t, row.Enabled)
	assert.False(t, row.AutoDisabled)

	// A failing probe keeps the model disabled and reports why.
	require.NoError(t, DisableListingModel(db, listing.ID, "deepseek-flash", "model_not_found",
		"not found", http.StatusNotFound, "model not found upstream", time.Now()))
	h.chatStatus = http.StatusNotFound
	h.chatBody = `{"error":{"message":"model not found"}}`
	result, err = RestoreAutoDisabledModels(db, listing.ID, listing.SellerID, time.Now())
	require.NoError(t, err)
	assert.Zero(t, result.Restored)
	require.Len(t, result.StillFailing, 1)
	assert.Equal(t, "deepseek-flash", result.StillFailing[0].Model)
	require.NoError(t, db.Where("listing_id = ? AND model = ?", listing.ID, "deepseek-flash").Take(&row).Error)
	assert.False(t, row.Enabled)
	assert.Equal(t, "restore_failed", row.DisabledReason)
}

func TestVerifyModelAvailabilityDisablesOnProbeFailure(t *testing.T) {
	db := newListingTestDB(t)
	key := uniqueTestKey("sk-model-probe")
	listing, err := CreateListing(db, CreateListingInput{
		SellerID:        10023,
		VendorID:        SeedVendorDeepSeek,
		APIKey:          key,
		Models:          []string{"deepseek-flash"},
		MultiplierMilli: 500,
	})
	require.NoError(t, err)
	require.NoError(t, db.Model(&Listing{}).Where("id = ?", listing.ID).
		Update("status", ListingLive).Error)

	h := allGreenHandler()
	h.wantAuth = "Bearer " + key
	h.chatStatus = http.StatusNotFound
	h.chatBody = `{"error":{"message":"model not found"}}`
	srv, _ := newVendorServer(t, h)
	target, err := url.Parse(srv.URL)
	require.NoError(t, err)
	restore := setSellerVerifyClientForTest(&http.Client{Transport: rewriteTransport{target: target}})
	t.Cleanup(restore)

	verifyModelAvailabilityAsync(db, listing.ID, "deepseek-flash")
	var row ListingModel
	require.NoError(t, db.Where("listing_id = ? AND model = ?", listing.ID, "deepseek-flash").Take(&row).Error)
	assert.False(t, row.Enabled)
	assert.True(t, row.AutoDisabled)

	// A second run within ten minutes is deduplicated by the probe record.
	var before int64
	require.NoError(t, db.Model(&Probe{}).Where("listing_id = ? AND type = ?", listing.ID, ProbeTypeModelCheck).Count(&before).Error)
	verifyModelAvailabilityAsync(db, listing.ID, "deepseek-flash")
	var after int64
	require.NoError(t, db.Model(&Probe{}).Where("listing_id = ? AND type = ?", listing.ID, ProbeTypeModelCheck).Count(&after).Error)
	assert.Equal(t, before, after)
}

func TestPatrolDisablesModelAfterTwoFailures(t *testing.T) {
	db := newListingTestDB(t)
	key := uniqueTestKey("sk-patrol-model")
	listing, err := CreateListing(db, CreateListingInput{
		SellerID:        10023,
		VendorID:        SeedVendorDeepSeek,
		APIKey:          key,
		Models:          []string{"deepseek-flash"},
		MultiplierMilli: 500,
	})
	require.NoError(t, err)
	require.NoError(t, db.Model(&Listing{}).Where("id = ?", listing.ID).
		Update("status", ListingLive).Error)

	h := allGreenHandler()
	h.wantAuth = "Bearer " + key
	h.chatStatus = http.StatusNotFound
	h.chatBody = `{"error":{"message":"模型不存在"}}`
	srv, _ := newVendorServer(t, h)
	target, err := url.Parse(srv.URL)
	require.NoError(t, err)
	client := &http.Client{Transport: rewriteTransport{target: target}}

	// First failure is not enough: the listing stays live and the model stays on.
	require.NoError(t, patrolLiveListingsWithClient(db, client, time.Now()))
	row, err := GetListing(db, listing.ID)
	require.NoError(t, err)
	assert.Equal(t, ListingLive, row.Status)
	var modelRow ListingModel
	require.NoError(t, db.Where("listing_id = ? AND model = ?", listing.ID, "deepseek-flash").Take(&modelRow).Error)
	assert.True(t, modelRow.Enabled)

	// Second consecutive failure disables only the model; the listing stays live.
	require.NoError(t, patrolLiveListingsWithClient(db, client, time.Now()))
	row, err = GetListing(db, listing.ID)
	require.NoError(t, err)
	assert.Equal(t, ListingLive, row.Status)
	require.NoError(t, db.Where("listing_id = ? AND model = ?", listing.ID, "deepseek-flash").Take(&modelRow).Error)
	assert.False(t, modelRow.Enabled)
	assert.True(t, modelRow.AutoDisabled)
	assert.Equal(t, "patrol_failed", modelRow.DisabledReason)
}

func TestVerifyModelAvailabilityKeepsModelOnProbeSuccess(t *testing.T) {
	db := newListingTestDB(t)
	key := uniqueTestKey("sk-model-probe-ok")
	listing, err := CreateListing(db, CreateListingInput{
		SellerID:        10023,
		VendorID:        SeedVendorDeepSeek,
		APIKey:          key,
		Models:          []string{"deepseek-flash"},
		MultiplierMilli: 500,
	})
	require.NoError(t, err)
	require.NoError(t, db.Model(&Listing{}).Where("id = ?", listing.ID).
		Update("status", ListingLive).Error)

	h := allGreenHandler()
	h.wantAuth = "Bearer " + key
	srv, _ := newVendorServer(t, h)
	target, err := url.Parse(srv.URL)
	require.NoError(t, err)
	restore := setSellerVerifyClientForTest(&http.Client{Transport: rewriteTransport{target: target}})
	t.Cleanup(restore)

	verifyModelAvailabilityAsync(db, listing.ID, "deepseek-flash")
	var row ListingModel
	require.NoError(t, db.Where("listing_id = ? AND model = ?", listing.ID, "deepseek-flash").Take(&row).Error)
	assert.True(t, row.Enabled, "a successful platform probe must not disable the model")
	assert.False(t, row.AutoDisabled)
}

// TestCapabilityModelHealthProbeAndRestore proves the relay-triggered
// availability probe and the restore probe follow the model's capability tags:
// an embedding model is checked on /v1/embeddings and never receives a chat
// probe, so a healthy model stays on, a failing one is disabled with the
// embedding failure reason, and a recovered one is restored.
func TestCapabilityModelHealthProbeAndRestore(t *testing.T) {
	db := newListingTestDB(t)
	key := uniqueTestKey("sk-cap-health")
	seedCapabilityModel(t, db, "embed-health", SeedVendorDeepSeek, `["embedding"]`)
	listing, err := CreateListing(db, CreateListingInput{
		SellerID:        10023,
		VendorID:        SeedVendorDeepSeek,
		APIKey:          key,
		Models:          []string{"embed-health"},
		MultiplierMilli: 300,
	})
	require.NoError(t, err)
	require.NoError(t, db.Model(&Listing{}).Where("id = ?", listing.ID).Update("status", ListingLive).Error)

	h := &capabilityMock{models: []string{"embed-health"}, chatStatus: http.StatusNotFound}
	srv := httptest.NewServer(h)
	t.Cleanup(srv.Close)
	target, err := url.Parse(srv.URL)
	require.NoError(t, err)
	restore := setSellerVerifyClientForTest(&http.Client{Transport: rewriteTransport{target: target}})
	defer restore()

	// Healthy embedding probe: the model stays enabled and chat is not called.
	verifyModelAvailabilityAsync(db, listing.ID, "embed-health")
	var row ListingModel
	require.NoError(t, db.Where("listing_id = ? AND model = ?", listing.ID, "embed-health").Take(&row).Error)
	assert.True(t, row.Enabled)
	assert.False(t, row.AutoDisabled)
	assert.Equal(t, int32(1), h.embeddingCalls.Load())
	assert.Zero(t, h.chatCalls.Load())
	var probe Probe
	require.NoError(t, db.Where("listing_id = ? AND type = ?", listing.ID, ProbeTypeModelCheck).
		Order("id DESC").Take(&probe).Error)
	assert.True(t, probe.OK)
	assert.NotContains(t, probe.Detail, key)

	// Move the probe outside the 10-minute dedup window and fail the embedding
	// endpoint: the model is auto-disabled with the truthful reason.
	require.NoError(t, db.Model(&Probe{}).Where("id = ?", probe.ID).
		Update("created_at", time.Now().Add(-time.Hour)).Error)
	h.embeddingStatus = http.StatusNotFound
	h.embeddingResp = `{"error":{"message":"model not found"}}`
	verifyModelAvailabilityAsync(db, listing.ID, "embed-health")
	require.NoError(t, db.Where("listing_id = ? AND model = ?", listing.ID, "embed-health").Take(&row).Error)
	assert.False(t, row.Enabled)
	assert.True(t, row.AutoDisabled)
	assert.Equal(t, "model_not_found", row.DisabledReason)
	assert.Contains(t, row.DisabledDetail, "模型不存在")
	assert.NotContains(t, row.DisabledDetail, key)
	assert.Equal(t, int32(2), h.embeddingCalls.Load())
	assert.Zero(t, h.chatCalls.Load())

	// Restore probes the embedding endpoint again and re-enables the model.
	h.embeddingStatus = 0
	h.embeddingResp = ""
	result, err := RestoreAutoDisabledModels(db, listing.ID, listing.SellerID, time.Now())
	require.NoError(t, err)
	assert.Equal(t, 1, result.Restored)
	assert.Empty(t, result.StillFailing)
	require.NoError(t, db.Where("listing_id = ? AND model = ?", listing.ID, "embed-health").Take(&row).Error)
	assert.True(t, row.Enabled)
	assert.False(t, row.AutoDisabled)
	assert.Equal(t, int32(3), h.embeddingCalls.Load())
	assert.Zero(t, h.chatCalls.Load())
}

// TestImageModelHealthProbeAndRestore proves the relay-triggered availability
// probe and the restore probe follow a per-call image model's capability: the
// image endpoint is called (never chat), a per-call-only model is sellable
// without a token price book, a model-specific failure disables it with the
// truthful reason, and a recovered probe re-enables it.
func TestImageModelHealthProbeAndRestore(t *testing.T) {
	db := newListingTestDB(t)
	key := uniqueTestKey("sk-image-health")
	seedPerCallImageModel(t, db, "image-health", SeedVendorDeepSeek, 2_000_000)
	listing, err := CreateListing(db, CreateListingInput{
		SellerID:        10023,
		VendorID:        SeedVendorDeepSeek,
		APIKey:          key,
		Models:          []string{"image-health"},
		MultiplierMilli: 300,
	})
	require.NoError(t, err)
	require.NoError(t, db.Model(&Listing{}).Where("id = ?", listing.ID).Update("status", ListingLive).Error)

	h := &capabilityMock{models: []string{"image-health"}, chatStatus: http.StatusNotFound}
	srv := httptest.NewServer(h)
	t.Cleanup(srv.Close)
	target, err := url.Parse(srv.URL)
	require.NoError(t, err)
	restore := setSellerVerifyClientForTest(&http.Client{Transport: rewriteTransport{target: target}})
	defer restore()

	// Healthy image probe: the model stays enabled and chat is not called.
	verifyModelAvailabilityAsync(db, listing.ID, "image-health")
	var row ListingModel
	require.NoError(t, db.Where("listing_id = ? AND model = ?", listing.ID, "image-health").Take(&row).Error)
	assert.True(t, row.Enabled)
	assert.False(t, row.AutoDisabled)
	assert.Equal(t, int32(1), h.imageCalls.Load())
	assert.Zero(t, h.chatCalls.Load())
	var probe Probe
	require.NoError(t, db.Where("listing_id = ? AND type = ?", listing.ID, ProbeTypeModelCheck).
		Order("id DESC").Take(&probe).Error)
	assert.True(t, probe.OK)
	assert.NotContains(t, probe.Detail, key)

	// Move the probe outside the 10-minute dedup window and fail the image
	// endpoint: the model is auto-disabled with the truthful reason.
	require.NoError(t, db.Model(&Probe{}).Where("id = ?", probe.ID).
		Update("created_at", time.Now().Add(-time.Hour)).Error)
	h.imageStatus = http.StatusNotFound
	h.imageResp = `{"error":{"message":"model not found"}}`
	verifyModelAvailabilityAsync(db, listing.ID, "image-health")
	require.NoError(t, db.Where("listing_id = ? AND model = ?", listing.ID, "image-health").Take(&row).Error)
	assert.False(t, row.Enabled)
	assert.True(t, row.AutoDisabled)
	assert.Equal(t, "model_not_found", row.DisabledReason)
	assert.Contains(t, row.DisabledDetail, "模型不存在")
	assert.NotContains(t, row.DisabledDetail, key)
	assert.Equal(t, int32(2), h.imageCalls.Load())
	assert.Zero(t, h.chatCalls.Load())

	// Restore probes the image endpoint again and re-enables the model.
	h.imageStatus = 0
	h.imageResp = ""
	result, err := RestoreAutoDisabledModels(db, listing.ID, listing.SellerID, time.Now())
	require.NoError(t, err)
	assert.Equal(t, 1, result.Restored)
	assert.Empty(t, result.StillFailing)
	require.NoError(t, db.Where("listing_id = ? AND model = ?", listing.ID, "image-health").Take(&row).Error)
	assert.True(t, row.Enabled)
	assert.False(t, row.AutoDisabled)
	assert.Equal(t, int32(3), h.imageCalls.Load())
	assert.Zero(t, h.chatCalls.Load())
}

// TestAudioModelHealthProbeAndRestore proves the relay-triggered availability
// probe and the restore probe follow a per-call audio model's capability: the
// speech endpoint is called first (never chat), an ASR failure falls back to
// transcription, a model-specific failure disables it with the truthful reason,
// and a recovered probe re-enables it.
func TestAudioModelHealthProbeAndRestore(t *testing.T) {
	db := newListingTestDB(t)
	key := uniqueTestKey("sk-audio-health")
	seedPerCallAudioModel(t, db, "audio-health", SeedVendorDeepSeek, 1_500_000)
	listing, err := CreateListing(db, CreateListingInput{
		SellerID:        10023,
		VendorID:        SeedVendorDeepSeek,
		APIKey:          key,
		Models:          []string{"audio-health"},
		MultiplierMilli: 300,
	})
	require.NoError(t, err)
	require.NoError(t, db.Model(&Listing{}).Where("id = ?", listing.ID).Update("status", ListingLive).Error)

	h := &capabilityMock{models: []string{"audio-health"}, chatStatus: http.StatusNotFound}
	srv := httptest.NewServer(h)
	t.Cleanup(srv.Close)
	target, err := url.Parse(srv.URL)
	require.NoError(t, err)
	restore := setSellerVerifyClientForTest(&http.Client{Transport: rewriteTransport{target: target}})
	defer restore()

	// Healthy audio probe: the model stays enabled, speech is called and chat is
	// not.
	verifyModelAvailabilityAsync(db, listing.ID, "audio-health")
	var row ListingModel
	require.NoError(t, db.Where("listing_id = ? AND model = ?", listing.ID, "audio-health").Take(&row).Error)
	assert.True(t, row.Enabled)
	assert.False(t, row.AutoDisabled)
	assert.Equal(t, int32(1), h.audioSpeechCalls.Load())
	assert.Zero(t, h.audioTranscriptionCalls.Load())
	assert.Zero(t, h.chatCalls.Load())
	var probe Probe
	require.NoError(t, db.Where("listing_id = ? AND type = ?", listing.ID, ProbeTypeModelCheck).
		Order("id DESC").Take(&probe).Error)
	assert.True(t, probe.OK)
	assert.Contains(t, probe.Detail, `"audio_mode":"speech"`)
	assert.NotContains(t, probe.Detail, key)

	// Move the probe outside the 10-minute dedup window and fail both speech and
	// transcription: the ASR fallback is exercised and the model is auto-disabled
	// with the truthful model-not-found reason.
	require.NoError(t, db.Model(&Probe{}).Where("id = ?", probe.ID).
		Update("created_at", time.Now().Add(-time.Hour)).Error)
	h.audioSpeechStatus = http.StatusNotFound
	h.audioSpeechResp = `{"error":{"message":"model not found"}}`
	h.audioTranscriptionStatus = http.StatusNotFound
	h.audioTranscriptionResp = `{"error":{"message":"model not found"}}`
	verifyModelAvailabilityAsync(db, listing.ID, "audio-health")
	require.NoError(t, db.Where("listing_id = ? AND model = ?", listing.ID, "audio-health").Take(&row).Error)
	assert.False(t, row.Enabled)
	assert.True(t, row.AutoDisabled)
	assert.Equal(t, "model_not_found", row.DisabledReason)
	assert.Contains(t, row.DisabledDetail, "模型不存在")
	assert.NotContains(t, row.DisabledDetail, key)
	assert.Equal(t, int32(2), h.audioSpeechCalls.Load())
	assert.Equal(t, int32(1), h.audioTranscriptionCalls.Load())
	assert.Zero(t, h.chatCalls.Load())

	// Restore probes the speech endpoint again and re-enables the model.
	h.audioSpeechStatus = 0
	h.audioSpeechResp = ""
	h.audioTranscriptionStatus = 0
	h.audioTranscriptionResp = ""
	result, err := RestoreAutoDisabledModels(db, listing.ID, listing.SellerID, time.Now())
	require.NoError(t, err)
	assert.Equal(t, 1, result.Restored)
	assert.Empty(t, result.StillFailing)
	require.NoError(t, db.Where("listing_id = ? AND model = ?", listing.ID, "audio-health").Take(&row).Error)
	assert.True(t, row.Enabled)
	assert.False(t, row.AutoDisabled)
	assert.Equal(t, int32(3), h.audioSpeechCalls.Load())
	assert.Equal(t, int32(1), h.audioTranscriptionCalls.Load())
	assert.Zero(t, h.chatCalls.Load())
}
