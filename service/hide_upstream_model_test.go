package service

import (
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/constant"

	"github.com/gin-gonic/gin"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func hideModelTestContext(t *testing.T) *gin.Context {
	t.Helper()
	gin.SetMode(gin.TestMode)
	rec := httptest.NewRecorder()
	c, _ := gin.CreateTestContext(rec)
	c.Request = httptest.NewRequest(http.MethodPost, "/v1/chat/completions", nil)
	common.SetContextKey(c, constant.ContextKeyOriginalModel, "deepseek-v4.1-flash-1017")
	return c
}

func TestHideUpstreamModelNameJSON(t *testing.T) {
	c := hideModelTestContext(t)

	cases := []struct {
		name    string
		payload string
		want    string
	}{
		{
			name:    "chat",
			payload: `{"model":"opendesign/deepseek-v4.1-flash","choices":[]}`,
			want:    `{"model":"deepseek-v4.1-flash-1017","choices":[]}`,
		},
		{
			name:    "gemini native",
			payload: `{"modelVersion":"gemini-real","candidates":[]}`,
			want:    `{"modelVersion":"deepseek-v4.1-flash-1017","candidates":[]}`,
		},
		{
			name:    "responses",
			payload: `{"id":"resp_1","response":{"model":"upstream-real"}}`,
			want:    `{"id":"resp_1","response":{"model":"deepseek-v4.1-flash-1017"}}`,
		},
		{
			name:    "claude message",
			payload: `{"message":{"model":"upstream-real"}}`,
			want:    `{"message":{"model":"deepseek-v4.1-flash-1017"}}`,
		},
		{
			name:    "content untouched",
			payload: `{"model":"upstream-real","choices":[{"message":{"content":"{\"model\":\"upstream-real\"} is text"}}]}`,
			want:    `{"model":"deepseek-v4.1-flash-1017","choices":[{"message":{"content":"{\"model\":\"upstream-real\"} is text"}}]}`,
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got := HideUpstreamModelNameForContext(c, []byte(tc.payload))
			assert.Equal(t, tc.want, string(got))
		})
	}
}

func TestHideUpstreamModelNameSSE(t *testing.T) {
	c := hideModelTestContext(t)
	payload := []byte("event: message\ndata: {\"model\":\"upstream-real\",\"modelVersion\":\"gemini-real\"}\n\ndata: [DONE]\n\n")
	got := HideUpstreamModelNameSSEForContext(c, payload)
	assert.Equal(t, "event: message\ndata: {\"model\":\"deepseek-v4.1-flash-1017\",\"modelVersion\":\"deepseek-v4.1-flash-1017\"}\n\ndata: [DONE]\n\n", string(got))
}

func TestHideUpstreamModelNameWithoutRequestedModel(t *testing.T) {
	gin.SetMode(gin.TestMode)
	rec := httptest.NewRecorder()
	c, _ := gin.CreateTestContext(rec)
	c.Request = httptest.NewRequest(http.MethodPost, "/v1/chat/completions", nil)

	payload := []byte(`{"model":"upstream-real"}`)
	got := HideUpstreamModelNameForContext(c, payload)
	require.Equal(t, payload, got)
}
