package controller

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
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

// IP direct connection application and review tests.
//
// TestDirectIPFlow, TestDirectIPConcurrency and TestDirectIPMigrationMatrix run
// against every configured dialect (SQLite always; MySQL 8 / PostgreSQL 16 when
// TEST_MYSQL_DSN / TEST_POSTGRES_DSN are set). Validation, authorization, audit
// details and PAT scope enforcement run on SQLite. Shared HTTP envelope,
// pagination, dialect and session helpers live in ad_slots_test.go and
// sc_test.go.
//
// Contracts asserted here:
//   - direct_ip.config strict write validation, read-side lenient normalization,
//     OptionMap/DB persistence and key-only audit
//   - cumulative top-up eligibility in exact cents from successful top-ups only
//   - kind/address normalization and rejection (IPv4, IPv6, domain; URL, port,
//     whitespace, control characters), node options and note bounds
//   - one pending request per user; one pending/approved application per
//     canonical address; release on cancel/reject; retained lock on approve
//   - concurrent cross-user claims admit exactly one winner with no residual
//     lock; same-user concurrent requests yield one pending row; review and
//     cancel races transition once and audit once
//   - approve/reject only record the decision (no external firewall call)
//   - authorization matrix and PAT scopes (wallet:read/write, option:read/write)

type directIPTestEnv struct {
	router     *gin.Engine
	rootToken  string
	adminToken string
	buyerToken string
	otherToken string
	rootID     int64
	buyerID    int64
	otherID    int64
}

func newDirectIPTestRouter() *gin.Engine {
	gin.SetMode(gin.TestMode)
	router := gin.New()
	api := router.Group("/api")

	userRoute := api.Group("/user", middleware.UserAuth())
	userRoute.GET("/direct-ip", GetDirectIP)
	userRoute.GET("/direct-ip/applications", GetDirectIPApplications)
	userRoute.POST("/direct-ip/applications", RequestDirectIPApplication)
	userRoute.POST("/direct-ip/applications/:id/cancel", CancelDirectIPApplication)

	adminRoute := api.Group("/admin/direct-ip", middleware.RootAuth())
	adminRoute.GET("/config", AdminGetDirectIPConfig)
	adminRoute.PUT("/config", AdminUpdateDirectIPConfig)
	adminRoute.GET("/applications", AdminGetDirectIPApplications)
	adminRoute.POST("/applications/:id/approve", AdminApproveDirectIPApplication)
	adminRoute.POST("/applications/:id/reject", AdminRejectDirectIPApplication)
	return router
}

func setupDirectIPTestEnv(t *testing.T, kind, dsn string) *directIPTestEnv {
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
	common.SessionSecret = "direct-ip-test-secret"
	common.IsMasterNode = true
	require.NoError(t, i18n.Init())
	require.NoError(t, db.AutoMigrate(
		&model.User{},
		&model.UserSession{},
		&model.UserAccessToken{},
		&model.AuditLog{},
		&model.Option{},
		&model.TopUp{},
		&model.DirectIPApplication{},
		&model.DirectIPAddress{},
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

	env := &directIPTestEnv{router: newDirectIPTestRouter()}
	root, rootToken := createSidebarAdsSessionUser(t, "dip-root", common.RoleRootUser)
	_, adminToken := createSidebarAdsSessionUser(t, "dip-admin", common.RoleAdminUser)
	buyer, buyerToken := createSidebarAdsSessionUser(t, "dip-buyer", common.RoleCommonUser)
	other, otherToken := createSidebarAdsSessionUser(t, "dip-other", common.RoleCommonUser)
	env.rootID, env.rootToken = int64(root.Id), rootToken
	env.adminToken = adminToken
	env.buyerID, env.buyerToken = int64(buyer.Id), buyerToken
	env.otherID, env.otherToken = int64(other.Id), otherToken
	return env
}

var directIPTopUpSeq atomic.Int64

func directIPSeedTopUp(t *testing.T, userID int64, money float64, status string) {
	t.Helper()
	require.NoError(t, model.DB.Create(&model.TopUp{
		UserId:       int(userID),
		Money:        money,
		TradeNo:      fmt.Sprintf("dip-topup-%d-%d", userID, directIPTopUpSeq.Add(1)),
		Status:       status,
		CreateTime:   common.GetTimestamp(),
		CompleteTime: common.GetTimestamp(),
	}).Error)
}

func directIPEnable(t *testing.T, env *directIPTestEnv, minCents int64, nodeOptions []string) model.DirectIPConfig {
	t.Helper()
	if nodeOptions == nil {
		nodeOptions = []string{}
	}
	return adSlotsDecodeSuccess[model.DirectIPConfig](t, adSlotsRequest(env.router, http.MethodPut,
		"/api/admin/direct-ip/config", env.rootToken,
		scBody(t, map[string]any{"enabled": true, "min_topup_cents": minCents, "node_options": nodeOptions})))
}

func directIPApply(t *testing.T, env *directIPTestEnv, token, kind, address, node, note string) *httptest.ResponseRecorder {
	t.Helper()
	return adSlotsRequest(env.router, http.MethodPost, "/api/user/direct-ip/applications", token,
		scBody(t, map[string]any{"kind": kind, "address": address, "node": node, "note": note}))
}

func directIPStatusOf(t *testing.T, env *directIPTestEnv, token string) directIPStatusResponse {
	t.Helper()
	return adSlotsDecodeSuccess[directIPStatusResponse](t,
		adSlotsRequest(env.router, http.MethodGet, "/api/user/direct-ip", token, ""))
}

func directIPCancelPath(applicationID int64) string {
	return fmt.Sprintf("/api/user/direct-ip/applications/%d/cancel", applicationID)
}

func directIPReviewPath(applicationID int64, action string) string {
	return fmt.Sprintf("/api/admin/direct-ip/applications/%d/%s", applicationID, action)
}

func directIPReload(t *testing.T, applicationID int64) model.DirectIPApplication {
	t.Helper()
	var application model.DirectIPApplication
	require.NoError(t, model.DB.Where("id = ?", applicationID).First(&application).Error)
	return application
}

func directIPCount(t *testing.T, value any, query string, args ...any) int64 {
	t.Helper()
	var count int64
	require.NoError(t, model.DB.Model(value).Where(query, args...).Count(&count).Error)
	return count
}

func directIPLockExists(t *testing.T, address string) bool {
	t.Helper()
	return directIPCount(t, &model.DirectIPAddress{}, "address = ?", address) > 0
}

func directIPAudits(t *testing.T, action string) []model.AuditLog {
	t.Helper()
	var audits []model.AuditLog
	require.NoError(t, model.DB.Where("action = ?", action).Order("id ASC").Find(&audits).Error)
	return audits
}

func directIPAuditedApplicationIDs(t *testing.T, action string) []int64 {
	t.Helper()
	audits := directIPAudits(t, action)
	ids := make([]int64, 0, len(audits))
	for i := range audits {
		require.NotNil(t, audits[i].Other.Op, action)
		id, err := strconv.ParseInt(adSlotsAuditParam(t, audits[i].Other.Op.Params, "application_id"), 10, 64)
		require.NoError(t, err, action)
		ids = append(ids, id)
	}
	return ids
}

// ---------------------------------------------------------------------------
// Operator configuration: strict validation, lenient reads, persistence,
// key-only audit and the root-only authorization matrix.
// ---------------------------------------------------------------------------

func TestDirectIPConfigAndPermissions(t *testing.T) {
	env := setupDirectIPTestEnv(t, "sqlite", "")
	root, admin, buyer := env.rootToken, env.adminToken, env.buyerToken

	// Defaults are disabled, minimum 0 and an empty node option list.
	assert.Equal(t, model.DirectIPConfig{NodeOptions: []string{}}, adSlotsDecodeSuccess[model.DirectIPConfig](
		t, adSlotsRequest(env.router, http.MethodGet, "/api/admin/direct-ip/config", root, "")))
	status := directIPStatusOf(t, env, buyer)
	assert.Equal(t, model.DirectIPConfig{Enabled: false, MinTopUpCents: 0, NodeOptions: []string{}}, status.Config)
	assert.False(t, status.Eligible)
	assert.Zero(t, status.CumulativeTopUpCents)
	assert.Nil(t, status.Pending)
	assert.Nil(t, status.Approved)

	// A disabled feature refuses requests before any other validation.
	adSlotsExpectError(t, directIPApply(t, env, buyer, "ipv4", "192.0.2.1", "", ""),
		http.StatusBadRequest, "IP direct connection is not configured yet")

	overNode := strings.Repeat("n", model.DirectIPMaxNodeRunes+1)
	manyNodes := make([]string, model.DirectIPMaxNodeOptions+1)
	for i := range manyNodes {
		manyNodes[i] = fmt.Sprintf("node-%d", i)
	}
	invalidConfigs := []struct {
		name    string
		body    string
		message string
	}{
		{"malformed json", `{"enabled":`, "Invalid IP direct connection config payload"},
		{"null payload", `null`, "Invalid IP direct connection config payload"},
		{"wrong enabled type", `{"enabled":"yes"}`, "Invalid IP direct connection config payload"},
		{"wrong minimum type", `{"min_topup_cents":"100"}`, "Invalid IP direct connection config payload"},
		{"negative minimum", `{"min_topup_cents":-1}`, "min_topup_cents must not be negative"},
		{"minimum over limit", fmt.Sprintf(`{"min_topup_cents":%d}`, model.DirectIPMinTopUpCentsMax+1), "min_topup_cents must not exceed 1000000000000"},
		{"empty node option", `{"node_options":[" "]}`, "node_options must not contain empty values"},
		{"node option too long", scBody(t, map[string]any{"node_options": []string{overNode}}), "node option at index 1 must be 1 to 50 printable characters"},
		{"node option control character", scBody(t, map[string]any{"node_options": []string{"node-a\nb"}}), "node option at index 1 must be 1 to 50 printable characters"},
		{"too many node options", scBody(t, map[string]any{"node_options": manyNodes}), "node_options must not exceed 100 entries"},
	}
	for _, tc := range invalidConfigs {
		t.Run("config "+tc.name, func(t *testing.T) {
			adSlotsExpectError(t, adSlotsRequest(env.router, http.MethodPut, "/api/admin/direct-ip/config", root, tc.body),
				http.StatusBadRequest, tc.message)
		})
	}
	assert.Zero(t, directIPCount(t, &model.Option{}, "key = ?", model.DirectIPConfigOptionKey), "rejected configs must not persist")
	assert.Equal(t, model.DirectIPConfig{NodeOptions: []string{}}, model.GetDirectIPConfig())

	// Valid write: node options are trimmed and de-duplicated, and the
	// database row, OptionMap, GET response and option.update audit agree. The
	// audit carries the option key only.
	saved := adSlotsDecodeSuccess[model.DirectIPConfig](t, adSlotsRequest(env.router, http.MethodPut,
		"/api/admin/direct-ip/config", root,
		scBody(t, map[string]any{"enabled": true, "min_topup_cents": 5000, "node_options": []string{" 东京-01 ", "香港-02", "东京-01"}})))
	assert.Equal(t, model.DirectIPConfig{Enabled: true, MinTopUpCents: 5000, NodeOptions: []string{"东京-01", "香港-02"}}, saved)
	assert.Equal(t, saved, model.GetDirectIPConfig())
	var storedOption model.Option
	require.NoError(t, model.DB.Where(&model.Option{Key: model.DirectIPConfigOptionKey}).First(&storedOption).Error)
	var storedConfig model.DirectIPConfig
	require.NoError(t, common.UnmarshalJsonStr(storedOption.Value, &storedConfig))
	assert.Equal(t, saved, storedConfig)
	assert.Equal(t, saved, adSlotsDecodeSuccess[model.DirectIPConfig](
		t, adSlotsRequest(env.router, http.MethodGet, "/api/admin/direct-ip/config", root, "")))

	optionAudits := directIPAudits(t, "option.update")
	require.Len(t, optionAudits, 1)
	optionAudit := optionAudits[0]
	assert.Equal(t, int(env.rootID), optionAudit.UserId)
	assert.Equal(t, common.RoleRootUser, optionAudit.ActorRole)
	assert.True(t, optionAudit.Success)
	require.NotNil(t, optionAudit.Other.Op)
	assert.Equal(t, "option.update", optionAudit.Other.Op.Action)
	assert.Equal(t, model.DirectIPConfigOptionKey, adSlotsAuditParam(t, optionAudit.Other.Op.Params, "key"))
	optionAuditJSON, err := common.Marshal(optionAudit.Other)
	require.NoError(t, err)
	for _, secret := range []string{"min_topup_cents", "node_options", "东京-01", "香港-02"} {
		assert.NotContains(t, string(optionAuditJSON), secret)
	}

	// Read-side lenient normalization: corrupt or out-of-range stored JSON falls
	// back to defaults or clamps instead of failing reads.
	storedJSON := storedOption.Value
	setOptionRaw := func(raw string) {
		common.OptionMapRWMutex.Lock()
		common.OptionMap[model.DirectIPConfigOptionKey] = raw
		common.OptionMapRWMutex.Unlock()
	}
	setOptionRaw(`{"enabled":"yes"}`)
	assert.Equal(t, model.DirectIPConfig{NodeOptions: []string{}}, model.GetDirectIPConfig())
	setOptionRaw(`{"enabled":true,"min_topup_cents":-20,"node_options":[" a ","a","", "bad\u0001"]}`)
	assert.Equal(t, model.DirectIPConfig{Enabled: true, MinTopUpCents: 0, NodeOptions: []string{"a"}}, model.GetDirectIPConfig())
	setOptionRaw(fmt.Sprintf(`{"enabled":true,"min_topup_cents":%d}`, model.DirectIPMinTopUpCentsMax+1))
	assert.Equal(t, model.DirectIPConfig{Enabled: true, MinTopUpCents: model.DirectIPMinTopUpCentsMax, NodeOptions: []string{}}, model.GetDirectIPConfig())
	setOptionRaw(storedJSON)
	assert.Equal(t, saved, model.GetDirectIPConfig())

	// Root-only operator routes: anonymous 401; common user and admin 403; a
	// denied write changes nothing.
	adminRoutes := []struct {
		method, path, body string
	}{
		{http.MethodGet, "/api/admin/direct-ip/config", ""},
		{http.MethodPut, "/api/admin/direct-ip/config", `{"enabled":false}`},
		{http.MethodGet, "/api/admin/direct-ip/applications", ""},
		{http.MethodPost, "/api/admin/direct-ip/applications/1/approve", ""},
		{http.MethodPost, "/api/admin/direct-ip/applications/1/reject", ""},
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
	assert.Equal(t, saved, model.GetDirectIPConfig(), "denied config writes must not change the stored configuration")
	assert.Equal(t, saved, adSlotsDecodeSuccess[model.DirectIPConfig](
		t, adSlotsRequest(env.router, http.MethodGet, "/api/admin/direct-ip/config", root, "")))

	// User routes require login; every authenticated role passes UserAuth.
	userRoutes := []struct{ method, path, body string }{
		{http.MethodGet, "/api/user/direct-ip", ""},
		{http.MethodGet, "/api/user/direct-ip/applications", ""},
		{http.MethodPost, "/api/user/direct-ip/applications", `{"kind":"ipv4","address":"192.0.2.1"}`},
		{http.MethodPost, "/api/user/direct-ip/applications/1/cancel", ""},
	}
	for _, route := range userRoutes {
		t.Run("login required "+route.method+" "+route.path, func(t *testing.T) {
			adSlotsExpectStatus(t, adSlotsRequest(env.router, route.method, route.path, "", route.body), http.StatusUnauthorized)
		})
	}
	for _, token := range []string{buyer, admin, root} {
		directIPStatusOf(t, env, token)
		adSlotsDecodeSuccess[adSlotsTestPage[model.DirectIPApplication]](t,
			adSlotsRequest(env.router, http.MethodGet, "/api/user/direct-ip/applications", token, ""))
	}
}

// ---------------------------------------------------------------------------
// Request validation: kind, address, node and note rules; normalization;
// approve/reject overrides and bounds.
// ---------------------------------------------------------------------------

func TestDirectIPRequestValidation(t *testing.T) {
	env := setupDirectIPTestEnv(t, "sqlite", "")
	root, buyer, other := env.rootToken, env.buyerToken, env.otherToken
	directIPEnable(t, env, 0, []string{"东京-01", "香港-02"})

	// Minimum 0 with no successful top-ups still counts as eligible.
	status := directIPStatusOf(t, env, buyer)
	assert.True(t, status.Eligible)
	assert.Zero(t, status.CumulativeTopUpCents)

	// Malformed request payloads never create rows.
	for _, tc := range []struct{ name, body string }{
		{"malformed json", `{"kind":`},
		{"null payload", `null`},
		{"wrong kind type", `{"kind":1,"address":"192.0.2.1"}`},
		{"wrong note type", `{"kind":"ipv4","address":"192.0.2.1","note":1}`},
	} {
		t.Run("payload "+tc.name, func(t *testing.T) {
			adSlotsExpectError(t, adSlotsRequest(env.router, http.MethodPost, "/api/user/direct-ip/applications", buyer, tc.body),
				http.StatusBadRequest, "Invalid IP direct connection application payload")
		})
	}

	longAddress := strings.Repeat("a", model.DirectIPMaxAddressRunes+1)
	invalidRequests := []struct {
		name, kind, address, node, note, message string
	}{
		{"kind missing", "", "192.0.2.1", "", "", "kind must be one of ipv4, ipv6, domain"},
		{"kind unknown", "ipv5", "192.0.2.1", "", "", "kind must be one of ipv4, ipv6, domain"},
		{"kind url", "url", "192.0.2.1", "", "", "kind must be one of ipv4, ipv6, domain"},
		{"address missing", "ipv4", "", "", "", "address is required"},
		{"address whitespace", "domain", "   ", "", "", "address is required"},
		{"address over limit", "ipv4", longAddress, "", "", "address must not exceed 255 characters"},
		{"ipv4 out of range", "ipv4", "999.1.1.1", "", "", "address must be a valid IPv4 address"},
		{"ipv4 short", "ipv4", "1.2.3", "", "", "address must be a valid IPv4 address"},
		{"ipv4 port", "ipv4", "192.0.2.1:80", "", "", "address must be a valid IPv4 address"},
		{"ipv4 url", "ipv4", "http://192.0.2.1", "", "", "address must be a valid IPv4 address"},
		{"ipv4 cidr", "ipv4", "192.0.2.1/24", "", "", "address must be a valid IPv4 address"},
		{"ipv4 trailing space", "ipv4", "192.0.2.1 ", "", "", "address must be a valid IPv4 address"},
		{"ipv4 leading space", "ipv4", " 192.0.2.1", "", "", "address must be a valid IPv4 address"},
		{"ipv4 newline", "ipv4", "192.0.2.1\n", "", "", "address must be a valid IPv4 address"},
		{"ipv4 leading zero", "ipv4", "192.0.02.1", "", "", "address must be a valid IPv4 address"},
		{"ipv4 mapped v6", "ipv4", "::ffff:192.0.2.1", "", "", "address must be a valid IPv4 address"},
		{"ipv4 given v6", "ipv4", "2001:db8::1", "", "", "address must be a valid IPv4 address"},
		{"ipv4 given domain", "ipv4", "example.com", "", "", "address must be a valid IPv4 address"},
		{"ipv4 control character", "ipv4", "192.0.2.1\x07", "", "", "address must be a valid IPv4 address"},
		{"ipv6 given v4", "ipv6", "192.0.2.1", "", "", "address must be a valid IPv6 address"},
		{"ipv6 malformed", "ipv6", "2001:db8:::1", "", "", "address must be a valid IPv6 address"},
		{"ipv6 zone", "ipv6", "fe80::1%eth0", "", "", "address must be a valid IPv6 address"},
		{"ipv6 cidr", "ipv6", "2001:db8::1/64", "", "", "address must be a valid IPv6 address"},
		{"ipv6 trailing space", "ipv6", "2001:db8::1 ", "", "", "address must be a valid IPv6 address"},
		{"ipv6 mapped v4", "ipv6", "::ffff:192.0.2.1", "", "", "address must be a valid IPv6 address"},
		{"ipv6 given domain", "ipv6", "example.com", "", "", "address must be a valid IPv6 address"},
		{"domain single label", "domain", "localhost", "", "", "address must be a valid domain name"},
		{"domain no tld", "domain", "example", "", "", "address must be a valid domain name"},
		{"domain space", "domain", "exa mple.com", "", "", "address must be a valid domain name"},
		{"domain url", "domain", "http://example.com", "", "", "address must be a valid domain name"},
		{"domain https url", "domain", "https://example.com", "", "", "address must be a valid domain name"},
		{"domain port", "domain", "example.com:443", "", "", "address must be a valid domain name"},
		{"domain path", "domain", "example.com/path", "", "", "address must be a valid domain name"},
		{"domain query", "domain", "example.com?x=1", "", "", "address must be a valid domain name"},
		{"domain userinfo", "domain", "user@example.com", "", "", "address must be a valid domain name"},
		{"domain trailing dot", "domain", "example.com.", "", "", "address must be a valid domain name"},
		{"domain leading dot", "domain", ".example.com", "", "", "address must be a valid domain name"},
		{"domain leading hyphen", "domain", "-example.com", "", "", "address must be a valid domain name"},
		{"domain trailing hyphen", "domain", "example-.com", "", "", "address must be a valid domain name"},
		{"domain empty label", "domain", "example..com", "", "", "address must be a valid domain name"},
		{"domain one-char tld", "domain", "example.c", "", "", "address must be a valid domain name"},
		{"domain numeric tld", "domain", "123.456", "", "", "address must be a valid domain name"},
		{"domain underscore", "domain", "exa_mple.com", "", "", "address must be a valid domain name"},
		{"domain unicode", "domain", "例子.com", "", "", "address must be a valid domain name"},
		{"domain control character", "domain", "example.com\x07", "", "", "address must be a valid domain name"},
		{"domain newline", "domain", "example.com\n", "", "", "address must be a valid domain name"},
		{"node not configured", "ipv4", "192.0.2.60", "node-x", "", "node must be one of the configured node options"},
		{"node too long", "ipv4", "192.0.2.61", strings.Repeat("n", model.DirectIPMaxNodeRunes+1), "", "node must be 1 to 50 printable characters"},
		{"node control character", "ipv4", "192.0.2.62", "node\x01", "", "node must be 1 to 50 printable characters"},
		{"note too long", "ipv4", "192.0.2.63", "", strings.Repeat("n", model.DirectIPMaxNoteRunes+1), "note must not exceed 500 characters"},
	}
	for _, tc := range invalidRequests {
		t.Run("invalid "+tc.name, func(t *testing.T) {
			adSlotsExpectError(t, directIPApply(t, env, buyer, tc.kind, tc.address, tc.node, tc.note),
				http.StatusBadRequest, tc.message)
		})
	}
	assert.Zero(t, directIPCount(t, &model.DirectIPApplication{}, "1 = 1"), "rejected requests must not create applications")
	assert.Zero(t, directIPCount(t, &model.DirectIPAddress{}, "1 = 1"), "rejected requests must not create address locks")

	// Valid requests are normalized before storage; each is cancelled so the
	// next one starts from a clean pending state.
	validAddresses := []struct {
		kind, input, wantKind, wantAddress string
	}{
		{"IPv4", "192.0.2.10", "ipv4", "192.0.2.10"},
		{" IPv4 ", "203.0.113.255", "ipv4", "203.0.113.255"},
		{"ipv6", "2001:0DB8:0000:0000:0000:0000:0000:0001", "ipv6", "2001:db8::1"},
		{"ipv6", "::1", "ipv6", "::1"},
		{"domain", "Example.COM", "domain", "example.com"},
		{"domain", "Sub.Example.co.uk", "domain", "sub.example.co.uk"},
		{"domain", "my-host.example.com", "domain", "my-host.example.com"},
		{"domain", "xn--fiq228c.com", "domain", "xn--fiq228c.com"},
	}
	for _, tc := range validAddresses {
		t.Run("valid "+tc.kind+" "+tc.input, func(t *testing.T) {
			application := adSlotsDecodeSuccess[model.DirectIPApplication](
				t, directIPApply(t, env, buyer, tc.kind, tc.input, "东京-01", "  hello  "))
			assert.Equal(t, tc.wantKind, application.Kind)
			assert.Equal(t, tc.wantAddress, application.Address)
			assert.Equal(t, "东京-01", application.Node)
			assert.Equal(t, "hello", application.Note)
			assert.Equal(t, model.DirectIPStatusPending, application.Status)
			assert.True(t, directIPLockExists(t, tc.wantAddress))
			cancelled := adSlotsDecodeSuccess[model.DirectIPApplication](t,
				adSlotsRequest(env.router, http.MethodPost, directIPCancelPath(application.Id), buyer, ""))
			assert.Equal(t, model.DirectIPStatusCancelled, cancelled.Status)
			assert.False(t, directIPLockExists(t, tc.wantAddress))
		})
	}
	assert.Equal(t, int64(len(validAddresses)), directIPCount(t, &model.DirectIPApplication{}, "status = ?", model.DirectIPStatusCancelled))
	assert.Zero(t, directIPCount(t, &model.DirectIPAddress{}, "1 = 1"))

	// Different spellings of one IPv6 address or domain collide on the
	// canonical form stored by the first request.
	ipv6 := adSlotsDecodeSuccess[model.DirectIPApplication](t, directIPApply(t, env, buyer, "ipv6", "2001:0DB8::1", "", ""))
	assert.Equal(t, "2001:db8::1", ipv6.Address)
	adSlotsExpectError(t, directIPApply(t, env, other, "ipv6", "2001:0db8:0:0:0:0:0:1", "", ""),
		http.StatusConflict, "That address is already in use")
	adSlotsDecodeSuccess[model.DirectIPApplication](t, adSlotsRequest(env.router, http.MethodPost, directIPCancelPath(ipv6.Id), buyer, ""))
	domain := adSlotsDecodeSuccess[model.DirectIPApplication](t, directIPApply(t, env, buyer, "domain", "Example.COM", "", ""))
	assert.Equal(t, "example.com", domain.Address)
	adSlotsExpectError(t, directIPApply(t, env, other, "domain", "example.com", "", ""),
		http.StatusConflict, "That address is already in use")
	adSlotsDecodeSuccess[model.DirectIPApplication](t, adSlotsRequest(env.router, http.MethodPost, directIPCancelPath(domain.Id), buyer, ""))

	// An empty node is allowed even when node options are configured.
	emptyNode := adSlotsDecodeSuccess[model.DirectIPApplication](t, directIPApply(t, env, buyer, "ipv4", "192.0.2.70", "", ""))
	assert.Empty(t, emptyNode.Node)
	adSlotsDecodeSuccess[model.DirectIPApplication](t, adSlotsRequest(env.router, http.MethodPost, directIPCancelPath(emptyNode.Id), buyer, ""))

	// An empty node option list accepts any printable 1..50 rune node name.
	directIPEnable(t, env, 0, []string{})
	customNode := adSlotsDecodeSuccess[model.DirectIPApplication](t, directIPApply(t, env, buyer, "ipv4", "192.0.2.71", " custom-node ", ""))
	assert.Equal(t, "custom-node", customNode.Node)
	adSlotsDecodeSuccess[model.DirectIPApplication](t, adSlotsRequest(env.router, http.MethodPost, directIPCancelPath(customNode.Id), buyer, ""))
	adSlotsExpectError(t, directIPApply(t, env, buyer, "ipv4", "192.0.2.72", strings.Repeat("n", model.DirectIPMaxNodeRunes+1), ""),
		http.StatusBadRequest, "node must be 1 to 50 printable characters")

	// Approve: an empty override keeps the requested node; when node options
	// are configured, the resulting non-empty node must be a current option.
	directIPEnable(t, env, 0, []string{"东京-01", "香港-02"})
	noNode := adSlotsDecodeSuccess[model.DirectIPApplication](t, directIPApply(t, env, buyer, "ipv4", "192.0.2.80", "", ""))
	approvedNoNode := adSlotsDecodeSuccess[model.DirectIPApplication](t,
		adSlotsRequest(env.router, http.MethodPost, directIPReviewPath(noNode.Id, "approve"), root, ""))
	assert.Equal(t, model.DirectIPStatusApproved, approvedNoNode.Status)
	assert.Empty(t, approvedNoNode.Node)
	assert.Equal(t, env.rootID, approvedNoNode.ReviewedBy)
	assert.Positive(t, approvedNoNode.ReviewedAt)

	nodeApp := adSlotsDecodeSuccess[model.DirectIPApplication](t, directIPApply(t, env, buyer, "ipv4", "192.0.2.81", "东京-01", ""))
	directIPEnable(t, env, 0, []string{"香港-02"})
	adSlotsExpectError(t, adSlotsRequest(env.router, http.MethodPost, directIPReviewPath(nodeApp.Id, "approve"), root, ""),
		http.StatusBadRequest, "node must be one of the configured node options")
	adSlotsExpectError(t, adSlotsRequest(env.router, http.MethodPost, directIPReviewPath(nodeApp.Id, "approve"), root,
		`{"node":"node-x"}`), http.StatusBadRequest, "node must be one of the configured node options")
	adSlotsExpectError(t, adSlotsRequest(env.router, http.MethodPost, directIPReviewPath(nodeApp.Id, "approve"), root,
		scBody(t, map[string]any{"node": strings.Repeat("n", model.DirectIPMaxNodeRunes+1)})),
		http.StatusBadRequest, "node must be 1 to 50 printable characters")
	adSlotsExpectError(t, adSlotsRequest(env.router, http.MethodPost, directIPReviewPath(nodeApp.Id, "approve"), root,
		`{"node":1}`), http.StatusBadRequest, "Invalid IP direct connection approval payload")
	assert.Equal(t, model.DirectIPStatusPending, directIPReload(t, nodeApp.Id).Status, "failed approvals leave the application pending")
	assert.True(t, directIPLockExists(t, "192.0.2.81"))
	approvedNode := adSlotsDecodeSuccess[model.DirectIPApplication](t,
		adSlotsRequest(env.router, http.MethodPost, directIPReviewPath(nodeApp.Id, "approve"), root, `{"node":"香港-02"}`))
	assert.Equal(t, model.DirectIPStatusApproved, approvedNode.Status)
	assert.Equal(t, "香港-02", approvedNode.Node)
	assert.True(t, directIPLockExists(t, "192.0.2.81"), "an approved address stays occupied")

	// Reject: optional trimmed reason up to 500 runes; malformed payloads and
	// over-long reasons leave the pending application and lock intact.
	rejectApp := adSlotsDecodeSuccess[model.DirectIPApplication](t, directIPApply(t, env, buyer, "ipv4", "192.0.2.82", "香港-02", ""))
	longReason := strings.Repeat("r", model.DirectIPMaxRejectReasonRunes+1)
	adSlotsExpectError(t, adSlotsRequest(env.router, http.MethodPost, directIPReviewPath(rejectApp.Id, "reject"), root,
		scBody(t, map[string]any{"note": longReason})), http.StatusBadRequest, "note must not exceed 500 characters")
	adSlotsExpectError(t, adSlotsRequest(env.router, http.MethodPost, directIPReviewPath(rejectApp.Id, "reject"), root,
		`{"note":1}`), http.StatusBadRequest, "Invalid IP direct connection rejection payload")
	assert.Equal(t, model.DirectIPStatusPending, directIPReload(t, rejectApp.Id).Status)
	assert.True(t, directIPLockExists(t, "192.0.2.82"))
	maxReason := strings.Repeat("理", model.DirectIPMaxRejectReasonRunes)
	rejectedMax := adSlotsDecodeSuccess[model.DirectIPApplication](t,
		adSlotsRequest(env.router, http.MethodPost, directIPReviewPath(rejectApp.Id, "reject"), root,
			scBody(t, map[string]any{"note": "  " + maxReason + "  "})))
	assert.Equal(t, model.DirectIPStatusRejected, rejectedMax.Status)
	assert.Equal(t, maxReason, rejectedMax.RejectReason)
	assert.Equal(t, env.rootID, rejectedMax.ReviewedBy)
	assert.Positive(t, rejectedMax.ReviewedAt)
	assert.False(t, directIPLockExists(t, "192.0.2.82"))

	// An empty reject body is accepted as an empty reason.
	emptyRejectApp := adSlotsDecodeSuccess[model.DirectIPApplication](t, directIPApply(t, env, buyer, "ipv4", "192.0.2.83", "", ""))
	rejectedEmpty := adSlotsDecodeSuccess[model.DirectIPApplication](t,
		adSlotsRequest(env.router, http.MethodPost, directIPReviewPath(emptyRejectApp.Id, "reject"), root, ""))
	assert.Equal(t, model.DirectIPStatusRejected, rejectedEmpty.Status)
	assert.Empty(t, rejectedEmpty.RejectReason)

	// An approval without an override keeps the requested node when it is still
	// one of the configured options.
	retained := adSlotsDecodeSuccess[model.DirectIPApplication](t, directIPApply(t, env, buyer, "domain", "keep.example.com", "香港-02", ""))
	retainedApproved := adSlotsDecodeSuccess[model.DirectIPApplication](t, adSlotsRequest(env.router, http.MethodPost, directIPReviewPath(retained.Id, "approve"), root, ""))
	assert.Equal(t, "香港-02", retainedApproved.Node)

	// Malformed ids and unknown applications.
	adSlotsExpectError(t, adSlotsRequest(env.router, http.MethodPost, "/api/user/direct-ip/applications/abc/cancel", buyer, ""),
		http.StatusBadRequest, "Invalid IP direct connection application ID")
	adSlotsExpectError(t, adSlotsRequest(env.router, http.MethodPost, directIPReviewPath(0, "approve"), root, ""),
		http.StatusBadRequest, "Invalid IP direct connection application ID")
	adSlotsExpectError(t, adSlotsRequest(env.router, http.MethodPost, "/api/user/direct-ip/applications/999999/cancel", buyer, ""),
		http.StatusNotFound, "Direct IP application not found")
	adSlotsExpectError(t, adSlotsRequest(env.router, http.MethodPost, directIPReviewPath(999999, "approve"), root, ""),
		http.StatusNotFound, "Direct IP application not found")
	adSlotsExpectError(t, adSlotsRequest(env.router, http.MethodPost, directIPReviewPath(999999, "reject"), root, ""),
		http.StatusNotFound, "Direct IP application not found")
}

// ---------------------------------------------------------------------------
// End-to-end API flow on every dialect.
// ---------------------------------------------------------------------------

func TestDirectIPFlow(t *testing.T) {
	for _, dialect := range adSlotsTestDialects() {
		t.Run(dialect.name, func(t *testing.T) {
			dsn := os.Getenv(dialect.env)
			if dialect.env != "" && dsn == "" {
				t.Skip("set " + dialect.env + " to run the " + dialect.name + " direct IP flow")
			}
			runDirectIPFlow(t, dialect, dsn)
		})
	}
}

func runDirectIPFlow(t *testing.T, dialect adSlotsTestDialect, dsn string) {
	env := setupDirectIPTestEnv(t, dialect.name, dsn)
	root, buyer, other := env.rootToken, env.buyerToken, env.otherToken
	buyerID, otherID := env.buyerID, env.otherID

	// Buyer: 19.99 + 0.29 + 0.10 + 0.20 = 20.58 yuan -> exactly 2058 cents.
	// Pending, failed and expired top-ups must not count. Other: 20.58 yuan.
	directIPSeedTopUp(t, buyerID, 19.99, common.TopUpStatusSuccess)
	directIPSeedTopUp(t, buyerID, 0.29, common.TopUpStatusSuccess)
	directIPSeedTopUp(t, buyerID, 0.10, common.TopUpStatusSuccess)
	directIPSeedTopUp(t, buyerID, 0.20, common.TopUpStatusSuccess)
	directIPSeedTopUp(t, buyerID, 100.00, common.TopUpStatusPending)
	directIPSeedTopUp(t, buyerID, 5.00, common.TopUpStatusFailed)
	directIPSeedTopUp(t, buyerID, 3.00, common.TopUpStatusExpired)
	directIPSeedTopUp(t, otherID, 20.58, common.TopUpStatusSuccess)

	// Minimum 2059 cents: 2058 is one cent short; float truncation
	// (19.99*100 = 1998.999...) would also have made the total wrong.
	saved := directIPEnable(t, env, 2059, []string{"东京-01", "香港-02"})
	status := directIPStatusOf(t, env, buyer)
	assert.Equal(t, saved, status.Config)
	assert.Equal(t, int64(2058), status.CumulativeTopUpCents)
	assert.False(t, status.Eligible)
	assert.Nil(t, status.Pending)
	assert.Nil(t, status.Approved)
	adSlotsExpectError(t, directIPApply(t, env, buyer, "ipv4", "203.0.113.10", "东京-01", ""),
		http.StatusForbidden, "Your cumulative top-ups have not reached the required amount")
	assert.Zero(t, directIPCount(t, &model.DirectIPApplication{}, "user_id = ?", buyerID))

	// Minimum 2058 cents: the exact decimal total makes the buyer eligible.
	finalConfig := directIPEnable(t, env, 2058, []string{"东京-01", "香港-02"})
	status = directIPStatusOf(t, env, buyer)
	assert.True(t, status.Eligible)
	assert.Equal(t, int64(2058), status.CumulativeTopUpCents)
	otherStatus := directIPStatusOf(t, env, other)
	assert.Equal(t, int64(2058), otherStatus.CumulativeTopUpCents)
	assert.True(t, otherStatus.Eligible)
	assert.Equal(t, finalConfig, otherStatus.Config)

	// First request: pending row + address lock; note is trimmed.
	app1 := adSlotsDecodeSuccess[model.DirectIPApplication](t,
		directIPApply(t, env, buyer, "ipv4", "203.0.113.10", "东京-01", "  primary node  "))
	assert.Positive(t, app1.Id)
	assert.Equal(t, buyerID, app1.UserId)
	assert.Equal(t, "ipv4", app1.Kind)
	assert.Equal(t, "203.0.113.10", app1.Address)
	assert.Equal(t, "东京-01", app1.Node)
	assert.Equal(t, "primary node", app1.Note)
	assert.Equal(t, model.DirectIPStatusPending, app1.Status)
	assert.Empty(t, app1.RejectReason)
	assert.Zero(t, app1.ReviewedBy)
	assert.Zero(t, app1.ReviewedAt)
	assert.Positive(t, app1.CreatedAt)
	assert.Equal(t, app1.CreatedAt, app1.UpdatedAt)
	require.Equal(t, int64(1), directIPCount(t, &model.DirectIPAddress{}, "address = ?", "203.0.113.10"))
	var lock model.DirectIPAddress
	require.NoError(t, model.DB.Where("address = ?", "203.0.113.10").First(&lock).Error)
	assert.Equal(t, app1.Id, lock.ApplicationId)
	status = directIPStatusOf(t, env, buyer)
	require.NotNil(t, status.Pending)
	assert.Equal(t, app1, *status.Pending)
	assert.Nil(t, status.Approved)

	// One pending per user: a same-address retry reports pending_exists first,
	// another address also reports pending_exists, and another user's claim of
	// the pending address reports the address conflict.
	adSlotsExpectError(t, directIPApply(t, env, buyer, "ipv4", "203.0.113.10", "东京-01", ""),
		http.StatusConflict, "You already have a request waiting for review")
	adSlotsExpectError(t, directIPApply(t, env, buyer, "ipv4", "203.0.113.19", "", ""),
		http.StatusConflict, "You already have a request waiting for review")
	adSlotsExpectError(t, directIPApply(t, env, other, "ipv4", "203.0.113.10", "", ""),
		http.StatusConflict, "That address is already in use")

	app2 := adSlotsDecodeSuccess[model.DirectIPApplication](t,
		directIPApply(t, env, other, "ipv4", "203.0.113.20", "香港-02", "other"))
	assert.Equal(t, otherID, app2.UserId)
	assert.Equal(t, int64(2), directIPCount(t, &model.DirectIPAddress{}, "1 = 1"))

	// The user's own application page only lists the caller's rows.
	buyerPage := adSlotsDecodeSuccess[adSlotsTestPage[model.DirectIPApplication]](t,
		adSlotsRequest(env.router, http.MethodGet, "/api/user/direct-ip/applications?page=1&page_size=10", buyer, ""))
	assert.Equal(t, 1, buyerPage.Page)
	assert.Equal(t, 10, buyerPage.PageSize)
	assert.Equal(t, 1, buyerPage.Total)
	require.Len(t, buyerPage.Items, 1)
	assert.Equal(t, app1, buyerPage.Items[0])
	pendingBuyerPage := adSlotsDecodeSuccess[adSlotsTestPage[model.DirectIPApplication]](t,
		adSlotsRequest(env.router, http.MethodGet, "/api/user/direct-ip/applications?status=pending", buyer, ""))
	assert.Equal(t, 1, pendingBuyerPage.Total)
	approvedBuyerPage := adSlotsDecodeSuccess[adSlotsTestPage[model.DirectIPApplication]](t,
		adSlotsRequest(env.router, http.MethodGet, "/api/user/direct-ip/applications?status=approved", buyer, ""))
	assert.Zero(t, approvedBuyerPage.Total)
	assert.Empty(t, approvedBuyerPage.Items)
	adSlotsExpectError(t, adSlotsRequest(env.router, http.MethodGet, "/api/user/direct-ip/applications?status=bogus", buyer, ""),
		http.StatusBadRequest, "Invalid IP direct connection application status")

	// Cancel releases the address; the same address can be requested again.
	cancelled2 := adSlotsDecodeSuccess[model.DirectIPApplication](t,
		adSlotsRequest(env.router, http.MethodPost, directIPCancelPath(app2.Id), other, ""))
	assert.Equal(t, model.DirectIPStatusCancelled, cancelled2.Status)
	assert.False(t, directIPLockExists(t, "203.0.113.20"))
	otherStatus = directIPStatusOf(t, env, other)
	assert.Nil(t, otherStatus.Pending)
	assert.Nil(t, otherStatus.Approved)
	app3 := adSlotsDecodeSuccess[model.DirectIPApplication](t,
		directIPApply(t, env, other, "ipv4", "203.0.113.20", "香港-02", ""))
	assert.Positive(t, app3.Id)
	assert.True(t, directIPLockExists(t, "203.0.113.20"))

	cancelled1 := adSlotsDecodeSuccess[model.DirectIPApplication](t,
		adSlotsRequest(env.router, http.MethodPost, directIPCancelPath(app1.Id), buyer, ""))
	assert.Equal(t, model.DirectIPStatusCancelled, cancelled1.Status)
	assert.False(t, directIPLockExists(t, "203.0.113.10"))
	status = directIPStatusOf(t, env, buyer)
	assert.Nil(t, status.Pending)
	assert.Nil(t, status.Approved)
	app4 := adSlotsDecodeSuccess[model.DirectIPApplication](t,
		directIPApply(t, env, buyer, "ipv4", "203.0.113.10", "东京-01", "second"))

	// Approve app3 with an empty override: requested node is kept, the address
	// lock stays, and the applicant sees it as the approved application.
	approved3 := adSlotsDecodeSuccess[model.DirectIPApplication](t,
		adSlotsRequest(env.router, http.MethodPost, directIPReviewPath(app3.Id, "approve"), root, ""))
	assert.Equal(t, model.DirectIPStatusApproved, approved3.Status)
	assert.Equal(t, "香港-02", approved3.Node)
	assert.Equal(t, env.rootID, approved3.ReviewedBy)
	assert.Positive(t, approved3.ReviewedAt)
	assert.Empty(t, approved3.RejectReason)
	assert.True(t, directIPLockExists(t, "203.0.113.20"), "approval keeps the address occupied")
	otherStatus = directIPStatusOf(t, env, other)
	assert.Nil(t, otherStatus.Pending)
	require.NotNil(t, otherStatus.Approved)
	assert.Equal(t, approved3, *otherStatus.Approved)

	// A reviewed application cannot be reviewed again.
	adSlotsExpectError(t, adSlotsRequest(env.router, http.MethodPost, directIPReviewPath(app3.Id, "approve"), root, ""),
		http.StatusConflict, "Only pending IP direct connection applications can be approved")
	adSlotsExpectError(t, adSlotsRequest(env.router, http.MethodPost, directIPReviewPath(app3.Id, "reject"), root, ""),
		http.StatusConflict, "Only pending IP direct connection applications can be rejected")

	// Other: pending address of buyer and its own approved address are both in use.
	adSlotsExpectError(t, directIPApply(t, env, other, "ipv4", "203.0.113.10", "", ""),
		http.StatusConflict, "That address is already in use")
	adSlotsExpectError(t, directIPApply(t, env, other, "ipv4", "203.0.113.20", "", ""),
		http.StatusConflict, "That address is already in use")
	adSlotsExpectError(t, directIPApply(t, env, buyer, "ipv4", "203.0.113.11", "", ""),
		http.StatusConflict, "You already have a request waiting for review")

	// Approve app4 with a node override.
	approved4 := adSlotsDecodeSuccess[model.DirectIPApplication](t,
		adSlotsRequest(env.router, http.MethodPost, directIPReviewPath(app4.Id, "approve"), root, `{"node":"香港-02"}`))
	assert.Equal(t, model.DirectIPStatusApproved, approved4.Status)
	assert.Equal(t, "香港-02", approved4.Node)
	assert.Equal(t, env.rootID, approved4.ReviewedBy)
	assert.Positive(t, approved4.ReviewedAt)
	assert.True(t, directIPLockExists(t, "203.0.113.10"))
	status = directIPStatusOf(t, env, buyer)
	assert.Nil(t, status.Pending)
	require.NotNil(t, status.Approved)
	assert.Equal(t, approved4, *status.Approved)
	// The buyer's own approved address is still in use.
	adSlotsExpectError(t, directIPApply(t, env, buyer, "ipv4", "203.0.113.10", "", ""),
		http.StatusConflict, "That address is already in use")

	// Reject releases the address; another user may then take it.
	app5 := adSlotsDecodeSuccess[model.DirectIPApplication](t,
		directIPApply(t, env, buyer, "ipv4", "203.0.113.11", "东京-01", "second"))
	assert.True(t, directIPLockExists(t, "203.0.113.11"))
	adSlotsExpectError(t, directIPApply(t, env, other, "ipv4", "203.0.113.11", "", ""),
		http.StatusConflict, "That address is already in use")
	rejected5 := adSlotsDecodeSuccess[model.DirectIPApplication](t,
		adSlotsRequest(env.router, http.MethodPost, directIPReviewPath(app5.Id, "reject"), root, `{"note":"  not allowed  "}`))
	assert.Equal(t, model.DirectIPStatusRejected, rejected5.Status)
	assert.Equal(t, "not allowed", rejected5.RejectReason)
	assert.Equal(t, "东京-01", rejected5.Node)
	assert.Equal(t, env.rootID, rejected5.ReviewedBy)
	assert.Positive(t, rejected5.ReviewedAt)
	assert.False(t, directIPLockExists(t, "203.0.113.11"))
	app6 := adSlotsDecodeSuccess[model.DirectIPApplication](t,
		directIPApply(t, env, other, "ipv4", "203.0.113.11", "香港-02", "reused"))
	assert.True(t, directIPLockExists(t, "203.0.113.11"))

	// Cancel ownership and state checks.
	adSlotsExpectError(t, adSlotsRequest(env.router, http.MethodPost, directIPCancelPath(app5.Id), buyer, ""),
		http.StatusConflict, "Only pending IP direct connection applications can be cancelled")
	adSlotsExpectError(t, adSlotsRequest(env.router, http.MethodPost, directIPCancelPath(app6.Id), buyer, ""),
		http.StatusNotFound, "Direct IP application not found")
	cancelled6 := adSlotsDecodeSuccess[model.DirectIPApplication](t,
		adSlotsRequest(env.router, http.MethodPost, directIPCancelPath(app6.Id), other, ""))
	assert.Equal(t, model.DirectIPStatusCancelled, cancelled6.Status)
	assert.False(t, directIPLockExists(t, "203.0.113.11"))
	adSlotsExpectError(t, adSlotsRequest(env.router, http.MethodPost, directIPCancelPath(app3.Id), other, ""),
		http.StatusConflict, "Only pending IP direct connection applications can be cancelled")

	// Repeating review decisions on terminal rows is a conflict.
	for _, tc := range []struct {
		id      int64
		action  string
		message string
	}{
		{app5.Id, "approve", "Only pending IP direct connection applications can be approved"},
		{app5.Id, "reject", "Only pending IP direct connection applications can be rejected"},
		{app6.Id, "approve", "Only pending IP direct connection applications can be approved"},
		{app6.Id, "reject", "Only pending IP direct connection applications can be rejected"},
	} {
		adSlotsExpectError(t, adSlotsRequest(env.router, http.MethodPost, directIPReviewPath(tc.id, tc.action), root, ""),
			http.StatusConflict, tc.message)
	}
	adSlotsExpectError(t, adSlotsRequest(env.router, http.MethodPost, directIPCancelPath(999999), buyer, ""),
		http.StatusNotFound, "Direct IP application not found")
	adSlotsExpectError(t, adSlotsRequest(env.router, http.MethodPost, directIPReviewPath(999999, "approve"), root, ""),
		http.StatusNotFound, "Direct IP application not found")
	adSlotsExpectError(t, adSlotsRequest(env.router, http.MethodPost, directIPReviewPath(999999, "reject"), root, ""),
		http.StatusNotFound, "Direct IP application not found")

	// Buyer's own paginated history: newest first, status filters and the
	// legacy `p` alias.
	buyerPage = adSlotsDecodeSuccess[adSlotsTestPage[model.DirectIPApplication]](t,
		adSlotsRequest(env.router, http.MethodGet, "/api/user/direct-ip/applications?page=1&page_size=2", buyer, ""))
	assert.Equal(t, 3, buyerPage.Total)
	require.Len(t, buyerPage.Items, 2)
	assert.Equal(t, []int64{app5.Id, app4.Id}, []int64{buyerPage.Items[0].Id, buyerPage.Items[1].Id})
	buyerPage2 := adSlotsDecodeSuccess[adSlotsTestPage[model.DirectIPApplication]](t,
		adSlotsRequest(env.router, http.MethodGet, "/api/user/direct-ip/applications?page=2&page_size=2", buyer, ""))
	assert.Equal(t, 3, buyerPage2.Total)
	require.Len(t, buyerPage2.Items, 1)
	assert.Equal(t, app1.Id, buyerPage2.Items[0].Id)
	buyerPage3 := adSlotsDecodeSuccess[adSlotsTestPage[model.DirectIPApplication]](t,
		adSlotsRequest(env.router, http.MethodGet, "/api/user/direct-ip/applications?page=3&page_size=2", buyer, ""))
	assert.Equal(t, 3, buyerPage3.Total)
	assert.Empty(t, buyerPage3.Items)
	buyerLegacyPage := adSlotsDecodeSuccess[adSlotsTestPage[model.DirectIPApplication]](t,
		adSlotsRequest(env.router, http.MethodGet, "/api/user/direct-ip/applications?p=2&page_size=2", buyer, ""))
	require.Len(t, buyerLegacyPage.Items, 1)
	assert.Equal(t, app1.Id, buyerLegacyPage.Items[0].Id)
	for _, tc := range []struct {
		status string
		ids    []int64
	}{
		{"approved", []int64{app4.Id}},
		{"rejected", []int64{app5.Id}},
		{"cancelled", []int64{app1.Id}},
		{"pending", []int64{}},
	} {
		page := adSlotsDecodeSuccess[adSlotsTestPage[model.DirectIPApplication]](t,
			adSlotsRequest(env.router, http.MethodGet, "/api/user/direct-ip/applications?status="+tc.status, buyer, ""))
		got := make([]int64, 0, len(page.Items))
		for i := range page.Items {
			got = append(got, page.Items[i].Id)
		}
		assert.Equal(t, tc.ids, got, "buyer status "+tc.status)
		assert.Equal(t, len(tc.ids), page.Total)
	}

	// Other's list only holds other's applications.
	otherPage := adSlotsDecodeSuccess[adSlotsTestPage[model.DirectIPApplication]](t,
		adSlotsRequest(env.router, http.MethodGet, "/api/user/direct-ip/applications", other, ""))
	assert.Equal(t, 3, otherPage.Total)
	require.Len(t, otherPage.Items, 3)
	assert.Equal(t, []int64{app6.Id, app3.Id, app2.Id},
		[]int64{otherPage.Items[0].Id, otherPage.Items[1].Id, otherPage.Items[2].Id})
	otherApprovedPage := adSlotsDecodeSuccess[adSlotsTestPage[model.DirectIPApplication]](t,
		adSlotsRequest(env.router, http.MethodGet, "/api/user/direct-ip/applications?status=approved", other, ""))
	require.Len(t, otherApprovedPage.Items, 1)
	assert.Equal(t, app3.Id, otherApprovedPage.Items[0].Id)

	// Operator list: every application with applicant usernames, newest first.
	adminPage := adSlotsDecodeSuccess[adSlotsTestPage[model.DirectIPApplicationAdminView]](t,
		adSlotsRequest(env.router, http.MethodGet, "/api/admin/direct-ip/applications?page=1&page_size=2", root, ""))
	assert.Equal(t, 6, adminPage.Total)
	require.Len(t, adminPage.Items, 2)
	assert.Equal(t, []int64{app6.Id, app5.Id}, []int64{adminPage.Items[0].Id, adminPage.Items[1].Id})
	assert.Equal(t, "dip-other", adminPage.Items[0].Username)
	assert.Equal(t, otherID, adminPage.Items[0].UserId)
	assert.Equal(t, "dip-buyer", adminPage.Items[1].Username)
	assert.Equal(t, buyerID, adminPage.Items[1].UserId)
	adminPage2 := adSlotsDecodeSuccess[adSlotsTestPage[model.DirectIPApplicationAdminView]](t,
		adSlotsRequest(env.router, http.MethodGet, "/api/admin/direct-ip/applications?page=2&page_size=2", root, ""))
	assert.Equal(t, 6, adminPage2.Total)
	require.Len(t, adminPage2.Items, 2)
	assert.Equal(t, []int64{app4.Id, app3.Id}, []int64{adminPage2.Items[0].Id, adminPage2.Items[1].Id})
	assert.Equal(t, "dip-buyer", adminPage2.Items[0].Username)
	assert.Equal(t, "dip-other", adminPage2.Items[1].Username)
	adminPage3 := adSlotsDecodeSuccess[adSlotsTestPage[model.DirectIPApplicationAdminView]](t,
		adSlotsRequest(env.router, http.MethodGet, "/api/admin/direct-ip/applications?page=3&page_size=2", root, ""))
	require.Len(t, adminPage3.Items, 2)
	assert.Equal(t, []int64{app2.Id, app1.Id}, []int64{adminPage3.Items[0].Id, adminPage3.Items[1].Id})
	assert.Equal(t, "dip-other", adminPage3.Items[0].Username)
	assert.Equal(t, "dip-buyer", adminPage3.Items[1].Username)
	adminPage4 := adSlotsDecodeSuccess[adSlotsTestPage[model.DirectIPApplicationAdminView]](t,
		adSlotsRequest(env.router, http.MethodGet, "/api/admin/direct-ip/applications?page=4&page_size=2", root, ""))
	assert.Equal(t, 6, adminPage4.Total)
	assert.Empty(t, adminPage4.Items)
	for _, tc := range []struct {
		status string
		ids    []int64
	}{
		{"approved", []int64{app4.Id, app3.Id}},
		{"rejected", []int64{app5.Id}},
		{"cancelled", []int64{app6.Id, app2.Id, app1.Id}},
		{"pending", []int64{}},
	} {
		page := adSlotsDecodeSuccess[adSlotsTestPage[model.DirectIPApplicationAdminView]](t,
			adSlotsRequest(env.router, http.MethodGet, "/api/admin/direct-ip/applications?status="+tc.status, root, ""))
		got := make([]int64, 0, len(page.Items))
		for i := range page.Items {
			got = append(got, page.Items[i].Id)
		}
		assert.Equal(t, tc.ids, got, "admin status "+tc.status)
		assert.Equal(t, len(tc.ids), page.Total)
	}
	adSlotsExpectError(t, adSlotsRequest(env.router, http.MethodGet, "/api/admin/direct-ip/applications?status=bogus", root, ""),
		http.StatusBadRequest, "Invalid IP direct connection application status")
	assert.Equal(t, finalConfig, adSlotsDecodeSuccess[model.DirectIPConfig](
		t, adSlotsRequest(env.router, http.MethodGet, "/api/admin/direct-ip/config", root, "")))
	// Operator review decisions never change the cumulative top-up total: the
	// buyer still has exactly the seeded top-up rows and 2058 cents.
	assert.Equal(t, int64(2058), directIPStatusOf(t, env, buyer).CumulativeTopUpCents,
		"approvals must not change the cumulative top-up total")
	assert.Equal(t, int64(7), directIPCount(t, &model.TopUp{}, "user_id = ?", buyerID))

	// Address locks after the whole flow: only the two approved addresses.
	var locks []model.DirectIPAddress
	require.NoError(t, model.DB.Order("address ASC").Find(&locks).Error)
	require.Len(t, locks, 2)
	assert.Equal(t, []string{"203.0.113.10", "203.0.113.20"}, []string{locks[0].Address, locks[1].Address})
	assert.Equal(t, app4.Id, locks[0].ApplicationId)
	assert.Equal(t, app3.Id, locks[1].ApplicationId)

	// Audit: each request/cancel/approve/reject is recorded once with the
	// application id; approve adds kind/address/node; the note and reject reason
	// never enter audit params; option.update carries the key only.
	assert.Equal(t, []int64{app1.Id, app2.Id, app3.Id, app4.Id, app5.Id, app6.Id},
		directIPAuditedApplicationIDs(t, "direct_ip.request"))
	requestAudits := directIPAudits(t, "direct_ip.request")
	require.Len(t, requestAudits, 6)
	firstRequest := requestAudits[0]
	assert.Equal(t, int(buyerID), firstRequest.UserId)
	assert.Equal(t, common.RoleCommonUser, firstRequest.ActorRole)
	assert.Equal(t, model.AuditCategoryOperation, firstRequest.Category)
	assert.True(t, firstRequest.Success)
	assert.Equal(t, 200, firstRequest.Status)
	assert.Contains(t, firstRequest.Content, "203.0.113.10")
	assert.Contains(t, firstRequest.Content, "ipv4")
	require.NotNil(t, firstRequest.Other.Op)
	assert.Equal(t, "direct_ip.request", firstRequest.Other.Op.Action)
	assert.Equal(t, "ipv4", adSlotsAuditParam(t, firstRequest.Other.Op.Params, "kind"))
	assert.Equal(t, "203.0.113.10", adSlotsAuditParam(t, firstRequest.Other.Op.Params, "address"))
	assert.Equal(t, fmt.Sprint(app1.Id), adSlotsAuditParam(t, firstRequest.Other.Op.Params, "application_id"))
	requestAuditJSON, err := common.Marshal(firstRequest.Other)
	require.NoError(t, err)
	assert.NotContains(t, string(requestAuditJSON), "primary node")

	// Cancels happen in this order: app2 (other), app1 (buyer), app6 (other).
	assert.Equal(t, []int64{app2.Id, app1.Id, app6.Id}, directIPAuditedApplicationIDs(t, "direct_ip.cancel"))
	cancelAudits := directIPAudits(t, "direct_ip.cancel")
	require.Len(t, cancelAudits, 3)
	assert.Equal(t, int(otherID), cancelAudits[0].UserId)
	assert.Equal(t, common.RoleCommonUser, cancelAudits[0].ActorRole)
	require.NotNil(t, cancelAudits[0].Other.Op)
	assert.Equal(t, "direct_ip.cancel", cancelAudits[0].Other.Op.Action)
	assert.Equal(t, "ipv4", adSlotsAuditParam(t, cancelAudits[0].Other.Op.Params, "kind"))
	assert.Equal(t, "203.0.113.20", adSlotsAuditParam(t, cancelAudits[0].Other.Op.Params, "address"))
	assert.Equal(t, int(buyerID), cancelAudits[1].UserId)
	assert.Equal(t, "203.0.113.10", adSlotsAuditParam(t, cancelAudits[1].Other.Op.Params, "address"))

	assert.Equal(t, []int64{app3.Id, app4.Id}, directIPAuditedApplicationIDs(t, "direct_ip.approve"))
	approveAudits := directIPAudits(t, "direct_ip.approve")
	require.Len(t, approveAudits, 2)
	for i := range approveAudits {
		assert.Equal(t, int(env.rootID), approveAudits[i].UserId)
		assert.Equal(t, common.RoleRootUser, approveAudits[i].ActorRole)
		assert.True(t, approveAudits[i].Success)
		require.NotNil(t, approveAudits[i].Other.Op)
		assert.Equal(t, "direct_ip.approve", approveAudits[i].Other.Op.Action)
		assert.Equal(t, "ipv4", adSlotsAuditParam(t, approveAudits[i].Other.Op.Params, "kind"))
	}
	assert.Equal(t, "香港-02", adSlotsAuditParam(t, approveAudits[0].Other.Op.Params, "node"))
	assert.Equal(t, "203.0.113.20", adSlotsAuditParam(t, approveAudits[0].Other.Op.Params, "address"))
	assert.Equal(t, fmt.Sprint(app3.Id), adSlotsAuditParam(t, approveAudits[0].Other.Op.Params, "application_id"))
	assert.Equal(t, "香港-02", adSlotsAuditParam(t, approveAudits[1].Other.Op.Params, "node"))
	assert.Equal(t, "203.0.113.10", adSlotsAuditParam(t, approveAudits[1].Other.Op.Params, "address"))
	assert.Equal(t, fmt.Sprint(app4.Id), adSlotsAuditParam(t, approveAudits[1].Other.Op.Params, "application_id"))

	assert.Equal(t, []int64{app5.Id}, directIPAuditedApplicationIDs(t, "direct_ip.reject"))
	rejectAudits := directIPAudits(t, "direct_ip.reject")
	require.Len(t, rejectAudits, 1)
	assert.Equal(t, int(env.rootID), rejectAudits[0].UserId)
	require.NotNil(t, rejectAudits[0].Other.Op)
	assert.Equal(t, "direct_ip.reject", rejectAudits[0].Other.Op.Action)
	assert.Equal(t, fmt.Sprint(app5.Id), adSlotsAuditParam(t, rejectAudits[0].Other.Op.Params, "application_id"))
	rejectAuditJSON, err := common.Marshal(rejectAudits[0].Other)
	require.NoError(t, err)
	assert.NotContains(t, string(rejectAuditJSON), "not allowed")

	optionAudits := directIPAudits(t, "option.update")
	require.Len(t, optionAudits, 2)
	for i := range optionAudits {
		require.NotNil(t, optionAudits[i].Other.Op)
		assert.Equal(t, model.DirectIPConfigOptionKey, adSlotsAuditParam(t, optionAudits[i].Other.Op.Params, "key"))
		auditJSON, err := common.Marshal(optionAudits[i].Other)
		require.NoError(t, err)
		for _, secret := range []string{"min_topup_cents", "node_options", "东京-01", "香港-02"} {
			assert.NotContains(t, string(auditJSON), secret)
		}
	}
}

// ---------------------------------------------------------------------------
// Concurrency on every dialect: address claim, per-user pending, review race,
// cancel race and approve race.
// ---------------------------------------------------------------------------

func TestDirectIPConcurrency(t *testing.T) {
	for _, dialect := range adSlotsTestDialects() {
		t.Run(dialect.name, func(t *testing.T) {
			dsn := os.Getenv(dialect.env)
			if dialect.env != "" && dsn == "" {
				t.Skip("set " + dialect.env + " to run the " + dialect.name + " direct IP concurrency checks")
			}
			runDirectIPConcurrency(t, dialect, dsn)
		})
	}
}

func runDirectIPConcurrency(t *testing.T, dialect adSlotsTestDialect, dsn string) {
	env := setupDirectIPTestEnv(t, dialect.name, dsn)
	root := env.rootToken
	directIPEnable(t, env, 0, []string{"node-a"})

	// A) Five distinct eligible users race for one address: exactly one
	// application and one lock row win; each loser is a clean 409 and leaves no
	// application or lock behind.
	racerTokens := []string{env.buyerToken}
	racerIDs := []int64{env.buyerID}
	for i := range 4 {
		user, token := createSidebarAdsSessionUser(t, fmt.Sprintf("dip-racer-%d", i), common.RoleCommonUser)
		racerTokens = append(racerTokens, token)
		racerIDs = append(racerIDs, int64(user.Id))
	}
	const sharedAddress = "203.0.113.50"
	sharedBody := scBody(t, map[string]any{"kind": "ipv4", "address": sharedAddress, "node": "node-a", "note": "race"})
	recorders := make([]*httptest.ResponseRecorder, len(racerTokens))
	var wg sync.WaitGroup
	for i := range recorders {
		wg.Go(func() {
			recorders[i] = adSlotsRequest(env.router, http.MethodPost, "/api/user/direct-ip/applications", racerTokens[i], sharedBody)
		})
	}
	wg.Wait()
	winners := make([]int, 0, 1)
	for i, recorder := range recorders {
		if recorder.Code == http.StatusOK {
			winners = append(winners, i)
			continue
		}
		adSlotsExpectError(t, recorder, http.StatusConflict, "That address is already in use")
	}
	require.Len(t, winners, 1, "exactly one concurrent claim may win the address")
	winner := adSlotsDecodeSuccess[model.DirectIPApplication](t, recorders[winners[0]])
	assert.Equal(t, racerIDs[winners[0]], winner.UserId)
	assert.Equal(t, model.DirectIPStatusPending, winner.Status)
	assert.Equal(t, int64(1), directIPCount(t, &model.DirectIPApplication{}, "address = ?", sharedAddress))
	assert.Equal(t, int64(1), directIPCount(t, &model.DirectIPAddress{}, "address = ?", sharedAddress))
	var sharedLock model.DirectIPAddress
	require.NoError(t, model.DB.Where("address = ?", sharedAddress).First(&sharedLock).Error)
	assert.Equal(t, winner.Id, sharedLock.ApplicationId)
	assert.Equal(t, int64(1), directIPCount(t, &model.DirectIPAddress{}, "1 = 1"), "losers leave no residual locks")

	// B) One user races for three different addresses: only one pending
	// application may exist, and only its address holds a lock.
	otherToken := env.otherToken
	addresses := []string{"203.0.113.61", "203.0.113.62", "203.0.113.63"}
	bodies := make([]string, len(addresses))
	for i := range addresses {
		bodies[i] = scBody(t, map[string]any{"kind": "ipv4", "address": addresses[i]})
	}
	recorders = make([]*httptest.ResponseRecorder, len(addresses))
	for i := range recorders {
		wg.Go(func() {
			recorders[i] = adSlotsRequest(env.router, http.MethodPost, "/api/user/direct-ip/applications", otherToken, bodies[i])
		})
	}
	wg.Wait()
	winners = winners[:0]
	for i, recorder := range recorders {
		if recorder.Code == http.StatusOK {
			winners = append(winners, i)
			continue
		}
		adSlotsExpectError(t, recorder, http.StatusConflict, "You already have a request waiting for review")
	}
	require.Len(t, winners, 1, "one user may only hold one pending request")
	otherWinner := adSlotsDecodeSuccess[model.DirectIPApplication](t, recorders[winners[0]])
	assert.Equal(t, env.otherID, otherWinner.UserId)
	assert.Equal(t, addresses[winners[0]], otherWinner.Address)
	assert.Equal(t, int64(1), directIPCount(t, &model.DirectIPApplication{}, "user_id = ?", env.otherID))
	assert.Equal(t, int64(1), directIPCount(t, &model.DirectIPAddress{}, "address IN ?", addresses))

	// C) Approve vs reject race on one pending application: one wins, the
	// other is a 409, and exactly one review audit is written.
	_, reviewToken := createSidebarAdsSessionUser(t, "dip-review-target", common.RoleCommonUser)
	reviewApp := adSlotsDecodeSuccess[model.DirectIPApplication](t,
		adSlotsRequest(env.router, http.MethodPost, "/api/user/direct-ip/applications", reviewToken,
			scBody(t, map[string]any{"kind": "ipv4", "address": "203.0.113.70", "node": "node-a"})))
	recorders = make([]*httptest.ResponseRecorder, 2)
	wg.Go(func() {
		recorders[0] = adSlotsRequest(env.router, http.MethodPost, directIPReviewPath(reviewApp.Id, "approve"), root, `{"node":"node-a"}`)
	})
	wg.Go(func() {
		recorders[1] = adSlotsRequest(env.router, http.MethodPost, directIPReviewPath(reviewApp.Id, "reject"), root, `{"note":"race"}`)
	})
	wg.Wait()
	approvalWon := recorders[0].Code == http.StatusOK
	require.NotEqual(t, approvalWon, recorders[1].Code == http.StatusOK, "approval and rejection are mutually exclusive")
	if approvalWon {
		adSlotsDecodeSuccess[model.DirectIPApplication](t, recorders[0])
		adSlotsExpectError(t, recorders[1], http.StatusConflict, "Only pending IP direct connection applications can be rejected")
	} else {
		adSlotsExpectError(t, recorders[0], http.StatusConflict, "Only pending IP direct connection applications can be approved")
		adSlotsDecodeSuccess[model.DirectIPApplication](t, recorders[1])
	}
	reviewed := directIPReload(t, reviewApp.Id)
	assert.Equal(t, env.rootID, reviewed.ReviewedBy)
	assert.Positive(t, reviewed.ReviewedAt)
	if approvalWon {
		assert.Equal(t, model.DirectIPStatusApproved, reviewed.Status)
		assert.Equal(t, "node-a", reviewed.Node)
		assert.True(t, directIPLockExists(t, "203.0.113.70"))
	} else {
		assert.Equal(t, model.DirectIPStatusRejected, reviewed.Status)
		assert.Equal(t, "race", reviewed.RejectReason)
		assert.False(t, directIPLockExists(t, "203.0.113.70"))
	}
	approveAudits := directIPAuditedApplicationIDs(t, "direct_ip.approve")
	rejectAudits := directIPAuditedApplicationIDs(t, "direct_ip.reject")
	if approvalWon {
		assert.Equal(t, []int64{reviewApp.Id}, approveAudits)
		assert.Empty(t, rejectAudits)
	} else {
		assert.Empty(t, approveAudits)
		assert.Equal(t, []int64{reviewApp.Id}, rejectAudits)
	}

	// D) Two concurrent cancels of one pending application: exactly one wins,
	// the lock is released once and the loser is a 409.
	_, cancelToken := createSidebarAdsSessionUser(t, "dip-cancel-target", common.RoleCommonUser)
	cancelApp := adSlotsDecodeSuccess[model.DirectIPApplication](t,
		adSlotsRequest(env.router, http.MethodPost, "/api/user/direct-ip/applications", cancelToken,
			scBody(t, map[string]any{"kind": "ipv4", "address": "203.0.113.71"})))
	recorders = make([]*httptest.ResponseRecorder, 2)
	for i := range recorders {
		wg.Go(func() {
			recorders[i] = adSlotsRequest(env.router, http.MethodPost, directIPCancelPath(cancelApp.Id), cancelToken, "")
		})
	}
	wg.Wait()
	cancelWins := 0
	for _, recorder := range recorders {
		if recorder.Code == http.StatusOK {
			cancelWins++
			continue
		}
		adSlotsExpectError(t, recorder, http.StatusConflict, "Only pending IP direct connection applications can be cancelled")
	}
	require.Equal(t, 1, cancelWins, "exactly one concurrent cancel may win")
	assert.Equal(t, model.DirectIPStatusCancelled, directIPReload(t, cancelApp.Id).Status)
	assert.False(t, directIPLockExists(t, "203.0.113.71"))
	assert.Equal(t, []int64{cancelApp.Id}, directIPAuditedApplicationIDs(t, "direct_ip.cancel"))

	// E) Two concurrent approvals of one pending application: exactly one wins
	// and the address lock stays; the loser is a 409.
	_, approveToken := createSidebarAdsSessionUser(t, "dip-approve-target", common.RoleCommonUser)
	approveApp := adSlotsDecodeSuccess[model.DirectIPApplication](t,
		adSlotsRequest(env.router, http.MethodPost, "/api/user/direct-ip/applications", approveToken,
			scBody(t, map[string]any{"kind": "ipv4", "address": "203.0.113.72", "node": "node-a"})))
	recorders = make([]*httptest.ResponseRecorder, 2)
	for i := range recorders {
		wg.Go(func() {
			recorders[i] = adSlotsRequest(env.router, http.MethodPost, directIPReviewPath(approveApp.Id, "approve"), root, "")
		})
	}
	wg.Wait()
	approveWins := 0
	for _, recorder := range recorders {
		if recorder.Code == http.StatusOK {
			approveWins++
			continue
		}
		adSlotsExpectError(t, recorder, http.StatusConflict, "Only pending IP direct connection applications can be approved")
	}
	require.Equal(t, 1, approveWins, "exactly one concurrent approval may win")
	approved := directIPReload(t, approveApp.Id)
	assert.Equal(t, model.DirectIPStatusApproved, approved.Status)
	assert.Equal(t, "node-a", approved.Node)
	assert.True(t, directIPLockExists(t, "203.0.113.72"))

	// Final invariants: every pending/approved application owns exactly one
	// lock, every lock points at a pending/approved application, and every
	// request success has exactly one request audit.
	finalApproveIDs := directIPAuditedApplicationIDs(t, "direct_ip.approve")
	if approvalWon {
		assert.Equal(t, []int64{reviewApp.Id, approveApp.Id}, finalApproveIDs)
	} else {
		assert.Equal(t, []int64{approveApp.Id}, finalApproveIDs)
	}
	requestIDs := directIPAuditedApplicationIDs(t, "direct_ip.request")
	assert.Len(t, requestIDs, 5, "one request audit per successful application")
	for _, id := range []int64{winner.Id, otherWinner.Id, reviewApp.Id, cancelApp.Id, approveApp.Id} {
		assert.Contains(t, requestIDs, id)
	}

	var locks []model.DirectIPAddress
	require.NoError(t, model.DB.Order("address ASC").Find(&locks).Error)
	expectedLocks := 3 // A shared address, B winning address, E approved address
	if approvalWon {
		expectedLocks++ // C approved address
	}
	require.Len(t, locks, expectedLocks)
	liveApplications := directIPCount(t, &model.DirectIPApplication{}, "status IN ?",
		[]string{model.DirectIPStatusPending, model.DirectIPStatusApproved})
	assert.Equal(t, int64(len(locks)), liveApplications, "every live application owns exactly one lock")
	seenAddresses := make(map[string]bool, len(locks))
	for i := range locks {
		application := directIPReload(t, locks[i].ApplicationId)
		assert.Equal(t, locks[i].Address, application.Address)
		assert.Contains(t, []string{model.DirectIPStatusPending, model.DirectIPStatusApproved}, application.Status)
		assert.False(t, seenAddresses[locks[i].Address], "duplicate lock for "+locks[i].Address)
		seenAddresses[locks[i].Address] = true
	}
}

// ---------------------------------------------------------------------------
// PAT scope enforcement for the new user and operator routes.
// ---------------------------------------------------------------------------

func TestDirectIPPATScopes(t *testing.T) {
	env := setupDirectIPTestEnv(t, "sqlite", "")
	buyer := env.buyerToken
	directIPEnable(t, env, 0, []string{})

	buyerRead, _ := createScopedAccessToken(t, int(env.buyerID), 0, "wallet:read")
	buyerWrite, _ := createScopedAccessToken(t, int(env.buyerID), 0, "wallet:write")
	buyerWrong, _ := createScopedAccessToken(t, int(env.buyerID), 0, "profile:read")
	rootRead, _ := createScopedAccessToken(t, int(env.rootID), 0, "option:read")
	rootWrite, _ := createScopedAccessToken(t, int(env.rootID), 0, "option:write")

	expectScopeDenied := func(t *testing.T, recorder *httptest.ResponseRecorder) {
		t.Helper()
		adSlotsExpectStatus(t, recorder, http.StatusForbidden)
		assert.Contains(t, recorder.Body.String(), `"code":"ACCESS_TOKEN_SCOPE_DENIED"`)
	}

	// User reads need wallet:read; writes need wallet:write.
	adSlotsDecodeSuccess[directIPStatusResponse](t, adSlotsRequest(env.router, http.MethodGet, "/api/user/direct-ip", buyerRead, ""))
	adSlotsDecodeSuccess[adSlotsTestPage[model.DirectIPApplication]](t,
		adSlotsRequest(env.router, http.MethodGet, "/api/user/direct-ip/applications", buyerRead, ""))
	for _, token := range []string{buyerWrite, buyerWrong} {
		expectScopeDenied(t, adSlotsRequest(env.router, http.MethodGet, "/api/user/direct-ip", token, ""))
		expectScopeDenied(t, adSlotsRequest(env.router, http.MethodGet, "/api/user/direct-ip/applications", token, ""))
	}
	applyBody := scBody(t, map[string]any{"kind": "ipv4", "address": "203.0.113.90"})
	expectScopeDenied(t, adSlotsRequest(env.router, http.MethodPost, "/api/user/direct-ip/applications", buyerRead, applyBody))
	adSlotsExpectError(t, adSlotsRequest(env.router, http.MethodPost, "/api/user/direct-ip/applications", buyerWrong, applyBody),
		http.StatusForbidden, "The access token lacks the required permission: wallet:write")
	created := adSlotsDecodeSuccess[model.DirectIPApplication](t,
		adSlotsRequest(env.router, http.MethodPost, "/api/user/direct-ip/applications", buyerWrite, applyBody))
	expectScopeDenied(t, adSlotsRequest(env.router, http.MethodPost, directIPCancelPath(created.Id), buyerRead, ""))
	adSlotsDecodeSuccess[model.DirectIPApplication](t,
		adSlotsRequest(env.router, http.MethodPost, directIPCancelPath(created.Id), buyerWrite, ""))

	// Operator reads need option:read; writes need option:write.
	adSlotsDecodeSuccess[model.DirectIPConfig](t, adSlotsRequest(env.router, http.MethodGet, "/api/admin/direct-ip/config", rootRead, ""))
	adSlotsDecodeSuccess[adSlotsTestPage[model.DirectIPApplicationAdminView]](t,
		adSlotsRequest(env.router, http.MethodGet, "/api/admin/direct-ip/applications", rootRead, ""))
	expectScopeDenied(t, adSlotsRequest(env.router, http.MethodGet, "/api/admin/direct-ip/config", rootWrite, ""))
	expectScopeDenied(t, adSlotsRequest(env.router, http.MethodGet, "/api/admin/direct-ip/applications", rootWrite, ""))
	configBody := scBody(t, map[string]any{"enabled": true, "min_topup_cents": 0, "node_options": []string{}})
	expectScopeDenied(t, adSlotsRequest(env.router, http.MethodPut, "/api/admin/direct-ip/config", rootRead, configBody))
	adSlotsDecodeSuccess[model.DirectIPConfig](t,
		adSlotsRequest(env.router, http.MethodPut, "/api/admin/direct-ip/config", rootWrite, configBody))

	approveTarget := adSlotsDecodeSuccess[model.DirectIPApplication](t,
		adSlotsRequest(env.router, http.MethodPost, "/api/user/direct-ip/applications", buyerWrite,
			scBody(t, map[string]any{"kind": "ipv4", "address": "203.0.113.91"})))
	expectScopeDenied(t, adSlotsRequest(env.router, http.MethodPost, directIPReviewPath(approveTarget.Id, "approve"), rootRead, ""))
	adSlotsDecodeSuccess[model.DirectIPApplication](t,
		adSlotsRequest(env.router, http.MethodPost, directIPReviewPath(approveTarget.Id, "approve"), rootWrite, ""))

	rejectTarget := adSlotsDecodeSuccess[model.DirectIPApplication](t,
		adSlotsRequest(env.router, http.MethodPost, "/api/user/direct-ip/applications", buyerWrite,
			scBody(t, map[string]any{"kind": "ipv4", "address": "203.0.113.92"})))
	expectScopeDenied(t, adSlotsRequest(env.router, http.MethodPost, directIPReviewPath(rejectTarget.Id, "reject"), rootRead, ""))
	adSlotsDecodeSuccess[model.DirectIPApplication](t,
		adSlotsRequest(env.router, http.MethodPost, directIPReviewPath(rejectTarget.Id, "reject"), rootWrite, ""))

	// Browser sessions still work alongside PATs.
	directIPStatusOf(t, env, buyer)
}

// ---------------------------------------------------------------------------
// Migration matrix: real InitDB twice on fresh and upgraded databases, schema,
// indexes, lock uniqueness, retained data and post-restart operations.
// ---------------------------------------------------------------------------

func verifyDirectIPSchema(t *testing.T, db *gorm.DB, dialect string) {
	t.Helper()
	require.True(t, db.Migrator().HasTable(&model.DirectIPApplication{}), dialect+": mp_direct_ip_applications table missing")
	require.True(t, db.Migrator().HasTable(&model.DirectIPAddress{}), dialect+": mp_direct_ip_addresses table missing")
	for _, index := range []struct {
		model any
		name  string
	}{
		{&model.DirectIPApplication{}, "idx_direct_ip_user_status"},
		{&model.DirectIPApplication{}, "idx_direct_ip_status_created"},
		{&model.DirectIPApplication{}, "idx_direct_ip_address_status"},
		{&model.DirectIPAddress{}, "idx_direct_ip_addresses_application"},
	} {
		require.True(t, db.Migrator().HasIndex(index.model, index.name), dialect+": index "+index.name+" missing")
	}
	verifySCTableColumns(t, db, dialect, "mp_direct_ip_applications", &model.DirectIPApplication{},
		[]string{"id", "user_id", "kind", "address", "node", "note", "status", "reject_reason", "reviewed_by", "reviewed_at", "created_at", "updated_at"},
		[]string{"user_id", "reviewed_by", "reviewed_at", "created_at", "updated_at"},
		[]string{"kind", "address", "node", "note", "status", "reject_reason"}, "")
	verifySCTableColumns(t, db, dialect, "mp_direct_ip_addresses", &model.DirectIPAddress{},
		[]string{"address", "application_id", "created_at"},
		[]string{"application_id", "created_at"}, []string{"address"}, "")
}

func TestDirectIPMigrationMatrix(t *testing.T) {
	for _, dialect := range adSlotsTestDialects() {
		for _, upgrade := range []bool{false, true} {
			t.Run(fmt.Sprintf("%s/upgrade=%v", dialect.name, upgrade), func(t *testing.T) {
				dsn := os.Getenv(dialect.env)
				if dialect.env != "" && dsn == "" {
					t.Skip("set " + dialect.env + " to run the " + dialect.name + " direct IP migration matrix")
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
				common.SessionSecret = "direct-ip-migration-secret"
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
					// Representative pre-upgrade database: the released users
					// table with a row that must survive the direct-IP migration.
					require.NoError(t, db.AutoMigrate(&releasedAuditUser{}))
					released := &releasedAuditUser{
						Username: "released-owner", Password: "placeholder", AffCode: "released-aff", Quota: 1234, AuthVersion: 1,
					}
					require.NoError(t, db.Create(released).Error)
					releasedID = released.Id
				}

				// First startup creates both tables, their indexes and the
				// address primary key.
				require.NoError(t, model.InitDB())
				if initial, err := db.DB(); err == nil {
					require.NoError(t, initial.Close())
				}
				verifyDirectIPSchema(t, model.DB, dialect.name)
				if upgrade {
					var releasedRow model.User
					require.NoError(t, model.DB.First(&releasedRow, releasedID).Error)
					assert.Equal(t, "released-owner", releasedRow.Username)
					assert.Equal(t, 1234, releasedRow.Quota)
				}

				buyer := &model.User{
					Username: "dip-mig-buyer", Password: "placeholder", Role: common.RoleCommonUser,
					Status: common.UserStatusEnabled, Group: "default", AffCode: "dip-mig-buyer-aff", AuthVersion: 1,
				}
				require.NoError(t, model.DB.Create(buyer).Error)
				operator := &model.User{
					Username: "dip-mig-root", Password: "placeholder", Role: common.RoleRootUser,
					Status: common.UserStatusEnabled, Group: "default", AffCode: "dip-mig-root-aff", AuthVersion: 1,
				}
				require.NoError(t, model.DB.Create(operator).Error)
				other := &model.User{
					Username: "dip-mig-other", Password: "placeholder", Role: common.RoleCommonUser,
					Status: common.UserStatusEnabled, Group: "default", AffCode: "dip-mig-other-aff", AuthVersion: 1,
				}
				require.NoError(t, model.DB.Create(other).Error)
				buyerID, operatorID, otherID := int64(buyer.Id), int64(operator.Id), int64(other.Id)

				// Successful top-ups 19.99 + 0.01 + 0.10 = 20.10 yuan -> 2010
				// cents; a pending 100.00 top-up does not count.
				for _, topUp := range []struct {
					money  float64
					status string
				}{
					{19.99, common.TopUpStatusSuccess},
					{100.00, common.TopUpStatusPending},
				} {
					require.NoError(t, model.DB.Create(&model.TopUp{
						UserId: int(buyerID), Money: topUp.money,
						TradeNo: fmt.Sprintf("dip-mig-%d-%d", buyerID, directIPTopUpSeq.Add(1)),
						Status:  topUp.status, CreateTime: common.GetTimestamp(), CompleteTime: common.GetTimestamp(),
					}).Error)
				}
				for _, money := range []float64{0.01, 0.10} {
					require.NoError(t, model.DB.Create(&model.TopUp{
						UserId: int(buyerID), Money: money,
						TradeNo: fmt.Sprintf("dip-mig-%d-%d", buyerID, directIPTopUpSeq.Add(1)),
						Status:  common.TopUpStatusSuccess, CreateTime: common.GetTimestamp(), CompleteTime: common.GetTimestamp(),
					}).Error)
				}
				require.NoError(t, model.DB.Create(&model.TopUp{
					UserId: int(otherID), Money: 25.00,
					TradeNo: fmt.Sprintf("dip-mig-%d-%d", otherID, directIPTopUpSeq.Add(1)),
					Status:  common.TopUpStatusSuccess, CreateTime: common.GetTimestamp(), CompleteTime: common.GetTimestamp(),
				}).Error)

				cumulative, err := model.GetCumulativeTopUpCents(buyerID)
				require.NoError(t, err)
				assert.Equal(t, int64(2010), cumulative)
				cumulative, err = model.GetCumulativeTopUpCents(otherID)
				require.NoError(t, err)
				assert.Equal(t, int64(2500), cumulative)

				config, err := model.SaveDirectIPConfig(model.DirectIPConfig{
					Enabled: true, MinTopUpCents: 2000, NodeOptions: []string{"node-a", "node-b"},
				})
				require.NoError(t, err)
				assert.Equal(t, model.DirectIPConfig{
					Enabled: true, MinTopUpCents: 2000, NodeOptions: []string{"node-a", "node-b"},
				}, config)
				assert.Equal(t, config, model.GetDirectIPConfig())

				// Request, approve (lock retained), conflict, reject (lock
				// released), re-request and cancel.
				application, err := model.RequestDirectIPApplication(buyerID, "IPv4", "203.0.113.10", "node-a", "migration")
				require.NoError(t, err)
				assert.Equal(t, "ipv4", application.Kind)
				assert.Equal(t, "203.0.113.10", application.Address)
				assert.Equal(t, model.DirectIPStatusPending, application.Status)
				assert.True(t, directIPLockExists(t, "203.0.113.10"))

				approved, err := model.ApproveDirectIPApplication(application.Id, operatorID, "")
				require.NoError(t, err)
				assert.Equal(t, model.DirectIPStatusApproved, approved.Status)
				assert.Equal(t, "node-a", approved.Node)
				assert.Equal(t, operatorID, approved.ReviewedBy)
				assert.Positive(t, approved.ReviewedAt)
				assert.True(t, directIPLockExists(t, "203.0.113.10"))

				_, err = model.RequestDirectIPApplication(otherID, "ipv4", "203.0.113.10", "", "")
				require.ErrorIs(t, err, model.ErrDirectIPAddressInUse)

				otherApp, err := model.RequestDirectIPApplication(otherID, "ipv4", "203.0.113.11", "", "reject me")
				require.NoError(t, err)
				rejected, err := model.RejectDirectIPApplication(otherApp.Id, operatorID, "not allowed")
				require.NoError(t, err)
				assert.Equal(t, model.DirectIPStatusRejected, rejected.Status)
				assert.Equal(t, "not allowed", rejected.RejectReason)
				assert.False(t, directIPLockExists(t, "203.0.113.11"))

				buyerApp, err := model.RequestDirectIPApplication(buyerID, "ipv4", "203.0.113.11", "", "")
				require.NoError(t, err)
				cancelled, err := model.CancelDirectIPApplication(buyerID, buyerApp.Id)
				require.NoError(t, err)
				assert.Equal(t, model.DirectIPStatusCancelled, cancelled.Status)
				assert.False(t, directIPLockExists(t, "203.0.113.11"))

				var locks []model.DirectIPAddress
				require.NoError(t, model.DB.Find(&locks).Error)
				require.Len(t, locks, 1)
				assert.Equal(t, "203.0.113.10", locks[0].Address)
				assert.Equal(t, approved.Id, locks[0].ApplicationId)

				// Second startup: migration must be idempotent and keep data,
				// indexes, the address primary key and the option row intact.
				firstSQL, err := model.DB.DB()
				require.NoError(t, err)
				require.NoError(t, firstSQL.Close())
				require.NoError(t, model.InitDB())
				verifyDirectIPSchema(t, model.DB, dialect.name)
				if upgrade {
					var releasedRow model.User
					require.NoError(t, model.DB.First(&releasedRow, releasedID).Error)
					assert.Equal(t, "released-owner", releasedRow.Username)
				}

				assert.Equal(t, int64(2010), func() int64 {
					value, err := model.GetCumulativeTopUpCents(buyerID)
					require.NoError(t, err)
					return value
				}())
				assert.Equal(t, model.DirectIPStatusApproved, directIPReload(t, approved.Id).Status)
				assert.Equal(t, "node-a", directIPReload(t, approved.Id).Node)
				assert.Equal(t, operatorID, directIPReload(t, approved.Id).ReviewedBy)
				assert.Equal(t, "migration", directIPReload(t, approved.Id).Note)
				assert.Equal(t, model.DirectIPStatusRejected, directIPReload(t, rejected.Id).Status)
				assert.Equal(t, "not allowed", directIPReload(t, rejected.Id).RejectReason)
				assert.Equal(t, model.DirectIPStatusCancelled, directIPReload(t, cancelled.Id).Status)
				assert.Equal(t, int64(3), directIPCount(t, &model.DirectIPApplication{}, "1 = 1"))
				locks = nil
				require.NoError(t, model.DB.Find(&locks).Error)
				require.Len(t, locks, 1)
				assert.Equal(t, "203.0.113.10", locks[0].Address)

				var configOption model.Option
				require.NoError(t, model.DB.Where(&model.Option{Key: model.DirectIPConfigOptionKey}).First(&configOption).Error)
				var storedConfig model.DirectIPConfig
				require.NoError(t, common.UnmarshalJsonStr(configOption.Value, &storedConfig))
				assert.Equal(t, config, storedConfig)

				// The address primary key survived the re-migration.
				require.Error(t, model.DB.Create(&model.DirectIPAddress{
					Address: "203.0.113.10", ApplicationId: 999999, CreatedAt: common.GetTimestamp(),
				}).Error, dialect.name+": mp_direct_ip_addresses.address must stay unique")

				// Fresh operations work after the restart: an approved address
				// still conflicts, a new address can be requested and cancelled.
				_, err = model.RequestDirectIPApplication(otherID, "ipv4", "203.0.113.10", "", "")
				require.ErrorIs(t, err, model.ErrDirectIPAddressInUse)
				fresh, err := model.RequestDirectIPApplication(buyerID, "domain", "Fresh.Example.COM", "", "")
				require.NoError(t, err)
				assert.Equal(t, "fresh.example.com", fresh.Address)
				assert.True(t, directIPLockExists(t, "fresh.example.com"))
				freshCancelled, err := model.CancelDirectIPApplication(buyerID, fresh.Id)
				require.NoError(t, err)
				assert.Equal(t, model.DirectIPStatusCancelled, freshCancelled.Status)
				assert.False(t, directIPLockExists(t, "fresh.example.com"))
			})
		}
	}
}
