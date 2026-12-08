package middleware

import (
	"bytes"
	"strings"

	"github.com/QuantumNous/new-api/service"

	"github.com/gin-gonic/gin"
)

// CacheShaveResponse rewrites the cache counters in streaming relay responses
// before they reach the client, so consumers see the same shaved values the
// platform bills and logs. Non-stream JSON bodies are handled earlier, in
// service.IOCopyBytesGracefully, because those responses set Content-Length.
func CacheShaveResponse() gin.HandlerFunc {
	return func(c *gin.Context) {
		c.Writer = &cacheShaveResponseWriter{ResponseWriter: c.Writer, ctx: c}
		c.Next()
	}
}

type cacheShaveResponseWriter struct {
	gin.ResponseWriter
	ctx *gin.Context
}

func (w *cacheShaveResponseWriter) Write(p []byte) (int, error) {
	if patched, ok := w.patchSSE(p); ok {
		if _, err := w.ResponseWriter.Write(patched); err != nil {
			return 0, err
		}
		return len(p), nil
	}
	return w.ResponseWriter.Write(p)
}

func (w *cacheShaveResponseWriter) WriteString(s string) (int, error) {
	return w.Write([]byte(s))
}

// patchSSE returns the rewritten frame only when this write is an SSE frame
// whose length is not fixed by Content-Length. JSON bodies are skipped because
// IOCopyBytesGracefully already shaved them.
func (w *cacheShaveResponseWriter) patchSSE(p []byte) ([]byte, bool) {
	if len(p) == 0 {
		return nil, false
	}
	trimmed := bytes.TrimSpace(p)
	if len(trimmed) == 0 || trimmed[0] == '{' {
		return nil, false
	}
	contentType := w.Header().Get("Content-Type")
	if !strings.Contains(contentType, "text/event-stream") &&
		!bytes.HasPrefix(trimmed, []byte("data:")) &&
		!bytes.HasPrefix(trimmed, []byte("event:")) &&
		!bytes.HasPrefix(trimmed, []byte(": ")) {
		return nil, false
	}
	// A fixed Content-Length is already on the wire; changing bytes here would
	// truncate or hang the response, so leave such frames untouched.
	if w.Header().Get("Content-Length") != "" {
		return nil, false
	}
	ratio := service.CacheShaveKeepRatioForContext(w.ctx)
	if ratio >= 1 {
		return nil, false
	}
	patched := service.ShaveClientUsageSSE(p, ratio)
	if bytes.Equal(patched, p) {
		return nil, false
	}
	return patched, true
}
