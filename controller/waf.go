package controller

import (
	"errors"
	"net/http"
	"strings"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/model"

	"github.com/gin-gonic/gin"
)

// Local WAF IP ban ledger HTTP layer: operator configuration, ban management
// and lift. Validation, active uniqueness, concurrency and status computation
// live in model/waf.go; this file maps payloads and model errors to the
// English API contract and records audit. Nothing here calls Cloudflare, RainYun
// or any other external firewall: an external edge rule is still applied out of
// band, while the local middleware in middleware/waf.go enforces this ledger.

const (
	wafBanAuditAction   = "waf.ban"
	wafUnbanAuditAction = "waf.unban"
)

type wafBanRequest struct {
	IP      string `json:"ip"`
	Minutes *int   `json:"minutes"`
	Reason  string `json:"reason"`
}

// respondWAFBanError maps model errors to HTTP statuses and English messages.
// An unrecognized error falls back to a 500 with the caller's message.
func respondWAFBanError(c *gin.Context, err error, fallbackMessage string) {
	var message *common.Message
	switch {
	case errors.As(err, &message):
		common.ApiErrorStatus(c, http.StatusBadRequest, message)
	case errors.Is(err, model.ErrWAFBanAlreadyBanned):
		common.ApiErrorStatus(c, http.StatusConflict, common.NewMessage("IP is already banned"))
	case errors.Is(err, model.ErrWAFBanNotActive):
		common.ApiErrorStatus(c, http.StatusConflict, common.NewMessage("IP ban is not active"))
	case errors.Is(err, model.ErrWAFBanNotFound):
		common.ApiErrorStatus(c, http.StatusNotFound, common.NewMessage("IP ban not found"))
	default:
		common.ApiErrorStatus(c, http.StatusInternalServerError, common.NewMessage(fallbackMessage))
	}
}

// AdminGetWAFConfig returns the normalized waf.config values.
func AdminGetWAFConfig(c *gin.Context) {
	common.ApiSuccess(c, model.GetWAFConfig())
}

// AdminUpdateWAFConfig validates and persists waf.config and audits the option
// key only (never the enabled flag or default duration).
func AdminUpdateWAFConfig(c *gin.Context) {
	var request *model.WAFConfig
	if err := common.DecodeJson(c.Request.Body, &request); err != nil || request == nil {
		common.ApiErrorStatus(c, http.StatusBadRequest, common.NewMessage("Invalid WAF config payload"))
		return
	}
	config, err := model.SaveWAFConfig(*request)
	if err != nil {
		var message *common.Message
		if errors.As(err, &message) {
			common.ApiErrorStatus(c, http.StatusBadRequest, message)
			return
		}
		common.ApiErrorStatus(c, http.StatusInternalServerError, common.NewMessage("Failed to save WAF config"))
		return
	}
	recordManageAudit(c, "option.update", map[string]any{"key": model.WAFConfigOptionKey})
	common.ApiSuccess(c, config)
}

// AdminGetWAFBans lists bans newest first, optionally filtered by computed
// status (active/lifted/expired) and by a keyword matched against ip or reason.
func AdminGetWAFBans(c *gin.Context) {
	status := strings.TrimSpace(c.Query("status"))
	if status != "" && !model.IsValidWAFBanStatus(status) {
		common.ApiErrorStatus(c, http.StatusBadRequest, common.NewMessage("Invalid IP ban status"))
		return
	}
	pageInfo := scPageQuery(c)
	bans, total, err := model.ListIPBans(status, c.Query("keyword"), pageInfo)
	if err != nil {
		common.ApiErrorStatus(c, http.StatusInternalServerError, common.NewMessage("Failed to load IP bans"))
		return
	}
	pageInfo.SetTotal(int(total))
	pageInfo.SetItems(bans)
	common.ApiSuccess(c, pageInfo)
}

// AdminCreateWAFBan validates the request, creates one active ban and audits
// waf.ban with the normalized ip, effective minutes and reason. minutes may be
// omitted (or null) to use the configured default duration.
func AdminCreateWAFBan(c *gin.Context) {
	operatorID := c.GetInt("id")
	if operatorID <= 0 {
		common.ApiErrorStatus(c, http.StatusUnauthorized, common.NewMessage("Unauthorized, insufficient privileges"))
		return
	}
	var request *wafBanRequest
	if err := common.DecodeJson(c.Request.Body, &request); err != nil || request == nil {
		common.ApiErrorStatus(c, http.StatusBadRequest, common.NewMessage("Invalid IP ban payload"))
		return
	}
	ban, err := model.CreateIPBan(request.IP, request.Minutes, request.Reason, operatorID)
	if err != nil {
		respondWAFBanError(c, err, "Failed to create IP ban")
		return
	}
	recordManageAudit(c, wafBanAuditAction, map[string]any{
		"ip":      ban.IP,
		"minutes": ban.Minutes,
		"reason":  ban.Reason,
	})
	common.ApiSuccess(c, ban)
}

// AdminLiftWAFBan lifts one active ban and audits waf.unban with the ban IP.
// Lifted and expired bans answer 409; missing ids answer 404; malformed ids
// answer 400.
func AdminLiftWAFBan(c *gin.Context) {
	operatorID := c.GetInt("id")
	if operatorID <= 0 {
		common.ApiErrorStatus(c, http.StatusUnauthorized, common.NewMessage("Unauthorized, insufficient privileges"))
		return
	}
	banID, ok := parseSCPathID(c, "Invalid IP ban ID")
	if !ok {
		return
	}
	ban, err := model.LiftIPBan(banID, operatorID)
	if err != nil {
		respondWAFBanError(c, err, "Failed to lift IP ban")
		return
	}
	recordManageAudit(c, wafUnbanAuditAction, map[string]any{"ip": ban.IP})
	common.ApiSuccess(c, ban)
}
