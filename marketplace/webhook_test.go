package marketplace

import (
	"strings"
	"testing"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// TestValidateNotifyTarget is the table-driven save-time input boundary:
// anything but a clean public HTTPS webhook URL (or a numeric Telegram chat
// id) must be rejected before it reaches the database.
func TestValidateNotifyTarget(t *testing.T) {
	webhook := []struct {
		name   string
		target string
		ok     bool
	}{
		{"valid https webhook", "https://hooks.slack.com/services/T00/B00/xxx", true},
		{"valid feishu webhook", "https://open.feishu.cn/open-apis/bot/v2/hook/abc", true},
		{"http downgraded", "http://hooks.slack.com/services/x", false},
		{"userinfo smuggling", "https://evil@hooks.slack.com/x", false},
		{"no host", "https:///path-only", false},
		{"not a url", "not-a-url", false},
		{"empty", "", false},
		{"loopback literal passes shape but dies at dial", "https://127.0.0.1/hook", true},
	}
	for _, tc := range webhook {
		t.Run(tc.name, func(t *testing.T) {
			err := validateNotifyTarget(NotifyChannelKindWebhook, tc.target)
			if tc.ok {
				assert.NoError(t, err)
			} else {
				assert.ErrorIs(t, err, ErrNotifyChannelTarget)
			}
		})
	}
	t.Run("telegram without bot token is a conflict", func(t *testing.T) {
		t.Setenv("MP_TELEGRAM_BOT_TOKEN", "")
		assert.ErrorIs(t, validateNotifyTarget(NotifyChannelKindTelegram, "12345678"), ErrNotifyTelegramOff)
	})
	t.Run("telegram chat ids", func(t *testing.T) {
		t.Setenv("MP_TELEGRAM_BOT_TOKEN", "test-token")
		assert.NoError(t, validateNotifyTarget(NotifyChannelKindTelegram, "12345678"))
		assert.NoError(t, validateNotifyTarget(NotifyChannelKindTelegram, "-100123456789"))
		assert.ErrorIs(t, validateNotifyTarget(NotifyChannelKindTelegram, "ab12cd"), ErrNotifyChannelTarget)
		assert.ErrorIs(t, validateNotifyTarget(NotifyChannelKindTelegram, "12"), ErrNotifyChannelTarget)
	})
	t.Run("unknown kind", func(t *testing.T) {
		assert.ErrorIs(t, validateNotifyTarget("carrier-pigeon", "x"), ErrNotifyChannelKind)
	})
}

// TestWebhookPayloadFormats pins the per-platform envelope schemas.
func TestWebhookPayloadFormats(t *testing.T) {
	slack := webhookPayload("hooks.slack.com", "hello")
	assert.Equal(t, "hello", slack["text"])

	feishu := webhookPayload("open.feishu.cn", "hello")
	assert.Equal(t, "text", feishu["msg_type"])
	assert.Equal(t, map[string]any{"text": "hello"}, feishu["content"])

	wecom := webhookPayload("qyapi.weixin.qq.com", "hello")
	assert.Equal(t, "text", wecom["msgtype"])
	assert.Equal(t, map[string]any{"content": "hello"}, wecom["text"])

	ding := webhookPayload("oapi.dingtalk.com", "hello")
	assert.Equal(t, "text", ding["msgtype"])

	generic := webhookPayload("example.com", "hello")
	assert.Equal(t, "hello", generic["text"], "unknown hosts fall back to the slack shape")
}

// TestNotifyTargetCryptoRoundtrip pins encrypt/decrypt + masking: the stored
// blob never contains the plaintext and the mask never echoes the secret
// path.
func TestNotifyTargetCryptoRoundtrip(t *testing.T) {
	old := anonSecret
	SetAnonSecret("notify-crypto-test")
	t.Cleanup(func() { anonSecret = old })

	raw := "https://hooks.slack.com/services/T00/B00/secret-token"
	encrypted, err := encryptNotifyTarget(raw)
	require.NoError(t, err)
	assert.NotContains(t, encrypted, "secret-token")

	back, err := decryptNotifyTarget(encrypted)
	require.NoError(t, err)
	assert.Equal(t, raw, back)

	masked := maskNotifyTarget(NotifyChannelKindWebhook, raw)
	assert.Equal(t, "https://hooks.slack.com/···", masked)
	assert.NotContains(t, masked, "secret-token")
	assert.Equal(t, "···5678", maskNotifyTarget(NotifyChannelKindTelegram, "-10012345678"))
}

// TestNotifyDeliveryRefusesLoopback is the SSRF acceptance proof: even when a
// loopback target somehow reaches the delivery path, the egress client must
// refuse the dial.
func TestNotifyDeliveryRefusesLoopback(t *testing.T) {
	err := postNotifyTarget(NotifyChannelKindWebhook, "https://127.0.0.1:9/hook", "probe")
	require.Error(t, err)
	err = postNotifyTarget(NotifyChannelKindWebhook, "https://[::1]/hook", "probe")
	require.Error(t, err)
	err = postNotifyTarget(NotifyChannelKindWebhook, "https://192.168.1.1/hook", "probe")
	require.Error(t, err)
	assert.False(t, strings.Contains(err.Error(), "200"))
}
