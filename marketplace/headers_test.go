package marketplace

import (
	"context"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"gorm.io/gorm"

	"github.com/QuantumNous/new-api/common"
)

func TestValidateSellerHeaders(t *testing.T) {
	valid, err := validateSellerHeaders(map[string]string{
		"X-Route":  "blue-route-1234",
		"X-Tenant": "acme",
	})
	require.NoError(t, err)
	assert.Equal(t, "blue-route-1234", valid["x-route"])
	assert.Equal(t, "acme", valid["x-tenant"])

	cases := []struct {
		name    string
		headers map[string]string
	}{
		{"authorization", map[string]string{"Authorization": "Bearer x"}},
		{"content type", map[string]string{"Content-Type": "application/json"}},
		{"forwarded", map[string]string{"X-Forwarded-For": "1.2.3.4"}},
		{"anthropic", map[string]string{"anthropic-version": "2023-06-01"}},
		{"openai beta", map[string]string{"openai-beta": "assistants=v2"}},
		{"token suffix", map[string]string{"X-Session-Token": "abc"}},
		{"placeholder", map[string]string{"X-Route": "{api_key}"}},
		{"wildcard", map[string]string{"X-Route": "prod-*"}},
		{"regex", map[string]string{"X-Route": "regex:prod"}},
		{"newline", map[string]string{"X-Route": "a\r\nX-Injected: b"}},
		{"control", map[string]string{"X-Route": "a\x01b"}},
		{"bad name", map[string]string{"x route": "secret-value"}},
		{"long value", map[string]string{"x-route": strings.Repeat("a", maxSellerHeaderValueBytes+1)}},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			_, err := validateSellerHeaders(tc.headers)
			require.Error(t, err)
			assert.ErrorIs(t, err, ErrInvalidHeaders)
			for _, value := range tc.headers {
				assert.NotContains(t, err.Error(), value, "the error never echoes a header value")
			}
		})
	}
}

func TestMaskHeaderValue(t *testing.T) {
	assert.Equal(t, "", maskHeaderValue(""))
	assert.Equal(t, "****", maskHeaderValue("abc"))
	assert.Equal(t, "****cdef", maskHeaderValue("abcdef"))
}

// newCustomHeaderListing provisions a seller-defined channel and makes it live
// so a header candidate has a real listing to verify against.
func newCustomHeaderListing(t *testing.T, key string) (*gorm.DB, Listing) {
	t.Helper()
	db := newListingTestDB(t)
	listing, err := CreateListing(db, CreateListingInput{
		SellerID:        10023,
		CustomBaseURL:   "https://api.example.com",
		APIKey:          key,
		Models:          []string{"deepseek-flash"},
		MultiplierMilli: 500,
	})
	require.NoError(t, err)
	require.True(t, isCustomChannelSlug(listing.Vendor))
	require.NoError(t, db.Model(&Listing{}).Where("id = ?", listing.ID).
		Update("status", ListingLive).Error)
	return db, listing
}

// headerProbeHandler rejects requests whose x-route header is not "blue" and
// otherwise answers the same shape the platform's probes expect.
func headerProbeHandler() http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		if r.Header.Get("X-Route") != "blue-route-1234" {
			w.WriteHeader(http.StatusBadRequest)
			_, _ = w.Write([]byte(`{"error":{"message":"unknown route"}}`))
			return
		}
		switch r.URL.Path {
		case "/models":
			_, _ = w.Write([]byte(`{"object":"list","data":[{"id":"deepseek-flash"}]}`))
		case "/chat/completions":
			_, _ = w.Write([]byte(`{"model":"deepseek-flash","choices":[{"message":{"content":"ok"}}],"usage":{"prompt_tokens":1,"completion_tokens":1,"total_tokens":2}}`))
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	})
}

func useHeaderProbeServer(t *testing.T) {
	t.Helper()
	srv := httptest.NewServer(headerProbeHandler())
	t.Cleanup(srv.Close)
	target, err := url.Parse(srv.URL)
	require.NoError(t, err)
	restore := setSellerVerifyClientForTest(&http.Client{Transport: rewriteTransport{target: target}})
	t.Cleanup(restore)
}

func TestSubmitHeadersStagesEncryptedCandidate(t *testing.T) {
	db, listing := newCustomHeaderListing(t, "sk-header-stage-1234")
	require.NoError(t, db.Table("channels").Where("id = ?", listing.ChannelID).
		Update("header_override", `{"x-old":"keep"}`).Error)
	view, err := SellerHeadersViewFor(db, listing)
	require.NoError(t, err)
	assert.True(t, view.CustomChannel)
	assert.Len(t, view.Headers, 1)

	result, err := SubmitListingHeaders(db, listing.ID, listing.SellerID, map[string]string{
		"X-Route": "blue-route-1234",
	}, time.Now())
	require.NoError(t, err)
	assert.True(t, result.Pending)
	assert.Positive(t, result.Version)
	require.Len(t, result.Headers, 1)
	assert.Equal(t, "****1234", result.Headers[0].ValueMasked)
	assert.NotContains(t, result.Headers[0].ValueMasked, "blue")

	var stored Listing
	require.NoError(t, db.Where("id = ?", listing.ID).Take(&stored).Error)
	assert.NotEmpty(t, stored.PendingHeadersCiphertext)
	assert.NotContains(t, string(stored.PendingHeadersCiphertext), "blue-route", "the candidate is stored encrypted")
	assert.Equal(t, result.Version, stored.PendingHeadersVersion)

	view, err = SellerHeadersViewFor(db, stored)
	require.NoError(t, err)
	require.NotNil(t, view.Pending)
	assert.Equal(t, "****1234", view.Pending.Headers[0].ValueMasked)
}

func TestVerifyHeadersAppliesOnlyAfterEveryModelPasses(t *testing.T) {
	db, listing := newCustomHeaderListing(t, "sk-header-apply-1234")
	useHeaderProbeServer(t)

	result, err := SubmitListingHeaders(db, listing.ID, listing.SellerID, map[string]string{
		"X-Route": "blue-route-1234",
	}, time.Now())
	require.NoError(t, err)
	verifyPendingHeaders(db, listing.ID, result.Version)

	var raw *string
	require.NoError(t, db.Table("channels").Select("header_override").
		Where("id = ?", listing.ChannelID).Scan(&raw).Error)
	require.NotNil(t, raw)
	assert.JSONEq(t, `{"x-route":"blue-route-1234"}`, *raw)

	var stored Listing
	require.NoError(t, db.Where("id = ?", listing.ID).Take(&stored).Error)
	assert.Empty(t, stored.PendingHeadersCiphertext)
	assert.Greater(t, stored.PendingHeadersVersion, result.Version)

	var applied int64
	require.NoError(t, db.Model(&ListingAudit{}).
		Where("listing_id = ? AND action = ?", listing.ID, ListingAuditHeadersApply).
		Count(&applied).Error)
	assert.EqualValues(t, 1, applied)

	// Re-submitting the live policy is a no-op and cancels stale candidates.
	again, err := SubmitListingHeaders(db, listing.ID, listing.SellerID, map[string]string{
		"x-route": "blue-route-1234",
	}, time.Now())
	require.NoError(t, err)
	assert.True(t, again.Unchanged)
	assert.False(t, again.Pending)
}

func TestVerifyHeadersKeepsOldPolicyOnFailure(t *testing.T) {
	db, listing := newCustomHeaderListing(t, "sk-header-fail-1234")
	useHeaderProbeServer(t)
	require.NoError(t, db.Table("channels").Where("id = ?", listing.ChannelID).
		Update("header_override", `{"x-old":"keep"}`).Error)

	result, err := SubmitListingHeaders(db, listing.ID, listing.SellerID, map[string]string{
		"X-Route": "wrong-route",
	}, time.Now())
	require.NoError(t, err)
	verifyPendingHeaders(db, listing.ID, result.Version)

	var raw *string
	require.NoError(t, db.Table("channels").Select("header_override").
		Where("id = ?", listing.ChannelID).Scan(&raw).Error)
	require.NotNil(t, raw)
	assert.JSONEq(t, `{"x-old":"keep"}`, *raw, "a failed candidate never replaces the live policy")

	var stored Listing
	require.NoError(t, db.Where("id = ?", listing.ID).Take(&stored).Error)
	assert.Empty(t, stored.PendingHeadersCiphertext, "a failed candidate is discarded")
	assert.Greater(t, stored.PendingHeadersVersion, result.Version)

	var probes []Probe
	require.NoError(t, db.Where("listing_id = ? AND type = ?", listing.ID, ProbeTypeHeadersCheck).
		Find(&probes).Error)
	require.NotEmpty(t, probes)
	assert.False(t, probes[len(probes)-1].OK)
	assert.NotContains(t, probes[len(probes)-1].Detail, "wrong-route", "header values never reach a probe")

	var rejected int64
	require.NoError(t, db.Model(&ListingAudit{}).
		Where("listing_id = ? AND action = ?", listing.ID, ListingAuditHeadersReject).
		Count(&rejected).Error)
	assert.EqualValues(t, 1, rejected)
}

func TestVerifyHeadersDiscardsSupersededVersion(t *testing.T) {
	db, listing := newCustomHeaderListing(t, "sk-header-supersede-1234")
	useHeaderProbeServer(t)

	result, err := SubmitListingHeaders(db, listing.ID, listing.SellerID, map[string]string{
		"X-Route": "blue-route-1234",
	}, time.Now())
	require.NoError(t, err)
	require.NoError(t, discardPendingHeaders(db, listing.ID, 0))
	verifyPendingHeaders(db, listing.ID, result.Version)

	var raw *string
	require.NoError(t, db.Table("channels").Select("header_override").
		Where("id = ?", listing.ChannelID).Scan(&raw).Error)
	assert.True(t, raw == nil || *raw == "", "a cancelled candidate must not be applied")
}

func TestClearListingHeaders(t *testing.T) {
	db, listing := newCustomHeaderListing(t, "sk-header-clear-1234")
	require.NoError(t, db.Table("channels").Where("id = ?", listing.ChannelID).
		Update("header_override", `{"x-old":"keep"}`).Error)

	require.NoError(t, ClearListingHeaders(db, listing.ID, listing.SellerID, time.Now()))
	var raw *string
	require.NoError(t, db.Table("channels").Select("header_override").
		Where("id = ?", listing.ChannelID).Scan(&raw).Error)
	assert.True(t, raw == nil || *raw == "")

	view, err := SellerHeadersViewFor(db, listing)
	require.NoError(t, err)
	assert.Empty(t, view.Headers)
}

func TestSubmitHeadersRejectsTrustedChannel(t *testing.T) {
	db := newListingTestDB(t)
	listing, err := CreateListing(db, CreateListingInput{
		SellerID:        10023,
		VendorID:        SeedVendorDeepSeek,
		APIKey:          uniqueTestKey("sk-header-trusted"),
		Models:          []string{"deepseek-flash"},
		MultiplierMilli: 500,
	})
	require.NoError(t, err)
	_, err = SubmitListingHeaders(db, listing.ID, listing.SellerID, map[string]string{
		"X-Route": "blue",
	}, time.Now())
	assert.ErrorIs(t, err, ErrHeadersUnsupported)
}

const (
	headerRouteName  = "X-Route"
	headerRouteValue = "blue-route-1234"
)

// headerChatProbeResp is the minimal chat answer the header-verification
// upstream returns when the candidate headers are accepted.
const headerChatProbeResp = `{"model":"chat-hdr","choices":[{"message":{"content":"pong"}}],"usage":{"prompt_tokens":1,"completion_tokens":1,"total_tokens":2}}`

// headerCapabilityMock is a seller-defined upstream for header-policy
// verification. When requireRoute is set it rejects every request that does
// not carry the candidate X-Route header, so a probe that drops the candidate
// headers fails. It answers the capability endpoint the listing's model needs
// and records the route header, Authorization and request body per path so
// tests can prove the candidate headers and the reused minimal probe body
// reached the real upstream shape.
type headerCapabilityMock struct {
	models       []string
	requireRoute string

	embeddingStatus          int
	embeddingResp            string
	rerankStatus             int
	rerankResp               string
	imageStatus              int
	imageResp                string
	audioStatus              int
	audioResp                string
	audioEmpty               bool
	audioTranscriptionStatus int
	audioTranscriptionResp   string
	chatStatus               int
	chatResp                 string

	mu     sync.Mutex
	calls  map[string]int
	routes map[string]string
	auths  map[string]string
	bodies map[string]map[string]any
}

func (h *headerCapabilityMock) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	h.mu.Lock()
	if h.calls == nil {
		h.calls = map[string]int{}
		h.routes = map[string]string{}
		h.auths = map[string]string{}
		h.bodies = map[string]map[string]any{}
	}
	h.calls[r.URL.Path]++
	h.routes[r.URL.Path] = r.Header.Get(headerRouteName)
	h.auths[r.URL.Path] = r.Header.Get("Authorization")
	h.mu.Unlock()

	w.Header().Set("Content-Type", "application/json")
	if h.requireRoute != "" && r.Header.Get(headerRouteName) != h.requireRoute {
		w.WriteHeader(http.StatusBadRequest)
		_, _ = w.Write([]byte(`{"error":{"message":"missing or wrong route header"}}`))
		return
	}
	if r.Method == http.MethodPost {
		body := decodeCapabilityMockBody(r)
		h.mu.Lock()
		h.bodies[r.URL.Path] = body
		h.mu.Unlock()
	}
	switch r.URL.Path {
	case "/models":
		data := make([]map[string]string, 0, len(h.models))
		for _, m := range h.models {
			data = append(data, map[string]string{"id": m})
		}
		raw, _ := common.Marshal(map[string]any{"object": "list", "data": data})
		_, _ = w.Write(raw)
	case "/chat/completions":
		h.writeConfigured(w, h.chatStatus, h.chatResp, headerChatProbeResp)
	case "/v1/embeddings":
		h.writeConfigured(w, h.embeddingStatus, h.embeddingResp, defaultEmbeddingProbeResp)
	case "/v1/rerank":
		h.writeConfigured(w, h.rerankStatus, h.rerankResp, defaultRerankProbeResp)
	case "/v1/images/generations":
		h.writeConfigured(w, h.imageStatus, h.imageResp, defaultImageProbeResp)
	case "/v1/audio/speech":
		status := h.audioStatus
		if status == 0 {
			status = http.StatusOK
		}
		if status != http.StatusOK {
			h.writeConfigured(w, status, h.audioResp, `{"error":{"message":"speech not supported"}}`)
			return
		}
		w.Header().Set("Content-Type", "audio/mpeg")
		w.WriteHeader(http.StatusOK)
		if !h.audioEmpty {
			if h.audioResp != "" {
				_, _ = w.Write([]byte(h.audioResp))
			} else {
				_, _ = w.Write(testAudioPayload("mp3"))
			}
		}
	case "/v1/audio/transcriptions":
		status := h.audioTranscriptionStatus
		if status == 0 {
			status = http.StatusOK
		}
		if status != http.StatusOK {
			h.writeConfigured(w, status, h.audioTranscriptionResp, `{"error":{"message":"transcription not supported"}}`)
			return
		}
		if h.audioTranscriptionResp != "" {
			_, _ = w.Write([]byte(h.audioTranscriptionResp))
			return
		}
		_, _ = w.Write([]byte(defaultAudioASRProbeResp))
	default:
		w.WriteHeader(http.StatusNotFound)
	}
}

func (h *headerCapabilityMock) writeConfigured(w http.ResponseWriter, status int, body, fallback string) {
	if status == 0 {
		status = http.StatusOK
	}
	if body == "" {
		body = fallback
	}
	w.WriteHeader(status)
	_, _ = w.Write([]byte(body))
}

// snapshot returns one path's call count, observed route header, Authorization
// and decoded request body.
func (h *headerCapabilityMock) snapshot(path string) (int, string, string, map[string]any) {
	h.mu.Lock()
	defer h.mu.Unlock()
	return h.calls[path], h.routes[path], h.auths[path], h.bodies[path]
}

func useHeaderCapabilityServer(t *testing.T, h *headerCapabilityMock) {
	t.Helper()
	srv := httptest.NewServer(h)
	t.Cleanup(srv.Close)
	target, err := url.Parse(srv.URL)
	require.NoError(t, err)
	restore := setSellerVerifyClientForTest(&http.Client{Transport: rewriteTransport{target: target}})
	t.Cleanup(restore)
}

// newCustomHeaderModelListing provisions a seller-defined channel with one
// operator-defined model so header-policy verification can exercise one
// capability protocol. A positive perCallUnit seeds a per-call image model
// with no token price book row; otherwise a flat-priced token model is seeded.
func newCustomHeaderModelListing(t *testing.T, key, model, capabilities string, perCallUnit int64) (*gorm.DB, Listing) {
	t.Helper()
	db := newListingTestDB(t)
	if perCallUnit > 0 {
		if capabilities == `["audio"]` {
			seedPerCallAudioModel(t, db, model, SeedVendorDeepSeek, perCallUnit)
		} else {
			seedPerCallImageModel(t, db, model, SeedVendorDeepSeek, perCallUnit)
		}
	} else {
		seedCapabilityModel(t, db, model, SeedVendorDeepSeek, capabilities)
	}
	listing, err := CreateListing(db, CreateListingInput{
		SellerID:        10023,
		CustomBaseURL:   "https://api.example.com",
		APIKey:          key,
		Models:          []string{model},
		MultiplierMilli: 300,
	})
	require.NoError(t, err)
	require.True(t, isCustomChannelSlug(listing.Vendor))
	require.NoError(t, db.Model(&Listing{}).Where("id = ?", listing.ID).
		Update("status", ListingLive).Error)
	return db, listing
}

// TestVerifyHeadersCapabilityProbesApplyOnSuccess proves header-policy
// verification reuses the capability-aware probe for chat, embedding, rerank
// and per-call image models: the channel receives the candidate X-Route header
// on /models and on the model's own endpoint, the minimal request body matches
// the shared probe (never a chat guess for an input-only/image model), and the
// candidate only becomes live after the probe passes.
func TestVerifyHeadersCapabilityProbesApplyOnSuccess(t *testing.T) {
	cases := []struct {
		name         string
		key          string
		model        string
		capabilities string
		perCallUnit  int64
		setup        func(*headerCapabilityMock)
		probePath    string
		wantBody     map[string]any
	}{
		{
			name: "chat", key: "sk-header-chat-ok-1234", model: "chat-hdr", capabilities: `["text"]`,
			probePath: "/chat/completions",
			wantBody: map[string]any{
				"model": "chat-hdr", "max_tokens": 1,
				"messages": []map[string]string{{"role": "user", "content": "ping"}},
			},
		},
		{
			name: "embedding", key: "sk-header-embed-ok-1234", model: "embed-hdr", capabilities: `["embedding"]`,
			probePath: "/v1/embeddings",
			wantBody:  map[string]any{"model": "embed-hdr", "input": embeddingProbeInput},
		},
		{
			name: "rerank", key: "sk-header-rerank-ok-1234", model: "rerank-hdr", capabilities: `["rerank"]`,
			probePath: "/v1/rerank",
			wantBody: map[string]any{
				"model": "rerank-hdr", "query": rerankProbeQuery,
				"documents": rerankProbeDocuments, "top_n": 1,
			},
		},
		{
			name: "per-call image", key: "sk-header-image-ok-1234", model: "image-hdr",
			perCallUnit: 2_000_000, probePath: "/v1/images/generations",
			wantBody: map[string]any{"model": "image-hdr", "prompt": imageProbePrompt, "n": 1},
		},
		{
			name: "per-call image 201 created", key: "sk-header-image-201-ok-1234", model: "image-201",
			perCallUnit: 2_000_000, probePath: "/v1/images/generations",
			setup:    func(h *headerCapabilityMock) { h.imageStatus = http.StatusCreated },
			wantBody: map[string]any{"model": "image-201", "prompt": imageProbePrompt, "n": 1},
		},
		{
			name: "per-call audio speech", key: "sk-header-audio-ok-1234", model: "audio-hdr",
			capabilities: `["audio"]`, perCallUnit: 1_500_000, probePath: "/v1/audio/speech",
			wantBody: map[string]any{"model": "audio-hdr", "input": audioProbeInput, "voice": audioProbeVoice},
		},
	}
	allPaths := []string{"/models", "/chat/completions", "/v1/embeddings", "/v1/rerank", "/v1/images/generations", "/v1/audio/speech", "/v1/audio/transcriptions"}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			h := &headerCapabilityMock{models: []string{tc.model}, requireRoute: headerRouteValue}
			if tc.setup != nil {
				tc.setup(h)
			}
			useHeaderCapabilityServer(t, h)
			db, listing := newCustomHeaderModelListing(t, tc.key, tc.model, tc.capabilities, tc.perCallUnit)

			result, err := SubmitListingHeaders(db, listing.ID, listing.SellerID, map[string]string{
				headerRouteName: headerRouteValue,
			}, time.Now())
			require.NoError(t, err)
			verifyPendingHeaders(db, listing.ID, result.Version)

			var raw *string
			require.NoError(t, db.Table("channels").Select("header_override").
				Where("id = ?", listing.ChannelID).Scan(&raw).Error)
			require.NotNil(t, raw)
			assert.JSONEq(t, `{"x-route":"blue-route-1234"}`, *raw, "the verified candidate becomes the live policy")

			var stored Listing
			require.NoError(t, db.Where("id = ?", listing.ID).Take(&stored).Error)
			assert.Empty(t, stored.PendingHeadersCiphertext)
			assert.Greater(t, stored.PendingHeadersVersion, result.Version)

			for _, path := range allPaths {
				n, route, auth, body := h.snapshot(path)
				if n == 0 {
					continue
				}
				assert.Equal(t, headerRouteValue, route, "candidate header must ride on %s", path)
				assert.Equal(t, "Bearer "+tc.key, auth, "the platform key must still authorize %s", path)
				if path == "/models" {
					assert.Equal(t, 1, n, "the model list is checked once")
					continue
				}
				assert.Equal(t, tc.probePath, path, "only the capability probe endpoint may be called")
				assert.Equal(t, 1, n, "the model must be probed exactly once on its capability endpoint")
				require.NotNil(t, body)
				want, err := common.Marshal(tc.wantBody)
				require.NoError(t, err)
				got, err := common.Marshal(body)
				require.NoError(t, err)
				assert.JSONEq(t, string(want), string(got), "the capability probe must reuse the shared minimal request body")
			}
			modelsCalls, _, _, _ := h.snapshot("/models")
			assert.Equal(t, 1, modelsCalls, "/models must be called exactly once")

			var probes []Probe
			require.NoError(t, db.Where("listing_id = ? AND type = ?", listing.ID, ProbeTypeHeadersCheck).
				Find(&probes).Error)
			require.Len(t, probes, 1)
			assert.True(t, probes[0].OK)
			assert.NotContains(t, probes[0].Detail, tc.key, "§2.3: probe detail carries no key")
			assert.NotContains(t, probes[0].Detail, headerRouteValue, "header values never reach a probe")
		})
	}
}

// TestVerifyHeadersCapabilityProbesFailClosed proves header-policy verification
// fails closed for every capability: a failing upstream, an invalid 2xx
// payload, a failing chat model and an unknown/missing capability all discard
// the candidate and keep the live policy. The failed probe keeps only the
// sanitized capability reason, never the key, candidate value or raw upstream
// body, and an unclassifiable model never falls back to a guessed chat call.
func TestVerifyHeadersCapabilityProbesFailClosed(t *testing.T) {
	const (
		key           = "sk-header-fail-key-1234"
		rawBodyMarker = "raw-upstream-body-marker"
	)
	cases := []struct {
		name         string
		model        string
		capabilities string
		perCallUnit  int64
		setup        func(*headerCapabilityMock)
		wantPath     string
		wantStatus   int
		wantFail     string
	}{
		{
			name:  "embedding upstream failure echoes key and raw body",
			model: "embed-fail", capabilities: `["embedding"]`,
			setup: func(h *headerCapabilityMock) {
				h.embeddingStatus = http.StatusInternalServerError
				h.embeddingResp = `{"error":{"message":"upstream rejected key ` + key + `"},"debug":"` + rawBodyMarker + `"}`
			},
			wantPath: "/v1/embeddings", wantStatus: http.StatusInternalServerError, wantFail: "HTTP 500",
		},
		{
			name:  "rerank empty results on 200",
			model: "rerank-fail", capabilities: `["rerank"]`,
			setup: func(h *headerCapabilityMock) {
				h.rerankResp = `{"results":[],"usage":{"total_tokens":3}}`
			},
			wantPath: "/v1/rerank", wantStatus: http.StatusOK, wantFail: "rerank 结果",
		},
		{
			name:  "image missing data on 200",
			model: "image-fail", perCallUnit: 2_000_000,
			setup: func(h *headerCapabilityMock) {
				h.imageResp = `{"data":[],"usage":{"input_tokens":4}}`
			},
			wantPath: "/v1/images/generations", wantStatus: http.StatusOK, wantFail: "缺少图像数据",
		},
		{
			name:  "audio empty speech on 200",
			model: "audio-fail", capabilities: `["audio"]`, perCallUnit: 1_500_000,
			setup: func(h *headerCapabilityMock) {
				h.audioEmpty = true
			},
			wantPath: "/v1/audio/speech", wantStatus: http.StatusOK, wantFail: "音频数据为空",
		},
		{
			name:  "chat model probe failure echoes key and raw body",
			model: "chat-fail", capabilities: `["text"]`,
			setup: func(h *headerCapabilityMock) {
				h.chatStatus = http.StatusBadRequest
				h.chatResp = `{"error":{"message":"chat rejected key ` + key + `"},"debug":"` + rawBodyMarker + `"}`
			},
			wantPath: "/chat/completions", wantStatus: http.StatusBadRequest, wantFail: "HTTP 400",
		},
		{
			name:  "unknown capability fails closed without a chat guess",
			model: "video-fail", capabilities: `["video"]`,
			wantPath: "", wantStatus: 0, wantFail: "暂无对应的验真探针",
		},
		{
			name:  "missing capability fails closed without a chat guess",
			model: "empty-fail", capabilities: `[]`,
			wantPath: "", wantStatus: 0, wantFail: "能力标签",
		},
	}
	capabilityPaths := []string{"/chat/completions", "/v1/embeddings", "/v1/rerank", "/v1/images/generations", "/v1/audio/speech", "/v1/audio/transcriptions"}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			h := &headerCapabilityMock{models: []string{tc.model}, requireRoute: headerRouteValue}
			if tc.setup != nil {
				tc.setup(h)
			}
			useHeaderCapabilityServer(t, h)
			db, listing := newCustomHeaderModelListing(t, key, tc.model, tc.capabilities, tc.perCallUnit)
			require.NoError(t, db.Table("channels").Where("id = ?", listing.ChannelID).
				Update("header_override", `{"x-old":"keep"}`).Error)

			result, err := SubmitListingHeaders(db, listing.ID, listing.SellerID, map[string]string{
				headerRouteName: headerRouteValue,
			}, time.Now())
			require.NoError(t, err)
			verifyPendingHeaders(db, listing.ID, result.Version)

			var raw *string
			require.NoError(t, db.Table("channels").Select("header_override").
				Where("id = ?", listing.ChannelID).Scan(&raw).Error)
			require.NotNil(t, raw)
			assert.JSONEq(t, `{"x-old":"keep"}`, *raw, "a failed candidate never replaces the live policy")

			var stored Listing
			require.NoError(t, db.Where("id = ?", listing.ID).Take(&stored).Error)
			assert.Empty(t, stored.PendingHeadersCiphertext, "a failed candidate is discarded")
			assert.Greater(t, stored.PendingHeadersVersion, result.Version)

			modelsCalls, modelsRoute, modelsAuth, _ := h.snapshot("/models")
			assert.Equal(t, 1, modelsCalls)
			assert.Equal(t, headerRouteValue, modelsRoute, "the /models check must carry the candidate headers")
			assert.Equal(t, "Bearer "+key, modelsAuth)
			for _, path := range capabilityPaths {
				n, route, auth, _ := h.snapshot(path)
				if path != tc.wantPath {
					assert.Zero(t, n, "a rejected candidate must not probe %s", path)
					continue
				}
				assert.Equal(t, 1, n, "the failing capability endpoint must be probed once")
				assert.Equal(t, headerRouteValue, route, "the failing probe must still carry the candidate header")
				assert.Equal(t, "Bearer "+key, auth)
			}

			var probes []Probe
			require.NoError(t, db.Where("listing_id = ? AND type = ?", listing.ID, ProbeTypeHeadersCheck).
				Find(&probes).Error)
			require.Len(t, probes, 1)
			assert.False(t, probes[0].OK)
			assert.NotContains(t, probes[0].Detail, key, "§2.3: probe detail carries no key")
			assert.NotContains(t, probes[0].Detail, rawBodyMarker, "the raw upstream body is never stored")
			assert.NotContains(t, probes[0].Detail, headerRouteValue, "candidate header values never reach a probe")

			var detail struct {
				OK              bool   `json:"ok"`
				Reason          string `json:"reason"`
				StatusCode      int    `json:"status_code"`
				UpstreamMessage string `json:"upstream_message"`
				FailReason      string `json:"fail_reason"`
			}
			require.NoError(t, common.Unmarshal([]byte(probes[0].Detail), &detail))
			assert.False(t, detail.OK)
			assert.Equal(t, tc.wantStatus, detail.StatusCode)
			assert.Contains(t, detail.Reason, "model "+tc.model+" failed with the new headers")
			assert.Contains(t, detail.FailReason, tc.wantFail, "the sanitized capability reason must be recorded")
			for _, text := range []string{detail.Reason, detail.FailReason, detail.UpstreamMessage} {
				assert.NotContains(t, text, key)
				assert.NotContains(t, text, rawBodyMarker)
				assert.NotContains(t, text, headerRouteValue)
			}

			var rejected int64
			require.NoError(t, db.Model(&ListingAudit{}).
				Where("listing_id = ? AND action = ?", listing.ID, ListingAuditHeadersReject).
				Count(&rejected).Error)
			assert.EqualValues(t, 1, rejected)

			var notifications []Notification
			require.NoError(t, db.Where("user_id = ?", listing.SellerID).Find(&notifications).Error)
			require.NotEmpty(t, notifications)
			for _, n := range notifications {
				assert.NotContains(t, n.Body, key)
				assert.NotContains(t, n.Body, rawBodyMarker)
				assert.NotContains(t, n.Body, headerRouteValue)
			}
		})
	}
}

// TestVerifyHeadersAudioASRFallbackCarriesCandidateHeaders proves an ASR audio
// listing under a header policy is verified through the speech-probe fallback:
// the candidate headers ride on the speech attempt (which returns 404) and on
// the multipart transcription attempt that succeeds, and the policy is applied
// only after both carried it.
func TestVerifyHeadersAudioASRFallbackCarriesCandidateHeaders(t *testing.T) {
	const key = "sk-header-audio-asr-ok-1234"
	h := &headerCapabilityMock{
		models:       []string{"audio-asr-hdr"},
		requireRoute: headerRouteValue,
		audioStatus:  http.StatusNotFound,
	}
	useHeaderCapabilityServer(t, h)
	db, listing := newCustomHeaderModelListing(t, key, "audio-asr-hdr", `["audio"]`, 1_500_000)

	result, err := SubmitListingHeaders(db, listing.ID, listing.SellerID, map[string]string{
		headerRouteName: headerRouteValue,
	}, time.Now())
	require.NoError(t, err)
	verifyPendingHeaders(db, listing.ID, result.Version)

	var raw *string
	require.NoError(t, db.Table("channels").Select("header_override").
		Where("id = ?", listing.ChannelID).Scan(&raw).Error)
	require.NotNil(t, raw)
	assert.JSONEq(t, `{"x-route":"blue-route-1234"}`, *raw, "the verified candidate becomes the live policy")

	for _, path := range []string{"/v1/audio/speech", "/v1/audio/transcriptions"} {
		n, route, auth, _ := h.snapshot(path)
		assert.Equal(t, 1, n, "the %s endpoint must be probed once", path)
		assert.Equal(t, headerRouteValue, route, "candidate header must ride on %s", path)
		assert.Equal(t, "Bearer "+key, auth, "the platform key must still authorize %s", path)
	}
	chatCalls, _, _, _ := h.snapshot("/chat/completions")
	assert.Zero(t, chatCalls, "an audio model must never receive a chat probe")
	var probes []Probe
	require.NoError(t, db.Where("listing_id = ? AND type = ?", listing.ID, ProbeTypeHeadersCheck).
		Find(&probes).Error)
	require.Len(t, probes, 1)
	assert.True(t, probes[0].OK)
	assert.NotContains(t, probes[0].Detail, key)
	assert.NotContains(t, probes[0].Detail, headerRouteValue)
}

// TestCapabilityProbesWithoutCandidateHeadersDoNotInjectHeaders pins the
// default (no header policy) verification path: the same capability
// classification and minimal request bodies run and succeed, but no candidate
// header is attached to any upstream request.
func TestCapabilityProbesWithoutCandidateHeadersDoNotInjectHeaders(t *testing.T) {
	cases := []struct {
		name     string
		model    string
		caps     string
		wantKind modelProbeKind
		path     string
	}{
		{"chat", "chat-default", `["text"]`, modelProbeKindChat, "/chat/completions"},
		{"embedding", "embed-default", `["embedding"]`, modelProbeKindEmbedding, "/v1/embeddings"},
		{"rerank", "rerank-default", `["rerank"]`, modelProbeKindRerank, "/v1/rerank"},
		{"image", "image-default", `["image"]`, modelProbeKindImage, "/v1/images/generations"},
		{"audio", "audio-default", `["audio"]`, modelProbeKindAudio, "/v1/audio/speech"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			h := &headerCapabilityMock{models: []string{tc.model}}
			db, listing, client := newCapabilityVerifyFixture(t, h, tc.model, tc.caps)
			vendor, ok := lookupVendorForDB(db, SeedVendorDeepSeek)
			require.True(t, ok)

			out, kind := probeModelByCapability(context.Background(), client, db, &listing,
				VendorOpenAIBase(vendor), tc.model, tc.model, verifyTestKey)
			assert.True(t, out.OK, "fail reason: %s", out.FailReason)
			assert.Empty(t, out.FailReason)
			assert.Equal(t, tc.wantKind, kind)

			for _, path := range []string{"/chat/completions", "/v1/embeddings", "/v1/rerank", "/v1/images/generations", "/v1/audio/speech", "/v1/audio/transcriptions"} {
				n, route, auth, _ := h.snapshot(path)
				if path != tc.path {
					assert.Zero(t, n, "the default %s probe must not call %s", tc.wantKind, path)
					continue
				}
				assert.Equal(t, 1, n)
				assert.Empty(t, route, "the default probe must not attach a candidate header")
				assert.Equal(t, "Bearer "+verifyTestKey, auth)
			}
		})
	}
}
