package marketplace

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/binary"
	"errors"
	"fmt"
	"io"
	"math"
	"math/big"
	"net/http"
	"slices"
	"strings"
	"sync"
	"time"

	"gorm.io/gorm"

	"github.com/QuantumNous/new-api/common"
	relayconstant "github.com/QuantumNous/new-api/relay/constant"
)

// Verification of a listing key (§3.5): the wizard submits key + models once
// and the platform checks the key is valid, reads the vendor balance, lists
// the available models, measures /models latency and probes prompt-cache
// support. Verification and patrol traffic runs on its own rate limit and
// concurrency budget so it never consumes buyer-facing slots (§3.5 独立限流
// 桶). Per §2.3 no error message, FailReason or probe detail from this file
// ever contains the API key.

// ProbeTypeVerify marks an mp_probes row written by verification (§4.2).
const ProbeTypeVerify = "verify"

// Defaults for the verification limiter (§3.5): a small concurrency cap and a
// low per-minute budget keep patrol/verify traffic well clear of buyers.
const (
	VerifyMaxConcurrent = 3
	VerifyPerMinute     = 20
)

// maxVerifyBodyBytes caps upstream response bodies read during verification;
// a whitelisted vendor should answer in kilobytes, so a megabyte is generous.
const maxVerifyBodyBytes = 1 << 20

// ModelVerifyResult is one selected model's real callability check. A vendor
// can list a model in /models while refusing to serve it (unactivated
// Bailian/Volcengine models, missing inference endpoints), so listing
// presence alone is not enough: verification sends one max_tokens=1 request
// per selected model and records the outcome here.
type ModelVerifyResult struct {
	Model              string `json:"model"`
	UpstreamModel      string `json:"upstream_model"`
	OK                 bool   `json:"ok"`
	PromptCacheSupport bool   `json:"prompt_cache_support"`
	LatencyMs          int64  `json:"latency_ms"`
	FailReason         string `json:"fail_reason,omitempty"`
	// AudioMode records the audio protocol that certified the model: "speech"
	// (TTS) or "transcription" (ASR). Empty for non-audio models.
	AudioMode string `json:"audio_mode,omitempty"`
}

// VerifyResult is the outcome of one full key verification (§3.5).
type VerifyResult struct {
	OK                 bool
	KeyValid           bool
	BalanceMicro       *int64   // vendor account balance in 微元; nil = unreadable
	Models             []string // model ids the vendor returned for this key
	LatencyMs          int64    // /models round-trip latency
	PromptCacheSupport bool
	// ModelResults is the per-model call result for VerifyListing. The key
	// verification helper fills at most one entry (its explicit probe model).
	ModelResults []ModelVerifyResult
	// Fingerprints is the per-model fail-closed tokenizer comparison recorded
	// by VerifyListing (and the patrol). An empty entry or Checked=false means
	// the model was not certified against the official endpoint.
	Fingerprints []FingerprintModelResult
	FailReason   string // never carries the key or the upstream body (§3.11)
}

// VerifyListingKey runs one complete verification of a seller's key against
// the whitelisted vendor. The caller injects the http.Client: production
// passes EgressHTTPClient() (§3.11 whitelist + dial-time IP validation),
// tests pass an httptest client. ctx bounds the whole check (callers should
// allow ~30s).
//
// Flow: GET /models (timed; gates everything) → GET /user/balance
// (best-effort) → POST /chat/completions with max_tokens=1 to detect prompt
// caching. The last step spends real vendor credit — it is skipped whenever
// the result can no longer turn OK (invalid key or zero models).
func VerifyListingKey(ctx context.Context, client *http.Client, vendor Vendor, apiKey string) VerifyResult {
	probeModel := ""
	if len(vendor.Models) > 0 {
		probeModel = vendor.Models[0]
	}
	return VerifyListingKeyWithModel(ctx, client, vendor, apiKey, probeModel)
}

// VerifyListingKeyWithModel is VerifyListingKey with an explicit upstream
// probe model. Callers resolve it from the channel_model_map, so the paid
// minimal chat call names a model the vendor really exposes (the platform
// model id and the upstream name differ on hosted channels).
func VerifyListingKeyWithModel(ctx context.Context, client *http.Client, vendor Vendor, apiKey, probeModel string) VerifyResult {
	var res VerifyResult
	base := VendorOpenAIBase(vendor)

	// 1. Key validity + model list + latency.
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, base+"/models", nil)
	if err != nil {
		res.FailReason = "vendor base url is malformed"
		return res
	}
	req.Header.Set("Authorization", "Bearer "+apiKey)
	start := time.Now()
	resp, err := client.Do(req)
	res.LatencyMs = time.Since(start).Milliseconds()
	if err != nil {
		// Transport errors carry method+URL but never headers, so no key.
		res.FailReason = "vendor /models request failed: " + stripKey(err.Error(), apiKey)
		return res
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		// §3.11: the upstream body is drained, never echoed.
		_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 4096))
		res.FailReason = "vendor /models returned " + httpStatusMeaning(resp.StatusCode)
		return res
	}
	res.KeyValid = true
	var modelsResp struct {
		Data []struct {
			ID string `json:"id"`
		} `json:"data"`
	}
	if err := common.DecodeJson(io.LimitReader(resp.Body, maxVerifyBodyBytes), &modelsResp); err != nil {
		res.FailReason = "vendor /models returned malformed json"
	} else {
		for _, m := range modelsResp.Data {
			if m.ID != "" && !containsString(res.Models, m.ID) {
				res.Models = append(res.Models, m.ID)
			}
		}
		if len(res.Models) == 0 {
			res.FailReason = "vendor returned an empty model list"
		}
	}

	// 2. Balance (DeepSeek format). Best-effort: 404 / non-200 / malformed
	// all yield BalanceMicro=nil and never fail the verification.
	res.BalanceMicro = fetchBalanceMicro(ctx, client, base, apiKey)

	// 3. Callability probe. NOTE: this call costs real vendor credit (one chat
	// completion with max_tokens=1); it runs only while the result can still
	// flip OK to true. probeModel is the vendor's upstream name.
	if len(res.Models) > 0 && probeModel != "" {
		mr := ModelVerifyResult{Model: probeModel, UpstreamModel: probeModel}
		mr.OK, mr.PromptCacheSupport, mr.LatencyMs, mr.FailReason = probeModelCall(ctx, client, base, probeModel, apiKey)
		res.ModelResults = []ModelVerifyResult{mr}
		res.PromptCacheSupport = mr.PromptCacheSupport
		if !mr.OK {
			// A key that cannot actually call its model is not verified: the
			// model may be listed while unactivated or lacking an endpoint.
			res.FailReason = mr.FailReason
		}
	}

	// 4. Verdict.
	res.OK = res.KeyValid && len(res.Models) > 0
	for _, mr := range res.ModelResults {
		if !mr.OK {
			res.OK = false
		}
	}
	res.FailReason = stripKey(res.FailReason, apiKey)
	return res
}

// fetchBalanceMicro reads the vendor balance endpoint and converts the first
// balance entry from yuan to 微元. Any failure (network, non-200, malformed
// json, unparseable amount) returns nil — an unreadable balance is not a
// verification failure (§3.5).
func fetchBalanceMicro(ctx context.Context, client *http.Client, baseURL, apiKey string) *int64 {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, baseURL+"/user/balance", nil)
	if err != nil {
		return nil
	}
	req.Header.Set("Authorization", "Bearer "+apiKey)
	resp, err := client.Do(req)
	if err != nil {
		return nil
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 4096))
		return nil
	}
	// DeepSeek shape: {"balance_infos":[{"currency":"CNY","total_balance":"12.34"}]}
	var br struct {
		BalanceInfos []struct {
			Currency     string `json:"currency"`
			TotalBalance string `json:"total_balance"`
		} `json:"balance_infos"`
	}
	if err := common.DecodeJson(io.LimitReader(resp.Body, maxVerifyBodyBytes), &br); err != nil {
		return nil
	}
	if len(br.BalanceInfos) == 0 {
		return nil
	}
	return yuanStringToMicro(br.BalanceInfos[0].TotalBalance)
}

// yuanStringToMicro converts a decimal yuan string ("12.34") to integer 微元
// (×1e6) with exact arithmetic — floats are banned from money paths (§2.1).
// Sub-micro fractions truncate toward zero; unparseable or int64-overflowing
// inputs return nil instead of panicking.
func yuanStringToMicro(s string) *int64 {
	rat, ok := new(big.Rat).SetString(strings.TrimSpace(s))
	if !ok {
		return nil
	}
	rat.Mul(rat, big.NewRat(1_000_000, 1))
	micro, rem := new(big.Int).QuoRem(rat.Num(), rat.Denom(), new(big.Int))
	_ = rem // truncation toward zero is intended for sub-micro dust
	if !micro.IsInt64() {
		return nil
	}
	v := micro.Int64()
	return &v
}

// probePromptCacheSupport is the prompt-cache-only view of probeModelCall,
// kept for the admin channel verifier. Probe failures are deliberately
// indistinguishable from "no cache support" there; listing verification uses
// probeModelCall so it can report the real reason.
func probePromptCacheSupport(ctx context.Context, client *http.Client, baseURL, model, apiKey string) bool {
	ok, cache, _, _ := probeModelCall(ctx, client, baseURL, model, apiKey)
	return ok && cache
}

// probeModelCall sends one minimal chat completion (max_tokens=1) and reports
// whether the model is actually callable, whether prompt caching is
// advertised (usage carries prompt_cache_hit_tokens or
// prompt_cache_miss_tokens), its latency, and a seller-readable failure
// reason. NOTE: this call costs real vendor credit.
func probeModelCall(ctx context.Context, client *http.Client, baseURL, model, apiKey string) (ok, cache bool, latencyMs int64, reason string) {
	out := probeModelCallOutcome(ctx, client, baseURL, model, apiKey)
	return out.OK, out.PromptCache, out.LatencyMs, out.FailReason
}

// SimplifyProbeFailureReason formats raw verification failure reasons into
// plain Chinese for seller-facing channel probing:
// 401/403 -> "Key 无效或没权限"
// 402/insufficient balance -> "上游余额不足"
// timeout/DNS/connection refused -> "地址连不上"
func SimplifyProbeFailureReason(reason string, code int) string {
	lower := strings.ToLower(reason)
	if code == http.StatusUnauthorized || code == http.StatusForbidden ||
		strings.Contains(lower, "401") || strings.Contains(lower, "403") ||
		strings.Contains(lower, "unauthorized") || strings.Contains(lower, "forbidden") ||
		strings.Contains(lower, "无权") || strings.Contains(lower, "invalid_api_key") ||
		strings.Contains(lower, "key invalid") {
		return "Key 无效或没权限"
	}
	if code == http.StatusPaymentRequired ||
		strings.Contains(lower, "402") || strings.Contains(lower, "balance") ||
		strings.Contains(lower, "quota") || strings.Contains(lower, "insufficient") ||
		strings.Contains(lower, "余额") || strings.Contains(lower, "欠费") {
		return "上游余额不足"
	}
	if strings.Contains(lower, "timeout") || strings.Contains(lower, "timed out") ||
		strings.Contains(lower, "deadline") ||
		strings.Contains(lower, "超时") || strings.Contains(lower, "dns") ||
		strings.Contains(lower, "no such host") || strings.Contains(lower, "connection") ||
		strings.Contains(lower, "connect") || strings.Contains(lower, "refused") ||
		strings.Contains(lower, "unreachable") || strings.Contains(lower, "连不上") {
		return "地址连不上"
	}
	if reason != "" {
		return reason
	}
	return "检测失败"
}

// modelCallFailureReason translates an upstream status into a seller-facing
// reason (the body itself is never surfaced, §3.11).
func modelCallFailureReason(code int) string {
	switch {
	case code == http.StatusBadRequest:
		return "上游拒绝请求（HTTP 400）：模型可能未开通或参数不受支持"
	case code == http.StatusUnauthorized || code == http.StatusForbidden:
		return fmt.Sprintf("这个 Key 无权调用该模型（HTTP %d）", code)
	case code == http.StatusPaymentRequired:
		return "上游余额不足（HTTP 402）"
	case code == http.StatusNotFound:
		return "模型不存在（HTTP 404）：百炼/火山等平台可能还需要单独开通模型或推理接入点"
	case code == http.StatusTooManyRequests:
		return "上游限流（HTTP 429），请稍后重新检测"
	case code >= 500:
		return fmt.Sprintf("上游服务异常（HTTP %d），请稍后重新检测", code)
	default:
		return fmt.Sprintf("模型探活失败（HTTP %d）", code)
	}
}

// httpStatusMeaning renders the semantics of an upstream failure without
// copying the upstream body (§3.11 上游错误不原样回显).
func httpStatusMeaning(code int) string {
	switch {
	case code == http.StatusUnauthorized || code == http.StatusForbidden:
		return fmt.Sprintf("key rejected (http %d)", code)
	case code == http.StatusTooManyRequests:
		return "rate limited (http 429)"
	case code >= 500:
		return fmt.Sprintf("vendor server error (http %d)", code)
	default:
		return fmt.Sprintf("http %d", code)
	}
}

// stripKey is the §2.3 belt-and-braces guard: even if some upstream error
// text ever embedded the key, it leaves this package redacted.
func stripKey(s, apiKey string) string {
	if s == "" || apiKey == "" {
		return s
	}
	return strings.ReplaceAll(s, apiKey, "<redacted>")
}

// containsString reports whether xs already holds x (kept local to avoid
// pulling slices into the hot read for one membership check).
func containsString(xs []string, x string) bool {
	for _, s := range xs {
		if s == x {
			return true
		}
	}
	return false
}

// modelProbeKind is the minimal probe protocol selected from a standard
// model's capability tags. Chat keeps the legacy max_tokens=1 chat completion
// probe; embedding and rerank use their input-only OpenAI-compatible
// endpoints; image sends one minimal /v1/images/generations request and checks
// the returned image payload; audio tries one minimal /v1/audio/speech request
// and falls back to a multipart /v1/audio/transcriptions probe for ASR models.
// A model whose capabilities do not include one of these has no adapter and
// fails verification rather than guessing a chat call.
type modelProbeKind string

const (
	modelProbeKindChat      modelProbeKind = "chat"
	modelProbeKindEmbedding modelProbeKind = "embedding"
	modelProbeKindRerank    modelProbeKind = "rerank"
	modelProbeKindImage     modelProbeKind = "image"
	modelProbeKindAudio     modelProbeKind = "audio"
)

// embeddingProbeInput is the fixed short text the callability probe embeds.
// It is not the fingerprint prompt: verification only needs the model to
// return a real embedding and readable usage.
const embeddingProbeInput = "ping"

// rerankProbeQuery and rerankProbeDocuments are the fixed two-document input
// of the minimal rerank probe (top_n=1). The fingerprint probe swaps the long
// verify prompt in for the first document so tokenizers are comparable.
var rerankProbeDocuments = []string{"pong", "ping"}

const rerankProbeQuery = "ping"

// imageProbePrompt is the fixed short prompt of the minimal image callability
// probe. It deliberately omits size/quality/response_format so a model that
// does not accept those parameters cannot fail verification on a parameter it
// never promised to support. The drawing fingerprint replaces it with the
// model's verify prompt so both channels draw the same input.
const imageProbePrompt = "a simple red circle on a white background"

// capabilityProbeUsage is the subset of an embedding/rerank usage object the
// probes read. The field priority mirrors the marketplace billing extractors
// in record.go: embedding prefers prompt_tokens, rerank prefers total_tokens.
type capabilityProbeUsage struct {
	PromptTokens int64 `json:"prompt_tokens"`
	TotalTokens  int64 `json:"total_tokens"`
	InputTokens  int64 `json:"input_tokens"`
}

// capabilityImageData is one images response payload entry. Only non-empty
// url or b64_json makes an entry a real image: a payload-less entry (for
// example one carrying only revised_prompt) is invalid.
type capabilityImageData struct {
	URL     string `json:"url"`
	B64JSON string `json:"b64_json"`
}

// imageProbeItem is one validated image payload plus the structural facts the
// drawing fingerprint compares (payload form, PNG/JPEG dimensions for b64).
type imageProbeItem struct {
	form    string // "url" or "b64"
	width   int
	height  int
	hasSize bool
}

// capabilityEmbeddingData is one embeddings response entry; only the vector
// is needed to prove the model returned a real embedding.
type capabilityEmbeddingData struct {
	Embedding []float64 `json:"embedding"`
}

// capabilityRerankResult is one rerank response result. Index and score are
// pointers so a fingerprint probe can tell an absent field from a zero value.
type capabilityRerankResult struct {
	Index          *int     `json:"index"`
	RelevanceScore *float64 `json:"relevance_score"`
}

// embeddingProbeTokens returns the input-token count of an embeddings
// response: prompt_tokens, then total_tokens, then input_tokens.
func embeddingProbeTokens(u *capabilityProbeUsage) int64 {
	if u == nil {
		return 0
	}
	switch {
	case u.PromptTokens > 0:
		return u.PromptTokens
	case u.TotalTokens > 0:
		return u.TotalTokens
	case u.InputTokens > 0:
		return u.InputTokens
	default:
		return 0
	}
}

// rerankProbeTokens returns the input-token count of a rerank response:
// total_tokens, then prompt_tokens, then input_tokens.
func rerankProbeTokens(u *capabilityProbeUsage) int64 {
	if u == nil {
		return 0
	}
	switch {
	case u.TotalTokens > 0:
		return u.TotalTokens
	case u.PromptTokens > 0:
		return u.PromptTokens
	case u.InputTokens > 0:
		return u.InputTokens
	default:
		return 0
	}
}

// imageProbeTokens returns the tokenizer-sensitive token count of an images
// response: input_tokens (the prompt) first, then prompt_tokens, then
// total_tokens when the upstream only reports that. 0 means the response
// carried no readable usage; image usage is optional because several vendors
// (DALL-E) report none. The drawing fingerprint compares this count with the
// existing chat tolerance only when both sides report it.
func imageProbeTokens(u *capabilityProbeUsage) int64 {
	if u == nil {
		return 0
	}
	switch {
	case u.InputTokens > 0:
		return u.InputTokens
	case u.PromptTokens > 0:
		return u.PromptTokens
	case u.TotalTokens > 0:
		return u.TotalTokens
	default:
		return 0
	}
}

// pngHeaderSignature is the 8-byte PNG file signature.
var pngHeaderSignature = []byte{0x89, 'P', 'N', 'G', 0x0d, 0x0a, 0x1a, 0x0a}

// decodeImageB64 decodes one b64_json payload, accepting an optional data URI
// prefix and padded or unpadded standard/URL-safe base64. An empty or
// undecodable value returns false.
func decodeImageB64(raw string) ([]byte, bool) {
	text := strings.TrimSpace(raw)
	if len(text) >= 5 && strings.EqualFold(text[:5], "data:") {
		if _, after, ok := strings.Cut(text, ","); ok {
			text = strings.TrimSpace(after)
		}
	}
	if text == "" {
		return nil, false
	}
	for _, enc := range []*base64.Encoding{
		base64.StdEncoding, base64.RawStdEncoding,
		base64.URLEncoding, base64.RawURLEncoding,
	} {
		if decoded, err := enc.DecodeString(text); err == nil && len(decoded) > 0 {
			return decoded, true
		}
	}
	return nil, false
}

// imageDimensions reads the pixel dimensions from a PNG or JPEG header without
// decoding pixel data. Other formats report ok=false; the drawing fingerprint
// treats a b64 image whose size cannot be parsed as incomplete and fails closed.
func imageDimensions(data []byte) (width, height int, ok bool) {
	if len(data) >= 24 && bytes.HasPrefix(data, pngHeaderSignature) && string(data[12:16]) == "IHDR" {
		w := int(binary.BigEndian.Uint32(data[16:20]))
		h := int(binary.BigEndian.Uint32(data[20:24]))
		if w > 0 && h > 0 {
			return w, h, true
		}
		return 0, 0, false
	}
	if len(data) < 4 || data[0] != 0xFF || data[1] != 0xD8 {
		return 0, 0, false
	}
	// JPEG: walk the segment chain until an SOF marker carries the frame size.
	for i := 2; i+1 < len(data); {
		if data[i] != 0xFF {
			i++
			continue
		}
		for i < len(data) && data[i] == 0xFF {
			i++
		}
		if i >= len(data) {
			return 0, 0, false
		}
		marker := data[i]
		i++
		// Standalone markers without a length field.
		if marker == 0xD8 || marker == 0x01 || (marker >= 0xD0 && marker <= 0xD7) {
			continue
		}
		if marker == 0xD9 || marker == 0xDA || i+1 >= len(data) {
			return 0, 0, false
		}
		segLen := int(binary.BigEndian.Uint16(data[i : i+2]))
		if segLen < 2 || i+segLen > len(data) {
			return 0, 0, false
		}
		// SOF0..SOF3, SOF5..SOF7, SOF9..SOF11, SOF13..SOF15.
		isSOF := (marker >= 0xC0 && marker <= 0xC3) || (marker >= 0xC5 && marker <= 0xC7) ||
			(marker >= 0xC9 && marker <= 0xCB) || (marker >= 0xCD && marker <= 0xCF)
		if isSOF {
			if segLen < 7 {
				return 0, 0, false
			}
			h := int(binary.BigEndian.Uint16(data[i+3 : i+5]))
			w := int(binary.BigEndian.Uint16(data[i+5 : i+7]))
			if w > 0 && h > 0 {
				return w, h, true
			}
			return 0, 0, false
		}
		i += segLen
	}
	return 0, 0, false
}

// parseImageProbeData validates one images response data array: it must be
// non-empty and every entry must carry a non-empty url or a decodable
// b64_json. Each returned item records its payload form and, for b64 payloads,
// PNG/JPEG dimensions when parseable. The short failure text never echoes the
// upstream body or key.
func parseImageProbeData(data []capabilityImageData) ([]imageProbeItem, string) {
	if len(data) == 0 {
		return nil, "missing image data"
	}
	items := make([]imageProbeItem, 0, len(data))
	for _, entry := range data {
		if b64 := strings.TrimSpace(entry.B64JSON); b64 != "" {
			decoded, ok := decodeImageB64(b64)
			if !ok {
				return nil, "invalid base64 image data"
			}
			w, h, sized := imageDimensions(decoded)
			items = append(items, imageProbeItem{form: "b64", width: w, height: h, hasSize: sized})
			continue
		}
		if strings.TrimSpace(entry.URL) != "" {
			items = append(items, imageProbeItem{form: "url"})
			continue
		}
		return nil, "missing url or b64_json image data"
	}
	return items, ""
}

// listingModelPoolRow resolves one listing model to its standard pool row:
// exact name first (retired rows keep resolving for live listings), then the
// active alias lookup. Listings normally carry standard names, but older or
// operator-entered spellings still classify through their aliases.
func listingModelPoolRow(db *gorm.DB, modelName string) (ModelPool, bool) {
	if row, ok := ModelPoolByName(db, modelName); ok {
		return row, true
	}
	standard, ok := ModelPoolResolveAlias(db, modelName)
	if !ok {
		return ModelPool{}, false
	}
	return ModelPoolByName(db, standard)
}

// resolveListingProbeKind resolves the model's capabilities and selects the
// minimal probe protocol. embedding, rerank and image take precedence over
// text when a model carries several tags, because those protocols have their
// own adapters and a chat call cannot certify them. Audio is special: a
// multimodal chat model may legitimately carry the `audio` capability (for
// example the seeded doubao-seed-evolving), so audio takes the audio probe
// only when the model is not a text chat model or is sold per call
// (PerCallPriceMicro > 0); a token-priced text+audio model keeps the chat
// probe. A text model keeps the legacy chat probe. A model that cannot be
// resolved, has no configured capabilities, or only capabilities without a
// probe adapter fails closed with a seller-readable reason instead of faking a
// pass.
func resolveListingProbeKind(db *gorm.DB, modelName string) (modelProbeKind, ModelPool, string) {
	row, found := listingModelPoolRow(db, modelName)
	if !found {
		return "", ModelPool{}, "模型不在平台模型池中，无法确定验真探针类型"
	}
	caps := parseModelCapabilities(row.Capabilities)
	if len(caps) == 0 {
		return "", row, "模型未配置能力标签，无法确定验真探针类型"
	}
	switch {
	case slices.Contains(caps, CapabilityEmbedding):
		return modelProbeKindEmbedding, row, ""
	case slices.Contains(caps, CapabilityRerank):
		return modelProbeKindRerank, row, ""
	case slices.Contains(caps, CapabilityImage):
		return modelProbeKindImage, row, ""
	case slices.Contains(caps, CapabilityAudio) && (!slices.Contains(caps, CapabilityText) || row.PerCallPriceMicro > 0):
		return modelProbeKindAudio, row, ""
	case slices.Contains(caps, CapabilityText):
		return modelProbeKindChat, row, ""
	default:
		return "", row, "模型能力（" + strings.Join(caps, "、") + "）暂无对应的验真探针"
	}
}

// promptCacheSupportProbe returns the informational prompt-cache flag for one
// model. Only text (chat) models have a chat prompt-cache probe; embedding,
// rerank and image models cannot report prompt-cache usage, so they return
// false without spending a chat call. A model that cannot be classified keeps
// the legacy chat probe because the flag is informational and never gates a
// verification.
func promptCacheSupportProbe(ctx context.Context, client *http.Client, db *gorm.DB,
	baseURL, platformModel, upstreamModel, apiKey string) bool {
	if kind, _, fail := resolveListingProbeKind(db, platformModel); fail == "" && kind != modelProbeKindChat {
		return false
	}
	return probePromptCacheSupport(ctx, client, baseURL, upstreamModel, apiKey)
}

// capabilityProbeEndpoint returns the upstream URL of one capability probe.
// Embedding, rerank and image reuse relayconstant.BuildEndpointURL so
// verification dials the exact path the relay will use (a base ending in a
// version segment is never doubled). Chat keeps the legacy base +
// "/chat/completions" form used by verification so existing chat behavior and
// fixtures are unchanged.
func capabilityProbeEndpoint(baseURL string, kind modelProbeKind) string {
	switch kind {
	case modelProbeKindEmbedding:
		return relayconstant.BuildEndpointURL(baseURL, relayconstant.EndpointOpenAIEmbeddings)
	case modelProbeKindRerank:
		return relayconstant.BuildEndpointURL(baseURL, relayconstant.EndpointOpenAIRerank)
	case modelProbeKindImage:
		return relayconstant.BuildEndpointURL(baseURL, relayconstant.EndpointOpenAIImageGeneration)
	default:
		return baseURL + "/chat/completions"
	}
}

// capabilityProbeStatusOK treats any 2xx response as HTTP success. The probe
// still requires a valid, non-empty payload before it reports OK; a 2xx with a
// malformed or empty body fails closed. The concrete status is kept on the
// outcome as evidence.
func capabilityProbeStatusOK(code int) bool {
	return code >= http.StatusOK && code < http.StatusMultipleChoices
}

// applyProbeHeaders attaches a header policy's candidate headers to a
// platform-owned probe request. Callers set Authorization and Content-Type
// first; validateSellerHeaders refuses to let a seller override either, so a
// candidate can only add its own headers.
func applyProbeHeaders(req *http.Request, headers map[string]string) {
	for name, value := range headers {
		req.Header.Set(name, value)
	}
}

// probeModelByCapability runs the minimal callability probe selected by the
// platform model's capability tags. listing may be nil for a dry-run probe; a
// WorkBuddy listing keeps its streamed chat probe, while embedding/rerank/image
// capabilities use their own endpoints. The returned kind is "" when the
// model could not be classified. Failures never echo the key or upstream body.
func probeModelByCapability(ctx context.Context, client *http.Client, db *gorm.DB, listing *Listing,
	baseURL, platformModel, upstreamModel, apiKey string) (modelProbeOutcome, modelProbeKind) {
	return probeModelByCapabilityWithHeaders(ctx, client, db, listing, baseURL, platformModel, upstreamModel, apiKey, nil)
}

// probeModelByCapabilityWithHeaders is the header-policy verification variant:
// it selects the probe by the same capability classification and sends the
// same minimal request body, then attaches the candidate headers to that
// request. A nil/empty headers map leaves the default verification path
// unchanged (no extra headers). Header-policy verification routes every model
// through this function so a candidate is exercised on the real upstream shape
// instead of a guessed chat call. Failures never echo the key or upstream body.
func probeModelByCapabilityWithHeaders(ctx context.Context, client *http.Client, db *gorm.DB, listing *Listing,
	baseURL, platformModel, upstreamModel, apiKey string, headers map[string]string) (modelProbeOutcome, modelProbeKind) {
	kind, _, fail := resolveListingProbeKind(db, platformModel)
	if fail != "" {
		return modelProbeOutcome{FailReason: fail}, ""
	}
	if wbCredentialOf(listing) != nil {
		// WorkBuddy's plugin API has no seller-defined channels, so a header
		// policy can never target it; keep its probes fail-closed instead of
		// silently dropping candidate headers or using a non-streamed call.
		if kind != modelProbeKindChat {
			return modelProbeOutcome{FailReason: "WorkBuddy 渠道暂不支持该模型能力类型的验真探针"}, kind
		}
		if len(headers) > 0 {
			return modelProbeOutcome{FailReason: "WorkBuddy 渠道不支持自定义请求头验真"}, kind
		}
		return listingModelProbe(ctx, client, listing, baseURL, upstreamModel, apiKey), kind
	}
	switch kind {
	case modelProbeKindEmbedding:
		return probeEmbeddingModelCall(ctx, client, baseURL, upstreamModel, apiKey, headers), kind
	case modelProbeKindRerank:
		return probeRerankModelCall(ctx, client, baseURL, upstreamModel, apiKey, headers), kind
	case modelProbeKindImage:
		return probeImageModelCall(ctx, client, baseURL, upstreamModel, apiKey, headers), kind
	case modelProbeKindAudio:
		return probeAudioModelCall(ctx, client, baseURL, upstreamModel, apiKey, headers), kind
	default:
		return probeModelCallOutcomeWithHeaders(ctx, client, baseURL, upstreamModel, apiKey, headers), kind
	}
}

// capabilityProbeHTTPFailure maps a non-2xx probe response to the same
// seller-facing reasons probeModelCallOutcome uses. The upstream body is read
// only to derive the sanitized auto-disable evidence on modelProbeOutcome; it
// is never copied into FailReason or ModelVerifyResult.
func capabilityProbeHTTPFailure(resp *http.Response, apiKey string, out modelProbeOutcome) modelProbeOutcome {
	out.StatusCode = resp.StatusCode
	raw, _ := io.ReadAll(io.LimitReader(resp.Body, 4096))
	out.UpstreamMessage = sanitizeUpstreamMessage(string(raw), apiKey)
	lower := strings.ToLower(out.UpstreamMessage)
	if resp.StatusCode == http.StatusPaymentRequired ||
		(resp.StatusCode == http.StatusTooManyRequests &&
			(strings.Contains(lower, "quota") || strings.Contains(lower, "insufficient") ||
				strings.Contains(lower, "balance") || strings.Contains(lower, "余额") ||
				strings.Contains(lower, "欠费"))) {
		out.FailReason = "上游余额不足"
	} else {
		out.FailReason = modelCallFailureReason(resp.StatusCode)
	}
	return out
}

// probeEmbeddingModelCall sends one minimal /v1/embeddings request and checks
// the model really answers with a non-empty embedding and readable usage. It
// mirrors probeModelCallOutcome's failure reasons and latency evidence.
func probeEmbeddingModelCall(ctx context.Context, client *http.Client, baseURL, model, apiKey string, headers map[string]string) modelProbeOutcome {
	var out modelProbeOutcome
	body, err := common.Marshal(map[string]any{
		"model": model,
		"input": embeddingProbeInput,
	})
	if err != nil {
		out.FailReason = "无法构造模型探活请求"
		return out
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost,
		capabilityProbeEndpoint(baseURL, modelProbeKindEmbedding), strings.NewReader(string(body)))
	if err != nil {
		out.FailReason = "上游地址格式不正确"
		return out
	}
	req.Header.Set("Authorization", "Bearer "+apiKey)
	req.Header.Set("Content-Type", "application/json")
	applyProbeHeaders(req, headers)
	start := time.Now()
	resp, err := client.Do(req)
	out.LatencyMs = time.Since(start).Milliseconds()
	if err != nil {
		if ctx.Err() != nil {
			out.FailReason = "模型探活超时"
		} else {
			out.FailReason = "模型探活失败：" + stripKey(err.Error(), apiKey)
		}
		return out
	}
	defer resp.Body.Close()
	out.StatusCode = resp.StatusCode
	if !capabilityProbeStatusOK(resp.StatusCode) {
		return capabilityProbeHTTPFailure(resp, apiKey, out)
	}
	var payload struct {
		Model string                    `json:"model"`
		Data  []capabilityEmbeddingData `json:"data"`
		Usage *capabilityProbeUsage     `json:"usage"`
	}
	if err := common.DecodeJson(io.LimitReader(resp.Body, maxVerifyBodyBytes), &payload); err != nil {
		out.FailReason = "模型返回了无法解析的响应"
		return out
	}
	out.ServedModel = payload.Model
	if len(payload.Data) == 0 {
		out.FailReason = "模型返回的响应缺少 embedding 数据"
		return out
	}
	for _, item := range payload.Data {
		if len(item.Embedding) == 0 {
			out.FailReason = "模型返回的 embedding 数据为空"
			return out
		}
	}
	if embeddingProbeTokens(payload.Usage) <= 0 {
		out.FailReason = "模型返回的响应缺少 usage"
		return out
	}
	out.OK = true
	return out
}

// probeRerankModelCall sends one minimal /v1/rerank request (two short
// documents, top_n=1) and checks the model returns non-empty results and
// readable usage. The upstream body is never surfaced.
func probeRerankModelCall(ctx context.Context, client *http.Client, baseURL, model, apiKey string, headers map[string]string) modelProbeOutcome {
	var out modelProbeOutcome
	body, err := common.Marshal(map[string]any{
		"model":     model,
		"query":     rerankProbeQuery,
		"documents": rerankProbeDocuments,
		"top_n":     1,
	})
	if err != nil {
		out.FailReason = "无法构造模型探活请求"
		return out
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost,
		capabilityProbeEndpoint(baseURL, modelProbeKindRerank), strings.NewReader(string(body)))
	if err != nil {
		out.FailReason = "上游地址格式不正确"
		return out
	}
	req.Header.Set("Authorization", "Bearer "+apiKey)
	req.Header.Set("Content-Type", "application/json")
	applyProbeHeaders(req, headers)
	start := time.Now()
	resp, err := client.Do(req)
	out.LatencyMs = time.Since(start).Milliseconds()
	if err != nil {
		if ctx.Err() != nil {
			out.FailReason = "模型探活超时"
		} else {
			out.FailReason = "模型探活失败：" + stripKey(err.Error(), apiKey)
		}
		return out
	}
	defer resp.Body.Close()
	out.StatusCode = resp.StatusCode
	if !capabilityProbeStatusOK(resp.StatusCode) {
		return capabilityProbeHTTPFailure(resp, apiKey, out)
	}
	var payload struct {
		Model   string                   `json:"model"`
		Results []capabilityRerankResult `json:"results"`
		Usage   *capabilityProbeUsage    `json:"usage"`
	}
	if err := common.DecodeJson(io.LimitReader(resp.Body, maxVerifyBodyBytes), &payload); err != nil {
		out.FailReason = "模型返回了无法解析的响应"
		return out
	}
	out.ServedModel = payload.Model
	if len(payload.Results) == 0 {
		out.FailReason = "模型返回的响应缺少 rerank 结果"
		return out
	}
	if rerankProbeTokens(payload.Usage) <= 0 {
		out.FailReason = "模型返回的响应缺少 usage"
		return out
	}
	out.OK = true
	return out
}

// imageVerifyFailReason maps a parseImageProbeData failure to the
// seller-readable wording used by the callability probe. The upstream response
// body is never included (§3.11).
func imageVerifyFailReason(fail string) string {
	switch fail {
	case "missing image data":
		return "模型返回的响应缺少图像数据"
	case "invalid base64 image data":
		return "模型返回的 b64_json 无法解码"
	case "missing url or b64_json image data":
		return "模型返回的图像数据缺少 url 或 b64_json"
	default:
		return "模型返回的图像数据无法解析"
	}
}

// probeImageModelCall sends one minimal /v1/images/generations request and
// checks the model really answers with structurally valid image payloads: a
// non-empty data array whose every entry carries a non-empty url or a
// decodable b64_json. Usage is not required (many image models report none);
// the drawing fingerprint compares it only when both sides report it. The
// request omits size/quality/response_format so an image model that does not
// accept optional parameters is not failed for a parameter it never promised.
func probeImageModelCall(ctx context.Context, client *http.Client, baseURL, model, apiKey string, headers map[string]string) modelProbeOutcome {
	var out modelProbeOutcome
	body, err := common.Marshal(map[string]any{
		"model":  model,
		"prompt": imageProbePrompt,
		"n":      1,
	})
	if err != nil {
		out.FailReason = "无法构造模型探活请求"
		return out
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost,
		capabilityProbeEndpoint(baseURL, modelProbeKindImage), strings.NewReader(string(body)))
	if err != nil {
		out.FailReason = "上游地址格式不正确"
		return out
	}
	req.Header.Set("Authorization", "Bearer "+apiKey)
	req.Header.Set("Content-Type", "application/json")
	applyProbeHeaders(req, headers)
	start := time.Now()
	resp, err := client.Do(req)
	out.LatencyMs = time.Since(start).Milliseconds()
	if err != nil {
		if ctx.Err() != nil {
			out.FailReason = "模型探活超时"
		} else {
			out.FailReason = "模型探活失败：" + stripKey(err.Error(), apiKey)
		}
		return out
	}
	defer resp.Body.Close()
	out.StatusCode = resp.StatusCode
	if !capabilityProbeStatusOK(resp.StatusCode) {
		return capabilityProbeHTTPFailure(resp, apiKey, out)
	}
	var payload struct {
		Model string                `json:"model"`
		Data  []capabilityImageData `json:"data"`
		Usage *capabilityProbeUsage `json:"usage"`
	}
	if err := common.DecodeJson(io.LimitReader(resp.Body, maxVerifyBodyBytes), &payload); err != nil {
		out.FailReason = "模型返回了无法解析的响应"
		return out
	}
	out.ServedModel = payload.Model
	if _, fail := parseImageProbeData(payload.Data); fail != "" {
		out.FailReason = imageVerifyFailReason(fail)
		return out
	}
	out.OK = true
	return out
}

// imageProbeItemShape is one image payload's comparable shape: its return form
// (url or b64) and, for b64 PNG/JPEG payloads, the parsed pixel dimensions.
type imageProbeItemShape struct {
	form   string
	width  int
	height int
}

// capabilityProbeShape is the protocol shape one embedding/rerank/image
// fingerprint probe returned alongside its usage: embedding data count and
// vector dimension, rerank result count, or image payload count/form/sizes.
// The fingerprint compares it in addition to usage tokens so a model swap
// cannot hide behind similar token counts.
type capabilityProbeShape struct {
	dataCount   int
	dimension   int
	resultCount int
	imageItems  []imageProbeItemShape
	// audioMode is "speech" (TTS) or "transcription" (ASR); audioFormat is the
	// parsed container of a speech response ("wav"/"mp3"/"ogg"/"flac"/"aac").
	audioMode   string
	audioFormat string
}

// capabilityFingerprintSide is one channel's parsed embedding/rerank
// fingerprint probe.
type capabilityFingerprintSide struct {
	inputTokens int64
	shape       capabilityProbeShape
}

// capabilityFingerprintProbe performs one embedding/rerank/image/audio
// fingerprint call against one channel and returns its input-token count plus
// protocol shape. The official and candidate sides receive the same verify
// prompt; the failure text is short English and never carries a key or
// upstream body, matching fingerprintPromptTokens' contract.
//
// The image branch is a drawing probe, not a pixel-level authenticity check:
// both channels must draw the same prompt and return structurally valid image
// payloads, and the comparison covers the response shape (payload count,
// url/b64 form, PNG/JPEG pixel dimensions for b64 payloads) plus the available
// usage token count. The audio branch is a protocol/structure probe: TTS sides
// compare the parsed audio container and non-empty payload, ASR sides compare a
// non-empty transcript JSON plus optional usage tokens. Identical pixels,
// watermarks, audio identity or model identity are never claimed from a payload.
func capabilityFingerprintProbe(ctx context.Context, client *http.Client, kind modelProbeKind,
	vendor Vendor, apiKey, upstreamModel, prompt string) (capabilityFingerprintSide, string) {
	if kind == modelProbeKindAudio {
		return audioProbeFingerprint(ctx, client, vendor, apiKey, upstreamModel, prompt)
	}
	var side capabilityFingerprintSide
	bodyMap := map[string]any{"model": upstreamModel}
	documentCount := 0
	switch kind {
	case modelProbeKindEmbedding:
		bodyMap["input"] = prompt
	case modelProbeKindRerank:
		documents := []string{prompt, "second document"}
		documentCount = len(documents)
		bodyMap["query"] = rerankProbeQuery
		bodyMap["documents"] = documents
		bodyMap["top_n"] = 1
	case modelProbeKindImage:
		bodyMap["prompt"] = prompt
		bodyMap["n"] = 1
	default:
		return side, "request could not be built"
	}
	body, err := common.Marshal(bodyMap)
	if err != nil {
		return side, "request could not be built"
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost,
		capabilityProbeEndpoint(VendorOpenAIBase(vendor), kind), strings.NewReader(string(body)))
	if err != nil {
		return side, "request could not be built"
	}
	req.Header.Set("Authorization", "Bearer "+apiKey)
	req.Header.Set("Content-Type", "application/json")
	resp, err := client.Do(req)
	if err != nil {
		// Transport errors carry method+URL but never headers, so no key leaks.
		return side, "request failed"
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 4096))
		return side, "request returned " + httpStatusMeaning(resp.StatusCode)
	}
	switch kind {
	case modelProbeKindEmbedding:
		var payload struct {
			Data  []capabilityEmbeddingData `json:"data"`
			Usage *capabilityProbeUsage     `json:"usage"`
		}
		if err := common.DecodeJson(io.LimitReader(resp.Body, maxVerifyBodyBytes), &payload); err != nil {
			return side, "missing input token usage"
		}
		if len(payload.Data) == 0 {
			return side, "missing embedding data"
		}
		for _, item := range payload.Data {
			if len(item.Embedding) == 0 {
				return side, "missing embedding data"
			}
		}
		side.inputTokens = embeddingProbeTokens(payload.Usage)
		if side.inputTokens <= 0 {
			return capabilityFingerprintSide{}, "missing input token usage"
		}
		side.shape = capabilityProbeShape{
			dataCount: len(payload.Data),
			dimension: len(payload.Data[0].Embedding),
		}
		return side, ""
	case modelProbeKindRerank:
		var payload struct {
			Results []capabilityRerankResult `json:"results"`
			Usage   *capabilityProbeUsage    `json:"usage"`
		}
		if err := common.DecodeJson(io.LimitReader(resp.Body, maxVerifyBodyBytes), &payload); err != nil {
			return side, "missing input token usage"
		}
		if len(payload.Results) == 0 {
			return side, "missing rerank results"
		}
		for _, result := range payload.Results {
			if result.Index == nil || result.RelevanceScore == nil {
				return capabilityFingerprintSide{}, "rerank result missing index or relevance_score"
			}
			if *result.Index < 0 || *result.Index >= documentCount {
				return capabilityFingerprintSide{}, "rerank result index out of range"
			}
		}
		side.inputTokens = rerankProbeTokens(payload.Usage)
		if side.inputTokens <= 0 {
			return capabilityFingerprintSide{}, "missing input token usage"
		}
		side.shape = capabilityProbeShape{resultCount: len(payload.Results)}
		return side, ""
	case modelProbeKindImage:
		var payload struct {
			Data  []capabilityImageData `json:"data"`
			Usage *capabilityProbeUsage `json:"usage"`
		}
		if err := common.DecodeJson(io.LimitReader(resp.Body, maxVerifyBodyBytes), &payload); err != nil {
			return capabilityFingerprintSide{}, "malformed image response"
		}
		items, fail := parseImageProbeData(payload.Data)
		if fail != "" {
			return capabilityFingerprintSide{}, fail
		}
		shapeItems := make([]imageProbeItemShape, 0, len(items))
		for _, item := range items {
			if item.form == "b64" && !item.hasSize {
				return capabilityFingerprintSide{}, "b64 image size could not be parsed"
			}
			shapeItems = append(shapeItems, imageProbeItemShape{
				form: item.form, width: item.width, height: item.height,
			})
		}
		// Image usage is optional: a response without usage is still a valid
		// drawing probe, and the caller compares usage only when both sides
		// report a count. 0 records "absent".
		side.inputTokens = imageProbeTokens(payload.Usage)
		side.shape = capabilityProbeShape{dataCount: len(items), imageItems: shapeItems}
		return side, ""
	default:
		return capabilityFingerprintSide{}, "request could not be built"
	}
}

// capabilityFingerprintShapeMismatch compares the protocol shape of the two
// probes: embedding data count and vector dimension, rerank result count, or
// image payload count, return form and b64 PNG/JPEG dimensions. Rerank result
// structure (index + relevance_score) is validated per side by
// capabilityFingerprintProbe; the top-1 index itself may legitimately differ
// between two healthy replicas, so only the count is compared. Image payload
// URLs may legitimately differ between CDNs, so only form and count are
// compared there.
func capabilityFingerprintShapeMismatch(kind modelProbeKind, official, candidate capabilityProbeShape) string {
	switch kind {
	case modelProbeKindEmbedding:
		if official.dataCount != candidate.dataCount {
			return fmt.Sprintf("embedding data count mismatch: official %d, candidate %d", official.dataCount, candidate.dataCount)
		}
		if official.dimension != candidate.dimension {
			return fmt.Sprintf("embedding dimension mismatch: official %d, candidate %d", official.dimension, candidate.dimension)
		}
	case modelProbeKindRerank:
		if official.resultCount != candidate.resultCount {
			return fmt.Sprintf("rerank result count mismatch: official %d, candidate %d", official.resultCount, candidate.resultCount)
		}
	case modelProbeKindImage:
		if official.dataCount != candidate.dataCount {
			return fmt.Sprintf("image data count mismatch: official %d, candidate %d", official.dataCount, candidate.dataCount)
		}
		for i := range official.imageItems {
			o, c := official.imageItems[i], candidate.imageItems[i]
			if o.form != c.form {
				return fmt.Sprintf("image return form mismatch at index %d: official %s, candidate %s", i, o.form, c.form)
			}
			if o.form == "b64" && (o.width != c.width || o.height != c.height) {
				return fmt.Sprintf("image size mismatch at index %d: official %dx%d, candidate %dx%d",
					i, o.width, o.height, c.width, c.height)
			}
		}
	case modelProbeKindAudio:
		// Audio probes are comparable only when both channels answered with the
		// same protocol: speech (TTS) vs transcription (ASR), and speech
		// responses must use the same parsed audio container. Transcription
		// responses are already required to carry non-empty JSON text by the
		// probe; for speech the format is the structural comparison.
		if official.audioMode != candidate.audioMode {
			return fmt.Sprintf("audio probe mode mismatch: official %s, candidate %s", official.audioMode, candidate.audioMode)
		}
		if official.audioMode == string(audioProbeModeSpeech) && official.audioFormat != candidate.audioFormat {
			return fmt.Sprintf("audio format mismatch: official %s, candidate %s", official.audioFormat, candidate.audioFormat)
		}
	}
	return ""
}

// compareCapabilityFingerprint compares the official and candidate
// embedding/rerank/image/audio probes: usage tokens must stay within the
// existing chat tolerance (5% relative or <=3 tokens, with the official count
// at least fingerprintMinPromptTokens for tokenizer-sensitive probes) and the
// protocol shape must match. It reuses FingerprintResult so Passed() stays the
// single fail-closed verdict: an incomplete call is Checked=false; a completed
// token or shape mismatch is Checked=true with WithinTolerance=false.
//
// Embedding and rerank always require input usage. Image and audio usage is
// optional ("如返回"): when both channels report a count it is compared with the
// same tolerance; when only one reports it the comparison is incomplete (fail
// closed); when neither reports it the shape comparison alone decides. Audio
// drops the minimum-prompt-token gate because the ASR fixture is fixed (not a
// tokenizer-sensitive text sample) and speech responses carry no body usage.
func compareCapabilityFingerprint(ctx context.Context, client *http.Client, kind modelProbeKind,
	official Vendor, officialKey, officialUpstreamModel string,
	candidate Vendor, candidateKey, candidateUpstreamModel, prompt string) FingerprintResult {
	var res FingerprintResult
	if fingerprintHTTPClient != nil {
		client = fingerprintHTTPClient
	}
	if client == nil {
		res.FailReason = "no http client injected for fingerprint comparison"
		return res
	}
	officialSide, fail := capabilityFingerprintProbe(ctx, client, kind, official, officialKey, officialUpstreamModel, prompt)
	if fail != "" {
		res.FailReason = fingerprintFailReason("official", fail)
		return res
	}
	candidateSide, fail := capabilityFingerprintProbe(ctx, client, kind, candidate, candidateKey, candidateUpstreamModel, prompt)
	if fail != "" {
		res.FailReason = fingerprintFailReason("candidate", fail)
		return res
	}
	officialTokens, candidateTokens := officialSide.inputTokens, candidateSide.inputTokens
	hasOfficial, hasCandidate := officialTokens > 0, candidateTokens > 0
	if kind == modelProbeKindImage || kind == modelProbeKindAudio {
		if hasOfficial != hasCandidate {
			// Usage was reported by one side only: the token comparison could
			// not run, so the capability probe stays incomplete (fail closed).
			res.FailReason = "usage tokens present on only one side"
			return res
		}
		if !hasOfficial {
			// Neither side reports usage: the shape is the whole comparison.
			shapeMismatch := capabilityFingerprintShapeMismatch(kind, officialSide.shape, candidateSide.shape)
			res.Checked = true
			res.Comparable = true
			res.WithinTolerance = shapeMismatch == ""
			if shapeMismatch != "" {
				res.FailReason = shapeMismatch
			}
			return res
		}
	} else if !hasOfficial || !hasCandidate {
		res.FailReason = "missing input token usage"
		return res
	}
	res.PromptTokensOfficial = officialTokens
	res.PromptTokensCandidate = candidateTokens
	if kind != modelProbeKindAudio && officialTokens < fingerprintMinPromptTokens {
		res.FailReason = "prompt too short to compare"
		return res
	}
	ratio := float64(candidateTokens) / float64(officialTokens)
	diff := officialTokens - candidateTokens
	if diff < 0 {
		diff = -diff
	}
	res.Ratio = math.Round(ratio*10000) / 10000
	res.Checked = true
	res.Comparable = true
	tokenTolerance := math.Abs(ratio-1) <= fingerprintTolerance+1e-9 || diff <= fingerprintAbsoluteTolerance
	shapeMismatch := capabilityFingerprintShapeMismatch(kind, officialSide.shape, candidateSide.shape)
	res.WithinTolerance = tokenTolerance && shapeMismatch == ""
	switch {
	case !tokenTolerance && shapeMismatch != "":
		res.FailReason = "prompt token mismatch; " + shapeMismatch
	case !tokenTolerance:
		res.FailReason = "prompt token mismatch"
	case shapeMismatch != "":
		res.FailReason = shapeMismatch
	}
	return res
}

// fingerprintListingModelForListing resolves one listing model to its standard
// pool row and origin vendor, then compares the official channel with the
// candidate using the probe protocol selected by the model's capabilities.
// Chat keeps the existing chat/completions tokenizer comparison (including
// WorkBuddy's streamed candidate); embedding/rerank use the input-only
// comparison; image uses the drawing probe (payload shape + optional usage);
// audio compares the speech format/response or the transcription structure and
// optional usage tokens. Every unresolved step and incomplete comparison
// returns Checked=false with a short reason, so callers stay fail-closed.
func fingerprintListingModelForListing(ctx context.Context, client *http.Client, db *gorm.DB, listing *Listing,
	platformModel, candidateUpstreamModel string, candidate Vendor, candidateKey string) FingerprintModelResult {
	fr := FingerprintModelResult{Model: platformModel, UpstreamModel: candidateUpstreamModel}
	kind, model, fail := resolveListingProbeKind(db, platformModel)
	if fail != "" {
		if model.Name == "" {
			fr.FailReason = "model is not in the platform pool; no official reference"
		} else {
			fr.FailReason = fail
		}
		return fr
	}
	officialKey, hasKey := PlatformKeyForVendor(model.OriginVendor)
	if !hasKey {
		fr.FailReason = "no platform key for origin vendor " + model.OriginVendor
		return fr
	}
	officialVendor, foundVendor := lookupVendorForDB(db, model.OriginVendor)
	if !foundVendor {
		fr.FailReason = "origin vendor " + model.OriginVendor + " is not whitelisted"
		return fr
	}
	officialUpstream := model.Name
	if cm, foundCM := ChannelModelFor(db, model.OriginVendor, model.Name); foundCM {
		officialUpstream = cm.UpstreamModel
	}
	prompt := model.VerifyPrompt
	if strings.TrimSpace(prompt) == "" {
		prompt = defaultFingerprintPrompt
	}
	var fp FingerprintResult
	switch {
	case kind == modelProbeKindChat:
		fp = compareFingerprintForListing(ctx, client, officialVendor, officialKey, officialUpstream,
			candidate, listing, candidateKey, candidateUpstreamModel, prompt)
	case wbCredentialOf(listing) != nil:
		fp.FailReason = "WorkBuddy channel does not support embedding/rerank/image/audio probing"
	default:
		fp = compareCapabilityFingerprint(ctx, client, kind, officialVendor, officialKey, officialUpstream,
			candidate, candidateKey, candidateUpstreamModel, prompt)
	}
	fr.Checked = fp.Checked
	fr.Matched = fp.Passed()
	fr.Ratio = fp.Ratio
	fr.FailReason = fp.FailReason
	return fr
}

// VerifyLimiter is the §3.5 independent budget for verification and patrol
// traffic: a concurrency semaphore plus a token bucket, so probes never
// consume the buyer-facing concurrency/RPM of any listing. go.mod has no
// golang.org/x/time dependency and new ones are not allowed, so the bucket
// is hand-rolled here: tokens refill at perMinute/60 per second up to a
// perMinute burst, and reservations may drive the balance negative — a
// cancelled wait still spends its reservation, which is the conservative
// direction for a rate limiter.
type VerifyLimiter struct {
	sem chan struct{} // concurrency slots, capacity maxConcurrent

	mu       sync.Mutex
	tokens   float64
	capacity float64
	perSec   float64
	last     time.Time
}

// NewVerifyLimiter builds a limiter allowing maxConcurrent in-flight
// verifications and perMinute starts per minute. Values below 1 clamp to 1.
func NewVerifyLimiter(maxConcurrent, perMinute int) *VerifyLimiter {
	maxConcurrent = max(maxConcurrent, 1)
	perMinute = max(perMinute, 1)
	return &VerifyLimiter{
		sem:      make(chan struct{}, maxConcurrent),
		tokens:   float64(perMinute),
		capacity: float64(perMinute),
		perSec:   float64(perMinute) / 60,
		last:     time.Now(),
	}
}

// Acquire blocks until both a rate token and a concurrency slot are
// available, or ctx is done (returning ctx.Err()). The rate token is reserved
// before the semaphore wait: a token spent while queued behind a busy
// semaphore is simply conservative limiting.
func (l *VerifyLimiter) Acquire(ctx context.Context) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	if wait := l.reserveToken(); wait > 0 {
		timer := time.NewTimer(wait)
		select {
		case <-ctx.Done():
			timer.Stop()
			return ctx.Err()
		case <-timer.C:
		}
	}
	select {
	case l.sem <- struct{}{}:
		return nil
	case <-ctx.Done():
		return ctx.Err()
	}
}

// reserveToken refills the bucket by elapsed wall time, spends one token and
// returns how long the caller must wait for the balance to cover the spend.
func (l *VerifyLimiter) reserveToken() time.Duration {
	l.mu.Lock()
	defer l.mu.Unlock()
	now := time.Now()
	l.tokens = min(l.capacity, l.tokens+now.Sub(l.last).Seconds()*l.perSec)
	l.last = now
	l.tokens--
	if l.tokens >= 0 {
		return 0
	}
	return time.Duration(-l.tokens / l.perSec * float64(time.Second))
}

// Release returns one concurrency slot. Releasing without a matching Acquire
// is a caller bug and panics.
func (l *VerifyLimiter) Release() {
	select {
	case <-l.sem:
	default:
		panic("marketplace: VerifyLimiter.Release without Acquire")
	}
}

// VerifyListing verifies one draft listing end to end: load → StartVerification
// (draft→verifying) → decrypt the stored key → pass the independent
// VerifyLimiter → VerifyListingKey against the whitelisted vendor → record an
// mp_probes row (type "verify") → on success PassVerification (→canary), on
// failure roll back to draft. The http.Client is injected exactly as for
// VerifyListingKey (EgressHTTPClient in production, httptest in tests).
//
// A failed verification is a result, not an error: it returns res.OK=false
// with a nil error and FailReason set. A missing listing yields
// ErrListingNotFound, a non-draft listing ErrInvalidTransition.
func VerifyListing(ctx context.Context, db *gorm.DB, client *http.Client, limiter *VerifyLimiter, listingID int64) (VerifyResult, error) {
	listing, err := GetListing(db, listingID)
	if err != nil {
		return VerifyResult{}, err
	}
	if listing.Status != ListingDraft {
		return VerifyResult{}, fmt.Errorf("%w: %s -> verifying", ErrInvalidTransition, listing.Status)
	}
	vendor, ok := lookupVendorForDB(db, listing.Vendor)
	if !ok {
		return VerifyResult{}, fmt.Errorf("%w: %q", ErrVendorNotWhitelisted, listing.Vendor)
	}
	// Resolve every selected model to its upstream name before touching the
	// key: a listing whose mapping is incomplete must never pass verification.
	upstreamByModel := make(map[string]string, len(listing.Models))
	for _, m := range listing.Models {
		upstreamByModel[m] = ListingUpstreamModel(db, listing.ID, listing.Vendor, m)
	}
	if err := StartVerification(db, listingID); err != nil {
		return VerifyResult{}, err
	}

	apiKey, err := decryptListingKeyForUse(db, &listing)
	if err != nil {
		// Nothing was probed; roll the status back before reporting.
		return VerifyResult{}, errors.Join(err, revertVerificationToDraft(db, listingID))
	}
	if err := limiter.Acquire(ctx); err != nil {
		return VerifyResult{}, errors.Join(err, revertVerificationToDraft(db, listingID))
	}
	// Seller-defined upstreams mount /models either at the base or under /v1;
	// detect the answering form once and pin it (base + strip flag) so both
	// this verification and the relay dial the same path.
	if isCustomChannelSlug(listing.Vendor) {
		vendor, err = normalizeCustomChannel(ctx, client, db, &listing, vendor, apiKey)
		if err != nil {
			return VerifyResult{}, errors.Join(err, revertVerificationToDraft(db, listingID))
		}
	}
	// The key check itself (models + balance) runs without its single paid
	// probe; every selected model gets its own real capability probe below
	// (chat max_tokens=1, embedding, rerank or image generation).
	// WorkBuddy's plugin API has no /models endpoint: the per-model streamed
	// probes below are the entire callability check.
	var res VerifyResult
	if wbCredentialOf(&listing) != nil {
		res.KeyValid = true
	} else {
		res = VerifyListingKeyWithModel(ctx, client, vendor, apiKey, "")
	}
	base := VendorOpenAIBase(vendor)

	// Listing presence in /models is not callability: Bailian and Volcengine
	// can list a model that the account has not activated (Volcengine also
	// needs an inference endpoint). Probe each selected model individually so
	// a seller cannot list models that always fail for buyers.
	var passed []string
	for _, m := range listing.Models {
		mr := ModelVerifyResult{Model: m, UpstreamModel: upstreamByModel[m]}
		switch {
		case !res.KeyValid && strings.Contains(res.FailReason, "key rejected"):
			mr.FailReason = "Key 未通过身份认证"
		case len(res.Models) > 0 && !keyExposesModel(res.Models, upstreamByModel[m]):
			mr.FailReason = "该模型不在这个 Key 的可用模型列表中"
		default:
			out, kind := probeModelByCapability(ctx, client, db, &listing, base, m, upstreamByModel[m], apiKey)
			mr.OK, mr.PromptCacheSupport, mr.LatencyMs, mr.FailReason =
				out.OK, out.PromptCache, out.LatencyMs, out.FailReason
			mr.AudioMode = out.AudioMode
			// Certify identity for chat, not just callability: the upstream
			// must echo the model id the listing claims. Embedding/rerank/
			// image/audio responses are certified by their protocol shape (and
			// may omit the echoed model), so the chat-only echo rule is
			// unchanged.
			if mr.OK && kind == modelProbeKindChat && !sameAdvertisedModel(upstreamByModel[m], out.ServedModel) {
				mr.OK = false
				mr.FailReason = "上游返回的模型与声明不一致"
			}
			if !mr.OK && strings.Contains(mr.FailReason, "404") && isCustomChannelSlug(listing.Vendor) {
				altBase := strings.TrimSuffix(base, "/") + "/v1"
				alt, _ := probeModelByCapability(ctx, client, db, &listing, altBase, m, upstreamByModel[m], apiKey)
				if alt.OK && (kind != modelProbeKindChat || sameAdvertisedModel(upstreamByModel[m], alt.ServedModel)) {
					mr.OK = true
					mr.PromptCacheSupport = alt.PromptCache
					mr.LatencyMs = alt.LatencyMs
					mr.AudioMode = alt.AudioMode
					mr.FailReason = ""
					base = altBase
					_, _ = pinCustomVendor(db, &listing, vendor, altBase)
				}
			}
		}
		if mr.OK {
			passed = append(passed, m)
			if mr.PromptCacheSupport {
				res.PromptCacheSupport = true
			}
		}
		res.ModelResults = append(res.ModelResults, mr)
	}

	if len(passed) > 0 {
		res.KeyValid = true
		res.FailReason = ""
		for _, mr := range res.ModelResults {
			if mr.OK && mr.LatencyMs > 0 {
				res.LatencyMs = mr.LatencyMs
				break
			}
		}
		// Only the callable models go live; the rest stay visible to the
		// seller in ModelResults with their individual reason.
		if err := setListingModelsForVerification(db, listingID, passed); err != nil {
			return res, errors.Join(err, revertVerificationToDraft(db, listingID))
		}
		listing.Models = passed
	}
	res.OK = res.KeyValid && len(passed) > 0
	if !res.OK && res.FailReason == "" {
		var failures []string
		for _, mr := range res.ModelResults {
			if !mr.OK && mr.FailReason != "" {
				failures = append(failures, mr.Model+"："+mr.FailReason)
			}
		}
		if len(failures) > 0 {
			res.FailReason = "选中的模型都无法调用：" + strings.Join(failures, "；")
		}
	}

	// Fingerprint comparison (fail-closed). Every model that survived the
	// callability probe must also match the platform's official endpoint: a
	// model is certified only when BOTH checks pass. Chat/embedding/rerank
	// compare usage tokens (and protocol shape for the input-only/image
	// protocols); the image probe is a drawing-shape comparison and never
	// claims pixel-level identity. A comparison that cannot run — no official
	// platform key for the origin vendor, an official transport/status
	// failure, missing required usage, a prompt too short to judge — is a
	// verification failure, not an implicit pass.
	//
	// MP_PLATFORM_KEYS unset means the deployment holds no platform credential
	// at all: fingerprinting is disabled as a whole and the attempt is
	// recorded as not configured. Once any platform key exists, every listed
	// model is required to compare successfully (a missing key for one origin
	// vendor fails that model).
	fingerprintConfigured := PlatformFingerprintConfigured()
	var fingerprintFailures []string
	if res.OK {
		for _, m := range listing.Models {
			fr := FingerprintModelResult{Model: m, UpstreamModel: upstreamByModel[m]}
			if fingerprintConfigured {
				fr = fingerprintListingModelForListing(ctx, client, db, &listing, m, upstreamByModel[m], vendor, apiKey)
			} else {
				fr.FailReason = "platform fingerprint keys are not configured"
			}
			if fingerprintConfigured && (!fr.Checked || !fr.Matched) {
				reason := fr.FailReason
				if reason == "" {
					reason = "fingerprint mismatch"
				}
				fingerprintFailures = append(fingerprintFailures, m+"："+reason)
			}
			res.Fingerprints = append(res.Fingerprints, fr)
		}
	}
	if len(fingerprintFailures) > 0 {
		res.OK = false
		res.FailReason = "fingerprint verification failed: " + strings.Join(fingerprintFailures, "；")
	}

	// Record the probe (§4.2): the JSON detail summarizes the check and
	// never contains the key (§2.3).
	detailMap := map[string]any{
		"key_valid":            res.KeyValid,
		"models":               len(res.Models),
		"has_balance":          res.BalanceMicro != nil,
		"prompt_cache":         res.PromptCacheSupport,
		"fail_reason":          res.FailReason,
		"model_results":        res.ModelResults,
		"listed_models":        listing.Models,
		"fingerprint_required": fingerprintConfigured,
	}
	if len(res.Fingerprints) > 0 {
		fingerprintChecked := true
		fingerprintOK := true
		for _, fr := range res.Fingerprints {
			fingerprintChecked = fingerprintChecked && fr.Checked
			fingerprintOK = fingerprintOK && fr.Matched
		}
		detailMap["fingerprints"] = res.Fingerprints
		detailMap["fingerprint_checked"] = fingerprintChecked
		if fingerprintChecked {
			detailMap["fingerprint_ok"] = fingerprintOK
		}
		if len(fingerprintFailures) > 0 {
			detailMap["fingerprint_reason"] = strings.Join(fingerprintFailures, "；")
		}
	}
	detail, err := common.Marshal(detailMap)
	if err != nil {
		detail = []byte("{}")
	}
	probe := Probe{
		ListingID: listingID,
		Type:      ProbeTypeVerify,
		OK:        res.OK,
		LatencyMs: res.LatencyMs,
		Detail:    string(detail),
	}
	if err := db.Create(&probe).Error; err != nil {
		return res, fmt.Errorf("marketplace: record verify probe: %w", err)
	}

	if res.OK {
		if err := PassVerification(db, listingID); err != nil {
			return res, err
		}
		return res, nil
	}
	if err := revertVerificationToDraft(db, listingID); err != nil {
		return res, err
	}
	return res, nil
}

// keyExposesModel reports whether the vendor's /models list contains the
// upstream id. Only a snapshot date suffix is accepted: "glm-5" must not match
// "glm-5.3" (a different model), nor "glm-5-flash"/"glm-5@beta" (different
// variants). Vendors append -YYYYMMDD (e.g. -20251001), occasionally -YYMMDD,
// when reintroducing a dated snapshot.
func keyExposesModel(available []string, upstream string) bool {
	upstream = strings.ToLower(strings.TrimSpace(upstream))
	if upstream == "" {
		return false
	}
	for _, name := range available {
		got := strings.ToLower(strings.TrimSpace(name))
		if got == upstream {
			return true
		}
		suffix, found := strings.CutPrefix(got, upstream+"-")
		if found && isDateSuffix(suffix) {
			return true
		}
	}
	return false
}

// isDateSuffix reports whether s is a bare 6- or 8-digit date snapshot suffix.
func isDateSuffix(s string) bool {
	if len(s) != 6 && len(s) != 8 {
		return false
	}
	for _, r := range s {
		if r < '0' || r > '9' {
			return false
		}
	}
	return true
}

// setListingModelsForVerification narrows a verifying listing to the models
// that passed their real probe. The status guard keeps a concurrent transition
// from being overwritten.
func setListingModelsForVerification(db *gorm.DB, id int64, models []string) error {
	// A raw column update bypasses the serializer:json tag, and binding the
	// []string itself makes GORM expand a multi-element slice into an invalid
	// row value. Encode the JSON array here and bind the string.
	encoded, err := common.Marshal(models)
	if err != nil {
		return err
	}
	res := db.Model(&Listing{}).
		Where("id = ? AND status = ?", id, ListingVerifying).
		Update("models", string(encoded))
	if res.Error != nil {
		return res.Error
	}
	if res.RowsAffected != 1 {
		return fmt.Errorf("%w: verifying -> verifying (models)", ErrInvalidTransition)
	}
	// P3b: the narrowed model list is authoritative; mirror it (disabling the
	// dropped shadow rows) without ever failing verification on a mirror error.
	mirrorListingUpdateLogged(db, id)
	return nil
}

// revertVerificationToDraft is the verification-failure rollback edge of the
// §3.5 state machine: verifying → draft. listing.go deliberately exposes no
// named transition for it (a listing leaves verifying only via
// PassVerification or BanListing), so the edge lives here as a conditional
// UPDATE inside a transaction: exactly one affected row, or a concurrent
// transition won and the revert reports ErrInvalidTransition instead of
// clobbering the newer state.
func revertVerificationToDraft(db *gorm.DB, id int64) error {
	err := db.Transaction(func(tx *gorm.DB) error {
		res := tx.Model(&Listing{}).
			Where("id = ? AND status = ?", id, ListingVerifying).
			Update("status", ListingDraft)
		if res.Error != nil {
			return res.Error
		}
		if res.RowsAffected != 1 {
			return fmt.Errorf("%w: verifying -> draft", ErrInvalidTransition)
		}
		return nil
	})
	if err != nil {
		return err
	}
	mirrorListingUpdateLogged(db, id)
	return nil
}
