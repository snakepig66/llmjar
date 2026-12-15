package marketplace

// webhook.go — seller external notification channels (WS-D2): user-configured
// webhook URLs (飞书/企微/钉钉/Slack) and Telegram chat targets that mirror key
// marketplace events out of the notification center.
//
// Security contract:
//   - targets are AES-256-GCM encrypted at rest with the same key material as
//     listing keys; APIs only echo a masked hint;
//   - delivery goes through EgressVerifyHTTPClient: dial-time public-IP
//     validation on every resolved address, redirects never followed — a
//     webhook can never be aimed at the intranet, and HTTPS is enforced when
//     the target is saved;
//   - delivery is fire-and-forget asynchronous with a hard timeout and a
//     per-user minimum interval, so a slow endpoint cannot stall anything.

import (
	"bytes"
	"context"
	"encoding/base64"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"os"
	"strings"
	"sync"
	"time"

	"gorm.io/gorm"

	"github.com/QuantumNous/new-api/common"
)

// NotifyChannel is one user's external push target (mp_notify_channels).
// TargetEncrypted holds the base64-armored AES-GCM blob of the webhook URL
// or the Telegram chat id; Events is a JSON array of notification kinds,
// empty meaning every kind.
type NotifyChannel struct {
	ID              int64  `gorm:"primaryKey"`
	UserID          int64  `gorm:"not null;uniqueIndex"` // one channel per user (v1)
	Kind            string `gorm:"size:16;not null"`     // webhook / telegram
	TargetEncrypted string `gorm:"type:text;not null"`
	Events          string `gorm:"type:text;not null;default:''"`
	Enabled         bool   `gorm:"not null"`
	CreatedAt       time.Time
	UpdatedAt       time.Time
}

func (NotifyChannel) TableName() string { return "mp_notify_channels" }

const (
	NotifyChannelKindWebhook  = "webhook"
	NotifyChannelKindTelegram = "telegram"
)

var (
	ErrNotifyChannelKind     = errors.New("marketplace: unknown notification channel kind")
	ErrNotifyChannelTarget   = errors.New("marketplace: invalid notification target")
	ErrNotifyTelegramOff     = errors.New("marketplace: telegram bot is not configured")
	ErrNotifyChannelNotFound = errors.New("marketplace: notification channel not found")
)

// validateNotifyTarget enforces the save-time shape rules. For webhooks the
// SSRF defense proper lives at dial time (the delivery client refuses
// non-public IPs on every resolved address and never follows redirects); here
// we insist on a well-formed HTTPS URL without userinfo so obviously
// dangerous inputs never reach the database. Telegram targets are numeric
// chat ids (negative for groups), validated loosely because Telegram owns
// the namespace.
func validateNotifyTarget(kind, target string) error {
	target = strings.TrimSpace(target)
	switch kind {
	case NotifyChannelKindWebhook:
		u, err := url.Parse(target)
		if err != nil || u.Host == "" {
			return ErrNotifyChannelTarget
		}
		if u.Scheme != "https" || u.User != nil {
			return ErrNotifyChannelTarget
		}
		return nil
	case NotifyChannelKindTelegram:
		if telegramBotToken() == "" {
			return ErrNotifyTelegramOff
		}
		if len(target) < 3 || len(target) > 32 {
			return ErrNotifyChannelTarget
		}
		for _, r := range target {
			if r != '-' && (r < '0' || r > '9') {
				return ErrNotifyChannelTarget
			}
		}
		return nil
	}
	return ErrNotifyChannelKind
}

func telegramBotToken() string {
	return strings.TrimSpace(os.Getenv("MP_TELEGRAM_BOT_TOKEN"))
}

func encryptNotifyTarget(plaintext string) (string, error) {
	blob, err := EncryptListingKey(plaintext)
	if err != nil {
		return "", err
	}
	return base64.StdEncoding.EncodeToString(blob), nil
}

func decryptNotifyTarget(stored string) (string, error) {
	blob, err := base64.StdEncoding.DecodeString(strings.TrimSpace(stored))
	if err != nil {
		return "", errors.New("marketplace: stored notify target is malformed")
	}
	return DecryptListingKey(blob)
}

// maskNotifyTarget renders the only shape the API may echo: scheme/host for
// webhooks with the path (which carries the secret token) dropped, or the
// trailing digits of a chat id.
func maskNotifyTarget(kind, target string) string {
	if kind == NotifyChannelKindWebhook {
		if u, err := url.Parse(target); err == nil {
			return u.Scheme + "://" + u.Host + "/···"
		}
		return "···"
	}
	if len(target) > 4 {
		return "···" + target[len(target)-4:]
	}
	return "···"
}

// webhookPayload renders the platform-specific body. The host suffix decides
// the schema: 飞书/企微/钉钉/Slack all accept simple text messages but under
// different envelope keys; anything else gets the Slack-shaped default.
func webhookPayload(host, text string) map[string]any {
	host = strings.ToLower(host)
	switch {
	case strings.HasSuffix(host, "feishu.cn") || strings.HasSuffix(host, "larksuite.com"):
		return map[string]any{"msg_type": "text", "content": map[string]any{"text": text}}
	case strings.HasSuffix(host, "qyapi.weixin.qq.com"):
		return map[string]any{"msgtype": "text", "text": map[string]any{"content": text}}
	case strings.HasSuffix(host, "dingtalk.com"):
		return map[string]any{"msgtype": "text", "text": map[string]any{"content": text}}
	default:
		// Slack and generic endpoints.
		return map[string]any{"text": text}
	}
}

// ---------------------------------------------------------------------------
// Delivery

const (
	notifyDeliveryTimeout   = 5 * time.Second
	notifyUserMinInterval   = 2 * time.Second
	notifyDeliveryBodyLimit = 2000
)

var notifyThrottle sync.Map // userID(int64) -> time.Time of last delivery

// deliverExternalNotifications fans a freshly written notification out to the
// user's external channels. It never blocks the caller: delivery runs in its
// own goroutine with a hard timeout, and a per-user throttle keeps event
// storms from hammering the endpoint.
func deliverExternalNotifications(db *gorm.DB, userID int64, kind, title, body, link string) {
	if db == nil || userID <= 0 {
		return
	}
	var channels []NotifyChannel
	if err := db.Where("user_id = ? AND enabled = ?", userID, true).Find(&channels).Error; err != nil || len(channels) == 0 {
		return
	}
	text := title
	if body != "" {
		text = title + "\n" + body
	}
	if link != "" {
		text += "\n" + link
	}
	if len([]rune(text)) > notifyDeliveryBodyLimit {
		text = string([]rune(text)[:notifyDeliveryBodyLimit])
	}
	delivered := false
	for _, ch := range channels {
		if !notifyChannelSubscribed(ch, kind) {
			continue
		}
		if delivered {
			break // v1 has at most one row per user; the loop is defensive
		}
		if last, ok := notifyThrottle.Load(userID); ok {
			if ts, isTime := last.(time.Time); isTime && time.Since(ts) < notifyUserMinInterval {
				continue
			}
		}
		target, err := decryptNotifyTarget(ch.TargetEncrypted)
		if err != nil {
			common.SysError(fmt.Sprintf("marketplace: notify channel %d undecryptable: %v", ch.ID, err))
			continue
		}
		notifyThrottle.Store(userID, time.Now())
		delivered = true
		go func(kind, target, text string) {
			if err := postNotifyTarget(kind, target, text); err != nil {
				common.SysError(fmt.Sprintf("marketplace: external notify delivery failed (%s): %v", kind, err))
			}
		}(ch.Kind, target, text)
	}
}

func notifyChannelSubscribed(ch NotifyChannel, kind string) bool {
	events := strings.TrimSpace(ch.Events)
	if events == "" || events == "[]" {
		return true
	}
	var list []string
	if err := common.UnmarshalJsonStr(events, &list); err != nil {
		return true
	}
	for _, e := range list {
		if e == kind {
			return true
		}
	}
	return false
}

// postNotifyTarget posts the rendered payload with the SSRF-safe client. The
// 5s cap rides on the request context; the client additionally enforces its
// own dial/TLS/header timeouts.
func postNotifyTarget(kind, target, text string) error {
	var endpoint string
	var payload map[string]any
	switch kind {
	case NotifyChannelKindWebhook:
		u, err := url.Parse(target)
		if err != nil {
			return err
		}
		endpoint = target
		payload = webhookPayload(u.Host, text)
	case NotifyChannelKindTelegram:
		token := telegramBotToken()
		if token == "" {
			return ErrNotifyTelegramOff
		}
		endpoint = "https://api.telegram.org/bot" + token + "/sendMessage"
		payload = map[string]any{"chat_id": target, "text": text}
	default:
		return ErrNotifyChannelKind
	}
	bodyBytes, err := common.Marshal(payload)
	if err != nil {
		return err
	}
	ctx, cancel := context.WithTimeout(context.Background(), notifyDeliveryTimeout)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, bytes.NewReader(bodyBytes))
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "application/json")
	resp, err := EgressVerifyHTTPClient().Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode >= 400 {
		return fmt.Errorf("endpoint answered %d", resp.StatusCode)
	}
	return nil
}
