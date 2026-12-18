package constant

import (
	"testing"

	"github.com/stretchr/testify/assert"
)

func TestPath2RelayMode(t *testing.T) {
	tests := []struct {
		path string
		want int
	}{
		{path: "/v1/alpha/search", want: RelayModeAlphaSearch},
		{path: "/v1/alpha/search?foo=1", want: RelayModeAlphaSearch},
		{path: "/v1/tools/search", want: RelayModeToolsSearch},
		{path: "/v1/tools/fetch", want: RelayModeToolsFetch},
	}
	for _, tt := range tests {
		t.Run(tt.path, func(t *testing.T) {
			assert.Equal(t, tt.want, Path2RelayMode(tt.path))
		})
	}
}

func TestPath2RelayModeClaudeMessages(t *testing.T) {
	assert.Equal(t, RelayModeClaude, Path2RelayMode("/v1/messages"))
	assert.Equal(t, RelayModeClaude, Path2RelayMode("/v1/messages?beta=true"))
}

func TestBuildEndpointURL(t *testing.T) {
	tests := []struct {
		name string
		base string
		kind EndpointKind
		want string
	}{
		{"bare base gets the fixed path", "https://api.deepseek.com", EndpointOpenAIChat, "https://api.deepseek.com/v1/chat/completions"},
		{"trailing slash is ignored", "https://api.deepseek.com/", EndpointOpenAIResponses, "https://api.deepseek.com/v1/responses"},
		{"v1 base is not doubled", "https://api.moonshot.cn/v1", EndpointOpenAIChat, "https://api.moonshot.cn/v1/chat/completions"},
		{"v1 responses base is not doubled", "https://api.openai.com/v1", EndpointOpenAIResponses, "https://api.openai.com/v1/responses"},
		{"ark v3 base", "https://ark.cn-beijing.volces.com/api/v3", EndpointOpenAIChat, "https://ark.cn-beijing.volces.com/api/v3/chat/completions"},
		{"zhipu v4 base", "https://open.bigmodel.cn/api/paas/v4", EndpointOpenAIChat, "https://open.bigmodel.cn/api/paas/v4/chat/completions"},
		{"embeddings bare base", "https://api.deepseek.com", EndpointOpenAIEmbeddings, "https://api.deepseek.com/v1/embeddings"},
		{"embeddings v1 base is not doubled", "https://api.moonshot.cn/v1", EndpointOpenAIEmbeddings, "https://api.moonshot.cn/v1/embeddings"},
		{"embeddings ark v3 base", "https://ark.cn-beijing.volces.com/api/v3", EndpointOpenAIEmbeddings, "https://ark.cn-beijing.volces.com/api/v3/embeddings"},
		{"rerank bare base", "https://api.jina.ai", EndpointOpenAIRerank, "https://api.jina.ai/v1/rerank"},
		{"rerank v1 base is not doubled", "https://api.siliconflow.cn/v1", EndpointOpenAIRerank, "https://api.siliconflow.cn/v1/rerank"},
		{"image generation bare base", "https://api.openai.com", EndpointOpenAIImageGeneration, "https://api.openai.com/v1/images/generations"},
		{"image generation v1 base is not doubled", "https://api.moonshot.cn/v1", EndpointOpenAIImageGeneration, "https://api.moonshot.cn/v1/images/generations"},
		{"image edit v1 base is not doubled", "https://api.openai.com/v1", EndpointOpenAIImageEdit, "https://api.openai.com/v1/images/edits"},
		{"image edit v3 base", "https://ark.cn-beijing.volces.com/api/v3", EndpointOpenAIImageEdit, "https://ark.cn-beijing.volces.com/api/v3/images/edits"},
		{"anthropic base", "https://api.deepseek.com/anthropic", EndpointAnthropicMessages, "https://api.deepseek.com/anthropic/v1/messages"},
		{"anthropic v1 base", "https://api.anthropic.com/v1", EndpointAnthropicMessages, "https://api.anthropic.com/v1/messages"},
		{"gemini bare base uses the converted chat path", "https://api.deepseek.com", EndpointGeminiGenerateContent, "https://api.deepseek.com/v1/chat/completions"},
		{"gemini v1 base is not doubled", "https://api.moonshot.cn/v1", EndpointGeminiGenerateContent, "https://api.moonshot.cn/v1/chat/completions"},
		{"empty base", "", EndpointOpenAIChat, ""},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			assert.Equal(t, tt.want, BuildEndpointURL(tt.base, tt.kind))
		})
	}
}

func TestEndpointPathInputOnlyEndpoints(t *testing.T) {
	assert.Equal(t, "/v1/embeddings", EndpointPath(EndpointOpenAIEmbeddings))
	assert.Equal(t, "/v1/rerank", EndpointPath(EndpointOpenAIRerank))
	assert.Equal(t, "/v1/images/generations", EndpointPath(EndpointOpenAIImageGeneration))
	assert.Equal(t, "/v1/images/edits", EndpointPath(EndpointOpenAIImageEdit))
}

func TestEndpointPathGeminiGenerateContent(t *testing.T) {
	// Gemini generateContent is relayed upstream through the OpenAI-compatible
	// chat endpoint after the adaptor converts the request and response.
	assert.Equal(t, "/v1/chat/completions", EndpointPath(EndpointGeminiGenerateContent))
}

func TestFilterAnthropicBetaValues(t *testing.T) {
	values := []string{"context-1m-2025-08-07, extended-cache-ttl-2025-04-11", "unknown-beta-2099"}
	assert.Equal(t, []string{"context-1m-2025-08-07", "extended-cache-ttl-2025-04-11"},
		FilterAnthropicBetaValues(values, true))
	assert.Equal(t, []string{"extended-cache-ttl-2025-04-11"},
		FilterAnthropicBetaValues(values, false), "an unpriced 1M window drops the beta")
	assert.Empty(t, FilterAnthropicBetaValues([]string{"unknown-beta-2099"}, true))
}
