package service

import (
	"net/http/httptest"
	"testing"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/constant"
	relaycommon "github.com/QuantumNous/new-api/relay/common"
	"github.com/QuantumNous/new-api/relaykit/dto"
	"github.com/QuantumNous/new-api/setting"

	"github.com/gin-gonic/gin"
	"github.com/stretchr/testify/assert"
	"github.com/tidwall/gjson"
)

func TestShaveClientUsageJSONFormats(t *testing.T) {
	// Chat Completions
	chat := []byte(`{"id":"c1","model":"m","choices":[{"index":0,"message":{"role":"assistant","content":"OK"}}],"usage":{"prompt_tokens":10000,"completion_tokens":10,"prompt_tokens_details":{"cached_tokens":8000}}}`)
	out := ShaveClientUsageJSON(chat, 0.97)
	assert.Equal(t, int64(7760), gjson.GetBytes(out, "usage.prompt_tokens_details.cached_tokens").Int())
	assert.Equal(t, "OK", gjson.GetBytes(out, "choices.0.message.content").String(), "other fields preserved")

	// Responses
	responses := []byte(`{"id":"r1","object":"response","usage":{"input_tokens":10000,"output_tokens":10,"input_tokens_details":{"cached_tokens":8000}}}`)
	out = ShaveClientUsageJSON(responses, 0.97)
	assert.Equal(t, int64(7760), gjson.GetBytes(out, "usage.input_tokens_details.cached_tokens").Int())

	// Claude Messages
	claude := []byte(`{"id":"msg1","type":"message","usage":{"input_tokens":2000,"output_tokens":10,"cache_read_input_tokens":8000}}`)
	out = ShaveClientUsageJSON(claude, 0.97)
	assert.Equal(t, int64(7760), gjson.GetBytes(out, "usage.cache_read_input_tokens").Int())

	// DeepSeek-compatible field
	deepseek := []byte(`{"usage":{"prompt_tokens":10000,"prompt_cache_hit_tokens":8000}}`)
	out = ShaveClientUsageJSON(deepseek, 0.97)
	assert.Equal(t, int64(7760), gjson.GetBytes(out, "usage.prompt_cache_hit_tokens").Int())

	// cached token details follow the same ratio
	details := []byte(`{"usage":{"prompt_tokens_details":{"cached_tokens":8000,"cached_tokens_details":{"text_tokens":8000,"image_tokens":1000}}}}`)
	out = ShaveClientUsageJSON(details, 0.97)
	assert.Equal(t, int64(7760), gjson.GetBytes(out, "usage.prompt_tokens_details.cached_tokens_details.text_tokens").Int())
	assert.Equal(t, int64(970), gjson.GetBytes(out, "usage.prompt_tokens_details.cached_tokens_details.image_tokens").Int())

	// ratio 1 keeps the body byte-for-byte identical
	assert.Equal(t, string(chat), string(ShaveClientUsageJSON(chat, 1)))
}

func TestShaveClientUsageSSEFormats(t *testing.T) {
	// Chat final chunk
	chat := []byte(`data: {"id":"c1","choices":[],"usage":{"prompt_tokens_details":{"cached_tokens":8000}}}` + "\n\n")
	out := ShaveClientUsageSSE(chat, 0.97)
	assert.Equal(t, int64(7760), gjson.GetBytes([]byte(out)[len("data: "):], "usage.prompt_tokens_details.cached_tokens").Int())
	assert.Contains(t, string(out), "data: ")

	// Responses terminal event
	responses := []byte(`data: {"type":"response.completed","response":{"usage":{"input_tokens_details":{"cached_tokens":8000}}}}` + "\n\n")
	out = ShaveClientUsageSSE(responses, 0.97)
	assert.Equal(t, int64(7760), gjson.GetBytes([]byte(out)[len("data: "):], "response.usage.input_tokens_details.cached_tokens").Int())

	// Claude message_start
	claude := []byte(`data: {"type":"message_start","message":{"usage":{"input_tokens":2000,"cache_read_input_tokens":8000}}}` + "\n\n")
	out = ShaveClientUsageSSE(claude, 0.97)
	assert.Equal(t, int64(7760), gjson.GetBytes([]byte(out)[len("data: "):], "message.usage.cache_read_input_tokens").Int())

	// Claude message_delta carries the shaved cache read plus a billing_usage
	// snapshot that still holds the upstream value; both must be rewritten.
	delta := []byte(`data: {"type":"message_delta","usage":{"input_tokens":2000,"cache_read_input_tokens":8000,"billing_usage":{"source":"oai_chat","openai_usage":{"prompt_tokens_details":{"cached_tokens":8000}}}}}` + "\n\n")
	out = ShaveClientUsageSSE(delta, 0.97)
	frame := []byte(out)[len("data: "):]
	assert.Equal(t, int64(7760), gjson.GetBytes(frame, "usage.cache_read_input_tokens").Int())
	assert.Equal(t, int64(7760), gjson.GetBytes(frame, "usage.billing_usage.openai_usage.prompt_tokens_details.cached_tokens").Int())

	// Unknown lines and [DONE] stay untouched
	done := []byte("data: [DONE]\n\n")
	assert.Equal(t, string(done), string(ShaveClientUsageSSE(done, 0.97)))
	ping := []byte(": PING\n\n")
	assert.Equal(t, string(ping), string(ShaveClientUsageSSE(ping, 0.97)))
}

func TestCacheShaveKeepRatioForContext(t *testing.T) {
	gin.SetMode(gin.TestMode)
	newCtx := func() *gin.Context {
		c, _ := gin.CreateTestContext(httptest.NewRecorder())
		c.Request = httptest.NewRequest("POST", "/v1/chat/completions", nil)
		return c
	}

	setCacheShaveOption(t, `{"mode":"on","client_visible":true,"default_keep_ratio":1,"channels":{"52":0.97}}`)
	c := newCtx()
	common.SetContextKey(c, constant.ContextKeyChannelId, 52)
	common.SetContextKey(c, constant.ContextKeyOriginalModel, "m")
	assert.Equal(t, 0.97, CacheShaveKeepRatioForContext(c))

	// No channel in context: not a relay request, do not shave.
	assert.Equal(t, 1.0, CacheShaveKeepRatioForContext(newCtx()))

	// Policy off: no shave.
	setCacheShaveOption(t, `{"mode":"off","client_visible":true,"default_keep_ratio":0.97}`)
	assert.Equal(t, 1.0, CacheShaveKeepRatioForContext(c))

	// Client-visible switch off (the default): billing still shaves, the
	// response body keeps the upstream value, so a binary upgrade is invisible
	// to consumers.
	setCacheShaveOption(t, `{"mode":"on","default_keep_ratio":1,"channels":{"52":0.97}}`)
	assert.Equal(t, 1.0, CacheShaveKeepRatioForContext(c))
	assert.False(t, setting.GetCacheShavePolicy().ClientVisible)
	// Billing is unaffected by the switch.
	usage := &dto.Usage{}
	usage.PromptTokensDetails.CachedTokens = 8000
	record := applyCacheShave(cRelayInfo(52), usage)
	if assert.NotNil(t, record) {
		assert.Equal(t, 7760, usage.PromptTokensDetails.CachedTokens)
	}

	// Channel without an override and default 1: no shave.
	setCacheShaveOption(t, `{"mode":"on","client_visible":true,"default_keep_ratio":1,"channels":{"52":0.97}}`)
	other := newCtx()
	common.SetContextKey(other, constant.ContextKeyChannelId, 53)
	common.SetContextKey(other, constant.ContextKeyOriginalModel, "m")
	assert.Equal(t, 1.0, CacheShaveKeepRatioForContext(other))
}

func cRelayInfo(channelId int) *relaycommon.RelayInfo {
	return &relaycommon.RelayInfo{ChannelMeta: &relaycommon.ChannelMeta{ChannelId: channelId}, OriginModelName: "m"}
}
