package common

import (
	"context"
	"encoding/json"
	"net/http/httptest"
	"testing"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/constant"
	"github.com/QuantumNous/new-api/relaykit/dto"
	"github.com/QuantumNous/new-api/relaykit/relayconvert"
	"github.com/QuantumNous/new-api/relaykit/relayconvert/convmeta"
	"github.com/QuantumNous/new-api/relaykit/types"
	"github.com/gin-gonic/gin"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func TestRelayInfoGetFinalRequestRelayFormatPrefersExplicitFinal(t *testing.T) {
	info := &RelayInfo{
		RelayFormat:             types.RelayFormatOpenAI,
		RequestConversionChain:  []types.RelayFormat{types.RelayFormatOpenAI, types.RelayFormatClaude},
		FinalRequestRelayFormat: types.RelayFormatOpenAIResponses,
	}

	require.Equal(t, types.RelayFormat(types.RelayFormatOpenAIResponses), info.GetFinalRequestRelayFormat())
}

func TestRelayInfoGetFinalRequestRelayFormatFallsBackToConversionChain(t *testing.T) {
	info := &RelayInfo{
		RelayFormat:            types.RelayFormatOpenAI,
		RequestConversionChain: []types.RelayFormat{types.RelayFormatOpenAI, types.RelayFormatClaude},
	}

	require.Equal(t, types.RelayFormat(types.RelayFormatClaude), info.GetFinalRequestRelayFormat())
}

func TestRelayInfoGetFinalRequestRelayFormatFallsBackToRelayFormat(t *testing.T) {
	info := &RelayInfo{
		RelayFormat: types.RelayFormatGemini,
	}

	require.Equal(t, types.RelayFormat(types.RelayFormatGemini), info.GetFinalRequestRelayFormat())
}

func TestRelayInfoGetFinalRequestRelayFormatNilReceiver(t *testing.T) {
	var info *RelayInfo
	require.Equal(t, types.RelayFormat(""), info.GetFinalRequestRelayFormat())
}

func TestRelayInfoMetaTypedNilReceiver(t *testing.T) {
	var info *RelayInfo
	var meta convmeta.Meta = info

	assert.Empty(t, meta.GetOriginModelName())
	assert.Empty(t, meta.GetUpstreamModelName())
	assert.False(t, meta.HasChannelMeta())
	assert.Zero(t, meta.GetChannelID())
	assert.Zero(t, meta.GetChannelType())
	assert.False(t, meta.GetIsStream())
	assert.Empty(t, meta.GetReasoningEffort())
	assert.Nil(t, meta.ReasoningState())
	assert.Zero(t, meta.GetEstimatePromptTokens())
	assert.Zero(t, meta.GetSendResponseCount())

	assert.NotPanics(t, func() {
		meta.SetReasoningEffort("high")
		meta.IncrSendResponseCount()
		meta.AppendRequestConversion(types.RelayFormatClaude)
		meta.SetResponsesToolState(&convmeta.ResponsesToolState{})
	})
	assert.Nil(t, meta.ResponsesToolState())

	firstState := meta.EnsureClaudeConvertInfo()
	secondState := meta.EnsureClaudeConvertInfo()
	require.NotNil(t, firstState)
	require.NotNil(t, secondState)
	assert.Equal(t, convmeta.LastMessageTypeNone, firstState.LastMessagesType)
	assert.NotSame(t, firstState, secondState)

	firstOptions := meta.ConvOptions()
	secondOptions := meta.ConvOptions()
	require.NotNil(t, firstOptions)
	require.NotNil(t, secondOptions)
	assert.NotSame(t, firstOptions, secondOptions)
	assert.NotNil(t, firstOptions.Claude.DefaultMaxTokens)
	assert.NotNil(t, firstOptions.Gemini.SupportsImagine)
	assert.NotNil(t, firstOptions.Gemini.SafetySetting)
	assert.NotNil(t, firstOptions.PreserveThinkingSuffix)
	assert.NotNil(t, firstOptions.PreserveEffortTail)
}

func TestRelayInfoResponsesToolStateRoundTrip(t *testing.T) {
	info := &RelayInfo{}
	state := &convmeta.ResponsesToolState{CustomToolNames: map[string]struct{}{"exec": {}}}

	info.SetResponsesToolState(state)
	assert.Same(t, state, info.ResponsesToolState())
	assert.True(t, convmeta.ResponsesToolStateOf(info).IsCustomTool("exec"))

	info.SetResponsesToolState(nil)
	assert.Nil(t, info.ResponsesToolState())
	assert.False(t, convmeta.ResponsesToolStateOf(info).IsCustomTool("exec"))
}

func TestGenRelayInfoCapturesRequestReasoningEffort(t *testing.T) {
	gin.SetMode(gin.TestMode)
	tests := []struct {
		name        string
		path        string
		relayFormat types.RelayFormat
		request     dto.Request
		expected    string
	}{
		{
			name:        "OpenAI chat top-level effort",
			path:        "/v1/chat/completions",
			relayFormat: types.RelayFormatOpenAI,
			request:     &dto.GeneralOpenAIRequest{Model: "gpt-5.6-sol", ReasoningEffort: " high "},
			expected:    "high",
		},
		{
			name:        "OpenRouter nested chat effort",
			path:        "/v1/chat/completions",
			relayFormat: types.RelayFormatOpenAI,
			request:     &dto.GeneralOpenAIRequest{Model: "anthropic/claude", Reasoning: json.RawMessage(`{"effort":"xhigh"}`)},
			expected:    "xhigh",
		},
		{
			name:        "OpenAI Responses effort",
			path:        "/v1/responses",
			relayFormat: types.RelayFormatOpenAIResponses,
			request:     &dto.OpenAIResponsesRequest{Model: "gpt-5.6-sol", Reasoning: &dto.Reasoning{Effort: "max"}},
			expected:    "max",
		},
		{
			name:        "explicit none is preserved",
			path:        "/v1/responses",
			relayFormat: types.RelayFormatOpenAIResponses,
			request:     &dto.OpenAIResponsesRequest{Model: "gpt-5.6-sol", Reasoning: &dto.Reasoning{Effort: "none"}},
			expected:    "none",
		},
		{
			name:        "non-string nested effort is ignored",
			path:        "/v1/chat/completions",
			relayFormat: types.RelayFormatOpenAI,
			request:     &dto.GeneralOpenAIRequest{Model: "anthropic/claude", Reasoning: json.RawMessage(`{"effort":42}`)},
			expected:    "",
		},
		{
			name:        "Claude output config effort",
			path:        "/v1/messages",
			relayFormat: types.RelayFormatClaude,
			request:     &dto.ClaudeRequest{Model: "claude-opus-4-7", OutputConfig: json.RawMessage(`{"effort":"medium"}`)},
			expected:    "medium",
		},
		{
			name:        "Gemini thinking level",
			path:        "/v1beta/models/gemini-3-pro:generateContent",
			relayFormat: types.RelayFormatGemini,
			request: &dto.GeminiChatRequest{GenerationConfig: dto.GeminiChatGenerationConfig{
				ThinkingConfig: &dto.GeminiThinkingConfig{ThinkingLevel: "low"},
			}},
			expected: "low",
		},
		{
			name:        "Gemini uppercase enum thinking level is canonicalized",
			path:        "/v1beta/models/gemini-3.7-flash:generateContent",
			relayFormat: types.RelayFormatGemini,
			request: &dto.GeminiChatRequest{GenerationConfig: dto.GeminiChatGenerationConfig{
				ThinkingConfig: &dto.GeminiThinkingConfig{ThinkingLevel: " MEDIUM "},
			}},
			expected: "medium",
		},
		{
			name:        "Gemini unknown thinking level is recorded as sent",
			path:        "/v1beta/models/gemini-3.7-flash:generateContent",
			relayFormat: types.RelayFormatGemini,
			request: &dto.GeminiChatRequest{GenerationConfig: dto.GeminiChatGenerationConfig{
				ThinkingConfig: &dto.GeminiThinkingConfig{ThinkingLevel: "ULTRA"},
			}},
			expected: "ULTRA",
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			ctx, _ := gin.CreateTestContext(httptest.NewRecorder())
			ctx.Request = httptest.NewRequest("POST", tt.path, nil)

			info, err := GenRelayInfo(ctx, tt.relayFormat, tt.request, nil)
			require.NoError(t, err)
			assert.Equal(t, tt.expected, info.ReasoningEffort)
		})
	}
}

func TestGenRelayInfoKeepsOriginAndLeavesBillingUnset(t *testing.T) {
	gin.SetMode(gin.TestMode)
	ctx, _ := gin.CreateTestContext(httptest.NewRecorder())
	ctx.Request = httptest.NewRequest("POST", "/v1/chat/completions", nil)
	const model = "qwen3.8-max@thinking:on@temperature:0.2"
	ctx.Set("original_model", model)

	info, err := GenRelayInfo(ctx, types.RelayFormatOpenAI, &dto.GeneralOpenAIRequest{Model: model}, nil)
	require.NoError(t, err)
	assert.Equal(t, model, info.OriginModelName)
	assert.Empty(t, info.BillingModelName)
	assert.Equal(t, model, info.GetBillingModelName())
}

func TestInitChannelMetaRestoresRequestReasoningEffortForRetry(t *testing.T) {
	gin.SetMode(gin.TestMode)
	ctx, _ := gin.CreateTestContext(httptest.NewRecorder())
	ctx.Request = httptest.NewRequest("POST", "/v1/responses", nil)
	request := &dto.OpenAIResponsesRequest{
		Model:     "gpt-5.6-sol",
		Reasoning: &dto.Reasoning{Effort: "max"},
	}
	info, err := GenRelayInfo(ctx, types.RelayFormatOpenAIResponses, request, nil)
	require.NoError(t, err)

	info.SetReasoningEffort("high")
	info.InitChannelMeta(ctx)
	assert.Equal(t, "max", info.ReasoningEffort)

	info.SetReasoningEffort("low")
	info.InitChannelMeta(ctx)
	assert.Equal(t, "max", info.ReasoningEffort)
}

func TestInitChannelMetaAppliesAdvancedCustomRoutePassThrough(t *testing.T) {
	gin.SetMode(gin.TestMode)
	advancedCustom := &dto.AdvancedCustomConfig{
		Routes: []dto.AdvancedCustomRoute{
			{
				IncomingPath:           "/v1/chat/completions",
				UpstreamPath:           "/v1/chat/completions",
				Models:                 []string{"native-model"},
				PassThroughBodyEnabled: true,
			},
			{
				IncomingPath: "/v1/chat/completions",
				UpstreamPath: "/v1/messages",
				Converter:    relayconvert.ConverterOpenAIChatToClaudeMessages,
			},
		},
	}
	require.NoError(t, advancedCustom.Validate())

	tests := []struct {
		name            string
		channelType     int
		channelSetting  dto.ChannelSettings
		model           string
		wantPassThrough bool
		wantEffort      string
	}{
		{
			name:            "matched route enables pass-through and drops reasoning effort",
			channelType:     constant.ChannelTypeAdvancedCustom,
			model:           "native-model",
			wantPassThrough: true,
			wantEffort:      "",
		},
		{
			name:            "fallback converter route keeps conversion",
			channelType:     constant.ChannelTypeAdvancedCustom,
			model:           "other-model",
			wantPassThrough: false,
			wantEffort:      "high",
		},
		{
			name:            "channel-level pass-through still applies to converter route",
			channelType:     constant.ChannelTypeAdvancedCustom,
			channelSetting:  dto.ChannelSettings{PassThroughBodyEnabled: true},
			model:           "other-model",
			wantPassThrough: true,
			wantEffort:      "",
		},
		{
			name:            "route flag is ignored for other channel types",
			channelType:     constant.ChannelTypeOpenAI,
			model:           "native-model",
			wantPassThrough: false,
			wantEffort:      "high",
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			ctx, _ := gin.CreateTestContext(httptest.NewRecorder())
			ctx.Request = httptest.NewRequest("POST", "/v1/chat/completions", nil)
			ctx.Set("original_model", tt.model)
			common.SetContextKey(ctx, constant.ContextKeyChannelType, tt.channelType)
			common.SetContextKey(ctx, constant.ContextKeyChannelSetting, tt.channelSetting)
			common.SetContextKey(ctx, constant.ContextKeyChannelOtherSetting, dto.ChannelOtherSettings{AdvancedCustom: advancedCustom})

			info, err := GenRelayInfo(ctx, types.RelayFormatOpenAI, &dto.GeneralOpenAIRequest{Model: tt.model, ReasoningEffort: "high"}, nil)
			require.NoError(t, err)

			info.InitChannelMeta(ctx)

			assert.Equal(t, tt.wantPassThrough, info.ChannelSetting.PassThroughBodyEnabled)
			assert.Equal(t, tt.wantEffort, info.ReasoningEffort)
		})
	}
}

func TestInitChannelMetaResetsPerAttemptStreamStateAndPreservesRequestState(t *testing.T) {
	gin.SetMode(gin.TestMode)
	ctx, _ := gin.CreateTestContext(httptest.NewRecorder())
	ctx.Request = httptest.NewRequest("POST", "/v1/chat/completions", nil)

	info, err := GenRelayInfo(ctx, types.RelayFormatOpenAI, &dto.GeneralOpenAIRequest{Model: "gpt-test"}, nil)
	require.NoError(t, err)

	claudeState := relayconvert.NewClaudeToChatStreamState()
	_, err = claudeState.ConvertChunk(&dto.ClaudeResponse{
		Type:  "content_block_start",
		Index: ptr(7),
		ContentBlock: &dto.ClaudeMediaMessage{
			Type: "tool_use",
			Id:   "toolu_1",
			Name: "lookup",
		},
	})
	require.NoError(t, err)
	_, err = claudeState.ConvertChunk(&dto.ClaudeResponse{
		Type:  "content_block_delta",
		Index: ptr(7),
		Delta: &dto.ClaudeMediaMessage{
			Type:        "input_json_delta",
			PartialJson: ptr(`{"q":"x"}`),
		},
	})
	require.NoError(t, err)

	geminiState, err := relayconvert.NewResponseStreamState(types.RelayFormatOpenAI, types.RelayFormatGemini, relayconvert.ResponseStreamOptions{
		ID:    "chatcmpl_1",
		Model: "gpt-test",
	})
	require.NoError(t, err)

	info.SendResponseCount = 3
	info.ClaudeToChatStreamState = claudeState
	info.ChatToGeminiStreamState = geminiState
	info.LastError = types.NewError(assert.AnError, types.ErrorCodeBadResponseBody)
	info.StreamStatus = NewStreamStatus()
	info.StreamStatus.RecordError("attempt 1 soft error")
	info.RecordConversionDiagnostics(context.Background(), []types.ConversionDiagnostic{{
		Code:     "test.loss",
		Message:  "attempt 1 conversion loss",
		Severity: types.ConversionDiagnosticWarning,
		From:     types.RelayFormatClaude,
		To:       types.RelayFormatOpenAI,
	}})

	info.InitChannelMeta(ctx)

	assert.Zero(t, info.SendResponseCount)
	assert.Nil(t, info.ClaudeToChatStreamState)
	assert.Nil(t, info.ChatToGeminiStreamState)

	require.NotNil(t, info.StreamStatus)
	assert.True(t, info.StreamStatus.HasErrors())
	assert.Equal(t, 1, info.StreamStatus.TotalErrorCount())
	diagnostics := info.ConversionDiagnostics()
	require.Len(t, diagnostics, 1)
	assert.Equal(t, "test.loss", diagnostics[0].Code)
	require.NotNil(t, info.LastError)

	freshClaude := relayconvert.NewClaudeToChatStreamState()
	_, err = freshClaude.ConvertChunk(&dto.ClaudeResponse{
		Type:  "content_block_delta",
		Index: ptr(7),
		Delta: &dto.ClaudeMediaMessage{
			Type:        "input_json_delta",
			PartialJson: ptr(`{"q":"x"}`),
		},
	})
	require.Error(t, err)
	assert.Contains(t, err.Error(), "unknown content block index")

	info.IncrSendResponseCount()
	responses := relayconvert.StreamResponseOpenAI2Claude(&dto.ChatCompletionsStreamResponse{
		Id:    "chatcmpl_retry",
		Model: "gpt-test",
		Choices: []dto.ChatCompletionsStreamResponseChoice{{
			Delta: dto.ChatCompletionsStreamResponseChoiceDelta{Content: ptr("hello")},
		}},
	}, info)
	require.NotEmpty(t, responses)
	assert.Equal(t, "message_start", responses[0].Type)
}

func ptr[T any](value T) *T {
	return &value
}

// TestConversionRouteMatchesExplicitPath is a differential test between the two
// protocol-conversion entry points the relay layer relies on:
//
//   - relayconvert.ConvertRequest resolves the registry route for
//     (client format -> target format);
//   - relayconvert.ConvertRequestVia executes an explicit hop list.
//
// Both must run the same converters in the same order and produce byte-identical
// upstream JSON for a corpus of well-formed requests; otherwise a retry that
// takes the explicit path would send a different request than the first attempt.
// The test also compares the host RelayInfo bookkeeping written through the
// convmeta.Meta bridge: the request conversion chain and the final request relay
// format drive usage attribution and Claude-specific usage accounting, so a
// registry step that is not recorded would silently bill the wrong protocol.
func TestConversionRouteMatchesExplicitPath(t *testing.T) {
	clientRequests := map[types.RelayFormat]string{
		types.RelayFormatOpenAI: `{
			"model": "gpt-test",
			"max_tokens": 64,
			"temperature": 0.2,
			"stream": true,
			"messages": [
				{"role": "system", "content": "Be concise."},
				{"role": "user", "content": "Hello"}
			]
		}`,
		types.RelayFormatClaude: `{
			"model": "claude-test",
			"max_tokens": 64,
			"temperature": 0.2,
			"stream": true,
			"system": "Be concise.",
			"messages": [{"role": "user", "content": "Hello"}]
		}`,
		types.RelayFormatGemini: `{
			"model": "gemini-test",
			"systemInstruction": {"parts": [{"text": "Be concise."}]},
			"contents": [{"role": "user", "parts": [{"text": "Hello"}]}],
			"generationConfig": {"temperature": 0.2, "maxOutputTokens": 64}
		}`,
		types.RelayFormatOpenAIResponses: `{
			"model": "gpt-test",
			"instructions": "Be concise.",
			"input": "Hello",
			"max_output_tokens": 64,
			"temperature": 0.2,
			"stream": true
		}`,
	}

	// via lists the intermediate formats the registry route is expected to
	// compose, discovered from the documented converter qualities: direct routes
	// have one hop, text routes the registry declines to convert directly are
	// composed through OpenAI chat.
	routes := []struct {
		from   types.RelayFormat
		target types.RelayFormat
		via    []types.RelayFormat
	}{
		{from: types.RelayFormatOpenAI, target: types.RelayFormatClaude, via: []types.RelayFormat{types.RelayFormatClaude}},
		{from: types.RelayFormatOpenAI, target: types.RelayFormatGemini, via: []types.RelayFormat{types.RelayFormatGemini}},
		{from: types.RelayFormatOpenAI, target: types.RelayFormatOpenAIResponses, via: []types.RelayFormat{types.RelayFormatOpenAIResponses}},
		{from: types.RelayFormatClaude, target: types.RelayFormatOpenAI, via: []types.RelayFormat{types.RelayFormatOpenAI}},
		{from: types.RelayFormatClaude, target: types.RelayFormatOpenAIResponses, via: []types.RelayFormat{types.RelayFormatOpenAIResponses}},
		{from: types.RelayFormatClaude, target: types.RelayFormatGemini, via: []types.RelayFormat{types.RelayFormatOpenAI, types.RelayFormatGemini}},
		{from: types.RelayFormatGemini, target: types.RelayFormatOpenAI, via: []types.RelayFormat{types.RelayFormatOpenAI}},
		{from: types.RelayFormatGemini, target: types.RelayFormatClaude, via: []types.RelayFormat{types.RelayFormatOpenAI, types.RelayFormatClaude}},
		{from: types.RelayFormatGemini, target: types.RelayFormatOpenAIResponses, via: []types.RelayFormat{types.RelayFormatOpenAI, types.RelayFormatOpenAIResponses}},
		{from: types.RelayFormatOpenAIResponses, target: types.RelayFormatOpenAI, via: []types.RelayFormat{types.RelayFormatOpenAI}},
		{from: types.RelayFormatOpenAIResponses, target: types.RelayFormatClaude, via: []types.RelayFormat{types.RelayFormatClaude}},
		{from: types.RelayFormatOpenAIResponses, target: types.RelayFormatGemini, via: []types.RelayFormat{types.RelayFormatGemini}},
	}

	for _, route := range routes {
		name := string(route.from) + "_to_" + string(route.target)
		t.Run(name, func(t *testing.T) {
			raw := clientRequests[route.from]
			require.NotEmpty(t, raw, "missing client request fixture for %s", route.from)

			routeInfo := newConversionRelayInfo(route.from)
			routeResult, err := relayconvert.ConvertRequest(nil, routeInfo, route.target, decodeConversionRequest(t, route.from, raw))
			require.NoError(t, err, "registry route must be registered")
			routeJSON, err := common.Marshal(routeResult.Value)
			require.NoError(t, err)

			viaInfo := newConversionRelayInfo(route.from)
			viaPath := append([]types.RelayFormat{route.from}, route.via...)
			viaResult, err := relayconvert.ConvertRequestVia(nil, viaInfo, decodeConversionRequest(t, route.from, raw), viaPath...)
			require.NoError(t, err, "explicit hop path must be registered")
			viaJSON, err := common.Marshal(viaResult.Value)
			require.NoError(t, err)

			assert.Equal(t, route.from, routeResult.From)
			assert.Equal(t, route.target, routeResult.To)
			assert.Equal(t, routeResult.From, viaResult.From)
			assert.Equal(t, routeResult.To, viaResult.To)
			assert.Equal(t, routeResult.Steps, viaResult.Steps, "both entry points must run the same converters")
			assert.JSONEq(t, string(routeJSON), string(viaJSON), "both entry points must send the same upstream request")

			// The host records one hop per converter through AppendRequestConversion
			// and gets the client format -> target format chain from it.
			assert.Equal(t, routeInfo.RequestConversionChain, viaInfo.RequestConversionChain,
				"both entry points must record the same conversion chain")
			chain := routeInfo.RequestConversionChain
			require.NotEmpty(t, chain)
			assert.Equal(t, route.from, chain[0])
			assert.Equal(t, route.target, chain[len(chain)-1])
			for i := 1; i < len(chain); i++ {
				assert.NotEqual(t, chain[i-1], chain[i], "consecutive chain entries must not repeat")
			}
			assert.Equal(t, route.target, routeInfo.GetFinalRequestRelayFormat())
			assert.Equal(t, route.target, viaInfo.GetFinalRequestRelayFormat())
		})
	}
}

// newConversionRelayInfo mirrors the host state a relay attempt has when it
// converts a request: the client format is known, a channel and its upstream
// model are attached (Gemini requests carry the model in the URL, so converters
// read it from the channel meta), and the conversion chain starts at the client
// format.
func newConversionRelayInfo(format types.RelayFormat) *RelayInfo {
	info := &RelayInfo{
		RelayFormat:     format,
		ChannelMeta:     &ChannelMeta{UpstreamModelName: "upstream-model"},
		OriginModelName: "client-model",
	}
	info.InitRequestConversionChain()
	return info
}

// decodeConversionRequest builds the client request the conversion entry points
// infer their source format from. It decodes a fresh value on every call so the
// two conversion paths cannot see mutations made by the other.
func decodeConversionRequest(t *testing.T, format types.RelayFormat, raw string) any {
	t.Helper()
	switch format {
	case types.RelayFormatOpenAI:
		request := &dto.GeneralOpenAIRequest{}
		require.NoError(t, common.Unmarshal([]byte(raw), request))
		return request
	case types.RelayFormatClaude:
		request := &dto.ClaudeRequest{}
		require.NoError(t, common.Unmarshal([]byte(raw), request))
		return request
	case types.RelayFormatGemini:
		request := &dto.GeminiChatRequest{}
		require.NoError(t, common.Unmarshal([]byte(raw), request))
		return request
	case types.RelayFormatOpenAIResponses:
		request := &dto.OpenAIResponsesRequest{}
		require.NoError(t, common.Unmarshal([]byte(raw), request))
		return request
	default:
		t.Fatalf("unsupported relay format %q", format)
		return nil
	}
}
