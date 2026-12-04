package service

import (
	"fmt"
	"html"
	"sync"
	"time"

	"github.com/bytedance/gopkg/util/gopool"
	"github.com/gin-gonic/gin"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/i18n"
	"github.com/QuantumNous/new-api/model"
)

const (
	consumeAlertKeyInterval    = 10 * time.Minute
	consumeAlertGlobalInterval = 2 * time.Minute
)

var consumeAlertThrottle = struct {
	sync.Mutex
	byKey  map[string]time.Time
	global time.Time
}{byKey: make(map[string]time.Time)}

type consumeAlertEvent struct {
	Kind             string
	Reason           string
	ModelName        string
	ChannelId        int
	Username         string
	RequestId        string
	CreatedAt        int64
	UseTimeSeconds   int
	PromptTokens     int
	CompletionTokens int
}

type consumeAlertStreamStatus struct {
	Status         string `json:"status"`
	EndReason      string `json:"end_reason"`
	EndError       string `json:"end_error"`
	ErrorKind      string `json:"error_kind"`
	ResponseStatus string `json:"response_status"`
}

func classifyConsumeAlert(log *model.Log) (kind string, reason string) {
	if log == nil || log.Type != model.LogTypeConsume {
		return "", ""
	}
	var payload struct {
		StreamStatus consumeAlertStreamStatus `json:"stream_status"`
	}
	if log.Other != "" {
		if err := common.Unmarshal([]byte(log.Other), &payload); err != nil {
			return "", ""
		}
	}
	stream := payload.StreamStatus
	if stream.EndReason == "client_gone" {
		if log.CompletionTokens == 0 {
			return "client_no_output", "client disconnected before any output"
		}
		return "", ""
	}
	if stream.Status == "error" || stream.ResponseStatus == "failed" || stream.ResponseStatus == "incomplete" {
		reason = stream.EndError
		if reason == "" {
			reason = stream.ErrorKind
		}
		if reason == "" {
			reason = stream.EndReason
		}
		if reason == "" {
			reason = "stream ended abnormally"
		}
		return "stream_error", reason
	}
	return "", ""
}

func allowConsumeAlert(key string, now time.Time) bool {
	consumeAlertThrottle.Lock()
	defer consumeAlertThrottle.Unlock()
	if now.Sub(consumeAlertThrottle.global) < consumeAlertGlobalInterval {
		return false
	}
	if last, ok := consumeAlertThrottle.byKey[key]; ok && now.Sub(last) < consumeAlertKeyInterval {
		return false
	}
	consumeAlertThrottle.byKey[key] = now
	consumeAlertThrottle.global = now
	return true
}

// RegisterConsumeLogAlerts emails administrators when a billed consumption log
// records an abnormal stream outcome. The hook extracts all request data before
// returning; database lookups and SMTP delivery run asynchronously.
func RegisterConsumeLogAlerts() {
	model.RegisterConsumeLogHook(func(_ *gin.Context, log *model.Log, _ model.RecordConsumeLogParams) {
		kind, reason := classifyConsumeAlert(log)
		if kind == "" {
			return
		}
		key := fmt.Sprintf("%s:%d:%s", kind, log.ChannelId, log.ModelName)
		if !allowConsumeAlert(key, time.Now()) {
			return
		}
		event := consumeAlertEvent{
			Kind:             kind,
			Reason:           reason,
			ModelName:        log.ModelName,
			ChannelId:        log.ChannelId,
			Username:         log.Username,
			RequestId:        log.RequestId,
			CreatedAt:        log.CreatedAt,
			UseTimeSeconds:   log.UseTime,
			PromptTokens:     log.PromptTokens,
			CompletionTokens: log.CompletionTokens,
		}
		gopool.Go(func() {
			notifyConsumeLogAlert(event)
		})
	})
}

func notifyConsumeLogAlert(event consumeAlertEvent) {
	channelName := fmt.Sprintf("#%d", event.ChannelId)
	if channel, err := model.GetChannelById(event.ChannelId, true); err == nil && channel.Name != "" {
		channelName = channel.Name
	}
	params := map[string]any{
		"Name":      html.EscapeString(channelName),
		"Id":        event.ChannelId,
		"Model":     html.EscapeString(event.ModelName),
		"User":      html.EscapeString(event.Username),
		"Time":      time.Unix(event.CreatedAt, 0).In(time.FixedZone("CST", 8*3600)).Format("2006-01-02 15:04:05"),
		"UseTime":   event.UseTimeSeconds,
		"Input":     event.PromptTokens,
		"Output":    event.CompletionTokens,
		"RequestId": html.EscapeString(event.RequestId),
	}
	NotifyChannelWatchers(fmt.Sprintf("consume_alert_%d_%s", event.ChannelId, event.Kind), func(lang string) (string, string) {
		reason := event.Reason
		if event.Kind == "client_no_output" && len(lang) >= 2 && lang[:2] == "zh" {
			reason = "客户端在模型输出前断开连接"
		}
		params["Reason"] = html.EscapeString(reason)
		return i18n.Translate(lang, i18n.MsgChannelConsumeAlertSubject, params), i18n.Translate(lang, i18n.MsgChannelConsumeAlertContent, params)
	})
}
