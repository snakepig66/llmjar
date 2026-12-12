package marketplace

// responserewrite.go — 把市场请求响应里的上游模型名改回标准名 (MODEL-CHANNEL-POOL §3.4).
//
// The buyer asks for a standard model id (or an alias that normalizes to one),
// but the upstream channel sends its own name. Every marketplace request gets a
// writer wrapper that replaces only JSON `"model": "<known upstream>"` values
// with the standard name. Five properties matter:
//
//   - Only the response identity paths (`model`, `modelVersion`,
//     `response.model`, `message.model`) are rewritten and observed, so a
//     `"model"` string inside tool-call arguments or message content is never
//     touched and never recorded as the upstream model. An upstream name
//     followed by a pure date/version suffix (`-2024-01-01`, `-20251025`,
//     `_20251025`, `.20251025`, `/20251025`, `@2026`) is also matched. Any
//     other suffix is a different model id: it is left untouched and recorded
//     as a model fingerprint anomaly.
//   - OpenAI's `system_fingerprint` identifies the upstream deployment and is
//     removed from the response body.
//   - The raw upstream model id is captured before rewriting so the settlement
//     record can store it (`mp_requests.upstream_model`).
//   - SSE frames are rewritten line by line (the buffer keeps partial lines),
//     while a regular JSON body is rewritten per write.
//   - Rewriting can change the body length, so a survivor Content-Length from
//     the upstream would make the client stop early (unexpected EOF). The
//     header is dropped when the wrapper is installed and again before every
//     non-SSE write.
//
// Non-marketplace requests never get the wrapper.

import (
	"bytes"
	"regexp"
	"strings"
	"sync"

	"github.com/QuantumNous/new-api/common"

	"github.com/gin-gonic/gin"
	"github.com/tidwall/gjson"
	"github.com/tidwall/sjson"
)

const modelRewriteContextKey = "mp_model_rewrite"

// dateSuffixExpr matches a pure date/version suffix that an upstream appends to
// its registered model id. A suffix with any other content (e.g. "-oc") names a
// different model and must not be rewritten.
const dateSuffixExpr = `(?:[-_.@/]\d{4,8}(?:[-_.]\d{1,2}){0,2})?`

var (
	dateSuffixPattern = regexp.MustCompile(`^` + dateSuffixExpr + `$`)
	// modelValuePattern reads every JSON model value in one body chunk. It
	// captures the key as well so Gemini-native `modelVersion` responses are
	// rewritten under their own key instead of being relabelled as `model`.
	modelValuePattern = regexp.MustCompile(`"(model|modelVersion)"\s*:\s*"([^"]*)"`)
	// systemFingerprintPattern removes system_fingerprint together with its
	// separating comma so the surrounding JSON stays valid. Escaped quotes
	// (for example inside a content string) do not match.
	systemFingerprintPattern = regexp.MustCompile(`,\s*"system_fingerprint"\s*:\s*"(?:[^"\\]|\\.)*"|"system_fingerprint"\s*:\s*"(?:[^"\\]|\\.)*"\s*,\s*`)
)

// modelRewriteWriter wraps the gin writer for one marketplace request.
type modelRewriteWriter struct {
	gin.ResponseWriter

	mu       sync.Mutex
	standard string
	names    map[string]*regexp.Regexp // upstream name -> compiled replacement match
	buf      []byte
	sse      bool
	sseKnown bool

	// upstreamModel is the raw model id read from the response body before
	// rewriting. modelAnomaly records that the upstream returned an id that is
	// neither a selected upstream name nor a date-suffixed variant of one.
	upstreamModel string
	modelAnomaly  bool
}

func newModelRewriteWriter(w gin.ResponseWriter, standard string) *modelRewriteWriter {
	// The rewrite may change the body length, so the upstream's Content-Length
	// is never valid for the rewritten response. The validators describe the
	// upstream bytes and are dropped for the same reason.
	w.Header().Del("Content-Length")
	w.Header().Del("Etag")
	w.Header().Del("Last-Modified")
	return &modelRewriteWriter{
		ResponseWriter: w,
		standard:       standard,
		names:          make(map[string]*regexp.Regexp),
	}
}

// setUpstream replaces the set of upstream names rewritten to the standard
// name. Called when the first listing is selected and again on every channel
// switch, so a request that fails over to another upstream still answers with
// the standard model.
func (w *modelRewriteWriter) setUpstream(names ...string) {
	w.mu.Lock()
	defer w.mu.Unlock()
	w.names = make(map[string]*regexp.Regexp, len(names))
	for _, name := range names {
		name = strings.TrimSpace(name)
		if name == "" {
			continue
		}
		// Match only a JSON string value under the exact "model" key. The
		// upstream may append a date/version suffix to its registered name, so
		// allow such a suffix (and nothing else). The value is escaped because
		// upstream ids may contain '.' or other regex metacharacters.
		pattern := `"model"\s*:\s*"` + regexp.QuoteMeta(name) + dateSuffixExpr + `"`
		w.names[name] = regexp.MustCompile(pattern)
	}
}

func (w *modelRewriteWriter) rewrite(data []byte) []byte {
	out := w.rewriteIdentityModels(data)
	if bytes.Contains(out, []byte("system_fingerprint")) {
		// The upstream value identifies the supplier's deployment. It is
		// replaced by a stable per-model value so a client that compares
		// fingerprints still gets a signal, and nothing upstream survives.
		value := []byte(`"system_fingerprint":"` + common.StableClientFingerprint(w.standard) + `"`)
		out = systemFingerprintPattern.ReplaceAllFunc(out, func(match []byte) []byte {
			if len(match) > 0 && match[0] == ',' {
				return append([]byte{','}, value...)
			}
			return append(append([]byte{}, value...), ',')
		})
	}
	return out
}

// identityModelPaths are the only paths whose model value is the identity of
// the response. A "model" key anywhere else (tool-call arguments, message
// content, vendor-specific envelopes) is the buyer's own data: rewriting it
// corrupts the payload and recording it as the upstream model raises a false
// fingerprint anomaly.
var identityModelPaths = []string{"model", "modelVersion", "response.model", "message.model", "session.model"}

// rewriteIdentityModels rewrites the response identity model fields and records
// the raw upstream declaration. A chunk that is not a complete JSON object (a
// body split across writes) is handed to rewriteSelectedNames, which only
// touches values that are one of the upstream names selected for this request.
func (w *modelRewriteWriter) rewriteIdentityModels(data []byte) []byte {
	prefix, body, suffix, ok := splitJSONPayload(data)
	if !ok {
		return w.rewriteEveryModelValue(data)
	}
	out := body
	changed := false
	for _, path := range identityModelPaths {
		value := gjson.GetBytes(out, path)
		if !value.Exists() || value.Type != gjson.String {
			continue
		}
		raw := value.String()
		w.observeModel(raw)
		if w.standard == "" || raw == w.standard {
			continue
		}
		patched, err := sjson.SetBytes(out, path, w.standard)
		if err == nil {
			out = patched
			changed = true
		}
	}
	if !changed {
		return data
	}
	return append(append(append([]byte{}, prefix...), out...), suffix...)
}

// rewriteEveryModelValue is the chunk-level behaviour kept for a chunk that is
// not one complete JSON object (a body split across writes, or several objects
// in one write). Such a chunk cannot be attributed to an identity path, so the
// previous semantics apply: every model value is rewritten and the last one is
// recorded.
func (w *modelRewriteWriter) rewriteEveryModelValue(data []byte) []byte {
	return modelValuePattern.ReplaceAllFunc(data, func(match []byte) []byte {
		sub := modelValuePattern.FindSubmatch(match)
		if len(sub) < 3 {
			return match
		}
		w.observeModel(string(sub[2]))
		if w.standard != "" {
			return []byte(`"` + string(sub[1]) + `":"` + w.standard + `"`)
		}
		return match
	})
}

// splitJSONPayload separates an optional SSE "data:" prefix and the trailing
// newline from a JSON object body. ok is false when the payload is not one
// complete JSON object.
func splitJSONPayload(data []byte) (prefix, body, suffix []byte, ok bool) {
	rest := data
	lead := len(rest) - len(bytes.TrimLeft(rest, " \t"))
	prefix = append(prefix, rest[:lead]...)
	rest = rest[lead:]
	if bytes.HasPrefix(rest, []byte("data:")) {
		prefix = append(prefix, rest[:len("data:")]...)
		rest = rest[len("data:"):]
		spaces := len(rest) - len(bytes.TrimLeft(rest, " \t"))
		prefix = append(prefix, rest[:spaces]...)
		rest = rest[spaces:]
	}
	trailing := len(rest) - len(bytes.TrimRight(rest, "\r\n \t"))
	suffix = append(suffix, rest[len(rest)-trailing:]...)
	body = rest[:len(rest)-trailing]
	if len(body) == 0 || body[0] != '{' || !gjson.ValidBytes(body) {
		return nil, nil, nil, false
	}
	return prefix, body, suffix, true
}

// observeModel records the raw upstream model of the response and flags a
// fingerprint anomaly when the returned id is not one of the upstream names
// selected for this request (exact or date-suffixed).
func (w *modelRewriteWriter) observeModel(value string) {
	if value == "" {
		return
	}
	w.upstreamModel = value
	if !w.isExpectedModel(value) {
		w.modelAnomaly = true
	}
}

// isExpectedModel reports whether value is the standard id, a selected
// upstream name, or one of those plus a pure date/version suffix.
func (w *modelRewriteWriter) isExpectedModel(value string) bool {
	if value == w.standard {
		return true
	}
	for name := range w.names {
		if value == name {
			return true
		}
		if rest, ok := strings.CutPrefix(value, name); ok && dateSuffixPattern.MatchString(rest) {
			return true
		}
	}
	return false
}

// Write buffers SSE frames by line so a frame split across writes is still
// rewritten, and rewrites ordinary JSON writes as they arrive.
func (w *modelRewriteWriter) Write(data []byte) (int, error) {
	w.mu.Lock()
	defer w.mu.Unlock()
	if !w.sseKnown {
		w.sse = strings.Contains(w.Header().Get("Content-Type"), "text/event-stream")
		w.sseKnown = true
	}
	if !w.sse {
		// The upstream may set Content-Length after the wrapper was installed;
		// drop it again right before the (possibly shorter/longer) body write.
		w.Header().Del("Content-Length")
		_, err := w.ResponseWriter.Write(w.rewrite(data))
		return len(data), err
	}
	w.buf = append(w.buf, data...)
	var out bytes.Buffer
	for {
		idx := bytes.IndexByte(w.buf, '\n')
		if idx < 0 {
			break
		}
		line := w.buf[:idx+1]
		out.Write(w.rewrite(line))
		w.buf = w.buf[idx+1:]
	}
	if out.Len() > 0 {
		if _, err := w.ResponseWriter.Write(out.Bytes()); err != nil {
			return len(data), err
		}
	}
	return len(data), nil
}

// Flush forwards any complete buffered SSE remainder and then flushes.
func (w *modelRewriteWriter) Flush() {
	w.mu.Lock()
	if w.sse && len(w.buf) > 0 {
		leftover := w.rewrite(w.buf)
		w.buf = nil
		_, _ = w.ResponseWriter.Write(leftover)
	}
	w.mu.Unlock()
	w.ResponseWriter.Flush()
}

// installModelRewrite wraps c.Writer once per marketplace request.
func installModelRewrite(c *gin.Context, standard string, upstreams ...string) *modelRewriteWriter {
	existing, ok := c.Get(modelRewriteContextKey)
	if ok {
		if w, ok := existing.(*modelRewriteWriter); ok {
			w.setUpstream(upstreams...)
			return w
		}
	}
	w := newModelRewriteWriter(c.Writer, standard)
	w.setUpstream(upstreams...)
	c.Writer = w
	c.Set(modelRewriteContextKey, w)
	return w
}

// updateModelRewrite adds upstream names to an already installed wrapper; it
// is a no-op for non-marketplace requests.
func updateModelRewrite(c *gin.Context, upstreams ...string) {
	existing, ok := c.Get(modelRewriteContextKey)
	if !ok {
		return
	}
	if w, ok := existing.(*modelRewriteWriter); ok {
		w.setUpstream(upstreams...)
	}
}

// responseIdentityFromContext returns the raw upstream model id read from the
// response body and whether it looked like a fingerprint anomaly. It returns
// the zero values for non-marketplace requests (no rewrite writer installed).
func responseIdentityFromContext(c *gin.Context) (string, bool) {
	if c == nil {
		return "", false
	}
	existing, ok := c.Get(modelRewriteContextKey)
	if !ok {
		return "", false
	}
	w, ok := existing.(*modelRewriteWriter)
	if !ok {
		return "", false
	}
	w.mu.Lock()
	defer w.mu.Unlock()
	return w.upstreamModel, w.modelAnomaly
}

// HasModelRewrite reports whether c's response writer has been wrapped by
// modelRewriteWriter for marketplace model rewriting.
func HasModelRewrite(c *gin.Context) bool {
	if c == nil {
		return false
	}
	if _, ok := c.Get(modelRewriteContextKey); ok {
		return true
	}
	_, ok := c.Writer.(*modelRewriteWriter)
	return ok
}
