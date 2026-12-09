package service

import (
	"context"
	"net/http/httptest"
	"testing"

	relaycommon "github.com/QuantumNous/new-api/relay/common"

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
