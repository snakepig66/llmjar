package controller

import (
	"fmt"
	"maps"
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

// Invoice request, issuance and review tests.
//
// TestInvoiceLifecycle, TestInvoiceConcurrency and TestInvoiceMigrationMatrix
// run against every configured dialect (SQLite always; MySQL 8 / PostgreSQL 16
// when TEST_MYSQL_DSN / TEST_POSTGRES_DSN are set). Validation, authorization,
// audit details and PAT scope enforcement run on SQLite. Shared HTTP envelope,
// pagination, dialect and session helpers live in ad_slots_test.go,
// access_token_audit_test.go and sc_test.go.
//
// Contracts asserted here:
//   - invoice.config strict write validation, lenient read normalization,
//     OptionMap/DB persistence and key-only option.update audit
//   - invoiceable amount in exact cents: successful top-ups only, decimal
//     conversion, pending+issued occupy, rejected+cancelled release
//   - request validation (enabled, kind, amount/min, title, tax_no, email,
//     note), tax rounding half away from zero per kind snapshot
//   - concurrent requests cannot overdraw the invoiceable amount
//   - withdraw only by owner while pending; issue/reject only while pending;
//     invoice_no trimmed/unique; issue keeps the amount occupied, reject frees
//     it; audit excludes title/tax_no/email/note/reason
//   - user/admin pagination and status filters, ownership isolation
//   - root-only operator routes, login-required user routes, PAT scopes
//     (wallet:read/write, option:read/write)
//   - real InitDB twice on fresh and upgraded databases per dialect, schema
//     columns/indexes, preserved data and post-restart operations

type invoiceTestEnv struct {
	router     *gin.Engine
	rootToken  string
	adminToken string
	buyerToken string
	otherToken string
	rootID     int64
	buyerID    int64
	otherID    int64
}

func newInvoiceTestRouter() *gin.Engine {
	gin.SetMode(gin.TestMode)
	router := gin.New()
	api := router.Group("/api")

	userRoute := api.Group("/user", middleware.UserAuth())
	userRoute.GET("/invoices", GetUserInvoices)
	userRoute.GET("/invoices/requests", GetUserInvoiceRequests)
	userRoute.POST("/invoices/requests", CreateUserInvoiceRequest)
	userRoute.POST("/invoices/requests/:id/cancel", CancelUserInvoiceRequest)

	adminRoute := api.Group("/admin/invoices", middleware.RootAuth())
	adminRoute.GET("/config", AdminGetInvoiceConfig)
	adminRoute.PUT("/config", AdminUpdateInvoiceConfig)
	adminRoute.GET("/requests", AdminGetInvoiceRequests)
	adminRoute.POST("/requests/:id/issue", AdminIssueInvoiceRequest)
	adminRoute.POST("/requests/:id/reject", AdminRejectInvoiceRequest)
	return router
}

func setupInvoiceTestEnv(t *testing.T, kind, dsn string) *invoiceTestEnv {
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
	common.SessionSecret = "invoice-test-secret"
	common.IsMasterNode = true
	require.NoError(t, i18n.Init())
	require.NoError(t, db.AutoMigrate(
		&model.User{},
		&model.UserSession{},
		&model.UserAccessToken{},
		&model.AuditLog{},
		&model.Option{},
		&model.TopUp{},
		&model.InvoiceRequest{},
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

	env := &invoiceTestEnv{router: newInvoiceTestRouter()}
	root, rootToken := createSidebarAdsSessionUser(t, "inv-root", common.RoleRootUser)
	_, adminToken := createSidebarAdsSessionUser(t, "inv-admin", common.RoleAdminUser)
	buyer, buyerToken := createSidebarAdsSessionUser(t, "inv-buyer", common.RoleCommonUser)
	other, otherToken := createSidebarAdsSessionUser(t, "inv-other", common.RoleCommonUser)
	env.rootID, env.rootToken = int64(root.Id), rootToken
	env.adminToken = adminToken
	env.buyerID, env.buyerToken = int64(buyer.Id), buyerToken
	env.otherID, env.otherToken = int64(other.Id), otherToken
	return env
}

var invoiceTopUpSeq atomic.Int64

func invoiceSeedTopUp(t *testing.T, userID int64, money float64, status string) {
	t.Helper()
	require.NoError(t, model.DB.Create(&model.TopUp{
		UserId:       int(userID),
		Money:        money,
		TradeNo:      fmt.Sprintf("inv-topup-%d-%d", userID, invoiceTopUpSeq.Add(1)),
		Status:       status,
		CreateTime:   common.GetTimestamp(),
		CompleteTime: common.GetTimestamp(),
	}).Error)
}

func invoiceSaveConfig(t *testing.T, env *invoiceTestEnv, body map[string]any) model.InvoiceConfig {
	t.Helper()
	return adSlotsDecodeSuccess[model.InvoiceConfig](t,
		adSlotsRequest(env.router, http.MethodPut, "/api/admin/invoices/config", env.rootToken, scBody(t, body)))
}

func invoiceDefaultKinds() []model.InvoiceKindConfig {
	return []model.InvoiceKindConfig{
		{Code: "vat", Name: "VAT Invoice", TaxRateBps: 600},
		{Code: "general", Name: "General Invoice", TaxRateBps: 0},
		{Code: "half", Name: "Half Rate", TaxRateBps: 5000},
	}
}

func invoiceCreate(t *testing.T, env *invoiceTestEnv, token string, body map[string]any) *httptest.ResponseRecorder {
	t.Helper()
	return adSlotsRequest(env.router, http.MethodPost, "/api/user/invoices/requests", token, scBody(t, body))
}

func invoiceCreated(t *testing.T, env *invoiceTestEnv, token string, body map[string]any) model.InvoiceRequest {
	t.Helper()
	return adSlotsDecodeSuccess[model.InvoiceRequest](t, invoiceCreate(t, env, token, body))
}

func invoiceSummary(t *testing.T, env *invoiceTestEnv, token string) invoiceUserSummary {
	t.Helper()
	return adSlotsDecodeSuccess[invoiceUserSummary](t,
		adSlotsRequest(env.router, http.MethodGet, "/api/user/invoices", token, ""))
}

func assertInvoiceSummary(t *testing.T, env *invoiceTestEnv, token string, total, used, available int64) {
	t.Helper()
	summary := invoiceSummary(t, env, token)
	assert.Equal(t, total, summary.TotalTopUpCents, "total top-up cents")
	assert.Equal(t, used, summary.UsedCents, "used cents")
	assert.Equal(t, available, summary.AvailableCents, "available cents")
}

func invoiceCancelPath(requestID int64) string {
	return fmt.Sprintf("/api/user/invoices/requests/%d/cancel", requestID)
}

func invoiceReviewPath(requestID int64, action string) string {
	return fmt.Sprintf("/api/admin/invoices/requests/%d/%s", requestID, action)
}

func invoiceReload(t *testing.T, requestID int64) model.InvoiceRequest {
	t.Helper()
	var request model.InvoiceRequest
	require.NoError(t, model.DB.Where("id = ?", requestID).First(&request).Error)
	return request
}

func invoiceCount(t *testing.T, query string, args ...any) int64 {
	t.Helper()
	var count int64
	require.NoError(t, model.DB.Model(&model.InvoiceRequest{}).Where(query, args...).Count(&count).Error)
	return count
}

func invoiceAudits(t *testing.T, action string) []model.AuditLog {
	t.Helper()
	var audits []model.AuditLog
	require.NoError(t, model.DB.Where("action = ?", action).Order("id ASC").Find(&audits).Error)
	return audits
}

func invoiceAuditForRequest(t *testing.T, action string, requestID int64) model.AuditLog {
	t.Helper()
	audits := invoiceAudits(t, action)
	for i := range audits {
		require.NotNil(t, audits[i].Other.Op, action)
		if adSlotsAuditParam(t, audits[i].Other.Op.Params, "request_id") == strconv.FormatInt(requestID, 10) {
			return audits[i]
		}
	}
	t.Fatalf("audit %s for request %d not found", action, requestID)
	return model.AuditLog{}
}

func invoiceAuditRequestIDs(t *testing.T, action string) []int64 {
	t.Helper()
	audits := invoiceAudits(t, action)
	ids := make([]int64, 0, len(audits))
	for i := range audits {
		require.NotNil(t, audits[i].Other.Op, action)
		id, err := strconv.ParseInt(adSlotsAuditParam(t, audits[i].Other.Op.Params, "request_id"), 10, 64)
		require.NoError(t, err, action)
		ids = append(ids, id)
	}
	return ids
}

func invoiceIDs(items []model.InvoiceRequest) []int64 {
	ids := make([]int64, len(items))
	for i := range items {
		ids[i] = items[i].Id
	}
	return ids
}

func invoiceAdminIDs(items []model.InvoiceRequestAdminView) []int64 {
	ids := make([]int64, len(items))
	for i := range items {
		ids[i] = items[i].Id
	}
	return ids
}

func invoiceUserPage(t *testing.T, env *invoiceTestEnv, token, query string) adSlotsTestPage[model.InvoiceRequest] {
	t.Helper()
	return adSlotsDecodeSuccess[adSlotsTestPage[model.InvoiceRequest]](t,
		adSlotsRequest(env.router, http.MethodGet, "/api/user/invoices/requests"+query, token, ""))
}

func invoiceAdminPage(t *testing.T, env *invoiceTestEnv, query string) adSlotsTestPage[model.InvoiceRequestAdminView] {
	t.Helper()
	return adSlotsDecodeSuccess[adSlotsTestPage[model.InvoiceRequestAdminView]](t,
		adSlotsRequest(env.router, http.MethodGet, "/api/admin/invoices/requests"+query, env.rootToken, ""))
}

// ---------------------------------------------------------------------------
// Operator configuration: strict validation, lenient reads, persistence,
// key-only audit and the root-only authorization matrix.
// ---------------------------------------------------------------------------

func TestInvoiceConfigAndPermissions(t *testing.T) {
	env := setupInvoiceTestEnv(t, "sqlite", "")
	root, admin, buyer := env.rootToken, env.adminToken, env.buyerToken

	// Defaults: disabled, minimum 0, email not required, no kinds.
	assert.Equal(t, model.InvoiceConfig{Kinds: []model.InvoiceKindConfig{}},
		adSlotsDecodeSuccess[model.InvoiceConfig](t,
			adSlotsRequest(env.router, http.MethodGet, "/api/admin/invoices/config", root, "")))
	summary := invoiceSummary(t, env, buyer)
	assert.Equal(t, model.InvoiceConfig{Kinds: []model.InvoiceKindConfig{}}, summary.Config)
	assert.Zero(t, summary.TotalTopUpCents)
	assert.Zero(t, summary.UsedCents)
	assert.Zero(t, summary.AvailableCents)

	// A missing user row has zero totals.
	total, used, available, err := model.GetInvoiceSummary(999999)
	require.NoError(t, err)
	assert.Zero(t, total)
	assert.Zero(t, used)
	assert.Zero(t, available)

	// A disabled feature refuses requests before kind/amount validation.
	adSlotsExpectError(t, invoiceCreate(t, env, buyer, map[string]any{"kind": "vat", "amount_cents": 100, "title": "ACME"}),
		http.StatusBadRequest, "Invoice request is not enabled")

	overMin := fmt.Sprintf(`{"min_amount_cents":%d}`, model.InvoiceMinAmountCentsMax+1)
	overCode := strings.Repeat("a", model.InvoiceMaxKindCodeRunes+1)
	overName := strings.Repeat("n", model.InvoiceMaxKindNameRunes+1)
	tooManyKinds := make([]model.InvoiceKindConfig, model.InvoiceMaxKinds+1)
	for i := range tooManyKinds {
		tooManyKinds[i] = model.InvoiceKindConfig{Code: fmt.Sprintf("kind-%d", i), Name: fmt.Sprintf("Kind %d", i), TaxRateBps: 0}
	}
	invalidConfigs := []struct {
		name    string
		body    string
		message string
	}{
		{"malformed json", `{"enabled":`, "Invalid invoice config payload"},
		{"null payload", `null`, "Invalid invoice config payload"},
		{"wrong enabled type", `{"enabled":"yes"}`, "Invalid invoice config payload"},
		{"wrong minimum type", `{"min_amount_cents":"100"}`, "Invalid invoice config payload"},
		{"wrong kinds type", `{"kinds":"vat"}`, "Invalid invoice config payload"},
		{"negative minimum", `{"min_amount_cents":-1}`, "min_amount_cents must not be negative"},
		{"minimum over limit", overMin, "min_amount_cents must not exceed 1000000000000"},
		{"empty kind code", `{"kinds":[{"code":"","name":"VAT","tax_rate_bps":600}]}`, "kind code at index 1 is required"},
		{"kind code too long", scBody(t, map[string]any{"kinds": []model.InvoiceKindConfig{{Code: overCode, Name: "VAT", TaxRateBps: 600}}}),
			"kind code at index 1 must be 1 to 32 characters of a-z, 0-9, _ or -"},
		{"kind code uppercase", `{"kinds":[{"code":"VAT","name":"VAT","tax_rate_bps":600}]}`,
			"kind code at index 1 must be 1 to 32 characters of a-z, 0-9, _ or -"},
		{"kind code punctuation", `{"kinds":[{"code":"vat.6","name":"VAT","tax_rate_bps":600}]}`,
			"kind code at index 1 must be 1 to 32 characters of a-z, 0-9, _ or -"},
		{"empty kind name", `{"kinds":[{"code":"vat","name":" ","tax_rate_bps":600}]}`, "kind name at index 1 is required"},
		{"kind name too long", scBody(t, map[string]any{"kinds": []model.InvoiceKindConfig{{Code: "vat", Name: overName, TaxRateBps: 600}}}),
			"kind name at index 1 must not exceed 50 characters"},
		{"negative tax rate", `{"kinds":[{"code":"vat","name":"VAT","tax_rate_bps":-1}]}`,
			"tax_rate_bps at index 1 must be between 0 and 5000"},
		{"tax rate over 50 percent", `{"kinds":[{"code":"vat","name":"VAT","tax_rate_bps":5001}]}`,
			"tax_rate_bps at index 1 must be between 0 and 5000"},
		{"too many kinds", scBody(t, map[string]any{"kinds": tooManyKinds}), "kinds must not exceed 20 entries"},
	}
	for _, tc := range invalidConfigs {
		t.Run("config "+tc.name, func(t *testing.T) {
			adSlotsExpectError(t, adSlotsRequest(env.router, http.MethodPut, "/api/admin/invoices/config", root, tc.body),
				http.StatusBadRequest, tc.message)
		})
	}
	assert.Zero(t, invoiceOptionCount(t), "rejected configs must not persist")
	assert.Equal(t, model.InvoiceConfig{Kinds: []model.InvoiceKindConfig{}}, model.GetInvoiceConfig())

	// Valid write: codes/names are trimmed, duplicate codes keep the first
	// entry, and the database row, OptionMap, GET response and option.update
	// audit agree. The audit carries the option key only.
	saved := invoiceSaveConfig(t, env, map[string]any{
		"enabled": true, "min_amount_cents": 5000, "email_required": true,
		"kinds": []map[string]any{
			{"code": " vat ", "name": " VAT Invoice ", "tax_rate_bps": 600},
			{"code": "vat", "name": "Duplicate VAT", "tax_rate_bps": 1300},
			{"code": "general", "name": "General Invoice", "tax_rate_bps": 0},
			{"code": "vat", "name": "Again", "tax_rate_bps": 100},
		},
	})
	expected := model.InvoiceConfig{
		Enabled: true, MinAmountCents: 5000, EmailRequired: true,
		Kinds: []model.InvoiceKindConfig{
			{Code: "vat", Name: "VAT Invoice", TaxRateBps: 600},
			{Code: "general", Name: "General Invoice", TaxRateBps: 0},
		},
	}
	assert.Equal(t, expected, saved)
	assert.Equal(t, expected, model.GetInvoiceConfig())
	assert.Equal(t, expected, invoiceSummary(t, env, buyer).Config)
	var storedOption model.Option
	require.NoError(t, model.DB.Where(&model.Option{Key: model.InvoiceConfigOptionKey}).First(&storedOption).Error)
	var storedConfig model.InvoiceConfig
	require.NoError(t, common.UnmarshalJsonStr(storedOption.Value, &storedConfig))
	assert.Equal(t, expected, storedConfig)
	assert.Equal(t, expected, adSlotsDecodeSuccess[model.InvoiceConfig](t,
		adSlotsRequest(env.router, http.MethodGet, "/api/admin/invoices/config", root, "")))

	optionAudits := invoiceAudits(t, "option.update")
	require.Len(t, optionAudits, 1)
	optionAudit := optionAudits[0]
	assert.Equal(t, int(env.rootID), optionAudit.UserId)
	assert.Equal(t, common.RoleRootUser, optionAudit.ActorRole)
	assert.True(t, optionAudit.Success)
	require.NotNil(t, optionAudit.Other.Op)
	assert.Equal(t, "option.update", optionAudit.Other.Op.Action)
	assert.Equal(t, model.InvoiceConfigOptionKey, adSlotsAuditParam(t, optionAudit.Other.Op.Params, "key"))
	optionAuditJSON, err := common.Marshal(optionAudit.Other)
	require.NoError(t, err)
	for _, secret := range []string{"min_amount_cents", "email_required", "VAT Invoice", "General Invoice", "tax_rate_bps"} {
		assert.NotContains(t, string(optionAuditJSON), secret)
	}

	// Read-side lenient normalization: corrupt or out-of-range stored JSON
	// falls back to defaults, clamps, drops invalid kinds and de-duplicates.
	storedJSON := storedOption.Value
	setOptionRaw := func(raw string) {
		common.OptionMapRWMutex.Lock()
		common.OptionMap[model.InvoiceConfigOptionKey] = raw
		common.OptionMapRWMutex.Unlock()
	}
	setOptionRaw(`{"enabled":"yes"}`)
	assert.Equal(t, model.InvoiceConfig{Kinds: []model.InvoiceKindConfig{}}, model.GetInvoiceConfig())
	assert.Equal(t, model.InvoiceConfig{Kinds: []model.InvoiceKindConfig{}}, adSlotsDecodeSuccess[model.InvoiceConfig](t,
		adSlotsRequest(env.router, http.MethodGet, "/api/admin/invoices/config", root, "")))
	setOptionRaw(`{"enabled":true,"min_amount_cents":-20,"email_required":true,"kinds":[` +
		`{"code":" vat ","name":" VAT ","tax_rate_bps":600},` +
		`{"code":"VAT","name":"Upper","tax_rate_bps":100},` +
		`{"code":"vat","name":"Dup","tax_rate_bps":1300},` +
		`{"code":"bad code","name":"Bad","tax_rate_bps":0},` +
		`{"code":"zero","name":"Zero","tax_rate_bps":-1},` +
		`{"code":"","name":"Empty","tax_rate_bps":0},` +
		`{"code":"over","name":"Over","tax_rate_bps":5001},` +
		`{"code":"good","name":"Good","tax_rate_bps":5000}]}`)
	assert.Equal(t, model.InvoiceConfig{
		Enabled: true, MinAmountCents: 0, EmailRequired: true,
		Kinds: []model.InvoiceKindConfig{
			{Code: "vat", Name: "VAT", TaxRateBps: 600},
			{Code: "good", Name: "Good", TaxRateBps: 5000},
		},
	}, model.GetInvoiceConfig())
	setOptionRaw(fmt.Sprintf(`{"enabled":true,"min_amount_cents":%d}`, model.InvoiceMinAmountCentsMax+1))
	assert.Equal(t, model.InvoiceConfig{Enabled: true, MinAmountCents: model.InvoiceMinAmountCentsMax, Kinds: []model.InvoiceKindConfig{}}, model.GetInvoiceConfig())
	manyKinds := make([]map[string]any, 25)
	for i := range manyKinds {
		manyKinds[i] = map[string]any{"code": fmt.Sprintf("k%d", i), "name": fmt.Sprintf("Kind %d", i), "tax_rate_bps": 0}
	}
	setOptionRaw(scBody(t, map[string]any{"enabled": true, "kinds": manyKinds}))
	assert.Len(t, model.GetInvoiceConfig().Kinds, model.InvoiceMaxKinds)
	setOptionRaw(storedJSON)
	assert.Equal(t, expected, model.GetInvoiceConfig())

	// Root-only operator routes: anonymous 401; common user and admin 403; a
	// denied write changes nothing.
	adminRoutes := []struct{ method, path, body string }{
		{http.MethodGet, "/api/admin/invoices/config", ""},
		{http.MethodPut, "/api/admin/invoices/config", `{"enabled":false,"kinds":[]}`},
		{http.MethodGet, "/api/admin/invoices/requests", ""},
		{http.MethodPost, "/api/admin/invoices/requests/1/issue", `{"invoice_no":"X"}`},
		{http.MethodPost, "/api/admin/invoices/requests/1/reject", `{}`},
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
	assert.Equal(t, expected, model.GetInvoiceConfig(), "denied config writes must not change the stored configuration")

	// User routes require login; every authenticated role passes UserAuth.
	userRoutes := []struct{ method, path, body string }{
		{http.MethodGet, "/api/user/invoices", ""},
		{http.MethodGet, "/api/user/invoices/requests", ""},
		{http.MethodPost, "/api/user/invoices/requests", `{"kind":"vat","amount_cents":100,"title":"ACME"}`},
		{http.MethodPost, "/api/user/invoices/requests/1/cancel", ""},
	}
	for _, route := range userRoutes {
		t.Run("login required "+route.method+" "+route.path, func(t *testing.T) {
			adSlotsExpectStatus(t, adSlotsRequest(env.router, route.method, route.path, "", route.body), http.StatusUnauthorized)
		})
	}
	for _, token := range []string{buyer, admin, root} {
		invoiceSummary(t, env, token)
		adSlotsDecodeSuccess[adSlotsTestPage[model.InvoiceRequest]](t,
			adSlotsRequest(env.router, http.MethodGet, "/api/user/invoices/requests", token, ""))
	}
}

func invoiceOptionCount(t *testing.T) int64 {
	t.Helper()
	var count int64
	require.NoError(t, model.DB.Model(&model.Option{}).Where("key = ?", model.InvoiceConfigOptionKey).Count(&count).Error)
	return count
}

// ---------------------------------------------------------------------------
// Request validation, exact money conversion and tax rounding.
// ---------------------------------------------------------------------------

func TestInvoiceRequestValidationAndMoney(t *testing.T) {
	env := setupInvoiceTestEnv(t, "sqlite", "")
	buyer, other := env.buyerToken, env.otherToken

	// 19.99 + 0.01 + 0.10 = 20.10 yuan -> 2010 cents exactly. Pending and failed
	// top-ups must not count.
	invoiceSeedTopUp(t, env.buyerID, 19.99, common.TopUpStatusSuccess)
	invoiceSeedTopUp(t, env.buyerID, 0.01, common.TopUpStatusSuccess)
	invoiceSeedTopUp(t, env.buyerID, 0.10, common.TopUpStatusSuccess)
	invoiceSeedTopUp(t, env.buyerID, 100.00, common.TopUpStatusPending)
	invoiceSeedTopUp(t, env.buyerID, 50.00, "failed")
	invoiceSeedTopUp(t, env.otherID, 25.00, common.TopUpStatusSuccess)
	assertInvoiceSummary(t, env, buyer, 2010, 0, 2010)
	assertInvoiceSummary(t, env, other, 2500, 0, 2500)

	// An enabled configuration with no kinds allows reads but every request
	// answers "This invoice kind is not available".
	invoiceSaveConfig(t, env, map[string]any{"enabled": true, "min_amount_cents": 100, "email_required": true, "kinds": []any{}})
	adSlotsExpectError(t, invoiceCreate(t, env, buyer,
		map[string]any{"kind": "vat", "amount_cents": 200, "title": "ACME", "email": "finance@acme.test"}),
		http.StatusBadRequest, "This invoice kind is not available")
	assert.Zero(t, invoiceCount(t, "1 = 1"))

	savedConfig := invoiceSaveConfig(t, env, map[string]any{
		"enabled": true, "min_amount_cents": 100, "email_required": true,
		"kinds": invoiceDefaultKinds(),
	})
	assert.Equal(t, invoiceDefaultKinds(), savedConfig.Kinds)
	assert.Equal(t, savedConfig, invoiceSummary(t, env, buyer).Config)

	base := map[string]any{
		"kind": "vat", "amount_cents": 125, "title": "ACME", "email": "finance@acme.test",
	}
	with := func(changes map[string]any) map[string]any {
		body := maps.Clone(base)
		for key, value := range changes {
			body[key] = value
		}
		return body
	}
	invalidRequests := []struct {
		name    string
		body    string
		message string
	}{
		{"malformed json", `{"kind":`, "Invalid invoice request payload"},
		{"null payload", `null`, "Invalid invoice request payload"},
		{"amount as string", `{"kind":"vat","amount_cents":"125","title":"ACME","email":"finance@acme.test"}`, "Invalid invoice request payload"},
		{"amount as fraction", `{"kind":"vat","amount_cents":125.5,"title":"ACME","email":"finance@acme.test"}`, "Invalid invoice request payload"},
		{"unknown kind", scBody(t, with(map[string]any{"kind": "edu"})), "This invoice kind is not available"},
		{"blank kind", scBody(t, with(map[string]any{"kind": "  "})), "This invoice kind is not available"},
		{"zero amount", scBody(t, with(map[string]any{"amount_cents": 0})), "amount_cents must be a positive integer"},
		{"negative amount", scBody(t, with(map[string]any{"amount_cents": -5})), "amount_cents must be a positive integer"},
		{"amount below minimum", scBody(t, with(map[string]any{"amount_cents": 99})), "amount_cents must be at least 100"},
		{"blank title", scBody(t, with(map[string]any{"title": "   "})), "title is required"},
		{"title too long", scBody(t, with(map[string]any{"title": strings.Repeat("标", model.InvoiceMaxTitleRunes+1)})),
			"title must not exceed 100 characters"},
		{"tax number too long", scBody(t, with(map[string]any{"tax_no": strings.Repeat("t", model.InvoiceMaxTaxNoRunes+1)})),
			"tax_no must not exceed 100 characters"},
		{"email required", scBody(t, with(map[string]any{"email": ""})),
			"An email address is required: the issued invoice is delivered there."},
		{"email without at sign", scBody(t, with(map[string]any{"email": "not-an-email"})), "email must be a valid email address"},
		{"email domain without dot", scBody(t, with(map[string]any{"email": "a@b"})), "email must be a valid email address"},
		{"email two at signs", scBody(t, with(map[string]any{"email": "a@@example.com"})), "email must be a valid email address"},
		{"email with space", scBody(t, with(map[string]any{"email": "a b@example.com"})), "email must be a valid email address"},
		{"email empty domain label", scBody(t, with(map[string]any{"email": "a@example..com"})), "email must be a valid email address"},
		{"email hyphen domain label", scBody(t, with(map[string]any{"email": "a@-example.com"})), "email must be a valid email address"},
		{"email leading dot local", scBody(t, with(map[string]any{"email": ".a@example.com"})), "email must be a valid email address"},
		{"email trailing dot local", scBody(t, with(map[string]any{"email": "a.@example.com"})), "email must be a valid email address"},
		{"email too long", scBody(t, with(map[string]any{"email": strings.Repeat("a", 250) + "@example.com"})),
			"email must not exceed 255 characters"},
		{"note too long", scBody(t, with(map[string]any{"note": strings.Repeat("n", model.InvoiceMaxNoteRunes+1)})),
			"note must not exceed 500 characters"},
		{"amount over available", scBody(t, with(map[string]any{"amount_cents": 2011})),
			"Invoice amount exceeds your invoiceable top-up amount"},
	}
	for _, tc := range invalidRequests {
		t.Run("invalid "+tc.name, func(t *testing.T) {
			adSlotsExpectError(t, adSlotsRequest(env.router, http.MethodPost, "/api/user/invoices/requests", buyer, tc.body),
				http.StatusBadRequest, tc.message)
		})
	}
	assert.Zero(t, invoiceCount(t, "1 = 1"), "invalid requests must not persist")
	assertInvoiceSummary(t, env, buyer, 2010, 0, 2010)

	// Email becomes optional: requests without email succeed, while a
	// non-empty malformed email is still rejected.
	invoiceSaveConfig(t, env, map[string]any{
		"enabled": true, "min_amount_cents": 100, "email_required": false,
		"kinds": invoiceDefaultKinds(),
	})
	// A user without a row has zero available cents; a valid amount is refused
	// as insufficient instead of creating an unbacked request.
	_, err := model.RequestInvoice(999999, "general", 100, "Ghost Corp", "", "", "")
	require.ErrorIs(t, err, model.ErrInvoiceInsufficientAmount)
	adSlotsExpectError(t, invoiceCreate(t, env, buyer,
		map[string]any{"kind": "vat", "amount_cents": 100, "title": "ACME", "email": "bad"}),
		http.StatusBadRequest, "email must be a valid email address")

	// 6% of 125 cents = 7.5 -> 8 (half away from zero); kind code/name are
	// snapshotted and text fields are trimmed.
	vat125 := invoiceCreated(t, env, buyer, map[string]any{
		"kind": " VAT ", "amount_cents": 125, "title": "  ACME Ltd  ",
		"tax_no": " 91110000123456789X ", "note": " monthly ", "email": "finance@acme.test",
	})
	assert.Equal(t, env.buyerID, vat125.UserId)
	assert.Equal(t, "vat", vat125.Kind)
	assert.Equal(t, "VAT Invoice", vat125.KindName)
	assert.Equal(t, 600, vat125.TaxRateBps)
	assert.Equal(t, int64(125), vat125.AmountCents)
	assert.Equal(t, int64(8), vat125.TaxCents)
	assert.Equal(t, int64(133), vat125.FaceAmountCents)
	assert.Equal(t, "ACME Ltd", vat125.Title)
	assert.Equal(t, "91110000123456789X", vat125.TaxNo)
	assert.Equal(t, "finance@acme.test", vat125.Email)
	assert.Equal(t, "monthly", vat125.Note)
	assert.Equal(t, model.InvoiceStatusPending, vat125.Status)
	assert.Equal(t, "", vat125.InvoiceNo)
	assert.Equal(t, "", vat125.RejectReason)
	assert.Zero(t, vat125.ReviewedBy)
	assert.Zero(t, vat125.ReviewedAt)
	assert.Positive(t, vat125.CreatedAt)
	assert.Positive(t, vat125.UpdatedAt)

	// 0% adds no tax; an empty email is stored as empty.
	general101 := invoiceCreated(t, env, buyer, map[string]any{
		"kind": "general", "amount_cents": 101, "title": "Beta Corp",
	})
	assert.Equal(t, "General Invoice", general101.KindName)
	assert.Equal(t, 0, general101.TaxRateBps)
	assert.Equal(t, int64(0), general101.TaxCents)
	assert.Equal(t, int64(101), general101.FaceAmountCents)
	assert.Equal(t, "", general101.Email)

	// 50% of 101 cents = 50.5 -> 51.
	half101 := invoiceCreated(t, env, buyer, map[string]any{
		"kind": "half", "amount_cents": 101, "title": "Gamma Corp",
	})
	assert.Equal(t, "Half Rate", half101.KindName)
	assert.Equal(t, 5000, half101.TaxRateBps)
	assert.Equal(t, int64(51), half101.TaxCents)
	assert.Equal(t, int64(152), half101.FaceAmountCents)

	// 6% of 101 cents = 6.06 -> 6 (rounds down below half).
	vat101 := invoiceCreated(t, env, buyer, map[string]any{
		"kind": "vat", "amount_cents": 101, "title": "Delta Corp", "email": "d@example.com",
	})
	assert.Equal(t, int64(6), vat101.TaxCents)
	assert.Equal(t, int64(107), vat101.FaceAmountCents)

	// Used = 125 + 101 + 101 + 101 = 428; available = 2010 - 428 = 1582.
	assertInvoiceSummary(t, env, buyer, 2010, 428, 1582)

	// Another user's request only consumes that user's invoiceable amount.
	otherReq := invoiceCreated(t, env, other, map[string]any{
		"kind": "general", "amount_cents": 1000, "title": "Other Corp",
	})
	assert.Equal(t, env.otherID, otherReq.UserId)
	assertInvoiceSummary(t, env, other, 2500, 1000, 1500)
	assertInvoiceSummary(t, env, buyer, 2010, 428, 1582)
}

// ---------------------------------------------------------------------------
// Lifecycle: withdraw, issue, reject, duplicate invoice numbers, ownership,
// pagination, status filters and audit redaction.
// ---------------------------------------------------------------------------

func TestInvoiceLifecycle(t *testing.T) {
	env := setupInvoiceTestEnv(t, "sqlite", "")
	root, admin, buyer, other := env.rootToken, env.adminToken, env.buyerToken, env.otherToken

	// Two successful top-ups: 20.00 + 5.00 = 2500 cents.
	invoiceSeedTopUp(t, env.buyerID, 20.00, common.TopUpStatusSuccess)
	invoiceSeedTopUp(t, env.buyerID, 5.00, common.TopUpStatusSuccess)
	invoiceSeedTopUp(t, env.otherID, 25.00, common.TopUpStatusSuccess)
	invoiceSaveConfig(t, env, map[string]any{
		"enabled": true, "min_amount_cents": 0, "email_required": false,
		"kinds": []model.InvoiceKindConfig{
			{Code: "vat", Name: "VAT Invoice", TaxRateBps: 600},
			{Code: "general", Name: "General Invoice", TaxRateBps: 0},
		},
	})

	// Amounts: A 500 vat (tax 30, face 530), B 300 general, C 200 general,
	// D 425 vat (tax 25.5 -> 26, face 451), E 1 general (minimum 0 still
	// requires a positive amount).
	A := invoiceCreated(t, env, buyer, map[string]any{
		"kind": "vat", "amount_cents": 500, "title": "Alpha Corp", "tax_no": "TAX-A-1234",
		"email": "alpha@example.com", "note": "note A private",
	})
	assert.Equal(t, int64(30), A.TaxCents)
	assert.Equal(t, int64(530), A.FaceAmountCents)
	B := invoiceCreated(t, env, buyer, map[string]any{
		"kind": "general", "amount_cents": 300, "title": "Beta Corp", "tax_no": "TAX-B-9911",
		"email": "beta@example.com", "note": "note B secret",
	})
	C := invoiceCreated(t, env, buyer, map[string]any{
		"kind": "general", "amount_cents": 200, "title": "Gamma Corp",
	})
	D := invoiceCreated(t, env, buyer, map[string]any{
		"kind": "vat", "amount_cents": 425, "title": "Delta Corp",
	})
	assert.Equal(t, int64(26), D.TaxCents)
	assert.Equal(t, int64(451), D.FaceAmountCents)
	E := invoiceCreated(t, env, buyer, map[string]any{
		"kind": "general", "amount_cents": 1, "title": "Epsilon Corp",
	})
	assert.Equal(t, int64(1), E.AmountCents)
	assert.Equal(t, int64(1), E.FaceAmountCents)

	// Pending total = 500 + 300 + 200 + 425 + 1 = 1426.
	assertInvoiceSummary(t, env, buyer, 2500, 1426, 1074)

	// Withdraw: another user's request and a missing request answer 404; the
	// owner withdraws once and releases the amount; a repeated withdraw is 409.
	adSlotsExpectError(t, adSlotsRequest(env.router, http.MethodPost, invoiceCancelPath(A.Id), other, ""),
		http.StatusNotFound, "Invoice request not found")
	adSlotsExpectError(t, adSlotsRequest(env.router, http.MethodPost, "/api/user/invoices/requests/not-a-number/cancel", buyer, ""),
		http.StatusBadRequest, "Invalid invoice request ID")
	adSlotsExpectError(t, adSlotsRequest(env.router, http.MethodPost, invoiceCancelPath(999999), buyer, ""),
		http.StatusNotFound, "Invoice request not found")
	cancelledA := adSlotsDecodeSuccess[model.InvoiceRequest](
		t, adSlotsRequest(env.router, http.MethodPost, invoiceCancelPath(A.Id), buyer, ""))
	assert.Equal(t, model.InvoiceStatusCancelled, cancelledA.Status)
	assert.Equal(t, "note A private", cancelledA.Note)
	assert.Equal(t, int64(500), cancelledA.AmountCents)
	// Used = 300 + 200 + 425 + 1 = 926; available = 2500 - 926 = 1574.
	assertInvoiceSummary(t, env, buyer, 2500, 926, 1574)
	adSlotsExpectError(t, adSlotsRequest(env.router, http.MethodPost, invoiceCancelPath(A.Id), buyer, ""),
		http.StatusConflict, "This invoice request can no longer be withdrawn.")

	// Operator issue requires root; common and admin users get 403.
	adSlotsExpectStatus(t, adSlotsRequest(env.router, http.MethodPost, invoiceReviewPath(B.Id, "issue"), "", `{"invoice_no":"X"}`),
		http.StatusUnauthorized)
	for _, token := range []string{buyer, admin} {
		envelope := adSlotsExpectStatus(t, adSlotsRequest(env.router, http.MethodPost, invoiceReviewPath(B.Id, "issue"), token, `{"invoice_no":"X"}`),
			http.StatusForbidden)
		assert.Equal(t, "Unauthorized, insufficient privileges", envelope.Message)
	}

	// Invalid issue payloads.
	invalidIssue := []struct {
		name    string
		body    string
		message string
	}{
		{"malformed json", `{"invoice_no":`, "Invalid invoice issue payload"},
		{"null payload", `null`, "Invalid invoice issue payload"},
		{"wrong number type", `{"invoice_no":123}`, "Invalid invoice issue payload"},
		{"missing number", `{}`, "invoice_no is required"},
		{"blank number", `{"invoice_no":"   "}`, "invoice_no is required"},
		{"number too long", scBody(t, map[string]any{"invoice_no": strings.Repeat("i", model.InvoiceMaxInvoiceNoRunes+1)}),
			"invoice_no must not exceed 100 characters"},
		{"note too long", scBody(t, map[string]any{"invoice_no": "INV-TEMP", "note": strings.Repeat("n", model.InvoiceMaxNoteRunes+1)}),
			"note must not exceed 500 characters"},
	}
	for _, tc := range invalidIssue {
		t.Run("invalid issue "+tc.name, func(t *testing.T) {
			adSlotsExpectError(t, adSlotsRequest(env.router, http.MethodPost, invoiceReviewPath(B.Id, "issue"), root, tc.body),
				http.StatusBadRequest, tc.message)
		})
	}
	assert.Equal(t, model.InvoiceStatusPending, invoiceReload(t, B.Id).Status)

	// Issue B: number is trimmed, the applicant's note is preserved when the
	// issue body carries no note, and the amount stays occupied.
	issuedB := adSlotsDecodeSuccess[model.InvoiceRequest](t,
		adSlotsRequest(env.router, http.MethodPost, invoiceReviewPath(B.Id, "issue"), root, `{"invoice_no":" INV-2026-0001 "}`))
	assert.Equal(t, model.InvoiceStatusIssued, issuedB.Status)
	assert.Equal(t, "INV-2026-0001", issuedB.InvoiceNo)
	assert.Equal(t, "note B secret", issuedB.Note)
	assert.Equal(t, int64(env.rootID), issuedB.ReviewedBy)
	assert.Positive(t, issuedB.ReviewedAt)
	assert.Equal(t, int64(300), issuedB.AmountCents)
	assert.Equal(t, int64(300), issuedB.FaceAmountCents)
	assert.Equal(t, model.InvoiceStatusIssued, invoiceReload(t, B.Id).Status)
	assertInvoiceSummary(t, env, buyer, 2500, 926, 1574)

	issueAudit := invoiceAuditForRequest(t, "invoice.issue", B.Id)
	assert.Equal(t, int(env.rootID), issueAudit.UserId)
	assert.Equal(t, common.RoleRootUser, issueAudit.ActorRole)
	assert.True(t, issueAudit.Success)
	require.NotNil(t, issueAudit.Other.Op)
	assert.Equal(t, "invoice.issue", issueAudit.Other.Op.Action)
	assert.Equal(t, "INV-2026-0001", adSlotsAuditParam(t, issueAudit.Other.Op.Params, "invoice_no"))
	assert.Equal(t, "300", adSlotsAuditParam(t, issueAudit.Other.Op.Params, "amount_cents"))
	assert.Equal(t, "300", adSlotsAuditParam(t, issueAudit.Other.Op.Params, "face_amount_cents"))
	require.NotNil(t, issueAudit.Other.AdminInfo)
	assert.Equal(t, int(env.rootID), issueAudit.Other.AdminInfo.AdminID)
	issueAuditJSON, err := common.Marshal(issueAudit.Other)
	require.NoError(t, err)
	for _, secret := range []string{"Beta Corp", "TAX-B-9911", "beta@example.com", "note B secret"} {
		assert.NotContains(t, string(issueAuditJSON), secret)
	}

	// A reused invoice number conflicts and leaves the target pending.
	adSlotsExpectError(t, adSlotsRequest(env.router, http.MethodPost, invoiceReviewPath(C.Id, "issue"), root, `{"invoice_no":"INV-2026-0001"}`),
		http.StatusConflict, "Invoice number already exists")
	assert.Equal(t, model.InvoiceStatusPending, invoiceReload(t, C.Id).Status)
	// Non-pending requests cannot be issued again, rejected, or withdrawn.
	adSlotsExpectError(t, adSlotsRequest(env.router, http.MethodPost, invoiceReviewPath(B.Id, "issue"), root, `{"invoice_no":"INV-2026-0099"}`),
		http.StatusConflict, "Only pending invoice requests can be issued")
	adSlotsExpectError(t, adSlotsRequest(env.router, http.MethodPost, invoiceReviewPath(B.Id, "reject"), root, `{"note":"x"}`),
		http.StatusConflict, "Only pending invoice requests can be rejected")
	adSlotsExpectError(t, adSlotsRequest(env.router, http.MethodPost, invoiceCancelPath(B.Id), buyer, ""),
		http.StatusConflict, "This invoice request can no longer be withdrawn.")
	adSlotsExpectError(t, adSlotsRequest(env.router, http.MethodPost, invoiceReviewPath(999999, "issue"), root, `{"invoice_no":"INV-X"}`),
		http.StatusNotFound, "Invoice request not found")
	adSlotsExpectError(t, adSlotsRequest(env.router, http.MethodPost, invoiceReviewPath(999999, "reject"), root, `{}`),
		http.StatusNotFound, "Invoice request not found")

	// A non-empty issue note replaces the stored note; the invoice number is
	// trimmed and issuance still keeps the amount occupied.
	issuedC := adSlotsDecodeSuccess[model.InvoiceRequest](t,
		adSlotsRequest(env.router, http.MethodPost, invoiceReviewPath(C.Id, "issue"), root,
			`{"invoice_no":" INV-2026-0002 ","note":" issued by ops "}`))
	assert.Equal(t, "INV-2026-0002", issuedC.InvoiceNo)
	assert.Equal(t, "issued by ops", issuedC.Note)
	assert.Equal(t, "INV-2026-0002", invoiceReload(t, C.Id).InvoiceNo)
	assertInvoiceSummary(t, env, buyer, 2500, 926, 1574)

	// Reject D: reason is trimmed, the applicant note is preserved, and the
	// amount is released.
	rejectedD := adSlotsDecodeSuccess[model.InvoiceRequest](t,
		adSlotsRequest(env.router, http.MethodPost, invoiceReviewPath(D.Id, "reject"), root, `{"note":"  information incomplete  "}`))
	assert.Equal(t, model.InvoiceStatusRejected, rejectedD.Status)
	assert.Equal(t, "information incomplete", rejectedD.RejectReason)
	assert.Equal(t, int64(env.rootID), rejectedD.ReviewedBy)
	assert.Positive(t, rejectedD.ReviewedAt)
	assert.Equal(t, "Delta Corp", rejectedD.Title)
	assert.Equal(t, int64(425), rejectedD.AmountCents)
	assert.Equal(t, int64(26), rejectedD.TaxCents)
	assert.Equal(t, int64(451), rejectedD.FaceAmountCents)
	// Used = 926 - 425 = 501; available = 2500 - 501 = 1999.
	assertInvoiceSummary(t, env, buyer, 2500, 501, 1999)
	rejectAudit := invoiceAuditForRequest(t, "invoice.reject", D.Id)
	assert.Equal(t, int(env.rootID), rejectAudit.UserId)
	assert.True(t, rejectAudit.Success)
	require.NotNil(t, rejectAudit.Other.Op)
	assert.Equal(t, "invoice.reject", rejectAudit.Other.Op.Action)
	assert.Equal(t, "425", adSlotsAuditParam(t, rejectAudit.Other.Op.Params, "amount_cents"))
	assert.Equal(t, "451", adSlotsAuditParam(t, rejectAudit.Other.Op.Params, "face_amount_cents"))
	rejectAuditJSON, err := common.Marshal(rejectAudit.Other)
	require.NoError(t, err)
	for _, secret := range []string{"information incomplete", "Delta Corp"} {
		assert.NotContains(t, string(rejectAuditJSON), secret)
	}
	adSlotsExpectError(t, adSlotsRequest(env.router, http.MethodPost, invoiceReviewPath(D.Id, "reject"), root, `{"note":"again"}`),
		http.StatusConflict, "Only pending invoice requests can be rejected")

	// Reject F: malformed bodies are 400, an over-long reason is 400, and an
	// empty body rejects with an empty reason.
	F := invoiceCreated(t, env, buyer, map[string]any{
		"kind": "general", "amount_cents": 50, "title": "Zeta Corp",
	})
	assertInvoiceSummary(t, env, buyer, 2500, 551, 1949)
	for _, body := range []string{`{"note":`, `{"note":123}`} {
		adSlotsExpectError(t, adSlotsRequest(env.router, http.MethodPost, invoiceReviewPath(F.Id, "reject"), root, body),
			http.StatusBadRequest, "Invalid invoice rejection payload")
	}
	adSlotsExpectError(t, adSlotsRequest(env.router, http.MethodPost, invoiceReviewPath(F.Id, "reject"), root,
		scBody(t, map[string]any{"note": strings.Repeat("r", model.InvoiceMaxRejectReasonRunes+1)})),
		http.StatusBadRequest, "note must not exceed 500 characters")
	assert.Equal(t, model.InvoiceStatusPending, invoiceReload(t, F.Id).Status)
	rejectedF := adSlotsDecodeSuccess[model.InvoiceRequest](t,
		adSlotsRequest(env.router, http.MethodPost, invoiceReviewPath(F.Id, "reject"), root, ""))
	assert.Equal(t, model.InvoiceStatusRejected, rejectedF.Status)
	assert.Equal(t, "", rejectedF.RejectReason)
	assert.Equal(t, int64(env.rootID), rejectedF.ReviewedBy)
	assertInvoiceSummary(t, env, buyer, 2500, 501, 1999)

	// Withdraw E and a rejected request: E succeeds and releases 1 cent; a
	// rejected request cannot be withdrawn.
	adSlotsExpectError(t, adSlotsRequest(env.router, http.MethodPost, invoiceCancelPath(D.Id), buyer, ""),
		http.StatusConflict, "This invoice request can no longer be withdrawn.")
	cancelledE := adSlotsDecodeSuccess[model.InvoiceRequest](
		t, adSlotsRequest(env.router, http.MethodPost, invoiceCancelPath(E.Id), buyer, ""))
	assert.Equal(t, model.InvoiceStatusCancelled, cancelledE.Status)
	// Final used = B 300 + C 200 = 500; available = 2000.
	assertInvoiceSummary(t, env, buyer, 2500, 500, 2000)

	// Other user creates a request for admin username mapping.
	G := invoiceCreated(t, env, other, map[string]any{
		"kind": "general", "amount_cents": 1000, "title": "Other Corp",
	})
	assert.Equal(t, env.otherID, G.UserId)
	assertInvoiceSummary(t, env, other, 2500, 1000, 1500)

	// User list: own requests only, newest first (id DESC within a second),
	// exact status filters.
	all := invoiceUserPage(t, env, buyer, "?page_size=100")
	assert.Equal(t, 6, all.Total)
	require.Len(t, all.Items, 6)
	assert.Equal(t, []int64{F.Id, E.Id, D.Id, C.Id, B.Id, A.Id}, invoiceIDs(all.Items))
	assert.Equal(t, 0, invoiceUserPage(t, env, buyer, "?status=pending").Total)
	assert.Empty(t, invoiceUserPage(t, env, buyer, "?status=pending").Items)
	assert.Equal(t, []int64{C.Id, B.Id}, invoiceIDs(invoiceUserPage(t, env, buyer, "?status=issued").Items))
	assert.Equal(t, []int64{F.Id, D.Id}, invoiceIDs(invoiceUserPage(t, env, buyer, "?status=rejected").Items))
	assert.Equal(t, []int64{E.Id, A.Id}, invoiceIDs(invoiceUserPage(t, env, buyer, "?status=cancelled").Items))
	adSlotsExpectError(t, adSlotsRequest(env.router, http.MethodGet, "/api/user/invoices/requests?status=bogus", buyer, ""),
		http.StatusBadRequest, "Invalid invoice request status")
	otherPage := invoiceUserPage(t, env, other, "?page_size=100")
	assert.Equal(t, 1, otherPage.Total)
	assert.Equal(t, []int64{G.Id}, invoiceIDs(otherPage.Items))

	// Pagination accepts both page and legacy p with the shared page_size cap.
	firstPage := invoiceUserPage(t, env, buyer, "?page=1&page_size=2")
	assert.Equal(t, 1, firstPage.Page)
	assert.Equal(t, 2, firstPage.PageSize)
	assert.Equal(t, 6, firstPage.Total)
	assert.Equal(t, []int64{F.Id, E.Id}, invoiceIDs(firstPage.Items))
	secondPage := invoiceUserPage(t, env, buyer, "?p=2&page_size=2")
	assert.Equal(t, []int64{D.Id, C.Id}, invoiceIDs(secondPage.Items))
	thirdPage := invoiceUserPage(t, env, buyer, "?page=3&page_size=2")
	assert.Equal(t, []int64{B.Id, A.Id}, invoiceIDs(thirdPage.Items))
	fourthPage := invoiceUserPage(t, env, buyer, "?p=4&page_size=2")
	assert.Equal(t, 6, fourthPage.Total)
	assert.Empty(t, fourthPage.Items)

	// Admin list: every request with usernames, exact status filters and
	// pagination.
	adminAll := invoiceAdminPage(t, env, "?page_size=100")
	assert.Equal(t, 7, adminAll.Total)
	require.Len(t, adminAll.Items, 7)
	assert.Equal(t, []int64{G.Id, F.Id, E.Id, D.Id, C.Id, B.Id, A.Id}, invoiceAdminIDs(adminAll.Items))
	assert.Equal(t, "inv-other", adminAll.Items[0].Username)
	for i := 1; i < len(adminAll.Items); i++ {
		assert.Equal(t, "inv-buyer", adminAll.Items[i].Username)
	}
	adminPending := invoiceAdminPage(t, env, "?status=pending")
	assert.Equal(t, 1, adminPending.Total)
	assert.Equal(t, []int64{G.Id}, invoiceAdminIDs(adminPending.Items))
	adminIssued := invoiceAdminPage(t, env, "?status=issued")
	assert.Equal(t, []int64{C.Id, B.Id}, invoiceAdminIDs(adminIssued.Items))
	adminRejected := invoiceAdminPage(t, env, "?status=rejected")
	assert.Equal(t, []int64{F.Id, D.Id}, invoiceAdminIDs(adminRejected.Items))
	adminCancelled := invoiceAdminPage(t, env, "?status=cancelled")
	assert.Equal(t, []int64{E.Id, A.Id}, invoiceAdminIDs(adminCancelled.Items))
	adSlotsExpectError(t, adSlotsRequest(env.router, http.MethodGet, "/api/admin/invoices/requests?status=bogus", root, ""),
		http.StatusBadRequest, "Invalid invoice request status")
	assert.Equal(t, []int64{G.Id, F.Id, E.Id}, invoiceAdminIDs(invoiceAdminPage(t, env, "?page=1&page_size=3").Items))
	assert.Equal(t, []int64{D.Id, C.Id, B.Id}, invoiceAdminIDs(invoiceAdminPage(t, env, "?p=2&page_size=3").Items))
	assert.Equal(t, []int64{A.Id}, invoiceAdminIDs(invoiceAdminPage(t, env, "?p=3&page_size=3").Items))

	// Audit tallies and redaction. Request audits carry integer snapshots and
	// kind only; title/tax number/email/note never enter the audit log.
	requestAudits := invoiceAudits(t, "invoice.request")
	require.Len(t, requestAudits, 7)
	requestAudit := invoiceAuditForRequest(t, "invoice.request", A.Id)
	assert.Equal(t, int(env.buyerID), requestAudit.UserId)
	assert.Equal(t, common.RoleCommonUser, requestAudit.ActorRole)
	assert.True(t, requestAudit.Success)
	require.NotNil(t, requestAudit.Other.Op)
	assert.Equal(t, "invoice.request", requestAudit.Other.Op.Action)
	assert.Equal(t, "vat", adSlotsAuditParam(t, requestAudit.Other.Op.Params, "kind"))
	assert.Equal(t, "500", adSlotsAuditParam(t, requestAudit.Other.Op.Params, "amount_cents"))
	assert.Equal(t, "30", adSlotsAuditParam(t, requestAudit.Other.Op.Params, "tax_cents"))
	assert.Equal(t, "530", adSlotsAuditParam(t, requestAudit.Other.Op.Params, "face_amount_cents"))
	requestAuditJSON, err := common.Marshal(requestAudit.Other)
	require.NoError(t, err)
	for _, secret := range []string{"Alpha Corp", "TAX-A-1234", "alpha@example.com", "note A private"} {
		assert.NotContains(t, string(requestAuditJSON), secret)
	}
	otherAudit := invoiceAuditForRequest(t, "invoice.request", G.Id)
	assert.Equal(t, int(env.otherID), otherAudit.UserId)

	assert.ElementsMatch(t, []int64{A.Id, E.Id}, invoiceAuditRequestIDs(t, "invoice.cancel"))
	assert.ElementsMatch(t, []int64{B.Id, C.Id}, invoiceAuditRequestIDs(t, "invoice.issue"))
	assert.ElementsMatch(t, []int64{D.Id, F.Id}, invoiceAuditRequestIDs(t, "invoice.reject"))
}

// ---------------------------------------------------------------------------
// PAT scopes: wallet:read/write for user routes and option:read/write for
// operator routes; browser sessions keep working alongside tokens.
// ---------------------------------------------------------------------------

func TestInvoicePATScopes(t *testing.T) {
	env := setupInvoiceTestEnv(t, "sqlite", "")
	buyer, root := env.buyerToken, env.rootToken
	invoiceSeedTopUp(t, env.buyerID, 100.00, common.TopUpStatusSuccess)
	invoiceSaveConfig(t, env, map[string]any{
		"enabled": true, "min_amount_cents": 0, "email_required": false,
		"kinds": []model.InvoiceKindConfig{{Code: "general", Name: "General Invoice", TaxRateBps: 0}},
	})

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
	invoiceSummary(t, env, buyerRead)
	adSlotsDecodeSuccess[adSlotsTestPage[model.InvoiceRequest]](t,
		adSlotsRequest(env.router, http.MethodGet, "/api/user/invoices/requests", buyerRead, ""))
	for _, token := range []string{buyerWrite, buyerWrong} {
		expectScopeDenied(t, adSlotsRequest(env.router, http.MethodGet, "/api/user/invoices", token, ""))
		expectScopeDenied(t, adSlotsRequest(env.router, http.MethodGet, "/api/user/invoices/requests", token, ""))
	}
	createBody := scBody(t, map[string]any{"kind": "general", "amount_cents": 1000, "title": "PAT Corp"})
	expectScopeDenied(t, adSlotsRequest(env.router, http.MethodPost, "/api/user/invoices/requests", buyerRead, createBody))
	adSlotsExpectError(t, adSlotsRequest(env.router, http.MethodPost, "/api/user/invoices/requests", buyerWrong, createBody),
		http.StatusForbidden, "The access token lacks the required permission: wallet:write")
	created := adSlotsDecodeSuccess[model.InvoiceRequest](
		t, adSlotsRequest(env.router, http.MethodPost, "/api/user/invoices/requests", buyerWrite, createBody))
	expectScopeDenied(t, adSlotsRequest(env.router, http.MethodPost, invoiceCancelPath(created.Id), buyerRead, ""))
	adSlotsDecodeSuccess[model.InvoiceRequest](
		t, adSlotsRequest(env.router, http.MethodPost, invoiceCancelPath(created.Id), buyerWrite, ""))

	// Operator reads need option:read; writes need option:write.
	adSlotsDecodeSuccess[model.InvoiceConfig](t,
		adSlotsRequest(env.router, http.MethodGet, "/api/admin/invoices/config", rootRead, ""))
	adSlotsDecodeSuccess[adSlotsTestPage[model.InvoiceRequestAdminView]](t,
		adSlotsRequest(env.router, http.MethodGet, "/api/admin/invoices/requests", rootRead, ""))
	expectScopeDenied(t, adSlotsRequest(env.router, http.MethodGet, "/api/admin/invoices/config", rootWrite, ""))
	expectScopeDenied(t, adSlotsRequest(env.router, http.MethodGet, "/api/admin/invoices/requests", rootWrite, ""))
	configBody := scBody(t, map[string]any{
		"enabled": true, "min_amount_cents": 0, "email_required": false,
		"kinds": []model.InvoiceKindConfig{{Code: "general", Name: "General Invoice", TaxRateBps: 0}},
	})
	expectScopeDenied(t, adSlotsRequest(env.router, http.MethodPut, "/api/admin/invoices/config", rootRead, configBody))
	adSlotsDecodeSuccess[model.InvoiceConfig](t,
		adSlotsRequest(env.router, http.MethodPut, "/api/admin/invoices/config", rootWrite, configBody))

	issueTarget := adSlotsDecodeSuccess[model.InvoiceRequest](t,
		adSlotsRequest(env.router, http.MethodPost, "/api/user/invoices/requests", buyerWrite,
			scBody(t, map[string]any{"kind": "general", "amount_cents": 1000, "title": "PAT Issue"})))
	expectScopeDenied(t, adSlotsRequest(env.router, http.MethodPost, invoiceReviewPath(issueTarget.Id, "issue"), rootRead, `{"invoice_no":"PAT-INV-1"}`))
	adSlotsDecodeSuccess[model.InvoiceRequest](t,
		adSlotsRequest(env.router, http.MethodPost, invoiceReviewPath(issueTarget.Id, "issue"), rootWrite, `{"invoice_no":"PAT-INV-1"}`))

	rejectTarget := adSlotsDecodeSuccess[model.InvoiceRequest](t,
		adSlotsRequest(env.router, http.MethodPost, "/api/user/invoices/requests", buyerWrite,
			scBody(t, map[string]any{"kind": "general", "amount_cents": 1000, "title": "PAT Reject"})))
	expectScopeDenied(t, adSlotsRequest(env.router, http.MethodPost, invoiceReviewPath(rejectTarget.Id, "reject"), rootRead, `{"note":"x"}`))
	adSlotsDecodeSuccess[model.InvoiceRequest](t,
		adSlotsRequest(env.router, http.MethodPost, invoiceReviewPath(rejectTarget.Id, "reject"), rootWrite, `{"note":"x"}`))

	// Browser sessions still work alongside PATs.
	invoiceSummary(t, env, buyer)
	invoiceSummary(t, env, root)
}

// ---------------------------------------------------------------------------
// Concurrency: requests cannot overdraw, transitions are mutually exclusive,
// and duplicate invoice numbers admit one writer.
// ---------------------------------------------------------------------------

func TestInvoiceConcurrency(t *testing.T) {
	for _, dialect := range adSlotsTestDialects() {
		t.Run(dialect.name, func(t *testing.T) {
			dsn := os.Getenv(dialect.env)
			if dialect.env != "" && dsn == "" {
				t.Skip("set " + dialect.env + " to run the " + dialect.name + " invoice concurrency checks")
			}
			runInvoiceConcurrency(t, dialect, dsn)
		})
	}
}

func runInvoiceConcurrency(t *testing.T, dialect adSlotsTestDialect, dsn string) {
	env := setupInvoiceTestEnv(t, dialect.name, dsn)
	root := env.rootToken
	invoiceSaveConfig(t, env, map[string]any{
		"enabled": true, "min_amount_cents": 0, "email_required": false,
		"kinds": []model.InvoiceKindConfig{{Code: "general", Name: "General Invoice", TaxRateBps: 0}},
	})

	newBuyer := func(t *testing.T, name string, money float64) (string, int64) {
		t.Helper()
		user, token := createSidebarAdsSessionUser(t, name, common.RoleCommonUser)
		invoiceSeedTopUp(t, int64(user.Id), money, common.TopUpStatusSuccess)
		return token, int64(user.Id)
	}

	// A) One user with 2000 available cents races three 1000-cent requests:
	// exactly two fit, the third is refused after the recomputed amount check.
	splitToken, splitID := newBuyer(t, "inv-split", 20.00)
	splitBody := scBody(t, map[string]any{"kind": "general", "amount_cents": 1000, "title": "Split"})
	recorders := make([]*httptest.ResponseRecorder, 3)
	var wg sync.WaitGroup
	for i := range recorders {
		wg.Go(func() {
			recorders[i] = adSlotsRequest(env.router, http.MethodPost, "/api/user/invoices/requests", splitToken, splitBody)
		})
	}
	wg.Wait()
	wins := 0
	for _, recorder := range recorders {
		if recorder.Code == http.StatusOK {
			wins++
			created := adSlotsDecodeSuccess[model.InvoiceRequest](t, recorder)
			assert.Equal(t, int64(1000), created.AmountCents)
			assert.Equal(t, int64(1000), created.FaceAmountCents)
			continue
		}
		adSlotsExpectError(t, recorder, http.StatusBadRequest, "Invoice amount exceeds your invoiceable top-up amount")
	}
	require.Equal(t, 2, wins, "two of three 1000-cent requests fit in 2000 available cents")
	assert.Equal(t, int64(2), invoiceCount(t, "user_id = ?", splitID))
	total, used, available, err := model.GetInvoiceSummary(splitID)
	require.NoError(t, err)
	assert.Equal(t, int64(2000), total)
	assert.Equal(t, int64(2000), used)
	assert.Zero(t, available)

	// B) A user with exactly 1000 available cents races two 1000-cent
	// requests: exactly one wins.
	fullToken, fullID := newBuyer(t, "inv-full", 10.00)
	fullBody := scBody(t, map[string]any{"kind": "general", "amount_cents": 1000, "title": "Full"})
	recorders = make([]*httptest.ResponseRecorder, 2)
	for i := range recorders {
		wg.Go(func() {
			recorders[i] = adSlotsRequest(env.router, http.MethodPost, "/api/user/invoices/requests", fullToken, fullBody)
		})
	}
	wg.Wait()
	wins = 0
	for _, recorder := range recorders {
		if recorder.Code == http.StatusOK {
			wins++
			adSlotsDecodeSuccess[model.InvoiceRequest](t, recorder)
			continue
		}
		adSlotsExpectError(t, recorder, http.StatusBadRequest, "Invoice amount exceeds your invoiceable top-up amount")
	}
	require.Equal(t, 1, wins, "exactly one concurrent full-amount request may win")
	assert.Equal(t, int64(1), invoiceCount(t, "user_id = ?", fullID))
	total, used, available, err = model.GetInvoiceSummary(fullID)
	require.NoError(t, err)
	assert.Equal(t, int64(1000), total)
	assert.Equal(t, int64(1000), used)
	assert.Zero(t, available)

	// C) Two concurrent withdrawals of one pending request: one wins, the other
	// is a 409, the amount is released and exactly one cancel audit is written.
	cancelToken, cancelID := newBuyer(t, "inv-cancel", 10.00)
	cancelTarget := adSlotsDecodeSuccess[model.InvoiceRequest](t,
		adSlotsRequest(env.router, http.MethodPost, "/api/user/invoices/requests", cancelToken,
			scBody(t, map[string]any{"kind": "general", "amount_cents": 500, "title": "Cancel Race"})))
	recorders = make([]*httptest.ResponseRecorder, 2)
	for i := range recorders {
		wg.Go(func() {
			recorders[i] = adSlotsRequest(env.router, http.MethodPost, invoiceCancelPath(cancelTarget.Id), cancelToken, "")
		})
	}
	wg.Wait()
	wins = 0
	for _, recorder := range recorders {
		if recorder.Code == http.StatusOK {
			wins++
			adSlotsDecodeSuccess[model.InvoiceRequest](t, recorder)
			continue
		}
		adSlotsExpectError(t, recorder, http.StatusConflict, "This invoice request can no longer be withdrawn.")
	}
	require.Equal(t, 1, wins, "exactly one concurrent withdraw may win")
	assert.Equal(t, model.InvoiceStatusCancelled, invoiceReload(t, cancelTarget.Id).Status)
	total, used, available, err = model.GetInvoiceSummary(cancelID)
	require.NoError(t, err)
	assert.Equal(t, int64(1000), total)
	assert.Zero(t, used)
	assert.Equal(t, int64(1000), available)
	assert.Equal(t, []int64{cancelTarget.Id}, invoiceAuditRequestIDs(t, "invoice.cancel"))

	// D) Issue vs reject race on one pending request: exactly one transition
	// wins, the loser is a 409 with its own conflict message, and the winner
	// keeps the amount occupied while the rejected loser releases it.
	reviewToken, reviewID := newBuyer(t, "inv-review", 10.00)
	reviewTarget := adSlotsDecodeSuccess[model.InvoiceRequest](t,
		adSlotsRequest(env.router, http.MethodPost, "/api/user/invoices/requests", reviewToken,
			scBody(t, map[string]any{"kind": "general", "amount_cents": 400, "title": "Review Race"})))
	recorders = make([]*httptest.ResponseRecorder, 2)
	wg.Go(func() {
		recorders[0] = adSlotsRequest(env.router, http.MethodPost, invoiceReviewPath(reviewTarget.Id, "issue"), root, `{"invoice_no":"RACE-1"}`)
	})
	wg.Go(func() {
		recorders[1] = adSlotsRequest(env.router, http.MethodPost, invoiceReviewPath(reviewTarget.Id, "reject"), root, `{"note":"race"}`)
	})
	wg.Wait()
	issueWon := recorders[0].Code == http.StatusOK
	require.NotEqual(t, issueWon, recorders[1].Code == http.StatusOK, "issue and reject are mutually exclusive")
	if issueWon {
		issued := adSlotsDecodeSuccess[model.InvoiceRequest](t, recorders[0])
		assert.Equal(t, model.InvoiceStatusIssued, issued.Status)
		assert.Equal(t, "RACE-1", issued.InvoiceNo)
		adSlotsExpectError(t, recorders[1], http.StatusConflict, "Only pending invoice requests can be rejected")
	} else {
		rejected := adSlotsDecodeSuccess[model.InvoiceRequest](t, recorders[1])
		assert.Equal(t, model.InvoiceStatusRejected, rejected.Status)
		assert.Equal(t, "race", rejected.RejectReason)
		adSlotsExpectError(t, recorders[0], http.StatusConflict, "Only pending invoice requests can be issued")
	}
	reloaded := invoiceReload(t, reviewTarget.Id)
	assert.Equal(t, int64(env.rootID), reloaded.ReviewedBy)
	assert.Positive(t, reloaded.ReviewedAt)
	issueAudits := invoiceAuditRequestIDs(t, "invoice.issue")
	rejectAudits := invoiceAuditRequestIDs(t, "invoice.reject")
	_, used, available, err = model.GetInvoiceSummary(reviewID)
	require.NoError(t, err)
	if issueWon {
		assert.Equal(t, model.InvoiceStatusIssued, reloaded.Status)
		assert.Equal(t, "RACE-1", reloaded.InvoiceNo)
		assert.Equal(t, []int64{reviewTarget.Id}, issueAudits)
		assert.Empty(t, rejectAudits)
		assert.Equal(t, int64(400), used)
		assert.Equal(t, int64(600), available)
	} else {
		assert.Equal(t, model.InvoiceStatusRejected, reloaded.Status)
		assert.Equal(t, "race", reloaded.RejectReason)
		assert.Empty(t, issueAudits)
		assert.Equal(t, []int64{reviewTarget.Id}, rejectAudits)
		assert.Zero(t, used)
		assert.Equal(t, int64(1000), available)
	}

	// E) Two pending requests race for the same invoice number: exactly one is
	// issued, the other stays pending with a 409 "Invoice number already
	// exists", and only one row carries the number.
	dupToken, dupID := newBuyer(t, "inv-dup", 10.00)
	dupOne := adSlotsDecodeSuccess[model.InvoiceRequest](t,
		adSlotsRequest(env.router, http.MethodPost, "/api/user/invoices/requests", dupToken,
			scBody(t, map[string]any{"kind": "general", "amount_cents": 100, "title": "Dup One"})))
	dupTwo := adSlotsDecodeSuccess[model.InvoiceRequest](t,
		adSlotsRequest(env.router, http.MethodPost, "/api/user/invoices/requests", dupToken,
			scBody(t, map[string]any{"kind": "general", "amount_cents": 100, "title": "Dup Two"})))
	recorders = make([]*httptest.ResponseRecorder, 2)
	wg.Go(func() {
		recorders[0] = adSlotsRequest(env.router, http.MethodPost, invoiceReviewPath(dupOne.Id, "issue"), root, `{"invoice_no":"DUP-RACE-1"}`)
	})
	wg.Go(func() {
		recorders[1] = adSlotsRequest(env.router, http.MethodPost, invoiceReviewPath(dupTwo.Id, "issue"), root, `{"invoice_no":"DUP-RACE-1"}`)
	})
	wg.Wait()
	dupWins := 0
	for _, recorder := range recorders {
		if recorder.Code == http.StatusOK {
			dupWins++
			adSlotsDecodeSuccess[model.InvoiceRequest](t, recorder)
			continue
		}
		adSlotsExpectError(t, recorder, http.StatusConflict, "Invoice number already exists")
	}
	require.Equal(t, 1, dupWins, "exactly one request may take an invoice number")
	var numbered int64
	require.NoError(t, model.DB.Model(&model.InvoiceRequest{}).Where("invoice_no = ?", "DUP-RACE-1").Count(&numbered).Error)
	assert.Equal(t, int64(1), numbered)
	statuses := map[int64]string{dupOne.Id: invoiceReload(t, dupOne.Id).Status, dupTwo.Id: invoiceReload(t, dupTwo.Id).Status}
	assert.ElementsMatch(t, []string{model.InvoiceStatusIssued, model.InvoiceStatusPending}, []string{statuses[dupOne.Id], statuses[dupTwo.Id]})
	total, used, available, err = model.GetInvoiceSummary(dupID)
	require.NoError(t, err)
	assert.Equal(t, int64(1000), total)
	assert.Equal(t, int64(200), used)
	assert.Equal(t, int64(800), available)
}

// ---------------------------------------------------------------------------
// Migration matrix: real InitDB twice on fresh and upgraded databases, schema,
// indexes, retained data and post-restart operations.
// ---------------------------------------------------------------------------

func verifyInvoiceSchema(t *testing.T, db *gorm.DB, dialect string) {
	t.Helper()
	require.True(t, db.Migrator().HasTable(&model.InvoiceRequest{}), dialect+": mp_invoice_requests table missing")
	for _, index := range []struct {
		model any
		name  string
	}{
		{&model.InvoiceRequest{}, "idx_invoice_user_status"},
		{&model.InvoiceRequest{}, "idx_invoice_status_created"},
		{&model.InvoiceRequest{}, "idx_invoice_no"},
	} {
		require.True(t, db.Migrator().HasIndex(index.model, index.name), dialect+": index "+index.name+" missing")
	}
	verifySCTableColumns(t, db, dialect, "mp_invoice_requests", &model.InvoiceRequest{},
		[]string{"id", "user_id", "kind", "kind_name", "tax_rate_bps", "amount_cents", "tax_cents", "face_amount_cents",
			"title", "tax_no", "email", "note", "status", "invoice_no", "reject_reason", "reviewed_by", "reviewed_at", "created_at", "updated_at"},
		[]string{"user_id", "amount_cents", "tax_cents", "face_amount_cents", "reviewed_by", "reviewed_at", "created_at", "updated_at"},
		[]string{"kind", "kind_name", "title", "tax_no", "email", "note", "status", "invoice_no", "reject_reason"}, "")
}

func TestInvoiceMigrationMatrix(t *testing.T) {
	for _, dialect := range adSlotsTestDialects() {
		for _, upgrade := range []bool{false, true} {
			t.Run(fmt.Sprintf("%s/upgrade=%v", dialect.name, upgrade), func(t *testing.T) {
				dsn := os.Getenv(dialect.env)
				if dialect.env != "" && dsn == "" {
					t.Skip("set " + dialect.env + " to run the " + dialect.name + " invoice migration matrix")
				}
				runInvoiceMigrationMatrix(t, dialect, upgrade, dsn)
			})
		}
	}
}

func runInvoiceMigrationMatrix(t *testing.T, dialect adSlotsTestDialect, upgrade bool, dsn string) {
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
	common.SessionSecret = "invoice-migration-secret"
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

	// Upgrade: seed a representative pre-upgrade database with user, top-up,
	// audit and option rows that must survive the invoice migration.
	buyerID, rootID, otherID := int64(0), int64(0), int64(0)
	releasedUserID := 0
	preTopUpTradeNos := []string{}
	preAuditEventID := ""
	preOptionKey := ""
	existingTradeNo := ""
	if upgrade {
		require.NoError(t, db.AutoMigrate(&releasedAuditUser{}, &model.TopUp{}, &model.AuditLog{}, &model.Option{}))
		buyer := &releasedAuditUser{Username: "inv-mig-buyer", Password: "placeholder", AffCode: "inv-mig-buyer-aff", Quota: 4321, AuthVersion: 1}
		require.NoError(t, db.Create(buyer).Error)
		buyerID, releasedUserID = int64(buyer.Id), buyer.Id
		operator := &releasedAuditUser{Username: "inv-mig-root", Password: "placeholder", AffCode: "inv-mig-root-aff", Role: common.RoleRootUser, AuthVersion: 1}
		require.NoError(t, db.Create(operator).Error)
		rootID = int64(operator.Id)
		other := &releasedAuditUser{Username: "inv-mig-other", Password: "placeholder", AffCode: "inv-mig-other-aff", AuthVersion: 1}
		require.NoError(t, db.Create(other).Error)
		otherID = int64(other.Id)
		for i, money := range []float64{19.99, 0.01, 0.10} {
			tradeNo := fmt.Sprintf("inv-pre-topup-%d", i+1)
			preTopUpTradeNos = append(preTopUpTradeNos, tradeNo)
			require.NoError(t, db.Create(&model.TopUp{UserId: buyer.Id, Money: money, TradeNo: tradeNo, Status: common.TopUpStatusSuccess, CreateTime: 100, CompleteTime: 100}).Error)
		}
		require.NoError(t, db.Create(&model.TopUp{UserId: other.Id, Money: 25.00, TradeNo: "inv-pre-other-topup", Status: common.TopUpStatusSuccess, CreateTime: 100, CompleteTime: 100}).Error)
		preAuditEventID = "inv-pre-audit-event"
		require.NoError(t, db.Create(&model.AuditLog{EventId: preAuditEventID, UserId: buyer.Id, Username: "inv-mig-buyer", ActorRole: common.RoleCommonUser, CreatedAt: 100, Category: model.AuditCategoryOperation, Action: "pre.upgrade", Success: true}).Error)
		preOptionKey = "invoice.pre_upgrade_keep"
		require.NoError(t, db.Create(&model.Option{Key: preOptionKey, Value: "keep-me"}).Error)
		existingTradeNo = preTopUpTradeNos[0]
	}

	// First startup creates mp_invoice_requests, its indexes and columns.
	require.NoError(t, model.InitDB())
	if initial, err := db.DB(); err == nil {
		require.NoError(t, initial.Close())
	}
	model.LOG_DB = model.DB
	verifyInvoiceSchema(t, model.DB, dialect.name)

	verifyUpgradeRows := func() {
		if !upgrade {
			return
		}
		var releasedRow model.User
		require.NoError(t, model.DB.First(&releasedRow, releasedUserID).Error)
		assert.Equal(t, "inv-mig-buyer", releasedRow.Username)
		assert.Equal(t, 4321, releasedRow.Quota)
		for _, tradeNo := range preTopUpTradeNos {
			var count int64
			require.NoError(t, model.DB.Model(&model.TopUp{}).Where("trade_no = ?", tradeNo).Count(&count).Error)
			assert.Equal(t, int64(1), count, "pre-upgrade top-up must survive")
		}
		var auditRow model.AuditLog
		require.NoError(t, model.DB.Where("event_id = ?", preAuditEventID).First(&auditRow).Error)
		assert.Equal(t, "pre.upgrade", auditRow.Action)
		assert.Equal(t, "inv-mig-buyer", auditRow.Username)
		var optionRow model.Option
		require.NoError(t, model.DB.Where(&model.Option{Key: preOptionKey}).First(&optionRow).Error)
		assert.Equal(t, "keep-me", optionRow.Value)
	}
	verifyUpgradeRows()

	if !upgrade {
		buyer := &model.User{Username: "inv-mig-buyer", Password: "placeholder", Role: common.RoleCommonUser, Status: common.UserStatusEnabled, Group: "default", AffCode: "inv-mig-buyer-aff", AuthVersion: 1}
		require.NoError(t, model.DB.Create(buyer).Error)
		buyerID = int64(buyer.Id)
		operator := &model.User{Username: "inv-mig-root", Password: "placeholder", Role: common.RoleRootUser, Status: common.UserStatusEnabled, Group: "default", AffCode: "inv-mig-root-aff", AuthVersion: 1}
		require.NoError(t, model.DB.Create(operator).Error)
		rootID = int64(operator.Id)
		other := &model.User{Username: "inv-mig-other", Password: "placeholder", Role: common.RoleCommonUser, Status: common.UserStatusEnabled, Group: "default", AffCode: "inv-mig-other-aff", AuthVersion: 1}
		require.NoError(t, model.DB.Create(other).Error)
		otherID = int64(other.Id)
		for i, money := range []float64{19.99, 0.01, 0.10} {
			tradeNo := fmt.Sprintf("inv-mig-topup-%d", i+1)
			require.NoError(t, model.DB.Create(&model.TopUp{UserId: int(buyerID), Money: money, TradeNo: tradeNo, Status: common.TopUpStatusSuccess, CreateTime: 100, CompleteTime: 100}).Error)
			if existingTradeNo == "" {
				existingTradeNo = tradeNo
			}
		}
		require.NoError(t, model.DB.Create(&model.TopUp{UserId: int(otherID), Money: 25.00, TradeNo: "inv-mig-other-topup", Status: common.TopUpStatusSuccess, CreateTime: 100, CompleteTime: 100}).Error)
	}

	// 19.99 + 0.01 + 0.10 = 20.10 yuan -> 2010 cents; pending/failed excluded.
	total, used, available, err := model.GetInvoiceSummary(buyerID)
	require.NoError(t, err)
	assert.Equal(t, int64(2010), total)
	assert.Zero(t, used)
	assert.Equal(t, int64(2010), available)
	total, used, available, err = model.GetInvoiceSummary(otherID)
	require.NoError(t, err)
	assert.Equal(t, int64(2500), total)
	assert.Zero(t, used)
	assert.Equal(t, int64(2500), available)

	savedConfig, err := model.SaveInvoiceConfig(model.InvoiceConfig{
		Enabled: true, MinAmountCents: 100, EmailRequired: false,
		Kinds: []model.InvoiceKindConfig{
			{Code: "vat", Name: "VAT Invoice", TaxRateBps: 600},
			{Code: "general", Name: "General Invoice", TaxRateBps: 0},
		},
	})
	require.NoError(t, err)
	assert.Equal(t, savedConfig, model.GetInvoiceConfig())

	// Request, issue, reject and withdraw through the model layer.
	requestA, err := model.RequestInvoice(buyerID, "vat", 500, "Mig Alpha", "TAX-A", "a@example.com", "pending note")
	require.NoError(t, err)
	assert.Equal(t, int64(30), requestA.TaxCents)
	assert.Equal(t, int64(530), requestA.FaceAmountCents)
	assert.Equal(t, model.InvoiceStatusPending, requestA.Status)

	requestB, err := model.RequestInvoice(buyerID, "general", 300, "Mig Beta", "", "", "issue me")
	require.NoError(t, err)
	issuedB, err := model.IssueInvoiceRequest(requestB.Id, rootID, "MIG-0001", "")
	require.NoError(t, err)
	assert.Equal(t, model.InvoiceStatusIssued, issuedB.Status)
	assert.Equal(t, "MIG-0001", issuedB.InvoiceNo)
	assert.Equal(t, "issue me", issuedB.Note)
	assert.Equal(t, rootID, issuedB.ReviewedBy)

	requestC, err := model.RequestInvoice(buyerID, "vat", 200, "Mig Gamma", "", "", "")
	require.NoError(t, err)
	rejectedC, err := model.RejectInvoiceRequest(requestC.Id, rootID, "incomplete")
	require.NoError(t, err)
	assert.Equal(t, model.InvoiceStatusRejected, rejectedC.Status)
	assert.Equal(t, "incomplete", rejectedC.RejectReason)

	requestD, err := model.RequestInvoice(buyerID, "general", 100, "Mig Delta", "", "", "")
	require.NoError(t, err)
	cancelledD, err := model.CancelInvoiceRequest(buyerID, requestD.Id)
	require.NoError(t, err)
	assert.Equal(t, model.InvoiceStatusCancelled, cancelledD.Status)

	// Used = pending A 500 + issued B 300 = 800; available = 1210.
	total, used, available, err = model.GetInvoiceSummary(buyerID)
	require.NoError(t, err)
	assert.Equal(t, int64(2010), total)
	assert.Equal(t, int64(800), used)
	assert.Equal(t, int64(1210), available)

	// Second startup: migration is idempotent and keeps rows, indexes, option
	// configuration and the top-up trade_no uniqueness guarantee.
	firstSQL, err := model.DB.DB()
	require.NoError(t, err)
	require.NoError(t, firstSQL.Close())
	require.NoError(t, model.InitDB())
	model.LOG_DB = model.DB
	verifyInvoiceSchema(t, model.DB, dialect.name)
	verifyUpgradeRows()

	assert.Equal(t, savedConfig, model.GetInvoiceConfig())
	var configOption model.Option
	require.NoError(t, model.DB.Where(&model.Option{Key: model.InvoiceConfigOptionKey}).First(&configOption).Error)
	var storedConfig model.InvoiceConfig
	require.NoError(t, common.UnmarshalJsonStr(configOption.Value, &storedConfig))
	assert.Equal(t, savedConfig, storedConfig)

	total, used, available, err = model.GetInvoiceSummary(buyerID)
	require.NoError(t, err)
	assert.Equal(t, int64(2010), total)
	assert.Equal(t, int64(800), used)
	assert.Equal(t, int64(1210), available)

	reloadedA := invoiceReload(t, requestA.Id)
	assert.Equal(t, model.InvoiceStatusPending, reloadedA.Status)
	assert.Equal(t, "pending note", reloadedA.Note)
	assert.Equal(t, "a@example.com", reloadedA.Email)
	assert.Equal(t, int64(30), reloadedA.TaxCents)
	reloadedB := invoiceReload(t, requestB.Id)
	assert.Equal(t, model.InvoiceStatusIssued, reloadedB.Status)
	assert.Equal(t, "MIG-0001", reloadedB.InvoiceNo)
	assert.Equal(t, "issue me", reloadedB.Note)
	assert.Equal(t, rootID, reloadedB.ReviewedBy)
	assert.Positive(t, reloadedB.ReviewedAt)
	reloadedC := invoiceReload(t, requestC.Id)
	assert.Equal(t, model.InvoiceStatusRejected, reloadedC.Status)
	assert.Equal(t, "incomplete", reloadedC.RejectReason)
	reloadedD := invoiceReload(t, requestD.Id)
	assert.Equal(t, model.InvoiceStatusCancelled, reloadedD.Status)
	assert.Equal(t, int64(4), invoiceCount(t, "1 = 1"))

	// Fresh operations after the restart: the invoice number conflict still
	// holds, a new number issues, and multiple pending rows may share the empty
	// invoice_no (proving the ordinary index is not a unique constraint).
	requestE, err := model.RequestInvoice(buyerID, "general", 100, "Mig Epsilon", "", "", "")
	require.NoError(t, err)
	_, err = model.IssueInvoiceRequest(requestE.Id, rootID, "MIG-0001", "")
	require.ErrorIs(t, err, model.ErrInvoiceNumberExists)
	assert.Equal(t, model.InvoiceStatusPending, invoiceReload(t, requestE.Id).Status)
	issuedE, err := model.IssueInvoiceRequest(requestE.Id, rootID, "MIG-0002", "issued after restart")
	require.NoError(t, err)
	assert.Equal(t, "MIG-0002", issuedE.InvoiceNo)
	assert.Equal(t, "issued after restart", issuedE.Note)
	requestF, err := model.RequestInvoice(buyerID, "general", 100, "Mig Zeta", "", "", "")
	require.NoError(t, err)
	assert.Equal(t, "", requestF.InvoiceNo)
	// Used = 800 + 100 + 100 = 1000; available = 1010.
	total, used, available, err = model.GetInvoiceSummary(buyerID)
	require.NoError(t, err)
	assert.Equal(t, int64(2010), total)
	assert.Equal(t, int64(1000), used)
	assert.Equal(t, int64(1010), available)

	// Existing top-up trade_no uniqueness survived the re-migration.
	require.Error(t, model.DB.Create(&model.TopUp{
		UserId: int(buyerID), Money: 1, TradeNo: existingTradeNo, Status: common.TopUpStatusPending, CreateTime: 1,
	}).Error, dialect.name+": topups.trade_no must stay unique")
}
