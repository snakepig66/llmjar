package marketplace

import (
	"context"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"regexp"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"gorm.io/gorm"

	"github.com/QuantumNous/new-api/common"
)

// ---------------------------------------------------------------------------
// fingerprint comparison
// ---------------------------------------------------------------------------

// fingerprintChatMock is a minimal OpenAI-compatible upstream for
// CompareFingerprint: it records the last request body/auth and answers with a
// fixed usage.prompt_tokens.
type fingerprintChatMock struct {
	promptTokens int64
	status       int
	noUsage      bool
	delay        time.Duration

	calls atomic.Int32
	mu    sync.Mutex
	body  map[string]any
	auth  string
}

func (h *fingerprintChatMock) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	h.calls.Add(1)
	raw, _ := io.ReadAll(r.Body)
	var body map[string]any
	_ = common.Unmarshal(raw, &body)
	h.mu.Lock()
	h.body = body
	h.auth = r.Header.Get("Authorization")
	h.mu.Unlock()

	if h.delay > 0 {
		select {
		case <-time.After(h.delay):
		case <-r.Context().Done():
			return
		}
	}
	if r.URL.Path != "/chat/completions" {
		http.NotFound(w, r)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	if h.status != 0 && h.status != http.StatusOK {
		w.WriteHeader(h.status)
		_, _ = w.Write([]byte(`{"error":{"message":"upstream secret body must not be echoed"}}`))
		return
	}
	w.WriteHeader(http.StatusOK)
	if h.noUsage {
		_, _ = w.Write([]byte(`{"choices":[]}`))
		return
	}
	_, _ = fmt.Fprintf(w,
		`{"choices":[{"message":{"content":"x"}}],"usage":{"prompt_tokens":%d,"completion_tokens":1,"total_tokens":%d}}`,
		h.promptTokens, h.promptTokens+1)
}

func (h *fingerprintChatMock) lastRequest() (map[string]any, string) {
	h.mu.Lock()
	defer h.mu.Unlock()
	return h.body, h.auth
}

func newFingerprintVendor(t *testing.T, srv *httptest.Server) Vendor {
	t.Helper()
	return Vendor{ID: "mock", DisplayName: "Mock", BaseURL: srv.URL}
}

func TestFingerprintCompareTolerance(t *testing.T) {
	tests := []struct {
		name            string
		officialTokens  int64
		candidateTokens int64
		candidateNoUse  bool
		wantRatio       float64
		wantChecked     bool
		wantWithin      bool
		wantFail        string
	}{
		{name: "identical tokenizer", officialTokens: 100, candidateTokens: 100,
			wantRatio: 1, wantChecked: true, wantWithin: true},
		{name: "five percent drift is within", officialTokens: 100, candidateTokens: 105,
			wantRatio: 1.05, wantChecked: true, wantWithin: true},
		{name: "absolute tolerance covers tiny prompts", officialTokens: 21, candidateTokens: 24,
			wantRatio: 1.1429, wantChecked: true, wantWithin: true},
		{name: "drift beyond both tolerances", officialTokens: 100, candidateTokens: 110,
			wantRatio: 1.1, wantChecked: true, wantWithin: false},
		{name: "candidate reports zero", officialTokens: 100, candidateTokens: 0,
			wantFail: "missing prompt token usage"},
		{name: "candidate omits usage", officialTokens: 100, candidateNoUse: true,
			wantFail: "missing prompt token usage"},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			resetFingerprintCacheForTest()
			officialMock := &fingerprintChatMock{promptTokens: tc.officialTokens}
			candidateMock := &fingerprintChatMock{promptTokens: tc.candidateTokens, noUsage: tc.candidateNoUse}
			officialSrv := httptest.NewServer(officialMock)
			candidateSrv := httptest.NewServer(candidateMock)
			t.Cleanup(officialSrv.Close)
			t.Cleanup(candidateSrv.Close)

			const prompt = "tokenizer fingerprint prompt"
			res := CompareFingerprint(context.Background(), officialSrv.Client(),
				newFingerprintVendor(t, officialSrv), "sk-official-secret", "official-upstream",
				newFingerprintVendor(t, candidateSrv), "sk-candidate-secret", "candidate-upstream",
				prompt)

			if !tc.wantChecked {
				if tc.wantFail != "" {
					assert.Equal(t, tc.wantFail, res.FailReason)
				} else {
					assert.NotEmpty(t, res.FailReason)
				}
				assert.False(t, res.Checked, "an incomplete comparison is not checked")
				assert.False(t, res.Comparable)
				assert.False(t, res.WithinTolerance)
				assert.False(t, res.Passed(), "an incomplete comparison fails closed")
				return
			}
			assert.Equal(t, tc.officialTokens, res.PromptTokensOfficial)
			assert.Equal(t, tc.candidateTokens, res.PromptTokensCandidate)
			assert.InDelta(t, tc.wantRatio, res.Ratio, 0.00005)
			assert.True(t, res.Checked)
			assert.True(t, res.Comparable)
			assert.Equal(t, tc.wantWithin, res.WithinTolerance)
			assert.Equal(t, tc.wantWithin, res.Passed(), "only a completed comparison inside tolerance passes")
			if tc.wantWithin {
				assert.Empty(t, res.FailReason)
			} else {
				assert.Equal(t, "prompt token mismatch", res.FailReason)
			}

			// Both requests carry the minimal paid settings and the bearer key,
			// but the result never exposes the key.
			for _, mock := range []*fingerprintChatMock{officialMock, candidateMock} {
				body, auth := mock.lastRequest()
				require.NotNil(t, body)
				assert.EqualValues(t, 1, body["max_tokens"])
				assert.EqualValues(t, 0, body["temperature"])
				assert.Equal(t, prompt, body["messages"].([]any)[0].(map[string]any)["content"])
				assert.True(t, strings.HasPrefix(auth, "Bearer sk-"))
			}
			assert.NotContains(t, res.FailReason, "sk-official-secret")
			assert.NotContains(t, res.FailReason, "sk-candidate-secret")
		})
	}

	t.Run("official prompt below the minimum is unchecked, not a mismatch", func(t *testing.T) {
		resetFingerprintCacheForTest()
		officialMock := &fingerprintChatMock{promptTokens: 10}
		candidateMock := &fingerprintChatMock{promptTokens: 40}
		officialSrv := httptest.NewServer(officialMock)
		candidateSrv := httptest.NewServer(candidateMock)
		t.Cleanup(officialSrv.Close)
		t.Cleanup(candidateSrv.Close)

		res := CompareFingerprint(context.Background(), officialSrv.Client(),
			newFingerprintVendor(t, officialSrv), "sk-official", "official-upstream",
			newFingerprintVendor(t, candidateSrv), "sk-candidate", "candidate-upstream",
			"tiny prompt")
		assert.False(t, res.Checked)
		assert.False(t, res.Comparable)
		assert.False(t, res.WithinTolerance)
		assert.False(t, res.Passed(), "too small a sample fails closed")
		assert.Equal(t, "prompt too short to compare", res.FailReason)
	})
}

func TestFingerprintCompareFailurePaths(t *testing.T) {
	run := func(t *testing.T, officialStatus, candidateStatus int, ctx context.Context, officialDelay time.Duration) FingerprintResult {
		t.Helper()
		resetFingerprintCacheForTest()
		officialMock := &fingerprintChatMock{promptTokens: 10, status: officialStatus, delay: officialDelay}
		candidateMock := &fingerprintChatMock{promptTokens: 10, status: candidateStatus}
		officialSrv := httptest.NewServer(officialMock)
		candidateSrv := httptest.NewServer(candidateMock)
		t.Cleanup(officialSrv.Close)
		t.Cleanup(candidateSrv.Close)
		return CompareFingerprint(ctx, officialSrv.Client(),
			newFingerprintVendor(t, officialSrv), "sk-official-secret", "official-upstream",
			newFingerprintVendor(t, candidateSrv), "sk-candidate-secret", "candidate-upstream",
			"prompt")
	}

	t.Run("official non-200", func(t *testing.T) {
		res := run(t, http.StatusInternalServerError, 0, context.Background(), 0)
		require.NotEmpty(t, res.FailReason)
		assert.False(t, res.Passed(), "an official failure fails closed")
		assert.Contains(t, res.FailReason, "official")
		assert.NotContains(t, res.FailReason, "sk-official-secret")
		assert.NotContains(t, res.FailReason, "upstream secret body")
	})

	t.Run("candidate non-200", func(t *testing.T) {
		res := run(t, 0, http.StatusUnauthorized, context.Background(), 0)
		require.NotEmpty(t, res.FailReason)
		assert.False(t, res.Passed(), "a candidate failure fails closed")
		assert.Contains(t, res.FailReason, "candidate")
		assert.NotContains(t, res.FailReason, "sk-candidate-secret")
		assert.NotContains(t, res.FailReason, "upstream secret body")
	})

	t.Run("timeout", func(t *testing.T) {
		ctx, cancel := context.WithTimeout(context.Background(), 25*time.Millisecond)
		defer cancel()
		res := run(t, 0, 0, ctx, 200*time.Millisecond)
		require.NotEmpty(t, res.FailReason)
		assert.False(t, res.Passed(), "a timeout fails closed")
		assert.NotContains(t, res.FailReason, "sk-official-secret")
	})
}

func TestFingerprintNilClientFailsClosed(t *testing.T) {
	// nil client with no package override must fail closed instead of falling
	// back to http.DefaultClient (which follows redirects and skips egress).
	oldClient := fingerprintHTTPClient
	fingerprintHTTPClient = nil
	t.Cleanup(func() { fingerprintHTTPClient = oldClient })

	res := CompareFingerprint(context.Background(), nil,
		Vendor{ID: "official", BaseURL: "https://official.example.com"},
		"sk-official", "official-upstream",
		Vendor{ID: "candidate", BaseURL: "https://candidate.example.com"},
		"sk-candidate", "candidate-upstream",
		"prompt")
	assert.False(t, res.Checked)
	assert.False(t, res.Passed())
	assert.Contains(t, res.FailReason, "no http client")
}

func TestFingerprintHTTPClientOverride(t *testing.T) {
	resetFingerprintCacheForTest()
	officialMock := &fingerprintChatMock{promptTokens: 100}
	candidateMock := &fingerprintChatMock{promptTokens: 100}
	officialSrv := httptest.NewServer(officialMock)
	candidateSrv := httptest.NewServer(candidateMock)
	t.Cleanup(officialSrv.Close)
	t.Cleanup(candidateSrv.Close)

	old := fingerprintHTTPClient
	fingerprintHTTPClient = candidateSrv.Client()
	t.Cleanup(func() { fingerprintHTTPClient = old })

	// A nil client is only valid because the package override supplies one; the
	// override must win and make both requests reachable.
	res := CompareFingerprint(context.Background(), nil,
		newFingerprintVendor(t, officialSrv), "sk-official", "official-upstream",
		newFingerprintVendor(t, candidateSrv), "sk-candidate", "candidate-upstream",
		"prompt")
	assert.True(t, res.Checked)
	assert.True(t, res.WithinTolerance)
	assert.Empty(t, res.FailReason)
}

func TestFingerprintOfficialCacheSingleCall(t *testing.T) {
	resetFingerprintCacheForTest()
	officialMock := &fingerprintChatMock{promptTokens: 100}
	candidateMock := &fingerprintChatMock{promptTokens: 100}
	officialSrv := httptest.NewServer(officialMock)
	candidateSrv := httptest.NewServer(candidateMock)
	t.Cleanup(officialSrv.Close)
	t.Cleanup(candidateSrv.Close)

	call := func() FingerprintResult {
		return CompareFingerprint(context.Background(), officialSrv.Client(),
			newFingerprintVendor(t, officialSrv), "sk-official", "official-upstream",
			newFingerprintVendor(t, candidateSrv), "sk-candidate", "candidate-upstream",
			"same prompt")
	}
	first := call()
	second := call()
	assert.True(t, first.Checked)
	assert.True(t, second.Checked)
	assert.EqualValues(t, 1, officialMock.calls.Load(),
		"the official endpoint is called once per cached prompt")
	assert.EqualValues(t, 2, candidateMock.calls.Load(),
		"the candidate is always called; only the official side is cached")
}

func TestFingerprintCacheSeparatesPromptAndModel(t *testing.T) {
	resetFingerprintCacheForTest()
	officialMock := &fingerprintChatMock{promptTokens: 100}
	candidateMock := &fingerprintChatMock{promptTokens: 100}
	officialSrv := httptest.NewServer(officialMock)
	candidateSrv := httptest.NewServer(candidateMock)
	t.Cleanup(officialSrv.Close)
	t.Cleanup(candidateSrv.Close)

	compare := func(prompt, officialModel string) {
		t.Helper()
		res := CompareFingerprint(context.Background(), officialSrv.Client(),
			newFingerprintVendor(t, officialSrv), "sk-official", officialModel,
			newFingerprintVendor(t, candidateSrv), "sk-candidate", "candidate-upstream",
			prompt)
		require.True(t, res.Checked)
	}
	compare("prompt-a", "official-upstream")
	compare("prompt-b", "official-upstream")
	compare("prompt-a", "other-official-model")
	compare("prompt-a", "official-upstream") // cached again

	assert.EqualValues(t, 3, officialMock.calls.Load(),
		"different prompts/models must not share a cache entry")
	assert.EqualValues(t, 4, candidateMock.calls.Load())
}

func TestFingerprintOfficialFailureNotCached(t *testing.T) {
	resetFingerprintCacheForTest()
	officialMock := &fingerprintChatMock{promptTokens: 100, status: http.StatusInternalServerError}
	candidateMock := &fingerprintChatMock{promptTokens: 100}
	officialSrv := httptest.NewServer(officialMock)
	candidateSrv := httptest.NewServer(candidateMock)
	t.Cleanup(officialSrv.Close)
	t.Cleanup(candidateSrv.Close)

	compare := func() FingerprintResult {
		return CompareFingerprint(context.Background(), officialSrv.Client(),
			newFingerprintVendor(t, officialSrv), "sk-official", "official-upstream",
			newFingerprintVendor(t, candidateSrv), "sk-candidate", "candidate-upstream",
			"retry prompt")
	}
	failed := compare()
	require.NotEmpty(t, failed.FailReason)
	assert.False(t, failed.Checked)

	// The failed official call left nothing in the cache, so the next call
	// retries (and now succeeds).
	officialMock.status = http.StatusOK
	ok := compare()
	require.Empty(t, ok.FailReason)
	assert.True(t, ok.Checked)
	assert.EqualValues(t, 2, officialMock.calls.Load(), "a failure must not be cached")
}

func TestFingerprintOfficialCacheExpires(t *testing.T) {
	resetFingerprintCacheForTest()
	oldClock := fingerprintCacheNow
	t.Cleanup(func() { fingerprintCacheNow = oldClock })

	t0 := time.Date(2026, 10, 25, 12, 0, 0, 0, time.UTC)
	now := t0
	fingerprintCacheNow = func() time.Time { return now }

	officialMock := &fingerprintChatMock{promptTokens: 100}
	candidateMock := &fingerprintChatMock{promptTokens: 100}
	officialSrv := httptest.NewServer(officialMock)
	candidateSrv := httptest.NewServer(candidateMock)
	t.Cleanup(officialSrv.Close)
	t.Cleanup(candidateSrv.Close)

	compare := func() {
		t.Helper()
		res := CompareFingerprint(context.Background(), officialSrv.Client(),
			newFingerprintVendor(t, officialSrv), "sk-official", "official-upstream",
			newFingerprintVendor(t, candidateSrv), "sk-candidate", "candidate-upstream",
			"expiring prompt")
		require.True(t, res.Checked)
	}
	compare()
	compare()
	assert.EqualValues(t, 1, officialMock.calls.Load(), "a fresh entry is reused")

	now = t0.Add(fingerprintCacheTTL + time.Second)
	compare()
	assert.EqualValues(t, 2, officialMock.calls.Load(),
		"an expired entry is discarded and the official endpoint retried")
}

func TestFingerprintCacheIsBounded(t *testing.T) {
	resetFingerprintCacheForTest()
	now := time.Date(2026, 10, 25, 12, 0, 0, 0, time.UTC)
	for i := 0; i < fingerprintCacheMaxEntries+32; i++ {
		fingerprintCachePut(fmt.Sprintf("key-%d", i), int64(i+1), now)
	}
	fingerprintTokenCache.mu.Lock()
	size := len(fingerprintTokenCache.entries)
	fingerprintTokenCache.mu.Unlock()
	assert.Equal(t, fingerprintCacheMaxEntries, size,
		"the cache evicts rows once it reaches the cap")
}

func TestFingerprintPlatformKeys(t *testing.T) {
	t.Setenv(PlatformKeysEnv, `{"deepseek":"sk-platform-deepseek","zhipu":"sk-platform-zhipu"}`)

	key, ok := PlatformKeyForVendor("deepseek")
	assert.True(t, ok)
	assert.Equal(t, "sk-platform-deepseek", key)

	key, ok = PlatformKeyForVendor("DeepSeek")
	assert.True(t, ok, "vendor lookup is case-insensitive")
	assert.Equal(t, "sk-platform-deepseek", key)

	_, ok = PlatformKeyForVendor("moonshot")
	assert.False(t, ok)

	t.Setenv(PlatformKeysEnv, `not json`)
	_, ok = PlatformKeyForVendor("deepseek")
	assert.False(t, ok, "malformed JSON degrades to no key")

	t.Setenv(PlatformKeysEnv, ``)
	_, ok = PlatformKeyForVendor("deepseek")
	assert.False(t, ok)
}

// ---------------------------------------------------------------------------
// VerifyChannelKey (channel path, platform key)
// ---------------------------------------------------------------------------

func TestFingerprintVerifyChannelKey(t *testing.T) {
	var gotAuth string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/models" {
			http.NotFound(w, r)
			return
		}
		gotAuth = r.Header.Get("Authorization")
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"object":"list","data":[{"id":"up-a"},{"id":"up-b"},{"id":"up-a"}]}`))
	}))
	t.Cleanup(srv.Close)

	res := VerifyChannelKey(context.Background(), srv.Client(), newFingerprintVendor(t, srv), "sk-platform-key")
	assert.True(t, res.OK)
	assert.True(t, res.KeyValid)
	assert.Equal(t, []string{"up-a", "up-b"}, res.Models)
	assert.GreaterOrEqual(t, res.LatencyMs, int64(0))
	assert.Empty(t, res.FailReason)
	assert.Equal(t, "Bearer sk-platform-key", gotAuth)
}

func TestFingerprintVerifyChannelKeyUnauthorized(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusUnauthorized)
		_, _ = w.Write([]byte(`{"error":{"message":"upstream secret body must not be echoed"}}`))
	}))
	t.Cleanup(srv.Close)

	const key = "sk-platform-secret"
	res := VerifyChannelKey(context.Background(), srv.Client(), newFingerprintVendor(t, srv), key)
	assert.False(t, res.OK)
	assert.False(t, res.KeyValid)
	require.NotEmpty(t, res.FailReason)
	assert.Contains(t, res.FailReason, "key rejected")
	assert.NotContains(t, res.FailReason, key)
	assert.NotContains(t, res.FailReason, "upstream secret body")
}

// ---------------------------------------------------------------------------
// seller probe: certified-model intersection
// ---------------------------------------------------------------------------

// probeVendorMock is an OpenAI-compatible upstream for the seller probe: it
// lists the given upstream names and answers the balance and paid prompt-cache
// probes.
type probeVendorMock struct {
	models []string
}

func (h *probeVendorMock) ServeHTTP(w http.ResponseWriter, r *http.Request) {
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
		_, _ = w.Write([]byte(`{"model":"up-a1","choices":[{"message":{"content":"pong"}}],"usage":{"prompt_cache_hit_tokens":4,"prompt_cache_miss_tokens":1,"prompt_tokens":5}}`))
	default:
		http.NotFound(w, r)
	}
}

// seedProbeChannel inserts one pool channel pointing at baseURL plus its
// channel-model rows. Rows keep the verified/status flags the test sets.
func seedProbeChannel(t *testing.T, db *gorm.DB, slug, baseURL string, rows []ChannelModel) {
	t.Helper()
	require.NoError(t, db.Create(&ChannelPool{
		Slug:      slug,
		Name:      slug,
		Kind:      ChannelKindOfficial,
		Protocols: fmt.Sprintf(`{"openai":%q}`, baseURL),
		Adaptor:   VendorAdaptorOpenAI,
		Status:    PoolStatusActive,
	}).Error)
	for i := range rows {
		row := rows[i]
		row.ChannelSlug = slug
		if row.Status == "" {
			row.Status = PoolStatusActive
		}
		require.NoError(t, db.Create(&row).Error)
	}
}

// probeData calls POST /seller/listings/probe and returns its data envelope.
// seedProbeChannel rows are official-kind, which is admin-only, so the probe
// runs as root.
func probeData(t *testing.T, f *sellerAPIFixture, vendorID, apiKey string, models []string) map[string]any {
	t.Helper()
	w := f.doRole(t, http.MethodPost, "/api/marketplace/seller/listings/probe", map[string]any{
		"vendor_id": vendorID,
		"api_key":   apiKey,
		"models":    models,
	}, int(f.sellerID), common.RoleRootUser)
	require.Equal(t, http.StatusOK, w.Code)
	assert.NotContains(t, w.Body.String(), apiKey, "§2.3: probe never echoes the key")
	return decodeSellerBody(t, w)["data"].(map[string]any)
}

func TestProbeReturnsModelCatalog(t *testing.T) {
	f := newSellerAPIFixture(t)
	resetVendorRegistryForTest()
	t.Cleanup(resetVendorRegistryForTest)
	// The fixture loads the pool seeds; the custom channels below must not leak
	// into other tests' vendor registry.
	defer resetVendorRegistryForTest()

	// refreshVendorRegistry also rewrites the egress whitelist from the test
	// channels (127.0.0.1 mocks). Restore it so later tests see the production
	// hosts rather than a test-only list.
	egressMu.RLock()
	oldDomains := append([]string(nil), egressDomains...)
	oldPatterns := append([]*regexp.Regexp(nil), egressPatterns...)
	egressMu.RUnlock()
	t.Cleanup(func() {
		egressMu.Lock()
		egressDomains, egressPatterns = oldDomains, oldPatterns
		egressMu.Unlock()
	})

	// ShareLLM-style probe: every upstream name comes back with its suggested
	// standard model; the sellable set is the priced pool, no certification row.
	mockA := httptest.NewServer(&probeVendorMock{models: []string{"deepseek-flash-20251025", "totally-unknown"}})
	t.Cleanup(mockA.Close)
	seedProbeChannel(t, f.db, "mock-a", mockA.URL, nil)
	resetVendorRegistryForTest()

	restore := setSellerVerifyClientForTest(mockA.Client())
	defer restore()

	data := probeData(t, f, "mock-a", verifyTestKey, []string{"deepseek-flash"})
	assert.Equal(t, true, data["ok"])
	assert.Equal(t, true, data["key_valid"])
	assert.Equal(t, []any{"deepseek-flash"}, data["models"], "date suffix matched to the pool model")
	assert.Equal(t, []any{}, data["missing_models"])

	ups, ok := data["upstream_models"].([]any)
	require.True(t, ok, "upstream_models: %v", data)
	require.Len(t, ups, 2)
	first := ups[0].(map[string]any)
	assert.Equal(t, "deepseek-flash-20251025", first["upstream"])
	assert.Equal(t, "deepseek-flash", first["suggested_model"])
	assert.Equal(t, true, first["priced"])
	second := ups[1].(map[string]any)
	assert.Nil(t, second["suggested_model"], "unknown names are left for the seller")
	assert.Equal(t, false, second["priced"])

	pool, ok := data["pool_models"].([]any)
	require.True(t, ok)
	assert.NotEmpty(t, pool, "the priced model pool is offered for manual picks")

	// A requested name that is not a priced pool model is reported missing.
	data = probeData(t, f, "mock-a", verifyTestKey, []string{"no-such-model"})
	assert.Equal(t, false, data["ok"])
	assert.Equal(t, []any{"no-such-model"}, data["missing_models"])
}

// ---------------------------------------------------------------------------
// Capability fingerprint comparison (embedding / rerank)
// ---------------------------------------------------------------------------

// capabilityFingerprintFixture wires one official and one candidate mock for a
// capability fingerprint comparison. The official mock accepts the official
// bearer; the candidate mock's configured official key never matches, so the
// candidate bearer is treated as the candidate side.
func capabilityFingerprintFixture(t *testing.T, kind modelProbeKind,
	official, candidate *capabilityFingerprintMock) (Vendor, Vendor, *http.Client) {
	t.Helper()
	resetFingerprintCacheForTest()
	official.officialKey = "sk-cap-official"
	candidate.officialKey = "sk-cap-not-the-candidate"
	official.kind, candidate.kind = kind, kind
	officialSrv := httptest.NewServer(official)
	candidateSrv := httptest.NewServer(candidate)
	t.Cleanup(officialSrv.Close)
	t.Cleanup(candidateSrv.Close)
	return newFingerprintVendor(t, officialSrv), newFingerprintVendor(t, candidateSrv), officialSrv.Client()
}

// TestFingerprintCapabilityCompareEmbedding pins the embedding fingerprint:
// input-token tolerance is the existing chat tolerance, embedding dimension and
// data count must match, and every failure path is fail-closed with no key or
// upstream body in the reason.
func TestFingerprintCapabilityCompareEmbedding(t *testing.T) {
	const prompt = "capability tokenizer fingerprint prompt"
	cases := []struct {
		name        string
		mutate      func(h *capabilityFingerprintMock, official bool)
		wantChecked bool
		wantPassed  bool
		wantFail    string
	}{
		{name: "identical tokenizer and dimension", mutate: func(*capabilityFingerprintMock, bool) {},
			wantChecked: true, wantPassed: true},
		{name: "five percent drift is within", mutate: func(h *capabilityFingerprintMock, official bool) {
			if !official {
				h.candidateTokens = 105
			}
		}, wantChecked: true, wantPassed: true},
		{name: "absolute tolerance covers tiny prompts", mutate: func(h *capabilityFingerprintMock, official bool) {
			if official {
				h.officialTokens = 21
			} else {
				h.candidateTokens = 24
			}
		}, wantChecked: true, wantPassed: true},
		{name: "token drift beyond both tolerances", mutate: func(h *capabilityFingerprintMock, official bool) {
			if !official {
				h.candidateTokens = 110
			}
		}, wantChecked: true, wantFail: "prompt token mismatch"},
		{name: "dimension mismatch", mutate: func(h *capabilityFingerprintMock, official bool) {
			if !official {
				h.candidateDim = 4
			}
		}, wantChecked: true, wantFail: "embedding dimension mismatch"},
		{name: "data count mismatch", mutate: func(h *capabilityFingerprintMock, official bool) {
			if !official {
				h.candidateDataCount = 2
			}
		}, wantChecked: true, wantFail: "embedding data count mismatch"},
		{name: "official prompt below minimum", mutate: func(h *capabilityFingerprintMock, official bool) {
			if official {
				h.officialTokens = 10
			} else {
				h.candidateTokens = 10
			}
		}, wantFail: "prompt too short to compare"},
		{name: "candidate missing usage", mutate: func(h *capabilityFingerprintMock, official bool) {
			if !official {
				h.candidateNoUsage = true
			}
		}, wantFail: "candidate missing input token usage"},
		{name: "candidate missing embedding data", mutate: func(h *capabilityFingerprintMock, official bool) {
			if !official {
				h.candidateDim = 0
			}
		}, wantFail: "candidate missing embedding data"},
		{name: "official non-200", mutate: func(h *capabilityFingerprintMock, official bool) {
			if official {
				h.officialStatus = http.StatusInternalServerError
			}
		}, wantFail: "official request returned vendor server error (http 500)"},
		{name: "candidate non-200", mutate: func(h *capabilityFingerprintMock, official bool) {
			if !official {
				h.candidateStatus = http.StatusUnauthorized
			}
		}, wantFail: "candidate request returned key rejected (http 401)"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			official := &capabilityFingerprintMock{model: "official-upstream", officialTokens: 100, officialDim: 8, officialDataCount: 1}
			candidate := &capabilityFingerprintMock{model: "candidate-upstream", candidateTokens: 100, candidateDim: 8, candidateDataCount: 1}
			tc.mutate(official, true)
			tc.mutate(candidate, false)
			officialVendor, candidateVendor, client := capabilityFingerprintFixture(t, modelProbeKindEmbedding, official, candidate)
			res := compareCapabilityFingerprint(context.Background(), client, modelProbeKindEmbedding,
				officialVendor, "sk-cap-official", "official-upstream",
				candidateVendor, "sk-cap-candidate", "candidate-upstream", prompt)
			assert.Equal(t, tc.wantChecked, res.Checked)
			assert.Equal(t, tc.wantPassed, res.Passed())
			if tc.wantPassed {
				assert.Empty(t, res.FailReason)
			} else {
				assert.Contains(t, res.FailReason, tc.wantFail)
			}
			assert.NotContains(t, res.FailReason, "sk-cap-official")
			assert.NotContains(t, res.FailReason, "sk-cap-candidate")
			assert.NotContains(t, res.FailReason, "upstream secret body")

			if official.fingerprintCalls.Load() > 0 {
				body, auth := official.lastFingerprint()
				require.NotNil(t, body, "official fingerprint request body")
				assert.Equal(t, "Bearer sk-cap-official", auth)
				assert.Equal(t, "official-upstream", body["model"])
				assert.Equal(t, prompt, body["input"])
			}
			if candidate.fingerprintCalls.Load() > 0 {
				body, auth := candidate.lastFingerprint()
				require.NotNil(t, body, "candidate fingerprint request body")
				assert.Equal(t, "Bearer sk-cap-candidate", auth)
				assert.Equal(t, "candidate-upstream", body["model"])
				assert.Equal(t, prompt, body["input"])
			}
		})
	}
}

// TestFingerprintCapabilityCompareRerank pins the rerank fingerprint: the same
// query/documents/top_n reach both sides, input-token tolerance is shared, and
// result count/structure are compared in addition.
func TestFingerprintCapabilityCompareRerank(t *testing.T) {
	const prompt = "capability rerank fingerprint prompt"
	cases := []struct {
		name        string
		mutate      func(h *capabilityFingerprintMock, official bool)
		wantChecked bool
		wantPassed  bool
		wantFail    string
	}{
		{name: "identical result shape", mutate: func(*capabilityFingerprintMock, bool) {},
			wantChecked: true, wantPassed: true},
		{name: "five percent drift is within", mutate: func(h *capabilityFingerprintMock, official bool) {
			if !official {
				h.candidateTokens = 105
			}
		}, wantChecked: true, wantPassed: true},
		{name: "token mismatch", mutate: func(h *capabilityFingerprintMock, official bool) {
			if !official {
				h.candidateTokens = 110
			}
		}, wantChecked: true, wantFail: "prompt token mismatch"},
		{name: "candidate result count mismatch", mutate: func(h *capabilityFingerprintMock, official bool) {
			if !official {
				h.candidateResultCount = 2
			}
		}, wantChecked: true, wantFail: "rerank result count mismatch"},
		{name: "official result count mismatch", mutate: func(h *capabilityFingerprintMock, official bool) {
			if official {
				h.officialResultCount = 2
			}
		}, wantChecked: true, wantFail: "rerank result count mismatch"},
		{name: "top-1 index may differ while count matches", mutate: func(h *capabilityFingerprintMock, official bool) {
			if !official {
				h.candidateResultIndex = 1
			}
		}, wantChecked: true, wantPassed: true},
		{name: "candidate result missing relevance_score", mutate: func(h *capabilityFingerprintMock, official bool) {
			if !official {
				h.candidateBadStructure = true
			}
		}, wantFail: "candidate rerank result missing index or relevance_score"},
		{name: "candidate result index out of range", mutate: func(h *capabilityFingerprintMock, official bool) {
			if !official {
				h.candidateBadIndex = true
			}
		}, wantFail: "candidate rerank result index out of range"},
		{name: "candidate missing usage", mutate: func(h *capabilityFingerprintMock, official bool) {
			if !official {
				h.candidateNoUsage = true
			}
		}, wantFail: "candidate missing input token usage"},
		{name: "official non-200", mutate: func(h *capabilityFingerprintMock, official bool) {
			if official {
				h.officialStatus = http.StatusInternalServerError
			}
		}, wantFail: "official request returned vendor server error (http 500)"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			official := &capabilityFingerprintMock{model: "official-upstream", officialTokens: 100, officialResultCount: 1}
			candidate := &capabilityFingerprintMock{model: "candidate-upstream", candidateTokens: 100, candidateResultCount: 1}
			tc.mutate(official, true)
			tc.mutate(candidate, false)
			officialVendor, candidateVendor, client := capabilityFingerprintFixture(t, modelProbeKindRerank, official, candidate)
			res := compareCapabilityFingerprint(context.Background(), client, modelProbeKindRerank,
				officialVendor, "sk-cap-official", "official-upstream",
				candidateVendor, "sk-cap-candidate", "candidate-upstream", prompt)
			assert.Equal(t, tc.wantChecked, res.Checked)
			assert.Equal(t, tc.wantPassed, res.Passed())
			if tc.wantPassed {
				assert.Empty(t, res.FailReason)
			} else {
				assert.Contains(t, res.FailReason, tc.wantFail)
			}
			assert.NotContains(t, res.FailReason, "sk-cap-official")
			assert.NotContains(t, res.FailReason, "sk-cap-candidate")
			assert.NotContains(t, res.FailReason, "upstream secret body")

			for label, mock := range map[string]*capabilityFingerprintMock{"official": official, "candidate": candidate} {
				if mock.fingerprintCalls.Load() == 0 {
					continue
				}
				body, _ := mock.lastFingerprint()
				require.NotNil(t, body, "%s fingerprint request body", label)
				assert.Equal(t, rerankProbeQuery, body["query"], label)
				assert.EqualValues(t, 1, body["top_n"], label)
				docs, ok := body["documents"].([]any)
				require.True(t, ok, "%s documents: %v", label, body["documents"])
				require.Len(t, docs, 2, label)
				assert.Equal(t, prompt, docs[0], label)
				assert.Equal(t, "second document", docs[1], label)
			}
		})
	}
}

// TestFingerprintCapabilityCompareImage pins the drawing-probe comparison: both
// channels must draw the same prompt and return structurally valid images; the
// comparison covers payload count, return form (url/b64), PNG/JPEG dimensions
// for b64 payloads and the optional usage token count within the existing
// tolerance. It is a structural check, never a pixel-level identity claim.
func TestFingerprintCapabilityCompareImage(t *testing.T) {
	const prompt = "capability drawing fingerprint prompt"
	cases := []struct {
		name        string
		mutate      func(h *capabilityFingerprintMock, official bool)
		wantChecked bool
		wantPassed  bool
		wantFail    string
	}{
		{name: "identical url shape with usage", mutate: func(*capabilityFingerprintMock, bool) {},
			wantChecked: true, wantPassed: true},
		{name: "b64 png and jpeg of the same dimensions match", mutate: func(h *capabilityFingerprintMock, official bool) {
			h.officialImageForm, h.candidateImageForm = "b64", "b64"
			if official {
				h.officialImageFormat = "png"
			} else {
				h.candidateImageFormat = "jpeg"
			}
		}, wantChecked: true, wantPassed: true},
		{name: "five percent usage drift is within", mutate: func(h *capabilityFingerprintMock, official bool) {
			if !official {
				h.candidateTokens = 105
			}
		}, wantChecked: true, wantPassed: true},
		{name: "absolute tolerance covers tiny usage counts", mutate: func(h *capabilityFingerprintMock, official bool) {
			if official {
				h.officialTokens = 21
			} else {
				h.candidateTokens = 24
			}
		}, wantChecked: true, wantPassed: true},
		{name: "usage mismatch beyond both tolerances", mutate: func(h *capabilityFingerprintMock, official bool) {
			if !official {
				h.candidateTokens = 110
			}
		}, wantChecked: true, wantFail: "prompt token mismatch"},
		{name: "data count mismatch", mutate: func(h *capabilityFingerprintMock, official bool) {
			if !official {
				h.candidateImageDataCount = 2
			}
		}, wantChecked: true, wantFail: "image data count mismatch: official 1, candidate 2"},
		{name: "return form mismatch", mutate: func(h *capabilityFingerprintMock, official bool) {
			if !official {
				h.candidateImageForm = "b64"
			}
		}, wantChecked: true, wantFail: "image return form mismatch at index 0: official url, candidate b64"},
		{name: "b64 size mismatch", mutate: func(h *capabilityFingerprintMock, official bool) {
			h.officialImageForm, h.candidateImageForm = "b64", "b64"
			if !official {
				h.candidateImageSize = [2]int{32, 32}
			}
		}, wantChecked: true, wantFail: "image size mismatch at index 0: official 64x64, candidate 32x32"},
		{name: "official usage below minimum", mutate: func(h *capabilityFingerprintMock, official bool) {
			if official {
				h.officialTokens = 10
			} else {
				h.candidateTokens = 10
			}
		}, wantFail: "prompt too short to compare"},
		{name: "candidate missing image data", mutate: func(h *capabilityFingerprintMock, official bool) {
			if !official {
				h.candidateImageBadData = true
			}
		}, wantFail: "candidate missing image data"},
		{name: "candidate bad base64", mutate: func(h *capabilityFingerprintMock, official bool) {
			h.officialImageForm, h.candidateImageForm = "b64", "b64"
			if !official {
				h.candidateImageBadB64 = true
			}
		}, wantFail: "candidate invalid base64 image data"},
		{name: "candidate b64 not png or jpeg", mutate: func(h *capabilityFingerprintMock, official bool) {
			h.officialImageForm, h.candidateImageForm = "b64", "b64"
			if !official {
				h.candidateImageNotImage = true
			}
		}, wantFail: "candidate b64 image size could not be parsed"},
		{name: "usage present on only one side", mutate: func(h *capabilityFingerprintMock, official bool) {
			if !official {
				h.candidateNoUsage = true
			}
		}, wantFail: "usage tokens present on only one side"},
		{name: "neither side reports usage: shape only", mutate: func(h *capabilityFingerprintMock, official bool) {
			if official {
				h.officialTokens = 0
			} else {
				h.candidateTokens = 0
			}
		}, wantChecked: true, wantPassed: true},
		{name: "official non-200", mutate: func(h *capabilityFingerprintMock, official bool) {
			if official {
				h.officialStatus = http.StatusInternalServerError
			}
		}, wantFail: "official request returned vendor server error (http 500)"},
		{name: "candidate non-200", mutate: func(h *capabilityFingerprintMock, official bool) {
			if !official {
				h.candidateStatus = http.StatusUnauthorized
			}
		}, wantFail: "candidate request returned key rejected (http 401)"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			official := &capabilityFingerprintMock{
				model: "official-upstream", officialTokens: 100, officialImageSize: [2]int{64, 64},
			}
			candidate := &capabilityFingerprintMock{
				model: "candidate-upstream", candidateTokens: 100, candidateImageSize: [2]int{64, 64},
			}
			tc.mutate(official, true)
			tc.mutate(candidate, false)
			officialVendor, candidateVendor, client := capabilityFingerprintFixture(t, modelProbeKindImage, official, candidate)
			res := compareCapabilityFingerprint(context.Background(), client, modelProbeKindImage,
				officialVendor, "sk-cap-official", "official-upstream",
				candidateVendor, "sk-cap-candidate", "candidate-upstream", prompt)
			assert.Equal(t, tc.wantChecked, res.Checked)
			assert.Equal(t, tc.wantPassed, res.Passed())
			if tc.wantPassed {
				assert.Empty(t, res.FailReason)
			} else {
				assert.Contains(t, res.FailReason, tc.wantFail)
			}
			assert.NotContains(t, res.FailReason, "sk-cap-official")
			assert.NotContains(t, res.FailReason, "sk-cap-candidate")
			assert.NotContains(t, res.FailReason, "upstream secret body")

			for label, mock := range map[string]*capabilityFingerprintMock{"official": official, "candidate": candidate} {
				if mock.fingerprintCalls.Load() == 0 {
					continue
				}
				body, auth := mock.lastFingerprint()
				require.NotNil(t, body, "%s drawing fingerprint request body", label)
				assert.Equal(t, label+"-upstream", body["model"], label)
				assert.Equal(t, prompt, body["prompt"], label)
				assert.EqualValues(t, 1, body["n"], label)
				assert.NotContains(t, body, "size", label)
				if label == "official" {
					assert.Equal(t, "Bearer sk-cap-official", auth)
				} else {
					assert.Equal(t, "Bearer sk-cap-candidate", auth)
				}
			}
		})
	}
}

func TestFingerprintCapabilityNilClientFailsClosed(t *testing.T) {
	oldClient := fingerprintHTTPClient
	fingerprintHTTPClient = nil
	t.Cleanup(func() { fingerprintHTTPClient = oldClient })

	res := compareCapabilityFingerprint(context.Background(), nil, modelProbeKindEmbedding,
		Vendor{ID: "official", BaseURL: "https://official.example.com"}, "sk-official", "official-upstream",
		Vendor{ID: "candidate", BaseURL: "https://candidate.example.com"}, "sk-candidate", "candidate-upstream",
		"prompt")
	assert.False(t, res.Checked)
	assert.False(t, res.Passed())
	assert.Contains(t, res.FailReason, "no http client")
}

// TestProbeCapabilityModels proves the seller dry-run probe also follows the
// model's capability tags, so an embedding model can pass the wizard for both
// an official vendor and a seller-defined upstream.
func TestProbeCapabilityModels(t *testing.T) {
	t.Run("official vendor", func(t *testing.T) {
		f := newSellerAPIFixture(t)
		seedCapabilityModel(t, f.db, "embed-seller-probe", SeedVendorDeepSeek, `["embedding"]`)
		h := &capabilityMock{
			models:        []string{"embed-seller-probe"},
			allowedModels: []string{"embed-seller-probe"},
			chatStatus:    http.StatusNotFound,
		}
		srv := httptest.NewServer(h)
		t.Cleanup(srv.Close)
		target, err := url.Parse(srv.URL)
		require.NoError(t, err)
		restore := setSellerVerifyClientForTest(&http.Client{Transport: rewriteTransport{target: target}})
		defer restore()

		data := probeData(t, f, SeedVendorDeepSeek, verifyTestKey, []string{"embed-seller-probe"})
		assert.Equal(t, true, data["ok"], "probe result: %v", data)
		assert.Equal(t, []any{"embed-seller-probe"}, data["verified_models"])
		assert.Equal(t, []any{"embed-seller-probe"}, data["models"])
		assert.Zero(t, h.chatCalls.Load(), "an embedding model must not get a chat probe")
		assert.Equal(t, int32(1), h.embeddingCalls.Load())
		body := h.embeddingRequest()
		require.NotNil(t, body)
		assert.Equal(t, embeddingProbeInput, body["input"])
		assert.Equal(t, "Bearer "+verifyTestKey, h.authHeader())
	})

	t.Run("custom upstream", func(t *testing.T) {
		f := newSellerAPIFixture(t)
		seedCapabilityModel(t, f.db, "embed-custom-probe", SeedVendorDeepSeek, `["embedding"]`)
		h := &capabilityMock{
			models:        []string{"embed-custom-probe"},
			allowedModels: []string{"embed-custom-probe"},
			chatStatus:    http.StatusNotFound,
		}
		srv := httptest.NewServer(h)
		t.Cleanup(srv.Close)
		target, err := url.Parse(srv.URL)
		require.NoError(t, err)
		restore := setSellerVerifyClientForTest(&http.Client{Transport: rewriteTransport{target: target}})
		defer restore()

		w := f.doRole(t, http.MethodPost, "/api/marketplace/seller/listings/probe", map[string]any{
			"custom_base_url": "https://probe-embed.example.com",
			"api_key":         verifyTestKey,
			"models":          []string{"embed-custom-probe"},
		}, int(f.sellerID), common.RoleRootUser)
		require.Equal(t, http.StatusOK, w.Code)
		assert.NotContains(t, w.Body.String(), verifyTestKey, "§2.3: probe never echoes the key")
		data := decodeSellerBody(t, w)["data"].(map[string]any)
		assert.Equal(t, true, data["ok"], "probe result: %v", data)
		assert.Equal(t, []any{"embed-custom-probe"}, data["verified_models"])
		assert.Equal(t, []any{"embed-custom-probe"}, data["models"])
		assert.Positive(t, h.embeddingCalls.Load(), "the embedding endpoint was used")
	})

	t.Run("image official vendor", func(t *testing.T) {
		f := newSellerAPIFixture(t)
		seedPerCallImageModel(t, f.db, "image-seller-probe", SeedVendorDeepSeek, 2_000_000)
		h := &capabilityMock{
			models:        []string{"image-seller-probe"},
			allowedModels: []string{"image-seller-probe"},
			chatStatus:    http.StatusNotFound,
		}
		srv := httptest.NewServer(h)
		t.Cleanup(srv.Close)
		target, err := url.Parse(srv.URL)
		require.NoError(t, err)
		restore := setSellerVerifyClientForTest(&http.Client{Transport: rewriteTransport{target: target}})
		defer restore()

		data := probeData(t, f, SeedVendorDeepSeek, verifyTestKey, []string{"image-seller-probe"})
		assert.Equal(t, true, data["ok"], "probe result: %v", data)
		assert.Equal(t, []any{"image-seller-probe"}, data["verified_models"])
		assert.Equal(t, []any{"image-seller-probe"}, data["models"])
		assert.Zero(t, h.chatCalls.Load(), "an image model must not get a chat probe")
		assert.Equal(t, int32(1), h.imageCalls.Load())
		body := h.imageRequest()
		require.NotNil(t, body)
		assert.Equal(t, imageProbePrompt, body["prompt"])
		assert.EqualValues(t, 1, body["n"])
		assert.Equal(t, "Bearer "+verifyTestKey, h.authHeader())

		// The per-call model is sellable without a token price book: it is
		// offered in pool_models with its per-call unit and the matched
		// upstream suggestion is marked priced.
		ups, ok := data["upstream_models"].([]any)
		require.True(t, ok, "upstream_models: %v", data)
		require.NotEmpty(t, ups)
		first := ups[0].(map[string]any)
		assert.Equal(t, "image-seller-probe", first["suggested_model"])
		assert.Equal(t, true, first["priced"])
		pool, ok := data["pool_models"].([]any)
		require.True(t, ok)
		var found map[string]any
		for _, raw := range pool {
			item := raw.(map[string]any)
			if item["model"] == "image-seller-probe" {
				found = item
				break
			}
		}
		require.NotNil(t, found, "the per-call model must appear in pool_models")
		assert.EqualValues(t, 2_000_000, found["per_call_price_micro"])
		price, ok := found["price"].(map[string]any)
		require.True(t, ok)
		assert.EqualValues(t, 0, price["input_micro_per_mtok"], "a per-call-only model has no token price")
	})

	t.Run("image custom upstream", func(t *testing.T) {
		f := newSellerAPIFixture(t)
		seedPerCallImageModel(t, f.db, "image-custom-probe", SeedVendorDeepSeek, 2_000_000)
		h := &capabilityMock{
			models:        []string{"image-custom-probe"},
			allowedModels: []string{"image-custom-probe"},
			chatStatus:    http.StatusNotFound,
		}
		srv := httptest.NewServer(h)
		t.Cleanup(srv.Close)
		target, err := url.Parse(srv.URL)
		require.NoError(t, err)
		restore := setSellerVerifyClientForTest(&http.Client{Transport: rewriteTransport{target: target}})
		defer restore()

		w := f.doRole(t, http.MethodPost, "/api/marketplace/seller/listings/probe", map[string]any{
			"custom_base_url": "https://probe-image.example.com",
			"api_key":         verifyTestKey,
			"models":          []string{"image-custom-probe"},
		}, int(f.sellerID), common.RoleRootUser)
		require.Equal(t, http.StatusOK, w.Code)
		assert.NotContains(t, w.Body.String(), verifyTestKey, "§2.3: probe never echoes the key")
		data := decodeSellerBody(t, w)["data"].(map[string]any)
		assert.Equal(t, true, data["ok"], "probe result: %v", data)
		assert.Equal(t, []any{"image-custom-probe"}, data["verified_models"])
		assert.Equal(t, []any{"image-custom-probe"}, data["models"])
		assert.Positive(t, h.imageCalls.Load(), "the image endpoint was used for the custom dry-run probe")
	})
}
