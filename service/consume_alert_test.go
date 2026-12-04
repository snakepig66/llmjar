package service

import (
	"testing"

	"github.com/stretchr/testify/assert"

	"github.com/QuantumNous/new-api/model"
)

func TestClassifyConsumeAlertClientGoneWithoutOutput(t *testing.T) {
	log := &model.Log{
		Type:             model.LogTypeConsume,
		CompletionTokens: 0,
		Other:            `{"stream_status":{"status":"error","end_reason":"client_gone","end_error":"context canceled"}}`,
	}
	kind, reason := classifyConsumeAlert(log)
	assert.Equal(t, "client_no_output", kind)
	assert.Equal(t, "client disconnected before any output", reason)
}

func TestClassifyConsumeAlertIgnoresClientCancelAfterOutput(t *testing.T) {
	log := &model.Log{
		Type:             model.LogTypeConsume,
		CompletionTokens: 12,
		Other:            `{"stream_status":{"status":"error","end_reason":"client_gone","end_error":"context canceled"}}`,
	}
	kind, reason := classifyConsumeAlert(log)
	assert.Empty(t, kind)
	assert.Empty(t, reason)
}

func TestClassifyConsumeAlertStreamError(t *testing.T) {
	log := &model.Log{
		Type:  model.LogTypeConsume,
		Other: `{"stream_status":{"status":"error","end_reason":"eof","end_error":"unexpected EOF"}}`,
	}
	kind, reason := classifyConsumeAlert(log)
	assert.Equal(t, "stream_error", kind)
	assert.Equal(t, "unexpected EOF", reason)
}
