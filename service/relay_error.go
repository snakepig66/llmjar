package service

import (
	"fmt"
	"net/http"
	"time"

	"github.com/QuantumNous/new-api/common/channelrpm"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/constant"
	"github.com/QuantumNous/new-api/logger"
	"github.com/QuantumNous/new-api/marketplace"
	"github.com/QuantumNous/new-api/model"
	relaycommon "github.com/QuantumNous/new-api/relay/common"
	"github.com/QuantumNous/new-api/relaykit/types"
	"github.com/QuantumNous/new-api/setting/operation_setting"

	"github.com/bytedance/gopkg/util/gopool"
	"github.com/gin-gonic/gin"
)

// DecideRelayRetry is the single retry decision for relay attempts. The reason
// is recorded in the request policy decision events of the log details.
func DecideRelayRetry(c *gin.Context, err *types.NewAPIError, retryTimes int) PolicyDecision {
	if err == nil {
		return PolicyDecision{Action: "stop", Reason: "request_completed", Source: "system"}
	}
	if ShouldSkipRetryAfterChannelAffinityFailure(c) {
		source := RequestPolicy(c).SessionModeSource
		if source == "" {
			source = "session_rule"
		}
		return PolicyDecision{Action: "stop", Reason: "strict_session", Source: source}
	}
	if GetChannelConstraints(c).SuppressesRetry() {
		return PolicyDecision{Action: "stop", Reason: "pinned_channel", Source: "channel_constraint"}
	}
	if types.IsChannelError(err) {
		return PolicyDecision{Action: "retry", Reason: "channel_error", Source: "system"}
	}
	if types.IsSkipRetryError(err) {
		return PolicyDecision{Action: "stop", Reason: "non_retryable_error", Source: "system"}
	}
	if retryTimes <= 0 {
		return PolicyDecision{Action: "stop", Reason: "attempt_budget_exhausted", Source: "global"}
	}
	code := err.StatusCode
	// A supplier-side "the request could not be completed" (HTTP 400 with code
	// upstream_error) is not a buyer mistake: another channel may still serve
	// it, so it gets one of the normal retries instead of being returned as-is.
	if code == http.StatusBadRequest && isUpstreamRefusal(err) {
		return PolicyDecision{Action: "retry", Reason: "upstream_refusal", Source: "system"}
	}
	if code >= 200 && code < 300 {
		return PolicyDecision{Action: "stop", Reason: "system_retry_exclusion", Source: "system"}
	}
	if code < 100 || code > 599 {
		return PolicyDecision{Action: "retry", Reason: "unrecognized_status", Source: "system"}
	}
	if operation_setting.IsAlwaysSkipRetryCode(err.GetErrorCode()) || operation_setting.IsAlwaysSkipRetryStatusCode(code) {
		return PolicyDecision{Action: "stop", Reason: "system_retry_exclusion", Source: "system"}
	}
	if operation_setting.ShouldRetryByStatusCode(code) {
		return PolicyDecision{Action: "retry", Reason: "retry_status_matched", Source: "global"}
	}
	return PolicyDecision{Action: "stop", Reason: "status_not_retryable", Source: "global"}
}

func ShouldRetryRelayError(c *gin.Context, openaiErr *types.NewAPIError, retryTimes int) bool {
	return DecideRelayRetry(c, openaiErr, retryTimes).Action == "retry"
}

// isUpstreamRefusal reports whether the error came from the supplier refusing
// to complete the request (code/type upstream_error), rather than from the
// buyer's payload. Vendors set Code to "upstream_error" on their generic
// failure envelope; fall back to the error type when Code is empty.
func isUpstreamRefusal(err *types.NewAPIError) bool {
	if err == nil {
		return false
	}
	if string(err.GetErrorCode()) == string(types.ErrorTypeUpstreamError) {
		return true
	}
	return err.GetErrorType() == types.ErrorTypeUpstreamError
}

// RetryableEmptyStreamError reports a streaming attempt that ended abnormally
// before any payload reached the client. Only SSE headers, keep-alive comments
// and at most one pre-content frame (the assistant role) can have been written
// in that case, so the request may still succeed on another channel instead of
// returning an empty failed stream. Any output token or more than one forwarded
// frame means the client already holds part of the answer; no retry is offered.
func RetryableEmptyStreamError(c *gin.Context, info *relaycommon.RelayInfo, completionTokens int) *types.NewAPIError {
	if c == nil || info == nil || !info.IsStream || info.StreamStatus == nil {
		return nil
	}
	if c.Request == nil || c.Request.Context().Err() != nil {
		return nil
	}
	if completionTokens > 0 || info.SendResponseCount > 1 {
		return nil
	}
	status := info.StreamStatus
	switch status.EndReason {
	case relaycommon.StreamEndReasonEOF, relaycommon.StreamEndReasonScannerErr:
	default:
		return nil
	}
	if status.ResponseOutcome() == string(relaycommon.ResponseOutcomeCompleted) {
		return nil
	}
	logger.LogWarn(c, common.LogText("upstream stream ended before output (reason=%s, received=%d, sent=%d), retrying another channel", status.EndReason, info.ReceivedResponseCount, info.SendResponseCount))
	return types.NewErrorWithStatusCode(
		fmt.Errorf("upstream stream ended before output (reason=%s)", status.EndReason),
		types.ErrorCodeEmptyResponse,
		http.StatusBadGateway,
	)
}

func ProcessChannelError(c *gin.Context, channelError types.ChannelError, err *types.NewAPIError, relayInfo *relaycommon.RelayInfo) {
	if err == nil {
		return
	}
	// MP-HOOK: marketplace listing 429 circuit-breaking + insufficient-balance/invalid-key auto-pause (§4.4 F, §3.5)
	marketplace.ProcessRelayChannelError(c, err)
	upstreamURLs := common.UpstreamAddresses(c)
	logger.LogError(c, common.LogText("channel error (channel #%d, status code: %d): %s", channelError.ChannelId, err.StatusCode, common.LocalLogPreview(err.MaskSensitiveErrorWithStatusCode(upstreamURLs...))))
	if err.StatusCode == 429 {
		channelrpm.LearnCapFromRateLimit(channelError.ChannelId)
	}
	if ShouldDisableChannel(err) && channelError.AutoBan {
		reason := err.MaskSensitiveErrorWithStatusCode(upstreamURLs...)
		modelName := c.GetString("original_model")
		if types.IsChannelError(err) {
			modelName = ""
		}
		gopool.Go(func() {
			DisableChannelOrModel(channelError, modelName, reason)
		})
	}

	if constant.ErrorLogEnabled && types.IsRecordErrorLog(err) {
		userId := c.GetInt("id")
		tokenName := c.GetString("token_name")
		modelName := c.GetString("original_model")
		tokenId := c.GetInt("token_id")
		userGroup := c.GetString("group")
		other := model.NewLogOther()
		if c.Request != nil && c.Request.URL != nil {
			other.SetPublic("request_path", c.Request.URL.Path)
		}
		other.SetPublic("error_type", err.GetErrorType())
		other.SetPublic("error_code", err.GetErrorCode())
		other.SetPublic("status_code", err.StatusCode)
		AppendRelayLogAdminInfo(c, relayInfo, other)
		AppendResponseModelLogInfo(relayInfo, other)
		AppendTaskPluginContextAuditInfo(c, other)
		startTime := common.GetContextKeyTime(c, constant.ContextKeyRequestStartTime)
		if startTime.IsZero() {
			startTime = time.Now()
		}
		useTimeSeconds := int(time.Since(startTime).Seconds())
		// The log content is shown to the buyer, so the upstream model id is
		// rewritten out of it; the raw text stays available to root in admin_info.
		rawErrorText := err.MaskSensitiveErrorWithStatusCode(upstreamURLs...)
		other.SetAdmin("upstream_error_text", rawErrorText)
		model.RecordErrorLog(c, userId, channelError.ChannelId, modelName, tokenName, MaskUpstreamModelInText(c, rawErrorText), tokenId, useTimeSeconds, common.GetContextKeyBool(c, constant.ContextKeyIsStream), userGroup, other)
	}
}
