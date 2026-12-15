package marketplace

// api_notify_channel.go — the user-facing CRUD + test endpoints of the
// external notification channel (WS-D2). Targets are write-only secrets: the
// API echoes a masked hint, never the plaintext.

import (
	"errors"
	"net/http"
	"strings"
	"time"

	"github.com/gin-gonic/gin"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/constant"
)

type notifyChannelView struct {
	Kind    string   `json:"kind"`
	Target  string   `json:"target"` // masked hint only
	Events  []string `json:"events"`
	Enabled bool     `json:"enabled"`
}

type notifyChannelRequest struct {
	Kind    string   `json:"kind"`
	Target  string   `json:"target"`
	Events  []string `json:"events"`
	Enabled *bool    `json:"enabled"`
}

// getNotifyChannel serves GET /notify-channel.
func getNotifyChannel(c *gin.Context) {
	userID := int64(common.GetContextKeyInt(c, constant.ContextKeyUserId))
	if userID <= 0 {
		common.ApiErrorStatus(c, http.StatusUnauthorized, errors.New("unauthorized"))
		return
	}
	db, _ := relayState()
	if db == nil {
		common.ApiErrorStatus(c, http.StatusInternalServerError, errors.New("marketplace is not initialized"))
		return
	}
	var ch NotifyChannel
	err := db.Where("user_id = ?", userID).Take(&ch).Error
	if err != nil {
		// No channel yet is a valid empty state, not an error.
		common.ApiSuccess(c, gin.H{"configured": false})
		return
	}
	target, _ := decryptNotifyTarget(ch.TargetEncrypted)
	var events []string
	_ = common.UnmarshalJsonStr(strings.TrimSpace(ch.Events), &events)
	common.ApiSuccess(c, gin.H{
		"configured": true,
		"channel": notifyChannelView{
			Kind:    ch.Kind,
			Target:  maskNotifyTarget(ch.Kind, target),
			Events:  events,
			Enabled: ch.Enabled,
		},
	})
}

// putNotifyChannel serves PUT /notify-channel — create or replace the user's
// single channel. The target is re-validated, encrypted at rest and never
// echoed back.
func putNotifyChannel(c *gin.Context) {
	userID := int64(common.GetContextKeyInt(c, constant.ContextKeyUserId))
	if userID <= 0 {
		common.ApiErrorStatus(c, http.StatusUnauthorized, errors.New("unauthorized"))
		return
	}
	db, _ := relayState()
	if db == nil {
		common.ApiErrorStatus(c, http.StatusInternalServerError, errors.New("marketplace is not initialized"))
		return
	}
	var req notifyChannelRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		common.ApiErrorStatus(c, http.StatusBadRequest, errors.New("invalid request body"))
		return
	}
	kind := strings.TrimSpace(req.Kind)
	target := strings.TrimSpace(req.Target)
	if kind != NotifyChannelKindWebhook && kind != NotifyChannelKindTelegram {
		common.ApiErrorStatus(c, http.StatusBadRequest, ErrNotifyChannelKind)
		return
	}
	if err := validateNotifyTarget(kind, target); err != nil {
		status := http.StatusBadRequest
		if errors.Is(err, ErrNotifyTelegramOff) {
			status = http.StatusConflict
		}
		common.ApiErrorStatus(c, status, err)
		return
	}
	for _, e := range req.Events {
		if _, ok := notificationKinds[e]; !ok {
			common.ApiErrorStatus(c, http.StatusBadRequest, errors.New("unknown event kind: "+e))
			return
		}
	}
	encrypted, err := encryptNotifyTarget(target)
	if err != nil {
		common.ApiErrorStatus(c, http.StatusInternalServerError, errors.New("failed to encrypt the target"))
		return
	}
	eventsJSON := ""
	if len(req.Events) > 0 {
		raw, _ := common.Marshal(req.Events)
		eventsJSON = string(raw)
	}
	enabled := true
	if req.Enabled != nil {
		enabled = *req.Enabled
	}
	var ch NotifyChannel
	found := db.Where("user_id = ?", userID).Take(&ch).Error == nil
	if !found {
		ch = NotifyChannel{UserID: userID}
	}
	ch.Kind = kind
	ch.TargetEncrypted = encrypted
	ch.Events = eventsJSON
	ch.Enabled = enabled
	var saveErr error
	if found {
		saveErr = db.Save(&ch).Error
	} else {
		saveErr = db.Create(&ch).Error
	}
	if saveErr != nil {
		common.ApiErrorStatus(c, http.StatusInternalServerError, errors.New("failed to save the channel"))
		return
	}
	common.ApiSuccess(c, gin.H{"configured": true})
}

// postNotifyChannelTest serves POST /notify-channel/test — renders a fixed
// smoke message through the saved channel synchronously so the answer can
// report the endpoint's response.
func postNotifyChannelTest(c *gin.Context) {
	userID := int64(common.GetContextKeyInt(c, constant.ContextKeyUserId))
	if userID <= 0 {
		common.ApiErrorStatus(c, http.StatusUnauthorized, errors.New("unauthorized"))
		return
	}
	db, _ := relayState()
	if db == nil {
		common.ApiErrorStatus(c, http.StatusInternalServerError, errors.New("marketplace is not initialized"))
		return
	}
	var ch NotifyChannel
	if err := db.Where("user_id = ?", userID).Take(&ch).Error; err != nil {
		common.ApiErrorStatus(c, http.StatusNotFound, ErrNotifyChannelNotFound)
		return
	}
	target, err := decryptNotifyTarget(ch.TargetEncrypted)
	if err != nil {
		common.ApiErrorStatus(c, http.StatusInternalServerError, errors.New("stored target is undecryptable"))
		return
	}
	if err := postNotifyTarget(ch.Kind, target, "LLM Jar 通知连通性测试 / notification test"); err != nil {
		common.ApiErrorStatus(c, http.StatusBadGateway, errors.New("delivery failed: "+err.Error()))
		return
	}
	// Throttle mirrors the live path so a test cannot be used to spam.
	notifyThrottle.Store(userID, time.Now())
	common.ApiSuccess(c, gin.H{"delivered": true})
}
