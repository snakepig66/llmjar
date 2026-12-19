package controller

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"strings"
	"sync"
	"testing"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/i18n"
	"github.com/QuantumNous/new-api/middleware"
	"github.com/QuantumNous/new-api/model"

	"github.com/gin-gonic/gin"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"gorm.io/gorm"
)

// Local WAF IP ban ledger and request interception tests.
//
// TestWAFConfigAndPermissions, TestWAFBanValidationAndLifecycle,
// TestWAFBanListFiltersAndPagination, TestWAFMiddleware and
// TestWAFAccessTokenScopes run on SQLite. TestWAFConcurrency and
// TestWAFMigrationMatrix run against every configured dialect (SQLite always;
// MySQL 8 / PostgreSQL 16 when TEST_MYSQL_DSN / TEST_POSTGRES_DSN are set).
// Shared HTTP envelope, pagination, dialect and session helpers live in
// ad_slots_test.go and access_token_audit_test.go.
//
// Contracts asserted here:
//   - waf.config: defaults {false,60}, strict write validation (default
//     1..43200), lenient reads, OptionMap/DB persistence, key-only
//     option.update audit
//   - IP normalization (IPv4 dotted, IPv6 compressed) and rejection of
//     whitespace, CIDR, ports, schemes, hostnames, zones and control characters
//   - minutes default from config, 1..43200 bounds, reason 1..255 runes
//   - one active ban per normalized IP enforced through mp_ip_ban_slots:
//     concurrent creators admit exactly one winner; expired/lifted bans can be
//     re-banned; concurrent lifts admit exactly one winner
//   - list pagination/order/status filters/LIKE escaping and case-insensitive
//     keyword matching
//   - waf.ban and waf.unban audit details; waf.config persists option key only
//   - root-only management routes and PAT scopes (option:read / option:write)
//   - WAF middleware: zero DB work when disabled, /api and relay interception
//     with API/OpenAI 403 bodies and code ip_blocked, no reason leakage, IPv6
//     normalization, TrustedProxies handling, static page exemption, immediate
//     recovery after lift/expiry/config disable
//   - real InitDB twice on fresh and upgraded databases per dialect

type wafTestEnv struct {
	router     *gin.Engine
	rootToken  string
	adminToken string
	buyerToken string
	rootID     int64
	buyerID    int64
}

func newWAFTestRouter() *gin.Engine {
	gin.SetMode(gin.TestMode)
	router := gin.New()
	// Mirrors router.SetRouter: the WAF guard is installed before all routes.
	router.Use(middleware.WAF())

	okHandler := func(c *gin.Context) {
		c.JSON(http.StatusOK, gin.H{"success": true, "message": "", "data": gin.H{"ok": true}})
	}

	api := router.Group("/api")
	api.GET("/status", okHandler)
	api.POST("/user/login", okHandler)
	api.POST("/user/register", okHandler)

	admin := api.Group("/admin/waf", middleware.RootAuth())
	admin.GET("/config", AdminGetWAFConfig)
	admin.PUT("/config", AdminUpdateWAFConfig)
	admin.GET("/bans", AdminGetWAFBans)
	admin.POST("/bans", AdminCreateWAFBan)
	admin.POST("/bans/:id/lift", AdminLiftWAFBan)

	v1 := router.Group("/v1")
	v1.GET("/models", okHandler)
	v1.POST("/chat/completions", okHandler)
	v1beta := router.Group("/v1beta")
	v1beta.POST("/models/*path", okHandler)
	pg := router.Group("/pg")
	pg.POST("/chat/completions", okHandler)
	mj := router.Group("/mj")
	mj.POST("/submit/imagine", okHandler)
	modeMj := router.Group("/:mode/mj")
	modeMj.POST("/submit/imagine", okHandler)
	dashboard := router.Group("/dashboard")
	dashboard.GET("/billing/subscription", okHandler)

	// Static/SPA fallback. FullPath is empty here, so the guard's API/relay
	// path policy must leave it alone.
	router.NoRoute(func(c *gin.Context) {
		c.String(http.StatusOK, "static")
	})
	return router
}

func setupWAFTestEnv(t *testing.T, kind, dsn string) *wafTestEnv {
	t.Helper()
	previousDB, previousLogDB := model.DB, model.LOG_DB
	previousMain, previousLog := common.MainDatabaseType(), common.LogDatabaseType()
	previousRedis := common.RedisEnabled
	previousBatch := common.BatchUpdateEnabled
	previousSecret := common.SessionSecret
	previousMaster, previousSQLite := common.IsMasterNode, common.SQLitePath

	db, isolatedDSN := newSCTestDatabase(t, kind, dsn)
	if kind == "sqlite" {
		common.SQLitePath = isolatedDSN
		t.Setenv("SQL_DSN", "local")
	} else {
		t.Setenv("SQL_DSN", isolatedDSN)
	}
	t.Setenv("LOG_SQL_DSN", "")
	model.DB, model.LOG_DB = db, db
	common.SetDatabaseTypes(adSlotsDialectType(kind), adSlotsDialectType(kind))
	common.RedisEnabled = false
	common.BatchUpdateEnabled = false
	common.SessionSecret = "waf-test-secret"
	common.IsMasterNode = true
	require.NoError(t, i18n.Init())
	require.NoError(t, db.AutoMigrate(
		&model.User{},
		&model.UserSession{},
		&model.UserAccessToken{},
		&model.AuditLog{},
		&model.Option{},
		&model.IPBan{},
		&model.IPBanSlot{},
	))

	common.OptionMapRWMutex.Lock()
	previousOptionMap := common.OptionMap
	common.OptionMap = map[string]string{}
	common.OptionMapRWMutex.Unlock()
	t.Cleanup(func() {
		common.OptionMapRWMutex.Lock()
		common.OptionMap = previousOptionMap
		common.OptionMapRWMutex.Unlock()
		if current, err := model.DB.DB(); err == nil {
			_ = current.Close()
		}
		model.DB, model.LOG_DB = previousDB, previousLogDB
		common.SetDatabaseTypes(previousMain, previousLog)
		common.RedisEnabled = previousRedis
		common.BatchUpdateEnabled = previousBatch
		common.SessionSecret = previousSecret
		common.IsMasterNode, common.SQLitePath = previousMaster, previousSQLite
	})

	env := &wafTestEnv{router: newWAFTestRouter()}
	root, rootToken := createSidebarAdsSessionUser(t, "waf-root", common.RoleRootUser)
	_, adminToken := createSidebarAdsSessionUser(t, "waf-admin", common.RoleAdminUser)
	buyer, buyerToken := createSidebarAdsSessionUser(t, "waf-buyer", common.RoleCommonUser)
	env.rootID, env.rootToken = int64(root.Id), rootToken
	env.adminToken = adminToken
	env.buyerID, env.buyerToken = int64(buyer.Id), buyerToken
	return env
}

func wafSaveConfig(t *testing.T, env *wafTestEnv, enabled bool, defaultMinutes int) model.WAFConfig {
	t.Helper()
	return adSlotsDecodeSuccess[model.WAFConfig](t, adSlotsRequest(env.router, http.MethodPut,
		"/api/admin/waf/config", env.rootToken,
		scBody(t, map[string]any{"enabled": enabled, "default_ban_minutes": defaultMinutes})))
}

func wafCreateBan(t *testing.T, env *wafTestEnv, ip string, minutes *int, reason string) model.IPBan {
	t.Helper()
	payload := map[string]any{"ip": ip, "reason": reason}
	if minutes != nil {
		payload["minutes"] = *minutes
	}
	return adSlotsDecodeSuccess[model.IPBan](t, adSlotsRequest(env.router, http.MethodPost,
		"/api/admin/waf/bans", env.rootToken, scBody(t, payload)))
}

func wafReloadBan(t *testing.T, banID int64) model.IPBan {
	t.Helper()
	var ban model.IPBan
	require.NoError(t, model.DB.Where("id = ?", banID).First(&ban).Error)
	return ban
}

// wafComputedStatus mirrors the documented status rule so a row reloaded from
// the database (where Status is not a stored column) can be asserted directly.
func wafComputedStatus(ban model.IPBan, now int64) string {
	if ban.LiftedAt > 0 {
		return model.WAFStatusLifted
	}
	if ban.ExpiresAt <= now {
		return model.WAFStatusExpired
	}
	return model.WAFStatusActive
}

func wafCount(t *testing.T, value any, query string, args ...any) int64 {
	t.Helper()
	var count int64
	require.NoError(t, model.DB.Model(value).Where(query, args...).Count(&count).Error)
	return count
}

func wafSlot(t *testing.T, ip string) (model.IPBanSlot, bool) {
	t.Helper()
	var slot model.IPBanSlot
	err := model.DB.Where("ip = ?", ip).First(&slot).Error
	if err == nil {
		return slot, true
	}
	require.ErrorIs(t, err, gorm.ErrRecordNotFound)
	return model.IPBanSlot{}, false
}

func wafAudits(t *testing.T, action string) []model.AuditLog {
	t.Helper()
	var audits []model.AuditLog
	require.NoError(t, model.DB.Where("action = ?", action).Order("id ASC").Find(&audits).Error)
	return audits
}

func wafAuditParams(t *testing.T, audit model.AuditLog) model.AuditFields {
	t.Helper()
	require.NotNil(t, audit.Other.Op, "audit action %q has no structured operation", audit.Action)
	require.Equal(t, audit.Action, audit.Other.Op.Action)
	return audit.Other.Op.Params
}

// wafRequest sends a request with an explicit peer address and optional
// X-Forwarded-For header so the middleware's TrustedProxies handling can be
// exercised. Empty remoteAddr keeps httptest's default (192.0.2.1:1234).
func wafRequest(router http.Handler, method, path, token, body, remoteAddr, forwardedFor string) *httptest.ResponseRecorder {
	request := httptest.NewRequest(method, path, strings.NewReader(body))
	if body != "" {
		request.Header.Set("Content-Type", "application/json")
	}
	if token != "" {
		request.Header.Set("Authorization", "Bearer "+token)
	}
	if remoteAddr != "" {
		request.RemoteAddr = remoteAddr
	}
	if forwardedFor != "" {
		request.Header.Set("X-Forwarded-For", forwardedFor)
	}
	recorder := httptest.NewRecorder()
	router.ServeHTTP(recorder, request)
	return recorder
}

// ---------------------------------------------------------------------------
// Operator configuration: defaults, strict writes, lenient reads, persistence,
// key-only audit and the root-only authorization matrix.
// ---------------------------------------------------------------------------

func TestWAFConfigAndPermissions(t *testing.T) {
	env := setupWAFTestEnv(t, "sqlite", "")
	root, admin, buyer := env.rootToken, env.adminToken, env.buyerToken

	defaultConfig := model.WAFConfig{Enabled: false, DefaultBanMinutes: 60}
	assert.Equal(t, defaultConfig, adSlotsDecodeSuccess[model.WAFConfig](
		t, adSlotsRequest(env.router, http.MethodGet, "/api/admin/waf/config", root, "")))
	assert.Equal(t, defaultConfig, model.GetWAFConfig())

	overLimit := model.WAFMaxBanMinutes + 1
	invalidConfigs := []struct {
		name    string
		body    string
		message string
	}{
		{"malformed json", `{"enabled":`, "Invalid WAF config payload"},
		{"null payload", `null`, "Invalid WAF config payload"},
		{"wrong enabled type", `{"enabled":"yes","default_ban_minutes":60}`, "Invalid WAF config payload"},
		{"wrong duration type", `{"enabled":true,"default_ban_minutes":"60"}`, "Invalid WAF config payload"},
		{"missing duration", `{"enabled":true}`, "default_ban_minutes must be between 1 and 43200"},
		{"zero duration", `{"enabled":false,"default_ban_minutes":0}`, "default_ban_minutes must be between 1 and 43200"},
		{"negative duration", `{"enabled":false,"default_ban_minutes":-1}`, "default_ban_minutes must be between 1 and 43200"},
		{"duration over limit", fmt.Sprintf(`{"enabled":true,"default_ban_minutes":%d}`, overLimit), "default_ban_minutes must be between 1 and 43200"},
	}
	for _, tc := range invalidConfigs {
		t.Run("config "+tc.name, func(t *testing.T) {
			adSlotsExpectError(t, adSlotsRequest(env.router, http.MethodPut, "/api/admin/waf/config", root, tc.body),
				http.StatusBadRequest, tc.message)
		})
	}
	assert.Zero(t, wafCount(t, &model.Option{}, "key = ?", model.WAFConfigOptionKey), "rejected configs must not persist")
	assert.Equal(t, defaultConfig, model.GetWAFConfig())

	// Valid write: database row, OptionMap, GET response and the option.update
	// audit agree; the audit carries the option key only.
	saved := wafSaveConfig(t, env, true, 30)
	assert.Equal(t, model.WAFConfig{Enabled: true, DefaultBanMinutes: 30}, saved)
	assert.Equal(t, saved, model.GetWAFConfig())
	var storedOption model.Option
	require.NoError(t, model.DB.Where(&model.Option{Key: model.WAFConfigOptionKey}).First(&storedOption).Error)
	var storedConfig model.WAFConfig
	require.NoError(t, common.UnmarshalJsonStr(storedOption.Value, &storedConfig))
	assert.Equal(t, saved, storedConfig)
	assert.Equal(t, saved, adSlotsDecodeSuccess[model.WAFConfig](
		t, adSlotsRequest(env.router, http.MethodGet, "/api/admin/waf/config", root, "")))

	optionAudits := wafAudits(t, "option.update")
	require.Len(t, optionAudits, 1)
	optionAudit := optionAudits[0]
	assert.Equal(t, int(env.rootID), optionAudit.UserId)
	assert.Equal(t, common.RoleRootUser, optionAudit.ActorRole)
	assert.True(t, optionAudit.Success)
	optionParams := wafAuditParams(t, optionAudit)
	assert.Equal(t, model.WAFConfigOptionKey, adSlotsAuditParam(t, optionParams, "key"))
	optionAuditJSON, err := common.Marshal(optionAudit.Other)
	require.NoError(t, err)
	for _, absent := range []string{"default_ban_minutes", "enabled", `"30"`} {
		assert.NotContains(t, string(optionAuditJSON), absent)
	}

	// Read-side lenient normalization: corrupt JSON falls back to the disabled
	// defaults; a missing/non-positive duration falls back to 60; an oversized
	// duration clamps to 43200.
	storedJSON := storedOption.Value
	setOptionRaw := func(raw string) {
		common.OptionMapRWMutex.Lock()
		common.OptionMap[model.WAFConfigOptionKey] = raw
		common.OptionMapRWMutex.Unlock()
	}
	setOptionRaw(`{"enabled":"yes"}`)
	assert.Equal(t, defaultConfig, model.GetWAFConfig())
	setOptionRaw(`{"enabled":true}`)
	assert.Equal(t, model.WAFConfig{Enabled: true, DefaultBanMinutes: 60}, model.GetWAFConfig())
	setOptionRaw(`{"enabled":true,"default_ban_minutes":0}`)
	assert.Equal(t, model.WAFConfig{Enabled: true, DefaultBanMinutes: 60}, model.GetWAFConfig())
	setOptionRaw(`{"enabled":true,"default_ban_minutes":-5}`)
	assert.Equal(t, model.WAFConfig{Enabled: true, DefaultBanMinutes: 60}, model.GetWAFConfig())
	setOptionRaw(fmt.Sprintf(`{"enabled":true,"default_ban_minutes":%d}`, overLimit))
	assert.Equal(t, model.WAFConfig{Enabled: true, DefaultBanMinutes: model.WAFMaxBanMinutes}, model.GetWAFConfig())
	setOptionRaw(`{"enabled":false,"default_ban_minutes":30}`)
	assert.Equal(t, model.WAFConfig{Enabled: false, DefaultBanMinutes: 30}, model.GetWAFConfig())
	setOptionRaw(storedJSON)
	assert.Equal(t, saved, model.GetWAFConfig())

	// Root-only operator routes: anonymous 401; common user and admin 403; a
	// denied write changes nothing.
	adminRoutes := []struct {
		method, path, body string
	}{
		{http.MethodGet, "/api/admin/waf/config", ""},
		{http.MethodPut, "/api/admin/waf/config", `{"enabled":false,"default_ban_minutes":5}`},
		{http.MethodGet, "/api/admin/waf/bans", ""},
		{http.MethodPost, "/api/admin/waf/bans", `{"ip":"203.0.113.10","reason":"denied"}`},
		{http.MethodPost, "/api/admin/waf/bans/1/lift", ""},
	}
	for _, route := range adminRoutes {
		t.Run("root only "+route.method+" "+route.path, func(t *testing.T) {
			adSlotsExpectStatus(t, adSlotsRequest(env.router, route.method, route.path, "", route.body), http.StatusUnauthorized)
			for _, token := range []string{buyer, admin} {
				envelope := adSlotsExpectStatus(t, adSlotsRequest(env.router, route.method, route.path, token, route.body), http.StatusForbidden)
				assert.Equal(t, "Unauthorized, insufficient privileges", envelope.Message)
			}
		})
	}
	assert.Equal(t, saved, model.GetWAFConfig(), "denied config writes must not change the stored configuration")
	assert.Zero(t, wafCount(t, &model.IPBan{}, "1 = 1"), "denied ban writes must not create rows")
}

// ---------------------------------------------------------------------------
// Ban validation, normalization, active uniqueness, lift/expiry/re-ban and
// audit details.
// ---------------------------------------------------------------------------

func TestWAFBanValidationAndLifecycle(t *testing.T) {
	env := setupWAFTestEnv(t, "sqlite", "")
	root := env.rootToken
	wafSaveConfig(t, env, true, 45)

	// Validation failures leave no persisted row and no waf.ban audit.
	longReason := strings.Repeat("r", model.WAFMaxReasonRunes+1)
	invalidBodies := []struct {
		name    string
		body    string
		message string
	}{
		{"malformed json", `{"ip":`, "Invalid IP ban payload"},
		{"null payload", `null`, "Invalid IP ban payload"},
		{"wrong minutes type", `{"ip":"203.0.113.10","minutes":"5","reason":"x"}`, "Invalid IP ban payload"},
		{"empty object", `{}`, "ip must be a valid IPv4 or IPv6 address"},
		{"empty ip", `{"ip":"","reason":"x"}`, "ip must be a valid IPv4 or IPv6 address"},
		{"ip wrapped in spaces", `{"ip":" 203.0.113.10 ","reason":"x"}`, "ip must be a valid IPv4 or IPv6 address"},
		{"ip with trailing newline", `{"ip":"203.0.113.10\n","reason":"x"}`, "ip must be a valid IPv4 or IPv6 address"},
		{"cidr", `{"ip":"203.0.113.10/24","reason":"x"}`, "ip must be a valid IPv4 or IPv6 address"},
		{"ip with port", `{"ip":"203.0.113.10:443","reason":"x"}`, "ip must be a valid IPv4 or IPv6 address"},
		{"scheme prefix", `{"ip":"http://203.0.113.10","reason":"x"}`, "ip must be a valid IPv4 or IPv6 address"},
		{"hostname", `{"ip":"example.com","reason":"x"}`, "ip must be a valid IPv4 or IPv6 address"},
		{"ipv6 zone", `{"ip":"fe80::1%eth0","reason":"x"}`, "ip must be a valid IPv4 or IPv6 address"},
		{"minutes zero", `{"ip":"203.0.113.10","minutes":0,"reason":"x"}`, "minutes must be between 1 and 43200"},
		{"minutes negative", `{"ip":"203.0.113.10","minutes":-1,"reason":"x"}`, "minutes must be between 1 and 43200"},
		{"minutes over limit", fmt.Sprintf(`{"ip":"203.0.113.10","minutes":%d,"reason":"x"}`, model.WAFMaxBanMinutes+1), "minutes must be between 1 and 43200"},
		{"missing reason", `{"ip":"203.0.113.10"}`, "reason is required"},
		{"blank reason", `{"ip":"203.0.113.10","reason":"   "}`, "reason is required"},
		{"reason too long", scBody(t, map[string]any{"ip": "203.0.113.10", "reason": longReason}), "reason must not exceed 255 characters"},
	}
	for _, tc := range invalidBodies {
		t.Run("create "+tc.name, func(t *testing.T) {
			adSlotsExpectError(t, adSlotsRequest(env.router, http.MethodPost, "/api/admin/waf/bans", root, tc.body),
				http.StatusBadRequest, tc.message)
		})
	}
	assert.Zero(t, wafCount(t, &model.IPBan{}, "1 = 1"))
	assert.Zero(t, wafCount(t, &model.IPBanSlot{}, "1 = 1"))
	assert.Empty(t, wafAudits(t, "waf.ban"))

	// A) Omitted minutes use the configured default; reason is trimmed; the IP
	// is stored as-is (already canonical IPv4).
	banA := wafCreateBan(t, env, "203.0.113.10", nil, "  Repeated failures  ")
	assert.Equal(t, "203.0.113.10", banA.IP)
	assert.Equal(t, "Repeated failures", banA.Reason)
	assert.Equal(t, 45, banA.Minutes)
	assert.Equal(t, int(env.rootID), banA.CreatedBy)
	assert.Equal(t, int64(0), banA.LiftedAt)
	assert.Equal(t, 0, banA.LiftedBy)
	assert.Equal(t, model.WAFStatusActive, banA.Status)
	assert.Equal(t, banA.CreatedAt+45*60, banA.ExpiresAt)
	assert.Positive(t, banA.CreatedAt)
	slotA, ok := wafSlot(t, "203.0.113.10")
	require.True(t, ok)
	assert.Equal(t, banA.Id, slotA.BanID)

	// Duplicate active ban for the same IP is a 409, and the slot stays owned.
	adSlotsExpectError(t, adSlotsRequest(env.router, http.MethodPost, "/api/admin/waf/bans", root,
		scBody(t, map[string]any{"ip": "203.0.113.10", "minutes": 5, "reason": "duplicate"})),
		http.StatusConflict, "IP is already banned")
	assert.Equal(t, int64(1), wafCount(t, &model.IPBan{}, "ip = ?", "203.0.113.10"))

	// B) IPv6 input is canonicalized (lower-case, compressed); the same address
	// in compressed form collides with the stored ban.
	banB := wafCreateBan(t, env, "2001:0DB8:0000:0000:0000:0000:0000:0001", ptrInt(10), "IPv6 abuse")
	assert.Equal(t, "2001:db8::1", banB.IP)
	assert.Equal(t, 10, banB.Minutes)
	assert.Equal(t, model.WAFStatusActive, banB.Status)
	adSlotsExpectError(t, adSlotsRequest(env.router, http.MethodPost, "/api/admin/waf/bans", root,
		scBody(t, map[string]any{"ip": "2001:db8::1", "reason": "duplicate v6"})),
		http.StatusConflict, "IP is already banned")

	// C) Reason of exactly 255 runes is accepted.
	banC := wafCreateBan(t, env, "203.0.113.13", ptrInt(1), strings.Repeat("r", model.WAFMaxReasonRunes))
	assert.Len(t, banC.Reason, model.WAFMaxReasonRunes)
	assert.Equal(t, model.WAFStatusActive, banC.Status)

	// Explicit null minutes is equivalent to omitting it: the configured
	// default applies rather than a 0-minute rejection.
	banNull := adSlotsDecodeSuccess[model.IPBan](t, adSlotsRequest(env.router, http.MethodPost, "/api/admin/waf/bans", root,
		`{"ip":"203.0.113.14","minutes":null,"reason":"null minutes"}`))
	assert.Equal(t, "203.0.113.14", banNull.IP)
	assert.Equal(t, 45, banNull.Minutes)
	assert.Equal(t, model.WAFStatusActive, banNull.Status)

	// Lift: malformed id answers 400, a missing id 404, and only active bans
	// can be lifted.
	adSlotsExpectError(t, adSlotsRequest(env.router, http.MethodPost, "/api/admin/waf/bans/abc/lift", root, ""),
		http.StatusBadRequest, "Invalid IP ban ID")
	adSlotsExpectError(t, adSlotsRequest(env.router, http.MethodPost, "/api/admin/waf/bans/0/lift", root, ""),
		http.StatusBadRequest, "Invalid IP ban ID")
	adSlotsExpectError(t, adSlotsRequest(env.router, http.MethodPost, "/api/admin/waf/bans/999999/lift", root, ""),
		http.StatusNotFound, "IP ban not found")

	liftedA := adSlotsDecodeSuccess[model.IPBan](t, adSlotsRequest(env.router, http.MethodPost,
		fmt.Sprintf("/api/admin/waf/bans/%d/lift", banA.Id), root, ""))
	assert.Equal(t, banA.Id, liftedA.Id)
	assert.Equal(t, model.WAFStatusLifted, liftedA.Status)
	assert.Equal(t, int(env.rootID), liftedA.LiftedBy)
	assert.Positive(t, liftedA.LiftedAt)
	assert.Equal(t, banA.ExpiresAt, liftedA.ExpiresAt, "lift must not rewrite the original expiry")
	_, ok = wafSlot(t, "203.0.113.10")
	assert.False(t, ok, "lifting must release the active slot")
	adSlotsExpectError(t, adSlotsRequest(env.router, http.MethodPost,
		fmt.Sprintf("/api/admin/waf/bans/%d/lift", banA.Id), root, ""),
		http.StatusConflict, "IP ban is not active")

	// A lifted IP can be banned again; both rows remain in the ledger, only the
	// new one is active and owns the slot.
	banA2 := wafCreateBan(t, env, "203.0.113.10", ptrInt(5), "again")
	assert.NotEqual(t, banA.Id, banA2.Id)
	assert.Equal(t, model.WAFStatusActive, banA2.Status)
	assert.Equal(t, int64(2), wafCount(t, &model.IPBan{}, "ip = ?", "203.0.113.10"))
	slotA, ok = wafSlot(t, "203.0.113.10")
	require.True(t, ok)
	assert.Equal(t, banA2.Id, slotA.BanID)
	assert.Equal(t, model.WAFStatusLifted, wafComputedStatus(wafReloadBan(t, banA.Id), common.GetTimestamp()))

	// Expired bans compute as expired, cannot be lifted, and can be re-banned.
	require.NoError(t, model.DB.Model(&model.IPBan{}).Where("id = ?", banB.Id).
		Update("expires_at", common.GetTimestamp()-60).Error)
	expiredB := wafReloadBan(t, banB.Id)
	assert.Equal(t, model.WAFStatusExpired, wafComputedStatus(expiredB, common.GetTimestamp()))
	adSlotsExpectError(t, adSlotsRequest(env.router, http.MethodPost,
		fmt.Sprintf("/api/admin/waf/bans/%d/lift", banB.Id), root, ""),
		http.StatusConflict, "IP ban is not active")
	_, ok = wafSlot(t, banB.IP)
	assert.True(t, ok, "an expired ban leaves a stale slot that the next creator releases")

	banB2 := wafCreateBan(t, env, "2001:0db8:0:0:0:0:0:1", ptrInt(20), "after expiry")
	assert.Equal(t, "2001:db8::1", banB2.IP)
	assert.Equal(t, model.WAFStatusActive, banB2.Status)
	assert.Equal(t, int64(2), wafCount(t, &model.IPBan{}, "ip = ?", "2001:db8::1"))
	slotB, ok := wafSlot(t, "2001:db8::1")
	require.True(t, ok)
	assert.Equal(t, banB2.Id, slotB.BanID)

	// Audit: one waf.ban per successful create with ip/minutes/reason, one
	// waf.unban per successful lift with ip, attributed to the root operator.
	banAudits := wafAudits(t, "waf.ban")
	require.Len(t, banAudits, 6)
	firstBanAudit := banAudits[0]
	assert.Equal(t, int(env.rootID), firstBanAudit.UserId)
	assert.Equal(t, common.RoleRootUser, firstBanAudit.ActorRole)
	assert.True(t, firstBanAudit.Success)
	firstBanParams := wafAuditParams(t, firstBanAudit)
	assert.Equal(t, "203.0.113.10", adSlotsAuditParam(t, firstBanParams, "ip"))
	assert.Equal(t, "45", adSlotsAuditParam(t, firstBanParams, "minutes"))
	assert.Equal(t, "Repeated failures", adSlotsAuditParam(t, firstBanParams, "reason"))
	secondBanParams := wafAuditParams(t, banAudits[1])
	assert.Equal(t, "2001:db8::1", adSlotsAuditParam(t, secondBanParams, "ip"))
	assert.Equal(t, "10", adSlotsAuditParam(t, secondBanParams, "minutes"))

	unbanAudits := wafAudits(t, "waf.unban")
	require.Len(t, unbanAudits, 1)
	assert.Equal(t, int(env.rootID), unbanAudits[0].UserId)
	assert.Equal(t, common.RoleRootUser, unbanAudits[0].ActorRole)
	assert.True(t, unbanAudits[0].Success)
	unbanParams := wafAuditParams(t, unbanAudits[0])
	assert.Equal(t, "203.0.113.10", adSlotsAuditParam(t, unbanParams, "ip"))
}

func ptrInt(value int) *int { return &value }

// ---------------------------------------------------------------------------
// List endpoint: ordering, status filters, pagination, LIKE escaping,
// keyword matching and invalid filters.
// ---------------------------------------------------------------------------

func TestWAFBanListFiltersAndPagination(t *testing.T) {
	env := setupWAFTestEnv(t, "sqlite", "")
	root := env.rootToken
	now := common.GetTimestamp()
	base := now - 1000
	seeded := []model.IPBan{
		{IP: "198.51.100.1", Reason: "Repeated login failures", Minutes: 5, ExpiresAt: now + 3600, CreatedBy: int(env.rootID), CreatedAt: base + 1},
		{IP: "198.51.100.2", Reason: "Rate Limit breach", Minutes: 10, ExpiresAt: now + 3600, CreatedBy: int(env.rootID), CreatedAt: base + 2},
		{IP: "198.51.100.3", Reason: "100% abuse", Minutes: 15, ExpiresAt: now - 60, CreatedBy: int(env.rootID), CreatedAt: base + 3},
		{IP: "198.51.100.4", Reason: "under_score probe", Minutes: 20, ExpiresAt: now - 60, CreatedBy: int(env.rootID), CreatedAt: base + 4},
		{IP: "198.51.100.5", Reason: "bang!reason", Minutes: 25, ExpiresAt: now + 3600, CreatedBy: int(env.rootID), CreatedAt: base + 5, LiftedAt: now - 30, LiftedBy: int(env.rootID)},
		// Same created_at as row 5 to pin the id DESC tie-breaker.
		{IP: "198.51.100.6", Reason: "same second", Minutes: 30, ExpiresAt: now + 3600, CreatedBy: int(env.rootID), CreatedAt: base + 5},
	}
	for i := range seeded {
		require.NoError(t, model.DB.Create(&seeded[i]).Error)
	}
	// Expected newest-first order: created_at DESC, id DESC.
	expectedOrder := []string{"198.51.100.6", "198.51.100.5", "198.51.100.4", "198.51.100.3", "198.51.100.2", "198.51.100.1"}
	expectedStatus := map[string]string{
		"198.51.100.1": model.WAFStatusActive,
		"198.51.100.2": model.WAFStatusActive,
		"198.51.100.3": model.WAFStatusExpired,
		"198.51.100.4": model.WAFStatusExpired,
		"198.51.100.5": model.WAFStatusLifted,
		"198.51.100.6": model.WAFStatusActive,
	}

	all := adSlotsDecodeSuccess[adSlotsTestPage[model.IPBan]](t,
		adSlotsRequest(env.router, http.MethodGet, "/api/admin/waf/bans", root, ""))
	assert.Equal(t, 1, all.Page)
	assert.Equal(t, common.ItemsPerPage, all.PageSize)
	assert.Equal(t, 6, all.Total)
	require.Len(t, all.Items, 6)
	for i, ip := range expectedOrder {
		assert.Equal(t, ip, all.Items[i].IP, "order position %d", i)
		assert.Equal(t, expectedStatus[ip], all.Items[i].Status)
		assert.Equal(t, ip, all.Items[i].IP)
	}

	// Status filters are exact; the empty status means all.
	for status, expected := range map[string][]string{
		"active":  {"198.51.100.6", "198.51.100.2", "198.51.100.1"},
		"lifted":  {"198.51.100.5"},
		"expired": {"198.51.100.4", "198.51.100.3"},
		"":        expectedOrder,
	} {
		path := "/api/admin/waf/bans"
		if status != "" {
			path += "?status=" + status
		}
		page := adSlotsDecodeSuccess[adSlotsTestPage[model.IPBan]](t, adSlotsRequest(env.router, http.MethodGet, path, root, ""))
		require.Equal(t, len(expected), page.Total, "status %q total", status)
		require.Len(t, page.Items, len(expected), "status %q items", status)
		for i, ip := range expected {
			assert.Equal(t, ip, page.Items[i].IP, "status %q item %d", status, i)
		}
	}
	adSlotsExpectError(t, adSlotsRequest(env.router, http.MethodGet, "/api/admin/waf/bans?status=banned", root, ""),
		http.StatusBadRequest, "Invalid IP ban status")

	// Keyword matches ip or reason case-insensitively; LIKE wildcards are
	// treated literally (escaped with '!').
	keywordCases := []struct {
		name, keyword string
		expected      []string
	}{
		{"ip fragment", "198.51.100.2", []string{"198.51.100.2"}},
		{"reason case-insensitive", "rate limit", []string{"198.51.100.2"}},
		{"ipv4 hex letters absent", "log", []string{"198.51.100.1"}},
		{"literal percent", "100%", []string{"198.51.100.3"}},
		{"literal percent only", "%", []string{"198.51.100.3"}},
		{"literal underscore", "_", []string{"198.51.100.4"}},
		{"literal bang", "!", []string{"198.51.100.5"}},
		{"no match", "does-not-exist", nil},
	}
	for _, tc := range keywordCases {
		t.Run("keyword "+tc.name, func(t *testing.T) {
			page := adSlotsDecodeSuccess[adSlotsTestPage[model.IPBan]](t,
				adSlotsRequest(env.router, http.MethodGet, "/api/admin/waf/bans?keyword="+url.QueryEscape(tc.keyword), root, ""))
			require.Equal(t, len(tc.expected), page.Total, "keyword %q total", tc.keyword)
			require.Len(t, page.Items, len(tc.expected), "keyword %q items", tc.keyword)
			for i, ip := range tc.expected {
				assert.Equal(t, ip, page.Items[i].IP, "keyword %q", tc.keyword)
			}
		})
	}
	// Status and keyword filters combine.
	combined := adSlotsDecodeSuccess[adSlotsTestPage[model.IPBan]](t,
		adSlotsRequest(env.router, http.MethodGet, "/api/admin/waf/bans?status=active&keyword="+url.QueryEscape("rate limit"), root, ""))
	assert.Equal(t, 1, combined.Total)
	require.Len(t, combined.Items, 1)
	assert.Equal(t, "198.51.100.2", combined.Items[0].IP)

	// Pagination: page/page_size and legacy p both work; page_size is capped at
	// 100; a page past the end returns an empty list with the full total.
	page1 := adSlotsDecodeSuccess[adSlotsTestPage[model.IPBan]](t,
		adSlotsRequest(env.router, http.MethodGet, "/api/admin/waf/bans?page=1&page_size=2", root, ""))
	assert.Equal(t, 1, page1.Page)
	assert.Equal(t, 2, page1.PageSize)
	assert.Equal(t, 6, page1.Total)
	require.Len(t, page1.Items, 2)
	assert.Equal(t, "198.51.100.6", page1.Items[0].IP)
	assert.Equal(t, "198.51.100.5", page1.Items[1].IP)

	page2 := adSlotsDecodeSuccess[adSlotsTestPage[model.IPBan]](t,
		adSlotsRequest(env.router, http.MethodGet, "/api/admin/waf/bans?p=2&page_size=2", root, ""))
	assert.Equal(t, 2, page2.Page)
	require.Len(t, page2.Items, 2)
	assert.Equal(t, "198.51.100.4", page2.Items[0].IP)
	assert.Equal(t, "198.51.100.3", page2.Items[1].IP)

	page3 := adSlotsDecodeSuccess[adSlotsTestPage[model.IPBan]](t,
		adSlotsRequest(env.router, http.MethodGet, "/api/admin/waf/bans?page=3&page_size=2", root, ""))
	require.Len(t, page3.Items, 2)
	assert.Equal(t, "198.51.100.2", page3.Items[0].IP)
	assert.Equal(t, "198.51.100.1", page3.Items[1].IP)

	pastEnd := adSlotsDecodeSuccess[adSlotsTestPage[model.IPBan]](t,
		adSlotsRequest(env.router, http.MethodGet, "/api/admin/waf/bans?page=9&page_size=2", root, ""))
	assert.Equal(t, 6, pastEnd.Total)
	assert.Empty(t, pastEnd.Items)

	capped := adSlotsDecodeSuccess[adSlotsTestPage[model.IPBan]](t,
		adSlotsRequest(env.router, http.MethodGet, "/api/admin/waf/bans?page=1&page_size=500", root, ""))
	assert.Equal(t, 100, capped.PageSize)
	assert.Equal(t, 6, capped.Total)
	assert.Len(t, capped.Items, 6)
}

// ---------------------------------------------------------------------------
// Concurrency: one active ban per IP under racing creators, stale-slot
// re-claim after expiry and racing lifts.
// ---------------------------------------------------------------------------

func TestWAFConcurrency(t *testing.T) {
	for _, dialect := range adSlotsTestDialects() {
		t.Run(dialect.name, func(t *testing.T) {
			dsn := os.Getenv(dialect.env)
			if dialect.env != "" && dsn == "" {
				t.Skip("set " + dialect.env + " to run the " + dialect.name + " WAF concurrency checks")
			}
			runWAFConcurrency(t, dialect, dsn)
		})
	}
}

func runWAFConcurrency(t *testing.T, dialect adSlotsTestDialect, dsn string) {
	env := setupWAFTestEnv(t, dialect.name, dsn)
	root := env.rootToken
	wafSaveConfig(t, env, true, 5)

	raceCreate := func(t *testing.T, ip string, body string) []*httptest.ResponseRecorder {
		t.Helper()
		const racers = 6
		recorders := make([]*httptest.ResponseRecorder, racers)
		var wg sync.WaitGroup
		for i := range recorders {
			wg.Go(func() {
				recorders[i] = adSlotsRequest(env.router, http.MethodPost, "/api/admin/waf/bans", root, body)
			})
		}
		wg.Wait()
		return recorders
	}

	// A) Six creators race for one IP with no existing slot: exactly one ban and
	// one slot row win, every loser is a clean 409 and no orphan row remains.
	const raceIP = "203.0.113.150"
	raceBody := scBody(t, map[string]any{"ip": raceIP, "minutes": 7, "reason": "race-a"})
	recorders := raceCreate(t, raceIP, raceBody)
	winners := make([]int, 0, 1)
	for i, recorder := range recorders {
		if recorder.Code == http.StatusOK {
			winners = append(winners, i)
			continue
		}
		adSlotsExpectError(t, recorder, http.StatusConflict, "IP is already banned")
	}
	require.Len(t, winners, 1, "exactly one concurrent creator may ban the IP")
	winner := adSlotsDecodeSuccess[model.IPBan](t, recorders[winners[0]])
	assert.Equal(t, raceIP, winner.IP)
	assert.Equal(t, model.WAFStatusActive, winner.Status)
	assert.Equal(t, int64(1), wafCount(t, &model.IPBan{}, "ip = ?", raceIP), "losers leave no ban rows")
	slot, ok := wafSlot(t, raceIP)
	require.True(t, ok, "the winner owns the slot")
	assert.Equal(t, winner.Id, slot.BanID)
	assert.Len(t, wafAudits(t, "waf.ban"), 1, "only the winner records waf.ban")

	// B) Expire the winning ban and race six creators again: the stale slot is
	// reclaimed by exactly one winner, the old expired row stays, and only one
	// row is active.
	require.NoError(t, model.DB.Model(&model.IPBan{}).Where("id = ?", winner.Id).
		Update("expires_at", common.GetTimestamp()-10).Error)
	rebanBody := scBody(t, map[string]any{"ip": raceIP, "minutes": 9, "reason": "race-b"})
	recorders = raceCreate(t, raceIP, rebanBody)
	winners = winners[:0]
	for i, recorder := range recorders {
		if recorder.Code == http.StatusOK {
			winners = append(winners, i)
			continue
		}
		adSlotsExpectError(t, recorder, http.StatusConflict, "IP is already banned")
	}
	require.Len(t, winners, 1, "exactly one concurrent re-ban may win")
	winner2 := adSlotsDecodeSuccess[model.IPBan](t, recorders[winners[0]])
	assert.Equal(t, model.WAFStatusActive, winner2.Status)
	assert.Equal(t, int64(2), wafCount(t, &model.IPBan{}, "ip = ?", raceIP))
	assert.Equal(t, int64(1), wafCount(t, &model.IPBan{}, "ip = ? AND lifted_at = 0 AND expires_at > ?", raceIP, winner2.CreatedAt))
	slot, ok = wafSlot(t, raceIP)
	require.True(t, ok)
	assert.Equal(t, winner2.Id, slot.BanID, "the slot must point at the new active ban")
	assert.Equal(t, model.WAFStatusExpired, wafComputedStatus(wafReloadBan(t, winner.Id), common.GetTimestamp()))
	assert.Len(t, wafAudits(t, "waf.ban"), 2, "only the second winner records another waf.ban")

	// C) Six operators race to lift one active ban: exactly one lift succeeds,
	// the rest see 409, and only one waf.unban audit is written.
	const liftIP = "203.0.113.151"
	liftTarget := wafCreateBan(t, env, liftIP, ptrInt(15), "lift-race")
	liftPath := fmt.Sprintf("/api/admin/waf/bans/%d/lift", liftTarget.Id)
	liftRecorders := make([]*httptest.ResponseRecorder, 6)
	var wg sync.WaitGroup
	for i := range liftRecorders {
		wg.Go(func() {
			liftRecorders[i] = adSlotsRequest(env.router, http.MethodPost, liftPath, root, "")
		})
	}
	wg.Wait()
	liftWinners := 0
	for _, recorder := range liftRecorders {
		if recorder.Code == http.StatusOK {
			liftWinners++
			lifted := adSlotsDecodeSuccess[model.IPBan](t, recorder)
			assert.Equal(t, model.WAFStatusLifted, lifted.Status)
			assert.Equal(t, int(env.rootID), lifted.LiftedBy)
			assert.Positive(t, lifted.LiftedAt)
			continue
		}
		adSlotsExpectError(t, recorder, http.StatusConflict, "IP ban is not active")
	}
	assert.Equal(t, 1, liftWinners, "exactly one concurrent lift may win")
	reloaded := wafReloadBan(t, liftTarget.Id)
	assert.Equal(t, model.WAFStatusLifted, wafComputedStatus(reloaded, common.GetTimestamp()))
	assert.Equal(t, int(env.rootID), reloaded.LiftedBy)
	_, ok = wafSlot(t, liftIP)
	assert.False(t, ok, "the winning lift releases the slot")
	unbanAudits := wafAudits(t, "waf.unban")
	require.Len(t, unbanAudits, 1)
	assert.Equal(t, liftIP, adSlotsAuditParam(t, wafAuditParams(t, unbanAudits[0]), "ip"))
}

// ---------------------------------------------------------------------------
// Middleware: disabled = no interception and no DB access; enabled = /api and
// every relay prefix blocked with ip_blocked, static paths left alone, IPv6 and
// proxy extraction honored, recovery after lift/expiry/disable.
// ---------------------------------------------------------------------------

func TestWAFMiddlewareDisabledDoesNotQueryDatabase(t *testing.T) {
	env := setupWAFTestEnv(t, "sqlite", "")
	savedDB := model.DB
	model.DB = nil
	defer func() { model.DB = savedDB }()

	// Default (no stored config) and an explicitly/malformed disabled config
	// must pass every request without touching the database.
	for _, raw := range []string{"", `{"enabled":false,"default_ban_minutes":60}`, `{"enabled":"yes"}`, `{"enabled":`} {
		common.OptionMapRWMutex.Lock()
		common.OptionMap[model.WAFConfigOptionKey] = raw
		common.OptionMapRWMutex.Unlock()

		for _, probe := range []struct{ method, path string }{
			{http.MethodGet, "/api/status"},
			{http.MethodPost, "/v1/chat/completions"},
			{http.MethodGet, "/v1/models"},
			{http.MethodPost, "/pg/chat/completions"},
			{http.MethodGet, "/"},
		} {
			recorder := wafRequest(env.router, probe.method, probe.path, "", "", "203.0.113.10:5555", "")
			assert.Equal(t, http.StatusOK, recorder.Code, "raw=%q %s %s", raw, probe.method, probe.path)
		}
	}

	// Even when enabled, static/SPA paths are skipped before any database
	// lookup: with DB nil they still answer 200.
	common.OptionMapRWMutex.Lock()
	common.OptionMap[model.WAFConfigOptionKey] = `{"enabled":true,"default_ban_minutes":60}`
	common.OptionMapRWMutex.Unlock()
	for _, path := range []string{"/", "/assets/app.js", "/console/ops/waf", "/dashboard/overview"} {
		recorder := wafRequest(env.router, http.MethodGet, path, "", "", "203.0.113.10:5555", "")
		assert.Equal(t, http.StatusOK, recorder.Code, "static path %s must not consult the ban ledger", path)
	}
}

func TestWAFMiddleware(t *testing.T) {
	env := setupWAFTestEnv(t, "sqlite", "")
	root := env.rootToken
	wafSaveConfig(t, env, true, 10)

	const blockedAPIReason = "Sensitive internal reason: compromised account"
	ban1 := wafCreateBan(t, env, "203.0.113.10", ptrInt(10), blockedAPIReason)
	require.Equal(t, model.WAFStatusActive, ban1.Status)

	expectBlockedAPI := func(t *testing.T, recorder *httptest.ResponseRecorder) {
		t.Helper()
		require.Equal(t, http.StatusForbidden, recorder.Code, recorder.Body.String())
		var body map[string]any
		require.NoError(t, common.Unmarshal(recorder.Body.Bytes(), &body))
		assert.Equal(t, false, body["success"])
		assert.Equal(t, "Your IP address is blocked.", body["message"])
		assert.Equal(t, "ip_blocked", body["code"])
		assert.NotContains(t, recorder.Body.String(), blockedAPIReason)
		assert.NotContains(t, recorder.Body.String(), `"reason"`)
		assert.NotContains(t, body, "error")
	}
	expectBlockedRelay := func(t *testing.T, recorder *httptest.ResponseRecorder) {
		t.Helper()
		require.Equal(t, http.StatusForbidden, recorder.Code, recorder.Body.String())
		var body struct {
			Success bool           `json:"success"`
			Error   map[string]any `json:"error"`
		}
		require.NoError(t, common.Unmarshal(recorder.Body.Bytes(), &body))
		assert.False(t, body.Success)
		require.NotNil(t, body.Error)
		assert.Equal(t, "Your IP address is blocked.", body.Error["message"])
		assert.Equal(t, "ip_blocked", body.Error["type"])
		assert.Equal(t, "ip_blocked", body.Error["code"])
		assert.NotContains(t, recorder.Body.String(), blockedAPIReason)
		assert.NotContains(t, body.Error, "reason")
	}
	expectAllowed := func(t *testing.T, recorder *httptest.ResponseRecorder) {
		t.Helper()
		require.Equal(t, http.StatusOK, recorder.Code, recorder.Body.String())
	}

	// Banned peer: every /api route (including login, public status and admin)
	// is blocked before authentication; every relay prefix uses the OpenAI
	// error shape; static paths still load.
	const bannedAddr = "203.0.113.10:5555"
	expectBlockedAPI(t, wafRequest(env.router, http.MethodGet, "/api/status", "", "", bannedAddr, ""))
	expectBlockedAPI(t, wafRequest(env.router, http.MethodPost, "/api/user/login", "", `{"username":"x"}`, bannedAddr, ""))
	expectBlockedAPI(t, wafRequest(env.router, http.MethodGet, "/api/admin/waf/config", root, "", bannedAddr, ""))
	for _, probe := range []struct{ method, path string }{
		{http.MethodGet, "/v1/models"},
		{http.MethodPost, "/v1/chat/completions"},
		{http.MethodPost, "/v1beta/models/gemini-2.0-flash:generateContent"},
		{http.MethodPost, "/pg/chat/completions"},
		{http.MethodPost, "/mj/submit/imagine"},
		{http.MethodPost, "/fast/mj/submit/imagine"},
		{http.MethodGet, "/dashboard/billing/subscription"},
	} {
		expectBlockedRelay(t, wafRequest(env.router, probe.method, probe.path, "", "", bannedAddr, ""))
	}
	for _, path := range []string{"/", "/assets/app.js", "/console/ops/waf", "/dashboard/overview"} {
		expectAllowed(t, wafRequest(env.router, http.MethodGet, path, "", "", bannedAddr, ""))
	}

	// Other IPs pass both API and relay handlers.
	const otherAddr = "198.51.100.20:5555"
	for _, probe := range []struct{ method, path string }{
		{http.MethodGet, "/api/status"},
		{http.MethodGet, "/v1/models"},
		{http.MethodPost, "/v1/chat/completions"},
		{http.MethodPost, "/pg/chat/completions"},
		{http.MethodPost, "/mj/submit/imagine"},
		{http.MethodPost, "/fast/mj/submit/imagine"},
	} {
		expectAllowed(t, wafRequest(env.router, probe.method, probe.path, "", "", otherAddr, ""))
	}

	// IPv6: the ledger stores the canonical compressed address; a client peer
	// or trusted X-Forwarded-For in any spelling matches it.
	banV6 := wafCreateBan(t, env, "2001:0DB8:0000:0000:0000:0000:0000:0001", ptrInt(10), "IPv6 block")
	require.Equal(t, "2001:db8::1", banV6.IP)
	expectBlockedRelay(t, wafRequest(env.router, http.MethodPost, "/v1/chat/completions", "", "",
		"[2001:0db8:0:0:0:0:0:1]:5555", ""))
	expectBlockedAPI(t, wafRequest(env.router, http.MethodGet, "/api/status", "", "",
		"[2001:db8::1]:5555", ""))
	require.NoError(t, env.router.SetTrustedProxies([]string{"127.0.0.1"}))
	expectBlockedAPI(t, wafRequest(env.router, http.MethodGet, "/api/status", "", "",
		"127.0.0.1:4444", "2001:0DB8::1"))
	require.NoError(t, env.router.SetTrustedProxies(nil))

	// Proxy spoofing: an untrusted peer's X-Forwarded-For is ignored, while the
	// same header from a configured proxy resolves to the forwarded client.
	require.NoError(t, model.DB.Create(&model.IPBan{
		IP: "203.0.113.77", Reason: "proxy target", Minutes: 10,
		ExpiresAt: common.GetTimestamp() + 600, CreatedBy: int(env.rootID), CreatedAt: common.GetTimestamp(),
	}).Error)
	expectAllowed(t, wafRequest(env.router, http.MethodGet, "/api/status", "", "",
		"198.51.100.9:4444", "203.0.113.77"))
	require.NoError(t, env.router.SetTrustedProxies([]string{"127.0.0.1"}))
	expectBlockedAPI(t, wafRequest(env.router, http.MethodGet, "/api/status", "", "",
		"127.0.0.1:4444", "203.0.113.77"))
	require.NoError(t, env.router.SetTrustedProxies(nil))

	// Disable the feature: the same banned IP is allowed immediately, and with
	// the config disabled the middleware performs no database access.
	wafSaveConfig(t, env, false, 10)
	expectAllowed(t, wafRequest(env.router, http.MethodGet, "/api/status", "", "", bannedAddr, ""))
	expectAllowed(t, wafRequest(env.router, http.MethodPost, "/v1/chat/completions", "", "", bannedAddr, ""))
	func() {
		saved := model.DB
		model.DB = nil
		defer func() { model.DB = saved }()
		expectAllowed(t, wafRequest(env.router, http.MethodGet, "/api/status", "", "", bannedAddr, ""))
		expectAllowed(t, wafRequest(env.router, http.MethodPost, "/v1/chat/completions", "", "", bannedAddr, ""))
	}()
	wafSaveConfig(t, env, true, 10)
	expectBlockedAPI(t, wafRequest(env.router, http.MethodGet, "/api/status", "", "", bannedAddr, ""))

	// Lift: the IP recovers immediately, and can be banned again.
	adSlotsDecodeSuccess[model.IPBan](t, adSlotsRequest(env.router, http.MethodPost,
		fmt.Sprintf("/api/admin/waf/bans/%d/lift", ban1.Id), root, ""))
	expectAllowed(t, wafRequest(env.router, http.MethodGet, "/api/status", "", "", bannedAddr, ""))
	expectAllowed(t, wafRequest(env.router, http.MethodPost, "/v1/chat/completions", "", "", bannedAddr, ""))
	ban1Again := wafCreateBan(t, env, "203.0.113.10", ptrInt(10), "re-banned")
	expectBlockedAPI(t, wafRequest(env.router, http.MethodGet, "/api/status", "", "", bannedAddr, ""))

	// Expiry: once expires_at has passed the ban stops matching without any
	// cleanup job, so the IP is allowed again.
	require.NoError(t, model.DB.Model(&model.IPBan{}).Where("id = ?", ban1Again.Id).
		Update("expires_at", common.GetTimestamp()-1).Error)
	expectAllowed(t, wafRequest(env.router, http.MethodGet, "/api/status", "", "", bannedAddr, ""))
	expectAllowed(t, wafRequest(env.router, http.MethodPost, "/v1/chat/completions", "", "", bannedAddr, ""))
}

// ---------------------------------------------------------------------------
// PAT scopes: reads need option:read, writes need option:write.
// ---------------------------------------------------------------------------

func TestWAFAccessTokenScopes(t *testing.T) {
	env := setupWAFTestEnv(t, "sqlite", "")
	root := env.rootToken

	rootRead, _ := createScopedAccessToken(t, int(env.rootID), 0, "option:read")
	rootWrite, _ := createScopedAccessToken(t, int(env.rootID), 0, "option:write")
	rootWrong, _ := createScopedAccessToken(t, int(env.rootID), 0, "wallet:read")

	expectScopeDenied := func(t *testing.T, recorder *httptest.ResponseRecorder) {
		t.Helper()
		adSlotsExpectStatus(t, recorder, http.StatusForbidden)
		assert.Contains(t, recorder.Body.String(), `"code":"ACCESS_TOKEN_SCOPE_DENIED"`)
	}

	// Reads: option:read only.
	adSlotsDecodeSuccess[model.WAFConfig](t,
		adSlotsRequest(env.router, http.MethodGet, "/api/admin/waf/config", rootRead, ""))
	adSlotsDecodeSuccess[adSlotsTestPage[model.IPBan]](t,
		adSlotsRequest(env.router, http.MethodGet, "/api/admin/waf/bans", rootRead, ""))
	for _, token := range []string{rootWrite, rootWrong} {
		expectScopeDenied(t, adSlotsRequest(env.router, http.MethodGet, "/api/admin/waf/config", token, ""))
		expectScopeDenied(t, adSlotsRequest(env.router, http.MethodGet, "/api/admin/waf/bans", token, ""))
	}

	// Config write: option:write only.
	configBody := scBody(t, map[string]any{"enabled": true, "default_ban_minutes": 15})
	expectScopeDenied(t, adSlotsRequest(env.router, http.MethodPut, "/api/admin/waf/config", rootRead, configBody))
	adSlotsDecodeSuccess[model.WAFConfig](t,
		adSlotsRequest(env.router, http.MethodPut, "/api/admin/waf/config", rootWrite, configBody))

	// Ban create: option:write only.
	banBody := scBody(t, map[string]any{"ip": "203.0.113.210", "minutes": 5, "reason": "scope test"})
	expectScopeDenied(t, adSlotsRequest(env.router, http.MethodPost, "/api/admin/waf/bans", rootRead, banBody))
	created := adSlotsDecodeSuccess[model.IPBan](t,
		adSlotsRequest(env.router, http.MethodPost, "/api/admin/waf/bans", rootWrite, banBody))

	// Lift: option:write only.
	liftPath := fmt.Sprintf("/api/admin/waf/bans/%d/lift", created.Id)
	expectScopeDenied(t, adSlotsRequest(env.router, http.MethodPost, liftPath, rootRead, ""))
	adSlotsDecodeSuccess[model.IPBan](t, adSlotsRequest(env.router, http.MethodPost, liftPath, rootWrite, ""))

	// Browser sessions still work alongside PATs.
	adSlotsDecodeSuccess[model.WAFConfig](t, adSlotsRequest(env.router, http.MethodGet, "/api/admin/waf/config", root, ""))
}

// ---------------------------------------------------------------------------
// Migration matrix: real InitDB twice on fresh and upgraded databases, schema,
// indexes, slot uniqueness, preserved data and post-restart operations.
// ---------------------------------------------------------------------------

func verifyWAFSchema(t *testing.T, db *gorm.DB, dialect string) {
	t.Helper()
	require.True(t, db.Migrator().HasTable(&model.IPBan{}), dialect+": mp_ip_bans table missing")
	require.True(t, db.Migrator().HasTable(&model.IPBanSlot{}), dialect+": mp_ip_ban_slots table missing")
	for _, index := range []struct {
		model any
		name  string
	}{
		{&model.IPBan{}, "idx_ip_bans_ip_lifted_expires"},
		{&model.IPBan{}, "idx_ip_bans_expires"},
		{&model.IPBan{}, "idx_ip_bans_created"},
		{&model.IPBanSlot{}, "idx_ip_ban_slots_ban"},
	} {
		require.True(t, db.Migrator().HasIndex(index.model, index.name), dialect+": index "+index.name+" missing")
	}
	verifySCTableColumns(t, db, dialect, "mp_ip_bans", &model.IPBan{},
		[]string{"id", "ip", "reason", "minutes", "expires_at", "created_by", "created_at", "lifted_at", "lifted_by"},
		[]string{"expires_at", "created_at", "lifted_at"},
		[]string{"ip", "reason"}, "")
	verifySCTableColumns(t, db, dialect, "mp_ip_ban_slots", &model.IPBanSlot{},
		[]string{"ip", "ban_id", "created_at"},
		[]string{"ban_id", "created_at"}, []string{"ip"}, "")
}

func TestWAFMigrationMatrix(t *testing.T) {
	for _, dialect := range adSlotsTestDialects() {
		for _, upgrade := range []bool{false, true} {
			t.Run(fmt.Sprintf("%s/upgrade=%v", dialect.name, upgrade), func(t *testing.T) {
				dsn := os.Getenv(dialect.env)
				if dialect.env != "" && dsn == "" {
					t.Skip("set " + dialect.env + " to run the " + dialect.name + " WAF migration matrix")
				}
				previousDB, previousLogDB := model.DB, model.LOG_DB
				previousMain, previousLog := common.MainDatabaseType(), common.LogDatabaseType()
				previousRedis := common.RedisEnabled
				previousBatch := common.BatchUpdateEnabled
				previousSecret := common.SessionSecret
				previousMaster, previousSQLite := common.IsMasterNode, common.SQLitePath
				db, isolatedDSN := newAdSlotsTestDatabase(t, dialect.name, dsn)
				if dialect.name == "sqlite" {
					common.SQLitePath = isolatedDSN
					t.Setenv("SQL_DSN", "local")
				} else {
					t.Setenv("SQL_DSN", isolatedDSN)
				}
				t.Setenv("LOG_SQL_DSN", "")
				model.DB, model.LOG_DB = db, db
				common.SetDatabaseTypes(dialect.typ, dialect.typ)
				common.RedisEnabled = false
				common.BatchUpdateEnabled = false
				common.SessionSecret = "waf-migration-secret"
				common.IsMasterNode = true
				require.NoError(t, i18n.Init())
				common.OptionMapRWMutex.Lock()
				previousOptionMap := common.OptionMap
				common.OptionMap = map[string]string{}
				common.OptionMapRWMutex.Unlock()
				t.Cleanup(func() {
					common.OptionMapRWMutex.Lock()
					common.OptionMap = previousOptionMap
					common.OptionMapRWMutex.Unlock()
					if current, err := model.DB.DB(); err == nil {
						_ = current.Close()
					}
					model.DB, model.LOG_DB = previousDB, previousLogDB
					common.SetDatabaseTypes(previousMain, previousLog)
					common.RedisEnabled = previousRedis
					common.BatchUpdateEnabled = previousBatch
					common.SessionSecret = previousSecret
					common.IsMasterNode, common.SQLitePath = previousMaster, previousSQLite
				})

				versionQuery := "SELECT version()"
				if dialect.name == "sqlite" {
					versionQuery = "SELECT sqlite_version()"
				}
				var version string
				require.NoError(t, db.Raw(versionQuery).Scan(&version).Error)
				t.Logf("%s version: %s", dialect.name, version)

				releasedID := 0
				if upgrade {
					// Representative pre-upgrade database: the released users table
					// with a row that must survive the WAF migration.
					require.NoError(t, db.AutoMigrate(&releasedAuditUser{}))
					released := &releasedAuditUser{
						Username: "released-owner", Password: "placeholder", AffCode: "released-aff", Quota: 1234, AuthVersion: 1,
					}
					require.NoError(t, db.Create(released).Error)
					releasedID = released.Id
				}

				// First startup creates both tables, their indexes and the slot
				// primary key.
				require.NoError(t, model.InitDB())
				if initial, err := db.DB(); err == nil {
					require.NoError(t, initial.Close())
				}
				verifyWAFSchema(t, model.DB, dialect.name)
				if upgrade {
					var releasedRow model.User
					require.NoError(t, model.DB.First(&releasedRow, releasedID).Error)
					assert.Equal(t, "released-owner", releasedRow.Username)
					assert.Equal(t, 1234, releasedRow.Quota)
				}

				operator := &model.User{
					Username: "waf-mig-root", Password: "placeholder", Role: common.RoleRootUser,
					Status: common.UserStatusEnabled, Group: "default", AffCode: "waf-mig-root-aff", AuthVersion: 1,
				}
				require.NoError(t, model.DB.Create(operator).Error)
				operatorID := int(operator.Id)

				// Config and a ban before the second startup.
				savedConfig, err := model.SaveWAFConfig(model.WAFConfig{Enabled: true, DefaultBanMinutes: 30})
				require.NoError(t, err)
				assert.Equal(t, model.WAFConfig{Enabled: true, DefaultBanMinutes: 30}, savedConfig)
				assert.Equal(t, savedConfig, model.GetWAFConfig())

				banV6, err := model.CreateIPBan("2001:0DB8:0000:0000:0000:0000:0000:0001", nil, "migration ban", operatorID)
				require.NoError(t, err)
				assert.Equal(t, "2001:db8::1", banV6.IP)
				assert.Equal(t, 30, banV6.Minutes, "nil minutes must use the configured default")
				assert.Equal(t, model.WAFStatusActive, banV6.Status)
				assert.Equal(t, banV6.CreatedAt+30*60, banV6.ExpiresAt)
				assert.Equal(t, operatorID, banV6.CreatedBy)
				slot, ok := wafSlot(t, "2001:db8::1")
				require.True(t, ok)
				assert.Equal(t, banV6.Id, slot.BanID)

				_, err = model.CreateIPBan("2001:db8::1", ptrInt(5), "duplicate", operatorID)
				require.ErrorIs(t, err, model.ErrWAFBanAlreadyBanned)
				assert.Equal(t, int64(1), wafCount(t, &model.IPBan{}, "ip = ?", "2001:db8::1"))

				// Lift releases the slot; a second ban for the same IP is allowed.
				lifted, err := model.LiftIPBan(banV6.Id, operatorID)
				require.NoError(t, err)
				assert.Equal(t, model.WAFStatusLifted, lifted.Status)
				assert.Equal(t, operatorID, lifted.LiftedBy)
				_, ok = wafSlot(t, "2001:db8::1")
				assert.False(t, ok)
				_, err = model.LiftIPBan(banV6.Id, operatorID)
				require.ErrorIs(t, err, model.ErrWAFBanNotActive)

				banV6Again, err := model.CreateIPBan("2001:db8::1", ptrInt(10), "second", operatorID)
				require.NoError(t, err)
				assert.Equal(t, model.WAFStatusActive, banV6Again.Status)
				slot, ok = wafSlot(t, "2001:db8::1")
				require.True(t, ok)
				assert.Equal(t, banV6Again.Id, slot.BanID)

				// Second startup: migration must be idempotent and keep data,
				// indexes, the slot primary key and the option row intact.
				firstSQL, err := model.DB.DB()
				require.NoError(t, err)
				require.NoError(t, firstSQL.Close())
				require.NoError(t, model.InitDB())
				verifyWAFSchema(t, model.DB, dialect.name)
				if upgrade {
					var releasedRow model.User
					require.NoError(t, model.DB.First(&releasedRow, releasedID).Error)
					assert.Equal(t, "released-owner", releasedRow.Username)
				}
				assert.Equal(t, model.WAFStatusLifted, wafComputedStatus(wafReloadBan(t, banV6.Id), common.GetTimestamp()))
				assert.Equal(t, "migration ban", wafReloadBan(t, banV6.Id).Reason)
				assert.Equal(t, operatorID, wafReloadBan(t, banV6.Id).CreatedBy)
				assert.Equal(t, model.WAFStatusActive, wafComputedStatus(wafReloadBan(t, banV6Again.Id), common.GetTimestamp()))
				assert.Equal(t, "second", wafReloadBan(t, banV6Again.Id).Reason)
				assert.Equal(t, int64(2), wafCount(t, &model.IPBan{}, "ip = ?", "2001:db8::1"))
				slot, ok = wafSlot(t, "2001:db8::1")
				require.True(t, ok)
				assert.Equal(t, banV6Again.Id, slot.BanID)

				var configOption model.Option
				require.NoError(t, model.DB.Where(&model.Option{Key: model.WAFConfigOptionKey}).First(&configOption).Error)
				var storedConfig model.WAFConfig
				require.NoError(t, common.UnmarshalJsonStr(configOption.Value, &storedConfig))
				assert.Equal(t, savedConfig, storedConfig)
				model.InitOptionMap()
				assert.Equal(t, savedConfig, model.GetWAFConfig())

				// The slot primary key survived the re-migration.
				require.Error(t, model.DB.Create(&model.IPBanSlot{
					IP: "2001:db8::1", BanID: 999999, CreatedAt: common.GetTimestamp(),
				}).Error, dialect.name+": mp_ip_ban_slots.ip must stay unique")

				// Fresh operations work after the restart: the active IP still
				// conflicts, lifting releases it, and it can be banned once more.
				_, err = model.CreateIPBan("2001:db8::1", ptrInt(5), "after restart", operatorID)
				require.ErrorIs(t, err, model.ErrWAFBanAlreadyBanned)
				liftedAgain, err := model.LiftIPBan(banV6Again.Id, operatorID)
				require.NoError(t, err)
				assert.Equal(t, model.WAFStatusLifted, liftedAgain.Status)
				_, ok = wafSlot(t, "2001:db8::1")
				assert.False(t, ok)
				fresh, err := model.CreateIPBan("203.0.113.60", ptrInt(1), "fresh after restart", operatorID)
				require.NoError(t, err)
				assert.Equal(t, model.WAFStatusActive, fresh.Status)
				banned, err := model.IsIPBanned("203.0.113.60")
				require.NoError(t, err)
				assert.True(t, banned)
				banned, err = model.IsIPBanned("203.0.113.61")
				require.NoError(t, err)
				assert.False(t, banned)
			})
		}
	}
}
