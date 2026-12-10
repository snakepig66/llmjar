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

// HideUpstreamModelNameForContext replaces the client-visible model fields in
// a non-stream JSON response with the model name the buyer requested. Only
// response identity paths are changed; arbitrary JSON nested in
// message content is left alone.
//
// Marketplace requests are skipped: their own response writer rewrites the
// model and must observe the raw upstream declaration first so the settlement
// record and the fingerprint anomaly check keep the upstream name.
func HideUpstreamModelNameForContext(c *gin.Context, payload []byte) []byte {
	if c == nil || len(payload) == 0 || marketplace.HasModelRewrite(c) {
		return payload
	}
	trimmed := bytes.TrimSpace(payload)
	if len(trimmed) == 0 || trimmed[0] != '{' {
		return payload
	}
	modelName := common.GetContextKeyString(c, constant.ContextKeyOriginalModel)
	if modelName == "" {
		return payload
	}

	paths := []string{"model", "modelVersion", "response.model", "message.model"}
	out := payload
	changed := false
	for _, path := range paths {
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
	if !changed {
		return payload
	}
	return out
}

// HideUpstreamModelNameSSEForContext applies the same replacement to every
// JSON object carried by SSE `data:` lines in one write.
func HideUpstreamModelNameSSEForContext(c *gin.Context, payload []byte) []byte {
	if c == nil || len(payload) == 0 || marketplace.HasModelRewrite(c) {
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
		patched := HideUpstreamModelNameForContext(c, body)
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
