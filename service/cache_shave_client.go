package service

import (
	"bytes"
	"math"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/constant"
	"github.com/QuantumNous/new-api/setting"

	"github.com/gin-gonic/gin"
	"github.com/tidwall/gjson"
	"github.com/tidwall/sjson"
)

// 客户端可见的缓存削减：把返回给使用方的 usage 里已上报的缓存读取 tokens
// 按同一策略压回，让使用方与平台计费/日志看到同一个削后值。计费侧仍由
// PostTextConsumeQuota 独立削减一次，两边互不依赖，也不共用可变状态。

// 三种线上格式的缓存读取字段位置（非流式与流式的容器可能不同）。计费快照
// billing_usage 也会随响应返回，里面同样带着上游原值，必须一起削。
var cacheShaveClientUsagePaths = buildCacheShaveClientUsagePaths(
	"usage",
	"response.usage",
	"message.usage",
)

// 缓存明细只用于分层计费，和总数一起缩放，避免明细之和与削后总数对不上。
var cacheShaveClientDetailPaths = buildCacheShaveClientDetailPaths(
	"usage",
	"response.usage",
	"message.usage",
)

func buildCacheShaveClientUsagePaths(bases ...string) []string {
	paths := make([]string, 0, len(bases)*8)
	for _, base := range bases {
		paths = append(paths,
			base+".prompt_tokens_details.cached_tokens", // Chat Completions
			base+".input_tokens_details.cached_tokens",  // Responses
			base+".prompt_cache_hit_tokens",             // DeepSeek 兼容
			base+".cache_read_input_tokens",             // Claude Messages
			base+".billing_usage.openai_usage.prompt_tokens_details.cached_tokens",
			base+".billing_usage.openai_usage.input_tokens_details.cached_tokens",
			base+".billing_usage.openai_usage.prompt_cache_hit_tokens",
			base+".billing_usage.claude_usage.cache_read_input_tokens",
		)
	}
	return paths
}

func buildCacheShaveClientDetailPaths(bases ...string) []string {
	parents := make([]string, 0, len(bases)*4)
	for _, base := range bases {
		parents = append(parents,
			base+".prompt_tokens_details",
			base+".input_tokens_details",
			base+".billing_usage.openai_usage.prompt_tokens_details",
			base+".billing_usage.openai_usage.input_tokens_details",
		)
	}
	paths := make([]string, 0, len(parents)*3)
	for _, parent := range parents {
		for _, field := range []string{"text_tokens", "image_tokens", "audio_tokens"} {
			paths = append(paths, parent+".cached_tokens_details."+field)
		}
	}
	return paths
}

// CacheShaveKeepRatioForContext 返回当前请求客户端响应应使用的保留比例。
// 只在策略开启、客户端可见开关打开且能确定渠道时生效；其余情况返回 1（不削）。
func CacheShaveKeepRatioForContext(c *gin.Context) float64 {
	if c == nil {
		return 1
	}
	policy := setting.GetCacheShavePolicy()
	if policy.Mode != setting.CacheShaveModeOn || !policy.ClientVisible {
		return 1
	}
	channelId := common.GetContextKeyInt(c, constant.ContextKeyChannelId)
	if channelId <= 0 {
		return 1
	}
	modelName := common.GetContextKeyString(c, constant.ContextKeyOriginalModel)
	ratio := policy.KeepRatioFor(channelId, modelName)
	if ratio <= 0 || ratio >= 1 {
		return 1
	}
	return ratio
}

// ShaveClientUsageJSONForContext 按请求上下文削减非流式响应体。
func ShaveClientUsageJSONForContext(c *gin.Context, payload []byte) []byte {
	ratio := CacheShaveKeepRatioForContext(c)
	if ratio >= 1 {
		return payload
	}
	return ShaveClientUsageJSON(payload, ratio)
}

// ShaveClientUsageJSON 削减 JSON 响应体里所有已上报的缓存读取字段。
// 只改缓存相关数值，其余字节原样保留。
func ShaveClientUsageJSON(payload []byte, keepRatio float64) []byte {
	if keepRatio <= 0 || keepRatio >= 1 || len(payload) == 0 {
		return payload
	}
	trimmed := bytes.TrimSpace(payload)
	if len(trimmed) == 0 || trimmed[0] != '{' {
		return payload
	}
	return shaveClientUsageFields(payload, keepRatio)
}

// ShaveClientUsageSSE 削减 SSE 帧里 data: 行的缓存读取字段。一次写入可能含
// 多行，逐行处理；非 data 行、[DONE] 和无法解析的行原样保留。
func ShaveClientUsageSSE(payload []byte, keepRatio float64) []byte {
	if keepRatio <= 0 || keepRatio >= 1 || len(payload) == 0 {
		return payload
	}
	lines := bytes.Split(payload, []byte("\n"))
	changed := false
	for i, line := range lines {
		trimmed := bytes.TrimSpace(line)
		if !bytes.HasPrefix(trimmed, []byte("data:")) {
			continue
		}
		body := bytes.TrimSpace(trimmed[len("data:"):])
		if len(body) == 0 || bytes.Equal(body, []byte("[DONE]")) || body[0] != '{' {
			continue
		}
		patched := shaveClientUsageFields(body, keepRatio)
		if bytes.Equal(patched, body) {
			continue
		}
		lines[i] = append([]byte("data: "), patched...)
		changed = true
	}
	if !changed {
		return payload
	}
	return bytes.Join(lines, []byte("\n"))
}

func shaveClientUsageFields(payload []byte, keepRatio float64) []byte {
	out := payload
	for _, path := range cacheShaveClientUsagePaths {
		out = shaveClientField(out, path, keepRatio)
	}
	for _, path := range cacheShaveClientDetailPaths {
		out = shaveClientField(out, path, keepRatio)
	}
	return out
}

func shaveClientField(payload []byte, path string, keepRatio float64) []byte {
	value := gjson.GetBytes(payload, path)
	if !value.Exists() || value.Int() <= 0 {
		return payload
	}
	effective := int(math.Floor(float64(value.Int()) * keepRatio))
	if effective == int(value.Int()) {
		return payload
	}
	updated, err := sjson.SetBytes(payload, path, effective)
	if err != nil {
		return payload
	}
	return updated
}
