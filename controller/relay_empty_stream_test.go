package controller

import (
	"errors"
	"testing"

	relaycommon "github.com/QuantumNous/new-api/relay/common"
	"github.com/QuantumNous/new-api/relaykit/types"

	"github.com/stretchr/testify/assert"
)

func TestAllowsEmptyStreamRetry(t *testing.T) {
	emptyErr := types.NewErrorWithStatusCode(errors.New("stream ended"), types.ErrorCodeEmptyResponse, 502)
	otherErr := types.NewErrorWithStatusCode(errors.New("boom"), types.ErrorCodeBadResponse, 502)

	cases := []struct {
		name   string
		err    *types.NewAPIError
		stream bool
		sent   int
		want   bool
	}{
		{name: "empty stream with at most one frame", err: emptyErr, stream: true, sent: 1, want: true},
		{name: "empty stream before any frame", err: emptyErr, stream: true, sent: 0, want: true},
		{name: "two frames already forwarded", err: emptyErr, stream: true, sent: 2, want: false},
		{name: "other error codes stay committed", err: otherErr, stream: true, sent: 1, want: false},
		{name: "non-stream request stays committed", err: emptyErr, stream: false, sent: 0, want: false},
		{name: "nil error", err: nil, stream: true, sent: 0, want: false},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			info := &relaycommon.RelayInfo{IsStream: tc.stream, SendResponseCount: tc.sent}
			assert.Equal(t, tc.want, allowsEmptyStreamRetry(tc.err, info))
		})
	}
}
