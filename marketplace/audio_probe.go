package marketplace

// audio_probe.go — capability probe for audio models (speech / transcription).
//
// A model tagged `audio` may be a text-to-speech model (POST /v1/audio/speech)
// or an ASR model (POST /v1/audio/transcriptions). The probe tries speech
// first with the minimal JSON body; when the upstream answers with a status that
// means "this endpoint/model is not supported" (400/404/405/…, or a 2xx that is
// not audio at all) it falls back to one multipart transcription call carrying
// the embedded WAV fixture. Both failing records both reasons.
//
// The same probe feeds verification, patrol, model health, custom-channel dry
// runs and header-policy verification, so every path classifies audio models
// the same way and never guesses a chat call. Fingerprinting reuses the probe
// for both the official and candidate sides: speech responses are compared by
// audio format and non-empty payload; transcription responses by non-empty
// JSON text and, when both sides report it, usage tokens within the existing
// tokenizer tolerance. The probe is not a watermark or pixel/audio-identity
// proof.

import (
	"bytes"
	"context"
	_ "embed"
	"fmt"
	"io"
	"mime/multipart"
	"net/http"
	"strings"
	"time"

	"github.com/QuantumNous/new-api/common"
	relayconstant "github.com/QuantumNous/new-api/relay/constant"
)

// audioProbeMode is the audio protocol a probe (or a fingerprint side) used.
type audioProbeMode string

const (
	audioProbeModeSpeech        audioProbeMode = "speech"
	audioProbeModeTranscription audioProbeMode = "transcription"
)

const (
	// audioProbeInput is the minimal speech input used for callability probes.
	// The fingerprint swaps the model's verify prompt in for this value.
	audioProbeInput = "ping"
	// audioProbeVoice is the fixed voice of the minimal speech probe.
	audioProbeVoice = "alloy"
	// audioProbeTranscriptionFormat requests the structured JSON response so
	// the probe can verify a non-empty `text` field.
	audioProbeTranscriptionFormat = "json"
	audioProbeTranscriptionFile   = "probe.wav"
)

// audioProbeWAVFixture is embedded into the binary so verification never reads
// the filesystem. It is a one-second excerpt of the public-domain JFK inaugural
// address (16 kHz mono 16-bit PCM) — real speech, so ASR models answer with a
// non-empty transcript instead of treating silence/tone as empty audio.
//
//go:embed audio_probe_fixture.wav
var audioProbeWAVFixture []byte

// audioProbeResult is one audio probe attempt: the detected protocol, the
// audio payload shape (speech format or transcription JSON), the optional
// usage-token count, and the seller-facing outcome.
type audioProbeResult struct {
	mode    audioProbeMode
	format  string
	tokens  int64
	outcome modelProbeOutcome
	// fallback is set when the speech attempt's response indicates that speech
	// is not what this upstream/model serves, so the caller tries transcription.
	fallback bool
}

// probeAudioModelCall is the capability probe entry point used by
// verification, patrol, health probes, custom-channel dry runs and header
// policy verification. It returns the shared modelProbeOutcome plus the
// detected audio mode in AudioMode.
func probeAudioModelCall(ctx context.Context, client *http.Client, baseURL, model, apiKey string, headers map[string]string) modelProbeOutcome {
	res := probeAudioCall(ctx, client, baseURL, model, apiKey, headers, audioProbeInput)
	out := res.outcome
	if out.OK {
		out.AudioMode = string(res.mode)
	}
	return out
}

// probeAudioCall runs the speech probe first and falls back to transcription
// when the speech endpoint does not serve this model. prompt is the speech
// input; the transcription probe always sends the fixed WAV fixture.
func probeAudioCall(ctx context.Context, client *http.Client, baseURL, model, apiKey string, headers map[string]string, prompt string) audioProbeResult {
	start := time.Now()
	speech := probeAudioSpeechCall(ctx, client, baseURL, model, apiKey, headers, prompt)
	speech.outcome.LatencyMs = time.Since(start).Milliseconds()
	if speech.outcome.OK || !speech.fallback {
		return speech
	}
	transcription := probeAudioTranscriptionCall(ctx, client, baseURL, model, apiKey, headers)
	transcription.outcome.LatencyMs = time.Since(start).Milliseconds()
	if transcription.outcome.OK {
		return transcription
	}
	// Both failed: name both attempts so the seller sees the real reason
	// (speech unsupported or broken, and transcription failing).
	speechReason := speech.outcome.FailReason
	if speechReason == "" {
		speechReason = "speech probe failed"
	}
	transcriptionReason := transcription.outcome.FailReason
	if transcriptionReason == "" {
		transcriptionReason = "transcription probe failed"
	}
	transcription.outcome.FailReason = fmt.Sprintf("音频语音探针失败（%s）；音频转写探针失败（%s）", speechReason, transcriptionReason)
	if transcription.outcome.StatusCode == 0 {
		transcription.outcome.StatusCode = speech.outcome.StatusCode
	}
	return transcription
}

// probeAudioSpeechCall sends the minimal speech request and validates a real
// audio response: 2xx, an audio/* content type, non-empty bytes and a parseable
// WAV/MP3/OGG/FLAC/AAC structure. A non-audio 2xx or an "unsupported endpoint"
// status marks the attempt as a candidate for the transcription fallback.
func probeAudioSpeechCall(ctx context.Context, client *http.Client, baseURL, model, apiKey string, headers map[string]string, prompt string) audioProbeResult {
	res := audioProbeResult{mode: audioProbeModeSpeech}
	body, err := common.Marshal(map[string]any{
		"model": model,
		"input": prompt,
		"voice": audioProbeVoice,
	})
	if err != nil {
		res.outcome.FailReason = "无法构造模型探活请求"
		return res
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost,
		relayconstant.BuildEndpointURL(baseURL, relayconstant.EndpointOpenAIAudioSpeech), bytes.NewReader(body))
	if err != nil {
		res.outcome.FailReason = "上游地址格式不正确"
		return res
	}
	req.Header.Set("Authorization", "Bearer "+apiKey)
	req.Header.Set("Content-Type", "application/json")
	applyProbeHeaders(req, headers)
	start := time.Now()
	resp, err := client.Do(req)
	res.outcome.LatencyMs = time.Since(start).Milliseconds()
	if err != nil {
		if ctx.Err() != nil {
			res.outcome.FailReason = "模型探活超时"
		} else {
			res.outcome.FailReason = "模型探活失败：" + stripKey(err.Error(), apiKey)
		}
		return res
	}
	defer resp.Body.Close()
	res.outcome.StatusCode = resp.StatusCode
	if !capabilityProbeStatusOK(resp.StatusCode) {
		if audioSpeechUnsupportedStatus(resp.StatusCode) {
			res.outcome = capabilityProbeHTTPFailure(resp, apiKey, res.outcome)
			res.fallback = true
			return res
		}
		res.outcome = capabilityProbeHTTPFailure(resp, apiKey, res.outcome)
		return res
	}
	contentType := strings.ToLower(strings.TrimSpace(resp.Header.Get("Content-Type")))
	if !strings.HasPrefix(contentType, "audio/") {
		// A 2xx JSON/text answer to /audio/speech usually means the upstream
		// routed the request to a generic handler or only serves the
		// transcription endpoint; try transcription before failing.
		raw, _ := io.ReadAll(io.LimitReader(resp.Body, 4096))
		res.outcome.UpstreamMessage = sanitizeUpstreamMessage(string(raw), apiKey)
		res.outcome.FailReason = "模型返回的响应不是有效音频"
		res.fallback = true
		return res
	}
	raw, err := io.ReadAll(io.LimitReader(resp.Body, maxVerifyBodyBytes))
	if err != nil {
		res.outcome.FailReason = "读取模型音频响应失败"
		return res
	}
	if len(raw) == 0 {
		res.outcome.FailReason = "模型返回的音频数据为空"
		return res
	}
	format, ok := audioPayloadFormat(raw)
	if !ok {
		res.outcome.FailReason = "模型返回的音频数据无法解析"
		return res
	}
	res.format = format
	res.outcome.OK = true
	return res
}

// audioSpeechUnsupportedStatus reports whether a speech attempt's status means
// the model is not served on the speech endpoint (typical for ASR-only models).
// Auth, balance, rate-limit and server errors are deliberately excluded: they
// are not "unsupported speech" and must surface as their real failure.
func audioSpeechUnsupportedStatus(code int) bool {
	switch code {
	case http.StatusBadRequest, http.StatusNotFound, http.StatusMethodNotAllowed,
		http.StatusUnsupportedMediaType, http.StatusUnprocessableEntity,
		http.StatusNotImplemented:
		return true
	default:
		return false
	}
}

// probeAudioTranscriptionCall sends one minimal multipart transcription request
// carrying the embedded WAV fixture and checks a 2xx JSON response with a
// non-empty `text`. Usage tokens are captured when the upstream reports them.
func probeAudioTranscriptionCall(ctx context.Context, client *http.Client, baseURL, model, apiKey string, headers map[string]string) audioProbeResult {
	res := audioProbeResult{mode: audioProbeModeTranscription}
	var buf bytes.Buffer
	writer := multipart.NewWriter(&buf)
	if err := writer.WriteField("model", model); err != nil {
		res.outcome.FailReason = "无法构造模型探活请求"
		return res
	}
	if err := writer.WriteField("response_format", audioProbeTranscriptionFormat); err != nil {
		res.outcome.FailReason = "无法构造模型探活请求"
		return res
	}
	part, err := writer.CreateFormFile("file", audioProbeTranscriptionFile)
	if err == nil {
		_, err = part.Write(audioProbeWAVFixture)
	}
	if err != nil {
		res.outcome.FailReason = "无法构造模型探活请求"
		return res
	}
	if err := writer.Close(); err != nil {
		res.outcome.FailReason = "无法构造模型探活请求"
		return res
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost,
		relayconstant.BuildEndpointURL(baseURL, relayconstant.EndpointOpenAIAudioTranscription), bytes.NewReader(buf.Bytes()))
	if err != nil {
		res.outcome.FailReason = "上游地址格式不正确"
		return res
	}
	req.Header.Set("Authorization", "Bearer "+apiKey)
	req.Header.Set("Content-Type", writer.FormDataContentType())
	applyProbeHeaders(req, headers)
	start := time.Now()
	resp, err := client.Do(req)
	res.outcome.LatencyMs = time.Since(start).Milliseconds()
	if err != nil {
		if ctx.Err() != nil {
			res.outcome.FailReason = "模型探活超时"
		} else {
			res.outcome.FailReason = "模型探活失败：" + stripKey(err.Error(), apiKey)
		}
		return res
	}
	defer resp.Body.Close()
	res.outcome.StatusCode = resp.StatusCode
	if !capabilityProbeStatusOK(resp.StatusCode) {
		res.outcome = capabilityProbeHTTPFailure(resp, apiKey, res.outcome)
		return res
	}
	var payload struct {
		Text  string                `json:"text"`
		Usage *capabilityProbeUsage `json:"usage"`
	}
	if err := common.DecodeJson(io.LimitReader(resp.Body, maxVerifyBodyBytes), &payload); err != nil {
		res.outcome.FailReason = "模型返回了无法解析的响应"
		return res
	}
	if strings.TrimSpace(payload.Text) == "" {
		res.outcome.FailReason = "模型返回的转录文本为空"
		return res
	}
	res.tokens = audioASRProbeTokens(payload.Usage)
	res.format = audioProbeTranscriptionFormat
	res.outcome.OK = true
	return res
}

// audioASRProbeTokens normalizes the optional usage count of a transcription
// response. Prompt/input tokens represent the audio input; total_tokens is the
// fallback for providers that only report a total. 0 means the upstream
// reported no readable usage.
func audioASRProbeTokens(u *capabilityProbeUsage) int64 {
	if u == nil {
		return 0
	}
	switch {
	case u.PromptTokens > 0:
		return u.PromptTokens
	case u.InputTokens > 0:
		return u.InputTokens
	case u.TotalTokens > 0:
		return u.TotalTokens
	default:
		return 0
	}
}

// audioPayloadFormat recognizes the container/format of a speech response from
// its leading bytes. Only formats with a reliable structural signature are
// accepted; an unrecognized payload fails closed in verification and
// fingerprinting instead of claiming the audio is comparable.
func audioPayloadFormat(data []byte) (string, bool) {
	switch {
	case len(data) >= 12 && bytes.Equal(data[:4], []byte("RIFF")) && bytes.Equal(data[8:12], []byte("WAVE")):
		return "wav", true
	case len(data) >= 4 && bytes.Equal(data[:4], []byte("OggS")):
		return "ogg", true
	case len(data) >= 4 && bytes.Equal(data[:4], []byte("fLaC")):
		return "flac", true
	case len(data) >= 3 && bytes.Equal(data[:3], []byte("ID3")):
		return "mp3", true
	case len(data) >= 2 && data[0] == 0xFF && data[1]&0xE0 == 0xE0:
		// MPEG audio frame sync has a non-zero layer field; ADTS AAC keeps the
		// layer bits at zero. Both are accepted as distinct formats.
		if data[1]&0x06 != 0 {
			return "mp3", true
		}
		return "aac", true
	default:
		return "", false
	}
}

// AudioResponseUsable reports whether a non-streaming speech response carries
// usable audio bytes: a non-empty body that is either a recognized audio
// container or advertises an audio/* content type. It lets the marketplace
// refuse to charge a 2xx response that is actually an empty or JSON/text error
// body. It is only an observation hook; non-marketplace TTS billing keeps its
// existing behavior.
func AudioResponseUsable(contentType string, body []byte) bool {
	if len(body) == 0 {
		return false
	}
	if _, ok := audioPayloadFormat(body); ok {
		return true
	}
	return strings.HasPrefix(strings.ToLower(strings.TrimSpace(contentType)), "audio/")
}

// audioProbeFingerprint calls the audio probe against one channel for
// fingerprint comparison, returning the input/output token count (usage
// tokens when reported) and the protocol shape. Failure text is short English
// and never carries a key or upstream body, matching fingerprintPromptTokens'
// contract.
func audioProbeFingerprint(ctx context.Context, client *http.Client,
	vendor Vendor, apiKey, upstreamModel, prompt string) (capabilityFingerprintSide, string) {
	res := probeAudioCall(ctx, client, VendorOpenAIBase(vendor), upstreamModel, apiKey, nil, prompt)
	if !res.outcome.OK {
		return capabilityFingerprintSide{}, audioProbeFingerprintFailure(res.outcome)
	}
	return capabilityFingerprintSide{
		inputTokens: res.tokens,
		shape: capabilityProbeShape{
			audioMode:   string(res.mode),
			audioFormat: res.format,
		},
	}, ""
}

// audioProbeFingerprintFailure maps a probe outcome to the short English
// failure text used in fingerprint results. It never includes an upstream body
// or credential.
func audioProbeFingerprintFailure(out modelProbeOutcome) string {
	if out.StatusCode != 0 && !capabilityProbeStatusOK(out.StatusCode) {
		return "request returned " + httpStatusMeaning(out.StatusCode)
	}
	switch {
	case out.FailReason == "模型探活超时":
		return "request timed out"
	case strings.HasPrefix(out.FailReason, "模型探活失败"):
		return "request failed"
	case out.FailReason == "模型返回的响应不是有效音频":
		return "speech response was not valid audio"
	case out.FailReason == "模型返回的音频数据为空":
		return "speech response was empty"
	case out.FailReason == "模型返回的音频数据无法解析":
		return "speech response was not parseable audio"
	case out.FailReason == "模型返回了无法解析的响应":
		return "malformed transcription response"
	case out.FailReason == "模型返回的转录文本为空":
		return "transcription response was missing text"
	case strings.Contains(out.FailReason, "音频语音探针失败"):
		return "speech and transcription probes failed"
	default:
		return "audio probe failed"
	}
}
