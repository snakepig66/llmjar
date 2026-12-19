package marketplace

import (
	"context"
	"encoding/base64"
	"encoding/binary"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"gorm.io/gorm"

	"github.com/QuantumNous/new-api/common"
)

func TestSimplifyProbeFailureReason(t *testing.T) {
	assert.Equal(t, "Key 无效或没权限", SimplifyProbeFailureReason("unauthorized", 401))
	assert.Equal(t, "Key 无效或没权限", SimplifyProbeFailureReason("forbidden", 403))
	assert.Equal(t, "Key 无效或没权限", SimplifyProbeFailureReason("key invalid", 0))

	assert.Equal(t, "上游余额不足", SimplifyProbeFailureReason("insufficient_quota", 429))
	assert.Equal(t, "上游余额不足", SimplifyProbeFailureReason("payment required", 402))
	assert.Equal(t, "上游余额不足", SimplifyProbeFailureReason("上游余额不足", 0))

	assert.Equal(t, "地址连不上", SimplifyProbeFailureReason("dial tcp 127.0.0.1:3202: connectex: connection refused", 0))
	assert.Equal(t, "地址连不上", SimplifyProbeFailureReason("context deadline exceeded", 0))
	assert.Equal(t, "地址连不上", SimplifyProbeFailureReason("timeout", 0))
}

// verifyTestKey is the plaintext seller key used across this file. Every
// error and probe-detail assertion also checks it never leaks (§2.3).
const verifyTestKey = "sk-verify-test-key-abcde"

// vendorHandler mocks a whitelisted vendor's three verification endpoints
// (§3.5). wantAuth, when set, makes the handler answer 401 unless the
// request carries exactly that Authorization header — the all-green path
// thereby also proves the key is sent as a bearer token.
type vendorHandler struct {
	wantAuth      string
	modelsStatus  int
	modelsBody    string
	balanceStatus int
	balanceBody   string
	chatStatus    int
	chatBody      string
	// echoChatModel makes the chat endpoint answer with the model the request
	// asked for, which is what a real vendor does. Certification compares the
	// echoed id against the requested one, so a static body would fail every
	// model but the hardcoded one.
	echoChatModel bool

	balanceCalls atomic.Int32
	chatCalls    atomic.Int32
}

func (h *vendorHandler) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if h.wantAuth != "" && r.Header.Get("Authorization") != h.wantAuth {
		w.WriteHeader(http.StatusUnauthorized)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	switch r.URL.Path {
	case "/models":
		w.WriteHeader(h.modelsStatus)
		_, _ = w.Write([]byte(h.modelsBody))
	case "/user/balance":
		h.balanceCalls.Add(1)
		w.WriteHeader(h.balanceStatus)
		_, _ = w.Write([]byte(h.balanceBody))
	case "/chat/completions":
		h.chatCalls.Add(1)
		w.WriteHeader(h.chatStatus)
		if h.echoChatModel {
			// Rewrite only the model field of the configured body so a test can
			// still exercise malformed or model-less responses.
			var req struct {
				Model string `json:"model"`
			}
			_ = common.DecodeJson(r.Body, &req)
			var payload map[string]any
			if err := common.Unmarshal([]byte(h.chatBody), &payload); err == nil && req.Model != "" {
				if _, has := payload["model"]; has {
					payload["model"] = req.Model
					if raw, err := common.Marshal(payload); err == nil {
						_, _ = w.Write(raw)
						return
					}
				}
			}
		}
		_, _ = w.Write([]byte(h.chatBody))
	default:
		w.WriteHeader(http.StatusNotFound)
	}
}

// newVendorServer starts the mock vendor and returns its server plus a
// Vendor whose BaseURL points at it (VerifyListingKey takes the Vendor
// explicitly, so no URL rewriting is needed here).
func newVendorServer(t *testing.T, h http.Handler) (*httptest.Server, Vendor) {
	t.Helper()
	srv := httptest.NewServer(h)
	t.Cleanup(srv.Close)
	vendor := Vendor{
		ID:          "testvendor",
		DisplayName: "Test Vendor",
		BaseURL:     srv.URL,
		Models:      []string{"deepseek-flash"},
	}
	return srv, vendor
}

// allGreenHandler answers every endpoint the §3.5 wizard check needs.
func allGreenHandler() *vendorHandler {
	return &vendorHandler{
		wantAuth:      "Bearer " + verifyTestKey,
		modelsStatus:  http.StatusOK,
		modelsBody:    `{"object":"list","data":[{"id":"deepseek-flash"},{"id":"deepseek-v4-pro"}]}`,
		balanceStatus: http.StatusOK,
		balanceBody:   `{"is_available":true,"balance_infos":[{"currency":"CNY","total_balance":"12.34"}]}`,
		chatStatus:    http.StatusOK,
		chatBody:      `{"model":"deepseek-flash","choices":[{"message":{"content":"pong"}}],"usage":{"prompt_tokens":20,"prompt_cache_hit_tokens":8,"prompt_cache_miss_tokens":2,"total_tokens":30}}`,
		echoChatModel: true,
	}
}

func TestVerifyListingKeyAllGreen(t *testing.T) {
	h := allGreenHandler()
	srv, vendor := newVendorServer(t, h)

	res := VerifyListingKey(context.Background(), srv.Client(), vendor, verifyTestKey)

	assert.True(t, res.OK)
	assert.True(t, res.KeyValid)
	require.NotNil(t, res.BalanceMicro)
	assert.Equal(t, int64(12_340_000), *res.BalanceMicro, "CNY 12.34 yuan = 12,340,000 微元, parsed exactly (no float)")
	assert.Equal(t, []string{"deepseek-flash", "deepseek-v4-pro"}, res.Models)
	assert.GreaterOrEqual(t, res.LatencyMs, int64(0))
	assert.True(t, res.PromptCacheSupport, "usage carries prompt_cache_hit_tokens (§3.5 auto-probe)")
	assert.Empty(t, res.FailReason)
	assert.Equal(t, int32(1), h.balanceCalls.Load())
	assert.Equal(t, int32(1), h.chatCalls.Load())
}

func TestVerifyListingKeyInvalidKey(t *testing.T) {
	h := allGreenHandler()
	h.modelsStatus = http.StatusUnauthorized
	h.modelsBody = `{"error":{"message":"bad key body must not be echoed"}}`
	srv, vendor := newVendorServer(t, h)

	res := VerifyListingKey(context.Background(), srv.Client(), vendor, verifyTestKey)

	assert.False(t, res.OK)
	assert.False(t, res.KeyValid)
	require.NotEmpty(t, res.FailReason)
	assert.NotContains(t, res.FailReason, verifyTestKey, "§2.3: no key in failure text")
	assert.NotContains(t, res.FailReason, "bad key body", "§3.11: upstream body is never echoed")
	assert.Zero(t, h.balanceCalls.Load(), "an invalid key short-circuits the balance lookup")
	assert.Zero(t, h.chatCalls.Load(), "an invalid key short-circuits the paid cache probe")
}

func TestVerifyListingKeyBalanceMissing(t *testing.T) {
	h := allGreenHandler()
	h.balanceStatus = http.StatusNotFound
	h.balanceBody = `{"error":"no such endpoint"}`
	srv, vendor := newVendorServer(t, h)

	res := VerifyListingKey(context.Background(), srv.Client(), vendor, verifyTestKey)

	assert.Nil(t, res.BalanceMicro, "404 on /user/balance is not a verification failure")
	assert.True(t, res.OK, "an unreadable balance never gates OK (§3.5)")
	assert.True(t, res.KeyValid)
}

func TestVerifyListingKeyPromptCacheUnsupported(t *testing.T) {
	run := func(t *testing.T, chatStatus int, chatBody string) VerifyResult {
		h := allGreenHandler()
		h.chatStatus = chatStatus
		h.chatBody = chatBody
		srv, vendor := newVendorServer(t, h)
		return VerifyListingKey(context.Background(), srv.Client(), vendor, verifyTestKey)
	}

	t.Run("usage lacks cache fields", func(t *testing.T) {
		res := run(t, http.StatusOK, `{"model":"deepseek-flash","choices":[{"message":{"content":"pong"}}],"usage":{"prompt_tokens":5,"total_tokens":6}}`)
		assert.False(t, res.PromptCacheSupport)
		assert.True(t, res.OK, "cache support is informational and never gates OK")
	})
	t.Run("usage missing entirely is not callable", func(t *testing.T) {
		res := run(t, http.StatusOK, `{"model":"deepseek-flash","choices":[{"message":{"content":"pong"}}]}`)
		assert.False(t, res.PromptCacheSupport)
		assert.False(t, res.OK, "a chat completion without usage is not a valid served answer")
		assert.Contains(t, res.FailReason, "usage")
	})
	t.Run("malformed body is not callable", func(t *testing.T) {
		res := run(t, http.StatusOK, `not json at all`)
		assert.False(t, res.OK)
		assert.Contains(t, res.FailReason, "解析")
	})
	t.Run("missing model id is not callable", func(t *testing.T) {
		res := run(t, http.StatusOK, `{"choices":[{"message":{"content":"pong"}}],"usage":{"prompt_tokens":5}}`)
		assert.False(t, res.OK, "the returned model id is a prerequisite for fingerprinting")
		assert.Contains(t, res.FailReason, "model")
	})
	t.Run("probe request fails", func(t *testing.T) {
		res := run(t, http.StatusInternalServerError, `{"error":"boom"}`)
		assert.False(t, res.PromptCacheSupport)
		assert.False(t, res.OK, "a model that cannot be called is not verified")
		assert.Contains(t, res.FailReason, "上游服务异常")
	})
}

func TestVerifyListingKeyNoModels(t *testing.T) {
	t.Run("empty model list", func(t *testing.T) {
		h := allGreenHandler()
		h.modelsBody = `{"object":"list","data":[]}`
		srv, vendor := newVendorServer(t, h)
		res := VerifyListingKey(context.Background(), srv.Client(), vendor, verifyTestKey)
		assert.True(t, res.KeyValid, "a 200 means the key itself works")
		assert.False(t, res.OK, "OK requires at least one model")
		assert.NotEmpty(t, res.FailReason)
		assert.Zero(t, h.chatCalls.Load(), "zero models cannot turn OK, so the paid probe is skipped")
	})
	t.Run("malformed json", func(t *testing.T) {
		h := allGreenHandler()
		h.modelsBody = `not json at all`
		srv, vendor := newVendorServer(t, h)
		res := VerifyListingKey(context.Background(), srv.Client(), vendor, verifyTestKey)
		assert.True(t, res.KeyValid)
		assert.False(t, res.OK)
		assert.NotEmpty(t, res.FailReason)
		assert.NotContains(t, res.FailReason, verifyTestKey)
	})
}

// TestVerifyYuanStringToMicro pins the exact decimal → 微元 conversion: no
// float anywhere, sub-micro dust truncates, garbage yields nil without a
// panic.
func TestVerifyYuanStringToMicro(t *testing.T) {
	microPtr := func(v int64) *int64 { return &v }
	cases := []struct {
		in   string
		want *int64
	}{
		{"12.34", microPtr(12_340_000)},
		{"0", microPtr(0)},
		{"0.000001", microPtr(1)},
		{"100", microPtr(100_000_000)},
		{"-1.5", microPtr(-1_500_000)},
		{"12.34567890", microPtr(12_345_678)}, // sub-micro fraction truncates toward zero
		{"abc", nil},
		{"", nil},
		{"   ", nil},
		{"99999999999999999999999999", nil}, // int64 overflow → nil, not a wrap
	}
	for _, tc := range cases {
		got := yuanStringToMicro(tc.in)
		if tc.want == nil {
			assert.Nil(t, got, "input %q", tc.in)
		} else if assert.NotNil(t, got, "input %q", tc.in) {
			assert.Equal(t, *tc.want, *got, "input %q", tc.in)
		}
	}
}

func TestVerifyLimiterConcurrency(t *testing.T) {
	limiter := NewVerifyLimiter(2, 6000) // ample rate tokens; only the semaphore gates
	ctx := context.Background()
	require.NoError(t, limiter.Acquire(ctx))
	require.NoError(t, limiter.Acquire(ctx))

	acquired := make(chan struct{})
	go func() {
		if err := limiter.Acquire(ctx); err == nil {
			close(acquired)
		}
	}()

	// Both slots are held: the third Acquire must stay blocked.
	select {
	case <-acquired:
		t.Fatal("third Acquire succeeded while both slots were held")
	case <-time.After(100 * time.Millisecond):
	}

	limiter.Release()
	select {
	case <-acquired:
	case <-time.After(5 * time.Second):
		t.Fatal("third Acquire did not proceed after Release")
	}
	limiter.Release()
	limiter.Release()
}

func TestVerifyLimiterContextCancel(t *testing.T) {
	limiter := NewVerifyLimiter(1, 6000)
	require.NoError(t, limiter.Acquire(context.Background()))
	defer limiter.Release()

	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan error, 1)
	go func() { done <- limiter.Acquire(ctx) }()
	cancel()
	select {
	case err := <-done:
		assert.ErrorIs(t, err, context.Canceled, "a cancelled Acquire returns immediately")
	case <-time.After(5 * time.Second):
		t.Fatal("cancelled Acquire did not return")
	}
}

func TestVerifyLimiterRateBlocks(t *testing.T) {
	limiter := NewVerifyLimiter(1, 1) // one token per minute, bucket starts full
	require.NoError(t, limiter.Acquire(context.Background()), "the first token is available instantly")
	limiter.Release()

	ctx, cancel := context.WithTimeout(context.Background(), 300*time.Millisecond)
	defer cancel()
	err := limiter.Acquire(ctx)
	assert.ErrorIs(t, err, context.DeadlineExceeded, "an exhausted bucket blocks until refill")
}

// rewriteTransport points every request at the httptest server. VerifyListing
// resolves the vendor internally from the whitelist (BaseURL
// api.deepseek.com), so the orchestration tests redirect at the transport
// layer instead of touching the whitelist.
type rewriteTransport struct{ target *url.URL }

func (rt rewriteTransport) RoundTrip(req *http.Request) (*http.Response, error) {
	clone := req.Clone(req.Context())
	clone.URL.Scheme = rt.target.Scheme
	clone.URL.Host = rt.target.Host
	return http.DefaultTransport.RoundTrip(clone)
}

// newVerifyListingFixture builds the DB schema, a draft listing holding
// verifyTestKey, a mock vendor server and a client that redirects the
// whitelisted vendor's BaseURL to it.
func newVerifyListingFixture(t *testing.T, h http.Handler) (*gorm.DB, Listing, *http.Client) {
	t.Helper()
	// The official-token cache is process-wide; a previous test's cached count
	// must never short-circuit this test's official call.
	resetFingerprintCacheForTest()
	db := newListingTestDB(t)
	listing := createTestListing(t, db, 10023, verifyTestKey)
	srv := httptest.NewServer(h)
	t.Cleanup(srv.Close)
	target, err := url.Parse(srv.URL)
	require.NoError(t, err)
	return db, listing, &http.Client{Transport: rewriteTransport{target: target}}
}

func listVerifyProbes(t *testing.T, db *gorm.DB, listingID int64) []Probe {
	t.Helper()
	var probes []Probe
	require.NoError(t, db.Where("listing_id = ?", listingID).Order("id ASC").Find(&probes).Error)
	return probes
}

func TestVerifyListingSuccess(t *testing.T) {
	db, listing, client := newVerifyListingFixture(t, allGreenHandler())
	limiter := NewVerifyLimiter(VerifyMaxConcurrent, VerifyPerMinute)

	res, err := VerifyListing(context.Background(), db, client, limiter, listing.ID)
	require.NoError(t, err)
	assert.True(t, res.OK)
	assert.True(t, res.PromptCacheSupport)

	row, err := GetListing(db, listing.ID)
	require.NoError(t, err)
	assert.Equal(t, ListingCanary, row.Status, "a passed verification moves draft → canary (§3.5)")

	probes := listVerifyProbes(t, db, listing.ID)
	require.Len(t, probes, 1)
	assert.Equal(t, ProbeTypeVerify, probes[0].Type)
	assert.True(t, probes[0].OK)
	assert.GreaterOrEqual(t, probes[0].LatencyMs, int64(0))
	assert.NotContains(t, probes[0].Detail, verifyTestKey, "§2.3: probe detail carries no key")

	var detail map[string]any
	require.NoError(t, common.Unmarshal([]byte(probes[0].Detail), &detail))
	assert.Equal(t, true, detail["key_valid"])
	assert.Equal(t, float64(2), detail["models"])
	assert.Equal(t, true, detail["has_balance"])
	assert.Equal(t, true, detail["prompt_cache"])
	assert.Equal(t, "", detail["fail_reason"])

	// A canary listing cannot be re-verified through this entry point.
	_, err = VerifyListing(context.Background(), db, client, limiter, listing.ID)
	assert.ErrorIs(t, err, ErrInvalidTransition)
}

func TestVerifyListingFailureRollsBackToDraft(t *testing.T) {
	h := allGreenHandler()
	h.modelsStatus = http.StatusUnauthorized
	h.modelsBody = `{"error":{"message":"invalid authentication credentials"}}`
	db, listing, client := newVerifyListingFixture(t, h)
	limiter := NewVerifyLimiter(VerifyMaxConcurrent, VerifyPerMinute)

	res, err := VerifyListing(context.Background(), db, client, limiter, listing.ID)
	require.NoError(t, err, "a failed verification is a result, not an error")
	assert.False(t, res.OK)
	assert.False(t, res.KeyValid)
	assert.NotEmpty(t, res.FailReason)
	assert.NotContains(t, res.FailReason, verifyTestKey)

	row, err := GetListing(db, listing.ID)
	require.NoError(t, err)
	assert.Equal(t, ListingDraft, row.Status, "a failed verification rolls verifying back to draft")

	probes := listVerifyProbes(t, db, listing.ID)
	require.Len(t, probes, 1)
	assert.Equal(t, ProbeTypeVerify, probes[0].Type)
	assert.False(t, probes[0].OK)
	assert.NotContains(t, probes[0].Detail, verifyTestKey)
	var detail map[string]any
	require.NoError(t, common.Unmarshal([]byte(probes[0].Detail), &detail))
	assert.Equal(t, false, detail["key_valid"])
	assert.NotEmpty(t, detail["fail_reason"])

	// Back in draft, the seller can fix the key and verify again.
	require.NoError(t, StartVerification(db, listing.ID), "draft accepts a fresh verification attempt")
}

func TestKeyExposesModelOnlyAcceptsDateSuffixes(t *testing.T) {
	cases := []struct {
		available []string
		upstream  string
		want      bool
	}{
		{[]string{"glm-5"}, "glm-5", true},
		{[]string{"GLM-5"}, "glm-5", true},
		{[]string{"glm-5-20251001"}, "glm-5", true},
		{[]string{"glm-5-251001"}, "glm-5", true},
		{[]string{"glm-5.3"}, "glm-5", false},
		{[]string{"glm-5-flash"}, "glm-5", false},
		{[]string{"glm-5@beta"}, "glm-5", false},
		{[]string{"glm-5_latest"}, "glm-5", false},
		{[]string{"glm-5-2025-10-01"}, "glm-5", false},
		{[]string{"glm-5-2025101"}, "glm-5", false},
		{[]string{"glm-5-preview"}, "glm-5", false},
	}
	for _, tc := range cases {
		assert.Equal(t, tc.want, keyExposesModel(tc.available, tc.upstream),
			"available=%v upstream=%q", tc.available, tc.upstream)
	}
}

// rejectingModelHandler fails the paid probe for one upstream model while
// leaving its /models listing intact.
type rejectingModelHandler struct {
	inner     http.Handler
	badModel  string
	badStatus int
}

func (h rejectingModelHandler) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if r.URL.Path == "/chat/completions" {
		var body struct {
			Model string `json:"model"`
		}
		_ = common.DecodeJson(r.Body, &body)
		if body.Model == h.badModel {
			w.WriteHeader(h.badStatus)
			_, _ = w.Write([]byte(`{"error":"model not activated"}`))
			return
		}
	}
	h.inner.ServeHTTP(w, r)
}

func TestVerifyListingOnlyListsCallableModels(t *testing.T) {
	h := rejectingModelHandler{inner: allGreenHandler(), badModel: "deepseek-v4-pro", badStatus: http.StatusNotFound}
	db, listing, client := newVerifyListingFixture(t, h)
	limiter := NewVerifyLimiter(VerifyMaxConcurrent, VerifyPerMinute)

	res, err := VerifyListing(context.Background(), db, client, limiter, listing.ID)
	require.NoError(t, err)
	assert.True(t, res.OK, "one callable model is enough to list")
	require.Len(t, res.ModelResults, 2)
	assert.True(t, res.ModelResults[0].OK)
	assert.False(t, res.ModelResults[1].OK)
	assert.Contains(t, res.ModelResults[1].FailReason, "模型不存在")

	row, err := GetListing(db, listing.ID)
	require.NoError(t, err)
	assert.Equal(t, ListingCanary, row.Status)
	assert.Equal(t, []string{"deepseek-flash"}, row.Models,
		"only models whose 1-token call succeeded stay on the listing")

	probes := listVerifyProbes(t, db, listing.ID)
	require.Len(t, probes, 1)
	var detail map[string]any
	require.NoError(t, common.Unmarshal([]byte(probes[0].Detail), &detail))
	results, ok := detail["model_results"].([]any)
	require.True(t, ok)
	require.Len(t, results, 2)
}

// TestVerifyListingMirrorsReducedModels proves verification's model narrowing
// is mirrored: the callable model stays enabled and verified in the shadow
// table, the dropped one is disabled, and the channel lands in canary.
func TestVerifyListingMirrorsReducedModels(t *testing.T) {
	h := rejectingModelHandler{inner: allGreenHandler(), badModel: "deepseek-v4-pro", badStatus: http.StatusNotFound}
	db, listing, client := newVerifyListingFixture(t, h)
	limiter := NewVerifyLimiter(VerifyMaxConcurrent, VerifyPerMinute)

	res, err := VerifyListing(context.Background(), db, client, limiter, listing.ID)
	require.NoError(t, err)
	require.True(t, res.OK)

	var channel SellerChannel
	require.NoError(t, db.Where("id = ?", listing.ID).Take(&channel).Error)
	assert.Equal(t, ListingCanary, channel.Status)
	var key ChannelKey
	require.NoError(t, db.Where("channel_id = ?", listing.ID).Take(&key).Error)
	assert.Equal(t, ChannelKeyNormal, key.Status)

	var models []SellerChannelModel
	require.NoError(t, db.Where("channel_id = ?", listing.ID).Order("model ASC").Find(&models).Error)
	require.Len(t, models, 2, "both original models keep a historical shadow row")
	byModel := make(map[string]SellerChannelModel, len(models))
	for _, row := range models {
		byModel[row.Model] = row
	}
	assert.True(t, byModel["deepseek-flash"].Enabled)
	assert.True(t, byModel["deepseek-flash"].VerifiedOpenAIChat)
	assert.False(t, byModel["deepseek-v4-pro"].Enabled, "a dropped model is disabled, not deleted")
	assert.False(t, byModel["deepseek-v4-pro"].VerifiedOpenAIChat)
}

func TestVerifyListingRejects(t *testing.T) {
	db, listing, client := newVerifyListingFixture(t, allGreenHandler())
	limiter := NewVerifyLimiter(VerifyMaxConcurrent, VerifyPerMinute)

	// Non-draft listings are refused before anything is probed or written.
	require.NoError(t, StartVerification(db, listing.ID))
	_, err := VerifyListing(context.Background(), db, client, limiter, listing.ID)
	assert.ErrorIs(t, err, ErrInvalidTransition)
	assert.Empty(t, listVerifyProbes(t, db, listing.ID), "a refused run writes no probe")

	// Unknown listing id.
	_, err = VerifyListing(context.Background(), db, client, limiter, 999999)
	assert.ErrorIs(t, err, ErrListingNotFound)
}

// verifyOfficialKey is the platform-owned DeepSeek key used by the
// fail-closed fingerprint tests.
const verifyOfficialKey = "sk-verify-platform-official"

// fingerprintVerifyHandler serves one mock upstream for both the seller key
// and the platform official key. Token counts differ by bearer token so the
// same URL exercises match, mismatch and official-failure paths, and
// officialFailModel can fail one model's official comparison only.
type fingerprintVerifyHandler struct {
	sellerKey         string
	officialKey       string
	sellerTokens      int64
	officialTokens    int64
	officialStatus    int
	officialFailModel string
}

func (h *fingerprintVerifyHandler) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "application/json")
	switch r.URL.Path {
	case "/models":
		_, _ = w.Write([]byte(`{"object":"list","data":[{"id":"deepseek-flash"},{"id":"deepseek-v4-pro"}]}`))
	case "/user/balance":
		_, _ = w.Write([]byte(`{"balance_infos":[{"currency":"CNY","total_balance":"5.00"}]}`))
	case "/chat/completions":
		var body struct {
			Model string `json:"model"`
		}
		_ = common.DecodeJson(r.Body, &body)
		official := r.Header.Get("Authorization") == "Bearer "+h.officialKey
		if official {
			fail := h.officialStatus != 0 && h.officialStatus != http.StatusOK
			if h.officialFailModel != "" && body.Model == h.officialFailModel {
				fail = true
			}
			if fail {
				w.WriteHeader(http.StatusInternalServerError)
				_, _ = w.Write([]byte(`{"error":"official upstream unavailable"}`))
				return
			}
		}
		tokens := h.sellerTokens
		if official {
			tokens = h.officialTokens
		}
		_, _ = fmt.Fprintf(w,
			`{"model":%q,"choices":[{"message":{"content":"x"}}],"usage":{"prompt_tokens":%d,"prompt_cache_hit_tokens":1,"prompt_cache_miss_tokens":1}}`,
			body.Model, tokens)
	default:
		w.WriteHeader(http.StatusNotFound)
	}
}

// TestVerifyListingTransportErrorFails proves a probe that never reaches the
// vendor cannot pass verification (fail-closed, not unchecked=pass).
func TestVerifyListingTransportErrorFails(t *testing.T) {
	db := newListingTestDB(t)
	listing := createTestListing(t, db, 10023, verifyTestKey)
	limiter := NewVerifyLimiter(VerifyMaxConcurrent, VerifyPerMinute)

	res, err := VerifyListing(context.Background(), db, &http.Client{Transport: failingTransport{}}, limiter, listing.ID)
	require.NoError(t, err)
	assert.False(t, res.OK)
	assert.NotEmpty(t, res.FailReason)
	row, err := GetListing(db, listing.ID)
	require.NoError(t, err)
	assert.Equal(t, ListingDraft, row.Status)
}

// TestVerifyListingMissingUsageFails proves an HTTP 200 chat body without
// usage is not a served model.
func TestVerifyListingMissingUsageFails(t *testing.T) {
	h := allGreenHandler()
	h.chatBody = `{"model":"deepseek-flash","choices":[{"message":{"content":"pong"}}]}`
	db, listing, client := newVerifyListingFixture(t, h)
	limiter := NewVerifyLimiter(VerifyMaxConcurrent, VerifyPerMinute)

	res, err := VerifyListing(context.Background(), db, client, limiter, listing.ID)
	require.NoError(t, err)
	assert.False(t, res.OK)
	assert.NotEmpty(t, res.FailReason)
	for _, mr := range res.ModelResults {
		assert.False(t, mr.OK)
	}
	row, err := GetListing(db, listing.ID)
	require.NoError(t, err)
	assert.Equal(t, ListingDraft, row.Status)
}

// TestVerifyListingMissingPlatformKeyFails proves official fingerprinting is
// fail-closed: once any platform key is configured, a model whose origin
// vendor has no platform key cannot be certified.
func TestVerifyListingMissingPlatformKeyFails(t *testing.T) {
	db, listing, client := newVerifyListingFixture(t, allGreenHandler())
	t.Setenv(PlatformKeysEnv, `{"zhipu":"sk-only-zhipu"}`)
	limiter := NewVerifyLimiter(VerifyMaxConcurrent, VerifyPerMinute)

	res, err := VerifyListing(context.Background(), db, client, limiter, listing.ID)
	require.NoError(t, err)
	assert.False(t, res.OK, "no official reference must never pass verification")
	assert.Contains(t, res.FailReason, "fingerprint")
	assert.Contains(t, res.FailReason, "deepseek")
	require.Len(t, res.Fingerprints, 2)
	for _, fr := range res.Fingerprints {
		assert.False(t, fr.Checked)
		assert.False(t, fr.Matched)
		assert.NotEmpty(t, fr.FailReason)
	}
	row, err := GetListing(db, listing.ID)
	require.NoError(t, err)
	assert.Equal(t, ListingDraft, row.Status)

	probes := listVerifyProbes(t, db, listing.ID)
	require.Len(t, probes, 1)
	assert.False(t, probes[0].OK)
	var detail map[string]any
	require.NoError(t, common.Unmarshal([]byte(probes[0].Detail), &detail))
	assert.Equal(t, true, detail["fingerprint_required"])
	fingerprints, ok := detail["fingerprints"].([]any)
	require.True(t, ok)
	require.Len(t, fingerprints, 2)
}

// TestVerifyListingEmptyPlatformKeysFails covers a defined-but-empty
// MP_PLATFORM_KEYS: the deployment declares official credentials but supplies
// none, so there is no official reference and verification fails closed.
func TestVerifyListingEmptyPlatformKeysFails(t *testing.T) {
	db, listing, client := newVerifyListingFixture(t, allGreenHandler())
	t.Setenv(PlatformKeysEnv, "")
	limiter := NewVerifyLimiter(VerifyMaxConcurrent, VerifyPerMinute)

	res, err := VerifyListing(context.Background(), db, client, limiter, listing.ID)
	require.NoError(t, err)
	assert.False(t, res.OK)
	assert.Contains(t, res.FailReason, "fingerprint")
	row, err := GetListing(db, listing.ID)
	require.NoError(t, err)
	assert.Equal(t, ListingDraft, row.Status)
}

// TestVerifyListingFingerprintMismatchFails covers a callable model whose
// tokenizer does not match the official one: callability alone is not enough.
func TestVerifyListingFingerprintMismatchFails(t *testing.T) {
	h := &fingerprintVerifyHandler{
		sellerKey: verifyTestKey, officialKey: verifyOfficialKey,
		sellerTokens: 500, officialTokens: 100,
	}
	db, listing, client := newVerifyListingFixture(t, h)
	t.Setenv(PlatformKeysEnv, `{"deepseek":"`+verifyOfficialKey+`"}`)
	limiter := NewVerifyLimiter(VerifyMaxConcurrent, VerifyPerMinute)

	res, err := VerifyListing(context.Background(), db, client, limiter, listing.ID)
	require.NoError(t, err)
	assert.False(t, res.OK, "a fingerprint mismatch must not pass")
	assert.Contains(t, res.FailReason, "fingerprint")
	require.Len(t, res.Fingerprints, 2)
	for _, fr := range res.Fingerprints {
		assert.True(t, fr.Checked)
		assert.False(t, fr.Matched)
		assert.NotEmpty(t, fr.FailReason)
	}
	row, err := GetListing(db, listing.ID)
	require.NoError(t, err)
	assert.Equal(t, ListingDraft, row.Status)
}

// TestVerifyListingFingerprintIncompleteFails covers a failed official call:
// without a completed comparison the listing stays in draft.
func TestVerifyListingFingerprintIncompleteFails(t *testing.T) {
	h := &fingerprintVerifyHandler{
		sellerKey: verifyTestKey, officialKey: verifyOfficialKey,
		sellerTokens: 100, officialTokens: 100, officialStatus: http.StatusInternalServerError,
	}
	db, listing, client := newVerifyListingFixture(t, h)
	t.Setenv(PlatformKeysEnv, `{"deepseek":"`+verifyOfficialKey+`"}`)
	limiter := NewVerifyLimiter(VerifyMaxConcurrent, VerifyPerMinute)

	res, err := VerifyListing(context.Background(), db, client, limiter, listing.ID)
	require.NoError(t, err)
	assert.False(t, res.OK)
	assert.Contains(t, res.FailReason, "fingerprint")
	for _, fr := range res.Fingerprints {
		assert.False(t, fr.Checked)
		assert.False(t, fr.Matched)
	}
	row, err := GetListing(db, listing.ID)
	require.NoError(t, err)
	assert.Equal(t, ListingDraft, row.Status)
}

// TestVerifyListingFingerprintOneModelFails proves a single uncertified model
// blocks the whole listing: every participating key×model needs BOTH a
// successful call and a matching fingerprint.
func TestVerifyListingFingerprintOneModelFails(t *testing.T) {
	h := &fingerprintVerifyHandler{
		sellerKey: verifyTestKey, officialKey: verifyOfficialKey,
		sellerTokens: 100, officialTokens: 100, officialFailModel: "deepseek-v4-pro",
	}
	db, listing, client := newVerifyListingFixture(t, h)
	t.Setenv(PlatformKeysEnv, `{"deepseek":"`+verifyOfficialKey+`"}`)
	limiter := NewVerifyLimiter(VerifyMaxConcurrent, VerifyPerMinute)

	res, err := VerifyListing(context.Background(), db, client, limiter, listing.ID)
	require.NoError(t, err)
	assert.False(t, res.OK)
	require.Len(t, res.Fingerprints, 2)
	assert.True(t, res.Fingerprints[0].Matched, "the first model's comparison passed")
	assert.False(t, res.Fingerprints[1].Matched, "one failing model blocks the listing")
	row, err := GetListing(db, listing.ID)
	require.NoError(t, err)
	assert.Equal(t, ListingDraft, row.Status)
}

// TestVerifyListingFingerprintMatchPasses is the all-green fail-closed path:
// both models are callable and both tokenizer comparisons match.
func TestVerifyListingFingerprintMatchPasses(t *testing.T) {
	h := &fingerprintVerifyHandler{
		sellerKey: verifyTestKey, officialKey: verifyOfficialKey,
		sellerTokens: 100, officialTokens: 100,
	}
	db, listing, client := newVerifyListingFixture(t, h)
	t.Setenv(PlatformKeysEnv, `{"deepseek":"`+verifyOfficialKey+`"}`)
	limiter := NewVerifyLimiter(VerifyMaxConcurrent, VerifyPerMinute)

	res, err := VerifyListing(context.Background(), db, client, limiter, listing.ID)
	require.NoError(t, err)
	require.True(t, res.OK, "fail reason: %s", res.FailReason)
	require.Len(t, res.Fingerprints, 2)
	for _, fr := range res.Fingerprints {
		assert.True(t, fr.Checked)
		assert.True(t, fr.Matched)
	}
	row, err := GetListing(db, listing.ID)
	require.NoError(t, err)
	assert.Equal(t, ListingCanary, row.Status, "verification promotes draft → verifying → canary")
}

// ---------------------------------------------------------------------------
// Capability-aware verification (embedding / rerank)
// ---------------------------------------------------------------------------

// seedCapabilityModel inserts one operator-defined standard model with the
// given capability tags and a flat official price so a listing may select it.
func seedCapabilityModel(t *testing.T, db *gorm.DB, name, vendor, capabilities string) {
	t.Helper()
	require.NoError(t, db.Create(&ModelPool{
		Name:          name,
		OriginVendor:  vendor,
		ContextLength: 8192,
		Capabilities:  capabilities,
		Aliases:       `[]`,
		VerifyPrompt:  poolVerifyPrompt,
		Status:        PoolStatusActive,
	}).Error)
	require.NoError(t, db.Create(&PriceBook{
		Model:                 name,
		Vendor:                vendor,
		Tier:                  TierFlat,
		Version:               1,
		InputMicroPerMTok:     1_000_000,
		OutputMicroPerMTok:    4_000_000,
		CacheReadMicroPerMTok: 0,
		EffectiveAt:           time.Now().Add(-time.Hour),
	}).Error)
}

// createCapabilityListing creates a draft listing on the seeded deepseek
// vendor selecting one operator-defined model.
func createCapabilityListing(t *testing.T, db *gorm.DB, model string) Listing {
	t.Helper()
	listing, err := CreateListing(db, CreateListingInput{
		SellerID:        10023,
		VendorID:        SeedVendorDeepSeek,
		APIKey:          verifyTestKey,
		Models:          []string{model},
		MultiplierMilli: 300,
	})
	require.NoError(t, err)
	return listing
}

// seedPerCallModel inserts an operator-defined per-call model (capabilities
// such as ["image"] or ["audio"], PerCallPriceMicro set) with NO token price
// book row, so listing/verification tests exercise the per-call sellable path.
func seedPerCallModel(t *testing.T, db *gorm.DB, name, vendor, capabilities string, unit int64) {
	t.Helper()
	require.NoError(t, db.Create(&ModelPool{
		Name:                 name,
		OriginVendor:         vendor,
		Capabilities:         capabilities,
		Aliases:              `[]`,
		VerifyPrompt:         poolVerifyPrompt,
		Status:               PoolStatusActive,
		PerCallPriceMicro:    unit,
		PlazaMultiplierMilli: 1000,
	}).Error)
}

// seedPerCallImageModel inserts a per-call image model.
func seedPerCallImageModel(t *testing.T, db *gorm.DB, name, vendor string, unit int64) {
	t.Helper()
	seedPerCallModel(t, db, name, vendor, `["image"]`, unit)
}

// seedPerCallAudioModel inserts a per-call audio model.
func seedPerCallAudioModel(t *testing.T, db *gorm.DB, name, vendor string, unit int64) {
	t.Helper()
	seedPerCallModel(t, db, name, vendor, `["audio"]`, unit)
}

// testPNGBytes returns the bytes of a minimal PNG header carrying width×height.
// The drawing probes only parse IHDR dimensions from a decoded b64 payload, so
// pixel data is unnecessary.
func testPNGBytes(width, height int) []byte {
	header := make([]byte, 24)
	copy(header, pngHeaderSignature)
	binary.BigEndian.PutUint32(header[8:12], 13)
	copy(header[12:16], "IHDR")
	binary.BigEndian.PutUint32(header[16:20], uint32(width))
	binary.BigEndian.PutUint32(header[20:24], uint32(height))
	return header
}

// testJPEGBytes returns a minimal JPEG segment chain carrying an SOF0 frame of
// width×height (enough for the dimension parser; no entropy-coded data).
func testJPEGBytes(width, height int) []byte {
	return []byte{
		0xFF, 0xD8, // SOI
		0xFF, 0xC0, 0x00, 0x0B, // SOF0, length 11
		0x08, // precision
		byte(height >> 8), byte(height),
		byte(width >> 8), byte(width),
		0x01, 0x01, 0x11, 0x00,
		0xFF, 0xD9, // EOI
	}
}

// imageB64ProbeResp builds an images response whose single payload is a b64
// PNG or JPEG of the given dimensions.
func imageB64ProbeResp(width, height int, format string) string {
	raw := testPNGBytes(width, height)
	if format == "jpeg" {
		raw = testJPEGBytes(width, height)
	}
	return fmt.Sprintf(`{"created":1730000000,"data":[{"b64_json":%q}],"usage":{"input_tokens":4,"output_tokens":1,"total_tokens":5}}`,
		base64.StdEncoding.EncodeToString(raw))
}

// newCapabilityVerifyFixture builds the schema, an operator-defined model with
// the given capabilities, a draft listing selecting it, and a client that
// redirects the deepseek vendor base URL to the mock handler.
func newCapabilityVerifyFixture(t *testing.T, h http.Handler, model, capabilities string) (*gorm.DB, Listing, *http.Client) {
	t.Helper()
	resetFingerprintCacheForTest()
	db := newListingTestDB(t)
	seedCapabilityModel(t, db, model, SeedVendorDeepSeek, capabilities)
	listing := createCapabilityListing(t, db, model)
	srv := httptest.NewServer(h)
	t.Cleanup(srv.Close)
	target, err := url.Parse(srv.URL)
	require.NoError(t, err)
	return db, listing, &http.Client{Transport: rewriteTransport{target: target}}
}

const (
	defaultEmbeddingProbeResp = `{"object":"list","data":[{"object":"embedding","index":0,"embedding":[0.1,0.2,0.3]}],"usage":{"prompt_tokens":1,"total_tokens":1}}`
	defaultRerankProbeResp    = `{"results":[{"index":0,"relevance_score":0.9}],"usage":{"total_tokens":3}}`
	defaultImageProbeResp     = `{"created":1730000000,"data":[{"url":"https://cdn.example/probe.png"}],"usage":{"input_tokens":4,"output_tokens":1,"total_tokens":5}}`
	defaultAudioASRProbeResp  = `{"text":"hello world","usage":{"prompt_tokens":12,"completion_tokens":3,"total_tokens":15}}`
)

// testMP3Payload is a minimal MP3 payload (ID3 header + one frame sync) used
// by the audio probe mocks.
var testMP3Payload = []byte("ID3\x04\x00\x00\x00\x00\x00\x00\xff\xfb\x90\x00\x00\x00\x00")

// testAudioPayload returns a bytes payload recognized as one of the audio
// containers the probe accepts.
func testAudioPayload(format string) []byte {
	switch format {
	case "wav":
		return []byte("RIFF\x24\x00\x00\x00WAVEfmt \x10\x00\x00\x00")
	case "ogg":
		return []byte("OggS\x00\x02\x00\x00\x00\x00\x00\x00")
	case "flac":
		return []byte("fLaC\x00\x00\x00\x00")
	default:
		return testMP3Payload
	}
}

// capabilityMock is a mock OpenAI-compatible vendor for capability probes. It
// records which endpoints and request bodies it saw so tests can prove an
// embedding/rerank model never receives the legacy chat probe. Chat answers 500
// by default; the input-only endpoints answer 200 with real shapes.
type capabilityMock struct {
	models        []string
	allowedModels []string

	embeddingStatus          int
	embeddingResp            string
	rerankStatus             int
	rerankResp               string
	imageStatus              int
	imageResp                string
	audioSpeechStatus        int
	audioSpeechResp          string
	audioSpeechContentType   string
	audioSpeechEmpty         bool
	audioTranscriptionStatus int
	audioTranscriptionResp   string
	chatStatus               int
	chatResp                 string

	embeddingCalls          atomic.Int32
	rerankCalls             atomic.Int32
	imageCalls              atomic.Int32
	audioSpeechCalls        atomic.Int32
	audioTranscriptionCalls atomic.Int32
	chatCalls               atomic.Int32

	mu                        sync.Mutex
	embeddingBody             map[string]any
	rerankBody                map[string]any
	imageBody                 map[string]any
	audioSpeechBody           map[string]any
	audioTranscriptionModel   string
	audioTranscriptionFormat  string
	audioTranscriptionHasFile bool
	lastAuth                  string
}

func (h *capabilityMock) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	h.mu.Lock()
	h.lastAuth = r.Header.Get("Authorization")
	h.mu.Unlock()
	w.Header().Set("Content-Type", "application/json")
	switch r.URL.Path {
	case "/models":
		data := make([]map[string]string, 0, len(h.models))
		for _, m := range h.models {
			data = append(data, map[string]string{"id": m})
		}
		raw, _ := common.Marshal(map[string]any{"object": "list", "data": data})
		_, _ = w.Write(raw)
	case "/user/balance":
		_, _ = w.Write([]byte(`{"is_available":true,"balance_infos":[{"currency":"CNY","total_balance":"5.00"}]}`))
	case "/chat/completions":
		h.chatCalls.Add(1)
		h.writeProbeStatus(w, h.chatStatus, http.StatusInternalServerError)
		if h.chatResp != "" {
			_, _ = w.Write([]byte(h.chatResp))
		} else {
			_, _ = w.Write([]byte(`{"error":{"message":"chat probe must not be used for an input-only model"}}`))
		}
	case "/v1/embeddings":
		h.embeddingCalls.Add(1)
		body := decodeCapabilityMockBody(r)
		h.mu.Lock()
		h.embeddingBody = body
		h.mu.Unlock()
		if !capabilityMockAllows(h.allowedModels, body) {
			w.WriteHeader(http.StatusNotFound)
			_, _ = w.Write([]byte(`{"error":{"message":"model not found"}}`))
			return
		}
		h.writeProbeStatus(w, h.embeddingStatus, http.StatusOK)
		if h.embeddingResp != "" {
			_, _ = w.Write([]byte(h.embeddingResp))
			return
		}
		_, _ = w.Write([]byte(defaultEmbeddingProbeResp))
	case "/v1/rerank":
		h.rerankCalls.Add(1)
		body := decodeCapabilityMockBody(r)
		h.mu.Lock()
		h.rerankBody = body
		h.mu.Unlock()
		if !capabilityMockAllows(h.allowedModels, body) {
			w.WriteHeader(http.StatusNotFound)
			_, _ = w.Write([]byte(`{"error":{"message":"model not found"}}`))
			return
		}
		h.writeProbeStatus(w, h.rerankStatus, http.StatusOK)
		if h.rerankResp != "" {
			_, _ = w.Write([]byte(h.rerankResp))
			return
		}
		_, _ = w.Write([]byte(defaultRerankProbeResp))
	case "/v1/images/generations":
		h.imageCalls.Add(1)
		body := decodeCapabilityMockBody(r)
		h.mu.Lock()
		h.imageBody = body
		h.mu.Unlock()
		if !capabilityMockAllows(h.allowedModels, body) {
			w.WriteHeader(http.StatusNotFound)
			_, _ = w.Write([]byte(`{"error":{"message":"model not found"}}`))
			return
		}
		h.writeProbeStatus(w, h.imageStatus, http.StatusOK)
		if h.imageResp != "" {
			_, _ = w.Write([]byte(h.imageResp))
			return
		}
		_, _ = w.Write([]byte(defaultImageProbeResp))
	case "/v1/audio/speech":
		h.audioSpeechCalls.Add(1)
		body := decodeCapabilityMockBody(r)
		h.mu.Lock()
		h.audioSpeechBody = body
		h.mu.Unlock()
		if !capabilityMockAllows(h.allowedModels, body) {
			w.WriteHeader(http.StatusNotFound)
			_, _ = w.Write([]byte(`{"error":{"message":"model not found"}}`))
			return
		}
		contentType := h.audioSpeechContentType
		if contentType == "" {
			contentType = "audio/mpeg"
		}
		w.Header().Set("Content-Type", contentType)
		status := h.audioSpeechStatus
		if status == 0 {
			status = http.StatusOK
		}
		w.WriteHeader(status)
		if status == http.StatusOK && !h.audioSpeechEmpty {
			if h.audioSpeechResp != "" {
				_, _ = w.Write([]byte(h.audioSpeechResp))
			} else {
				_, _ = w.Write(testAudioPayload("mp3"))
			}
		}
	case "/v1/audio/transcriptions":
		h.audioTranscriptionCalls.Add(1)
		_ = r.ParseMultipartForm(1 << 20)
		h.mu.Lock()
		h.audioTranscriptionModel = r.FormValue("model")
		h.audioTranscriptionFormat = r.FormValue("response_format")
		h.audioTranscriptionHasFile = r.MultipartForm != nil && len(r.MultipartForm.File["file"]) > 0
		h.mu.Unlock()
		w.Header().Set("Content-Type", "application/json")
		status := h.audioTranscriptionStatus
		if status == 0 {
			status = http.StatusOK
		}
		w.WriteHeader(status)
		if status != http.StatusOK {
			_, _ = w.Write([]byte(`{"error":{"message":"model not found"}}`))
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

func (h *capabilityMock) writeProbeStatus(w http.ResponseWriter, configured, fallback int) {
	if configured == 0 {
		configured = fallback
	}
	w.WriteHeader(configured)
}

func decodeCapabilityMockBody(r *http.Request) map[string]any {
	body := map[string]any{}
	_ = common.DecodeJson(r.Body, &body)
	return body
}

func capabilityMockAllows(allowed []string, body map[string]any) bool {
	if len(allowed) == 0 {
		return true
	}
	model, _ := body["model"].(string)
	return containsString(allowed, model)
}

func (h *capabilityMock) embeddingRequest() map[string]any {
	h.mu.Lock()
	defer h.mu.Unlock()
	return h.embeddingBody
}

func (h *capabilityMock) rerankRequest() map[string]any {
	h.mu.Lock()
	defer h.mu.Unlock()
	return h.rerankBody
}

func (h *capabilityMock) imageRequest() map[string]any {
	h.mu.Lock()
	defer h.mu.Unlock()
	return h.imageBody
}

func (h *capabilityMock) audioSpeechRequest() map[string]any {
	h.mu.Lock()
	defer h.mu.Unlock()
	return h.audioSpeechBody
}

func (h *capabilityMock) audioTranscriptionRequest() (model, responseFormat string, hasFile bool) {
	h.mu.Lock()
	defer h.mu.Unlock()
	return h.audioTranscriptionModel, h.audioTranscriptionFormat, h.audioTranscriptionHasFile
}

func (h *capabilityMock) authHeader() string {
	h.mu.Lock()
	defer h.mu.Unlock()
	return h.lastAuth
}

// TestResolveListingProbeKind pins the capability classification: exact names,
// aliases, precedence, and the fail-closed reasons when a model or an adapter
// is missing.
func TestResolveListingProbeKind(t *testing.T) {
	db := newListingTestDB(t)
	seedCapabilityModel(t, db, "embed-probe-kind", SeedVendorDeepSeek, `["embedding"]`)
	seedCapabilityModel(t, db, "rerank-probe-kind", SeedVendorDeepSeek, `["rerank"]`)
	seedCapabilityModel(t, db, "dual-probe-kind", SeedVendorDeepSeek, `["text","embedding"]`)
	seedCapabilityModel(t, db, "dual-image-embed-kind", SeedVendorDeepSeek, `["image","embedding"]`)
	seedCapabilityModel(t, db, "empty-probe-kind", SeedVendorDeepSeek, `[]`)
	seedCapabilityModel(t, db, "image-probe-kind", SeedVendorDeepSeek, `["image"]`)
	seedCapabilityModel(t, db, "dual-image-probe-kind", SeedVendorDeepSeek, `["text","image"]`)
	seedCapabilityModel(t, db, "video-probe-kind", SeedVendorDeepSeek, `["video"]`)
	seedCapabilityModel(t, db, "audio-probe-kind", SeedVendorDeepSeek, `["audio"]`)
	seedCapabilityModel(t, db, "chat-audio-probe-kind", SeedVendorDeepSeek, `["text","audio"]`)
	seedPerCallAudioModel(t, db, "per-call-audio-probe-kind", SeedVendorDeepSeek, 1_500_000)
	seedPerCallModel(t, db, "per-call-chat-audio-probe-kind", SeedVendorDeepSeek, `["text","audio"]`, 1_500_000)
	require.NoError(t, db.Model(&ModelPool{}).Where("name = ?", "embed-probe-kind").
		Update("aliases", `["Embed-Alias"]`).Error)

	cases := []struct {
		model    string
		wantKind modelProbeKind
		wantFail string
	}{
		{"deepseek-flash", modelProbeKindChat, ""},
		{"embed-probe-kind", modelProbeKindEmbedding, ""},
		{"Embed-Alias", modelProbeKindEmbedding, ""},
		{"rerank-probe-kind", modelProbeKindRerank, ""},
		{"dual-probe-kind", modelProbeKindEmbedding, "embedding takes precedence"},
		{"dual-image-embed-kind", modelProbeKindEmbedding, "embedding takes precedence"},
		{"image-probe-kind", modelProbeKindImage, ""},
		{"dual-image-probe-kind", modelProbeKindImage, ""},
		{"audio-probe-kind", modelProbeKindAudio, ""},
		// A token-priced multimodal chat model carrying `audio` keeps the chat
		// probe (the seeded doubao-seed-evolving case); an audio model sold per
		// call takes the audio probe even when it also carries `text`.
		{"chat-audio-probe-kind", modelProbeKindChat, ""},
		{"per-call-audio-probe-kind", modelProbeKindAudio, ""},
		{"per-call-chat-audio-probe-kind", modelProbeKindAudio, ""},
		{"video-probe-kind", "", "暂无对应的验真探针"},
		{"empty-probe-kind", "", "能力标签"},
		{"not-in-pool-kind", "", "模型池"},
	}
	for _, tc := range cases {
		kind, _, fail := resolveListingProbeKind(db, tc.model)
		assert.Equal(t, tc.wantKind, kind, "model %q", tc.model)
		if tc.wantFail == "embedding takes precedence" {
			assert.Empty(t, fail, "model %q", tc.model)
			continue
		}
		if tc.wantFail == "" {
			assert.Empty(t, fail, "model %q", tc.model)
			continue
		}
		assert.Contains(t, fail, tc.wantFail, "model %q", tc.model)
	}

	// An unresolvable model fails before any network call, even with no client.
	out, kind := probeModelByCapability(context.Background(), nil, db, nil,
		"https://api.deepseek.com", "not-in-pool-kind", "not-in-pool-kind", verifyTestKey)
	assert.False(t, out.OK)
	assert.Contains(t, out.FailReason, "模型池")
	assert.Empty(t, kind)
}

// TestCapabilityProbeEndpoint pins the endpoint path rules: versioned bases
// never double /v1, root bases get /v1, and chat keeps its legacy path.
func TestCapabilityProbeEndpoint(t *testing.T) {
	cases := []struct {
		base string
		kind modelProbeKind
		want string
	}{
		{"https://api.deepseek.com", modelProbeKindEmbedding, "https://api.deepseek.com/v1/embeddings"},
		{"https://api.moonshot.cn/v1", modelProbeKindEmbedding, "https://api.moonshot.cn/v1/embeddings"},
		{"https://dashscope.aliyuncs.com/compatible-mode/v1", modelProbeKindRerank, "https://dashscope.aliyuncs.com/compatible-mode/v1/rerank"},
		{"https://ark.cn-beijing.volces.com/api/v3", modelProbeKindEmbedding, "https://ark.cn-beijing.volces.com/api/v3/embeddings"},
		{"https://example.com/", modelProbeKindRerank, "https://example.com/v1/rerank"},
		{"https://api.openai.com", modelProbeKindImage, "https://api.openai.com/v1/images/generations"},
		{"https://api.openai.com/v1", modelProbeKindImage, "https://api.openai.com/v1/images/generations"},
		{"https://ark.cn-beijing.volces.com/api/v3", modelProbeKindImage, "https://ark.cn-beijing.volces.com/api/v3/images/generations"},
		{"https://api.deepseek.com", modelProbeKindChat, "https://api.deepseek.com/chat/completions"},
	}
	for _, tc := range cases {
		assert.Equal(t, tc.want, capabilityProbeEndpoint(tc.base, tc.kind), "base=%q kind=%s", tc.base, tc.kind)
	}
}

// TestVerifyListingEmbeddingProbe covers a listing that passes on the
// embedding endpoint, plus the failure paths (missing usage, empty data,
// upstream error, malformed body, model not in /models). Chat is never called.
func TestVerifyListingEmbeddingProbe(t *testing.T) {
	cases := []struct {
		name       string
		mutate     func(*capabilityMock)
		wantOK     bool
		wantReason string
		wantProbed bool
	}{
		{name: "all green", mutate: func(*capabilityMock) {}, wantOK: true, wantProbed: true},
		{name: "missing usage", mutate: func(h *capabilityMock) {
			h.embeddingResp = `{"data":[{"embedding":[0.1,0.2]}],"usage":{}}`
		}, wantReason: "usage", wantProbed: true},
		{name: "empty embedding data", mutate: func(h *capabilityMock) {
			h.embeddingResp = `{"data":[],"usage":{"prompt_tokens":1}}`
		}, wantReason: "embedding 数据", wantProbed: true},
		{name: "empty embedding vector", mutate: func(h *capabilityMock) {
			h.embeddingResp = `{"data":[{"embedding":[]}],"usage":{"prompt_tokens":1}}`
		}, wantReason: "embedding 数据", wantProbed: true},
		{name: "upstream 500", mutate: func(h *capabilityMock) {
			h.embeddingStatus = http.StatusInternalServerError
			h.embeddingResp = `{"error":{"message":"secret upstream body must not be echoed"}}`
		}, wantReason: "上游服务异常", wantProbed: true},
		{name: "malformed body", mutate: func(h *capabilityMock) {
			h.embeddingResp = `not json at all`
		}, wantReason: "无法解析", wantProbed: true},
		{name: "model not exposed by key", mutate: func(h *capabilityMock) {
			h.models = []string{"other-model"}
		}, wantReason: "可用模型列表", wantProbed: false},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			h := &capabilityMock{models: []string{"embed-probe"}}
			tc.mutate(h)
			db, listing, client := newCapabilityVerifyFixture(t, h, "embed-probe", `["embedding"]`)
			res, err := VerifyListing(context.Background(), db, client,
				NewVerifyLimiter(VerifyMaxConcurrent, VerifyPerMinute), listing.ID)
			require.NoError(t, err)
			assert.Equal(t, tc.wantOK, res.OK, "fail reason: %s", res.FailReason)
			assert.Zero(t, h.chatCalls.Load(), "an embedding model must never receive a chat probe")
			require.Len(t, res.ModelResults, 1)
			assert.Equal(t, "embed-probe", res.ModelResults[0].Model)
			assert.False(t, res.ModelResults[0].PromptCacheSupport)

			row, err := GetListing(db, listing.ID)
			require.NoError(t, err)
			assert.NotContains(t, res.FailReason, verifyTestKey)
			assert.NotContains(t, res.FailReason, "secret upstream body")
			if tc.wantOK {
				assert.Empty(t, res.FailReason)
				assert.True(t, res.ModelResults[0].OK)
				assert.Equal(t, ListingCanary, row.Status)
			} else {
				assert.Contains(t, res.FailReason, tc.wantReason)
				assert.False(t, res.ModelResults[0].OK)
				assert.Equal(t, ListingDraft, row.Status)
			}
			probes := listVerifyProbes(t, db, listing.ID)
			require.Len(t, probes, 1)
			assert.NotContains(t, probes[0].Detail, verifyTestKey, "§2.3: probe detail carries no key")
			assert.NotContains(t, probes[0].Detail, "secret upstream body")

			if tc.wantProbed {
				assert.Equal(t, int32(1), h.embeddingCalls.Load())
				body := h.embeddingRequest()
				require.NotNil(t, body)
				assert.Equal(t, "embed-probe", body["model"])
				assert.Equal(t, embeddingProbeInput, body["input"])
				assert.Equal(t, "Bearer "+verifyTestKey, h.authHeader())
			} else {
				assert.Zero(t, h.embeddingCalls.Load())
			}
		})
	}
}

// TestVerifyListingRerankProbe covers a listing that passes on the rerank
// endpoint, plus missing results/usage and upstream failure; chat is never called.
func TestVerifyListingRerankProbe(t *testing.T) {
	cases := []struct {
		name       string
		mutate     func(*capabilityMock)
		wantOK     bool
		wantReason string
	}{
		{name: "all green", mutate: func(*capabilityMock) {}, wantOK: true},
		{name: "empty results", mutate: func(h *capabilityMock) {
			h.rerankResp = `{"results":[],"usage":{"total_tokens":3}}`
		}, wantReason: "rerank 结果"},
		{name: "missing usage", mutate: func(h *capabilityMock) {
			h.rerankResp = `{"results":[{"index":0,"relevance_score":0.9}]}`
		}, wantReason: "usage"},
		{name: "upstream 500", mutate: func(h *capabilityMock) {
			h.rerankStatus = http.StatusInternalServerError
			h.rerankResp = `{"error":{"message":"secret upstream body must not be echoed"}}`
		}, wantReason: "上游服务异常"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			h := &capabilityMock{models: []string{"rerank-probe"}}
			tc.mutate(h)
			db, listing, client := newCapabilityVerifyFixture(t, h, "rerank-probe", `["rerank"]`)
			res, err := VerifyListing(context.Background(), db, client,
				NewVerifyLimiter(VerifyMaxConcurrent, VerifyPerMinute), listing.ID)
			require.NoError(t, err)
			assert.Equal(t, tc.wantOK, res.OK, "fail reason: %s", res.FailReason)
			assert.Zero(t, h.chatCalls.Load(), "a rerank model must never receive a chat probe")
			assert.Equal(t, int32(1), h.rerankCalls.Load())
			body := h.rerankRequest()
			require.NotNil(t, body)
			assert.Equal(t, "rerank-probe", body["model"])
			assert.Equal(t, rerankProbeQuery, body["query"])
			docs, ok := body["documents"].([]any)
			require.True(t, ok, "documents: %v", body["documents"])
			assert.Equal(t, rerankProbeDocuments, []string{docs[0].(string), docs[1].(string)})
			assert.EqualValues(t, 1, body["top_n"])

			row, err := GetListing(db, listing.ID)
			require.NoError(t, err)
			if tc.wantOK {
				assert.Equal(t, ListingCanary, row.Status)
				assert.Empty(t, res.FailReason)
			} else {
				assert.Contains(t, res.FailReason, tc.wantReason)
				assert.Equal(t, ListingDraft, row.Status)
				assert.NotContains(t, res.FailReason, verifyTestKey)
				assert.NotContains(t, res.FailReason, "secret upstream body")
			}
		})
	}
}

// TestVerifyListingImageProbe covers a per-call image model: verification
// sends one minimal /v1/images/generations request (model, fixed prompt, n=1,
// no size/quality), accepts url or decodable b64_json payloads, and never
// calls chat/embedding/rerank. Missing data, payload-less entries, malformed
// b64, upstream errors and missing /models exposure fail closed without
// echoing the key or upstream body.
func TestVerifyListingImageProbe(t *testing.T) {
	cases := []struct {
		name       string
		mutate     func(*capabilityMock)
		wantOK     bool
		wantReason string
		wantProbed bool
	}{
		{name: "all green url", mutate: func(*capabilityMock) {}, wantOK: true, wantProbed: true},
		{name: "all green b64 png", mutate: func(h *capabilityMock) {
			h.imageResp = imageB64ProbeResp(64, 64, "png")
		}, wantOK: true, wantProbed: true},
		{name: "no usage is accepted", mutate: func(h *capabilityMock) {
			h.imageResp = `{"created":1730000000,"data":[{"url":"https://cdn.example/no-usage.png"}]}`
		}, wantOK: true, wantProbed: true},
		{name: "missing data", mutate: func(h *capabilityMock) {
			h.imageResp = `{"data":[],"usage":{"input_tokens":4}}`
		}, wantReason: "图像数据", wantProbed: true},
		{name: "payload-less entry", mutate: func(h *capabilityMock) {
			h.imageResp = `{"data":[{"revised_prompt":"only a prompt"}]}`
		}, wantReason: "url 或 b64_json", wantProbed: true},
		{name: "bad base64", mutate: func(h *capabilityMock) {
			h.imageResp = `{"data":[{"b64_json":"!!!not-base64!!!"}]}`
		}, wantReason: "b64_json 无法解码", wantProbed: true},
		{name: "upstream 500", mutate: func(h *capabilityMock) {
			h.imageStatus = http.StatusInternalServerError
			h.imageResp = `{"error":{"message":"secret upstream body must not be echoed"}}`
		}, wantReason: "上游服务异常", wantProbed: true},
		{name: "malformed body", mutate: func(h *capabilityMock) {
			h.imageResp = `not json at all`
		}, wantReason: "无法解析", wantProbed: true},
		{name: "model not exposed by key", mutate: func(h *capabilityMock) {
			h.models = []string{"other-model"}
		}, wantReason: "可用模型列表", wantProbed: false},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			h := &capabilityMock{models: []string{"image-probe"}, chatStatus: http.StatusNotFound}
			tc.mutate(h)
			db, listing, client := newCapabilityVerifyFixture(t, h, "image-probe", `["image"]`)
			res, err := VerifyListing(context.Background(), db, client,
				NewVerifyLimiter(VerifyMaxConcurrent, VerifyPerMinute), listing.ID)
			require.NoError(t, err)
			assert.Equal(t, tc.wantOK, res.OK, "fail reason: %s", res.FailReason)
			assert.Zero(t, h.chatCalls.Load(), "an image model must never receive a chat probe")
			assert.Zero(t, h.embeddingCalls.Load())
			assert.Zero(t, h.rerankCalls.Load())
			require.Len(t, res.ModelResults, 1)
			assert.Equal(t, "image-probe", res.ModelResults[0].Model)
			assert.False(t, res.ModelResults[0].PromptCacheSupport)

			row, err := GetListing(db, listing.ID)
			require.NoError(t, err)
			assert.NotContains(t, res.FailReason, verifyTestKey)
			assert.NotContains(t, res.FailReason, "secret upstream body")
			if tc.wantOK {
				assert.Empty(t, res.FailReason)
				assert.True(t, res.ModelResults[0].OK)
				assert.Equal(t, ListingCanary, row.Status)
			} else {
				assert.Contains(t, res.FailReason, tc.wantReason)
				assert.False(t, res.ModelResults[0].OK)
				assert.Equal(t, ListingDraft, row.Status)
			}
			probes := listVerifyProbes(t, db, listing.ID)
			require.Len(t, probes, 1)
			assert.NotContains(t, probes[0].Detail, verifyTestKey, "§2.3: probe detail carries no key")
			assert.NotContains(t, probes[0].Detail, "secret upstream body")

			if tc.wantProbed {
				assert.Equal(t, int32(1), h.imageCalls.Load())
				body := h.imageRequest()
				require.NotNil(t, body)
				assert.Equal(t, "image-probe", body["model"])
				assert.Equal(t, imageProbePrompt, body["prompt"])
				assert.EqualValues(t, 1, body["n"])
				assert.NotContains(t, body, "size", "optional parameters stay out of the minimal probe")
				assert.NotContains(t, body, "quality")
				assert.Equal(t, "Bearer "+verifyTestKey, h.authHeader())
			} else {
				assert.Zero(t, h.imageCalls.Load())
			}
		})
	}
}

// TestVerifyListingAudioProbe covers per-call audio models: verification tries
// the minimal /v1/audio/speech request first and, when that endpoint is
// unsupported for the model (400/404/405 or a non-audio 2xx), falls back to the
// multipart /v1/audio/transcriptions probe with the embedded WAV fixture. It
// accepts a real audio payload (2xx + audio/* + parseable WAV/MP3/OGG/… header)
// or a non-empty transcript JSON, records the detected protocol in
// AudioMode/audio_mode, never calls chat/embedding/rerank/image, and fails
// closed for empty audio, empty transcript, malformed responses and upstream
// errors without echoing the key or upstream body.
func TestVerifyListingAudioProbe(t *testing.T) {
	cases := []struct {
		name        string
		mutate      func(*capabilityMock)
		wantOK      bool
		wantMode    string
		wantReason  string
		wantReason2 string
		wantSpeech  int32
		wantTrans   int32
		wantProbed  bool
	}{
		{
			name: "speech success", mutate: func(*capabilityMock) {},
			wantOK: true, wantMode: string(audioProbeModeSpeech), wantSpeech: 1, wantProbed: true,
		},
		{
			name: "ASR speech 404 falls back to transcription",
			mutate: func(h *capabilityMock) {
				h.audioSpeechStatus = http.StatusNotFound
				h.audioSpeechResp = `{"error":{"message":"speech endpoint not supported"}}`
			},
			wantOK: true, wantMode: string(audioProbeModeTranscription), wantSpeech: 1, wantTrans: 1, wantProbed: true,
		},
		{
			name: "ASR speech 400 falls back to transcription",
			mutate: func(h *capabilityMock) {
				h.audioSpeechStatus = http.StatusBadRequest
			},
			wantOK: true, wantMode: string(audioProbeModeTranscription), wantSpeech: 1, wantTrans: 1, wantProbed: true,
		},
		{
			name: "both speech and transcription fail names both reasons",
			mutate: func(h *capabilityMock) {
				h.audioSpeechStatus = http.StatusNotFound
				h.audioTranscriptionStatus = http.StatusNotFound
				h.audioTranscriptionResp = `{"error":{"message":"secret upstream body must not be echoed"}}`
			},
			wantReason: "音频语音探针失败", wantReason2: "音频转写探针失败", wantSpeech: 1, wantTrans: 1, wantProbed: true,
		},
		{
			name: "speech 2xx empty audio fails without fallback",
			mutate: func(h *capabilityMock) {
				h.audioSpeechEmpty = true
			},
			wantReason: "音频数据为空", wantSpeech: 1, wantTrans: 0, wantProbed: true,
		},
		{
			name: "speech 2xx JSON error falls back then fails when ASR also fails",
			mutate: func(h *capabilityMock) {
				h.audioSpeechContentType = "application/json"
				h.audioSpeechResp = `{"error":{"message":"not an audio endpoint"}}`
				h.audioTranscriptionStatus = http.StatusNotFound
			},
			wantReason: "不是有效音频", wantSpeech: 1, wantTrans: 1, wantProbed: true,
		},
		{
			name: "speech 500 fails without fallback",
			mutate: func(h *capabilityMock) {
				h.audioSpeechStatus = http.StatusInternalServerError
				h.audioSpeechResp = `{"error":{"message":"secret upstream body must not be echoed"}}`
			},
			wantReason: "上游服务异常", wantSpeech: 1, wantTrans: 0, wantProbed: true,
		},
		{
			name: "transcription empty text fails",
			mutate: func(h *capabilityMock) {
				h.audioSpeechStatus = http.StatusNotFound
				h.audioTranscriptionResp = `{"text":"   "}`
			},
			wantReason: "转录文本为空", wantSpeech: 1, wantTrans: 1, wantProbed: true,
		},
		{
			name: "transcription malformed body fails",
			mutate: func(h *capabilityMock) {
				h.audioSpeechStatus = http.StatusNotFound
				h.audioTranscriptionResp = `not json at all`
			},
			wantReason: "无法解析", wantSpeech: 1, wantTrans: 1, wantProbed: true,
		},
		{
			name: "model not exposed by key",
			mutate: func(h *capabilityMock) {
				h.models = []string{"other-model"}
			},
			wantReason: "可用模型列表", wantSpeech: 0, wantTrans: 0, wantProbed: false,
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			h := &capabilityMock{models: []string{"audio-probe"}, chatStatus: http.StatusNotFound}
			tc.mutate(h)
			db, listing, client := newCapabilityVerifyFixture(t, h, "audio-probe", `["audio"]`)
			res, err := VerifyListing(context.Background(), db, client,
				NewVerifyLimiter(VerifyMaxConcurrent, VerifyPerMinute), listing.ID)
			require.NoError(t, err)
			assert.Equal(t, tc.wantOK, res.OK, "fail reason: %s", res.FailReason)
			assert.Zero(t, h.chatCalls.Load(), "an audio model must never receive a chat probe")
			assert.Zero(t, h.embeddingCalls.Load())
			assert.Zero(t, h.rerankCalls.Load())
			assert.Zero(t, h.imageCalls.Load())
			require.Len(t, res.ModelResults, 1)
			mr := res.ModelResults[0]
			assert.Equal(t, "audio-probe", mr.Model)
			assert.Equal(t, tc.wantMode, mr.AudioMode)
			assert.False(t, mr.PromptCacheSupport)

			row, err := GetListing(db, listing.ID)
			require.NoError(t, err)
			assert.NotContains(t, res.FailReason, verifyTestKey)
			assert.NotContains(t, res.FailReason, "secret upstream body")
			if tc.wantOK {
				assert.Empty(t, res.FailReason)
				assert.True(t, mr.OK)
				assert.Equal(t, ListingCanary, row.Status)
			} else {
				assert.Contains(t, res.FailReason, tc.wantReason)
				if tc.wantReason2 != "" {
					assert.Contains(t, res.FailReason, tc.wantReason2)
				}
				assert.False(t, mr.OK)
				assert.Equal(t, ListingDraft, row.Status)
			}
			probes := listVerifyProbes(t, db, listing.ID)
			require.Len(t, probes, 1)
			assert.NotContains(t, probes[0].Detail, verifyTestKey, "§2.3: probe detail carries no key")
			assert.NotContains(t, probes[0].Detail, "secret upstream body")
			if tc.wantMode != "" {
				assert.Contains(t, probes[0].Detail, `"audio_mode":"`+tc.wantMode+`"`)
			}

			assert.Equal(t, tc.wantSpeech, h.audioSpeechCalls.Load())
			assert.Equal(t, tc.wantTrans, h.audioTranscriptionCalls.Load())
			if tc.wantSpeech > 0 {
				body := h.audioSpeechRequest()
				require.NotNil(t, body)
				assert.Equal(t, "audio-probe", body["model"])
				assert.Equal(t, audioProbeInput, body["input"])
				assert.Equal(t, audioProbeVoice, body["voice"])
				assert.Equal(t, "Bearer "+verifyTestKey, h.authHeader())
			}
			if tc.wantTrans > 0 {
				model, format, hasFile := h.audioTranscriptionRequest()
				assert.Equal(t, "audio-probe", model)
				assert.Equal(t, audioProbeTranscriptionFormat, format)
				assert.True(t, hasFile, "the embedded WAV fixture must be uploaded as the file part")
			}
		})
	}
}

// TestVerifyListingCapabilityClassificationFailsClosed proves a model without
// usable capability tags or without a probe adapter is never probed with a
// guessed chat call and never passes.
func TestVerifyListingCapabilityClassificationFailsClosed(t *testing.T) {
	cases := []struct {
		name       string
		caps       string
		wantReason string
	}{
		{name: "no configured capabilities", caps: `[]`, wantReason: "能力标签"},
		{name: "no probe adapter for the capability", caps: `["video"]`, wantReason: "暂无对应的验真探针"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			h := &capabilityMock{models: []string{"cap-probe"}}
			db, listing, client := newCapabilityVerifyFixture(t, h, "cap-probe", tc.caps)
			res, err := VerifyListing(context.Background(), db, client,
				NewVerifyLimiter(VerifyMaxConcurrent, VerifyPerMinute), listing.ID)
			require.NoError(t, err)
			assert.False(t, res.OK)
			assert.Contains(t, res.FailReason, tc.wantReason)
			assert.Zero(t, h.chatCalls.Load())
			assert.Zero(t, h.embeddingCalls.Load())
			assert.Zero(t, h.rerankCalls.Load())
			assert.Zero(t, h.imageCalls.Load())
			row, err := GetListing(db, listing.ID)
			require.NoError(t, err)
			assert.Equal(t, ListingDraft, row.Status)
			assert.NotContains(t, listVerifyProbes(t, db, listing.ID)[0].Detail, verifyTestKey)
		})
	}
}

// capabilityFingerprintMock serves one capability model for both the official
// and candidate keys (the bearer token decides which side is answering) and
// records the fingerprint request body/auth. The short verification probe
// always gets usage; the long fingerprint request is the one that can omit
// usage, so a test can break the comparison without breaking callability.
type capabilityFingerprintMock struct {
	officialKey string
	kind        modelProbeKind
	model       string

	officialTokens  int64
	candidateTokens int64
	officialDim     int
	candidateDim    int

	officialDataCount    int
	candidateDataCount   int
	officialResultCount  int
	candidateResultCount int
	officialResultIndex  int
	candidateResultIndex int

	// Image drawing-probe knobs (kind == modelProbeKindImage).
	officialImageSize       [2]int // width, height; zero defaults to 64x64
	candidateImageSize      [2]int
	officialImageForm       string // "url" (default) or "b64"
	candidateImageForm      string
	officialImageFormat     string // "png" (default) or "jpeg", b64 only
	candidateImageFormat    string
	officialImageDataCount  int
	candidateImageDataCount int
	candidateImageBadData   bool // fingerprint data array is empty
	candidateImageBadB64    bool // fingerprint b64_json cannot be decoded
	candidateImageNotImage  bool // fingerprint b64_json is not PNG/JPEG
	officialNoUsage         bool

	// Audio probe knobs (kind == modelProbeKindAudio). officialStatus and
	// candidateStatus select the speech endpoint status: 0/200 means TTS is
	// served, 400/404 means the side is an ASR model and must fall back to
	// transcription. Audio formats default to "mp3".
	officialAudioFormat               string
	candidateAudioFormat              string
	officialAudioTranscriptionStatus  int
	candidateAudioTranscriptionStatus int
	candidateAudioEmptySpeech         bool
	candidateAudioEmptyText           bool

	candidateBadStructure bool
	candidateBadIndex     bool
	candidateNoUsage      bool
	officialStatus        int
	candidateStatus       int

	fingerprintCalls atomic.Int32
	mu               sync.Mutex
	fingerprintBody  map[string]any
	fingerprintAuth  string
}

func (h *capabilityFingerprintMock) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "application/json")
	switch r.URL.Path {
	case "/models":
		raw, _ := common.Marshal(map[string]any{"object": "list", "data": []map[string]string{{"id": h.model}}})
		_, _ = w.Write(raw)
	case "/user/balance":
		_, _ = w.Write([]byte(`{"balance_infos":[{"currency":"CNY","total_balance":"5.00"}]}`))
	case "/v1/embeddings", "/v1/rerank":
		body := decodeCapabilityMockBody(r)
		official := r.Header.Get("Authorization") == "Bearer "+h.officialKey
		fingerprint := capabilityFingerprintRequest(h.kind, body)
		if fingerprint {
			h.fingerprintCalls.Add(1)
			h.mu.Lock()
			h.fingerprintBody = body
			h.fingerprintAuth = r.Header.Get("Authorization")
			h.mu.Unlock()
		}
		if official && h.officialStatus != 0 && h.officialStatus != http.StatusOK {
			w.WriteHeader(h.officialStatus)
			_, _ = w.Write([]byte(`{"error":{"message":"upstream secret body must not be echoed"}}`))
			return
		}
		if !official && h.candidateStatus != 0 && h.candidateStatus != http.StatusOK {
			w.WriteHeader(h.candidateStatus)
			_, _ = w.Write([]byte(`{"error":{"message":"upstream secret body must not be echoed"}}`))
			return
		}
		if h.kind == modelProbeKindEmbedding && r.URL.Path == "/v1/embeddings" {
			tokens, dim, count := h.candidateTokens, h.candidateDim, h.candidateDataCount
			if official {
				tokens, dim, count = h.officialTokens, h.officialDim, h.officialDataCount
			}
			if count <= 0 {
				count = 1
			}
			data := make([]map[string]any, 0, count)
			for i := range count {
				vec := make([]float64, max(dim, 0))
				data = append(data, map[string]any{"object": "embedding", "index": i, "embedding": vec})
			}
			payload := map[string]any{"object": "list", "model": h.model, "data": data}
			if !(!official && fingerprint && h.candidateNoUsage) {
				payload["usage"] = map[string]any{"prompt_tokens": tokens, "total_tokens": tokens}
			}
			raw, _ := common.Marshal(payload)
			_, _ = w.Write(raw)
			return
		}
		if h.kind == modelProbeKindRerank && r.URL.Path == "/v1/rerank" {
			tokens, count, baseIndex := h.candidateTokens, h.candidateResultCount, h.candidateResultIndex
			badStructure, badIndex := h.candidateBadStructure, h.candidateBadIndex
			if official {
				tokens, count, baseIndex = h.officialTokens, h.officialResultCount, h.officialResultIndex
				badStructure, badIndex = false, false
			}
			if count <= 0 {
				count = 1
			}
			results := make([]map[string]any, 0, count)
			for i := range count {
				if badStructure {
					results = append(results, map[string]any{"index": i})
					continue
				}
				index := baseIndex + i
				if badIndex {
					index = 9
				}
				results = append(results, map[string]any{"index": index, "relevance_score": 0.9})
			}
			payload := map[string]any{"model": h.model, "results": results}
			if !(!official && fingerprint && h.candidateNoUsage) {
				payload["usage"] = map[string]any{"total_tokens": tokens}
			}
			raw, _ := common.Marshal(payload)
			_, _ = w.Write(raw)
			return
		}
		http.NotFound(w, r)
	case "/v1/images/generations":
		body := decodeCapabilityMockBody(r)
		official := r.Header.Get("Authorization") == "Bearer "+h.officialKey
		fingerprint := capabilityFingerprintRequest(h.kind, body)
		if fingerprint {
			h.fingerprintCalls.Add(1)
			h.mu.Lock()
			h.fingerprintBody = body
			h.fingerprintAuth = r.Header.Get("Authorization")
			h.mu.Unlock()
		}
		if official && h.officialStatus != 0 && h.officialStatus != http.StatusOK {
			w.WriteHeader(h.officialStatus)
			_, _ = w.Write([]byte(`{"error":{"message":"upstream secret body must not be echoed"}}`))
			return
		}
		if !official && h.candidateStatus != 0 && h.candidateStatus != http.StatusOK {
			w.WriteHeader(h.candidateStatus)
			_, _ = w.Write([]byte(`{"error":{"message":"upstream secret body must not be echoed"}}`))
			return
		}
		_, _ = w.Write(h.imageResponsePayload(official, fingerprint))
	case "/v1/audio/speech":
		body := decodeCapabilityMockBody(r)
		official := r.Header.Get("Authorization") == "Bearer "+h.officialKey
		fingerprint := capabilityFingerprintRequest(h.kind, body)
		if fingerprint {
			h.fingerprintCalls.Add(1)
			h.mu.Lock()
			h.fingerprintBody = body
			h.fingerprintAuth = r.Header.Get("Authorization")
			h.mu.Unlock()
		}
		status := h.candidateStatus
		if official {
			status = h.officialStatus
		}
		if status != 0 && status != http.StatusOK {
			w.WriteHeader(status)
			_, _ = w.Write([]byte(`{"error":{"message":"upstream secret body must not be echoed"}}`))
			return
		}
		w.Header().Set("Content-Type", "audio/mpeg")
		w.WriteHeader(http.StatusOK)
		if !official && h.candidateAudioEmptySpeech {
			return
		}
		format := h.candidateAudioFormat
		if official {
			format = h.officialAudioFormat
		}
		_, _ = w.Write(testAudioPayload(format))
	case "/v1/audio/transcriptions":
		_ = r.ParseMultipartForm(1 << 20)
		official := r.Header.Get("Authorization") == "Bearer "+h.officialKey
		status := h.candidateAudioTranscriptionStatus
		if official {
			status = h.officialAudioTranscriptionStatus
		}
		if status != 0 && status != http.StatusOK {
			w.WriteHeader(status)
			_, _ = w.Write([]byte(`{"error":{"message":"upstream secret body must not be echoed"}}`))
			return
		}
		text := "hello world"
		tokens := h.candidateTokens
		noUsage := h.candidateNoUsage
		if official {
			text = "hello world"
			tokens = h.officialTokens
			noUsage = h.officialNoUsage
		}
		if !official && h.candidateAudioEmptyText {
			text = "   "
		}
		payload := map[string]any{"text": text, "model": h.model}
		if tokens > 0 && !noUsage {
			payload["usage"] = map[string]any{"prompt_tokens": tokens, "total_tokens": tokens}
		}
		w.Header().Set("Content-Type", "application/json")
		raw, _ := common.Marshal(payload)
		_, _ = w.Write(raw)
	default:
		http.NotFound(w, r)
	}
}

// imageResponsePayload builds one images response for the requested side. The
// short verification probe always gets a valid payload; the long fingerprint
// call can be broken through the candidate* knobs.
func (h *capabilityFingerprintMock) imageResponsePayload(official, fingerprint bool) []byte {
	size, form, format, count := h.candidateImageSize, h.candidateImageForm, h.candidateImageFormat, h.candidateImageDataCount
	tokens, noUsage := h.candidateTokens, h.candidateNoUsage
	if official {
		size, form, format, count = h.officialImageSize, h.officialImageForm, h.officialImageFormat, h.officialImageDataCount
		tokens, noUsage = h.officialTokens, h.officialNoUsage
	}
	if form == "" {
		form = "url"
	}
	if count <= 0 {
		count = 1
	}
	if size[0] <= 0 || size[1] <= 0 {
		size = [2]int{64, 64}
	}
	label := "candidate"
	if official {
		label = "official"
	}
	data := make([]map[string]any, 0, count)
	for i := range count {
		if form == "b64" {
			switch {
			case !official && fingerprint && h.candidateImageBadB64:
				data = append(data, map[string]any{"b64_json": "!!!not-base64!!!"})
			case !official && fingerprint && h.candidateImageNotImage:
				data = append(data, map[string]any{"b64_json": base64.StdEncoding.EncodeToString([]byte("not a png or jpeg"))})
			case format == "jpeg":
				data = append(data, map[string]any{"b64_json": base64.StdEncoding.EncodeToString(testJPEGBytes(size[0], size[1]))})
			default:
				data = append(data, map[string]any{"b64_json": base64.StdEncoding.EncodeToString(testPNGBytes(size[0], size[1]))})
			}
			continue
		}
		data = append(data, map[string]any{"url": fmt.Sprintf("https://cdn.example/%s-%d.png", label, i)})
	}
	if !official && fingerprint && h.candidateImageBadData {
		data = []map[string]any{}
	}
	payload := map[string]any{"created": 1730000000, "data": data}
	if tokens > 0 && !(fingerprint && noUsage) {
		payload["usage"] = map[string]any{
			"input_tokens": tokens, "output_tokens": 10, "total_tokens": tokens + 10,
		}
	}
	raw, _ := common.Marshal(payload)
	return raw
}

// capabilityFingerprintRequest reports whether body is the long fingerprint
// request (the verification probe uses fixed short inputs).
func capabilityFingerprintRequest(kind modelProbeKind, body map[string]any) bool {
	switch kind {
	case modelProbeKindEmbedding:
		input, _ := body["input"].(string)
		return input != embeddingProbeInput
	case modelProbeKindRerank:
		docs, _ := body["documents"].([]any)
		if len(docs) == 0 {
			return false
		}
		first, _ := docs[0].(string)
		return first != rerankProbeDocuments[0]
	case modelProbeKindImage:
		prompt, _ := body["prompt"].(string)
		return prompt != imageProbePrompt
	case modelProbeKindAudio:
		input, _ := body["input"].(string)
		return input != audioProbeInput
	default:
		return false
	}
}

func (h *capabilityFingerprintMock) lastFingerprint() (map[string]any, string) {
	h.mu.Lock()
	defer h.mu.Unlock()
	return h.fingerprintBody, h.fingerprintAuth
}

// TestVerifyListingCapabilityFingerprint drives the full VerifyListing flow
// with platform keys configured for an embedding or rerank model: a completed
// comparison certifies the listing only when input tokens and protocol shape
// match; token/dimension mismatches, an official failure and missing candidate
// usage all fail closed.
func TestVerifyListingCapabilityFingerprint(t *testing.T) {
	const officialKey = "sk-capability-platform-official"

	cases := []struct {
		name        string
		kind        modelProbeKind
		model       string
		caps        string
		mutate      func(*capabilityFingerprintMock)
		wantOK      bool
		wantChecked bool
		wantMatched bool
		wantReason  string
	}{
		{
			name: "embedding match", kind: modelProbeKindEmbedding, model: "embed-fp", caps: `["embedding"]`,
			mutate: func(h *capabilityFingerprintMock) { h.officialTokens, h.candidateTokens = 100, 100 },
			wantOK: true, wantChecked: true, wantMatched: true,
		},
		{
			name: "embedding token mismatch", kind: modelProbeKindEmbedding, model: "embed-fp", caps: `["embedding"]`,
			mutate: func(h *capabilityFingerprintMock) { h.officialTokens, h.candidateTokens = 100, 500 },
			wantOK: false, wantChecked: true, wantMatched: false, wantReason: "prompt token mismatch",
		},
		{
			name: "embedding dimension mismatch", kind: modelProbeKindEmbedding, model: "embed-fp", caps: `["embedding"]`,
			mutate: func(h *capabilityFingerprintMock) {
				h.officialTokens, h.candidateTokens = 100, 100
				h.officialDim, h.candidateDim = 8, 4
			},
			wantOK: false, wantChecked: true, wantMatched: false, wantReason: "embedding dimension mismatch",
		},
		{
			name: "embedding official failure", kind: modelProbeKindEmbedding, model: "embed-fp", caps: `["embedding"]`,
			mutate: func(h *capabilityFingerprintMock) {
				h.officialTokens, h.candidateTokens = 100, 100
				h.officialStatus = http.StatusInternalServerError
			},
			wantOK: false, wantChecked: false, wantMatched: false, wantReason: "fingerprint",
		},
		{
			name: "embedding candidate missing usage", kind: modelProbeKindEmbedding, model: "embed-fp", caps: `["embedding"]`,
			mutate: func(h *capabilityFingerprintMock) {
				h.officialTokens, h.candidateTokens = 100, 100
				h.candidateNoUsage = true
			},
			wantOK: false, wantChecked: false, wantMatched: false, wantReason: "fingerprint",
		},
		{
			name: "rerank match", kind: modelProbeKindRerank, model: "rerank-fp", caps: `["rerank"]`,
			mutate: func(h *capabilityFingerprintMock) { h.officialTokens, h.candidateTokens = 100, 100 },
			wantOK: true, wantChecked: true, wantMatched: true,
		},
		{
			name: "rerank token and result count mismatch", kind: modelProbeKindRerank, model: "rerank-fp", caps: `["rerank"]`,
			mutate: func(h *capabilityFingerprintMock) {
				h.officialTokens, h.candidateTokens = 100, 500
				h.officialResultCount, h.candidateResultCount = 1, 2
			},
			wantOK: false, wantChecked: true, wantMatched: false, wantReason: "rerank result count mismatch",
		},
		{
			name: "rerank official failure", kind: modelProbeKindRerank, model: "rerank-fp", caps: `["rerank"]`,
			mutate: func(h *capabilityFingerprintMock) {
				h.officialTokens, h.candidateTokens = 100, 100
				h.officialStatus = http.StatusBadGateway
			},
			wantOK: false, wantChecked: false, wantMatched: false, wantReason: "fingerprint",
		},
		{
			name: "image drawing match with usage", kind: modelProbeKindImage, model: "image-fp", caps: `["image"]`,
			mutate: func(h *capabilityFingerprintMock) { h.officialTokens, h.candidateTokens = 100, 100 },
			wantOK: true, wantChecked: true, wantMatched: true,
		},
		{
			name: "image b64 png and jpeg same size match", kind: modelProbeKindImage, model: "image-fp", caps: `["image"]`,
			mutate: func(h *capabilityFingerprintMock) {
				h.officialTokens, h.candidateTokens = 100, 100
				h.officialImageForm, h.candidateImageForm = "b64", "b64"
				h.officialImageFormat, h.candidateImageFormat = "png", "jpeg"
				h.officialImageSize, h.candidateImageSize = [2]int{64, 64}, [2]int{64, 64}
			},
			wantOK: true, wantChecked: true, wantMatched: true,
		},
		{
			name: "image size mismatch", kind: modelProbeKindImage, model: "image-fp", caps: `["image"]`,
			mutate: func(h *capabilityFingerprintMock) {
				h.officialTokens, h.candidateTokens = 100, 100
				h.officialImageForm, h.candidateImageForm = "b64", "b64"
				h.officialImageSize, h.candidateImageSize = [2]int{64, 64}, [2]int{32, 32}
			},
			wantOK: false, wantChecked: true, wantMatched: false, wantReason: "image size mismatch",
		},
		{
			name: "image data count mismatch", kind: modelProbeKindImage, model: "image-fp", caps: `["image"]`,
			mutate: func(h *capabilityFingerprintMock) {
				h.officialTokens, h.candidateTokens = 100, 100
				h.candidateImageDataCount = 2
			},
			wantOK: false, wantChecked: true, wantMatched: false, wantReason: "image data count mismatch",
		},
		{
			name: "image return form mismatch", kind: modelProbeKindImage, model: "image-fp", caps: `["image"]`,
			mutate: func(h *capabilityFingerprintMock) {
				h.officialTokens, h.candidateTokens = 100, 100
				h.candidateImageForm = "b64"
			},
			wantOK: false, wantChecked: true, wantMatched: false, wantReason: "image return form mismatch",
		},
		{
			name: "image candidate missing data", kind: modelProbeKindImage, model: "image-fp", caps: `["image"]`,
			mutate: func(h *capabilityFingerprintMock) {
				h.officialTokens, h.candidateTokens = 100, 100
				h.candidateImageBadData = true
			},
			wantOK: false, wantChecked: false, wantMatched: false, wantReason: "fingerprint",
		},
		{
			name: "image candidate missing usage", kind: modelProbeKindImage, model: "image-fp", caps: `["image"]`,
			mutate: func(h *capabilityFingerprintMock) {
				h.officialTokens, h.candidateTokens = 100, 100
				h.candidateNoUsage = true
			},
			wantOK: false, wantChecked: false, wantMatched: false, wantReason: "fingerprint",
		},
		{
			name: "image both sides without usage", kind: modelProbeKindImage, model: "image-fp", caps: `["image"]`,
			mutate: func(h *capabilityFingerprintMock) {
				h.officialImageSize, h.candidateImageSize = [2]int{64, 64}, [2]int{64, 64}
			},
			wantOK: true, wantChecked: true, wantMatched: true,
		},
		{
			name: "image candidate bad base64", kind: modelProbeKindImage, model: "image-fp", caps: `["image"]`,
			mutate: func(h *capabilityFingerprintMock) {
				h.officialTokens, h.candidateTokens = 100, 100
				h.officialImageForm, h.candidateImageForm = "b64", "b64"
				h.candidateImageBadB64 = true
			},
			wantOK: false, wantChecked: false, wantMatched: false, wantReason: "fingerprint",
		},
		{
			name: "image candidate not png or jpeg", kind: modelProbeKindImage, model: "image-fp", caps: `["image"]`,
			mutate: func(h *capabilityFingerprintMock) {
				h.officialTokens, h.candidateTokens = 100, 100
				h.officialImageForm, h.candidateImageForm = "b64", "b64"
				h.candidateImageNotImage = true
			},
			wantOK: false, wantChecked: false, wantMatched: false, wantReason: "fingerprint",
		},
		{
			name: "image official failure", kind: modelProbeKindImage, model: "image-fp", caps: `["image"]`,
			mutate: func(h *capabilityFingerprintMock) {
				h.officialTokens, h.candidateTokens = 100, 100
				h.officialStatus = http.StatusInternalServerError
			},
			wantOK: false, wantChecked: false, wantMatched: false, wantReason: "fingerprint",
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			h := &capabilityFingerprintMock{
				officialKey:        officialKey,
				kind:               tc.kind,
				model:              tc.model,
				officialDim:        8,
				candidateDim:       8,
				officialImageSize:  [2]int{64, 64},
				candidateImageSize: [2]int{64, 64},
			}
			tc.mutate(h)
			db, listing, client := newCapabilityVerifyFixture(t, h, tc.model, tc.caps)
			// newTestDB clears MP_PLATFORM_KEYS for every fresh fixture; set it
			// afterwards so this subtest runs with fingerprinting required.
			t.Setenv(PlatformKeysEnv, `{"deepseek":"`+officialKey+`"}`)
			res, err := VerifyListing(context.Background(), db, client,
				NewVerifyLimiter(VerifyMaxConcurrent, VerifyPerMinute), listing.ID)
			require.NoError(t, err)
			assert.Equal(t, tc.wantOK, res.OK, "fail reason: %s", res.FailReason)
			require.Len(t, res.Fingerprints, 1)
			fr := res.Fingerprints[0]
			assert.Equal(t, tc.wantChecked, fr.Checked)
			assert.Equal(t, tc.wantMatched, fr.Matched)
			row, err := GetListing(db, listing.ID)
			require.NoError(t, err)
			probes := listVerifyProbes(t, db, listing.ID)
			require.Len(t, probes, 1)
			assert.NotContains(t, probes[0].Detail, verifyTestKey)
			assert.NotContains(t, probes[0].Detail, officialKey)
			assert.NotContains(t, probes[0].Detail, "secret upstream body")
			if tc.wantOK {
				assert.Empty(t, res.FailReason)
				assert.Equal(t, ListingCanary, row.Status)
				assert.NotContains(t, probes[0].Detail, `"fingerprint_ok":false`)
				return
			}
			assert.Contains(t, res.FailReason, tc.wantReason)
			assert.Equal(t, ListingDraft, row.Status)
		})
	}
}

// TestVerifyListingAudioFingerprint drives VerifyListing with platform keys
// configured for an audio model. TTS sides compare the parsed audio format and
// non-empty payload; ASR sides compare the transcript structure and optional
// usage tokens within the existing tolerance. Mode mismatches, format
// mismatches, one-sided usage, empty transcripts and official failures all fail
// closed without leaking a key or upstream body.
func TestVerifyListingAudioFingerprint(t *testing.T) {
	const officialKey = "sk-audio-platform-official"

	cases := []struct {
		name              string
		mutate            func(*capabilityFingerprintMock)
		wantOK            bool
		wantChecked       bool
		wantMatched       bool
		wantReason        string
		wantNoFingerprint bool
	}{
		{
			name:   "TTS speech format match",
			mutate: func(*capabilityFingerprintMock) {},
			wantOK: true, wantChecked: true, wantMatched: true,
		},
		{
			name: "TTS speech format mismatch",
			mutate: func(h *capabilityFingerprintMock) {
				h.officialAudioFormat, h.candidateAudioFormat = "mp3", "wav"
			},
			wantOK: false, wantChecked: true, wantMatched: false, wantReason: "audio format mismatch",
		},
		{
			name: "TTS vs ASR mode mismatch",
			mutate: func(h *capabilityFingerprintMock) {
				// Official serves speech; candidate returns 404 for speech and
				// falls back to transcription, so the protocols are not
				// comparable.
				h.candidateStatus = http.StatusNotFound
			},
			wantOK: false, wantChecked: true, wantMatched: false, wantReason: "audio probe mode mismatch",
		},
		{
			name: "TTS candidate empty speech fails closed",
			mutate: func(h *capabilityFingerprintMock) {
				h.candidateAudioEmptySpeech = true
			},
			// The candidate callability probe itself fails on the empty audio
			// response, so the fingerprint phase never runs.
			wantOK: false, wantReason: "音频数据为空", wantNoFingerprint: true,
		},
		{
			name: "TTS official failure",
			mutate: func(h *capabilityFingerprintMock) {
				h.officialStatus = http.StatusInternalServerError
			},
			wantOK: false, wantChecked: false, wantMatched: false, wantReason: "fingerprint",
		},
		{
			name: "ASR transcription match with usage tokens",
			mutate: func(h *capabilityFingerprintMock) {
				h.officialStatus, h.candidateStatus = http.StatusNotFound, http.StatusNotFound
				h.officialTokens, h.candidateTokens = 100, 100
			},
			wantOK: true, wantChecked: true, wantMatched: true,
		},
		{
			name: "ASR transcription token mismatch",
			mutate: func(h *capabilityFingerprintMock) {
				h.officialStatus, h.candidateStatus = http.StatusNotFound, http.StatusNotFound
				h.officialTokens, h.candidateTokens = 100, 500
			},
			wantOK: false, wantChecked: true, wantMatched: false, wantReason: "prompt token mismatch",
		},
		{
			name: "ASR transcription both sides without usage",
			mutate: func(h *capabilityFingerprintMock) {
				h.officialStatus, h.candidateStatus = http.StatusNotFound, http.StatusNotFound
			},
			wantOK: true, wantChecked: true, wantMatched: true,
		},
		{
			name: "ASR transcription usage present on one side only",
			mutate: func(h *capabilityFingerprintMock) {
				h.officialStatus, h.candidateStatus = http.StatusNotFound, http.StatusNotFound
				h.officialTokens, h.candidateTokens = 100, 0
			},
			wantOK: false, wantChecked: false, wantMatched: false, wantReason: "fingerprint",
		},
		{
			name: "ASR transcription candidate empty text",
			mutate: func(h *capabilityFingerprintMock) {
				h.officialStatus, h.candidateStatus = http.StatusNotFound, http.StatusNotFound
				h.candidateAudioEmptyText = true
			},
			wantOK: false, wantReason: "转录文本为空", wantNoFingerprint: true,
		},
		{
			name: "ASR transcription official failure",
			mutate: func(h *capabilityFingerprintMock) {
				h.officialStatus, h.candidateStatus = http.StatusNotFound, http.StatusNotFound
				h.officialAudioTranscriptionStatus = http.StatusInternalServerError
			},
			wantOK: false, wantChecked: false, wantMatched: false, wantReason: "fingerprint",
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			h := &capabilityFingerprintMock{
				officialKey:  officialKey,
				kind:         modelProbeKindAudio,
				model:        "audio-fp",
				officialDim:  8,
				candidateDim: 8,
			}
			tc.mutate(h)
			db, listing, client := newCapabilityVerifyFixture(t, h, "audio-fp", `["audio"]`)
			t.Setenv(PlatformKeysEnv, `{"deepseek":"`+officialKey+`"}`)
			res, err := VerifyListing(context.Background(), db, client,
				NewVerifyLimiter(VerifyMaxConcurrent, VerifyPerMinute), listing.ID)
			require.NoError(t, err)
			assert.Equal(t, tc.wantOK, res.OK, "fail reason: %s", res.FailReason)
			if tc.wantNoFingerprint {
				assert.Empty(t, res.Fingerprints, "callability failure short-circuits fingerprinting")
			} else {
				require.Len(t, res.Fingerprints, 1)
				fr := res.Fingerprints[0]
				assert.Equal(t, tc.wantChecked, fr.Checked)
				assert.Equal(t, tc.wantMatched, fr.Matched)
			}
			row, err := GetListing(db, listing.ID)
			require.NoError(t, err)
			probes := listVerifyProbes(t, db, listing.ID)
			require.Len(t, probes, 1)
			assert.NotContains(t, probes[0].Detail, verifyTestKey)
			assert.NotContains(t, probes[0].Detail, officialKey)
			assert.NotContains(t, probes[0].Detail, "upstream secret body")
			if tc.wantOK {
				assert.Empty(t, res.FailReason)
				assert.Equal(t, ListingCanary, row.Status)
			} else {
				assert.Contains(t, res.FailReason, tc.wantReason)
				assert.Equal(t, ListingDraft, row.Status)
			}
			if tc.wantChecked && h.fingerprintCalls.Load() > 0 {
				body, auth := h.lastFingerprint()
				require.NotNil(t, body, "the TTS fingerprint must send the verify prompt")
				assert.Equal(t, "audio-fp", body["model"])
				assert.Equal(t, poolVerifyPrompt, body["input"])
				assert.Equal(t, audioProbeVoice, body["voice"])
				assert.Equal(t, "Bearer "+verifyTestKey, auth, "the candidate fingerprint call is recorded last")
			}
		})
	}
}
