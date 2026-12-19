package marketplace

// record.go — 结算接市场流水 (§3.7/§3.8/§3.9): SettleRelay prices the actual
// usage through the single Quote function at the original freeze instant,
// writes the one mp_requests row and the idempotent mp_ledger entries, and
// returns the 微元 amount the upstream seam settles into the BillingSession.
// FailRelay writes the all-failed record (§3.7 全部失败 ¥0) and releases the
// concurrency slot.

import (
	"errors"
	"fmt"
	"time"

	"github.com/gin-gonic/gin"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/model"
	relaycommon "github.com/QuantumNous/new-api/relay/common"
	relayconstant "github.com/QuantumNous/new-api/relay/constant"
	"github.com/QuantumNous/new-api/relaykit/dto"
	"github.com/QuantumNous/new-api/relaykit/types"
)

// marketplaceUsage is the normalized token breakdown of one upstream
// response, mapped onto the §3.2 price-book dimensions.
type marketplaceUsage struct {
	inputTokens  int64
	outputTokens int64
	cacheRead    int64
	cacheWrite   int64
	estimated    bool // upstream returned no usage; tokens estimated (§3.7)
}

// extractMarketplaceUsage normalizes the relay-layer usage onto the
// marketplace price dimensions: cache reads and writes price separately, so
// the plain-input count is the remainder (§3.2); reasoning tokens bill at the
// output price — OpenAI-style completion_tokens already include them, so they
// are only substituted when completion is 0 and reasoning was reported
// standalone. A nil usage means the upstream returned none (truncated stream,
// empty response): the prompt is estimated from the pre-freeze estimate and
// the output is 0, which the caller treats as a failed request (§3.7).
//
// The usage semantics decide which extractor runs, not the buyer's endpoint:
// a converted response keeps its upstream protocol's totals (the relay carries
// a BillingUsage sidecar that service.effectiveBillingUsage canonicalizes
// before settlement), so a /v1/chat/completions request answered by a Claude
// upstream is read with Anthropic semantics. Embeddings and rerank are the
// exception: they are input-only endpoints, so their usage is always read as
// prompt/input tokens with no output dimension, and an upstream response that
// reports no tokens at all falls back to the pre-freeze input estimate (§3.7).
func extractMarketplaceUsage(info *relaycommon.RelayInfo, usage *dto.Usage, kind relayconstant.EndpointKind) marketplaceUsage {
	if usage == nil {
		return estimatedMarketplaceInput(info)
	}
	switch kind {
	case relayconstant.EndpointOpenAIEmbeddings:
		return extractEmbeddingMarketplaceUsage(info, usage)
	case relayconstant.EndpointOpenAIRerank:
		return extractRerankMarketplaceUsage(info, usage)
	// MP-HOOK: image generation/editing is per-call billed; the token counts
	// reported by the Images API are recorded for display only and never enter
	// the per-call Quote.
	case relayconstant.EndpointOpenAIImageGeneration, relayconstant.EndpointOpenAIImageEdit:
		return extractImageMarketplaceUsage(usage)
	// MP-HOOK: audio speech/transcription/translation is per-call billed; the
	// audio token usage the upstream reports is recorded for display only and
	// never enters the per-call Quote.
	case relayconstant.EndpointOpenAIAudioSpeech,
		relayconstant.EndpointOpenAIAudioTranscription,
		relayconstant.EndpointOpenAIAudioTranslation:
		return extractAudioMarketplaceUsage(usage)
	// MP-HOOK: Gemini generateContent is relayed through the OpenAI-compatible
	// chat endpoint, so the usage reaching settlement is canonical chat usage
	// (prompt/completion totals with optional cache details); it bills the
	// chat input/output dimensions, not the input-only embedding rules.
	case relayconstant.EndpointGeminiGenerateContent:
		return extractChatMarketplaceUsage(usage)
	}
	switch marketplaceUsageSemantic(info, usage, kind) {
	case dto.BillingUsageSemanticAnthropic:
		return extractAnthropicMarketplaceUsage(usage)
	default:
		if kind == relayconstant.EndpointOpenAIResponses {
			return extractResponsesMarketplaceUsage(usage)
		}
		return extractChatMarketplaceUsage(usage)
	}
}

// extractImageMarketplaceUsage records the image tokens the upstream reported
// (input/output totals only; per-call billing ignores cache splits) as display
// data. A response with no usage reports zero tokens and is not marked
// estimated: the pre-freeze never estimated image tokens.
func extractImageMarketplaceUsage(usage *dto.Usage) marketplaceUsage {
	if usage == nil {
		return marketplaceUsage{}
	}
	input := int64(usage.PromptTokens)
	if input == 0 {
		input = int64(usage.InputTokens)
	}
	return marketplaceUsage{
		inputTokens:  max(input, 0),
		outputTokens: usageOutputTokens(usage),
	}
}

// extractAudioMarketplaceUsage records the audio tokens the upstream reported
// (input/output totals only; per-call billing ignores them) as display data.
// A response with no usage reports zero tokens and is not marked estimated:
// the pre-freeze never estimated audio tokens.
func extractAudioMarketplaceUsage(usage *dto.Usage) marketplaceUsage {
	if usage == nil {
		return marketplaceUsage{}
	}
	input := int64(usage.PromptTokens)
	if input == 0 {
		input = int64(usage.InputTokens)
	}
	return marketplaceUsage{
		inputTokens:  max(input, 0),
		outputTokens: usageOutputTokens(usage),
	}
}

// estimatedMarketplaceInput is the §3.7 fallback when the upstream returned no
// billable usage: the pre-freeze input estimate, marked as estimated.
func estimatedMarketplaceInput(info *relaycommon.RelayInfo) marketplaceUsage {
	estimated := int64(0)
	if info != nil {
		estimated = int64(info.GetEstimatePromptTokens())
	}
	return marketplaceUsage{inputTokens: max(estimated, 0), estimated: true}
}

// extractEmbeddingMarketplaceUsage reads an embeddings response. Embeddings
// bill input tokens only: prompt_tokens is the prompt total (total_tokens and
// input_tokens are fallbacks for providers that omit it), and there is no
// generated-output dimension even if an upstream reports one.
func extractEmbeddingMarketplaceUsage(info *relaycommon.RelayInfo, usage *dto.Usage) marketplaceUsage {
	input := int64(usage.PromptTokens)
	if input <= 0 {
		input = int64(usage.TotalTokens)
	}
	if input <= 0 {
		input = int64(usage.InputTokens)
	}
	if input <= 0 {
		return estimatedMarketplaceInput(info)
	}
	u := marketplaceUsage{inputTokens: input}
	// The OpenAI adaptor substitutes the pre-freeze prompt estimate when an
	// embeddings response has no usage and tags the snapshot estimated; keep
	// that fact on the marketplace record (§3.7).
	if usage.BillingUsage != nil && usage.BillingUsage.Estimated {
		u.estimated = true
	}
	return u
}

// extractRerankMarketplaceUsage reads a rerank response. Rerank bills the
// tokens consumed by the query and documents, with no generated output:
// total_tokens is the reported total (Jina/Cohere style), prompt_tokens is the
// fallback for OpenAI-compatible rerankers that report it directly, and
// input_tokens covers converted usage. total_tokens wins so a provider that
// reports both is billed the total it actually consumed.
func extractRerankMarketplaceUsage(info *relaycommon.RelayInfo, usage *dto.Usage) marketplaceUsage {
	input := int64(usage.TotalTokens)
	if input <= 0 {
		input = int64(usage.PromptTokens)
	}
	if input <= 0 {
		input = int64(usage.InputTokens)
	}
	if input <= 0 {
		return estimatedMarketplaceInput(info)
	}
	u := marketplaceUsage{inputTokens: input}
	// The rerank handler substitutes the pre-freeze input estimate when a
	// marketplace response carries no usage and tags the snapshot estimated;
	// keep that fact on the marketplace record (§3.7).
	if usage.BillingUsage != nil && usage.BillingUsage.Estimated {
		u.estimated = true
	}
	return u
}

// marketplaceUsageSemantic picks the token semantics of a usage snapshot.
// Anthropic reports input_tokens EXCLUDING cache_read and cache_creation (H4),
// while the OpenAI protocols report prompt/input totals that INCLUDE them.
// The recorded semantic wins, then the final upstream format (which tracks a
// conversion); the buyer's endpoint is only the fallback when neither is
// recorded.
func marketplaceUsageSemantic(info *relaycommon.RelayInfo, usage *dto.Usage, kind relayconstant.EndpointKind) string {
	if usage != nil {
		if usage.UsageSemantic != "" {
			return usage.UsageSemantic
		}
		if usage.BillingUsage != nil && usage.BillingUsage.Semantic != "" {
			return usage.BillingUsage.Semantic
		}
	}
	if info != nil && info.GetFinalRequestRelayFormat() == types.RelayFormatClaude {
		return dto.BillingUsageSemanticAnthropic
	}
	if kind == relayconstant.EndpointAnthropicMessages {
		return dto.BillingUsageSemanticAnthropic
	}
	return dto.BillingUsageSemanticOpenAI
}

// extractChatMarketplaceUsage reads Chat Completions usage: prompt_tokens and
// completion_tokens are inclusive totals, so cached_tokens (or DeepSeek's
// native prompt_cache_hit_tokens) and the cache-write count are split out of
// the plain-input remainder (§3.2).
func extractChatMarketplaceUsage(usage *dto.Usage) marketplaceUsage {
	cacheRead := usageCacheRead(usage)
	cacheWrite := usageCacheWrite(usage)
	input := int64(usage.PromptTokens)
	if input == 0 {
		// A converted usage may only carry the Responses-style total.
		input = int64(usage.InputTokens)
	}
	input = max(input-cacheRead-cacheWrite, 0)
	return marketplaceUsage{
		inputTokens:  input,
		outputTokens: usageOutputTokens(usage),
		cacheRead:    cacheRead,
		cacheWrite:   cacheWrite,
	}
}

// extractResponsesMarketplaceUsage reads OpenAI Responses usage: input_tokens
// and output_tokens are the totals, with cached tokens reported under
// input_tokens_details.cached_tokens. output_tokens already includes reasoning
// and generated tool arguments, so it is billed as-is.
func extractResponsesMarketplaceUsage(usage *dto.Usage) marketplaceUsage {
	cacheRead := usageCacheRead(usage)
	cacheWrite := usageCacheWrite(usage)
	input := int64(usage.InputTokens)
	if input == 0 {
		input = int64(usage.PromptTokens)
	}
	input = max(input-cacheRead-cacheWrite, 0)
	return marketplaceUsage{
		inputTokens:  input,
		outputTokens: usageOutputTokens(usage),
		cacheRead:    cacheRead,
		cacheWrite:   cacheWrite,
	}
}

// extractAnthropicMarketplaceUsage reads Anthropic Messages usage, where
// input_tokens excludes cache reads and writes and output_tokens is the whole
// output. The relay merges message_start (input_tokens, cache_read_input_tokens,
// cache_creation_input_tokens) and message_delta (output_tokens) into one
// usage before settlement, so both halves are present here.
func extractAnthropicMarketplaceUsage(usage *dto.Usage) marketplaceUsage {
	cacheRead := usageCacheRead(usage)
	cacheWrite := usageCacheWrite(usage)
	input := int64(usage.PromptTokens)
	if input == 0 && cacheRead == 0 && cacheWrite == 0 {
		// Legacy/unwrapped usage that only carries the inclusive total.
		input = int64(usage.InputTokens)
	}
	return marketplaceUsage{
		inputTokens:  max(input, 0),
		outputTokens: usageOutputTokens(usage),
		cacheRead:    cacheRead,
		cacheWrite:   cacheWrite,
	}
}

// usageCacheRead normalizes the cache-read count across protocols:
// prompt_tokens_details.cached_tokens (Chat), input_tokens_details.cached_tokens
// (Responses), and DeepSeek's native prompt_cache_hit_tokens.
func usageCacheRead(usage *dto.Usage) int64 {
	cached := usage.PromptTokensDetails.CachedTokens
	if cached == 0 && usage.InputTokensDetails != nil {
		cached = usage.InputTokensDetails.CachedTokens
	}
	if cached == 0 {
		cached = usage.PromptCacheHitTokens
	}
	return max(int64(cached), 0)
}

// usageCacheWrite normalizes the cache-write count: Claude reports it as
// cache_creation_input_tokens, OpenAI as cache_write_tokens /
// cached_creation_tokens. CacheCreationTokensTotal picks one encoding, so the
// same tokens are never counted twice.
func usageCacheWrite(usage *dto.Usage) int64 {
	total := usage.PromptTokensDetails.CacheCreationTokensTotal()
	if total == 0 && usage.InputTokensDetails != nil {
		total = usage.InputTokensDetails.CacheCreationTokensTotal()
	}
	return int64(total)
}

// usageOutputTokens normalizes the generated-output count: completion_tokens
// (Chat) or output_tokens (Responses/Messages). Reasoning tokens were already
// folded into the inclusive total by the protocol adaptors; they are only
// substituted when the total is missing and reasoning was reported standalone.
func usageOutputTokens(usage *dto.Usage) int64 {
	output := int64(usage.CompletionTokens)
	if output == 0 {
		output = int64(usage.OutputTokens)
	}
	if output == 0 {
		output = int64(usage.CompletionTokenDetails.ReasoningTokens)
	}
	return max(output, 0)
}

// zeroOutputFails applies §3.7's free-failure rule to an endpoint. Every v1
// text endpoint bills generated output: Chat, Messages and Gemini (through its
// OpenAI chat conversion) report completion_tokens/output_tokens, and Responses
// reports output_tokens (which additionally includes reasoning and generated
// tool arguments). A zero output therefore always means the buyer received
// nothing billable, for all four.
//
// Embeddings and rerank are input-only: they never report output tokens, so a
// zero output is normal and must not fail them. They fail when the upstream
// returned no usage at all, or when no billable input exists — an all-zero
// usage is replaced by the pre-freeze estimate in extraction, leaving only a
// zero estimate as the "nothing delivered" failure.
func zeroOutputFails(kind relayconstant.EndpointKind, usage *dto.Usage, u marketplaceUsage) bool {
	if u.outputTokens > 0 {
		return false
	}
	switch kind {
	case relayconstant.EndpointOpenAIChat,
		relayconstant.EndpointOpenAIResponses,
		relayconstant.EndpointAnthropicMessages,
		relayconstant.EndpointGeminiGenerateContent:
		return true
	case relayconstant.EndpointOpenAIEmbeddings,
		relayconstant.EndpointOpenAIRerank:
		return usage == nil || u.inputTokens <= 0
	// Per-call images do not bill token output: a zero-output-token rule would
	// fail every image response that reports no usage. Empty image payloads are
	// detected separately from the delivered image count.
	case relayconstant.EndpointOpenAIImageGeneration,
		relayconstant.EndpointOpenAIImageEdit:
		return false
	// Per-call audio also does not bill token output: a zero-output-token rule
	// would fail every speech/transcription response that reports no usage.
	// Empty audio responses are detected separately from the audio handler's
	// observation (ObserveAudioResponse).
	case relayconstant.EndpointOpenAIAudioSpeech,
		relayconstant.EndpointOpenAIAudioTranscription,
		relayconstant.EndpointOpenAIAudioTranslation:
		return false
	default:
		// "" is the legacy /v1/completions path, billed like chat. Any other
		// endpoint that reaches settlement keeps the conservative failure
		// rule rather than apply an unpriced rule.
		return true
	}
}

// imageSettlementCount resolves the billable quantity of a per-call image
// request. The image adaptor reports the delivered count (including 0 for a
// payload-less response) through ObserveImageDelivery; when no observation
// exists (for example a channel path that answered without the OpenAI image
// handler) the refreshed request quantity or the recorded n ratio is used.
// A delivered count above dto.MaxImageN is ignored (the observation itself
// already ignores it), leaving the requested quantity in place.
func (s *RelaySession) imageSettlementCount(info *relaycommon.RelayInfo) int64 {
	delivered, observed := s.imageDeliveryState()
	if observed {
		if delivered > 0 && delivered <= int64(dto.MaxImageN) {
			return delivered
		}
		// A valid zero observation is an empty response: nothing delivered.
		return 0
	}
	if info == nil {
		return 0
	}
	if info.BillingImageCount != nil {
		if n := int64(*info.BillingImageCount); n >= 1 && n <= int64(dto.MaxImageN) {
			return n
		}
	}
	if count, ok := info.PriceData.OtherRatios()["n"]; ok && info.PriceData.UsePrice && count >= 1 && count <= dto.MaxImageN {
		if n := int64(common.QuotaRound(count)); n >= 1 && n <= int64(dto.MaxImageN) {
			return n
		}
	}
	if n := int64(info.RequestedImageCount()); n >= 1 && n <= int64(dto.MaxImageN) {
		return n
	}
	return 0
}

// SettleRelay is the settlement seam (§4.4 E), called once per request from
// service.PostTextConsumeQuota (the single funnel shared by the chat, responses
// and messages protocol paths) and from service.PostAudioConsumeQuota for the
// per-call audio endpoints, so the §3.7 zero-output protection below covers all
// token and audio paths. It returns the 微元 amount to settle into the
// BillingSession (marketplace 微元 == quota 1:1, §4.5); the upstream quota
// math must not charge the request again.
//
// §3.7 failure protection: 0 output tokens — empty response, truncated
// stream, or an upstream that ended normally without producing anything —
// marks the request failed, settles 0 (the whole pre-freeze refunds) and
// records mp_requests as failed.
func SettleRelay(ctx *gin.Context, info *relaycommon.RelayInfo, usage *dto.Usage) int {
	s := CurrentRelaySession(ctx)
	if s == nil {
		return 0
	}
	// Idempotency: a second call (defensive; the seam calls once) replays the
	// first call's amount. settledMicro is published together with settled
	// under the lock, so a concurrent replay never reads a stale amount; a
	// truly concurrent double-run is benign — the record write, the ledger
	// PostSettlement, the breaker hand-back and the slot release are all
	// idempotent, and BillingSession.Settle ignores the duplicate.
	s.mu.Lock()
	if s.settled || s.failed {
		// A request already failed (FailRelay) settles nothing, ever.
		micro := s.settledMicro
		s.mu.Unlock()
		if v, err := microToInt(micro); err == nil {
			return v
		}
		return 0
	}
	s.mu.Unlock()

	// Snapshot the per-attempt facts the record keeps (time to first byte,
	// streaming mode, token group) before the row is written.
	s.captureRelayInfo(info)

	db, cal := relayState()
	// The buyer's protocol is fixed for the whole retry chain by BeginDistribute
	// (group 1). Fall back to the request format for the legacy unrestricted
	// /v1/completions path and for genuinely unwrapped callers.
	kind := s.EndpointKind()
	if kind == "" && info != nil {
		switch info.RelayFormat {
		case types.RelayFormatOpenAIResponses:
			kind = relayconstant.EndpointOpenAIResponses
		case types.RelayFormatClaude:
			kind = relayconstant.EndpointAnthropicMessages
		case types.RelayFormatEmbedding:
			kind = relayconstant.EndpointOpenAIEmbeddings
		case types.RelayFormatRerank:
			kind = relayconstant.EndpointOpenAIRerank
		case types.RelayFormatGemini:
			kind = relayconstant.EndpointGeminiGenerateContent
		case types.RelayFormatOpenAIImage:
			if info.RelayMode == relayconstant.RelayModeImagesEdits {
				kind = relayconstant.EndpointOpenAIImageEdit
			} else {
				kind = relayconstant.EndpointOpenAIImageGeneration
			}
		case types.RelayFormatOpenAIAudio:
			switch info.RelayMode {
			case relayconstant.RelayModeAudioTranscription:
				kind = relayconstant.EndpointOpenAIAudioTranscription
			case relayconstant.RelayModeAudioTranslation:
				kind = relayconstant.EndpointOpenAIAudioTranslation
			default:
				kind = relayconstant.EndpointOpenAIAudioSpeech
			}
		default:
			kind = relayconstant.EndpointOpenAIChat
		}
	}
	u := extractMarketplaceUsage(info, usage, kind)
	// MP-HOOK: use the token usage the image handler saw before ImageHelper's
	// zero-usage placeholders, so an image response that reported no usage
	// records no tokens rather than the placeholder 1.
	if isImageEndpoint(kind) {
		if input, output, ok := s.imageUsageState(); ok {
			u = marketplaceUsage{inputTokens: input, outputTokens: output}
		}
	}
	// MP-HOOK: per-call images settle on the quantity the upstream delivered;
	// the image adaptor reports it through ObserveImageDelivery. Zero means the
	// response carried no image payload (empty response, §3.7).
	imageBillable := int64(0)
	if isImageEndpoint(kind) {
		imageBillable = s.imageSettlementCount(info)
	}
	// MP-HOOK: per-call audio settles exactly one call per successful request.
	// The audio handlers report through ObserveAudioResponse whether the
	// upstream returned usable content; an observed empty response is a failed
	// request and refunds (§3.7).
	audioBillable := int64(0)
	audioDelivered, audioObserved := false, false
	if isAudioEndpoint(kind) {
		audioBillable = 1
		if count := s.preFreeze.CallCount; count > 0 {
			audioBillable = count
		}
		audioDelivered, audioObserved = s.audioResponseState()
	}

	// §3.4: per-call counts come from the usage JSON only when they are
	// readable (读到才计, 读不到则 0); inbound stripping (hook G) keeps
	// unpriceable tools out of the request in the first place.
	var searchCount, fetchCount int64
	// MP-HOOK: the Gemini generateContent conversion carries no hosted search
	// tools to the OpenAI chat upstream, so no per-call server tool can be
	// billed on this path even if a vendor reports server_tool_use.
	if usage != nil && kind != relayconstant.EndpointGeminiGenerateContent &&
		!isImageEndpoint(kind) && !isAudioEndpoint(kind) {
		if raw, err := common.Marshal(usage); err == nil {
			searchCount, fetchCount, _ = ExtractServerToolCounts(raw)
		}
	}

	listing := s.CurrentListing()
	freezeAt := s.FreezeAt()

	failed := zeroOutputFails(kind, usage, u)
	failEvent := HopEventZeroOutput
	if isImageEndpoint(kind) {
		// MP-HOOK: an image response with no image payload is an empty
		// response and is not charged (§3.7). Real image SSE streams may only
		// lower/raise the count reported by completed events; a client abort
		// must not reduce the charge below the requested quantity (billing.md)
		// while a truncated/failed upstream stream fails and refunds.
		if info != nil && info.IsStream && info.StreamStatus != nil {
			switch info.StreamStatus.EndReason {
			case relaycommon.StreamEndReasonClientGone, relaycommon.StreamEndReasonHandlerStop:
				if requested := int64(info.RequestedImageCount()); imageBillable < requested {
					imageBillable = requested
				}
			case relaycommon.StreamEndReasonTimeout,
				relaycommon.StreamEndReasonScannerErr,
				relaycommon.StreamEndReasonPanic,
				relaycommon.StreamEndReasonPingFail:
				// A stream that failed before finishing is truncated and is
				// not charged. A bare EOF is different for images: billing.md
				// treats done/eof as the upstream finishing the stream, so the
				// completed-event count is trusted (a lower count is billed, a
				// zero count still fails as an empty response).
				failed = true
				failEvent = HopEventStreamCut
			}
		}
		if !failed && imageBillable <= 0 {
			failed = true
			failEvent = HopEventZeroOutput
		}
	} else if isAudioEndpoint(kind) {
		// MP-HOOK: an observed empty audio response (no bytes for speech, or
		// no body / empty JSON `text` for transcription) is not charged. A
		// truncated audio stream is likewise a failure; an unobserved audio
		// attempt (an adaptor that never reports) keeps the success rule.
		if audioObserved && !audioDelivered {
			failed = true
			failEvent = HopEventZeroOutput
		}
		if !failed && info != nil && info.IsStream && info.StreamStatus != nil {
			switch info.StreamStatus.EndReason {
			case relaycommon.StreamEndReasonClientGone,
				relaycommon.StreamEndReasonTimeout,
				relaycommon.StreamEndReasonScannerErr,
				relaycommon.StreamEndReasonPanic,
				relaycommon.StreamEndReasonPingFail,
				relaycommon.StreamEndReasonEOF:
				failed = true
				failEvent = HopEventStreamCut
			}
		}
	} else if !failed {
		// §10-1 暂定: 流式中途断开（客户端取消）不收费; §3.7: 截断的流判失
		// 败. The upstream stream handler returns a (possibly estimated) usage
		// and a nil error on these paths, so without this check they would be
		// charged; the stream's end reason is the reliable signal (a
		// client-gone reason that actually completed is corrected to done by
		// the scanner before the handler returns).
		if info != nil && info.IsStream && info.StreamStatus != nil {
			switch info.StreamStatus.EndReason {
			case relaycommon.StreamEndReasonClientGone,
				relaycommon.StreamEndReasonTimeout,
				relaycommon.StreamEndReasonScannerErr,
				relaycommon.StreamEndReasonPanic,
				relaycommon.StreamEndReasonPingFail,
				// An upstream that ends the stream without the [DONE]
				// terminator (bare EOF) is a truncated stream; the usage on
				// record is at best an estimate and must not be billed (§3.7).
				relaycommon.StreamEndReasonEOF:
				failed = true
				failEvent = HopEventStreamCut
			}
		}
	}
	if isImageEndpoint(kind) {
		// mp_requests has no image-count column; the retry chain records the
		// billable quantity the request was settled on.
		s.addHop(HopEventImageCount, fmt.Sprintf("count=%d", imageBillable))
	}
	if isAudioEndpoint(kind) {
		// mp_requests has no audio call-count column; the retry chain records
		// the endpoint and billable call count the request was settled on.
		s.addHop(HopEventCallCount, fmt.Sprintf("endpoint=%s count=%d", kind, audioBillable))
	}
	var quote QuoteResult
	var quoteErr error
	if !failed {
		if db == nil || cal == nil {
			quoteErr = errors.New("marketplace is not initialized")
		} else {
			// MODEL-CHANNEL-POOL §3.5: the official price book is keyed by the
			// standard model's original vendor, not the hosting channel slug, and
			// the channel's coefficient scales that official price. Reuse the
			// values captured by the last pre-freeze (a retry updates them with
			// the new listing) so an admin edit mid-request cannot make the
			// settle disagree with the frozen amount.
			origin, coefficient := s.preFreeze.OriginVendor, s.preFreeze.CoefficientMilli
			if origin == "" || coefficient <= 0 {
				origin, coefficient = pricingContext(db, listing.Vendor, s.model)
			}
			// P4 逐模型倍率: the freeze captured the multiplier actually charged;
			// fall back to the listing's per-model override (or its base
			// multiplier) only when no pre-freeze exists.
			multiplier := s.preFreeze.ModelMultiplierMilli
			if multiplier <= 0 {
				multiplier = listingMultiplier(db, listing, s.model)
			}
			if isImageEndpoint(kind) {
				// Per-call image settlement: actual delivered quantity × the
				// pinned per-call unit × effective multiplier × coefficient,
				// re-quoted at the original freeze instant. Token/tool counts
				// are deliberately not passed.
				quote, quoteErr = Quote(db, cal, QuoteInput{
					Model:                s.model,
					Vendor:               listing.Vendor,
					OriginVendor:         origin,
					CoefficientMilli:     coefficient,
					MultiplierMilli:      listing.MultiplierMilli,
					ModelMultiplierMilli: multiplier,
					At:                   freezeAt,
					ImageCount:           imageBillable,
					PerCallPriceMicro:    s.preFreeze.PerCallPriceMicro,
				})
			} else if isAudioEndpoint(kind) {
				// MP-HOOK: per-call audio settlement: one call × the pinned
				// per-call unit × effective multiplier × coefficient,
				// re-quoted at the original freeze instant. Audio token usage
				// is deliberately not passed to Quote.
				quote, quoteErr = Quote(db, cal, QuoteInput{
					Model:                s.model,
					Vendor:               listing.Vendor,
					OriginVendor:         origin,
					CoefficientMilli:     coefficient,
					MultiplierMilli:      listing.MultiplierMilli,
					ModelMultiplierMilli: multiplier,
					At:                   freezeAt,
					CallCount:            audioBillable,
					PerCallPriceMicro:    s.preFreeze.PerCallPriceMicro,
				})
			} else {
				quote, quoteErr = Quote(db, cal, QuoteInput{
					Model:                s.model,
					Vendor:               listing.Vendor,
					OriginVendor:         origin,
					CoefficientMilli:     coefficient,
					MultiplierMilli:      listing.MultiplierMilli,
					ModelMultiplierMilli: multiplier,
					// 整条请求（含重试链）用首次预冻结时刻重算 (§3.3/§4.3).
					At:               freezeAt,
					InputTokens:      u.inputTokens,
					OutputTokens:     u.outputTokens,
					CacheReadTokens:  u.cacheRead,
					CacheWriteTokens: u.cacheWrite,
					SearchCount:      searchCount,
					FetchCount:       fetchCount,
				})
			}
		}
	}

	status := RequestSuccess
	var total, platformCapped Micro
	switch {
	case failed:
		status = RequestFailed
		s.addHop(failEvent, streamEndReasonDetail(info))
	case quoteErr != nil:
		// A pricing failure must never silently bill the buyer: fail the
		// request, refund the pre-freeze, alert ops.
		status = RequestFailed
		common.SysError(common.LogText("marketplace: settle quote failed (request %s): %s", s.RequestID(), quoteErr.Error()))
		s.addHop(HopEventError, "settle_quote_error")
	default:
		total = quote.TotalDebit
		// §3.7 settlement cap: a request never costs more than the amount frozen
		// before it started. The excess is borne by the platform, never charged
		// to the buyer, and is recorded for monitoring (mp_requests.capped_micro
		// plus one retry-chain event). Scale the token/tool split so the record
		// and the ledger still add up exactly to the charged amount.
		if frozen := s.currentPreConsumed(); frozen > 0 && total > frozen {
			platformCapped = total - frozen
			tokenDebit, toolDebit := scaleDebits(frozen, total, quote.TokenDebit, quote.ToolDebit)
			quote.TokenDebit, quote.ToolDebit, quote.TotalDebit = tokenDebit, toolDebit, frozen
			total = frozen
			s.addHop(HopEventSettleCapped, fmt.Sprintf("actual=%d capped=%d",
				int64(frozen+platformCapped), int64(frozen)))
			common.SysLog(common.LogText(
				"marketplace: settle capped at pre-freeze (request %s, actual=%d capped=%d platform_bears=%d)",
				s.RequestID(), int64(frozen+platformCapped), int64(frozen), int64(platformCapped)))
		}
	}

	// H3: the pre-freeze reconciliation (users.quota), the ledger rows and the
	// mp_requests row all commit in ONE transaction. Any error rolls all three
	// back; the upstream BillingSession is settled inside the same tx via
	// SettleAtomic and reports what was actually collected (charged ≤ total
	// when the buyer's balance could not cover the settle top-up).
	charged := total
	if db != nil {
		var settleErr error
		charged, settleErr = s.settleAtomic(ctx, db, u, searchCount, fetchCount, quote, total, platformCapped, status, listing)
		if settleErr != nil {
			common.SysError(common.LogText("marketplace: settle transaction (request %s): %s", s.RequestID(), settleErr.Error()))
			// The transaction rolled back, so no ledger row and no mp_requests
			// row exist. Charging the wallet anyway would debit the buyer with
			// no books behind it, so settle nothing: the caller's later
			// SettleBilling(0) refunds the pre-freeze through the same session.
			charged = 0
			s.addHop(HopEventError, "settle_tx_error")
		}
		if charged <= 0 {
			status = RequestFailed
		}
	}

	// A completed attempt (even a zero-output one) is not a 429: hand the
	// breaker's half-open probe back (§3.5).
	s.handBackProbe(true)
	DefaultSelector().Breaker.RecordSuccess(listing.ID)
	s.releaseSlot()

	s.mu.Lock()
	s.settledMicro = charged
	s.settled = true
	s.mu.Unlock()
	v, err := microToInt(charged)
	if err != nil {
		common.SysError(common.LogText("marketplace: settle amount out of range (request %s)", s.RequestID()))
		return 0
	}
	return v
}

// currentPreConsumed returns the amount still frozen by the request's active
// billing session (0 when no session is open). It is the settlement cap.
func (s *RelaySession) currentPreConsumed() Micro {
	s.mu.Lock()
	billing := s.billing
	s.mu.Unlock()
	if billing == nil {
		return 0
	}
	return Micro(billing.GetPreConsumedQuota())
}

// settleAtomic is the single-transaction settlement of H3: settle the
// pre-freeze (SettleAtomic), write the mp_requests row and post the ledger
// rows, all against tx. It returns the amount actually collected: charged == 0
// means nothing could be collected (the whole pre-freeze was refunded and the
// request is recorded as failed), while 0 < charged < total means the buyer's
// balance covered only part of the settle top-up — the ledger books charged
// and the shortfall is recorded in the retry chain.
func (s *RelaySession) settleAtomic(c *gin.Context, db *gorm.DB, u marketplaceUsage, searchCount, fetchCount int64, quote QuoteResult, total, platformCapped Micro, status string, listing Listing) (Micro, error) {
	charged := total
	var settleTx *gorm.DB
	err := db.Transaction(func(tx *gorm.DB) error {
		settleTx = tx
		if status != RequestSuccess || total <= 0 {
			// §3.7 失败不扣费: refund the whole pre-freeze (in this transaction)
			// and record the failure. SettleBilling's later Settle(0) replays the
			// recorded charge and moves no money.
			if s.billing != nil {
				if _, err := s.billing.SettleAtomic(tx, 0); err != nil {
					return err
				}
			}
			return s.insertRecord(c, tx, u, searchCount, fetchCount, quote, 0, 0, 0, 0, 0, RequestFailed)
		}
		var giftUsed Micro
		if s.billing != nil {
			collected, err := s.billing.SettleAtomic(tx, total)
			if err != nil {
				return err
			}
			charged = collected
			giftUsed = s.billing.SettledGift()
		}
		if charged <= 0 {
			// Nothing could be collected: SettleAtomic already refunded the whole
			// pre-freeze, so this request is a failure (§3.7).
			s.addHop(HopEventSettleShortfall, fmt.Sprintf("actual=%d charged=0", int64(total)))
			return s.insertRecord(c, tx, u, searchCount, fetchCount, quote, 0, 0, 0, 0, platformCapped, RequestFailed)
		}
		if giftUsed > charged {
			// Defensive: a gifted portion can never exceed the booked charge.
			giftUsed = charged
		}
		tokenDebit, toolDebit := quote.TokenDebit, quote.ToolDebit
		if charged < total {
			s.addHop(HopEventSettleShortfall, fmt.Sprintf("actual=%d charged=%d", int64(total), int64(charged)))
			tokenDebit, toolDebit = scaleDebits(charged, total, tokenDebit, toolDebit)
		}
		if err := s.insertRecord(c, tx, u, searchCount, fetchCount, quote, tokenDebit, toolDebit, charged, giftUsed, platformCapped, RequestSuccess); err != nil {
			return err
		}
		// P4 逐模型倍率: report the multiplier actually used for pricing; the
		// base listing multiplier stays in MultiplierMilli for audit.
		modelMultiplier := quote.ModelMultiplierMilli
		if modelMultiplier <= 0 {
			modelMultiplier = listingMultiplier(tx, listing, s.model)
		}
		settlement := Settlement{
			RequestID:            s.RequestID(),
			BuyerUserID:          int64(s.buyerUserID),
			SellerUserID:         listing.SellerID,
			ListingID:            listing.ID,
			ChannelID:            listing.ID, // mp_seller_channels.id == listing id
			KeyID:                0,          // one key per listing until P4
			Endpoint:             string(s.EndpointKind()),
			ModelMultiplierMilli: modelMultiplier,
			PriceVersion:         quote.PriceVersion,
			MultiplierMilli:      listing.MultiplierMilli,
			TokenDebit:           tokenDebit,
			ToolDebit:            toolDebit,
			Now:                  time.Now(),
		}
		if err := PostSettlement(tx, settlement); err != nil && !errors.Is(err, ErrSettlementConflict) {
			return err
		}
		return nil
	})
	if err != nil {
		// The quota reconciliation, ledger and record rolled back together.
		// Undo the in-memory settlement so the pre-freeze is still refundable
		// (or retryable) instead of being treated as already collected.
		if s.billing != nil {
			s.billing.AbortSettle(settleTx)
		}
		return charged, err
	}
	// P1: the token mirror (tokens.remain_quota) converges after the wallet
	// outcome is final — post-commit, never inside the transaction.
	if s.billing != nil {
		s.billing.SettleTokenQuota()
	}
	s.mu.Lock()
	s.recordWritten = true
	s.mu.Unlock()
	return charged, nil
}

// scaleDebits splits the actually collected amount across the token and tool
// charges so the ledger books exactly what the buyer paid: the tool part is
// scaled proportionally (rounded up) and the token part takes the remainder.
func scaleDebits(charged, total, tokenDebit, toolDebit Micro) (Micro, Micro) {
	if charged >= total || total <= 0 {
		return tokenDebit, toolDebit
	}
	if toolDebit <= 0 {
		return charged, 0
	}
	scaledTool, err := mulDivCeil(int64(toolDebit), int64(charged), int64(total))
	if err != nil || scaledTool > charged {
		scaledTool = charged
	}
	return charged - scaledTool, scaledTool
}

// streamEndReasonDetail renders the stream end reason for the retry-chain
// event detail (semantics only); empty for non-stream or normal ends.
func streamEndReasonDetail(info *relaycommon.RelayInfo) string {
	if info == nil || info.StreamStatus == nil {
		return ""
	}
	return string(info.StreamStatus.EndReason)
}

// FailRelay handles the all-failed path (§3.7 全部失败 ¥0), called from
// relay.RefundFailedRequestBilling after the final failure: it writes the
// failed mp_requests row (one per request_id, retry chain folded in) and
// releases the concurrency slot. The pre-freeze itself is returned by the
// BillingSession's Refund right after. No-op when the request already
// settled (a settled session never refunds again).
func FailRelay(c *gin.Context, info *relaycommon.RelayInfo) {
	s := CurrentRelaySession(c)
	if s == nil {
		return
	}
	s.mu.Lock()
	s.failed = true
	s.mu.Unlock()
	s.captureRelayInfo(info)
	if info != nil && info.LastError != nil {
		s.addHop(HopEventError, fmt.Sprintf("status=%d code=%s", info.LastError.StatusCode, info.LastError.GetErrorCode()))
	}
	db, _ := relayState()
	if db != nil {
		s.writeRecordOnceCtx(c, db, marketplaceUsage{}, 0, 0, QuoteResult{}, 0, RequestFailed)
	}
	// H2: a failed attempt never keeps the half-open probe. A 429 has already
	// reset the breaker via ProcessRelayChannelError (releaseProbe then no-ops),
	// so handing back unconditionally is safe for every end state.
	s.handBackProbe(false)
	s.releaseSlot()
}

// writeRecordOnce persists the single mp_requests row of the request (§3.8) at
// most once per session. It is idempotent: the request_id unique index is the
// database backstop for a settle racing a failure path. It carries no Gin
// context because the early-exit path in relayhook has no response body to
// inspect; use writeRecordOnceCtx when one is available.
func (s *RelaySession) writeRecordOnce(db *gorm.DB, u marketplaceUsage, searchCount, fetchCount int64, quote QuoteResult, total Micro, status string) {
	s.writeRecordOnceCtx(nil, db, u, searchCount, fetchCount, quote, total, status)
}

// writeRecordOnceCtx is writeRecordOnce for a path that still has the request
// context, so the raw upstream model and the fingerprint-anomaly flag can be
// read from the installed response writer.
func (s *RelaySession) writeRecordOnceCtx(c *gin.Context, db *gorm.DB, u marketplaceUsage, searchCount, fetchCount int64, quote QuoteResult, total Micro, status string) {
	s.mu.Lock()
	if s.recordWritten {
		s.mu.Unlock()
		return
	}
	s.mu.Unlock()
	if err := s.insertRecord(c, db, u, searchCount, fetchCount, quote, quote.TokenDebit, quote.ToolDebit, total, 0, 0, status); err != nil {
		common.SysError(common.LogText("marketplace: write request record (request %s): %s", s.RequestID(), err.Error()))
		return
	}
	s.mu.Lock()
	s.recordWritten = true
	s.mu.Unlock()
}

// insertRecord writes the request's mp_requests row through db (which may be a
// transaction). Conflict with the request_id unique index is ignored: the
// first writer wins.
func (s *RelaySession) insertRecord(c *gin.Context, db *gorm.DB, u marketplaceUsage, searchCount, fetchCount int64, quote QuoteResult, tokenDebit, toolDebit, total, giftUsed, platformCapped Micro, status string) error {
	fee, credit, err := SplitPlatformFee(total)
	if err != nil {
		fee, credit = 0, 0
	}
	// The record pins the price identity of the first pre-freeze; a
	// successful settle re-quotes at the same instant (§3.3), so tier and
	// version are identical.
	tier := quote.Tier
	priceVersion := quote.PriceVersion
	official := quote.OfficialCost
	s.mu.Lock()
	if tier == "" {
		tier = s.preFreeze.Tier
	}
	if priceVersion == 0 {
		priceVersion = s.preFreeze.PriceVersion
	}
	if official == 0 {
		official = s.preFreeze.OfficialCost
	}
	frozenModelMultiplier := s.preFreeze.ModelMultiplierMilli
	listing := s.listing
	startedAt := s.startedAt
	firstTokenMs := s.firstTokenMs
	isStream := s.isStream
	tokenGroup := s.tokenGroup
	buyerTokenID := s.tokenID
	s.mu.Unlock()
	latencyMs := int64(0)
	if !startedAt.IsZero() {
		latencyMs = time.Since(startedAt).Milliseconds()
	}
	if tokenGroup == "" && buyerTokenID > 0 {
		// A relay path that never built a RelayInfo (early exit) still records
		// the group the buyer's token carried at request time.
		var group string
		if err := db.Model(&model.Token{}).Where("id = ?", buyerTokenID).
			Pluck("group", &group).Error; err == nil {
			tokenGroup = group
		}
	}

	hops, merr := common.Marshal(s.HopEvents())
	if merr != nil {
		hops = []byte("[]")
	}
	upstreamModel, modelAnomaly := responseIdentityFromContext(c)
	if len(upstreamModel) > 128 {
		// The column is size:128; MySQL strict mode would reject a longer id.
		upstreamModel = upstreamModel[:128]
	}
	// P4 逐模型倍率: the record carries the multiplier actually used. A failed
	// request has no quote, so the listing's per-model override (or base value)
	// is resolved directly.
	modelMultiplier := quote.ModelMultiplierMilli
	if modelMultiplier <= 0 {
		modelMultiplier = frozenModelMultiplier
	}
	if modelMultiplier <= 0 {
		modelMultiplier = listingMultiplier(db, listing, s.model)
	}
	rec := Request{
		RequestID:               s.RequestID(),
		BuyerUserID:             int64(s.buyerUserID),
		BuyerTokenID:            int64(s.tokenID),
		SellerID:                listing.SellerID,
		ListingID:               listing.ID,
		ChannelID:               listing.ID, // mp_seller_channels.id == listing id
		KeyID:                   0,          // one key per listing until P4
		Endpoint:                string(s.EndpointKind()),
		ModelMultiplierMilli:    modelMultiplier,
		Converted:               false, // protocol conversion is deferred
		Model:                   s.model,
		UpstreamModel:           upstreamModel,
		ModelFingerprintAnomaly: modelAnomaly,
		Tier:                    tier,
		PriceVersion:            priceVersion,
		MultiplierMilli:         listing.MultiplierMilli,
		InputTokens:             u.inputTokens,
		OutputTokens:            u.outputTokens,
		CacheReadTokens:         u.cacheRead,
		CacheWriteTokens:        u.cacheWrite,
		SearchCount:             searchCount,
		FetchCount:              fetchCount,
		TokenDebitMicro:         int64(tokenDebit),
		ToolDebitMicro:          int64(toolDebit),
		TotalDebitMicro:         int64(total),
		GiftDebitMicro:          int64(giftUsed),
		CappedMicro:             int64(platformCapped),
		PlatformFeeMicro:        int64(fee),
		SellerCreditMicro:       int64(credit),
		OfficialCostMicro:       int64(official),
		UsageEstimated:          u.estimated,
		Status:                  status,
		RetryChain:              string(hops),
		LatencyMs:               latencyMs,
		FirstTokenMs:            firstTokenMs,
		IsStream:                isStream,
		TokenGroup:              tokenGroup,
	}
	return db.Clauses(clause.OnConflict{DoNothing: true}).Create(&rec).Error
}
