package service

import (
	"testing"

	relaycommon "github.com/QuantumNous/new-api/relay/common"
	"github.com/QuantumNous/new-api/relaykit/dto"

	"github.com/stretchr/testify/assert"
)

// 三种线上格式各自把缓存读取 tokens 放在不同字段，这里按 PostTextConsumeQuota
// 实际拿到的 usage 形状逐一验证削减。
func TestApplyCacheShaveFormats(t *testing.T) {
	info := &relaycommon.RelayInfo{ChannelMeta: &relaycommon.ChannelMeta{ChannelId: 52}, OriginModelName: "m"}
	setCacheShaveOption(t, `{"mode":"on","default_keep_ratio":0.97}`)

	// Chat Completions：prompt_tokens_details.cached_tokens
	chat := &dto.Usage{PromptTokens: 10000}
	chat.PromptTokensDetails.CachedTokens = 8000
	record := applyCacheShave(info, effectiveBillingUsage(chat))
	assert.NotNil(t, record)
	assert.Equal(t, 7760, chat.PromptTokensDetails.CachedTokens)

	// Responses：input_tokens_details.cached_tokens，带计费快照
	responses := &dto.Usage{InputTokens: 10000, OutputTokens: 10}
	responses.InputTokensDetails = &dto.InputTokenDetails{CachedTokens: 8000}
	responses.BillingUsage = dto.NewOpenAIResponsesBillingUsage(responses)
	acc := &dto.Usage{}
	ApplyResponsesUsage(acc, responses)
	billing := effectiveBillingUsage(acc)
	record = applyCacheShave(info, billing)
	assert.NotNil(t, record)
	assert.Equal(t, 8000, record.Original)
	assert.Equal(t, 7760, billing.PromptTokensDetails.CachedTokens)
	assert.Equal(t, 7760, billing.InputTokensDetails.CachedTokens)

	// Claude Messages：cache_read_input_tokens 落到规范化后的 cached_tokens
	claudeUsage := &dto.ClaudeUsage{InputTokens: 2000, OutputTokens: 10, CacheReadInputTokens: 8000}
	claude := &dto.Usage{PromptTokens: claudeUsage.InputTokens, CompletionTokens: claudeUsage.OutputTokens, UsageSemantic: "anthropic"}
	claude.PromptTokensDetails.CachedTokens = claudeUsage.CacheReadInputTokens
	claude.BillingUsage = dto.NewClaudeMessagesBillingUsage(claudeUsage)
	billing = effectiveBillingUsage(claude)
	record = applyCacheShave(info, billing)
	assert.NotNil(t, record)
	assert.Equal(t, 8000, record.Original)
	assert.Equal(t, 7760, billing.PromptTokensDetails.CachedTokens)
}

// 规范化后的 Responses usage 里 PromptTokensDetails 与 InputTokensDetails 共用
// 同一个 CachedTokensDetails 指针，明细只能按比例缩放一次。
func TestApplyCacheShaveScalesSharedDetailOnce(t *testing.T) {
	info := &relaycommon.RelayInfo{ChannelMeta: &relaycommon.ChannelMeta{ChannelId: 52}, OriginModelName: "m"}
	setCacheShaveOption(t, `{"mode":"on","default_keep_ratio":0.97}`)

	text := 8000
	responses := &dto.Usage{InputTokens: 10000}
	responses.InputTokensDetails = &dto.InputTokenDetails{
		CachedTokens:        8000,
		CachedTokensDetails: &dto.CachedTokenDetails{TextTokens: &text},
	}
	responses.BillingUsage = dto.NewOpenAIResponsesBillingUsage(responses)
	acc := &dto.Usage{}
	ApplyResponsesUsage(acc, responses)
	billing := effectiveBillingUsage(acc)

	record := applyCacheShave(info, billing)
	assert.NotNil(t, record)
	detail := billing.PromptTokensDetails.CachedTokensDetails
	if assert.NotNil(t, detail) && assert.NotNil(t, detail.TextTokens) {
		assert.Equal(t, 7760, *detail.TextTokens, "明细被缩放了两次")
	}
	assert.Same(t, detail, billing.InputTokensDetails.CachedTokensDetails)
}
