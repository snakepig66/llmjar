package controller

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/i18n"
	"github.com/QuantumNous/new-api/middleware"
	"github.com/QuantumNous/new-api/model"

	"github.com/gin-gonic/gin"
	"github.com/glebarez/sqlite"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"gorm.io/gorm"
)

// Sidebar ad slot rental API tests. The buyer/admin flow and concurrency checks
// run against every configured dialect (SQLite always; MySQL/PostgreSQL when
// TEST_MYSQL_DSN / TEST_POSTGRES_DSN are set), and TestAdSlotsMigrationMatrix
// exercises the real startup migration (InitDB) twice on fresh and upgraded
// databases per dialect.
//
// Contracts asserted here:
//   - sale config validation, wallet micro-unit math and admin config persistence
//   - exact atomic wallet deduction, insufficient-balance 402, slot occupancy
//   - only-one-pending-order per slot under concurrency, single refund on
//     cancel/reject races, atomic approve publishing to sidebar_ads
//   - lazy expiry restoring slot availability and hiding expired sidebar ads
//   - metrics accumulation/limits/ownership, admin status aggregation and audit
//   - authorization matrix (anonymous 401, common/admin 403 on RootAuth routes)

type adSlotsTestEnvelope struct {
	Success    bool            `json:"success"`
	Message    string          `json:"message"`
	MessageKey string          `json:"message_key"`
	Code       string          `json:"code"`
	Data       json.RawMessage `json:"data"`
}

type adSlotsTestPage[T any] struct {
	Page     int `json:"page"`
	PageSize int `json:"page_size"`
	Total    int `json:"total"`
	Items    []T `json:"items"`
}

type adSlotsTestDialect struct {
	name, env string
	typ       common.DatabaseType
}

func adSlotsTestDialects() []adSlotsTestDialect {
	return []adSlotsTestDialect{
		{"sqlite", "", common.DatabaseTypeSQLite},
		{"mysql", "TEST_MYSQL_DSN", common.DatabaseTypeMySQL},
		{"postgres", "TEST_POSTGRES_DSN", common.DatabaseTypePostgreSQL},
	}
}

func adSlotsDialectType(kind string) common.DatabaseType {
	switch kind {
	case "mysql":
		return common.DatabaseTypeMySQL
	case "postgres":
		return common.DatabaseTypePostgreSQL
	default:
		return common.DatabaseTypeSQLite
	}
}

// newAdSlotsTestDatabase opens an isolated database. SQLite uses a file with a
// busy timeout and WAL so concurrent handler goroutines are serialized the way
// a real deployment is, instead of failing immediately with SQLITE_BUSY.
func newAdSlotsTestDatabase(t *testing.T, kind, dsn string) (*gorm.DB, string) {
	t.Helper()
	if kind == "sqlite" {
		path := filepath.Join(t.TempDir(), "ad_slots.db")
		db, err := gorm.Open(sqlite.Open(path+"?_pragma=busy_timeout(15000)&_pragma=journal_mode(WAL)"), &gorm.Config{})
		require.NoError(t, err)
		return db, path
	}
	return newAuditTestDatabase(t, kind, dsn)
}

// newAdSlotsTestRouter mirrors router/api-router.go: buyer routes under
// UserAuth, operator routes under RootAuth, plus the public sidebar ads read.
func newAdSlotsTestRouter() *gin.Engine {
	gin.SetMode(gin.TestMode)
	router := gin.New()
	api := router.Group("/api")
	api.GET("/sidebar-ads", GetSidebarAds)
	api.PUT("/sidebar-ads", middleware.RootAuth(), UpdateSidebarAds)

	userRoute := api.Group("/user")
	selfRoute := userRoute.Group("/", middleware.UserAuth())
	selfRoute.GET("/ad-slots", GetAdSlots)
	selfRoute.GET("/ad-slots/value", GetAdSlotValue)
	selfRoute.GET("/ad-slots/orders", GetAdOrders)
	selfRoute.POST("/ad-slots/orders", CreateAdOrder)
	selfRoute.PUT("/ad-slots/orders/:id/materials", UpdateAdOrderMaterials)
	selfRoute.POST("/ad-slots/orders/:id/cancel", CancelAdOrder)
	selfRoute.POST("/ad-slots/metrics", ReportAdOrderMetrics)

	adminRoute := api.Group("/admin/ad-slots", middleware.RootAuth())
	adminRoute.GET("/status", AdminGetAdSlotStatus)
	adminRoute.PUT("/config", AdminUpdateAdSlotConfig)
	adminRoute.GET("/orders", AdminGetAdOrders)
	adminRoute.POST("/orders/:id/approve", AdminApproveAdOrder)
	adminRoute.POST("/orders/:id/reject", AdminRejectAdOrder)
	return router
}

type adSlotsTestEnv struct {
	router     *gin.Engine
	rootToken  string
	adminToken string
	buyerToken string
	otherToken string
	rootID     int
	buyerID    int
	otherID    int
	buyerQuota int
	otherQuota int
}

const (
	adSlotsTestBuyerQuota = 10_000_000
	adSlotsTestOtherQuota = 10_000_000
)

func adSlotsRequest(router http.Handler, method, path, token, body string) *httptest.ResponseRecorder {
	request := httptest.NewRequest(method, path, strings.NewReader(body))
	if body != "" {
		request.Header.Set("Content-Type", "application/json")
	}
	if token != "" {
		request.Header.Set("Authorization", "Bearer "+token)
	}
	recorder := httptest.NewRecorder()
	router.ServeHTTP(recorder, request)
	return recorder
}

func adSlotsDecodeSuccess[T any](t *testing.T, recorder *httptest.ResponseRecorder) T {
	t.Helper()
	require.Equal(t, http.StatusOK, recorder.Code, recorder.Body.String())
	var envelope adSlotsTestEnvelope
	require.NoError(t, common.Unmarshal(recorder.Body.Bytes(), &envelope), recorder.Body.String())
	require.True(t, envelope.Success, "expected success, got message %q", envelope.Message)
	var data T
	if len(envelope.Data) > 0 {
		require.NoError(t, common.Unmarshal(envelope.Data, &data), string(envelope.Data))
	}
	return data
}

func adSlotsExpectError(t *testing.T, recorder *httptest.ResponseRecorder, status int, message string) adSlotsTestEnvelope {
	t.Helper()
	require.Equal(t, status, recorder.Code, recorder.Body.String())
	var envelope adSlotsTestEnvelope
	require.NoError(t, common.Unmarshal(recorder.Body.Bytes(), &envelope), recorder.Body.String())
	require.False(t, envelope.Success)
	assert.Equal(t, message, envelope.Message)
	assert.NotEmpty(t, envelope.MessageKey)
	return envelope
}

func adSlotsExpectStatus(t *testing.T, recorder *httptest.ResponseRecorder, status int) adSlotsTestEnvelope {
	t.Helper()
	require.Equal(t, status, recorder.Code, recorder.Body.String())
	var envelope adSlotsTestEnvelope
	require.NoError(t, common.Unmarshal(recorder.Body.Bytes(), &envelope), recorder.Body.String())
	require.False(t, envelope.Success)
	return envelope
}

func adSlotsFindSlot(t *testing.T, slots []model.AdSlotView, key string) model.AdSlotView {
	t.Helper()
	for i := range slots {
		if slots[i].SlotKey == key {
			return slots[i]
		}
	}
	t.Fatalf("slot %s not found in %+v", key, slots)
	return model.AdSlotView{}
}

func adSlotsUserQuota(t *testing.T, userID int) int {
	t.Helper()
	var user model.User
	require.NoError(t, model.DB.Select("quota").First(&user, userID).Error)
	return user.Quota
}

func adSlotsSetQuota(t *testing.T, userID, quota int) {
	t.Helper()
	require.NoError(t, model.DB.Model(&model.User{}).Where("id = ?", userID).Update("quota", quota).Error)
}

func adSlotsReloadOrder(t *testing.T, id int) model.AdOrder {
	t.Helper()
	var order model.AdOrder
	require.NoError(t, model.DB.First(&order, id).Error)
	return order
}

func adSlotsStoredSidebarAds(t *testing.T) SidebarAds {
	t.Helper()
	var option model.Option
	require.NoError(t, model.DB.Where(&model.Option{Key: sidebarAdsOptionKey}).First(&option).Error)
	var ads SidebarAds
	require.NoError(t, common.UnmarshalJsonStr(option.Value, &ads))
	return ads
}

func adSlotsAuditParam(t *testing.T, params model.AuditFields, key string) string {
	t.Helper()
	raw, ok := params[key]
	require.True(t, ok, "audit param %s missing", key)
	switch value := raw.(type) {
	case json.RawMessage:
		// JSON strings are stored quoted; return the unquoted text while numbers
		// and booleans keep their raw literal form.
		var text string
		if err := common.Unmarshal(value, &text); err == nil {
			return text
		}
		return string(value)
	case string:
		return value
	default:
		encoded, err := common.Marshal(value)
		require.NoError(t, err)
		return string(encoded)
	}
}

func adSlotsPendingCount(t *testing.T, slotKey string) int64 {
	t.Helper()
	var count int64
	require.NoError(t, model.DB.Model(&model.AdOrder{}).
		Where("slot_key = ? AND status = ?", slotKey, model.AdOrderStatusPendingReview).
		Count(&count).Error)
	return count
}

func adSlotsSlotOccupant(t *testing.T, slotKey string) int {
	t.Helper()
	var slot model.AdSlot
	require.NoError(t, model.DB.Where("slot_key = ?", slotKey).First(&slot).Error)
	return slot.OccupiedOrderId
}

// createAdSlotsTestUser creates a session-backed user through the shared
// sidebar ads fixture and sets its wallet quota.
func createAdSlotsTestUser(t *testing.T, username string, role, quota int) (*model.User, string) {
	t.Helper()
	user, token := createSidebarAdsSessionUser(t, username, role)
	if quota != 0 {
		adSlotsSetQuota(t, user.Id, quota)
		user.Quota = quota
	}
	return user, token
}

// setupAdSlotsTestEnv creates an isolated database of the requested dialect,
// migrates the ad slot and shared auth/audit tables, and creates four sessions:
// root, admin, buyer and another buyer. Every global touched is restored on
// cleanup.
func setupAdSlotsTestEnv(t *testing.T, kind, dsn string) *adSlotsTestEnv {
	t.Helper()
	previousDB, previousLogDB := model.DB, model.LOG_DB
	previousMain, previousLog := common.MainDatabaseType(), common.LogDatabaseType()
	previousRedis := common.RedisEnabled
	previousBatch := common.BatchUpdateEnabled
	previousSecret := common.SessionSecret
	previousMaster, previousSQLite := common.IsMasterNode, common.SQLitePath

	db, isolatedDSN := newAdSlotsTestDatabase(t, kind, dsn)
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
	common.SessionSecret = "ad-slots-test-secret"
	common.IsMasterNode = true
	require.NoError(t, i18n.Init())
	require.NoError(t, db.AutoMigrate(
		&model.User{},
		&model.UserSession{},
		&model.AuditLog{},
		&model.Option{},
		&model.AdOrder{},
		&model.AdOrderMetric{},
		&model.AdSlot{},
	))
	require.NoError(t, model.EnsureAdSlots())

	common.OptionMapRWMutex.Lock()
	previousOptionMap := common.OptionMap
	common.OptionMap = map[string]string{}
	common.OptionMapRWMutex.Unlock()
	t.Cleanup(func() {
		common.OptionMapRWMutex.Lock()
		common.OptionMap = previousOptionMap
		common.OptionMapRWMutex.Unlock()
		model.DB, model.LOG_DB = previousDB, previousLogDB
		common.SetDatabaseTypes(previousMain, previousLog)
		common.RedisEnabled = previousRedis
		common.BatchUpdateEnabled = previousBatch
		common.SessionSecret = previousSecret
		common.IsMasterNode, common.SQLitePath = previousMaster, previousSQLite
		sqlDB, err := db.DB()
		if err == nil {
			_ = sqlDB.Close()
		}
	})

	env := &adSlotsTestEnv{
		router:     newAdSlotsTestRouter(),
		buyerQuota: adSlotsTestBuyerQuota,
		otherQuota: adSlotsTestOtherQuota,
	}
	root, rootToken := createAdSlotsTestUser(t, "ad-root", common.RoleRootUser, 0)
	_, adminToken := createAdSlotsTestUser(t, "ad-admin", common.RoleAdminUser, 0)
	buyer, buyerToken := createAdSlotsTestUser(t, "ad-buyer", common.RoleCommonUser, env.buyerQuota)
	other, otherToken := createAdSlotsTestUser(t, "ad-other", common.RoleCommonUser, env.otherQuota)
	env.rootID, env.rootToken = root.Id, rootToken
	env.adminToken = adminToken
	env.buyerID, env.buyerToken = buyer.Id, buyerToken
	env.otherID, env.otherToken = other.Id, otherToken
	return env
}

// configureAdSlotsTestRoute configures the rentable slots and sale prices
// through the production endpoints so the tests exercise real option writes.
func configureAdSlotsTestRoute(t *testing.T, env *adSlotsTestEnv) {
	t.Helper()
	adsBody := `{
		"images":[
			{},
			{"image":"/img/existing2.png","url":"/existing2"},
			{"image":"/img/keep3.png","url":"https://example.com/keep3"}
		],
		"texts":[{},{"text":"existing text 2","url":"/existing2"},{"text":"existing text 3","url":"/existing3"}],
		"manual_expires":{},
		"rentable":["image_1","text_1"]
	}`
	adSlotsDecodeSuccess[SidebarAds](t, adSlotsRequest(env.router, http.MethodPut, "/api/sidebar-ads", env.rootToken, adsBody))
	configBody := `{"enabled":true,"image_price_micro_per_day":2000000,"text_price_micro_per_day":1000000,"min_days":1,"max_days":10}`
	adSlotsDecodeSuccess[model.AdSlotSaleConfig](t, adSlotsRequest(env.router, http.MethodPut, "/api/admin/ad-slots/config", env.rootToken, configBody))
}

func TestAdSlotSaleConfigValidationAndPersistence(t *testing.T) {
	env := setupAdSlotsTestEnv(t, "sqlite", "")
	rootToken := env.rootToken

	defaultStatus := adSlotsDecodeSuccess[adSlotAdminStatusResponse](
		t, adSlotsRequest(env.router, http.MethodGet, "/api/admin/ad-slots/status", rootToken, ""))
	assert.Equal(t, model.DefaultAdSlotSaleConfig(), defaultStatus.Sale)
	require.NotNil(t, defaultStatus.Stats)
	assert.Equal(t, model.AdSlotDefaultStatsDays, defaultStatus.Stats.Days)
	require.Len(t, defaultStatus.Slots, 6)
	for _, slot := range defaultStatus.Slots {
		assert.False(t, slot.Rentable, slot.SlotKey)
		assert.False(t, slot.Available, slot.SlotKey)
		assert.Equal(t, "not_rentable", slot.Reason, slot.SlotKey)
		assert.Nil(t, slot.ActiveOrder, slot.SlotKey)
		assert.Nil(t, slot.PendingOrder, slot.SlotKey)
	}
	assert.Equal(t, "image", defaultStatus.Slots[0].Kind)
	assert.Equal(t, "text", defaultStatus.Slots[3].Kind)

	limitExceeded := int64(common.MaxWalletQuota) + 1
	invalidCases := []struct {
		name    string
		body    string
		message string
	}{
		{name: "malformed json", body: `{"enabled":`, message: "Invalid ad slot sale config payload"},
		{name: "null payload", body: `null`, message: "Invalid ad slot sale config payload"},
		{name: "wrong type", body: `{"enabled":"yes"}`, message: "Invalid ad slot sale config payload"},
		{name: "enabled with zero prices", body: `{"enabled":true,"min_days":1,"max_days":30}`, message: "image_price_micro_per_day must be positive when ad slot sales are enabled"},
		{name: "enabled with only image price", body: `{"enabled":true,"image_price_micro_per_day":100,"min_days":1,"max_days":30}`, message: "text_price_micro_per_day must be positive when ad slot sales are enabled"},
		{name: "negative image price", body: `{"enabled":false,"image_price_micro_per_day":-1,"min_days":1,"max_days":30}`, message: "image_price_micro_per_day must not be negative"},
		{name: "negative text price", body: `{"enabled":false,"text_price_micro_per_day":-1,"min_days":1,"max_days":30}`, message: "text_price_micro_per_day must not be negative"},
		{name: "image price above wallet limit", body: fmt.Sprintf(`{"enabled":false,"image_price_micro_per_day":%d,"min_days":1,"max_days":30}`, limitExceeded), message: "image_price_micro_per_day exceeds the supported wallet limit"},
		{name: "text price above wallet limit", body: fmt.Sprintf(`{"enabled":false,"text_price_micro_per_day":%d,"min_days":1,"max_days":30}`, limitExceeded), message: "text_price_micro_per_day exceeds the supported wallet limit"},
		{name: "min days zero", body: `{"enabled":false,"min_days":0,"max_days":30}`, message: "min_days must be at least 1"},
		{name: "min days over max", body: `{"enabled":false,"min_days":366,"max_days":366}`, message: "min_days must not exceed 365"},
		{name: "max days below min", body: `{"enabled":false,"min_days":5,"max_days":4}`, message: "max_days must be greater than or equal to min_days"},
		{name: "max days over limit", body: `{"enabled":false,"min_days":1,"max_days":366}`, message: "max_days must not exceed 365"},
	}
	for _, tc := range invalidCases {
		t.Run(tc.name, func(t *testing.T) {
			recorder := adSlotsRequest(env.router, http.MethodPut, "/api/admin/ad-slots/config", rootToken, tc.body)
			adSlotsExpectError(t, recorder, http.StatusBadRequest, tc.message)
		})
	}
	// Rejected configs never created the option row or touched OptionMap.
	var optionCount int64
	require.NoError(t, model.DB.Model(&model.Option{}).Where(&model.Option{Key: model.AdSlotSaleOptionKey}).Count(&optionCount).Error)
	assert.Zero(t, optionCount)
	common.OptionMapRWMutex.RLock()
	_, present := common.OptionMap[model.AdSlotSaleOptionKey]
	common.OptionMapRWMutex.RUnlock()
	assert.False(t, present)

	validBody := `{"enabled":true,"image_price_micro_per_day":2000000,"text_price_micro_per_day":1000000,"min_days":1,"max_days":10,"unknown":"ignored"}`
	valid := adSlotsDecodeSuccess[model.AdSlotSaleConfig](
		t, adSlotsRequest(env.router, http.MethodPut, "/api/admin/ad-slots/config", rootToken, validBody))
	assert.Equal(t, model.AdSlotSaleConfig{
		Enabled:               true,
		ImagePriceMicroPerDay: 2_000_000,
		TextPriceMicroPerDay:  1_000_000,
		MinDays:               1,
		MaxDays:               10,
	}, valid)

	var stored model.Option
	require.NoError(t, model.DB.Where(&model.Option{Key: model.AdSlotSaleOptionKey}).First(&stored).Error)
	var storedConfig model.AdSlotSaleConfig
	require.NoError(t, common.UnmarshalJsonStr(stored.Value, &storedConfig))
	assert.Equal(t, valid, storedConfig)
	assert.NotContains(t, stored.Value, "unknown")
	common.OptionMapRWMutex.RLock()
	inMemory := common.OptionMap[model.AdSlotSaleOptionKey]
	common.OptionMapRWMutex.RUnlock()
	assert.Equal(t, stored.Value, inMemory)

	// Disabled sales with zero prices and a valid day range save successfully.
	disabled := adSlotsDecodeSuccess[model.AdSlotSaleConfig](
		t, adSlotsRequest(env.router, http.MethodPut, "/api/admin/ad-slots/config", rootToken,
			`{"enabled":false,"image_price_micro_per_day":0,"text_price_micro_per_day":0,"min_days":2,"max_days":7}`))
	assert.False(t, disabled.Enabled)
	assert.Equal(t, 2, disabled.MinDays)
	assert.Equal(t, 7, disabled.MaxDays)

	// The operator config write is audited as an option update and records only
	// the option key.
	var audit model.AuditLog
	require.NoError(t, model.DB.Where("action = ?", "option.update").Order("id DESC").First(&audit).Error)
	assert.Contains(t, audit.Content, model.AdSlotSaleOptionKey)
}

func TestAdSlotsAuthorizationMatrix(t *testing.T) {
	env := setupAdSlotsTestEnv(t, "sqlite", "")
	root := env.rootToken
	admin := env.adminToken
	commonUser := env.buyerToken

	// RootAuth routes: anonymous 401, common and admin roles 403.
	adminRoutes := []struct {
		method, path, body string
	}{
		{http.MethodGet, "/api/admin/ad-slots/status", ""},
		{http.MethodPut, "/api/admin/ad-slots/config", `{"enabled":true,"image_price_micro_per_day":100,"text_price_micro_per_day":100,"min_days":1,"max_days":2}`},
		{http.MethodGet, "/api/admin/ad-slots/orders", ""},
		{http.MethodPost, "/api/admin/ad-slots/orders/1/approve", ""},
		{http.MethodPost, "/api/admin/ad-slots/orders/1/reject", `{}`},
	}
	for _, route := range adminRoutes {
		t.Run("admin route "+route.method+" "+route.path, func(t *testing.T) {
			adSlotsExpectStatus(t, adSlotsRequest(env.router, route.method, route.path, "", route.body), http.StatusUnauthorized)
			for _, token := range []string{commonUser, admin} {
				envelope := adSlotsExpectStatus(t, adSlotsRequest(env.router, route.method, route.path, token, route.body), http.StatusForbidden)
				assert.Equal(t, "Unauthorized, insufficient privileges", envelope.Message)
			}
		})
	}

	// Denied config writes left no option behind.
	var optionCount int64
	require.NoError(t, model.DB.Model(&model.Option{}).Where(&model.Option{Key: model.AdSlotSaleOptionKey}).Count(&optionCount).Error)
	assert.Zero(t, optionCount)
	assert.Equal(t, model.DefaultAdSlotSaleConfig(), model.GetAdSlotSaleConfig())

	// Root passes the same routes (404 for nonexistent order ids, 200 where the
	// route is readable/writable).
	statusRecorder := adSlotsRequest(env.router, http.MethodGet, "/api/admin/ad-slots/status", root, "")
	require.Equal(t, http.StatusOK, statusRecorder.Code, statusRecorder.Body.String())
	configRecorder := adSlotsRequest(env.router, http.MethodPut, "/api/admin/ad-slots/config", root,
		`{"enabled":true,"image_price_micro_per_day":100,"text_price_micro_per_day":100,"min_days":1,"max_days":2}`)
	require.Equal(t, http.StatusOK, configRecorder.Code, configRecorder.Body.String())
	adSlotsExpectError(t, adSlotsRequest(env.router, http.MethodPost, "/api/admin/ad-slots/orders/999/approve", root, ""), http.StatusNotFound, "Ad order not found")
	adSlotsExpectError(t, adSlotsRequest(env.router, http.MethodPost, "/api/admin/ad-slots/orders/999/reject", root, `{}`), http.StatusNotFound, "Ad order not found")

	// Buyer routes require login; admin and root sessions still pass UserAuth.
	buyerRoutes := []struct {
		method, path, body string
	}{
		{http.MethodGet, "/api/user/ad-slots", ""},
		{http.MethodGet, "/api/user/ad-slots/value?days=1", ""},
		{http.MethodGet, "/api/user/ad-slots/orders", ""},
		{http.MethodPost, "/api/user/ad-slots/orders", `{}`},
		{http.MethodPut, "/api/user/ad-slots/orders/1/materials", `{}`},
		{http.MethodPost, "/api/user/ad-slots/orders/1/cancel", ""},
		{http.MethodPost, "/api/user/ad-slots/metrics", `{}`},
	}
	for _, route := range buyerRoutes {
		t.Run("buyer route "+route.method+" "+route.path, func(t *testing.T) {
			adSlotsExpectStatus(t, adSlotsRequest(env.router, route.method, route.path, "", route.body), http.StatusUnauthorized)
		})
	}
	for _, token := range []string{commonUser, admin, root} {
		recorder := adSlotsRequest(env.router, http.MethodGet, "/api/user/ad-slots", token, "")
		require.Equal(t, http.StatusOK, recorder.Code, recorder.Body.String())
	}

	// The public sidebar ads read remains anonymous; the write needs root.
	require.Equal(t, http.StatusOK, adSlotsRequest(env.router, http.MethodGet, "/api/sidebar-ads", "", "").Code)
	require.Equal(t, http.StatusUnauthorized, adSlotsRequest(env.router, http.MethodPut, "/api/sidebar-ads", "", `{}`).Code)
}

func TestAdSlotsFlow(t *testing.T) {
	for _, dialect := range adSlotsTestDialects() {
		t.Run(dialect.name, func(t *testing.T) {
			dsn := os.Getenv(dialect.env)
			if dialect.env != "" && dsn == "" {
				t.Skip("set " + dialect.env + " to run the " + dialect.name + " ad slots flow")
			}
			runAdSlotsFlow(t, dialect, dsn)
		})
	}
}

func runAdSlotsFlow(t *testing.T, dialect adSlotsTestDialect, dsn string) {
	env := setupAdSlotsTestEnv(t, dialect.name, dsn)
	root := env.rootToken
	buyer := env.buyerToken
	other := env.otherToken
	buyerID := env.buyerID
	rootID := env.rootID
	initialQuota := env.buyerQuota
	configureAdSlotsTestRoute(t, env)

	// --- Buyer overview: 6 slots, rentable/price availability, no user data ---
	overviewRecorder := adSlotsRequest(env.router, http.MethodGet, "/api/user/ad-slots", buyer, "")
	overview := adSlotsDecodeSuccess[model.AdSlotOverview](t, overviewRecorder)
	assert.NotContains(t, overviewRecorder.Body.String(), "ad-buyer")
	assert.NotContains(t, overviewRecorder.Body.String(), "ad-other")
	require.Len(t, overview.Slots, 6)
	assert.Equal(t, model.AdSlotSaleConfig{
		Enabled:               true,
		ImagePriceMicroPerDay: 2_000_000,
		TextPriceMicroPerDay:  1_000_000,
		MinDays:               1,
		MaxDays:               10,
	}, overview.Sale)
	image1 := adSlotsFindSlot(t, overview.Slots, "image_1")
	assert.Equal(t, "image", image1.Kind)
	assert.True(t, image1.Rentable)
	assert.True(t, image1.Available)
	assert.Empty(t, image1.Reason)
	assert.Equal(t, int64(2_000_000), image1.PricePerDayMicro)
	assert.Nil(t, image1.ActiveOrder)
	assert.Nil(t, image1.PendingOrder)
	image2 := adSlotsFindSlot(t, overview.Slots, "image_2")
	assert.False(t, image2.Rentable)
	assert.False(t, image2.Available)
	assert.Equal(t, "not_rentable", image2.Reason)
	text1 := adSlotsFindSlot(t, overview.Slots, "text_1")
	assert.Equal(t, "text", text1.Kind)
	assert.True(t, text1.Available)
	assert.Equal(t, int64(1_000_000), text1.PricePerDayMicro)
	text2 := adSlotsFindSlot(t, overview.Slots, "text_2")
	assert.False(t, text2.Rentable)
	assert.Equal(t, "not_rentable", text2.Reason)

	// --- Value pricing and day bounds ---
	value := adSlotsDecodeSuccess[adSlotValueResponse](
		t, adSlotsRequest(env.router, http.MethodGet, "/api/user/ad-slots/value?days=3", buyer, ""))
	assert.Equal(t, adSlotValueResponse{
		Days:                  3,
		ImagePriceMicroPerDay: 2_000_000,
		TextPriceMicroPerDay:  1_000_000,
		ImageTotalMicro:       6_000_000,
		TextTotalMicro:        3_000_000,
	}, value)
	adSlotsExpectError(t, adSlotsRequest(env.router, http.MethodGet, "/api/user/ad-slots/value?days=11", buyer, ""), http.StatusBadRequest, "days must be between 1 and 10")
	adSlotsExpectError(t, adSlotsRequest(env.router, http.MethodGet, "/api/user/ad-slots/value?days=0", buyer, ""), http.StatusBadRequest, "days must be between 1 and 10")
	adSlotsExpectError(t, adSlotsRequest(env.router, http.MethodGet, "/api/user/ad-slots/value?days=abc", buyer, ""), http.StatusBadRequest, "Invalid days parameter")

	// --- Invalid order payloads: no charge and no order row ---
	over60 := strings.Repeat("广", 61)
	invalidOrders := []struct {
		name, body, message string
	}{
		{name: "malformed payload", body: `{`, message: "Invalid ad order payload"},
		{name: "null payload", body: `null`, message: "Invalid ad order payload"},
		{name: "invalid slot", body: `{"slot_key":"image_9","days":1}`, message: "Invalid ad slot"},
		{name: "not rentable", body: `{"slot_key":"image_2","days":1,"image_url":"https://cdn.example.com/a.png","target_url":"https://example.com"}`, message: "Ad slot is not rentable"},
		{name: "days below min", body: `{"slot_key":"image_1","days":0,"image_url":"https://cdn.example.com/a.png","target_url":"https://example.com"}`, message: "days must be between 1 and 10"},
		{name: "days above max", body: `{"slot_key":"image_1","days":11,"image_url":"https://cdn.example.com/a.png","target_url":"https://example.com"}`, message: "days must be between 1 and 10"},
		{name: "image missing image", body: `{"slot_key":"image_1","days":1,"target_url":"/t"}`, message: "image_url is required for image ad slots"},
		{name: "image unsafe image", body: `{"slot_key":"image_1","days":1,"image_url":"javascript:alert(1)","target_url":"/t"}`, message: "image_url must be an http(s) URL or a site-relative path"},
		{name: "image with text", body: `{"slot_key":"image_1","days":1,"image_url":"/a.png","target_url":"/t","text":"hi"}`, message: "text is only allowed for text ad slots"},
		{name: "image missing target", body: `{"slot_key":"image_1","days":1,"image_url":"/a.png"}`, message: "target_url is required"},
		{name: "image unsafe target", body: `{"slot_key":"image_1","days":1,"image_url":"/a.png","target_url":"javascript:alert(1)"}`, message: "target_url must be an http(s) URL or a site-relative path"},
		{name: "text empty", body: `{"slot_key":"text_1","days":1,"target_url":"/t"}`, message: "text is required for text ad slots"},
		{name: "text too long", body: fmt.Sprintf(`{"slot_key":"text_1","days":1,"text":"%s","target_url":"/t"}`, over60), message: "text must not exceed 60 characters"},
		{name: "text unsafe target", body: `{"slot_key":"text_1","days":1,"text":"hello","target_url":"data:text/html,hi"}`, message: "target_url must be an http(s) URL or a site-relative path"},
		{name: "text with image", body: `{"slot_key":"text_1","days":1,"image_url":"/a.png","text":"hello","target_url":"/t"}`, message: "image_url is only allowed for image ad slots"},
	}
	for _, tc := range invalidOrders {
		t.Run("invalid order "+tc.name, func(t *testing.T) {
			adSlotsExpectError(t, adSlotsRequest(env.router, http.MethodPost, "/api/user/ad-slots/orders", buyer, tc.body), http.StatusBadRequest, tc.message)
		})
	}
	assert.Equal(t, initialQuota, adSlotsUserQuota(t, buyerID), "invalid orders must not reserve quota")
	var allOrders int64
	require.NoError(t, model.DB.Model(&model.AdOrder{}).Count(&allOrders).Error)
	assert.Zero(t, allOrders)

	// --- Create image order: exact wallet debit, pending_review, slot pending ---
	imageOrder := adSlotsDecodeSuccess[model.AdOrder](t, adSlotsRequest(env.router, http.MethodPost, "/api/user/ad-slots/orders", buyer,
		`{"slot_key":"image_1","days":3,"image_url":" https://cdn.example.com/ad1.png ","target_url":" https://example.com/landing1 "}`))
	assert.Equal(t, model.AdOrderStatusPendingReview, imageOrder.Status)
	assert.Equal(t, "image_1", imageOrder.SlotKey)
	assert.Equal(t, model.AdSlotKindImage, imageOrder.Kind)
	assert.Equal(t, 3, imageOrder.Days)
	assert.Equal(t, int64(2_000_000), imageOrder.PricePerDayMicro)
	assert.Equal(t, int64(6_000_000), imageOrder.TotalMicro)
	assert.Equal(t, "https://cdn.example.com/ad1.png", imageOrder.ImageUrl)
	assert.Equal(t, "https://example.com/landing1", imageOrder.TargetUrl)
	assert.Empty(t, imageOrder.Text)
	assert.Equal(t, buyerID, imageOrder.UserId)
	assert.Zero(t, imageOrder.StartsAt)
	assert.Zero(t, imageOrder.ExpiresAt)
	assert.Positive(t, imageOrder.CreatedAt)
	assert.Equal(t, initialQuota-6_000_000, adSlotsUserQuota(t, buyerID))
	assert.EqualValues(t, 1, adSlotsPendingCount(t, "image_1"))
	assert.Equal(t, imageOrder.Id, adSlotsSlotOccupant(t, "image_1"))

	// Pending creative is not public before approval; other slots stay intact.
	publicAds := adSlotsDecodeSuccess[SidebarAds](t, adSlotsRequest(env.router, http.MethodGet, "/api/sidebar-ads", "", ""))
	assert.Equal(t, SidebarAdsImage{}, publicAds.Images[0])
	assert.Equal(t, SidebarAdsImage{Image: "/img/existing2.png", URL: "/existing2"}, publicAds.Images[1])
	assert.Equal(t, SidebarAdsImage{Image: "/img/keep3.png", URL: "https://example.com/keep3"}, publicAds.Images[2])
	assert.Equal(t, SidebarAdsText{Text: "existing text 2", URL: "/existing2"}, publicAds.Texts[1])
	assert.Equal(t, []string{"image_1", "text_1"}, publicAds.Rentable)

	// A different buyer sees the slot pending without the owner's identity.
	otherRecorder := adSlotsRequest(env.router, http.MethodGet, "/api/user/ad-slots", other, "")
	otherOverview := adSlotsDecodeSuccess[model.AdSlotOverview](t, otherRecorder)
	assert.NotContains(t, otherRecorder.Body.String(), "ad-buyer")
	assert.NotContains(t, otherRecorder.Body.String(), `"user_id"`)
	assert.NotContains(t, otherRecorder.Body.String(), `"username"`)
	image1Other := adSlotsFindSlot(t, otherOverview.Slots, "image_1")
	assert.False(t, image1Other.Available)
	assert.Equal(t, "pending", image1Other.Reason)
	require.NotNil(t, image1Other.PendingOrder)
	assert.Equal(t, imageOrder.Id, image1Other.PendingOrder.Id)
	assert.Zero(t, image1Other.PendingOrder.UserId)
	assert.Empty(t, image1Other.PendingOrder.Username)
	assert.Nil(t, image1Other.ActiveOrder)

	// Duplicate slot purchase conflicts before charging.
	adSlotsExpectError(t, adSlotsRequest(env.router, http.MethodPost, "/api/user/ad-slots/orders", buyer,
		`{"slot_key":"image_1","days":1,"image_url":"/img/dup.png","target_url":"/dup"}`), http.StatusConflict, "Ad slot has a pending order")
	assert.Equal(t, initialQuota-6_000_000, adSlotsUserQuota(t, buyerID))

	// Insufficient balance: 402 with an insufficient_balance code and no order.
	insufficient := adSlotsExpectError(t, adSlotsRequest(env.router, http.MethodPost, "/api/user/ad-slots/orders", buyer,
		`{"slot_key":"text_1","days":5,"text":"too expensive","target_url":"/t"}`), http.StatusPaymentRequired, "Insufficient balance")
	assert.Equal(t, "insufficient_balance", insufficient.Code)
	assert.Equal(t, initialQuota-6_000_000, adSlotsUserQuota(t, buyerID))
	assert.EqualValues(t, 0, adSlotsPendingCount(t, "text_1"))

	// --- Text order with exactly 60 runes ---
	exactText := strings.Repeat("文", 60)
	textOrder := adSlotsDecodeSuccess[model.AdOrder](t, adSlotsRequest(env.router, http.MethodPost, "/api/user/ad-slots/orders", buyer,
		fmt.Sprintf(`{"slot_key":"text_1","days":1,"text":"%s","target_url":"/landing-text"}`, exactText)))
	assert.Equal(t, model.AdOrderStatusPendingReview, textOrder.Status)
	assert.Equal(t, model.AdSlotKindText, textOrder.Kind)
	assert.Equal(t, int64(1_000_000), textOrder.TotalMicro)
	assert.Equal(t, exactText, textOrder.Text)
	assert.Equal(t, "/landing-text", textOrder.TargetUrl)
	assert.Empty(t, textOrder.ImageUrl)
	assert.Equal(t, initialQuota-7_000_000, adSlotsUserQuota(t, buyerID))

	// --- Materials editing: ownership, pending-only, strict creative rules ---
	adSlotsExpectError(t, adSlotsRequest(env.router, http.MethodPut, fmt.Sprintf("/api/user/ad-slots/orders/%d/materials", imageOrder.Id), other,
		`{"image_url":"/x.png","target_url":"/x"}`), http.StatusNotFound, "Ad order not found")
	adSlotsExpectError(t, adSlotsRequest(env.router, http.MethodPut, fmt.Sprintf("/api/user/ad-slots/orders/%d/materials", imageOrder.Id), buyer,
		`{"image_url":"/x.png","target_url":"javascript:alert(1)"}`), http.StatusBadRequest, "target_url must be an http(s) URL or a site-relative path")
	adSlotsExpectError(t, adSlotsRequest(env.router, http.MethodPut, fmt.Sprintf("/api/user/ad-slots/orders/%d/materials", imageOrder.Id), buyer,
		`{"image_url":"/x.png","text":"not for image","target_url":"/x"}`), http.StatusBadRequest, "text is only allowed for text ad slots")
	adSlotsExpectError(t, adSlotsRequest(env.router, http.MethodPut, fmt.Sprintf("/api/user/ad-slots/orders/%d/materials", textOrder.Id), buyer,
		`{"image_url":"/x.png","text":"hello","target_url":"/x"}`), http.StatusBadRequest, "image_url is only allowed for image ad slots")
	adSlotsExpectError(t, adSlotsRequest(env.router, http.MethodPut, "/api/user/ad-slots/orders/abc/materials", buyer,
		`{"image_url":"/x.png","target_url":"/x"}`), http.StatusBadRequest, "Invalid ad order ID")
	adSlotsExpectError(t, adSlotsRequest(env.router, http.MethodPut, "/api/user/ad-slots/orders/999999/materials", buyer,
		`{"image_url":"/x.png","target_url":"/x"}`), http.StatusNotFound, "Ad order not found")
	adSlotsExpectError(t, adSlotsRequest(env.router, http.MethodPut, fmt.Sprintf("/api/user/ad-slots/orders/%d/materials", imageOrder.Id), buyer,
		`{`), http.StatusBadRequest, "Invalid ad order materials payload")

	edited := adSlotsDecodeSuccess[model.AdOrder](t, adSlotsRequest(env.router, http.MethodPut,
		fmt.Sprintf("/api/user/ad-slots/orders/%d/materials", imageOrder.Id), buyer,
		`{"image_url":"https://cdn.example.com/ad1b.png","target_url":"https://example.com/landing1b"}`))
	assert.Equal(t, model.AdOrderStatusPendingReview, edited.Status)
	assert.Equal(t, "https://cdn.example.com/ad1b.png", edited.ImageUrl)
	assert.Equal(t, "https://example.com/landing1b", edited.TargetUrl)
	assert.Empty(t, edited.Text)
	assert.Equal(t, imageOrder.TotalMicro, edited.TotalMicro)

	// Metrics require an active order; pending orders are rejected.
	adSlotsExpectError(t, adSlotsRequest(env.router, http.MethodPost, "/api/user/ad-slots/metrics", buyer,
		fmt.Sprintf(`{"order_id":%d,"impressions":1}`, imageOrder.Id)), http.StatusConflict, "Only active ad orders accept metrics")

	// --- Approve: atomic order + sidebar_ads publication ---
	beforeApprove := common.GetTimestamp()
	approved := adSlotsDecodeSuccess[model.AdOrder](t, adSlotsRequest(env.router, http.MethodPost,
		fmt.Sprintf("/api/admin/ad-slots/orders/%d/approve", imageOrder.Id), root, ""))
	afterApprove := common.GetTimestamp()
	assert.Equal(t, model.AdOrderStatusActive, approved.Status)
	assert.Equal(t, rootID, approved.ReviewedBy)
	assert.GreaterOrEqual(t, approved.StartsAt, beforeApprove)
	assert.LessOrEqual(t, approved.StartsAt, afterApprove)
	assert.Equal(t, approved.StartsAt+3*86400, approved.ExpiresAt)
	assert.Equal(t, approved.StartsAt, approved.ReviewedAt)
	assert.Empty(t, approved.RejectReason)
	assert.Equal(t, imageOrder.Id, adSlotsSlotOccupant(t, "image_1"))
	adSlotsExpectError(t, adSlotsRequest(env.router, http.MethodPost, fmt.Sprintf("/api/admin/ad-slots/orders/%d/approve", imageOrder.Id), root, ""),
		http.StatusConflict, "Only pending review ad orders can be approved")

	storedAds := adSlotsStoredSidebarAds(t)
	assert.Equal(t, SidebarAdsImage{Image: "https://cdn.example.com/ad1b.png", URL: "https://example.com/landing1b"}, storedAds.Images[0])
	assert.Equal(t, SidebarAdsImage{Image: "/img/existing2.png", URL: "/existing2"}, storedAds.Images[1])
	assert.Equal(t, SidebarAdsImage{Image: "/img/keep3.png", URL: "https://example.com/keep3"}, storedAds.Images[2])
	assert.Equal(t, SidebarAdsText{}, storedAds.Texts[0])
	assert.Equal(t, SidebarAdsText{Text: "existing text 2", URL: "/existing2"}, storedAds.Texts[1])
	assert.Equal(t, SidebarAdsText{Text: "existing text 3", URL: "/existing3"}, storedAds.Texts[2])
	assert.Equal(t, []string{"image_1", "text_1"}, storedAds.Rentable)
	assert.Equal(t, approved.ExpiresAt, storedAds.ManualExpires["image_1"])
	assert.Len(t, storedAds.ManualExpires, 1)

	publicAds = adSlotsDecodeSuccess[SidebarAds](t, adSlotsRequest(env.router, http.MethodGet, "/api/sidebar-ads", "", ""))
	assert.Equal(t, SidebarAdsImage{Image: "https://cdn.example.com/ad1b.png", URL: "https://example.com/landing1b"}, publicAds.Images[0])
	assert.Equal(t, approved.ExpiresAt, publicAds.ManualExpires["image_1"])
	assert.Equal(t, SidebarAdsImage{Image: "/img/existing2.png", URL: "/existing2"}, publicAds.Images[1])
	assert.Equal(t, SidebarAdsImage{Image: "/img/keep3.png", URL: "https://example.com/keep3"}, publicAds.Images[2])

	// --- Operator status reflects active/pending slots with owner info ---
	status := adSlotsDecodeSuccess[adSlotAdminStatusResponse](
		t, adSlotsRequest(env.router, http.MethodGet, "/api/admin/ad-slots/status?days=14", root, ""))
	require.NotNil(t, status.Stats)
	assert.Equal(t, 14, status.Stats.Days)
	assert.EqualValues(t, 2, status.Stats.NewOrders)
	assert.EqualValues(t, 1, status.Stats.ActiveOrders)
	assert.EqualValues(t, 1, status.Stats.PendingOrders)
	assert.EqualValues(t, 6_000_000, status.Stats.IncomeTotalMicro)
	assert.EqualValues(t, 0, status.Stats.Impressions)
	assert.EqualValues(t, 0, status.Stats.Clicks)
	image1Admin := adSlotsFindSlot(t, status.Slots, "image_1")
	assert.False(t, image1Admin.Available)
	assert.Equal(t, "occupied", image1Admin.Reason)
	require.NotNil(t, image1Admin.ActiveOrder)
	assert.Equal(t, imageOrder.Id, image1Admin.ActiveOrder.Id)
	assert.Equal(t, buyerID, image1Admin.ActiveOrder.UserId)
	assert.Equal(t, "ad-buyer", image1Admin.ActiveOrder.Username)
	assert.Nil(t, image1Admin.PendingOrder)
	text1Admin := adSlotsFindSlot(t, status.Slots, "text_1")
	assert.False(t, text1Admin.Available)
	assert.Equal(t, "pending", text1Admin.Reason)
	require.NotNil(t, text1Admin.PendingOrder)
	assert.Equal(t, textOrder.Id, text1Admin.PendingOrder.Id)
	assert.Equal(t, buyerID, text1Admin.PendingOrder.UserId)
	assert.Equal(t, "ad-buyer", text1Admin.PendingOrder.Username)
	for _, raw := range []string{"days=0", "days=abc", "days=366"} {
		adSlotsExpectError(t, adSlotsRequest(env.router, http.MethodGet, "/api/admin/ad-slots/status?"+raw, root, ""),
			http.StatusBadRequest, "days must be between 1 and 365")
	}

	// --- Metrics: ownership, accumulation, bounds and inactivity ---
	adSlotsExpectError(t, adSlotsRequest(env.router, http.MethodPost, "/api/user/ad-slots/metrics", other,
		fmt.Sprintf(`{"order_id":%d,"impressions":1}`, imageOrder.Id)), http.StatusNotFound, "Ad order not found")
	metric := adSlotsDecodeSuccess[model.AdOrderMetric](t, adSlotsRequest(env.router, http.MethodPost, "/api/user/ad-slots/metrics", buyer,
		fmt.Sprintf(`{"order_id":%d,"impressions":10,"clicks":2}`, imageOrder.Id)))
	assert.Equal(t, imageOrder.Id, metric.OrderId)
	assert.EqualValues(t, 10, metric.Impressions)
	assert.EqualValues(t, 2, metric.Clicks)
	metric = adSlotsDecodeSuccess[model.AdOrderMetric](t, adSlotsRequest(env.router, http.MethodPost, "/api/user/ad-slots/metrics", buyer,
		fmt.Sprintf(`{"order_id":%d,"impressions":5}`, imageOrder.Id)))
	assert.EqualValues(t, 15, metric.Impressions)
	assert.EqualValues(t, 2, metric.Clicks)
	metric = adSlotsDecodeSuccess[model.AdOrderMetric](t, adSlotsRequest(env.router, http.MethodPost, "/api/user/ad-slots/metrics", buyer,
		fmt.Sprintf(`{"order_id":%d,"clicks":3}`, imageOrder.Id)))
	assert.EqualValues(t, 15, metric.Impressions)
	assert.EqualValues(t, 5, metric.Clicks)
	adSlotsExpectError(t, adSlotsRequest(env.router, http.MethodPost, "/api/user/ad-slots/metrics", buyer,
		fmt.Sprintf(`{"order_id":%d,"impressions":-1}`, imageOrder.Id)), http.StatusBadRequest, "impressions must not be negative")
	adSlotsExpectError(t, adSlotsRequest(env.router, http.MethodPost, "/api/user/ad-slots/metrics", buyer,
		fmt.Sprintf(`{"order_id":%d,"clicks":-1}`, imageOrder.Id)), http.StatusBadRequest, "clicks must not be negative")
	adSlotsExpectError(t, adSlotsRequest(env.router, http.MethodPost, "/api/user/ad-slots/metrics", buyer,
		fmt.Sprintf(`{"order_id":%d,"impressions":1000001}`, imageOrder.Id)), http.StatusBadRequest, "impressions must not exceed 1000000")
	adSlotsExpectError(t, adSlotsRequest(env.router, http.MethodPost, "/api/user/ad-slots/metrics", buyer,
		fmt.Sprintf(`{"order_id":%d,"clicks":1000001}`, imageOrder.Id)), http.StatusBadRequest, "clicks must not exceed 1000000")
	adSlotsExpectError(t, adSlotsRequest(env.router, http.MethodPost, "/api/user/ad-slots/metrics", buyer,
		fmt.Sprintf(`{"order_id":%d}`, imageOrder.Id)), http.StatusBadRequest, "impressions and clicks cannot both be zero")
	adSlotsExpectError(t, adSlotsRequest(env.router, http.MethodPost, "/api/user/ad-slots/metrics", buyer,
		`{"order_id":0,"impressions":1}`), http.StatusBadRequest, "Invalid ad order ID")
	adSlotsExpectError(t, adSlotsRequest(env.router, http.MethodPost, "/api/user/ad-slots/metrics", buyer, `{`), http.StatusBadRequest, "Invalid metrics payload")
	adSlotsExpectError(t, adSlotsRequest(env.router, http.MethodPost, "/api/user/ad-slots/metrics", buyer,
		fmt.Sprintf(`{"order_id":%d,"impressions":1}`, textOrder.Id)), http.StatusConflict, "Only active ad orders accept metrics")
	adSlotsExpectError(t, adSlotsRequest(env.router, http.MethodPost, "/api/user/ad-slots/metrics", buyer,
		`{"order_id":999999,"impressions":1}`), http.StatusNotFound, "Ad order not found")

	// Active orders cannot be cancelled.
	adSlotsExpectError(t, adSlotsRequest(env.router, http.MethodPost, fmt.Sprintf("/api/user/ad-slots/orders/%d/cancel", imageOrder.Id), buyer, ""),
		http.StatusConflict, "Only pending review ad orders can be cancelled")
	assert.Equal(t, initialQuota-7_000_000, adSlotsUserQuota(t, buyerID))

	// --- Reject pending text order: once-only refund and slot release ---
	adSlotsExpectError(t, adSlotsRequest(env.router, http.MethodPost, fmt.Sprintf("/api/admin/ad-slots/orders/%d/reject", textOrder.Id), root,
		fmt.Sprintf(`{"note":"%s"}`, strings.Repeat("长", 501))), http.StatusBadRequest, "Reject reason must not exceed 500 characters")
	adSlotsExpectError(t, adSlotsRequest(env.router, http.MethodPost, fmt.Sprintf("/api/admin/ad-slots/orders/%d/reject", textOrder.Id), root, `{`),
		http.StatusBadRequest, "Invalid ad order rejection payload")
	rejected := adSlotsDecodeSuccess[model.AdOrder](t, adSlotsRequest(env.router, http.MethodPost,
		fmt.Sprintf("/api/admin/ad-slots/orders/%d/reject", textOrder.Id), root, `{"note":"  素材不合规  "}`))
	assert.Equal(t, model.AdOrderStatusRejected, rejected.Status)
	assert.Equal(t, "素材不合规", rejected.RejectReason)
	assert.Equal(t, rootID, rejected.ReviewedBy)
	assert.Positive(t, rejected.ReviewedAt)
	assert.Zero(t, rejected.StartsAt)
	assert.Zero(t, rejected.ExpiresAt)
	assert.Equal(t, initialQuota-6_000_000, adSlotsUserQuota(t, buyerID), "rejected order refunds exactly once")
	assert.Zero(t, adSlotsSlotOccupant(t, "text_1"))
	adSlotsExpectError(t, adSlotsRequest(env.router, http.MethodPost, fmt.Sprintf("/api/admin/ad-slots/orders/%d/reject", textOrder.Id), root, `{}`),
		http.StatusConflict, "Only pending review ad orders can be rejected")
	adSlotsExpectError(t, adSlotsRequest(env.router, http.MethodPost, fmt.Sprintf("/api/user/ad-slots/orders/%d/cancel", textOrder.Id), buyer, ""),
		http.StatusConflict, "Only pending review ad orders can be cancelled")
	assert.Equal(t, initialQuota-6_000_000, adSlotsUserQuota(t, buyerID), "rejected order must not refund twice")
	overview = adSlotsDecodeSuccess[model.AdSlotOverview](t, adSlotsRequest(env.router, http.MethodGet, "/api/user/ad-slots", buyer, ""))
	text1 = adSlotsFindSlot(t, overview.Slots, "text_1")
	assert.True(t, text1.Available)
	assert.Empty(t, text1.Reason)

	// --- Cancel pending text order: ownership, refund once, slot release ---
	secondText := adSlotsDecodeSuccess[model.AdOrder](t, adSlotsRequest(env.router, http.MethodPost, "/api/user/ad-slots/orders", buyer,
		`{"slot_key":"text_1","days":1,"text":"second text","target_url":"/second"}`))
	assert.Equal(t, initialQuota-7_000_000, adSlotsUserQuota(t, buyerID))
	adSlotsExpectError(t, adSlotsRequest(env.router, http.MethodPost, fmt.Sprintf("/api/user/ad-slots/orders/%d/cancel", secondText.Id), other, ""),
		http.StatusNotFound, "Ad order not found")
	cancelled := adSlotsDecodeSuccess[model.AdOrder](t, adSlotsRequest(env.router, http.MethodPost,
		fmt.Sprintf("/api/user/ad-slots/orders/%d/cancel", secondText.Id), buyer, ""))
	assert.Equal(t, model.AdOrderStatusCancelled, cancelled.Status)
	assert.Empty(t, cancelled.RejectReason)
	assert.Equal(t, initialQuota-6_000_000, adSlotsUserQuota(t, buyerID), "cancelled order refunds exactly once")
	assert.Zero(t, adSlotsSlotOccupant(t, "text_1"))
	adSlotsExpectError(t, adSlotsRequest(env.router, http.MethodPost, fmt.Sprintf("/api/user/ad-slots/orders/%d/cancel", secondText.Id), buyer, ""),
		http.StatusConflict, "Only pending review ad orders can be cancelled")
	adSlotsExpectError(t, adSlotsRequest(env.router, http.MethodPost, fmt.Sprintf("/api/admin/ad-slots/orders/%d/reject", secondText.Id), root, `{}`),
		http.StatusConflict, "Only pending review ad orders can be rejected")
	assert.Equal(t, initialQuota-6_000_000, adSlotsUserQuota(t, buyerID), "cancel/reject races must not refund twice")

	// --- Buyer order history: own orders only, pagination, status filter ---
	page1 := adSlotsDecodeSuccess[adSlotsTestPage[model.AdOrder]](t, adSlotsRequest(env.router, http.MethodGet, "/api/user/ad-slots/orders?page=1&page_size=2", buyer, ""))
	assert.Equal(t, 1, page1.Page)
	assert.Equal(t, 2, page1.PageSize)
	assert.Equal(t, 3, page1.Total)
	require.Len(t, page1.Items, 2)
	assert.Equal(t, secondText.Id, page1.Items[0].Id, "newest order first")
	assert.Equal(t, textOrder.Id, page1.Items[1].Id)
	page2 := adSlotsDecodeSuccess[adSlotsTestPage[model.AdOrder]](t, adSlotsRequest(env.router, http.MethodGet, "/api/user/ad-slots/orders?page=2&page_size=2", buyer, ""))
	assert.Equal(t, 3, page2.Total)
	require.Len(t, page2.Items, 1)
	assert.Equal(t, imageOrder.Id, page2.Items[0].Id)
	activePage := adSlotsDecodeSuccess[adSlotsTestPage[model.AdOrder]](t, adSlotsRequest(env.router, http.MethodGet, "/api/user/ad-slots/orders?status=active", buyer, ""))
	assert.Equal(t, 1, activePage.Total)
	require.Len(t, activePage.Items, 1)
	assert.Equal(t, imageOrder.Id, activePage.Items[0].Id)
	emptyPage := adSlotsDecodeSuccess[adSlotsTestPage[model.AdOrder]](t, adSlotsRequest(env.router, http.MethodGet, "/api/user/ad-slots/orders?status=pending_review", buyer, ""))
	assert.Equal(t, 0, emptyPage.Total)
	assert.Empty(t, emptyPage.Items)
	adSlotsExpectError(t, adSlotsRequest(env.router, http.MethodGet, "/api/user/ad-slots/orders?status=bogus", buyer, ""), http.StatusBadRequest, "Invalid order status")
	otherPage := adSlotsDecodeSuccess[adSlotsTestPage[model.AdOrder]](t, adSlotsRequest(env.router, http.MethodGet, "/api/user/ad-slots/orders", other, ""))
	assert.Equal(t, 0, otherPage.Total)
	assert.Empty(t, otherPage.Items)
	legacyPage := adSlotsDecodeSuccess[adSlotsTestPage[model.AdOrder]](t, adSlotsRequest(env.router, http.MethodGet, "/api/user/ad-slots/orders?p=1&page_size=10", buyer, ""))
	assert.Equal(t, 3, legacyPage.Total)
	assert.Len(t, legacyPage.Items, 3)

	// --- Lazy expiry: active order past expires_at becomes expired, slot frees ---
	now := common.GetTimestamp()
	past := now - 1
	require.NoError(t, model.DB.Model(&model.AdOrder{}).Where("id = ?", imageOrder.Id).Update("expires_at", past).Error)
	storedAds = adSlotsStoredSidebarAds(t)
	storedAds.ManualExpires["image_1"] = past
	encoded, err := common.Marshal(storedAds)
	require.NoError(t, err)
	require.NoError(t, model.UpdateOption(sidebarAdsOptionKey, string(encoded)))

	overview = adSlotsDecodeSuccess[model.AdSlotOverview](t, adSlotsRequest(env.router, http.MethodGet, "/api/user/ad-slots", buyer, ""))
	image1 = adSlotsFindSlot(t, overview.Slots, "image_1")
	assert.True(t, image1.Rentable)
	assert.True(t, image1.Available, "expired active order must free the slot")
	assert.Empty(t, image1.Reason)
	assert.Nil(t, image1.ActiveOrder)
	assert.Nil(t, image1.PendingOrder)
	expiredOrder := adSlotsReloadOrder(t, imageOrder.Id)
	assert.Equal(t, model.AdOrderStatusExpired, expiredOrder.Status)
	assert.GreaterOrEqual(t, expiredOrder.UpdatedAt, now)
	assert.Zero(t, adSlotsSlotOccupant(t, "image_1"))
	publicAds = adSlotsDecodeSuccess[SidebarAds](t, adSlotsRequest(env.router, http.MethodGet, "/api/sidebar-ads", "", ""))
	assert.Equal(t, SidebarAdsImage{}, publicAds.Images[0], "expired manual_expires hides the slot content")
	assert.NotContains(t, publicAds.ManualExpires, "image_1")
	assert.Equal(t, SidebarAdsImage{}, publicAds.Images[0])
	assert.Equal(t, SidebarAdsImage{Image: "/img/keep3.png", URL: "https://example.com/keep3"}, publicAds.Images[2])
	adSlotsExpectError(t, adSlotsRequest(env.router, http.MethodPost, fmt.Sprintf("/api/user/ad-slots/orders/%d/cancel", imageOrder.Id), buyer, ""),
		http.StatusConflict, "Only pending review ad orders can be cancelled")
	assert.Equal(t, initialQuota-6_000_000, adSlotsUserQuota(t, buyerID), "expiry is not a refund")

	// A new order can take the freed slot.
	newImageOrder := adSlotsDecodeSuccess[model.AdOrder](t, adSlotsRequest(env.router, http.MethodPost, "/api/user/ad-slots/orders", buyer,
		`{"slot_key":"image_1","days":1,"image_url":"/img/new1.png","target_url":"/new1"}`))
	assert.Equal(t, model.AdOrderStatusPendingReview, newImageOrder.Status)
	assert.Equal(t, initialQuota-8_000_000, adSlotsUserQuota(t, buyerID))
	assert.Equal(t, newImageOrder.Id, adSlotsSlotOccupant(t, "image_1"))

	// --- Final operator aggregation and order listing ---
	finalStatus := adSlotsDecodeSuccess[adSlotAdminStatusResponse](
		t, adSlotsRequest(env.router, http.MethodGet, "/api/admin/ad-slots/status?days=14", root, ""))
	require.NotNil(t, finalStatus.Stats)
	assert.EqualValues(t, 4, finalStatus.Stats.NewOrders)
	assert.EqualValues(t, 0, finalStatus.Stats.ActiveOrders)
	assert.EqualValues(t, 1, finalStatus.Stats.PendingOrders)
	assert.EqualValues(t, 6_000_000, finalStatus.Stats.IncomeTotalMicro, "expired paid order counts as income; rejected/cancelled do not")
	assert.EqualValues(t, 15, finalStatus.Stats.Impressions)
	assert.EqualValues(t, 5, finalStatus.Stats.Clicks)
	finalImage1 := adSlotsFindSlot(t, finalStatus.Slots, "image_1")
	assert.Equal(t, "pending", finalImage1.Reason)
	assert.Nil(t, finalImage1.ActiveOrder)
	require.NotNil(t, finalImage1.PendingOrder)
	assert.Equal(t, newImageOrder.Id, finalImage1.PendingOrder.Id)
	assert.Equal(t, buyerID, finalImage1.PendingOrder.UserId)
	assert.Equal(t, "ad-buyer", finalImage1.PendingOrder.Username)
	finalText1 := adSlotsFindSlot(t, finalStatus.Slots, "text_1")
	assert.True(t, finalText1.Available)
	assert.Empty(t, finalText1.Reason)

	adminOrders := adSlotsDecodeSuccess[adSlotsTestPage[model.AdOrderAdminView]](
		t, adSlotsRequest(env.router, http.MethodGet, "/api/admin/ad-slots/orders?page=1&page_size=10", root, ""))
	assert.Equal(t, 1, adminOrders.Page)
	assert.Equal(t, 4, adminOrders.Total)
	require.Len(t, adminOrders.Items, 4)
	assert.Equal(t, newImageOrder.Id, adminOrders.Items[0].Id)
	for _, item := range adminOrders.Items {
		assert.Equal(t, "ad-buyer", item.Username)
		assert.Equal(t, buyerID, item.UserId)
	}
	pendingOrders := adSlotsDecodeSuccess[adSlotsTestPage[model.AdOrderAdminView]](
		t, adSlotsRequest(env.router, http.MethodGet, "/api/admin/ad-slots/orders?status=pending_review", root, ""))
	assert.Equal(t, 1, pendingOrders.Total)
	require.Len(t, pendingOrders.Items, 1)
	assert.Equal(t, newImageOrder.Id, pendingOrders.Items[0].Id)
	expiredOrders := adSlotsDecodeSuccess[adSlotsTestPage[model.AdOrderAdminView]](
		t, adSlotsRequest(env.router, http.MethodGet, "/api/admin/ad-slots/orders?status=expired", root, ""))
	assert.Equal(t, 1, expiredOrders.Total)
	require.Len(t, expiredOrders.Items, 1)
	assert.Equal(t, imageOrder.Id, expiredOrders.Items[0].Id)
	adminPage2 := adSlotsDecodeSuccess[adSlotsTestPage[model.AdOrderAdminView]](
		t, adSlotsRequest(env.router, http.MethodGet, "/api/admin/ad-slots/orders?page=2&page_size=3", root, ""))
	assert.Equal(t, 4, adminPage2.Total)
	require.Len(t, adminPage2.Items, 1)
	assert.Equal(t, imageOrder.Id, adminPage2.Items[0].Id)
	adSlotsExpectError(t, adSlotsRequest(env.router, http.MethodGet, "/api/admin/ad-slots/orders?status=bogus", root, ""), http.StatusBadRequest, "Invalid order status")

	// --- Operator audit: order id and amount recorded, creative never logged ---
	var approveAudit model.AuditLog
	require.NoError(t, model.DB.Where("action = ?", "ad_order.approve").Order("id DESC").First(&approveAudit).Error)
	assert.True(t, approveAudit.Success)
	require.NotNil(t, approveAudit.Other.Op)
	assert.Equal(t, fmt.Sprintf("%d", imageOrder.Id), adSlotsAuditParam(t, approveAudit.Other.Op.Params, "order_id"))
	assert.Equal(t, "6000000", adSlotsAuditParam(t, approveAudit.Other.Op.Params, "total_micro"))
	approveAuditJSON, err := common.Marshal(approveAudit.Other)
	require.NoError(t, err)
	assert.Contains(t, string(approveAuditJSON), "ad_order.approve")
	assert.NotContains(t, string(approveAuditJSON), "ad1b.png")
	assert.NotContains(t, string(approveAuditJSON), "landing1b")

	var rejectAudit model.AuditLog
	require.NoError(t, model.DB.Where("action = ?", "ad_order.reject").Order("id DESC").First(&rejectAudit).Error)
	assert.True(t, rejectAudit.Success)
	require.NotNil(t, rejectAudit.Other.Op)
	assert.Equal(t, fmt.Sprintf("%d", textOrder.Id), adSlotsAuditParam(t, rejectAudit.Other.Op.Params, "order_id"))
	assert.Equal(t, "1000000", adSlotsAuditParam(t, rejectAudit.Other.Op.Params, "total_micro"))
	assert.Equal(t, "true", adSlotsAuditParam(t, rejectAudit.Other.Op.Params, "refunded"))
	rejectAuditJSON, err := common.Marshal(rejectAudit.Other)
	require.NoError(t, err)
	assert.NotContains(t, string(rejectAuditJSON), "素材不合规", "reject note is not copied into audit metadata")
}

func TestAdSlotsConcurrency(t *testing.T) {
	for _, dialect := range adSlotsTestDialects() {
		t.Run(dialect.name, func(t *testing.T) {
			dsn := os.Getenv(dialect.env)
			if dialect.env != "" && dsn == "" {
				t.Skip("set " + dialect.env + " to run the " + dialect.name + " ad slots concurrency checks")
			}
			runAdSlotsConcurrency(t, dialect, dsn)
		})
	}
}

func runAdSlotsConcurrency(t *testing.T, dialect adSlotsTestDialect, dsn string) {
	env := setupAdSlotsTestEnv(t, dialect.name, dsn)
	configureAdSlotsTestRoute(t, env)
	root := env.rootToken
	buyer := env.buyerToken
	other := env.otherToken

	// 1) Two buyers race for the same slot: exactly one pending order and one
	// wallet debit (the loser's reservation, if any, is compensated).
	adSlotsSetQuota(t, env.buyerID, adSlotsTestBuyerQuota)
	adSlotsSetQuota(t, env.otherID, adSlotsTestOtherQuota)
	createBody := `{"slot_key":"image_1","days":1,"image_url":"/img/race.png","target_url":"/race"}`
	recorders := make([]*httptest.ResponseRecorder, 2)
	var wg sync.WaitGroup
	wg.Go(func() {
		recorders[0] = adSlotsRequest(env.router, http.MethodPost, "/api/user/ad-slots/orders", buyer, createBody)
	})
	wg.Go(func() {
		recorders[1] = adSlotsRequest(env.router, http.MethodPost, "/api/user/ad-slots/orders", other, createBody)
	})
	wg.Wait()
	successes := 0
	winnerToken := ""
	for i, recorder := range recorders {
		switch recorder.Code {
		case http.StatusOK:
			successes++
			if i == 0 {
				winnerToken = buyer
			} else {
				winnerToken = other
			}
		case http.StatusConflict:
			// Expected loser shape when the pre-check or claim observed the winner.
		default:
			// SQLite may surface a busy-snapshot error instead of a clean
			// conflict; the accounting invariants below still hold.
			assert.GreaterOrEqual(t, recorder.Code, 500, recorder.Body.String())
		}
	}
	require.Equal(t, 1, successes, "exactly one concurrent same-slot order may succeed")
	var imageOrders int64
	require.NoError(t, model.DB.Model(&model.AdOrder{}).Where("slot_key = ?", "image_1").Count(&imageOrders).Error)
	assert.EqualValues(t, 1, imageOrders)
	assert.EqualValues(t, 1, adSlotsPendingCount(t, "image_1"))
	assert.ElementsMatch(t, []int{adSlotsTestBuyerQuota - 2_000_000, adSlotsTestOtherQuota}, []int{adSlotsUserQuota(t, env.buyerID), adSlotsUserQuota(t, env.otherID)})
	// Free the slot before the next scenario.
	winnerOrder := adSlotsDecodeSuccess[adSlotsTestPage[model.AdOrder]](t, adSlotsRequest(env.router, http.MethodGet, "/api/user/ad-slots/orders?status=pending_review", winnerToken, ""))
	require.Len(t, winnerOrder.Items, 1)
	adSlotsDecodeSuccess[model.AdOrder](t, adSlotsRequest(env.router, http.MethodPost,
		fmt.Sprintf("/api/user/ad-slots/orders/%d/cancel", winnerOrder.Items[0].Id), winnerToken, ""))
	adSlotsSetQuota(t, env.buyerID, adSlotsTestBuyerQuota)
	adSlotsSetQuota(t, env.otherID, adSlotsTestOtherQuota)

	// 2) Two concurrent cancels of one pending order: one refund only.
	pending := adSlotsDecodeSuccess[model.AdOrder](t, adSlotsRequest(env.router, http.MethodPost, "/api/user/ad-slots/orders", buyer,
		`{"slot_key":"image_1","days":1,"image_url":"/img/cancelrace.png","target_url":"/c"}`))
	assert.Equal(t, adSlotsTestBuyerQuota-2_000_000, adSlotsUserQuota(t, env.buyerID))
	recorders = make([]*httptest.ResponseRecorder, 2)
	wg.Go(func() {
		recorders[0] = adSlotsRequest(env.router, http.MethodPost, fmt.Sprintf("/api/user/ad-slots/orders/%d/cancel", pending.Id), buyer, "")
	})
	wg.Go(func() {
		recorders[1] = adSlotsRequest(env.router, http.MethodPost, fmt.Sprintf("/api/user/ad-slots/orders/%d/cancel", pending.Id), buyer, "")
	})
	wg.Wait()
	successes = 0
	for _, recorder := range recorders {
		if recorder.Code == http.StatusOK {
			successes++
		}
	}
	require.Equal(t, 1, successes, "exactly one concurrent cancel may win")
	assert.Equal(t, model.AdOrderStatusCancelled, adSlotsReloadOrder(t, pending.Id).Status)
	assert.Equal(t, adSlotsTestBuyerQuota, adSlotsUserQuota(t, env.buyerID), "double cancel must refund once")
	assert.Zero(t, adSlotsSlotOccupant(t, "image_1"))

	// 3) Cancel vs reject race: one terminal state and one refund.
	pending = adSlotsDecodeSuccess[model.AdOrder](t, adSlotsRequest(env.router, http.MethodPost, "/api/user/ad-slots/orders", buyer,
		`{"slot_key":"image_1","days":1,"image_url":"/img/race2.png","target_url":"/c"}`))
	assert.Equal(t, adSlotsTestBuyerQuota-2_000_000, adSlotsUserQuota(t, env.buyerID))
	recorders = make([]*httptest.ResponseRecorder, 2)
	wg.Go(func() {
		recorders[0] = adSlotsRequest(env.router, http.MethodPost, fmt.Sprintf("/api/user/ad-slots/orders/%d/cancel", pending.Id), buyer, "")
	})
	wg.Go(func() {
		recorders[1] = adSlotsRequest(env.router, http.MethodPost, fmt.Sprintf("/api/admin/ad-slots/orders/%d/reject", pending.Id), root, `{"note":"race"}`)
	})
	wg.Wait()
	successes = 0
	for _, recorder := range recorders {
		if recorder.Code == http.StatusOK {
			successes++
		}
	}
	require.Equal(t, 1, successes, "cancel and reject must not both apply")
	finalPending := adSlotsReloadOrder(t, pending.Id)
	assert.Contains(t, []string{model.AdOrderStatusCancelled, model.AdOrderStatusRejected}, finalPending.Status)
	assert.Equal(t, adSlotsTestBuyerQuota, adSlotsUserQuota(t, env.buyerID), "cancel/reject race must refund once")
	assert.Zero(t, adSlotsSlotOccupant(t, "image_1"))

	// 4) Approve vs cancel race: either active with no refund and published ad,
	// or cancelled with one refund and no published ad.
	pending = adSlotsDecodeSuccess[model.AdOrder](t, adSlotsRequest(env.router, http.MethodPost, "/api/user/ad-slots/orders", buyer,
		`{"slot_key":"image_1","days":1,"image_url":"/img/approvecancel.png","target_url":"/ac"}`))
	assert.Equal(t, adSlotsTestBuyerQuota-2_000_000, adSlotsUserQuota(t, env.buyerID))
	recorders = make([]*httptest.ResponseRecorder, 2)
	wg.Go(func() {
		recorders[0] = adSlotsRequest(env.router, http.MethodPost, fmt.Sprintf("/api/admin/ad-slots/orders/%d/approve", pending.Id), root, "")
	})
	wg.Go(func() {
		recorders[1] = adSlotsRequest(env.router, http.MethodPost, fmt.Sprintf("/api/user/ad-slots/orders/%d/cancel", pending.Id), buyer, "")
	})
	wg.Wait()
	successes = 0
	for _, recorder := range recorders {
		if recorder.Code == http.StatusOK {
			successes++
		}
	}
	require.Equal(t, 1, successes, "approve and cancel must not both apply")
	raced := adSlotsReloadOrder(t, pending.Id)
	stored := adSlotsStoredSidebarAds(t)
	if raced.Status == model.AdOrderStatusActive {
		assert.Equal(t, adSlotsTestBuyerQuota-2_000_000, adSlotsUserQuota(t, env.buyerID), "approved order keeps the payment")
		assert.Equal(t, pending.Id, adSlotsSlotOccupant(t, "image_1"))
		assert.Equal(t, SidebarAdsImage{Image: "/img/approvecancel.png", URL: "/ac"}, stored.Images[0])
		assert.Equal(t, raced.ExpiresAt, stored.ManualExpires["image_1"])
	} else {
		assert.Equal(t, model.AdOrderStatusCancelled, raced.Status)
		assert.Equal(t, adSlotsTestBuyerQuota, adSlotsUserQuota(t, env.buyerID), "cancelled order refunds once")
		assert.Zero(t, adSlotsSlotOccupant(t, "image_1"))
		assert.Equal(t, SidebarAdsImage{}, stored.Images[0], "cancelled order must not publish its creative")
		assert.NotContains(t, stored.ManualExpires, "image_1")
	}

	// 5) Concurrent approvals of two different slots must preserve both
	// creatives in the sidebar_ads option (read-merge-write is serialized).
	adSlotsSetQuota(t, env.buyerID, adSlotsTestBuyerQuota)
	adSlotsSetQuota(t, env.otherID, adSlotsTestOtherQuota)
	// Use the still-free image_2/text_2 slots (image_1 may still be active from
	// the approve-vs-cancel race) with a clean rentable baseline.
	adSlotsDecodeSuccess[SidebarAds](t, adSlotsRequest(env.router, http.MethodPut, "/api/sidebar-ads", root,
		`{"images":[{},{},{}],"texts":[{},{},{}],"manual_expires":{},"rentable":["image_2","text_2"]}`))
	imagePending := adSlotsDecodeSuccess[model.AdOrder](t, adSlotsRequest(env.router, http.MethodPost, "/api/user/ad-slots/orders", buyer,
		`{"slot_key":"image_2","days":1,"image_url":"/img/concurrent1.png","target_url":"/c1"}`))
	textPending := adSlotsDecodeSuccess[model.AdOrder](t, adSlotsRequest(env.router, http.MethodPost, "/api/user/ad-slots/orders", other,
		`{"slot_key":"text_2","days":1,"text":"concurrent text","target_url":"/c2"}`))
	recorders = make([]*httptest.ResponseRecorder, 2)
	wg.Go(func() {
		recorders[0] = adSlotsRequest(env.router, http.MethodPost, fmt.Sprintf("/api/admin/ad-slots/orders/%d/approve", imagePending.Id), root, "")
	})
	wg.Go(func() {
		recorders[1] = adSlotsRequest(env.router, http.MethodPost, fmt.Sprintf("/api/admin/ad-slots/orders/%d/approve", textPending.Id), root, "")
	})
	wg.Wait()
	// A dialect may surface a busy error under SQLite; an operator retry must
	// then succeed and merge into the already committed option value.
	for _, order := range []model.AdOrder{imagePending, textPending} {
		if adSlotsReloadOrder(t, order.Id).Status == model.AdOrderStatusPendingReview {
			recorder := adSlotsRequest(env.router, http.MethodPost, fmt.Sprintf("/api/admin/ad-slots/orders/%d/approve", order.Id), root, "")
			require.Equal(t, http.StatusOK, recorder.Code, recorder.Body.String())
		}
	}
	assert.Equal(t, model.AdOrderStatusActive, adSlotsReloadOrder(t, imagePending.Id).Status)
	assert.Equal(t, model.AdOrderStatusActive, adSlotsReloadOrder(t, textPending.Id).Status)
	stored = adSlotsStoredSidebarAds(t)
	assert.Equal(t, SidebarAdsImage{Image: "/img/concurrent1.png", URL: "/c1"}, stored.Images[1])
	assert.Equal(t, SidebarAdsText{Text: "concurrent text", URL: "/c2"}, stored.Texts[1])
	assert.Equal(t, adSlotsReloadOrder(t, imagePending.Id).ExpiresAt, stored.ManualExpires["image_2"])
	assert.Equal(t, adSlotsReloadOrder(t, textPending.Id).ExpiresAt, stored.ManualExpires["text_2"])
	assert.Equal(t, []string{"image_2", "text_2"}, stored.Rentable)
}

func adSlotsAssertBigInt(t *testing.T, dialect, column, typeName string) {
	t.Helper()
	typeName = strings.ToLower(typeName)
	switch dialect {
	case "sqlite":
		// SQLite's 64-bit integer affinity is reported as INTEGER.
		assert.True(t, typeName == "integer" || strings.Contains(typeName, "bigint"), dialect+": "+column+" must be a 64-bit integer, got "+typeName)
	case "postgres":
		// PostgreSQL reports BIGINT as its internal name int8.
		assert.True(t, typeName == "bigint" || typeName == "int8", dialect+": "+column+" must be a 64-bit integer, got "+typeName)
	default:
		assert.Contains(t, typeName, "bigint", dialect+": "+column+" must be a 64-bit integer")
	}
}

// verifyAdSlotsSchema checks tables, named indexes, NOT NULL columns without
// database defaults, money/counter bigint types and the six fixed slot rows.
func verifyAdSlotsSchema(t *testing.T, db *gorm.DB, dialect string) {
	t.Helper()
	require.True(t, db.Migrator().HasTable(&model.AdOrder{}), dialect+": mp_ad_orders table missing")
	require.True(t, db.Migrator().HasTable(&model.AdOrderMetric{}), dialect+": mp_ad_order_metrics table missing")
	require.True(t, db.Migrator().HasTable(&model.AdSlot{}), dialect+": mp_ad_slots table missing")
	for _, index := range []struct {
		model any
		name  string
	}{
		{&model.AdOrder{}, "idx_ad_orders_user_status"},
		{&model.AdOrder{}, "idx_ad_orders_slot_status"},
		{&model.AdOrder{}, "idx_ad_orders_status_expires"},
		{&model.AdOrderMetric{}, "idx_ad_order_metrics_order_id"},
	} {
		require.True(t, db.Migrator().HasIndex(index.model, index.name), dialect+": index "+index.name+" missing")
	}

	orderColumns, err := db.Migrator().ColumnTypes(&model.AdOrder{})
	require.NoError(t, err)
	orderSeen := map[string]bool{}
	for _, column := range orderColumns {
		name := strings.ToLower(column.Name())
		orderSeen[name] = true
		nullable, ok := column.Nullable()
		require.True(t, ok, dialect+": cannot inspect mp_ad_orders."+name+" nullability")
		if name != "id" {
			// SQLite reports implicit rowid primary keys as nullable.
			assert.False(t, nullable, dialect+": mp_ad_orders."+name+" must be NOT NULL")
		}
		_, hasDefault := column.DefaultValue()
		assert.False(t, hasDefault, dialect+": mp_ad_orders."+name+" must not carry a database default")
		switch name {
		case "price_per_day_micro", "total_micro", "starts_at", "expires_at", "reviewed_at", "created_at", "updated_at":
			adSlotsAssertBigInt(t, dialect, name, column.DatabaseTypeName())
		case "image_url", "target_url", "text", "reject_reason":
			typeName := strings.ToLower(column.DatabaseTypeName())
			assert.True(t, strings.Contains(typeName, "text") || strings.Contains(typeName, "varchar"), dialect+": mp_ad_orders."+name+" must be a text/varchar column, got "+typeName)
		}
	}
	for _, name := range []string{
		"id", "user_id", "slot_key", "kind", "days", "price_per_day_micro", "total_micro", "status",
		"image_url", "target_url", "text", "reject_reason", "starts_at", "expires_at", "reviewed_by",
		"reviewed_at", "created_at", "updated_at",
	} {
		assert.True(t, orderSeen[name], dialect+": missing mp_ad_orders."+name)
	}

	metricColumns, err := db.Migrator().ColumnTypes(&model.AdOrderMetric{})
	require.NoError(t, err)
	metricSeen := map[string]bool{}
	for _, column := range metricColumns {
		name := strings.ToLower(column.Name())
		metricSeen[name] = true
		nullable, ok := column.Nullable()
		require.True(t, ok, dialect+": cannot inspect mp_ad_order_metrics."+name+" nullability")
		if name != "id" {
			// SQLite reports implicit rowid primary keys as nullable.
			assert.False(t, nullable, dialect+": mp_ad_order_metrics."+name+" must be NOT NULL")
		}
		_, hasDefault := column.DefaultValue()
		assert.False(t, hasDefault, dialect+": mp_ad_order_metrics."+name+" must not carry a database default")
		if name == "impressions" || name == "clicks" {
			adSlotsAssertBigInt(t, dialect, name, column.DatabaseTypeName())
		}
	}
	for _, name := range []string{"id", "order_id", "impressions", "clicks", "updated_at"} {
		assert.True(t, metricSeen[name], dialect+": missing mp_ad_order_metrics."+name)
	}

	slotColumns, err := db.Migrator().ColumnTypes(&model.AdSlot{})
	require.NoError(t, err)
	slotSeen := map[string]bool{}
	for _, column := range slotColumns {
		name := strings.ToLower(column.Name())
		slotSeen[name] = true
		nullable, ok := column.Nullable()
		require.True(t, ok, dialect+": cannot inspect mp_ad_slots."+name+" nullability")
		if name != "slot_key" {
			// SQLite reports the string primary key as nullable in PRAGMA.
			assert.False(t, nullable, dialect+": mp_ad_slots."+name+" must be NOT NULL")
		}
		_, hasDefault := column.DefaultValue()
		assert.False(t, hasDefault, dialect+": mp_ad_slots."+name+" must not carry a database default")
	}
	for _, name := range []string{"slot_key", "occupied_order_id", "updated_at"} {
		assert.True(t, slotSeen[name], dialect+": missing mp_ad_slots."+name)
	}

	var slotKeys []string
	require.NoError(t, db.Model(&model.AdSlot{}).Order("slot_key").Pluck("slot_key", &slotKeys).Error)
	assert.Equal(t, []string{"image_1", "image_2", "image_3", "text_1", "text_2", "text_3"}, slotKeys)
}

// TestAdSlotsMigrationMatrix runs the real startup migration (InitDB) against
// SQLite, MySQL and PostgreSQL, both on a fresh database and on a representative
// released schema with existing data. Set TEST_MYSQL_DSN / TEST_POSTGRES_DSN to
// run the external dialects.
func TestAdSlotsMigrationMatrix(t *testing.T) {
	for _, dialect := range adSlotsTestDialects() {
		for _, upgrade := range []bool{false, true} {
			t.Run(fmt.Sprintf("%s/upgrade=%v", dialect.name, upgrade), func(t *testing.T) {
				dsn := os.Getenv(dialect.env)
				if dialect.env != "" && dsn == "" {
					t.Skip("set " + dialect.env + " to run the " + dialect.name + " ad slots migration matrix")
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
				common.SessionSecret = "ad-slots-migration-secret"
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
					// table with a row that must survive the new migration.
					require.NoError(t, db.AutoMigrate(&releasedAuditUser{}))
					released := &releasedAuditUser{
						Username: "released-owner", Password: "placeholder", AffCode: "released-aff", Quota: 1234, AuthVersion: 1,
					}
					require.NoError(t, db.Create(released).Error)
					releasedID = released.Id
				}

				// First startup: fresh install or upgrade creates the ad slot
				// tables, indexes and the six fixed slot rows.
				require.NoError(t, model.InitDB())
				if initial, err := db.DB(); err == nil {
					require.NoError(t, initial.Close())
				}
				verifyAdSlotsSchema(t, model.DB, dialect.name)
				if upgrade {
					var releasedRow model.User
					require.NoError(t, model.DB.First(&releasedRow, releasedID).Error)
					assert.Equal(t, "released-owner", releasedRow.Username)
					assert.Equal(t, 1234, releasedRow.Quota)
				}

				sale, err := model.SaveAdSlotSaleConfig(model.AdSlotSaleConfig{
					Enabled:               true,
					ImagePriceMicroPerDay: 2_000_000,
					TextPriceMicroPerDay:  1_000_000,
					MinDays:               1,
					MaxDays:               10,
				})
				require.NoError(t, err)
				assert.True(t, sale.Enabled)
				require.NoError(t, model.UpdateOption(sidebarAdsOptionKey,
					`{"images":[{},{},{"image":"/img/keep3.png","url":"https://example.com/keep3"}],"texts":[{},{},{}],"manual_expires":{},"rentable":["image_1","text_1"]}`))

				buyer := &model.User{
					Username: "migration-buyer", Password: "placeholder", Role: common.RoleCommonUser,
					Status: common.UserStatusEnabled, Group: "default", AffCode: "migration-buyer-aff", AuthVersion: 1, Quota: 9_000_000,
				}
				require.NoError(t, model.DB.Create(buyer).Error)
				operator := &model.User{
					Username: "migration-operator", Password: "placeholder", Role: common.RoleRootUser,
					Status: common.UserStatusEnabled, Group: "default", AffCode: "migration-operator-aff", AuthVersion: 1,
				}
				require.NoError(t, model.DB.Create(operator).Error)

				order1, err := model.PurchaseAdOrder(buyer.Id, "image_1", 2, model.AdOrderMaterials{
					ImageUrl: "https://cdn.example.com/mig1.png", TargetUrl: "https://example.com/mig1",
				})
				require.NoError(t, err)
				assert.Equal(t, model.AdOrderStatusPendingReview, order1.Status)
				assert.Equal(t, int64(4_000_000), order1.TotalMicro)
				assert.Equal(t, 5_000_000, adSlotsUserQuota(t, buyer.Id))
				approved, err := model.ApproveAdOrder(order1.Id, operator.Id, sidebarAdsOptionKey, mergeSidebarAdsForAdOrder)
				require.NoError(t, err)
				assert.Equal(t, model.AdOrderStatusActive, approved.Status)
				assert.Equal(t, approved.StartsAt+2*86400, approved.ExpiresAt)
				stored := adSlotsStoredSidebarAds(t)
				assert.Equal(t, SidebarAdsImage{Image: "https://cdn.example.com/mig1.png", URL: "https://example.com/mig1"}, stored.Images[0])
				assert.Equal(t, SidebarAdsImage{Image: "/img/keep3.png", URL: "https://example.com/keep3"}, stored.Images[2])
				assert.Equal(t, approved.ExpiresAt, stored.ManualExpires["image_1"])
				assert.Equal(t, []string{"image_1", "text_1"}, stored.Rentable)
				metric, err := model.RecordAdOrderMetrics(buyer.Id, order1.Id, 7, 3)
				require.NoError(t, err)
				assert.EqualValues(t, 7, metric.Impressions)
				assert.EqualValues(t, 3, metric.Clicks)

				order2, err := model.PurchaseAdOrder(buyer.Id, "text_1", 1, model.AdOrderMaterials{Text: "migration text", TargetUrl: "/mig2"})
				require.NoError(t, err)
				assert.Equal(t, 4_000_000, adSlotsUserQuota(t, buyer.Id))
				rejected, err := model.RejectAdOrder(order2.Id, operator.Id, "migration reject")
				require.NoError(t, err)
				assert.Equal(t, model.AdOrderStatusRejected, rejected.Status)
				assert.Equal(t, 5_000_000, adSlotsUserQuota(t, buyer.Id))

				order3, err := model.PurchaseAdOrder(buyer.Id, "text_1", 2, model.AdOrderMaterials{Text: "kept pending", TargetUrl: "/mig3"})
				require.NoError(t, err)
				assert.Equal(t, 3_000_000, adSlotsUserQuota(t, buyer.Id))

				// Second startup: migration must be idempotent and keep data,
				// indexes, unique constraints and the six slot rows.
				firstSQL, err := model.DB.DB()
				require.NoError(t, err)
				require.NoError(t, firstSQL.Close())
				require.NoError(t, model.InitDB())
				verifyAdSlotsSchema(t, model.DB, dialect.name)
				if upgrade {
					var releasedRow model.User
					require.NoError(t, model.DB.First(&releasedRow, releasedID).Error)
					assert.Equal(t, "released-owner", releasedRow.Username)
				}

				reloaded := adSlotsReloadOrder(t, order1.Id)
				assert.Equal(t, model.AdOrderStatusActive, reloaded.Status)
				assert.Equal(t, "https://cdn.example.com/mig1.png", reloaded.ImageUrl)
				assert.Equal(t, approved.ExpiresAt, reloaded.ExpiresAt)
				assert.Equal(t, operator.Id, reloaded.ReviewedBy)
				assert.Equal(t, approved.ReviewedAt, reloaded.ReviewedAt)
				assert.Equal(t, model.AdOrderStatusRejected, adSlotsReloadOrder(t, order2.Id).Status)
				assert.Equal(t, "migration reject", adSlotsReloadOrder(t, order2.Id).RejectReason)
				assert.Equal(t, model.AdOrderStatusPendingReview, adSlotsReloadOrder(t, order3.Id).Status)
				var keptMetric model.AdOrderMetric
				require.NoError(t, model.DB.Where("order_id = ?", order1.Id).First(&keptMetric).Error)
				assert.EqualValues(t, 7, keptMetric.Impressions)
				assert.EqualValues(t, 3, keptMetric.Clicks)

				var saleOption model.Option
				require.NoError(t, model.DB.Where(&model.Option{Key: model.AdSlotSaleOptionKey}).First(&saleOption).Error)
				var savedSale model.AdSlotSaleConfig
				require.NoError(t, common.UnmarshalJsonStr(saleOption.Value, &savedSale))
				assert.Equal(t, sale, savedSale)
				var adsOption model.Option
				require.NoError(t, model.DB.Where(&model.Option{Key: sidebarAdsOptionKey}).First(&adsOption).Error)
				var savedAds SidebarAds
				require.NoError(t, common.UnmarshalJsonStr(adsOption.Value, &savedAds))
				assert.Equal(t, approved.ExpiresAt, savedAds.ManualExpires["image_1"])
				assert.Equal(t, SidebarAdsImage{Image: "https://cdn.example.com/mig1.png", URL: "https://example.com/mig1"}, savedAds.Images[0])

				// Unique constraints survived the re-migration.
				require.Error(t, model.DB.Create(&model.AdOrderMetric{OrderId: order1.Id, Impressions: 1, UpdatedAt: common.GetTimestamp()}).Error,
					dialect.name+": mp_ad_order_metrics.order_id must stay unique")
				require.Error(t, model.DB.Create(&model.AdSlot{SlotKey: "image_1", UpdatedAt: common.GetTimestamp()}).Error,
					dialect.name+": mp_ad_slots.slot_key must stay unique")

				// Lazy expiry and a fresh order on the freed slot still work on
				// the migrated database.
				now := common.GetTimestamp()
				require.NoError(t, model.DB.Model(&model.AdOrder{}).Where("id = ?", order1.Id).Update("expires_at", now-1).Error)
				require.NoError(t, model.ExpireAdOrders())
				assert.Equal(t, model.AdOrderStatusExpired, adSlotsReloadOrder(t, order1.Id).Status)
				assert.Zero(t, adSlotsSlotOccupant(t, "image_1"))
				order4, err := model.PurchaseAdOrder(buyer.Id, "image_1", 1, model.AdOrderMaterials{ImageUrl: "/img/mig4.png", TargetUrl: "/mig4"})
				require.NoError(t, err)
				assert.Equal(t, model.AdOrderStatusPendingReview, order4.Status)
				assert.Equal(t, order4.Id, adSlotsSlotOccupant(t, "image_1"))
				assert.Equal(t, 1_000_000, adSlotsUserQuota(t, buyer.Id))

				stats, err := model.GetAdSlotAdminStats(14)
				require.NoError(t, err)
				assert.EqualValues(t, 4, stats.NewOrders)
				assert.EqualValues(t, 0, stats.ActiveOrders)
				assert.EqualValues(t, 2, stats.PendingOrders)
				assert.EqualValues(t, 4_000_000, stats.IncomeTotalMicro, "only the expired paid order counts as income")
				assert.EqualValues(t, 7, stats.Impressions)
				assert.EqualValues(t, 3, stats.Clicks)
			})
		}
	}
}
