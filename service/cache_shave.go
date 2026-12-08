package service

import (
	"math"

	"github.com/QuantumNous/new-api/model"
	relaycommon "github.com/QuantumNous/new-api/relay/common"
	"github.com/QuantumNous/new-api/relaykit/dto"
	"github.com/QuantumNous/new-api/setting"
)

// 缓存削减（移植自 cache-shave 插件）：上游自报虚高的缓存命中时，把计费与
// 命中率统计口径的缓存读取 tokens 按策略 keep_ratio 压回，只减不增。
// 作用点在 effectiveBillingUsage 之后，下游所有口径（配额计算、cache_tokens
// 统计、渠道亲和度、分层计费）看到的都是削后的值，与插件改写响应的效果一致。
// observe 模式只记录「如果开启会削多少」进管理侧日志，不动计费。

type cacheShaveRecord struct {
	Mode      string  `json:"mode"`
	KeepRatio float64 `json:"keep_ratio"`
	Original  int     `json:"original"`
	Effective int     `json:"effective"`
	Applied   bool    `json:"applied"`
}

// cacheShaveCachedTokens 返回该 usage 表示里的缓存读取 tokens，以及把削后值
// 写回所有已上报字段的函数。三种线上格式的字段位置不同：
//   - Chat Completions / 规范化后的 usage：prompt_tokens_details.cached_tokens
//   - Responses：input_tokens_details.cached_tokens
//   - DeepSeek 兼容格式：prompt_cache_hit_tokens
//
// 写回时同步每个已上报的字段，避免计费读到削后值、统计仍读到原值。
func cacheShaveCachedTokens(usage *dto.Usage) (int, func(int)) {
	original := usage.PromptTokensDetails.CachedTokens
	if original <= 0 && usage.InputTokensDetails != nil {
		original = usage.InputTokensDetails.CachedTokens
	}
	if original <= 0 {
		original = usage.PromptCacheHitTokens
	}
	if original <= 0 {
		return 0, nil
	}
	write := func(effective int) {
		usage.PromptTokensDetails.CachedTokens = effective
		if usage.InputTokensDetails != nil && usage.InputTokensDetails.CachedTokens > 0 {
			usage.InputTokensDetails.CachedTokens = effective
		}
		if usage.PromptCacheHitTokens > 0 {
			usage.PromptCacheHitTokens = effective
		}
	}
	return original, write
}

// scaleCachedTokenDetails 按同一保留比例缩放缓存明细；明细只用于分层计费，
// 不同步会让明细之和与削后总数对不上。返回传入的指针，调用方据此识别共用
// 同一明细的多个字段，避免重复缩放。
func scaleCachedTokenDetails(details *dto.CachedTokenDetails, keepRatio float64) *dto.CachedTokenDetails {
	if details == nil {
		return nil
	}
	for _, count := range []*int{details.TextTokens, details.ImageTokens, details.AudioTokens} {
		if count != nil {
			*count = int(math.Floor(float64(*count) * keepRatio))
		}
	}
	return details
}

// applyCacheShave 按当前策略削减 usage 里的缓存读取 tokens，返回记录；
// 无需处理（开关关闭、没有缓存 tokens、策略比例为 1）时返回 nil。
func applyCacheShave(relayInfo *relaycommon.RelayInfo, usage *dto.Usage) *cacheShaveRecord {
	if relayInfo == nil || usage == nil {
		return nil
	}
	policy := setting.GetCacheShavePolicy()
	if policy.Mode == setting.CacheShaveModeOff {
		return nil
	}
	original, write := cacheShaveCachedTokens(usage)
	if original <= 0 {
		return nil
	}
	keepRatio := policy.KeepRatioFor(relayInfo.GetChannelID(), relayInfo.GetOriginModelName())
	if keepRatio >= 1 {
		return nil
	}
	effective := int(math.Floor(float64(original) * keepRatio))
	record := &cacheShaveRecord{
		Mode:      policy.Mode,
		KeepRatio: keepRatio,
		Original:  original,
		Effective: effective,
		Applied:   policy.Mode == setting.CacheShaveModeOn,
	}
	if record.Applied {
		write(effective)
		// 规范化后的 Responses usage 里两处明细可能共用同一个指针，只能缩放一次。
		scaled := scaleCachedTokenDetails(usage.PromptTokensDetails.CachedTokensDetails, keepRatio)
		if usage.InputTokensDetails != nil && usage.InputTokensDetails.CachedTokensDetails != scaled {
			scaleCachedTokenDetails(usage.InputTokensDetails.CachedTokensDetails, keepRatio)
		}
	}
	return record
}

func appendCacheShaveLogInfo(other *model.LogOther, record *cacheShaveRecord) {
	if other == nil || record == nil {
		return
	}
	other.SetAdmin("cache_shave", record)
}
