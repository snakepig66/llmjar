package middleware

import (
	"net/http"
	"strings"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/model"

	"github.com/gin-gonic/gin"
)

const (
	wafBlockedMessage = "Your IP address is blocked."
	wafBlockedCode    = "ip_blocked"
)

// WAF blocks requests from IPs that currently hold an active ban when
// waf.config.enabled is true. It runs before authentication and business
// handlers, so a banned IP cannot log in, call management APIs, or invoke relay
// endpoints.
//
// Cost when disabled: one OptionMap read (shared RWMutex) and a tiny JSON
// decode per request, zero database queries. No config cache is kept: the
// OptionMap is the single source of truth, so an operator config PUT takes
// effect immediately and a periodic SyncOptions reload from the database is
// picked up without another layer to invalidate.
//
// Coverage: all /api routes (management, user and public, including login,
// admin and /api/status) and all relay routes (/v1, /v1beta, /pg, /mj,
// /:mode/mj and the legacy /dashboard/billing relay). Static frontend files
// and SPA fallbacks are served outside these prefixes and are not blocked, so
// a banned IP can still load the page (including the legacy /dashboard/*
// console pages) while every API and relay call answers 403. Admin routes are
// covered too: a root IP that cannot reach the lift/disable endpoints must be
// recovered out of band, either by lifting the row in mp_ip_bans (set
// lifted_at > 0) or by disabling waf.config in the options table (picked up
// within SYNC_FREQUENCY, default 60s, or on restart).
//
// Database lookup failures fail open (the request proceeds) and log only the
// database error: a transient DB outage must not turn into a full outage, and
// ban reasons or other ledger fields are never returned or logged.
func WAF() gin.HandlerFunc {
	return func(c *gin.Context) {
		config := model.GetWAFConfig()
		if !config.Enabled {
			c.Next()
			return
		}
		if !wafProtectedRequest(c) {
			c.Next()
			return
		}
		banned, err := model.IsIPBanned(c.ClientIP())
		if err != nil {
			common.SysError(common.LogText("waf ip ban lookup failed: %s", err.Error()))
			c.Next()
			return
		}
		if !banned {
			c.Next()
			return
		}
		writeWAFBlocked(c)
		c.Abort()
	}
}

// wafProtectedRequest reports whether the request targets an API or relay
// route. API and relay prefixes are checked on the raw URL path so unknown
// paths under them are also rejected; the mode-scoped Midjourney relay
// (/:mode/mj/...) is matched through the resolved route template.
func wafProtectedRequest(c *gin.Context) bool {
	path := c.Request.URL.Path
	for _, prefix := range []string{"/api", "/v1", "/v1beta", "/pg", "/mj", "/dashboard/billing"} {
		if path == prefix || strings.HasPrefix(path, prefix+"/") {
			return true
		}
	}
	fullPath := c.FullPath()
	return fullPath == "/:mode/mj" || strings.HasPrefix(fullPath, "/:mode/mj/")
}

// writeWAFBlocked returns 403 in the response shape each caller already parses:
// /api routes use the web API envelope (with the stable code ip_blocked), while
// relay routes use the OpenAI error envelope. The ban reason and row details
// are never disclosed.
func writeWAFBlocked(c *gin.Context) {
	if path := c.Request.URL.Path; path == "/api" || strings.HasPrefix(path, "/api/") {
		common.ApiErrorStatus(c, http.StatusForbidden, common.NewMessage(wafBlockedMessage), gin.H{"code": wafBlockedCode})
		return
	}
	c.JSON(http.StatusForbidden, gin.H{
		"error": gin.H{
			"message": wafBlockedMessage,
			"type":    wafBlockedCode,
			"code":    wafBlockedCode,
		},
	})
}
