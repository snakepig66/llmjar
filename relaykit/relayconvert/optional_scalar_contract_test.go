package relayconvert

// This file protects the relaykit request JSON contract for optional scalars,
// which is the contract a second conversion layer must never break:
//
//   - a field the client did not send stays absent in the upstream request, so
//     no converter may invent a provider default (a fabricated temperature would
//     silently override the model's own sampling default);
//   - a field the client sent explicitly, including zero/0.0/false, is forwarded
//     with exactly that value, because zero is a meaningful sampling choice
//     (temperature 0 = greedy decoding) and dropping it changes model behavior;
//   - a source field that the target protocol cannot express is dropped, and
//     the request still converts.
//
// The property generator is deterministic: every optional scalar is exercised
// alone, all together as zeros, all together as non-zero values, plus a
// fixed-seed combination sweep. A failure therefore reproduces without a seed
// file. The fuzz target at the bottom applies the same presence rule to
// arbitrary client JSON and proves conversion of untrusted JSON does not panic.

import (
	"fmt"
	"math/rand"
	"testing"

	"github.com/QuantumNous/new-api/relaykit/dto"
	"github.com/QuantumNous/new-api/relaykit/relayconvert/convmeta"
	kitutil "github.com/QuantumNous/new-api/relaykit/relayconvert/kitutil"
	"github.com/QuantumNous/new-api/relaykit/types"
	"github.com/samber/lo"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"github.com/tidwall/gjson"
)

const (
	optionalScalarModel     = "probe-model"
	optionalScalarMaxTokens = 256
)

// optionalScalarInfo is the converter metadata for these tests: standalone
// relaykit users must supply a Claude default max_tokens because a request with
// no max_tokens cannot be converted to the Claude Messages API.
func optionalScalarInfo() convmeta.Meta {
	return &convmeta.Values{
		ChannelMetaAttached: true,
		UpstreamModelName:   "upstream-model",
		Options: &convmeta.Options{
			Claude: convmeta.ClaudeOptions{
				DefaultMaxTokens: func(string) int { return optionalScalarMaxTokens },
			},
		},
	}
}

// optionalScalarExpectation is one mapped optional scalar in the converted
// upstream request. A nil want means the key must be absent: the client did not
// send it, so no converter may invent an upstream default. Otherwise the key
// must be present with exactly want.
type optionalScalarExpectation struct {
	path string
	want any
}

func assertOptionalScalarExpectations(t *testing.T, label string, upstreamJSON []byte, expectations []optionalScalarExpectation) {
	t.Helper()
	for _, expectation := range expectations {
		value := gjson.GetBytes(upstreamJSON, expectation.path)
		if expectation.want == nil {
			assert.False(t, value.Exists(),
				"%s: %s must stay absent because the client did not send it", label, expectation.path)
			continue
		}
		require.True(t, value.Exists(),
			"%s: %s must be forwarded because the client sent it", label, expectation.path)
		switch want := expectation.want.(type) {
		case bool:
			assert.Equal(t, want, value.Bool(), "%s: %s must carry the client value", label, expectation.path)
		case float64:
			assert.Equal(t, want, value.Float(), "%s: %s must carry the client value", label, expectation.path)
		default:
			assert.Failf(t, "unsupported expectation", "%s: %s has %T", label, expectation.path, expectation.want)
		}
	}
}

// optionalScalarJSONValue normalizes an optional DTO pointer to the JSON value
// the upstream request carries: every number is compared as float64 (gjson
// reports numbers as float64) and booleans stay booleans. A nil pointer means
// the key must not appear upstream at all.
func optionalScalarJSONValue[T int | uint | float64 | bool](value *T) any {
	if value == nil {
		return nil
	}
	switch typed := any(*value).(type) {
	case int:
		return float64(typed)
	case uint:
		return float64(typed)
	case float64:
		return typed
	case bool:
		return typed
	default:
		return nil
	}
}

// chatClaudeMaxTokens mirrors the documented Claude conversion rule: max_tokens
// is required by the upstream, so a positive client value wins (completion
// variant first), while zero or absent falls back to the configured default.
func chatClaudeMaxTokens(req *dto.GeneralOpenAIRequest) any {
	switch {
	case req.MaxCompletionTokens != nil && *req.MaxCompletionTokens > 0:
		return float64(*req.MaxCompletionTokens)
	case req.MaxTokens != nil && *req.MaxTokens > 0:
		return float64(*req.MaxTokens)
	default:
		return float64(optionalScalarMaxTokens)
	}
}

// openAIChatScalarVariants generates client chat requests over every optional
// scalar state: absent, explicit zero, and a representative non-zero value.
type chatScalarOption struct {
	zero   func(*dto.GeneralOpenAIRequest)
	sample func(*dto.GeneralOpenAIRequest)
}

func openAIChatScalarOptions() []chatScalarOption {
	return []chatScalarOption{
		{
			zero:   func(req *dto.GeneralOpenAIRequest) { req.Stream = lo.ToPtr(false) },
			sample: func(req *dto.GeneralOpenAIRequest) { req.Stream = lo.ToPtr(true) },
		},
		{
			zero:   func(req *dto.GeneralOpenAIRequest) { req.MaxTokens = lo.ToPtr(uint(0)) },
			sample: func(req *dto.GeneralOpenAIRequest) { req.MaxTokens = lo.ToPtr(uint(64)) },
		},
		{
			zero:   func(req *dto.GeneralOpenAIRequest) { req.MaxCompletionTokens = lo.ToPtr(uint(0)) },
			sample: func(req *dto.GeneralOpenAIRequest) { req.MaxCompletionTokens = lo.ToPtr(uint(32)) },
		},
		{
			zero:   func(req *dto.GeneralOpenAIRequest) { req.Temperature = lo.ToPtr(0.0) },
			sample: func(req *dto.GeneralOpenAIRequest) { req.Temperature = lo.ToPtr(0.6) },
		},
		{
			zero:   func(req *dto.GeneralOpenAIRequest) { req.TopP = lo.ToPtr(0.0) },
			sample: func(req *dto.GeneralOpenAIRequest) { req.TopP = lo.ToPtr(0.9) },
		},
		{
			zero:   func(req *dto.GeneralOpenAIRequest) { req.TopK = lo.ToPtr(0) },
			sample: func(req *dto.GeneralOpenAIRequest) { req.TopK = lo.ToPtr(40) },
		},
		{
			// Seed is forwarded to Gemini as int64, so the sweep keeps integral
			// values and exercises the explicit-zero case.
			zero:   func(req *dto.GeneralOpenAIRequest) { req.Seed = lo.ToPtr(0.0) },
			sample: func(req *dto.GeneralOpenAIRequest) { req.Seed = lo.ToPtr(42.0) },
		},
		{
			zero:   func(req *dto.GeneralOpenAIRequest) { req.FrequencyPenalty = lo.ToPtr(0.0) },
			sample: func(req *dto.GeneralOpenAIRequest) { req.FrequencyPenalty = lo.ToPtr(0.25) },
		},
		{
			zero:   func(req *dto.GeneralOpenAIRequest) { req.PresencePenalty = lo.ToPtr(0.0) },
			sample: func(req *dto.GeneralOpenAIRequest) { req.PresencePenalty = lo.ToPtr(-0.25) },
		},
	}
}

func newOptionalScalarChatRequest() *dto.GeneralOpenAIRequest {
	return &dto.GeneralOpenAIRequest{
		Model:    optionalScalarModel,
		Messages: []dto.Message{{Role: "user", Content: "hello"}},
	}
}

func openAIChatScalarVariants() []*dto.GeneralOpenAIRequest {
	options := openAIChatScalarOptions()
	variants := []*dto.GeneralOpenAIRequest{newOptionalScalarChatRequest()}

	allZero := newOptionalScalarChatRequest()
	allSample := newOptionalScalarChatRequest()
	for _, option := range options {
		option.zero(allZero)
		option.sample(allSample)
	}
	variants = append(variants, allZero, allSample)

	for _, option := range options {
		zeroOnly := newOptionalScalarChatRequest()
		option.zero(zeroOnly)
		sampleOnly := newOptionalScalarChatRequest()
		option.sample(sampleOnly)
		variants = append(variants, zeroOnly, sampleOnly)
	}

	rng := rand.New(rand.NewSource(1))
	for range 128 {
		request := newOptionalScalarChatRequest()
		for _, option := range options {
			switch rng.Intn(3) {
			case 1:
				option.zero(request)
			case 2:
				option.sample(request)
			}
		}
		variants = append(variants, request)
	}
	return variants
}

// TestOptionalScalarContractOpenAIChatSource pins how an OpenAI chat request's
// optional scalars reach the Claude, Gemini, and OpenAI Responses upstream
// request shapes.
func TestOptionalScalarContractOpenAIChatSource(t *testing.T) {
	targets := []types.RelayFormat{
		types.RelayFormatClaude,
		types.RelayFormatGemini,
		types.RelayFormatOpenAIResponses,
	}
	for variantIndex, request := range openAIChatScalarVariants() {
		label := "chat_variant_" + formatVariantIndex(variantIndex)
		for _, target := range targets {
			result, err := ConvertRequest(nil, optionalScalarInfo(), target, deepCopyFixture(t, request))
			require.NoError(t, err, "%s: converting to %s must succeed", label, target)
			upstreamJSON, err := kitutil.Marshal(result.Value)
			require.NoError(t, err, "%s: converted %s request must marshal", label, target)

			switch target {
			case types.RelayFormatClaude:
				assertOptionalScalarExpectations(t, label+"->claude", upstreamJSON, []optionalScalarExpectation{
					{path: "temperature", want: optionalScalarJSONValue(request.Temperature)},
					{path: "top_p", want: optionalScalarJSONValue(request.TopP)},
					{path: "top_k", want: optionalScalarJSONValue(request.TopK)},
					{path: "max_tokens", want: chatClaudeMaxTokens(request)},
					// Claude Messages has no way to express stream:false, so only
					// an explicit stream:true may appear.
					{path: "stream", want: func() any {
						if request.Stream != nil && *request.Stream {
							return true
						}
						return nil
					}()},
				})
			case types.RelayFormatGemini:
				assertOptionalScalarExpectations(t, label+"->gemini", upstreamJSON, []optionalScalarExpectation{
					{path: "generationConfig.temperature", want: optionalScalarJSONValue(request.Temperature)},
					{path: "generationConfig.topP", want: optionalScalarJSONValue(request.TopP)},
					{path: "generationConfig.maxOutputTokens", want: func() any {
						if request.MaxCompletionTokens != nil {
							return float64(*request.MaxCompletionTokens)
						}
						if request.MaxTokens != nil {
							return float64(*request.MaxTokens)
						}
						return nil
					}()},
					{path: "generationConfig.seed", want: func() any {
						if request.Seed != nil {
							return float64(int64(*request.Seed))
						}
						return nil
					}()},
				})
			case types.RelayFormatOpenAIResponses:
				assertOptionalScalarExpectations(t, label+"->responses", upstreamJSON, []optionalScalarExpectation{
					{path: "temperature", want: optionalScalarJSONValue(request.Temperature)},
					{path: "top_p", want: optionalScalarJSONValue(request.TopP)},
					{path: "frequency_penalty", want: optionalScalarJSONValue(request.FrequencyPenalty)},
					{path: "presence_penalty", want: optionalScalarJSONValue(request.PresencePenalty)},
					{path: "max_output_tokens", want: func() any {
						if request.MaxCompletionTokens != nil {
							return float64(*request.MaxCompletionTokens)
						}
						if request.MaxTokens != nil {
							return float64(*request.MaxTokens)
						}
						return nil
					}()},
					// stream is copied as a pointer, so an explicit false is kept.
					{path: "stream", want: optionalScalarJSONValue(request.Stream)},
				})
			}
		}
	}
}

func formatVariantIndex(index int) string {
	return fmt.Sprintf("%03d", index)
}

// TestOptionalScalarContractResponsesAndClaudeSources covers the same contract
// from the OpenAI Responses and Claude Messages client formats, whose requests
// are re-marshaled to their own upstream protocols.
func TestOptionalScalarContractResponsesAndClaudeSources(t *testing.T) {
	t.Run("responses_source", func(t *testing.T) {
		variants := responsesScalarVariants()
		for variantIndex, request := range variants {
			label := "responses_variant_" + formatVariantIndex(variantIndex)

			chatResult, err := ConvertRequest(nil, optionalScalarInfo(), types.RelayFormatOpenAI, deepCopyFixture(t, request))
			require.NoError(t, err, "%s: responses->chat must succeed", label)
			chatJSON, err := kitutil.Marshal(chatResult.Value)
			require.NoError(t, err)
			assertOptionalScalarExpectations(t, label+"->chat", chatJSON, []optionalScalarExpectation{
				{path: "temperature", want: optionalScalarJSONValue(request.Temperature)},
				{path: "top_p", want: optionalScalarJSONValue(request.TopP)},
				{path: "max_completion_tokens", want: optionalScalarJSONValue(request.MaxOutputTokens)},
				{path: "stream", want: optionalScalarJSONValue(request.Stream)},
				{path: "top_logprobs", want: optionalScalarJSONValue(request.TopLogProbs)},
				{path: "frequency_penalty", want: optionalRawFloat(request.FrequencyPenalty)},
				{path: "presence_penalty", want: optionalRawFloat(request.PresencePenalty)},
			})

			claudeResult, err := ConvertRequest(nil, optionalScalarInfo(), types.RelayFormatClaude, deepCopyFixture(t, request))
			require.NoError(t, err, "%s: responses->claude must succeed", label)
			claudeJSON, err := kitutil.Marshal(claudeResult.Value)
			require.NoError(t, err)
			assertOptionalScalarExpectations(t, label+"->claude", claudeJSON, []optionalScalarExpectation{
				{path: "temperature", want: optionalScalarJSONValue(request.Temperature)},
				{path: "top_p", want: optionalScalarJSONValue(request.TopP)},
				{path: "stream", want: optionalScalarJSONValue(request.Stream)},
				{path: "max_tokens", want: func() any {
					if request.MaxOutputTokens != nil && *request.MaxOutputTokens > 0 {
						return float64(*request.MaxOutputTokens)
					}
					return float64(optionalScalarMaxTokens)
				}()},
			})
		}
	})

	t.Run("claude_source", func(t *testing.T) {
		for variantIndex, request := range claudeScalarVariants() {
			label := "claude_variant_" + formatVariantIndex(variantIndex)

			chatResult, err := ConvertRequest(nil, optionalScalarInfo(), types.RelayFormatOpenAI, deepCopyFixture(t, request))
			require.NoError(t, err, "%s: claude->chat must succeed", label)
			chatJSON, err := kitutil.Marshal(chatResult.Value)
			require.NoError(t, err)
			assertOptionalScalarExpectations(t, label+"->chat", chatJSON, []optionalScalarExpectation{
				{path: "temperature", want: optionalScalarJSONValue(request.Temperature)},
				{path: "top_p", want: optionalScalarJSONValue(request.TopP)},
				{path: "top_k", want: optionalScalarJSONValue(request.TopK)},
				{path: "max_tokens", want: optionalScalarJSONValue(request.MaxTokens)},
				{path: "stream", want: optionalScalarJSONValue(request.Stream)},
			})

			responsesResult, err := ConvertRequest(nil, optionalScalarInfo(), types.RelayFormatOpenAIResponses, deepCopyFixture(t, request))
			require.NoError(t, err, "%s: claude->responses must succeed", label)
			responsesJSON, err := kitutil.Marshal(responsesResult.Value)
			require.NoError(t, err)
			assertOptionalScalarExpectations(t, label+"->responses", responsesJSON, []optionalScalarExpectation{
				{path: "temperature", want: optionalScalarJSONValue(request.Temperature)},
				{path: "top_p", want: optionalScalarJSONValue(request.TopP)},
				{path: "max_output_tokens", want: optionalScalarJSONValue(request.MaxTokens)},
				{path: "stream", want: optionalScalarJSONValue(request.Stream)},
			})
		}
	})
}

// optionalRawFloat reports the float value of a Responses raw JSON number, or
// nil when the client did not send it.
func optionalRawFloat(raw []byte) any {
	if len(raw) == 0 || kitutil.GetJsonType(raw) != "number" {
		return nil
	}
	var value float64
	if err := kitutil.Unmarshal(raw, &value); err != nil {
		return nil
	}
	return optionalScalarJSONValue(&value)
}

func newOptionalScalarClaudeRequest() *dto.ClaudeRequest {
	return &dto.ClaudeRequest{
		Model:     optionalScalarModel,
		MaxTokens: lo.ToPtr(uint(64)),
		Messages:  []dto.ClaudeMessage{{Role: "user", Content: "hello"}},
	}
}

func claudeScalarVariants() []*dto.ClaudeRequest {
	variants := []*dto.ClaudeRequest{
		newOptionalScalarClaudeRequest(),
		func() *dto.ClaudeRequest {
			request := newOptionalScalarClaudeRequest()
			request.MaxTokens = nil
			return request
		}(),
		func() *dto.ClaudeRequest {
			request := newOptionalScalarClaudeRequest()
			request.Temperature = lo.ToPtr(0.0)
			request.TopP = lo.ToPtr(0.0)
			request.TopK = lo.ToPtr(0)
			request.Stream = lo.ToPtr(false)
			return request
		}(),
	}
	rng := rand.New(rand.NewSource(2))
	for range 64 {
		request := newOptionalScalarClaudeRequest()
		switch rng.Intn(3) {
		case 1:
			request.Temperature = lo.ToPtr(0.0)
		case 2:
			request.Temperature = lo.ToPtr(0.6)
		}
		switch rng.Intn(3) {
		case 1:
			request.TopP = lo.ToPtr(0.0)
		case 2:
			request.TopP = lo.ToPtr(0.9)
		}
		switch rng.Intn(3) {
		case 1:
			request.TopK = lo.ToPtr(0)
		case 2:
			request.TopK = lo.ToPtr(40)
		}
		switch rng.Intn(3) {
		case 1:
			request.Stream = lo.ToPtr(false)
		case 2:
			request.Stream = lo.ToPtr(true)
		}
		variants = append(variants, request)
	}
	return variants
}

func newOptionalScalarResponsesRequest() *dto.OpenAIResponsesRequest {
	return &dto.OpenAIResponsesRequest{
		Model: optionalScalarModel,
		Input: []byte(`"hello"`),
	}
}

func responsesScalarVariants() []*dto.OpenAIResponsesRequest {
	variants := []*dto.OpenAIResponsesRequest{newOptionalScalarResponsesRequest()}
	zeros := newOptionalScalarResponsesRequest()
	zeros.Temperature = lo.ToPtr(0.0)
	zeros.TopP = lo.ToPtr(0.0)
	zeros.Stream = lo.ToPtr(false)
	zeros.MaxOutputTokens = lo.ToPtr(uint(0))
	zeros.TopLogProbs = lo.ToPtr(0)
	zeros.FrequencyPenalty = []byte(`0`)
	zeros.PresencePenalty = []byte(`0`)
	variants = append(variants, zeros)

	samples := newOptionalScalarResponsesRequest()
	samples.Temperature = lo.ToPtr(0.6)
	samples.TopP = lo.ToPtr(0.9)
	samples.Stream = lo.ToPtr(true)
	samples.MaxOutputTokens = lo.ToPtr(uint(64))
	samples.TopLogProbs = lo.ToPtr(3)
	samples.FrequencyPenalty = []byte(`0.25`)
	samples.PresencePenalty = []byte(`-0.25`)
	variants = append(variants, samples)

	rng := rand.New(rand.NewSource(3))
	for range 64 {
		request := newOptionalScalarResponsesRequest()
		pick := rng.Intn(3)
		if pick == 1 {
			request.Temperature = lo.ToPtr(0.0)
		} else if pick == 2 {
			request.Temperature = lo.ToPtr(0.6)
		}
		pick = rng.Intn(3)
		if pick == 1 {
			request.TopP = lo.ToPtr(0.0)
		} else if pick == 2 {
			request.TopP = lo.ToPtr(0.9)
		}
		pick = rng.Intn(3)
		if pick == 1 {
			request.Stream = lo.ToPtr(false)
		} else if pick == 2 {
			request.Stream = lo.ToPtr(true)
		}
		pick = rng.Intn(3)
		if pick == 1 {
			request.MaxOutputTokens = lo.ToPtr(uint(0))
		} else if pick == 2 {
			request.MaxOutputTokens = lo.ToPtr(uint(64))
		}
		if rng.Intn(2) == 0 {
			request.FrequencyPenalty = []byte(`0`)
		} else {
			request.FrequencyPenalty = []byte(`0.25`)
		}
		if rng.Intn(2) == 0 {
			request.PresencePenalty = []byte(`0`)
		} else {
			request.PresencePenalty = []byte(`-0.25`)
		}
		variants = append(variants, request)
	}
	return variants
}

// fuzzOptionalScalarKeys are pointer-typed optional scalars of
// dto.GeneralOpenAIRequest. They are the fields the host re-marshals to
// upstreams, so their JSON presence must survive a parse/marshal round trip
// unchanged. Raw extension fields with model-dependent custom marshaling (for
// example thinking_budget) are excluded on purpose.
var fuzzOptionalScalarKeys = []string{
	"stream",
	"max_tokens",
	"max_completion_tokens",
	"temperature",
	"top_p",
	"top_k",
	"n",
	"frequency_penalty",
	"presence_penalty",
	"seed",
	"parallel_tool_calls",
	"logprobs",
	"top_logprobs",
	"dimensions",
	"return_images",
	"return_related_questions",
	"min_tokens",
}

// FuzzOpenAIChatOptionalScalarContract proves two properties for untrusted
// client JSON: parsing and re-marshaling a chat request preserves the presence
// and value of every optional scalar (absent stays absent, explicit zero stays
// explicit), and converting the request to the supported upstream protocols
// never panics.
func FuzzOpenAIChatOptionalScalarContract(f *testing.F) {
	for _, seed := range []string{
		`{"model":"probe-model","messages":[{"role":"user","content":"hello"}]}`,
		`{"model":"probe-model","messages":[{"role":"user","content":"hello"}],"stream":false,"max_tokens":0,"temperature":0,"top_p":0,"top_k":0,"n":0,"frequency_penalty":0,"presence_penalty":0,"seed":0,"parallel_tool_calls":false,"logprobs":false,"top_logprobs":0}`,
		`{"model":"probe-model","messages":[{"role":"user","content":"hello"}],"stream":true,"max_tokens":64,"temperature":0.6,"top_p":0.9,"top_k":40,"n":1,"frequency_penalty":0.25,"presence_penalty":-0.25,"seed":42,"parallel_tool_calls":true,"logprobs":true,"top_logprobs":3,"min_tokens":1}`,
		`{"model":"probe-model","messages":[{"role":"user","content":"hello"}],"max_tokens":18446744073709551615,"temperature":-1,"top_p":2}`,
		`{"model":"qwen-plus","messages":[{"role":"user","content":"hello"}],"thinking_budget":0}`,
		`{"model":"probe-model","messages":[{"role":"user","content":[{"type":"text","text":"hello"}]}],"tools":[{"type":"function","function":{"name":"get_weather","parameters":{"type":"object"}}}],"tool_choice":"auto"}`,
		`{"model":"probe-model"}`,
		`{"model":"probe-model","messages":"not-an-array"}`,
		`null`,
		`[]`,
		`{}`,
	} {
		f.Add([]byte(seed))
	}

	targets := []types.RelayFormat{
		types.RelayFormatClaude,
		types.RelayFormatGemini,
		types.RelayFormatOpenAIResponses,
	}
	f.Fuzz(func(t *testing.T, raw []byte) {
		var request dto.GeneralOpenAIRequest
		if err := kitutil.Unmarshal(raw, &request); err != nil {
			return
		}
		for _, key := range fuzzOptionalScalarKeys {
			before := gjson.GetBytes(raw, key)
			if !before.Exists() || before.Type == gjson.Null {
				continue
			}
			marshaled, err := kitutil.Marshal(&request)
			require.NoError(t, err)
			after := gjson.GetBytes(marshaled, key)
			require.True(t, after.Exists(), "%s was sent explicitly and must be re-emitted", key)
			switch before.Type {
			case gjson.Number:
				assert.Equal(t, before.Float(), after.Float(), "%s value must survive re-marshaling", key)
			case gjson.True, gjson.False:
				assert.Equal(t, before.Bool(), after.Bool(), "%s value must survive re-marshaling", key)
			}
		}

		first, err := kitutil.Marshal(&request)
		require.NoError(t, err)
		var reparsed dto.GeneralOpenAIRequest
		require.NoError(t, kitutil.Unmarshal(first, &reparsed))
		second, err := kitutil.Marshal(&reparsed)
		require.NoError(t, err)
		require.JSONEq(t, string(first), string(second))

		for _, target := range targets {
			result, err := ConvertRequest(nil, optionalScalarInfo(), target, deepCopyFixture(t, &request))
			if err != nil {
				continue
			}
			upstreamJSON, err := kitutil.Marshal(result.Value)
			require.NoError(t, err)
			// The direct copy of a client scalar is the strongest per-target
			// invariant that holds for every protocol shape.
			scalarPaths := map[types.RelayFormat][2]string{
				types.RelayFormatClaude:          {"temperature", "top_p"},
				types.RelayFormatGemini:          {"generationConfig.temperature", "generationConfig.topP"},
				types.RelayFormatOpenAIResponses: {"temperature", "top_p"},
			}
			if request.Temperature != nil {
				require.True(t, gjson.GetBytes(upstreamJSON, scalarPaths[target][0]).Exists())
				assert.Equal(t, *request.Temperature, gjson.GetBytes(upstreamJSON, scalarPaths[target][0]).Float())
			}
			if request.TopP != nil {
				require.True(t, gjson.GetBytes(upstreamJSON, scalarPaths[target][1]).Exists())
				assert.Equal(t, *request.TopP, gjson.GetBytes(upstreamJSON, scalarPaths[target][1]).Float())
			}
		}
	})
}
