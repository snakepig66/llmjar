package service

import (
	"bytes"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/constant"
	"github.com/QuantumNous/new-api/marketplace"

	"github.com/gin-gonic/gin"
	"github.com/tidwall/gjson"
	"github.com/tidwall/sjson"
)

// clientVisibleModelPaths are the response identity paths whose value is the
// model that answered the request. Message content is deliberately not among
// them: a JSON string inside content is the buyer's own data.
var clientVisibleModelPaths = []string{"model", "modelVersion", "response.model", "message.model", "session.model"}

// clientFingerprintPaths carry the upstream deployment fingerprint, which
// identifies the supplier even when the model name is hidden. They are
// rewritten to a stable per-model value rather than removed, so a client that
// compares fingerprints across answers still sees a meaningful signal.
var clientFingerprintPaths = []string{
	"system_fingerprint",
	"response.system_fingerprint",
	"session.system_fingerprint",
	"message.system_fingerprint",
}

// HideUpstreamModelNameForContext replaces the client-visible model fields in
// a JSON response with the model name the buyer requested, and replaces the
// upstream system fingerprint with a stable per-model value. Only response
// identity paths are changed; arbitrary JSON nested in message content is left
// alone.
//
// Marketplace requests are skipped: their own response writer rewrites the
// model and must observe the raw upstream declaration first so the settlement
// record and the fingerprint anomaly check keep the upstream name.
func HideUpstreamModelNameForContext(c *gin.Context, payload []byte) []byte {
	if c == nil || len(payload) == 0 || marketplace.HasModelRewrite(c) {
		return payload
	}
	return HideModelNameInJSON(payload, common.GetContextKeyString(c, constant.ContextKeyOriginalModel))
}

// HideModelNameInJSON is the context-free form used by the WebSocket session,
// whose frames do not belong to the outer request context. It rewrites the
// client-visible model fields of one JSON object to modelName and replaces the
// upstream fingerprint with a stable per-model value; an empty modelName still
// replaces the fingerprint (with a constant), so nothing upstream survives.
func HideModelNameInJSON(payload []byte, modelName string) []byte {
	trimmed := bytes.TrimSpace(payload)
	if len(trimmed) == 0 || trimmed[0] != '{' {
		return payload
	}

	out := payload
	changed := false

	if modelName != "" {
		for _, path := range clientVisibleModelPaths {
			value := gjson.GetBytes(out, path)
			if !value.Exists() || value.Type != gjson.String || value.String() == modelName {
				continue
			}
			patched, err := sjson.SetBytes(out, path, modelName)
			if err == nil {
				out = patched
				changed = true
			}
		}
	}

	// The fingerprint identifies the upstream deployment regardless of the
	// model mapping, so it is replaced even when no model rewrite was needed.
	fingerprint := common.StableClientFingerprint(modelName)
	for _, path := range clientFingerprintPaths {
		value := gjson.GetBytes(out, path)
		if !value.Exists() || (value.Type == gjson.String && value.String() == fingerprint) {
			continue
		}
		patched, err := sjson.SetBytes(out, path, fingerprint)
		if err == nil {
			out = patched
			changed = true
		}
	}

	if !changed {
		return payload
	}
	return out
}

// HideUpstreamModelNameSSEForContext applies the same replacement to every
// JSON object carried by one write. A line may be a complete SSE `data:` line
// or a bare JSON object: StringData hands over the object without the `data:`
// prefix and prepends it itself, so both shapes must be handled.
func HideUpstreamModelNameSSEForContext(c *gin.Context, payload []byte) []byte {
	if c == nil || len(payload) == 0 || marketplace.HasModelRewrite(c) {
		return payload
	}
	lines := bytes.Split(payload, []byte("\n"))
	changed := false
	for i, line := range lines {
		trimmed := bytes.TrimSpace(line)
		if len(trimmed) == 0 {
			continue
		}
		prefixed := bytes.HasPrefix(trimmed, []byte("data:"))
		body := trimmed
		if prefixed {
			body = bytes.TrimSpace(trimmed[len("data:"):])
		}
		if len(body) == 0 || bytes.Equal(body, []byte("[DONE]")) || body[0] != '{' {
			continue
		}
		patched := HideUpstreamModelNameForContext(c, body)
		if bytes.Equal(patched, body) {
			continue
		}
		if prefixed {
			lines[i] = append([]byte("data: "), patched...)
		} else {
			lines[i] = patched
		}
		changed = true
	}
	if !changed {
		return payload
	}
	return bytes.Join(lines, []byte("\n"))
}
