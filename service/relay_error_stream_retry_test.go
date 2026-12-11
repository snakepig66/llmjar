package service

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"testing"

	relaycommon "github.com/QuantumNous/new-api/relay/common"
	"github.com/QuantumNous/new-api/relaykit/types"

	"github.com/gin-gonic/gin"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func emptyStreamContext(t *testing.T) *gin.Context {
	t.Helper()
	gin.SetMode(gin.TestMode)
	c, _ := gin.CreateTestContext(httptest.NewRecorder())
	c.Request = httptest.NewRequest("POST", "/v1/chat/completions", nil)
	return c
}

func streamInfo(reason relaycommon.StreamEndReason, received, sent int) *relaycommon.RelayInfo {
	status := relaycommon.NewStreamStatus()
	status.SetEndReason(reason, nil)
	return &relaycommon.RelayInfo{IsStream: true, StreamStatus: status, ReceivedResponseCount: received, SendResponseCount: sent}
}

func TestRetryableEmptyStreamError(t *testing.T) {
	cases := []struct {
		name       string
		reason     relaycommon.StreamEndReason
		received   int
		sent       int
		completion int
		stream     bool
		want       bool
	}{
		{name: "eof before output is retryable", reason: relaycommon.StreamEndReasonEOF, stream: true, want: true},
		{name: "scanner error before output is retryable", reason: relaycommon.StreamEndReasonScannerErr, stream: true, want: true},
		{name: "eof after a single role frame is retryable", reason: relaycommon.StreamEndReasonEOF, received: 2, sent: 1, stream: true, want: true},
		{name: "normal end is not retried", reason: relaycommon.StreamEndReasonDone, stream: true, want: false},
		{name: "client disconnect is not retried", reason: relaycommon.StreamEndReasonClientGone, stream: true, want: false},
		{name: "timeout is not retried here", reason: relaycommon.StreamEndReasonTimeout, stream: true, want: false},
		{name: "output tokens mean the client saw content", reason: relaycommon.StreamEndReasonEOF, sent: 1, completion: 3, stream: true, want: false},
		{name: "more than one forwarded frame is committed", reason: relaycommon.StreamEndReasonEOF, sent: 2, stream: true, want: false},
		{name: "non-stream request is untouched", reason: relaycommon.StreamEndReasonEOF, want: false},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			c := emptyStreamContext(t)
			c.Writer.WriteHeaderNow()
			info := streamInfo(tc.reason, tc.received, tc.sent)
			info.IsStream = tc.stream
			got := RetryableEmptyStreamError(c, info, tc.completion)
			if !tc.want {
				assert.Nil(t, got)
				return
			}
			require.NotNil(t, got)
			assert.Equal(t, 502, got.StatusCode)
			assert.Equal(t, "empty_response", string(got.GetErrorCode()))
		})
	}
}

func TestRetryableEmptyStreamErrorRequiresLiveClient(t *testing.T) {
	c := emptyStreamContext(t)
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	c.Request = c.Request.WithContext(ctx)
	info := streamInfo(relaycommon.StreamEndReasonEOF, 0, 0)
	c.Writer.WriteHeaderNow()

	assert.Nil(t, RetryableEmptyStreamError(c, info, 0))
}

// TestRetryableEmptyStreamErrorCommitGate exhaustively enumerates every state
// the empty-stream retry gate can observe and checks it against the documented
// commit contract: the retryable error exists exactly when a stream ended at
// EOF or with a scanner error before any output token, after at most one
// forwarded frame (the assistant role), without a completed response, and while
// the client is still connected. Every other state, in particular any state
// where more than one frame was forwarded or output tokens were counted, must
// return nil so the relay loop can never retry a response the client already
// holds. Received frame counts are deliberately irrelevant to the decision.
func TestRetryableEmptyStreamErrorCommitGate(t *testing.T) {
	reasons := []relaycommon.StreamEndReason{
		relaycommon.StreamEndReasonNone,
		relaycommon.StreamEndReasonDone,
		relaycommon.StreamEndReasonTimeout,
		relaycommon.StreamEndReasonClientGone,
		relaycommon.StreamEndReasonScannerErr,
		relaycommon.StreamEndReasonHandlerStop,
		relaycommon.StreamEndReasonEOF,
		relaycommon.StreamEndReasonPanic,
		relaycommon.StreamEndReasonPingFail,
	}
	outcomes := []struct {
		name  string
		apply func(*relaycommon.StreamStatus)
	}{
		{name: "unknown", apply: func(*relaycommon.StreamStatus) {}},
		{name: "completed", apply: func(status *relaycommon.StreamStatus) { status.MarkCompleted() }},
		{name: "failed", apply: func(status *relaycommon.StreamStatus) { status.MarkFailed("bad_response", "", 502) }},
		{name: "incomplete", apply: func(status *relaycommon.StreamStatus) { status.MarkIncomplete("max_output_tokens") }},
		{name: "cancelled", apply: func(status *relaycommon.StreamStatus) { status.MarkCancelled() }},
	}

	for _, isStream := range []bool{false, true} {
		for _, received := range []int{0, 2} {
			for _, sent := range []int{0, 1, 2} {
				for _, completionTokens := range []int{0, 3} {
					for _, clientAlive := range []bool{false, true} {
						for _, reason := range reasons {
							for _, outcome := range outcomes {
								state := fmt.Sprintf("stream=%t received=%d sent=%d completion=%d clientAlive=%t reason=%q outcome=%s",
									isStream, received, sent, completionTokens, clientAlive, reason, outcome.name)

								c := emptyStreamContext(t)
								if !clientAlive {
									ctx, cancel := context.WithCancel(context.Background())
									cancel()
									c.Request = c.Request.WithContext(ctx)
								}
								c.Writer.WriteHeaderNow()
								info := streamInfo(reason, received, sent)
								info.IsStream = isStream
								outcome.apply(info.StreamStatus)

								got := RetryableEmptyStreamError(c, info, completionTokens)
								wantRetry := isStream && clientAlive && sent <= 1 && completionTokens <= 0 &&
									(reason == relaycommon.StreamEndReasonEOF || reason == relaycommon.StreamEndReasonScannerErr) &&
									outcome.name != "completed"
								if !wantRetry {
									assert.Nil(t, got, "no retry may be offered: %s", state)
									continue
								}
								require.NotNil(t, got, "retry must be offered: %s", state)
								assert.Equal(t, 502, got.StatusCode, state)
								assert.Equal(t, "empty_response", string(got.GetErrorCode()), state)
								// The relay loop only honors the exemption when the error is
								// retryable by policy with budget left; otherwise the produced
								// error would be dead code.
								assert.Equal(t, "retry", DecideRelayRetry(c, got, 1).Action, state)
							}
						}
					}
				}
			}
		}
	}

	// Missing inputs can never grant the exemption.
	c := emptyStreamContext(t)
	assert.Nil(t, RetryableEmptyStreamError(nil, streamInfo(relaycommon.StreamEndReasonEOF, 0, 0), 0))
	assert.Nil(t, RetryableEmptyStreamError(c, nil, 0))
	noStatus := streamInfo(relaycommon.StreamEndReasonEOF, 0, 0)
	noStatus.StreamStatus = nil
	assert.Nil(t, RetryableEmptyStreamError(c, noStatus, 0))
	noRequest := streamInfo(relaycommon.StreamEndReasonEOF, 0, 0)
	c.Request = nil
	assert.Nil(t, RetryableEmptyStreamError(c, noRequest, 0))
}

// TestRetryBudgetNeverExceededAcrossAttempts simulates the relay loop's budget
// arithmetic deterministically: attempt N asks the policy for
// budget - N retries, and a permanently retryable upstream error must consume
// every allowed attempt and then stop with attempt_budget_exhausted. The
// simulated attempt count can never exceed budget+1, so a retry policy that
// miscounts the remaining budget would fail here before it could loop forever
// or exceed the configured retry count.
func TestRetryBudgetNeverExceededAcrossAttempts(t *testing.T) {
	upstreamErr := types.NewOpenAIError(errors.New("upstream busy"), types.ErrorCodeBadResponseStatusCode, http.StatusTooManyRequests)
	for budget := range 4 {
		c := emptyStreamContext(t)
		attempts := 0
		var lastDecision PolicyDecision
		for retry := 0; retry <= budget; retry++ {
			attempts++
			lastDecision = DecideRelayRetry(c, upstreamErr, budget-retry)
			if lastDecision.Action != "retry" {
				break
			}
		}
		assert.Equal(t, budget+1, attempts, "a retryable error must use every allowed attempt (budget %d)", budget)
		assert.LessOrEqual(t, attempts, budget+1, "attempts must never exceed the budget (budget %d)", budget)
		assert.Equal(t, PolicyDecision{Action: "stop", Reason: "attempt_budget_exhausted", Source: "global"}, lastDecision)
	}
}
