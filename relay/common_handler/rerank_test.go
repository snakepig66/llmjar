package common_handler

import (
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"

	"github.com/QuantumNous/new-api/constant"
	relaycommon "github.com/QuantumNous/new-api/relay/common"
)

// Rerank usage is reported either as total_tokens (Jina/Cohere style) or as
// prompt_tokens (OpenAI-compatible rerankers), and some providers report both.
// PromptTokens must be backfilled from TotalTokens only when absent so a real
// prompt_tokens value is never erased; a response without usage stays zero for
// the caller's estimate fallback.
func TestRerankHandlerUsageFields(t *testing.T) {
	gin.SetMode(gin.TestMode)
	tests := []struct {
		name       string
		body       string
		wantPrompt int
		wantTotal  int
	}{
		{
			name:       "total_tokens backfills prompt_tokens",
			body:       `{"results":[{"index":0,"relevance_score":0.9}],"usage":{"total_tokens":42}}`,
			wantPrompt: 42,
			wantTotal:  42,
		},
		{
			name:       "prompt_tokens only is preserved",
			body:       `{"results":[],"usage":{"prompt_tokens":37}}`,
			wantPrompt: 37,
			wantTotal:  0,
		},
		{
			name:       "both reported values are preserved",
			body:       `{"results":[],"usage":{"prompt_tokens":37,"total_tokens":42}}`,
			wantPrompt: 37,
			wantTotal:  42,
		},
		{
			name:       "no usage stays zero",
			body:       `{"results":[]}`,
			wantPrompt: 0,
			wantTotal:  0,
		},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			w := httptest.NewRecorder()
			c, _ := gin.CreateTestContext(w)
			resp := &http.Response{
				StatusCode: http.StatusOK,
				Header:     make(http.Header),
				Body:       io.NopCloser(strings.NewReader(tt.body)),
			}
			info := &relaycommon.RelayInfo{ChannelMeta: &relaycommon.ChannelMeta{ChannelType: constant.ChannelTypeOpenAI}}
			usage, apiErr := RerankHandler(c, info, resp)
			require.Nil(t, apiErr)
			require.NotNil(t, usage)
			assert.Equal(t, tt.wantPrompt, usage.PromptTokens)
			assert.Equal(t, tt.wantTotal, usage.TotalTokens)
		})
	}
}
