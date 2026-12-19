package controller

import (
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/i18n"
	"github.com/QuantumNous/new-api/marketplace"
	"github.com/QuantumNous/new-api/middleware"
	"github.com/QuantumNous/new-api/model"

	"github.com/gin-gonic/gin"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"gorm.io/gorm"
)

// SC (sharer credits) account, ledger, review reward and SC shop tests.
//
// The same suite runs against every configured dialect (SQLite always;
// MySQL/PostgreSQL when TEST_MYSQL_DSN / TEST_POSTGRES_DSN are set):
//   - TestSCFlow: buyer/operator end-to-end API contract and accounting;
//   - TestSCReviewReward: first reward, idempotent repeats, daily per-seller-
//     channel cap and disabled config;
//   - TestSCConcurrency: no oversell / no overdraw / single refund / single
//     reward under concurrent requests;
//   - TestSCMigrationMatrix: real startup migration (InitDB) twice, fresh and
//     upgrading a representative released schema, checking indexes, unique
//     constraints and retained data.
//
// Validation, authorization and audit details run on SQLite only. Shared HTTP
// envelope, dialect and session helpers are defined in ad_slots_test.go and
// sidebar_ads_test.go.

type scTestEnv struct {
	router     *gin.Engine
	rootToken  string
	adminToken string
	buyerToken string
	otherToken string
	rootID     int64
	buyerID    int64
	otherID    int64
}

func newSCTestRouter() *gin.Engine {
	gin.SetMode(gin.TestMode)
	router := gin.New()
	api := router.Group("/api")

	userRoute := api.Group("/user", middleware.UserAuth())
	userRoute.GET("/sc", GetSCAccount)
	userRoute.GET("/sc/ledger", GetSCLedger)
	userRoute.GET("/sc-shop", GetSCShop)
	userRoute.POST("/sc-shop/purchase", PurchaseSCShopItem)
	userRoute.GET("/sc-shop/orders", GetSCOrders)

	adminShop := api.Group("/admin/sc-shop", middleware.RootAuth())
	adminShop.GET("/items", AdminListSCShopItems)
	adminShop.POST("/items", AdminCreateSCShopItem)
	adminShop.PUT("/items/:id", AdminUpdateSCShopItem)
	adminShop.DELETE("/items/:id", AdminDeleteSCShopItem)
	adminShop.GET("/orders", AdminGetSCOrders)
	adminShop.POST("/orders/:id/fulfill", AdminFulfillSCOrder)
	adminShop.POST("/orders/:id/cancel", AdminCancelSCOrder)

	adminSC := api.Group("/admin/sc", middleware.RootAuth())
	adminSC.POST("/adjust", AdminAdjustSC)

	growth := api.Group("/growth", middleware.RootAuth())
	growth.GET("/review-config", GetReviewRewardConfig)
	growth.PUT("/review-config", UpdateReviewRewardConfig)
	return router
}

// newSCTestDatabase opens an isolated database. SQLite is pinned to one pooled
// connection so concurrent goroutines serialize on the writer (deterministic
// winners); MySQL/PostgreSQL keep a real pool and exercise row locks.
func newSCTestDatabase(t *testing.T, kind, dsn string) (*gorm.DB, string) {
	t.Helper()
	db, isolatedDSN := newAdSlotsTestDatabase(t, kind, dsn)
	if kind == "sqlite" {
		sqlDB, err := db.DB()
		require.NoError(t, err)
		sqlDB.SetMaxOpenConns(1)
	}
	return db, isolatedDSN
}

func setupSCTestEnv(t *testing.T, kind, dsn string) *scTestEnv {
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
	common.SessionSecret = "sc-test-secret"
	common.IsMasterNode = true
	require.NoError(t, i18n.Init())
	require.NoError(t, db.AutoMigrate(
		&model.User{},
		&model.UserSession{},
		&model.AuditLog{},
		&model.Option{},
		&model.SCAccount{},
		&model.SCLedger{},
		&model.SCShopItem{},
		&model.SCOrder{},
		&marketplace.ListingReview{},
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

	env := &scTestEnv{router: newSCTestRouter()}
	root, rootToken := createSidebarAdsSessionUser(t, "sc-root", common.RoleRootUser)
	_, adminToken := createSidebarAdsSessionUser(t, "sc-admin", common.RoleAdminUser)
	buyer, buyerToken := createSidebarAdsSessionUser(t, "sc-buyer", common.RoleCommonUser)
	other, otherToken := createSidebarAdsSessionUser(t, "sc-other", common.RoleCommonUser)
	env.rootID, env.rootToken = int64(root.Id), rootToken
	env.adminToken = adminToken
	env.buyerID, env.buyerToken = int64(buyer.Id), buyerToken
	env.otherID, env.otherToken = int64(other.Id), otherToken
	return env
}

func scBody(t *testing.T, payload any) string {
	t.Helper()
	raw, err := common.Marshal(payload)
	require.NoError(t, err)
	return string(raw)
}

func scCreateItem(t *testing.T, env *scTestEnv, body string) model.SCShopItem {
	t.Helper()
	return adSlotsDecodeSuccess[model.SCShopItem](
		t, adSlotsRequest(env.router, http.MethodPost, "/api/admin/sc-shop/items", env.rootToken, body))
}

func scAdjust(t *testing.T, env *scTestEnv, userID, delta int64, note string) model.SCAdjustResult {
	t.Helper()
	return adSlotsDecodeSuccess[model.SCAdjustResult](t,
		adSlotsRequest(env.router, http.MethodPost, "/api/admin/sc/adjust", env.rootToken,
			scBody(t, map[string]any{"user_id": userID, "delta": delta, "reason": note})))
}

func scAccountBalance(t *testing.T, userID int64) int64 {
	t.Helper()
	var account model.SCAccount
	err := model.DB.Where("user_id = ?", userID).Take(&account).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return 0
	}
	require.NoError(t, err)
	return account.Balance
}

func scSetBalance(t *testing.T, userID, balance int64) {
	t.Helper()
	require.NoError(t, model.DB.Where("user_id = ?", userID).Delete(&model.SCAccount{}).Error)
	if balance > 0 {
		require.NoError(t, model.DB.Create(&model.SCAccount{
			UserId: userID, Balance: balance, UpdatedAt: common.GetTimestamp(),
		}).Error)
	}
}

func scLedgerCount(t *testing.T, userID int64) int64 {
	t.Helper()
	var count int64
	require.NoError(t, model.DB.Model(&model.SCLedger{}).Where("user_id = ?", userID).Count(&count).Error)
	return count
}

func scLedgerRows(t *testing.T, userID int64) []model.SCLedger {
	t.Helper()
	var rows []model.SCLedger
	require.NoError(t, model.DB.Where("user_id = ?", userID).Order("id ASC").Find(&rows).Error)
	return rows
}

func scReloadItem(t *testing.T, itemID int64) model.SCShopItem {
	t.Helper()
	var item model.SCShopItem
	require.NoError(t, model.DB.First(&item, itemID).Error)
	return item
}

func scReloadOrder(t *testing.T, orderID int64) model.SCOrder {
	t.Helper()
	var order model.SCOrder
	require.NoError(t, model.DB.First(&order, orderID).Error)
	return order
}

func scCreateReview(t *testing.T, buyerID, sellerID, listingID int64) marketplace.ListingReview {
	t.Helper()
	now := time.Now()
	review := marketplace.ListingReview{
		ListingID: listingID, SellerID: sellerID, BuyerUserID: buyerID,
		Model: "deepseek-flash", Rating: 5, Content: "review", Images: "[]",
		Status: "visible", CreatedAt: now, UpdatedAt: now,
	}
	require.NoError(t, model.DB.Create(&review).Error)
	return review
}

func scPurchaseResponseOf(t *testing.T, env *scTestEnv, token string, itemID int64, quantity int) scPurchaseResponse {
	t.Helper()
	return adSlotsDecodeSuccess[scPurchaseResponse](t, adSlotsRequest(env.router, http.MethodPost,
		"/api/user/sc-shop/purchase", token, scBody(t, map[string]any{"item_id": itemID, "quantity": quantity})))
}

func TestSCItemAdminValidationAndCRUD(t *testing.T) {
	env := setupSCTestEnv(t, "sqlite", "")
	root := env.rootToken

	overName := strings.Repeat("字", model.SCShopMaxNameRunes+1)
	overDescription := strings.Repeat("述", model.SCShopMaxDescriptionRunes+1)
	overImage := "https://example.com/" + strings.Repeat("a", model.SCShopMaxImageURLRunes)
	invalidCreates := []struct {
		name    string
		body    string
		message string
	}{
		{name: "malformed json", body: `{"name":`, message: "Invalid SC shop item payload"},
		{name: "null payload", body: `null`, message: "Invalid SC shop item payload"},
		{name: "wrong type", body: `{"name":"x","price_sc":"10"}`, message: "Invalid SC shop item payload"},
		{name: "empty name", body: `{"name":"   ","price_sc":10}`, message: "name is required"},
		{name: "name too long", body: scBody(t, map[string]any{"name": overName, "price_sc": 10}), message: "name must not exceed 100 characters"},
		{name: "description too long", body: scBody(t, map[string]any{"name": "x", "description": overDescription, "price_sc": 10}), message: "description must not exceed 500 characters"},
		{name: "missing price", body: `{"name":"x"}`, message: "price_sc must be between 1 and 1000000000000"},
		{name: "zero price", body: `{"name":"x","price_sc":0}`, message: "price_sc must be between 1 and 1000000000000"},
		{name: "negative price", body: `{"name":"x","price_sc":-1}`, message: "price_sc must be between 1 and 1000000000000"},
		{name: "price over limit", body: fmt.Sprintf(`{"name":"x","price_sc":%d}`, model.SCShopMaxPriceSC+1), message: "price_sc must be between 1 and 1000000000000"},
		{name: "stock below unlimited", body: `{"name":"x","price_sc":10,"stock":-2}`, message: "stock must be between -1 and 1000000000"},
		{name: "stock over limit", body: fmt.Sprintf(`{"name":"x","price_sc":10,"stock":%d}`, model.SCShopMaxStock+1), message: "stock must be between -1 and 1000000000"},
		{name: "negative sort order", body: `{"name":"x","price_sc":10,"sort_order":-1}`, message: "sort_order must be between 0 and 1000000"},
		{name: "sort order over limit", body: fmt.Sprintf(`{"name":"x","price_sc":10,"sort_order":%d}`, model.SCShopMaxSortOrder+1), message: "sort_order must be between 0 and 1000000"},
		{name: "javascript image", body: `{"name":"x","price_sc":10,"image_url":"javascript:alert(1)"}`, message: "image_url must be an http(s) URL or a site-relative path"},
		{name: "data image", body: `{"name":"x","price_sc":10,"image_url":"data:image/png;base64,AAAA"}`, message: "image_url must be an http(s) URL or a site-relative path"},
		{name: "protocol relative image", body: `{"name":"x","price_sc":10,"image_url":"//evil.example/x.png"}`, message: "image_url must be an http(s) URL or a site-relative path"},
		{name: "image too long", body: scBody(t, map[string]any{"name": "x", "price_sc": 10, "image_url": overImage}), message: "image_url must not exceed 500 characters"},
		{name: "enabled wrong type", body: `{"name":"x","price_sc":10,"enabled":"yes"}`, message: "Invalid SC shop item payload"},
	}
	for _, tc := range invalidCreates {
		t.Run("create "+tc.name, func(t *testing.T) {
			adSlotsExpectError(t, adSlotsRequest(env.router, http.MethodPost, "/api/admin/sc-shop/items", root, tc.body),
				http.StatusBadRequest, tc.message)
		})
	}
	var itemCount int64
	require.NoError(t, model.DB.Model(&model.SCShopItem{}).Count(&itemCount).Error)
	assert.Zero(t, itemCount, "rejected items must not be persisted")

	first := adSlotsDecodeSuccess[model.SCShopItem](t, adSlotsRequest(env.router, http.MethodPost,
		"/api/admin/sc-shop/items", root,
		`{"name":"  抢先体验券  ","description":" 商城兑换用  ","price_sc":100,"stock":5,"enabled":true,"sort_order":2,"image_url":" https://cdn.example.com/sc.png "}`))
	assert.Equal(t, "抢先体验券", first.Name)
	assert.Equal(t, "商城兑换用", first.Description)
	assert.Equal(t, int64(100), first.PriceSC)
	assert.Equal(t, 5, first.Stock)
	assert.True(t, first.Enabled)
	assert.Equal(t, 2, first.SortOrder)
	assert.Equal(t, "https://cdn.example.com/sc.png", first.ImageUrl)
	assert.Positive(t, first.Id)
	assert.Positive(t, first.CreatedAt)
	assert.Equal(t, first.CreatedAt, first.UpdatedAt)

	second := scCreateItem(t, env, `{"name":"欧皇抽奖","price_sc":50,"stock":-1,"enabled":true,"sort_order":1,"image_url":"/img/sc2.png"}`)
	third := scCreateItem(t, env, `{"name":"已下架","price_sc":10}`)
	assert.Equal(t, 0, third.Stock, "omitted stock defaults to sold out")
	assert.False(t, third.Enabled, "omitted enabled defaults to false")
	assert.Zero(t, third.SortOrder)
	assert.Empty(t, third.Description)
	assert.Empty(t, third.ImageUrl)

	items := adSlotsDecodeSuccess[struct {
		Items []model.SCShopItem `json:"items"`
	}](t, adSlotsRequest(env.router, http.MethodGet, "/api/admin/sc-shop/items", root, "")).Items
	require.Len(t, items, 3)
	assert.Equal(t, []int64{third.Id, second.Id, first.Id}, []int64{items[0].Id, items[1].Id, items[2].Id},
		"admin list is ordered by sort_order then id")

	overImageUpdate := "https://example.com/" + strings.Repeat("b", model.SCShopMaxImageURLRunes)
	invalidUpdates := []struct {
		name    string
		id      string
		body    string
		message string
	}{
		{name: "malformed json", id: fmt.Sprintf("%d", first.Id), body: `{`, message: "Invalid SC shop item payload"},
		{name: "null payload", id: fmt.Sprintf("%d", first.Id), body: `null`, message: "Invalid SC shop item payload"},
		{name: "wrong enabled type", id: fmt.Sprintf("%d", first.Id), body: `{"enabled":"yes"}`, message: "Invalid SC shop item payload"},
		{name: "empty name", id: fmt.Sprintf("%d", first.Id), body: `{"name":"  "}`, message: "name is required"},
		{name: "name too long", id: fmt.Sprintf("%d", first.Id), body: scBody(t, map[string]any{"name": overName}), message: "name must not exceed 100 characters"},
		{name: "description too long", id: fmt.Sprintf("%d", first.Id), body: scBody(t, map[string]any{"description": overDescription}), message: "description must not exceed 500 characters"},
		{name: "zero price", id: fmt.Sprintf("%d", first.Id), body: `{"price_sc":0}`, message: "price_sc must be between 1 and 1000000000000"},
		{name: "price over limit", id: fmt.Sprintf("%d", first.Id), body: fmt.Sprintf(`{"price_sc":%d}`, model.SCShopMaxPriceSC+1), message: "price_sc must be between 1 and 1000000000000"},
		{name: "stock below unlimited", id: fmt.Sprintf("%d", first.Id), body: `{"stock":-2}`, message: "stock must be between -1 and 1000000000"},
		{name: "sort order over limit", id: fmt.Sprintf("%d", first.Id), body: fmt.Sprintf(`{"sort_order":%d}`, model.SCShopMaxSortOrder+1), message: "sort_order must be between 0 and 1000000"},
		{name: "javascript image", id: fmt.Sprintf("%d", first.Id), body: `{"image_url":"javascript:alert(1)"}`, message: "image_url must be an http(s) URL or a site-relative path"},
		{name: "image too long", id: fmt.Sprintf("%d", first.Id), body: scBody(t, map[string]any{"image_url": overImageUpdate}), message: "image_url must not exceed 500 characters"},
		{name: "invalid id", id: "abc", body: `{"price_sc":10}`, message: "Invalid SC shop item ID"},
	}
	for _, tc := range invalidUpdates {
		t.Run("update "+tc.name, func(t *testing.T) {
			adSlotsExpectError(t, adSlotsRequest(env.router, http.MethodPut,
				"/api/admin/sc-shop/items/"+tc.id, root, tc.body), http.StatusBadRequest, tc.message)
		})
	}
	adSlotsExpectError(t, adSlotsRequest(env.router, http.MethodPut,
		"/api/admin/sc-shop/items/999999", root, `{"price_sc":10}`), http.StatusNotFound, "SC shop item not found")
	unchanged := scReloadItem(t, first.Id)
	assert.Equal(t, "抢先体验券", unchanged.Name)
	assert.Equal(t, int64(100), unchanged.PriceSC)
	assert.True(t, unchanged.Enabled)

	updated := adSlotsDecodeSuccess[model.SCShopItem](t, adSlotsRequest(env.router, http.MethodPut,
		fmt.Sprintf("/api/admin/sc-shop/items/%d", first.Id), root,
		`{"price_sc":120,"stock":3,"enabled":false,"image_url":""}`))
	assert.Equal(t, "抢先体验券", updated.Name, "omitted fields keep stored values")
	assert.Equal(t, "商城兑换用", updated.Description)
	assert.Equal(t, int64(120), updated.PriceSC)
	assert.Equal(t, 3, updated.Stock)
	assert.False(t, updated.Enabled)
	assert.Equal(t, 2, updated.SortOrder)
	assert.Empty(t, updated.ImageUrl)
	assert.GreaterOrEqual(t, updated.UpdatedAt, first.UpdatedAt)

	noop := adSlotsDecodeSuccess[model.SCShopItem](t, adSlotsRequest(env.router, http.MethodPut,
		fmt.Sprintf("/api/admin/sc-shop/items/%d", first.Id), root, `{}`))
	assert.Equal(t, updated, noop, "an empty update is a no-op returning the stored item")

	relative := adSlotsDecodeSuccess[model.SCShopItem](t, adSlotsRequest(env.router, http.MethodPut,
		fmt.Sprintf("/api/admin/sc-shop/items/%d", first.Id), root, `{"image_url":" /img/new.png "}`))
	assert.Equal(t, "/img/new.png", relative.ImageUrl)

	adSlotsExpectError(t, adSlotsRequest(env.router, http.MethodDelete, "/api/admin/sc-shop/items/abc", root, ""),
		http.StatusBadRequest, "Invalid SC shop item ID")
	adSlotsExpectError(t, adSlotsRequest(env.router, http.MethodDelete, "/api/admin/sc-shop/items/999999", root, ""),
		http.StatusNotFound, "SC shop item not found")
	deleted := adSlotsDecodeSuccess[struct {
		Id      int64 `json:"id"`
		Deleted bool  `json:"deleted"`
	}](t, adSlotsRequest(env.router, http.MethodDelete, fmt.Sprintf("/api/admin/sc-shop/items/%d", third.Id), root, ""))
	assert.Equal(t, third.Id, deleted.Id)
	assert.True(t, deleted.Deleted)
	adSlotsExpectError(t, adSlotsRequest(env.router, http.MethodDelete, fmt.Sprintf("/api/admin/sc-shop/items/%d", third.Id), root, ""),
		http.StatusNotFound, "SC shop item not found")
	items = adSlotsDecodeSuccess[struct {
		Items []model.SCShopItem `json:"items"`
	}](t, adSlotsRequest(env.router, http.MethodGet, "/api/admin/sc-shop/items", root, "")).Items
	require.Len(t, items, 2)
}

func TestSCAuthorizationMatrix(t *testing.T) {
	env := setupSCTestEnv(t, "sqlite", "")
	root, admin, buyer := env.rootToken, env.adminToken, env.buyerToken

	adminRoutes := []struct {
		method, path, body string
	}{
		{http.MethodGet, "/api/admin/sc-shop/items", ""},
		{http.MethodPost, "/api/admin/sc-shop/items", `{"name":"x","price_sc":10,"stock":1,"enabled":true}`},
		{http.MethodPut, "/api/admin/sc-shop/items/1", `{"price_sc":10}`},
		{http.MethodDelete, "/api/admin/sc-shop/items/1", ""},
		{http.MethodGet, "/api/admin/sc-shop/orders", ""},
		{http.MethodPost, "/api/admin/sc-shop/orders/1/fulfill", ""},
		{http.MethodPost, "/api/admin/sc-shop/orders/1/cancel", ""},
		{http.MethodPost, "/api/admin/sc/adjust", scBody(t, map[string]any{"user_id": env.buyerID, "delta": 10})},
		{http.MethodGet, "/api/growth/review-config", ""},
		{http.MethodPut, "/api/growth/review-config", `{"daily_reviews_per_channel":2,"sc_review_reward":10}`},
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
	// Denied writes left no item, option, order or account behind.
	var items, options, orders, accounts int64
	require.NoError(t, model.DB.Model(&model.SCShopItem{}).Count(&items).Error)
	require.NoError(t, model.DB.Model(&model.Option{}).Where(&model.Option{Key: model.ReviewRewardConfigOptionKey}).Count(&options).Error)
	require.NoError(t, model.DB.Model(&model.SCOrder{}).Count(&orders).Error)
	require.NoError(t, model.DB.Model(&model.SCAccount{}).Count(&accounts).Error)
	assert.Zero(t, items)
	assert.Zero(t, options)
	assert.Zero(t, orders)
	assert.Zero(t, accounts)
	assert.Equal(t, model.ReviewRewardConfig{}, model.GetReviewRewardConfig())

	// Root passes every operator route.
	item := scCreateItem(t, env, `{"name":"权限测试","price_sc":10,"stock":1,"enabled":true}`)
	updated := adSlotsDecodeSuccess[model.SCShopItem](t, adSlotsRequest(env.router, http.MethodPut,
		fmt.Sprintf("/api/admin/sc-shop/items/%d", item.Id), root, `{"price_sc":20}`))
	assert.Equal(t, int64(20), updated.PriceSC)
	adSlotsDecodeSuccess[struct {
		Items []model.SCShopItem `json:"items"`
	}](t, adSlotsRequest(env.router, http.MethodGet, "/api/admin/sc-shop/items", root, ""))
	adSlotsDecodeSuccess[struct {
		Items []model.SCOrderAdminView `json:"items"`
	}](t, adSlotsRequest(env.router, http.MethodGet, "/api/admin/sc-shop/orders", root, ""))
	adSlotsExpectError(t, adSlotsRequest(env.router, http.MethodPost, "/api/admin/sc-shop/orders/999999/fulfill", root, ""),
		http.StatusNotFound, "SC shop order not found")
	adSlotsExpectError(t, adSlotsRequest(env.router, http.MethodPost, "/api/admin/sc-shop/orders/999999/cancel", root, ""),
		http.StatusNotFound, "SC shop order not found")
	adjust := adSlotsDecodeSuccess[model.SCAdjustResult](t, adSlotsRequest(env.router, http.MethodPost,
		"/api/admin/sc/adjust", root, scBody(t, map[string]any{"user_id": env.buyerID, "delta": 10})))
	assert.Equal(t, int64(10), adjust.Balance)
	config := adSlotsDecodeSuccess[model.ReviewRewardConfig](t, adSlotsRequest(env.router, http.MethodGet,
		"/api/growth/review-config", root, ""))
	assert.Equal(t, model.ReviewRewardConfig{}, config)
	saved := adSlotsDecodeSuccess[model.ReviewRewardConfig](t, adSlotsRequest(env.router, http.MethodPut,
		"/api/growth/review-config", root, `{"daily_reviews_per_channel":2,"sc_review_reward":10}`))
	assert.Equal(t, model.ReviewRewardConfig{DailyReviewsPerChannel: 2, SCReviewReward: 10}, saved)
	deleted := adSlotsDecodeSuccess[struct {
		Id      int64 `json:"id"`
		Deleted bool  `json:"deleted"`
	}](t, adSlotsRequest(env.router, http.MethodDelete, fmt.Sprintf("/api/admin/sc-shop/items/%d", item.Id), root, ""))
	assert.Equal(t, item.Id, deleted.Id)

	// User routes require login; every authenticated role passes UserAuth.
	buyerRoutes := []struct {
		method, path, body string
	}{
		{http.MethodGet, "/api/user/sc", ""},
		{http.MethodGet, "/api/user/sc/ledger", ""},
		{http.MethodGet, "/api/user/sc-shop", ""},
		{http.MethodGet, "/api/user/sc-shop/orders", ""},
		{http.MethodPost, "/api/user/sc-shop/purchase", `{"item_id":999999,"quantity":1}`},
	}
	for _, route := range buyerRoutes {
		t.Run("login required "+route.method+" "+route.path, func(t *testing.T) {
			adSlotsExpectStatus(t, adSlotsRequest(env.router, route.method, route.path, "", route.body), http.StatusUnauthorized)
		})
	}
	for _, token := range []string{buyer, admin, root} {
		adSlotsDecodeSuccess[scAccountResponse](t, adSlotsRequest(env.router, http.MethodGet, "/api/user/sc", token, ""))
		adSlotsDecodeSuccess[adSlotsTestPage[model.SCLedger]](t, adSlotsRequest(env.router, http.MethodGet, "/api/user/sc/ledger", token, ""))
		adSlotsDecodeSuccess[scShopResponse](t, adSlotsRequest(env.router, http.MethodGet, "/api/user/sc-shop", token, ""))
		adSlotsDecodeSuccess[adSlotsTestPage[model.SCOrder]](t, adSlotsRequest(env.router, http.MethodGet, "/api/user/sc-shop/orders", token, ""))
		adSlotsExpectError(t, adSlotsRequest(env.router, http.MethodPost, "/api/user/sc-shop/purchase", token,
			`{"item_id":999999,"quantity":1}`), http.StatusNotFound, "SC shop item not found")
	}
}

func TestSCAccountLedgerAndAdjust(t *testing.T) {
	env := setupSCTestEnv(t, "sqlite", "")
	root := env.rootToken
	buyerID, otherID := env.buyerID, env.otherID

	// A user without an account row reads as zero balance with an empty ledger.
	account := adSlotsDecodeSuccess[scAccountResponse](t, adSlotsRequest(env.router, http.MethodGet, "/api/user/sc", env.buyerToken, ""))
	assert.Equal(t, scAccountResponse{Balance: 0, LedgerCount: 0}, account)
	emptyLedger := adSlotsDecodeSuccess[adSlotsTestPage[model.SCLedger]](t, adSlotsRequest(env.router, http.MethodGet,
		"/api/user/sc/ledger?page=1&page_size=10", env.buyerToken, ""))
	assert.Equal(t, 1, emptyLedger.Page)
	assert.Equal(t, 10, emptyLedger.PageSize)
	assert.Zero(t, emptyLedger.Total)
	assert.Empty(t, emptyLedger.Items)

	// Positive adjustment: credits the balance, writes one ledger row and emits
	// an audit entry carrying target user, delta and reason.
	grant := adSlotsDecodeSuccess[model.SCAdjustResult](t, adSlotsRequest(env.router, http.MethodPost,
		"/api/admin/sc/adjust", root, `{"user_id":`+fmt.Sprint(buyerID)+`,"delta":500,"reason":"  welcome bonus  "}`))
	assert.Equal(t, buyerID, grant.UserId)
	assert.Equal(t, int64(500), grant.Balance)
	assert.Equal(t, int64(500), grant.Delta)
	assert.True(t, strings.HasPrefix(grant.Ref, "admin:"))
	assert.Greater(t, len(grant.Ref), len("admin:"))
	account = adSlotsDecodeSuccess[scAccountResponse](t, adSlotsRequest(env.router, http.MethodGet, "/api/user/sc", env.buyerToken, ""))
	assert.Equal(t, scAccountResponse{Balance: 500, LedgerCount: 1}, account)

	ledgerRecorder := adSlotsRequest(env.router, http.MethodGet, "/api/user/sc/ledger", env.buyerToken, "")
	ledger := adSlotsDecodeSuccess[adSlotsTestPage[model.SCLedger]](t, ledgerRecorder)
	require.Equal(t, 1, ledger.Total)
	require.Len(t, ledger.Items, 1)
	entry := ledger.Items[0]
	assert.Equal(t, int64(500), entry.Delta)
	assert.Equal(t, model.SCReasonAdminAdjust, entry.Reason)
	assert.Equal(t, grant.Ref, entry.Ref)
	assert.Equal(t, "welcome bonus", entry.Note)
	assert.Positive(t, entry.CreatedAt)
	assert.NotContains(t, ledgerRecorder.Body.String(), `"user_id"`, "own-ledger rows do not need to echo the owner id")
	assert.NotContains(t, ledgerRecorder.Body.String(), `"username"`)

	var audit model.AuditLog
	require.NoError(t, model.DB.Where("action = ?", "user.manage").Order("id DESC").First(&audit).Error)
	assert.True(t, audit.Success)
	assert.Contains(t, audit.Content, "SC credit adjustment")
	assert.Contains(t, audit.Content, "sc-buyer")
	require.NotNil(t, audit.Other.Op)
	assert.Equal(t, fmt.Sprint(buyerID), adSlotsAuditParam(t, audit.Other.Op.Params, "user_id"))
	assert.Equal(t, fmt.Sprint(buyerID), adSlotsAuditParam(t, audit.Other.Op.Params, "target_user_id"))
	assert.Equal(t, "500", adSlotsAuditParam(t, audit.Other.Op.Params, "delta"))
	assert.Equal(t, "welcome bonus", adSlotsAuditParam(t, audit.Other.Op.Params, "reason"))
	assert.Equal(t, "500", adSlotsAuditParam(t, audit.Other.Op.Params, "balance_after"))

	// Negative adjustment with `note` alias; the ledger records the note.
	debit := adSlotsDecodeSuccess[model.SCAdjustResult](t, adSlotsRequest(env.router, http.MethodPost,
		"/api/admin/sc/adjust", root, `{"user_id":`+fmt.Sprint(buyerID)+`,"delta":-200,"note":"  correction  "}`))
	assert.Equal(t, int64(300), debit.Balance)
	assert.NotEqual(t, grant.Ref, debit.Ref)
	rows := scLedgerRows(t, buyerID)
	require.Len(t, rows, 2)
	assert.Equal(t, int64(-200), rows[1].Delta)
	assert.Equal(t, "correction", rows[1].Note)
	assert.Equal(t, model.SCReasonAdminAdjust, rows[1].Reason)

	// When both reason and note are present, reason wins.
	both := adSlotsDecodeSuccess[model.SCAdjustResult](t, adSlotsRequest(env.router, http.MethodPost,
		"/api/admin/sc/adjust", root, `{"user_id":`+fmt.Sprint(buyerID)+`,"delta":10,"reason":"  reason wins  ","note":"ignored"}`))
	assert.Equal(t, int64(310), both.Balance)
	rows = scLedgerRows(t, buyerID)
	require.Len(t, rows, 3)
	assert.Equal(t, "reason wins", rows[2].Note)

	// A negative adjustment can never make the balance negative.
	adSlotsExpectError(t, adSlotsRequest(env.router, http.MethodPost, "/api/admin/sc/adjust", root,
		`{"user_id":`+fmt.Sprint(buyerID)+`,"delta":-311}`), http.StatusConflict, "Insufficient SC balance")
	assert.Equal(t, int64(310), scAccountBalance(t, buyerID))
	assert.EqualValues(t, 3, scLedgerCount(t, buyerID))

	exact := scAdjust(t, env, buyerID, -310, "drain")
	assert.Equal(t, int64(0), exact.Balance)
	assert.Equal(t, int64(0), scAccountBalance(t, buyerID))
	adSlotsExpectError(t, adSlotsRequest(env.router, http.MethodPost, "/api/admin/sc/adjust", root,
		`{"user_id":`+fmt.Sprint(buyerID)+`,"delta":-1}`), http.StatusConflict, "Insufficient SC balance")
	assert.Equal(t, int64(0), scAccountBalance(t, buyerID))
	assert.EqualValues(t, 4, scLedgerCount(t, buyerID))

	invalidAdjusts := []struct {
		name    string
		body    string
		status  int
		message string
	}{
		{name: "malformed json", body: `{`, status: http.StatusBadRequest, message: "Invalid SC adjustment payload"},
		{name: "null payload", body: `null`, status: http.StatusBadRequest, message: "Invalid SC adjustment payload"},
		{name: "wrong type", body: `{"user_id":"x","delta":10}`, status: http.StatusBadRequest, message: "Invalid SC adjustment payload"},
		{name: "zero user", body: `{"user_id":0,"delta":10}`, status: http.StatusBadRequest, message: "user_id must be a positive integer"},
		{name: "zero delta", body: `{"user_id":` + fmt.Sprint(buyerID) + `,"delta":0}`, status: http.StatusBadRequest, message: "delta must not be zero"},
		{name: "positive delta out of range", body: fmt.Sprintf(`{"user_id":%d,"delta":%d}`, buyerID, model.SCMaxBalance+1), status: http.StatusBadRequest, message: "delta is out of range"},
		{name: "negative delta out of range", body: fmt.Sprintf(`{"user_id":%d,"delta":%d}`, buyerID, -model.SCMaxBalance-1), status: http.StatusBadRequest, message: "delta is out of range"},
		{name: "delta overflows int64", body: `{"user_id":` + fmt.Sprint(buyerID) + `,"delta":9223372036854775808}`, status: http.StatusBadRequest, message: "Invalid SC adjustment payload"},
		{name: "unknown user", body: `{"user_id":999999,"delta":10}`, status: http.StatusNotFound, message: "User not found"},
		{name: "reason too long", body: scBody(t, map[string]any{"user_id": buyerID, "delta": 10, "reason": strings.Repeat("长", model.SCNoteMaxRunes+1)}), status: http.StatusBadRequest, message: "reason must not exceed 500 characters"},
		{name: "note too long", body: scBody(t, map[string]any{"user_id": buyerID, "delta": 10, "note": strings.Repeat("长", model.SCNoteMaxRunes+1)}), status: http.StatusBadRequest, message: "reason must not exceed 500 characters"},
	}
	for _, tc := range invalidAdjusts {
		t.Run("adjust "+tc.name, func(t *testing.T) {
			adSlotsExpectError(t, adSlotsRequest(env.router, http.MethodPost, "/api/admin/sc/adjust", root, tc.body), tc.status, tc.message)
		})
	}
	assert.Equal(t, int64(0), scAccountBalance(t, buyerID))
	assert.EqualValues(t, 4, scLedgerCount(t, buyerID))

	// Positive adjustments cannot cross the balance ceiling, while a delta that
	// lands exactly on the ceiling succeeds.
	holder, _ := createSidebarAdsSessionUser(t, "sc-holder", common.RoleCommonUser)
	holderID := int64(holder.Id)
	scSetBalance(t, holderID, model.SCMaxBalance-10)
	adSlotsExpectError(t, adSlotsRequest(env.router, http.MethodPost, "/api/admin/sc/adjust", root,
		`{"user_id":`+fmt.Sprint(holderID)+`,"delta":20}`), http.StatusConflict, "SC balance limit exceeded")
	assert.Equal(t, model.SCMaxBalance-10, scAccountBalance(t, holderID))
	assert.Zero(t, scLedgerCount(t, holderID))
	ceiling := scAdjust(t, env, holderID, 10, "to ceiling")
	assert.Equal(t, model.SCMaxBalance, ceiling.Balance)
	adSlotsExpectError(t, adSlotsRequest(env.router, http.MethodPost, "/api/admin/sc/adjust", root,
		`{"user_id":`+fmt.Sprint(holderID)+`,"delta":1}`), http.StatusConflict, "SC balance limit exceeded")
	assert.Equal(t, model.SCMaxBalance, scAccountBalance(t, holderID))
	assert.EqualValues(t, 1, scLedgerCount(t, holderID))

	// Ledger pagination: newest first (created_at DESC, id DESC), both `page`
	// and legacy `p` accepted, page_size capped.
	for i := 1; i <= 4; i++ {
		scAdjust(t, env, otherID, int64(i), fmt.Sprintf("page %d", i))
	}
	page1 := adSlotsDecodeSuccess[adSlotsTestPage[model.SCLedger]](t, adSlotsRequest(env.router, http.MethodGet,
		"/api/user/sc/ledger?page=1&page_size=2", env.otherToken, ""))
	assert.Equal(t, 1, page1.Page)
	assert.Equal(t, 2, page1.PageSize)
	assert.Equal(t, 4, page1.Total)
	require.Len(t, page1.Items, 2)
	assert.Equal(t, []int64{4, 3}, []int64{page1.Items[0].Delta, page1.Items[1].Delta})
	page2 := adSlotsDecodeSuccess[adSlotsTestPage[model.SCLedger]](t, adSlotsRequest(env.router, http.MethodGet,
		"/api/user/sc/ledger?page=2&page_size=2", env.otherToken, ""))
	require.Len(t, page2.Items, 2)
	assert.Equal(t, []int64{2, 1}, []int64{page2.Items[0].Delta, page2.Items[1].Delta})
	legacy := adSlotsDecodeSuccess[adSlotsTestPage[model.SCLedger]](t, adSlotsRequest(env.router, http.MethodGet,
		"/api/user/sc/ledger?p=1&page_size=10", env.otherToken, ""))
	assert.Equal(t, 4, legacy.Total)
	assert.Len(t, legacy.Items, 4)
	capped := adSlotsDecodeSuccess[adSlotsTestPage[model.SCLedger]](t, adSlotsRequest(env.router, http.MethodGet,
		"/api/user/sc/ledger?page=1&page_size=1000", env.otherToken, ""))
	assert.Equal(t, 100, capped.PageSize)

	otherAccount := adSlotsDecodeSuccess[scAccountResponse](t, adSlotsRequest(env.router, http.MethodGet, "/api/user/sc", env.otherToken, ""))
	assert.Equal(t, scAccountResponse{Balance: 10, LedgerCount: 4}, otherAccount)
	// The buyer's ledger is unaffected by the other user's adjustments.
	buyerLedger := adSlotsDecodeSuccess[adSlotsTestPage[model.SCLedger]](t, adSlotsRequest(env.router, http.MethodGet,
		"/api/user/sc/ledger?page=1&page_size=100", env.buyerToken, ""))
	assert.Equal(t, 4, buyerLedger.Total)
}

func TestSCReviewRewardConfigValidation(t *testing.T) {
	env := setupSCTestEnv(t, "sqlite", "")
	root := env.rootToken

	invalid := []struct {
		name, body, message string
	}{
		{name: "malformed json", body: `{`, message: "Invalid review reward config payload"},
		{name: "null payload", body: `null`, message: "Invalid review reward config payload"},
		{name: "wrong daily type", body: `{"daily_reviews_per_channel":"x"}`, message: "Invalid review reward config payload"},
		{name: "fractional daily", body: `{"daily_reviews_per_channel":1.5}`, message: "Invalid review reward config payload"},
		{name: "fractional reward", body: `{"sc_review_reward":2.5}`, message: "Invalid review reward config payload"},
		{name: "negative daily", body: `{"daily_reviews_per_channel":-1,"sc_review_reward":10}`, message: "daily_reviews_per_channel must not be negative"},
		{name: "daily over limit", body: fmt.Sprintf(`{"daily_reviews_per_channel":%d,"sc_review_reward":10}`, model.SCDailyReviewsPerChannelMax+1), message: "daily_reviews_per_channel must not exceed 1000000"},
		{name: "negative reward", body: `{"daily_reviews_per_channel":1,"sc_review_reward":-1}`, message: "sc_review_reward must not be negative"},
		{name: "reward over limit", body: fmt.Sprintf(`{"daily_reviews_per_channel":1,"sc_review_reward":%d}`, model.SCReviewRewardMax+1), message: "sc_review_reward must not exceed 1000000"},
	}
	for _, tc := range invalid {
		t.Run(tc.name, func(t *testing.T) {
			adSlotsExpectError(t, adSlotsRequest(env.router, http.MethodPut, "/api/growth/review-config", root, tc.body),
				http.StatusBadRequest, tc.message)
		})
	}
	var optionCount int64
	require.NoError(t, model.DB.Model(&model.Option{}).Where(&model.Option{Key: model.ReviewRewardConfigOptionKey}).Count(&optionCount).Error)
	assert.Zero(t, optionCount, "rejected configs must not persist the option")
	assert.Equal(t, model.ReviewRewardConfig{}, model.GetReviewRewardConfig())

	// Boundary values are accepted; unknown fields are ignored and never stored.
	saved := adSlotsDecodeSuccess[model.ReviewRewardConfig](t, adSlotsRequest(env.router, http.MethodPut,
		"/api/growth/review-config", root, `{"daily_reviews_per_channel":1000000,"sc_review_reward":1000000,"unknown":true}`))
	assert.Equal(t, model.ReviewRewardConfig{DailyReviewsPerChannel: 1000000, SCReviewReward: 1000000}, saved)
	var stored model.Option
	require.NoError(t, model.DB.Where(&model.Option{Key: model.ReviewRewardConfigOptionKey}).First(&stored).Error)
	assert.NotContains(t, stored.Value, "unknown")
	var storedConfig model.ReviewRewardConfig
	require.NoError(t, common.UnmarshalJsonStr(stored.Value, &storedConfig))
	assert.Equal(t, saved, storedConfig)
	common.OptionMapRWMutex.RLock()
	inMemory := common.OptionMap[model.ReviewRewardConfigOptionKey]
	common.OptionMapRWMutex.RUnlock()
	assert.Equal(t, stored.Value, inMemory)
	got := adSlotsDecodeSuccess[model.ReviewRewardConfig](t, adSlotsRequest(env.router, http.MethodGet, "/api/growth/review-config", root, ""))
	assert.Equal(t, saved, got)

	// The operator config write is audited as an option update carrying the key
	// only.
	var audit model.AuditLog
	require.NoError(t, model.DB.Where("action = ?", "option.update").Order("id DESC").First(&audit).Error)
	assert.True(t, audit.Success)
	assert.Contains(t, audit.Content, model.ReviewRewardConfigOptionKey)
	require.NotNil(t, audit.Other.Op)
	assert.Equal(t, model.ReviewRewardConfigOptionKey, adSlotsAuditParam(t, audit.Other.Op.Params, "key"))
	auditJSON, err := common.Marshal(audit.Other)
	require.NoError(t, err)
	assert.NotContains(t, string(auditJSON), "daily_reviews_per_channel")
	assert.NotContains(t, string(auditJSON), "sc_review_reward")

	// A stored malformed value degrades to the disabled default instead of
	// failing reads.
	require.NoError(t, model.UpdateOption(model.ReviewRewardConfigOptionKey, `{"daily_reviews_per_channel":"oops"}`))
	assert.Equal(t, model.ReviewRewardConfig{}, model.GetReviewRewardConfig())
	fallback := adSlotsDecodeSuccess[model.ReviewRewardConfig](t, adSlotsRequest(env.router, http.MethodGet, "/api/growth/review-config", root, ""))
	assert.Equal(t, model.ReviewRewardConfig{}, fallback)
}

// ---------------------------------------------------------------------------
// End-to-end buyer/operator flow on every configured dialect.
// ---------------------------------------------------------------------------

func TestSCFlow(t *testing.T) {
	for _, dialect := range adSlotsTestDialects() {
		t.Run(dialect.name, func(t *testing.T) {
			dsn := os.Getenv(dialect.env)
			if dialect.env != "" && dsn == "" {
				t.Skip("set " + dialect.env + " to run the " + dialect.name + " SC flow")
			}
			runSCFlow(t, dialect, dsn)
		})
	}
}

func runSCFlow(t *testing.T, dialect adSlotsTestDialect, dsn string) {
	env := setupSCTestEnv(t, dialect.name, dsn)
	root, buyer, other := env.rootToken, env.buyerToken, env.otherToken
	buyerID, otherID := env.buyerID, env.otherID

	itemA := scCreateItem(t, env, `{"name":"优先展示券","description":"渠道优先展示","price_sc":100,"stock":5,"enabled":true,"sort_order":2,"image_url":"https://cdn.example.com/a.png"}`)
	itemB := scCreateItem(t, env, `{"name":"无限补给包","price_sc":40,"stock":-1,"enabled":true,"sort_order":1,"image_url":"/img/b.png"}`)
	itemC := scCreateItem(t, env, `{"name":"隐藏商品","price_sc":10,"stock":3,"enabled":false,"sort_order":0}`)
	itemD := scCreateItem(t, env, `{"name":"售罄商品","price_sc":10,"stock":0,"enabled":true,"sort_order":3}`)
	itemE := scCreateItem(t, env, `{"name":"用于删除保护","price_sc":25,"stock":2,"enabled":true,"sort_order":4}`)

	grant := scAdjust(t, env, buyerID, 1000, "初始发放")
	assert.Equal(t, int64(1000), grant.Balance)
	assert.EqualValues(t, 1, scLedgerCount(t, buyerID))

	// --- Buyer shop: enabled items only, sold-out still visible, display order ---
	shopRecorder := adSlotsRequest(env.router, http.MethodGet, "/api/user/sc-shop", buyer, "")
	shop := adSlotsDecodeSuccess[scShopResponse](t, shopRecorder)
	assert.Equal(t, int64(1000), shop.Balance)
	require.Len(t, shop.Items, 4, "disabled itemC is hidden; sold-out itemD stays visible")
	assert.Equal(t, []int64{itemB.Id, itemA.Id, itemD.Id, itemE.Id},
		[]int64{shop.Items[0].Id, shop.Items[1].Id, shop.Items[2].Id, shop.Items[3].Id})
	assert.Equal(t, scShopItemView{
		Id: itemB.Id, Name: "无限补给包", Description: "", PriceSC: 40, Stock: -1,
		Enabled: true, SortOrder: 1, ImageUrl: "/img/b.png",
	}, shop.Items[0])
	assert.Equal(t, 0, shop.Items[2].Stock)
	assert.NotContains(t, shopRecorder.Body.String(), "隐藏商品")
	assert.NotContains(t, shopRecorder.Body.String(), `"created_at"`, "buyer shop items expose no timestamps")

	// --- Invalid purchases: no balance, stock, order or ledger change ---
	invalidPurchases := []struct {
		name, body string
		status     int
		message    string
		code       string
	}{
		{name: "malformed json", body: `{`, status: http.StatusBadRequest, message: "Invalid SC shop purchase payload"},
		{name: "null payload", body: `null`, status: http.StatusBadRequest, message: "Invalid SC shop purchase payload"},
		{name: "wrong item type", body: `{"item_id":"x","quantity":1}`, status: http.StatusBadRequest, message: "Invalid SC shop purchase payload"},
		{name: "zero item", body: `{"item_id":0,"quantity":1}`, status: http.StatusBadRequest, message: "item_id must be a positive integer"},
		{name: "zero quantity", body: scBody(t, map[string]any{"item_id": itemA.Id, "quantity": 0}), status: http.StatusBadRequest, message: "quantity must be between 1 and 100"},
		{name: "quantity over max", body: scBody(t, map[string]any{"item_id": itemA.Id, "quantity": 101}), status: http.StatusBadRequest, message: "quantity must be between 1 and 100"},
		{name: "missing item", body: scBody(t, map[string]any{"item_id": int64(999999), "quantity": 1}), status: http.StatusNotFound, message: "SC shop item not found"},
		{name: "disabled item", body: scBody(t, map[string]any{"item_id": itemC.Id, "quantity": 1}), status: http.StatusBadRequest, message: "SC shop item is not available"},
		{name: "sold out", body: scBody(t, map[string]any{"item_id": itemD.Id, "quantity": 1}), status: http.StatusConflict, message: "Insufficient SC shop stock", code: "insufficient_stock"},
		{name: "stock too low", body: scBody(t, map[string]any{"item_id": itemA.Id, "quantity": 6}), status: http.StatusConflict, message: "Insufficient SC shop stock", code: "insufficient_stock"},
		{name: "insufficient sc", body: scBody(t, map[string]any{"item_id": itemB.Id, "quantity": 26}), status: http.StatusPaymentRequired, message: "Insufficient sharer credits for this purchase.", code: "insufficient_sc"},
	}
	for _, tc := range invalidPurchases {
		t.Run("invalid purchase "+tc.name, func(t *testing.T) {
			envelope := adSlotsExpectError(t, adSlotsRequest(env.router, http.MethodPost, "/api/user/sc-shop/purchase", buyer, tc.body), tc.status, tc.message)
			assert.Equal(t, tc.code, envelope.Code)
		})
	}
	assert.Equal(t, int64(1000), scAccountBalance(t, buyerID))
	assert.EqualValues(t, 1, scLedgerCount(t, buyerID))
	var buyerOrders int64
	require.NoError(t, model.DB.Model(&model.SCOrder{}).Where("user_id = ?", buyerID).Count(&buyerOrders).Error)
	assert.Zero(t, buyerOrders)
	assert.Equal(t, 5, scReloadItem(t, itemA.Id).Stock)
	assert.Equal(t, model.SCShopStockUnlimited, scReloadItem(t, itemB.Id).Stock)
	assert.Equal(t, 2, scReloadItem(t, itemE.Id).Stock)

	// --- Purchase finite stock: exact debit, stock decrement, ledger row ---
	orderA := scPurchaseResponseOf(t, env, buyer, itemA.Id, 2)
	assert.Equal(t, model.SCOrderStatusPending, orderA.Order.Status)
	assert.Equal(t, buyerID, orderA.Order.UserId)
	assert.Equal(t, itemA.Id, orderA.Order.ItemId)
	assert.Equal(t, "优先展示券", orderA.Order.ItemNameSnapshot)
	assert.Equal(t, 2, orderA.Order.Quantity)
	assert.Equal(t, int64(100), orderA.Order.UnitPriceSC)
	assert.Equal(t, int64(200), orderA.Order.TotalSC)
	assert.Zero(t, orderA.Order.FulfilledBy)
	assert.Zero(t, orderA.Order.FulfilledAt)
	assert.Positive(t, orderA.Order.CreatedAt)
	assert.Equal(t, int64(800), orderA.Balance)
	assert.Equal(t, int64(800), scAccountBalance(t, buyerID))
	assert.Equal(t, 3, scReloadItem(t, itemA.Id).Stock)
	assert.EqualValues(t, 2, scLedgerCount(t, buyerID))
	buyerLedger := scLedgerRows(t, buyerID)
	require.Len(t, buyerLedger, 2)
	purchaseEntry := buyerLedger[1]
	assert.Equal(t, int64(-200), purchaseEntry.Delta)
	assert.Equal(t, model.SCReasonShopPurchase, purchaseEntry.Reason)
	assert.Equal(t, fmt.Sprintf("order:%d", orderA.Order.Id), purchaseEntry.Ref)
	assert.Equal(t, fmt.Sprintf("SC shop order #%d", orderA.Order.Id), purchaseEntry.Note)
	assert.Positive(t, purchaseEntry.CreatedAt)

	// --- Unlimited stock purchase ---
	orderB := scPurchaseResponseOf(t, env, buyer, itemB.Id, 3)
	assert.Equal(t, int64(120), orderB.Order.TotalSC)
	assert.Equal(t, int64(680), orderB.Balance)
	assert.Equal(t, model.SCShopStockUnlimited, scReloadItem(t, itemB.Id).Stock, "unlimited stock never changes")
	assert.EqualValues(t, 3, scLedgerCount(t, buyerID))

	// --- Third pending order for the delete guard ---
	orderE := scPurchaseResponseOf(t, env, buyer, itemE.Id, 1)
	assert.Equal(t, int64(25), orderE.Order.TotalSC)
	assert.Equal(t, int64(655), orderE.Balance)
	assert.Equal(t, 1, scReloadItem(t, itemE.Id).Stock)
	assert.EqualValues(t, 4, scLedgerCount(t, buyerID))

	// --- Exact-balance purchase and insufficient SC for the other buyer ---
	scAdjust(t, env, otherID, 200, "exact balance")
	orderO := scPurchaseResponseOf(t, env, other, itemA.Id, 2)
	assert.Equal(t, int64(200), orderO.Order.TotalSC)
	assert.Equal(t, int64(0), orderO.Balance)
	assert.Equal(t, 1, scReloadItem(t, itemA.Id).Stock)
	adSlotsExpectError(t, adSlotsRequest(env.router, http.MethodPost, "/api/user/sc-shop/purchase", other,
		scBody(t, map[string]any{"item_id": itemB.Id, "quantity": 1})), http.StatusPaymentRequired, "Insufficient sharer credits for this purchase.")
	assert.Equal(t, int64(0), scAccountBalance(t, otherID))
	assert.EqualValues(t, 2, scLedgerCount(t, otherID))

	// --- Buyer order history: own orders only, pagination, filters ---
	page1 := adSlotsDecodeSuccess[adSlotsTestPage[model.SCOrder]](t, adSlotsRequest(env.router, http.MethodGet,
		"/api/user/sc-shop/orders?page=1&page_size=2", buyer, ""))
	assert.Equal(t, 1, page1.Page)
	assert.Equal(t, 2, page1.PageSize)
	assert.Equal(t, 3, page1.Total)
	require.Len(t, page1.Items, 2)
	assert.Equal(t, orderE.Order.Id, page1.Items[0].Id, "newest order first")
	assert.Equal(t, orderB.Order.Id, page1.Items[1].Id)
	page2 := adSlotsDecodeSuccess[adSlotsTestPage[model.SCOrder]](t, adSlotsRequest(env.router, http.MethodGet,
		"/api/user/sc-shop/orders?page=2&page_size=2", buyer, ""))
	require.Len(t, page2.Items, 1)
	assert.Equal(t, orderA.Order.Id, page2.Items[0].Id)
	pendingPage := adSlotsDecodeSuccess[adSlotsTestPage[model.SCOrder]](t, adSlotsRequest(env.router, http.MethodGet,
		"/api/user/sc-shop/orders?status=pending", buyer, ""))
	assert.Equal(t, 3, pendingPage.Total)
	fulfilledPage := adSlotsDecodeSuccess[adSlotsTestPage[model.SCOrder]](t, adSlotsRequest(env.router, http.MethodGet,
		"/api/user/sc-shop/orders?status=fulfilled", buyer, ""))
	assert.Zero(t, fulfilledPage.Total)
	assert.Empty(t, fulfilledPage.Items)
	adSlotsExpectError(t, adSlotsRequest(env.router, http.MethodGet, "/api/user/sc-shop/orders?status=bogus", buyer, ""),
		http.StatusBadRequest, "Invalid SC order status")
	legacyOrders := adSlotsDecodeSuccess[adSlotsTestPage[model.SCOrder]](t, adSlotsRequest(env.router, http.MethodGet,
		"/api/user/sc-shop/orders?p=1&page_size=10", buyer, ""))
	assert.Equal(t, 3, legacyOrders.Total)
	otherOrders := adSlotsDecodeSuccess[adSlotsTestPage[model.SCOrder]](t, adSlotsRequest(env.router, http.MethodGet,
		"/api/user/sc-shop/orders", other, ""))
	assert.Equal(t, 1, otherOrders.Total)
	require.Len(t, otherOrders.Items, 1)
	assert.Equal(t, orderO.Order.Id, otherOrders.Items[0].Id)

	// --- Operator order list: usernames, filters, pagination ---
	adminOrders := adSlotsDecodeSuccess[adSlotsTestPage[model.SCOrderAdminView]](t, adSlotsRequest(env.router, http.MethodGet,
		"/api/admin/sc-shop/orders?page=1&page_size=10", root, ""))
	assert.Equal(t, 4, adminOrders.Total)
	require.Len(t, adminOrders.Items, 4)
	byID := make(map[int64]model.SCOrderAdminView, len(adminOrders.Items))
	for _, view := range adminOrders.Items {
		byID[view.Id] = view
	}
	assert.Equal(t, "sc-buyer", byID[orderA.Order.Id].Username)
	assert.Equal(t, buyerID, byID[orderA.Order.Id].UserId)
	assert.Equal(t, "sc-other", byID[orderO.Order.Id].Username)
	assert.Equal(t, otherID, byID[orderO.Order.Id].UserId)
	adminPage2 := adSlotsDecodeSuccess[adSlotsTestPage[model.SCOrderAdminView]](t, adSlotsRequest(env.router, http.MethodGet,
		"/api/admin/sc-shop/orders?page=2&page_size=3", root, ""))
	assert.Equal(t, 4, adminPage2.Total)
	require.Len(t, adminPage2.Items, 1)
	assert.Equal(t, orderA.Order.Id, adminPage2.Items[0].Id)
	adSlotsExpectError(t, adSlotsRequest(env.router, http.MethodGet, "/api/admin/sc-shop/orders?status=bogus", root, ""),
		http.StatusBadRequest, "Invalid SC order status")

	// --- Fulfil: exact-once transition, note, no balance/stock movement ---
	adSlotsExpectError(t, adSlotsRequest(env.router, http.MethodPost, "/api/admin/sc-shop/orders/abc/fulfill", root, ""),
		http.StatusBadRequest, "Invalid SC shop order ID")
	adSlotsExpectError(t, adSlotsRequest(env.router, http.MethodPost, "/api/admin/sc-shop/orders/999999/fulfill", root, ""),
		http.StatusNotFound, "SC shop order not found")
	adSlotsExpectError(t, adSlotsRequest(env.router, http.MethodPost,
		fmt.Sprintf("/api/admin/sc-shop/orders/%d/fulfill", orderA.Order.Id), root, `{`),
		http.StatusBadRequest, "Invalid SC shop order payload")
	adSlotsExpectError(t, adSlotsRequest(env.router, http.MethodPost,
		fmt.Sprintf("/api/admin/sc-shop/orders/%d/fulfill", orderA.Order.Id), root,
		scBody(t, map[string]any{"note": strings.Repeat("长", model.SCNoteMaxRunes+1)})),
		http.StatusBadRequest, "note must not exceed 500 characters")
	fulfilled := adSlotsDecodeSuccess[model.SCOrder](t, adSlotsRequest(env.router, http.MethodPost,
		fmt.Sprintf("/api/admin/sc-shop/orders/%d/fulfill", orderA.Order.Id), root, `{"note":"  交付成功  "}`))
	assert.Equal(t, model.SCOrderStatusFulfilled, fulfilled.Status)
	assert.Equal(t, "交付成功", fulfilled.Note)
	assert.Equal(t, env.rootID, fulfilled.FulfilledBy)
	assert.Positive(t, fulfilled.FulfilledAt)
	assert.GreaterOrEqual(t, fulfilled.UpdatedAt, fulfilled.CreatedAt)
	assert.Equal(t, int64(655), scAccountBalance(t, buyerID))
	assert.Equal(t, 1, scReloadItem(t, itemA.Id).Stock)
	assert.EqualValues(t, 4, scLedgerCount(t, buyerID), "fulfilment does not move SC")
	adSlotsExpectError(t, adSlotsRequest(env.router, http.MethodPost,
		fmt.Sprintf("/api/admin/sc-shop/orders/%d/fulfill", orderA.Order.Id), root, ""),
		http.StatusConflict, "Only pending SC orders can be fulfilled")
	adSlotsExpectError(t, adSlotsRequest(env.router, http.MethodPost,
		fmt.Sprintf("/api/admin/sc-shop/orders/%d/cancel", orderA.Order.Id), root, ""),
		http.StatusConflict, "Only pending SC orders can be cancelled")
	assert.Equal(t, model.SCOrderStatusFulfilled, scReloadOrder(t, orderA.Order.Id).Status)
	// --- Cancel an unlimited-stock order: refund once, stock stays unlimited ---
	adSlotsExpectError(t, adSlotsRequest(env.router, http.MethodPost, "/api/admin/sc-shop/orders/999999/cancel", root, ""),
		http.StatusNotFound, "SC shop order not found")
	adSlotsExpectError(t, adSlotsRequest(env.router, http.MethodPost,
		fmt.Sprintf("/api/admin/sc-shop/orders/%d/cancel", orderB.Order.Id), root, `{`),
		http.StatusBadRequest, "Invalid SC shop order payload")
	cancelledB := adSlotsDecodeSuccess[model.SCOrder](t, adSlotsRequest(env.router, http.MethodPost,
		fmt.Sprintf("/api/admin/sc-shop/orders/%d/cancel", orderB.Order.Id), root, ""))
	assert.Equal(t, model.SCOrderStatusCancelled, cancelledB.Status)
	assert.Empty(t, cancelledB.Note)
	assert.Zero(t, cancelledB.FulfilledBy)
	assert.Zero(t, cancelledB.FulfilledAt)
	assert.Equal(t, int64(775), scAccountBalance(t, buyerID), "cancelled order refunds exactly once")
	assert.Equal(t, model.SCShopStockUnlimited, scReloadItem(t, itemB.Id).Stock, "unlimited stock is never restored")
	assert.EqualValues(t, 5, scLedgerCount(t, buyerID))
	refundsB := scLedgerRows(t, buyerID)
	refundB := refundsB[len(refundsB)-1]
	assert.Equal(t, int64(120), refundB.Delta)
	assert.Equal(t, model.SCReasonShopRefund, refundB.Reason)
	assert.Equal(t, fmt.Sprintf("order:%d", orderB.Order.Id), refundB.Ref)
	assert.Equal(t, fmt.Sprintf("Refund for SC shop order #%d", orderB.Order.Id), refundB.Note)
	adSlotsExpectError(t, adSlotsRequest(env.router, http.MethodPost,
		fmt.Sprintf("/api/admin/sc-shop/orders/%d/cancel", orderB.Order.Id), root, ""),
		http.StatusConflict, "Only pending SC orders can be cancelled")
	adSlotsExpectError(t, adSlotsRequest(env.router, http.MethodPost,
		fmt.Sprintf("/api/admin/sc-shop/orders/%d/fulfill", orderB.Order.Id), root, ""),
		http.StatusConflict, "Only pending SC orders can be fulfilled")
	assert.Equal(t, int64(775), scAccountBalance(t, buyerID), "repeat cancel must not refund twice")
	assert.EqualValues(t, 5, scLedgerCount(t, buyerID))

	// --- Delete guard: a pending order blocks deletion; cancel restores finite
	// stock and unlocks deletion while order history keeps its snapshot ---
	adSlotsExpectError(t, adSlotsRequest(env.router, http.MethodDelete,
		fmt.Sprintf("/api/admin/sc-shop/items/%d", itemE.Id), root, ""),
		http.StatusConflict, "SC shop item has pending orders and cannot be deleted")
	adminItems := adSlotsDecodeSuccess[struct {
		Items []model.SCShopItem `json:"items"`
	}](t, adSlotsRequest(env.router, http.MethodGet, "/api/admin/sc-shop/items", root, "")).Items
	require.Len(t, adminItems, 5)

	cancelledE := adSlotsDecodeSuccess[model.SCOrder](t, adSlotsRequest(env.router, http.MethodPost,
		fmt.Sprintf("/api/admin/sc-shop/orders/%d/cancel", orderE.Order.Id), root, `{"note":"  out of stock  "}`))
	assert.Equal(t, model.SCOrderStatusCancelled, cancelledE.Status)
	assert.Equal(t, "out of stock", cancelledE.Note)
	assert.Equal(t, int64(800), scAccountBalance(t, buyerID))
	assert.Equal(t, 2, scReloadItem(t, itemE.Id).Stock, "finite stock is restored on cancel")
	assert.EqualValues(t, 6, scLedgerCount(t, buyerID))

	deleted := adSlotsDecodeSuccess[struct {
		Id      int64 `json:"id"`
		Deleted bool  `json:"deleted"`
	}](t, adSlotsRequest(env.router, http.MethodDelete, fmt.Sprintf("/api/admin/sc-shop/items/%d", itemE.Id), root, ""))
	assert.Equal(t, itemE.Id, deleted.Id)
	assert.True(t, deleted.Deleted)
	adSlotsExpectError(t, adSlotsRequest(env.router, http.MethodDelete,
		fmt.Sprintf("/api/admin/sc-shop/items/%d", itemE.Id), root, ""), http.StatusNotFound, "SC shop item not found")
	require.Error(t, model.DB.First(&model.SCShopItem{}, itemE.Id).Error, "deleted item row must be gone")
	keptOrders := adSlotsDecodeSuccess[adSlotsTestPage[model.SCOrder]](t, adSlotsRequest(env.router, http.MethodGet,
		"/api/user/sc-shop/orders", buyer, ""))
	assert.Equal(t, 3, keptOrders.Total)
	keptE := scReloadOrder(t, orderE.Order.Id)
	assert.Equal(t, "用于删除保护", keptE.ItemNameSnapshot, "order history keeps the item name snapshot")
	assert.Equal(t, itemE.Id, keptE.ItemId)
	assert.Equal(t, model.SCOrderStatusCancelled, keptE.Status)

	// --- Final order/ledger state ---
	finalOrders := adSlotsDecodeSuccess[adSlotsTestPage[model.SCOrderAdminView]](t, adSlotsRequest(env.router, http.MethodGet,
		"/api/admin/sc-shop/orders?page=1&page_size=10", root, ""))
	assert.Equal(t, 4, finalOrders.Total)
	fulfilledOrders := adSlotsDecodeSuccess[adSlotsTestPage[model.SCOrderAdminView]](t, adSlotsRequest(env.router, http.MethodGet,
		"/api/admin/sc-shop/orders?status=fulfilled", root, ""))
	assert.Equal(t, 1, fulfilledOrders.Total)
	require.Len(t, fulfilledOrders.Items, 1)
	assert.Equal(t, orderA.Order.Id, fulfilledOrders.Items[0].Id)
	cancelledOrders := adSlotsDecodeSuccess[adSlotsTestPage[model.SCOrderAdminView]](t, adSlotsRequest(env.router, http.MethodGet,
		"/api/admin/sc-shop/orders?status=cancelled", root, ""))
	assert.Equal(t, 2, cancelledOrders.Total)
	pendingOrders := adSlotsDecodeSuccess[adSlotsTestPage[model.SCOrderAdminView]](t, adSlotsRequest(env.router, http.MethodGet,
		"/api/admin/sc-shop/orders?status=pending", root, ""))
	assert.Equal(t, 1, pendingOrders.Total)
	require.Len(t, pendingOrders.Items, 1)
	assert.Equal(t, orderO.Order.Id, pendingOrders.Items[0].Id)
	assert.Equal(t, "sc-other", pendingOrders.Items[0].Username)

	account := adSlotsDecodeSuccess[scAccountResponse](t, adSlotsRequest(env.router, http.MethodGet, "/api/user/sc", buyer, ""))
	assert.Equal(t, scAccountResponse{Balance: 800, LedgerCount: 6}, account)
	var buyerRow model.User
	require.NoError(t, model.DB.Select("quota").First(&buyerRow, buyerID).Error)
	assert.Zero(t, buyerRow.Quota, "SC is an in-site credit and never touches the wallet quota")
	ledgerPage1 := adSlotsDecodeSuccess[adSlotsTestPage[model.SCLedger]](t, adSlotsRequest(env.router, http.MethodGet,
		"/api/user/sc/ledger?page=1&page_size=2", buyer, ""))
	assert.Equal(t, 6, ledgerPage1.Total)
	require.Len(t, ledgerPage1.Items, 2)
	assert.Equal(t, []int64{25, 120}, []int64{ledgerPage1.Items[0].Delta, ledgerPage1.Items[1].Delta})
	assert.Equal(t, model.SCReasonShopRefund, ledgerPage1.Items[0].Reason)
	assert.Equal(t, fmt.Sprintf("order:%d", orderE.Order.Id), ledgerPage1.Items[0].Ref)
	ledgerPage2 := adSlotsDecodeSuccess[adSlotsTestPage[model.SCLedger]](t, adSlotsRequest(env.router, http.MethodGet,
		"/api/user/sc/ledger?page=2&page_size=2", buyer, ""))
	require.Len(t, ledgerPage2.Items, 2)
	assert.Equal(t, []int64{-25, -120}, []int64{ledgerPage2.Items[0].Delta, ledgerPage2.Items[1].Delta})
	assert.Equal(t, model.SCReasonShopPurchase, ledgerPage2.Items[0].Reason)
	assert.Equal(t, fmt.Sprintf("order:%d", orderE.Order.Id), ledgerPage2.Items[0].Ref,
		"purchase and refund share the order ref under different reasons")
	ledgerPage3 := adSlotsDecodeSuccess[adSlotsTestPage[model.SCLedger]](t, adSlotsRequest(env.router, http.MethodGet,
		"/api/user/sc/ledger?page=3&page_size=2", buyer, ""))
	require.Len(t, ledgerPage3.Items, 2)
	assert.Equal(t, []int64{-200, 1000}, []int64{ledgerPage3.Items[0].Delta, ledgerPage3.Items[1].Delta})
}

// ---------------------------------------------------------------------------
// Review reward: first creation is credited once, the repeat is idempotent, the
// daily cap is per buyer and per seller channel, and 0 values disable rewards.
// ---------------------------------------------------------------------------

func scPutReviewConfig(t *testing.T, env *scTestEnv, body string) model.ReviewRewardConfig {
	t.Helper()
	return adSlotsDecodeSuccess[model.ReviewRewardConfig](t, adSlotsRequest(env.router, http.MethodPut,
		"/api/growth/review-config", env.rootToken, body))
}

func TestSCReviewReward(t *testing.T) {
	for _, dialect := range adSlotsTestDialects() {
		t.Run(dialect.name, func(t *testing.T) {
			dsn := os.Getenv(dialect.env)
			if dialect.env != "" && dsn == "" {
				t.Skip("set " + dialect.env + " to run the " + dialect.name + " SC review reward checks")
			}
			runSCReviewReward(t, dialect, dsn)
		})
	}
}

func runSCReviewReward(t *testing.T, dialect adSlotsTestDialect, dsn string) {
	env := setupSCTestEnv(t, dialect.name, dsn)
	root, buyerID, otherID := env.rootToken, env.buyerID, env.otherID

	reviewA := scCreateReview(t, buyerID, 7001, 101)
	reviewB := scCreateReview(t, buyerID, 7001, 102)
	reviewC := scCreateReview(t, buyerID, 7002, 201)
	reviewD := scCreateReview(t, otherID, 7001, 103)

	// The default configuration is 0/0: every reward attempt is a no-op.
	assert.Equal(t, model.ReviewRewardConfig{}, adSlotsDecodeSuccess[model.ReviewRewardConfig](
		t, adSlotsRequest(env.router, http.MethodGet, "/api/growth/review-config", root, "")))
	rewarded, err := model.RewardReviewSC(reviewA.ID, buyerID, 101, 7001)
	require.NoError(t, err)
	assert.False(t, rewarded)
	assert.Zero(t, scAccountBalance(t, buyerID))
	assert.Zero(t, scLedgerCount(t, buyerID))

	// A positive reward with daily limit 0 still disables rewards.
	scPutReviewConfig(t, env, `{"daily_reviews_per_channel":0,"sc_review_reward":25}`)
	rewarded, err = model.RewardReviewSC(reviewA.ID, buyerID, 101, 7001)
	require.NoError(t, err)
	assert.False(t, rewarded)
	assert.Zero(t, scAccountBalance(t, buyerID))
	assert.Zero(t, scLedgerCount(t, buyerID))

	// Enable: 25 SC per first-created review, at most 2 rewarded reviews per
	// buyer per seller channel per day.
	saved := scPutReviewConfig(t, env, `{"daily_reviews_per_channel":2,"sc_review_reward":25}`)
	assert.Equal(t, model.ReviewRewardConfig{DailyReviewsPerChannel: 2, SCReviewReward: 25}, saved)
	assert.Equal(t, saved, adSlotsDecodeSuccess[model.ReviewRewardConfig](
		t, adSlotsRequest(env.router, http.MethodGet, "/api/growth/review-config", root, "")))
	var configOption model.Option
	require.NoError(t, model.DB.Where(&model.Option{Key: model.ReviewRewardConfigOptionKey}).First(&configOption).Error)
	var storedConfig model.ReviewRewardConfig
	require.NoError(t, common.UnmarshalJsonStr(configOption.Value, &storedConfig))
	assert.Equal(t, saved, storedConfig)

	rewarded, err = model.RewardReviewSC(reviewA.ID, buyerID, 101, 7001)
	require.NoError(t, err)
	assert.True(t, rewarded, "first creation of the review earns the reward")
	assert.Equal(t, int64(25), scAccountBalance(t, buyerID))
	assert.EqualValues(t, 1, scLedgerCount(t, buyerID))
	rows := scLedgerRows(t, buyerID)
	require.Len(t, rows, 1)
	assert.Equal(t, int64(25), rows[0].Delta)
	assert.Equal(t, model.SCReasonReviewReward, rows[0].Reason)
	assert.Equal(t, fmt.Sprintf("review:%d", reviewA.ID), rows[0].Ref)
	assert.Equal(t, "Review reward (listing #101)", rows[0].Note)
	assert.Positive(t, rows[0].CreatedAt)

	// Repeating the reward for the same review credits nothing (idempotent ref).
	rewarded, err = model.RewardReviewSC(reviewA.ID, buyerID, 101, 7001)
	require.NoError(t, err)
	assert.False(t, rewarded)
	assert.Equal(t, int64(25), scAccountBalance(t, buyerID))
	assert.EqualValues(t, 1, scLedgerCount(t, buyerID))

	// Second listing of the same seller consumes the second slot of the cap.
	rewarded, err = model.RewardReviewSC(reviewB.ID, buyerID, 102, 7001)
	require.NoError(t, err)
	assert.True(t, rewarded)
	assert.Equal(t, int64(50), scAccountBalance(t, buyerID))
	assert.EqualValues(t, 2, scLedgerCount(t, buyerID))

	// A different seller channel has its own daily budget.
	rewarded, err = model.RewardReviewSC(reviewC.ID, buyerID, 201, 7002)
	require.NoError(t, err)
	assert.True(t, rewarded)
	assert.Equal(t, int64(75), scAccountBalance(t, buyerID))
	assert.EqualValues(t, 3, scLedgerCount(t, buyerID))

	// The cap is per buyer, not global: another buyer gets rewarded for the
	// same seller channel on the same day.
	rewarded, err = model.RewardReviewSC(reviewD.ID, otherID, 103, 7001)
	require.NoError(t, err)
	assert.True(t, rewarded)
	assert.Equal(t, int64(25), scAccountBalance(t, otherID))
	assert.EqualValues(t, 1, scLedgerCount(t, otherID))
	assert.Equal(t, int64(75), scAccountBalance(t, buyerID), "one buyer's reward never touches another buyer's balance")

	// Lower the cap to 1: the buyer already has two rewarded reviews for seller
	// 7001 today, so a new listing of that seller is over the limit and earns
	// nothing; repeated attempts for an already rewarded review also stay no-ops.
	scPutReviewConfig(t, env, `{"daily_reviews_per_channel":1,"sc_review_reward":30}`)
	reviewE := scCreateReview(t, buyerID, 7001, 104)
	rewarded, err = model.RewardReviewSC(reviewE.ID, buyerID, 104, 7001)
	require.NoError(t, err)
	assert.False(t, rewarded, "daily cap reached for this seller channel")
	assert.Equal(t, int64(75), scAccountBalance(t, buyerID))
	assert.EqualValues(t, 3, scLedgerCount(t, buyerID))
	rewarded, err = model.RewardReviewSC(reviewD.ID, otherID, 103, 7001)
	require.NoError(t, err)
	assert.False(t, rewarded)
	assert.Equal(t, int64(25), scAccountBalance(t, otherID))
	assert.EqualValues(t, 1, scLedgerCount(t, otherID))

	// A fresh seller channel for the other buyer with cap 1: the first review
	// earns, the second one on the same seller does not.
	reviewF := scCreateReview(t, otherID, 7002, 202)
	reviewG := scCreateReview(t, otherID, 7002, 203)
	rewarded, err = model.RewardReviewSC(reviewF.ID, otherID, 202, 7002)
	require.NoError(t, err)
	assert.True(t, rewarded)
	assert.Equal(t, int64(55), scAccountBalance(t, otherID))
	assert.EqualValues(t, 2, scLedgerCount(t, otherID))
	rewarded, err = model.RewardReviewSC(reviewG.ID, otherID, 203, 7002)
	require.NoError(t, err)
	assert.False(t, rewarded, "second review on the same seller channel exceeds the daily cap of 1")
	assert.Equal(t, int64(55), scAccountBalance(t, otherID))
	assert.EqualValues(t, 2, scLedgerCount(t, otherID))

	// sc_review_reward 0 disables rewards even with a positive daily cap.
	scPutReviewConfig(t, env, `{"daily_reviews_per_channel":2,"sc_review_reward":0}`)
	reviewH := scCreateReview(t, otherID, 7002, 204)
	rewarded, err = model.RewardReviewSC(reviewH.ID, otherID, 204, 7002)
	require.NoError(t, err)
	assert.False(t, rewarded)
	assert.Equal(t, int64(55), scAccountBalance(t, otherID))
	assert.EqualValues(t, 2, scLedgerCount(t, otherID))

	// Re-enable with a cap of 2: seller 7002 currently has one rewarded review
	// (reviewF), so reviewH fits and reviewG stays blocked by the cap.
	scPutReviewConfig(t, env, `{"daily_reviews_per_channel":2,"sc_review_reward":10}`)
	rewarded, err = model.RewardReviewSC(reviewH.ID, otherID, 204, 7002)
	require.NoError(t, err)
	assert.True(t, rewarded)
	assert.Equal(t, int64(65), scAccountBalance(t, otherID))
	assert.EqualValues(t, 3, scLedgerCount(t, otherID))
	rewarded, err = model.RewardReviewSC(reviewG.ID, otherID, 203, 7002)
	require.NoError(t, err)
	assert.False(t, rewarded)
	assert.Equal(t, int64(65), scAccountBalance(t, otherID))
	assert.EqualValues(t, 3, scLedgerCount(t, otherID))
}

// ---------------------------------------------------------------------------
// Concurrency: no oversell, no overdraw, one refund, one reward.
// ---------------------------------------------------------------------------

func TestSCConcurrency(t *testing.T) {
	for _, dialect := range adSlotsTestDialects() {
		t.Run(dialect.name, func(t *testing.T) {
			dsn := os.Getenv(dialect.env)
			if dialect.env != "" && dsn == "" {
				t.Skip("set " + dialect.env + " to run the " + dialect.name + " SC concurrency checks")
			}
			runSCConcurrency(t, dialect, dsn)
		})
	}
}

func runSCConcurrency(t *testing.T, dialect adSlotsTestDialect, dsn string) {
	env := setupSCTestEnv(t, dialect.name, dsn)
	root, buyer, other := env.rootToken, env.buyerToken, env.otherToken
	buyerID, otherID := env.buyerID, env.otherID

	limited := scCreateItem(t, env, `{"name":"限量券","price_sc":10,"stock":3,"enabled":true,"sort_order":1}`)
	unlimited := scCreateItem(t, env, `{"name":"无限券","price_sc":100,"stock":-1,"enabled":true,"sort_order":2}`)
	scAdjust(t, env, buyerID, 1000, "concurrency float")
	scAdjust(t, env, otherID, 250, "concurrency float")

	var wg sync.WaitGroup

	// 1) 5 concurrent purchases race for 3 units: exactly 3 win, stock hits 0,
	// the balance is debited exactly 3 times and the losers see a clean stock
	// conflict (never a negative stock or a phantom order).
	buyBody := scBody(t, map[string]any{"item_id": limited.Id, "quantity": 1})
	recorders := make([]*httptest.ResponseRecorder, 5)
	for i := range recorders {
		wg.Go(func() {
			recorders[i] = adSlotsRequest(env.router, http.MethodPost, "/api/user/sc-shop/purchase", buyer, buyBody)
		})
	}
	wg.Wait()
	successes := 0
	for i, recorder := range recorders {
		if recorder.Code == http.StatusOK {
			successes++
			continue
		}
		envelope := adSlotsExpectError(t, recorder, http.StatusConflict, "Insufficient SC shop stock")
		assert.Equal(t, "insufficient_stock", envelope.Code, "request %d", i)
	}
	require.Equal(t, 3, successes, "stock 3 admits exactly three concurrent purchases")
	assert.Equal(t, 0, scReloadItem(t, limited.Id).Stock, "the last unit is never oversold")
	assert.Equal(t, int64(970), scAccountBalance(t, buyerID), "only the three winners are debited")
	assert.EqualValues(t, 4, scLedgerCount(t, buyerID), "adjustment + three purchase debits")
	var limitedOrders int64
	require.NoError(t, model.DB.Model(&model.SCOrder{}).Where("item_id = ? AND user_id = ?", limited.Id, buyerID).Count(&limitedOrders).Error)
	assert.EqualValues(t, 3, limitedOrders)
	var limitedTotal int64
	require.NoError(t, model.DB.Model(&model.SCOrder{}).Where("item_id = ?", limited.Id).
		Select("COALESCE(SUM(total_sc), 0)").Scan(&limitedTotal).Error)
	assert.Equal(t, int64(30), limitedTotal)
	assert.Equal(t, scLedgerCount(t, buyerID), int64(1)+limitedOrders, "one purchase ledger row per created order")

	// 2) 5 concurrent purchases race for a 250 SC balance at 100 each with
	// unlimited stock: exactly 2 win, the balance stops at 50 and never goes
	// negative; losers get 402 insufficient_sc.
	buyBody = scBody(t, map[string]any{"item_id": unlimited.Id, "quantity": 1})
	recorders = make([]*httptest.ResponseRecorder, 5)
	for i := range recorders {
		wg.Go(func() {
			recorders[i] = adSlotsRequest(env.router, http.MethodPost, "/api/user/sc-shop/purchase", other, buyBody)
		})
	}
	wg.Wait()
	successes = 0
	for i, recorder := range recorders {
		if recorder.Code == http.StatusOK {
			successes++
			continue
		}
		envelope := adSlotsExpectError(t, recorder, http.StatusPaymentRequired, "Insufficient sharer credits for this purchase.")
		assert.Equal(t, "insufficient_sc", envelope.Code, "request %d", i)
	}
	require.Equal(t, 2, successes, "balance 250 at 100 each admits exactly two concurrent purchases")
	assert.Equal(t, int64(50), scAccountBalance(t, otherID))
	assert.EqualValues(t, 3, scLedgerCount(t, otherID), "adjustment + two purchase debits")
	var otherOrders int64
	require.NoError(t, model.DB.Model(&model.SCOrder{}).Where("item_id = ? AND user_id = ?", unlimited.Id, otherID).Count(&otherOrders).Error)
	assert.EqualValues(t, 2, otherOrders)

	// 3) Two concurrent cancels of one pending order: one wins, one 409, one
	// refund, one ledger row.
	pending := scPurchaseResponseOf(t, env, buyer, unlimited.Id, 1)
	require.Equal(t, int64(870), pending.Balance)
	cancelPath := fmt.Sprintf("/api/admin/sc-shop/orders/%d/cancel", pending.Order.Id)
	recorders = make([]*httptest.ResponseRecorder, 2)
	wg.Go(func() { recorders[0] = adSlotsRequest(env.router, http.MethodPost, cancelPath, root, "") })
	wg.Go(func() { recorders[1] = adSlotsRequest(env.router, http.MethodPost, cancelPath, root, "") })
	wg.Wait()
	successes = 0
	for _, recorder := range recorders {
		if recorder.Code == http.StatusOK {
			successes++
			continue
		}
		adSlotsExpectError(t, recorder, http.StatusConflict, "Only pending SC orders can be cancelled")
	}
	require.Equal(t, 1, successes, "exactly one concurrent cancel may win")
	assert.Equal(t, model.SCOrderStatusCancelled, scReloadOrder(t, pending.Order.Id).Status)
	assert.Equal(t, int64(970), scAccountBalance(t, buyerID), "double cancel refunds exactly once")
	var refundRows int64
	require.NoError(t, model.DB.Model(&model.SCLedger{}).
		Where("user_id = ? AND reason = ? AND ref = ?", buyerID, model.SCReasonShopRefund, fmt.Sprintf("order:%d", pending.Order.Id)).
		Count(&refundRows).Error)
	assert.EqualValues(t, 1, refundRows)
	assert.EqualValues(t, 6, scLedgerCount(t, buyerID), "adjustment + 3 stock-limited buys + this buy + one refund")

	// 4) Fulfil vs cancel race: exactly one terminal state; a fulfilled order
	// keeps the payment, a cancelled one refunds once.
	raced := scPurchaseResponseOf(t, env, buyer, unlimited.Id, 1)
	require.Equal(t, int64(870), raced.Balance)
	fulfillPath := fmt.Sprintf("/api/admin/sc-shop/orders/%d/fulfill", raced.Order.Id)
	cancelPath = fmt.Sprintf("/api/admin/sc-shop/orders/%d/cancel", raced.Order.Id)
	recorders = make([]*httptest.ResponseRecorder, 2)
	wg.Go(func() { recorders[0] = adSlotsRequest(env.router, http.MethodPost, fulfillPath, root, "") })
	wg.Go(func() { recorders[1] = adSlotsRequest(env.router, http.MethodPost, cancelPath, root, "") })
	wg.Wait()
	successes = 0
	for _, recorder := range recorders {
		if recorder.Code == http.StatusOK {
			successes++
			continue
		}
		envelope := adSlotsExpectStatus(t, recorder, http.StatusConflict)
		assert.Contains(t, []string{"Only pending SC orders can be fulfilled", "Only pending SC orders can be cancelled"}, envelope.Message)
	}
	require.Equal(t, 1, successes, "fulfil and cancel must not both apply")
	finalRaced := scReloadOrder(t, raced.Order.Id)
	var racedRefunds int64
	require.NoError(t, model.DB.Model(&model.SCLedger{}).
		Where("user_id = ? AND reason = ? AND ref = ?", buyerID, model.SCReasonShopRefund, fmt.Sprintf("order:%d", raced.Order.Id)).
		Count(&racedRefunds).Error)
	if finalRaced.Status == model.SCOrderStatusFulfilled {
		assert.Positive(t, finalRaced.FulfilledAt)
		assert.Equal(t, int64(870), scAccountBalance(t, buyerID), "a fulfilled order keeps the payment")
		assert.EqualValues(t, 0, racedRefunds)
		assert.EqualValues(t, 7, scLedgerCount(t, buyerID))
	} else {
		require.Equal(t, model.SCOrderStatusCancelled, finalRaced.Status)
		assert.Zero(t, finalRaced.FulfilledAt)
		assert.Equal(t, int64(970), scAccountBalance(t, buyerID), "a cancelled order refunds once")
		assert.EqualValues(t, 1, racedRefunds)
		assert.EqualValues(t, 8, scLedgerCount(t, buyerID))
	}

	// 5) Two concurrent fulfils of one pending order: one wins, one 409, no
	// refund and no second fulfilment side effect.
	balanceBefore := scAccountBalance(t, buyerID)
	doubleFulfil := scPurchaseResponseOf(t, env, buyer, unlimited.Id, 1)
	require.Equal(t, balanceBefore-100, doubleFulfil.Balance)
	fulfillPath = fmt.Sprintf("/api/admin/sc-shop/orders/%d/fulfill", doubleFulfil.Order.Id)
	recorders = make([]*httptest.ResponseRecorder, 2)
	wg.Go(func() { recorders[0] = adSlotsRequest(env.router, http.MethodPost, fulfillPath, root, "") })
	wg.Go(func() { recorders[1] = adSlotsRequest(env.router, http.MethodPost, fulfillPath, root, "") })
	wg.Wait()
	successes = 0
	for _, recorder := range recorders {
		if recorder.Code == http.StatusOK {
			successes++
			continue
		}
		adSlotsExpectError(t, recorder, http.StatusConflict, "Only pending SC orders can be fulfilled")
	}
	require.Equal(t, 1, successes, "exactly one concurrent fulfil may win")
	finalDouble := scReloadOrder(t, doubleFulfil.Order.Id)
	assert.Equal(t, model.SCOrderStatusFulfilled, finalDouble.Status)
	assert.Positive(t, finalDouble.FulfilledAt)
	assert.Equal(t, balanceBefore-100, scAccountBalance(t, buyerID), "double fulfil never moves SC")
	var doubleRefunds int64
	require.NoError(t, model.DB.Model(&model.SCLedger{}).
		Where("user_id = ? AND reason = ? AND ref = ?", buyerID, model.SCReasonShopRefund, fmt.Sprintf("order:%d", doubleFulfil.Order.Id)).
		Count(&doubleRefunds).Error)
	assert.Zero(t, doubleRefunds)

	// 6a) Five concurrent reward calls for the same review: exactly one credits.
	scPutReviewConfig(t, env, `{"daily_reviews_per_channel":5,"sc_review_reward":40}`)
	reviewR1 := scCreateReview(t, otherID, 8001, 301)
	scCreateReview(t, otherID, 8001, 302)
	type rewardResult struct {
		rewarded bool
		err      error
	}
	results := make([]rewardResult, 5)
	for i := range results {
		wg.Go(func() {
			rewarded, err := model.RewardReviewSC(reviewR1.ID, otherID, 301, 8001)
			results[i] = rewardResult{rewarded: rewarded, err: err}
		})
	}
	wg.Wait()
	trueCount, errCount := 0, 0
	for _, result := range results {
		if result.err != nil {
			errCount++
		}
		if result.rewarded {
			trueCount++
		}
	}
	assert.Zero(t, errCount, "concurrent reward attempts must not error: %+v", results)
	require.Equal(t, 1, trueCount, "exactly one concurrent reward for the same review credits")
	assert.Equal(t, int64(90), scAccountBalance(t, otherID))
	assert.EqualValues(t, 4, scLedgerCount(t, otherID))
	var otherRewards int64
	require.NoError(t, model.DB.Model(&model.SCLedger{}).
		Where("user_id = ? AND reason = ?", otherID, model.SCReasonReviewReward).Count(&otherRewards).Error)
	assert.EqualValues(t, 1, otherRewards)

	// 6b) Two concurrent rewards for two listings of the same seller channel
	// under a cap of 1: exactly one review is rewarded and the balance moves
	// once, because the buyer's account row serializes the daily count.
	scPutReviewConfig(t, env, `{"daily_reviews_per_channel":1,"sc_review_reward":40}`)
	reviewB1 := scCreateReview(t, buyerID, 8002, 401)
	reviewB2 := scCreateReview(t, buyerID, 8002, 402)
	buyerBalanceBefore := scAccountBalance(t, buyerID)
	results = make([]rewardResult, 2)
	wg.Go(func() {
		rewarded, err := model.RewardReviewSC(reviewB1.ID, buyerID, 401, 8002)
		results[0] = rewardResult{rewarded: rewarded, err: err}
	})
	wg.Go(func() {
		rewarded, err := model.RewardReviewSC(reviewB2.ID, buyerID, 402, 8002)
		results[1] = rewardResult{rewarded: rewarded, err: err}
	})
	wg.Wait()
	trueCount, errCount = 0, 0
	for _, result := range results {
		if result.err != nil {
			errCount++
		}
		if result.rewarded {
			trueCount++
		}
	}
	assert.Zero(t, errCount, "daily-cap race must not error: %+v", results)
	require.Equal(t, 1, trueCount, "daily cap 1 admits exactly one reward across the seller channel")
	assert.Equal(t, buyerBalanceBefore+40, scAccountBalance(t, buyerID), "only one reward credit is applied")
	var buyerRewards int64
	require.NoError(t, model.DB.Model(&model.SCLedger{}).
		Where("user_id = ? AND reason = ?", buyerID, model.SCReasonReviewReward).Count(&buyerRewards).Error)
	assert.EqualValues(t, 1, buyerRewards)
	for _, review := range []marketplace.ListingReview{reviewB1, reviewB2} {
		rewarded, err := model.RewardReviewSC(review.ID, buyerID, review.ListingID, 8002)
		require.NoError(t, err)
		assert.False(t, rewarded, "replaying either review must not credit again")
	}
	assert.Equal(t, buyerBalanceBefore+40, scAccountBalance(t, buyerID))
	assert.EqualValues(t, 1, buyerRewards)

	// Final invariants: no negative account balance, no invalid stock, and every
	// purchase/refund/reward ledger row is matched by an order or review.
	var negativeBalances int64
	require.NoError(t, model.DB.Model(&model.SCAccount{}).Where("balance < 0").Count(&negativeBalances).Error)
	assert.Zero(t, negativeBalances)
	var invalidStock int64
	require.NoError(t, model.DB.Model(&model.SCShopItem{}).Where("stock < ?", model.SCShopStockUnlimited).Count(&invalidStock).Error)
	assert.Zero(t, invalidStock)
}

// ---------------------------------------------------------------------------
// Real startup migration matrix: fresh database and representative released
// schema, migrated twice, preserving data, indexes and unique constraints.
// ---------------------------------------------------------------------------

func verifySCTableColumns(t *testing.T, db *gorm.DB, dialect, tableName string, table any, expected, bigintColumns, textColumns []string, skipNullable string) {
	t.Helper()
	columns, err := db.Migrator().ColumnTypes(table)
	require.NoError(t, err)
	seen := make(map[string]bool, len(columns))
	for _, column := range columns {
		name := strings.ToLower(column.Name())
		seen[name] = true
		nullable, ok := column.Nullable()
		require.True(t, ok, dialect+": cannot inspect "+tableName+"."+name+" nullability")
		if name != "id" && name != skipNullable {
			assert.False(t, nullable, dialect+": "+tableName+"."+name+" must be NOT NULL")
		}
		_, hasDefault := column.DefaultValue()
		assert.False(t, hasDefault, dialect+": "+tableName+"."+name+" must not carry a database default")
		if slices.Contains(bigintColumns, name) {
			adSlotsAssertBigInt(t, dialect, tableName+"."+name, column.DatabaseTypeName())
		}
		if slices.Contains(textColumns, name) {
			typeName := strings.ToLower(column.DatabaseTypeName())
			assert.True(t, strings.Contains(typeName, "text") || strings.Contains(typeName, "varchar"),
				dialect+": "+tableName+"."+name+" must be a text/varchar column, got "+typeName)
		}
	}
	for _, name := range expected {
		assert.True(t, seen[name], dialect+": missing "+tableName+"."+name)
	}
}

func verifySCSchema(t *testing.T, db *gorm.DB, dialect string) {
	t.Helper()
	for _, table := range []struct {
		name  string
		model any
	}{
		{"mp_sc_accounts", &model.SCAccount{}},
		{"mp_sc_ledger", &model.SCLedger{}},
		{"mp_sc_shop_items", &model.SCShopItem{}},
		{"mp_sc_orders", &model.SCOrder{}},
	} {
		require.True(t, db.Migrator().HasTable(table.model), dialect+": "+table.name+" table missing")
	}
	for _, index := range []struct {
		model any
		name  string
	}{
		{&model.SCLedger{}, "uk_sc_ledger_user_reason_ref"},
		{&model.SCLedger{}, "idx_sc_ledger_ref"},
		{&model.SCLedger{}, "idx_sc_ledger_user_created"},
		{&model.SCOrder{}, "idx_sc_orders_user_status"},
		{&model.SCOrder{}, "idx_sc_orders_status_created"},
		{&model.SCOrder{}, "idx_sc_orders_item"},
	} {
		require.True(t, db.Migrator().HasIndex(index.model, index.name), dialect+": index "+index.name+" missing")
	}

	accountSkip := ""
	if dialect == "sqlite" {
		// SQLite reports the INTEGER PRIMARY KEY alias as nullable in PRAGMA.
		accountSkip = "user_id"
	}
	verifySCTableColumns(t, db, dialect, "mp_sc_accounts", &model.SCAccount{},
		[]string{"user_id", "balance", "updated_at"},
		[]string{"balance"}, nil, accountSkip)
	verifySCTableColumns(t, db, dialect, "mp_sc_ledger", &model.SCLedger{},
		[]string{"id", "user_id", "delta", "reason", "ref", "note", "created_at"},
		[]string{"delta", "created_at"}, []string{"reason", "ref", "note"}, "")
	verifySCTableColumns(t, db, dialect, "mp_sc_shop_items", &model.SCShopItem{},
		[]string{"id", "name", "description", "price_sc", "stock", "enabled", "sort_order", "image_url", "created_at", "updated_at"},
		[]string{"price_sc", "created_at", "updated_at"}, []string{"name", "description", "image_url"}, "")
	verifySCTableColumns(t, db, dialect, "mp_sc_orders", &model.SCOrder{},
		[]string{"id", "user_id", "item_id", "item_name_snapshot", "quantity", "unit_price_sc", "total_sc", "status", "note", "created_at", "updated_at", "fulfilled_by", "fulfilled_at"},
		[]string{"unit_price_sc", "total_sc", "created_at", "updated_at", "fulfilled_by", "fulfilled_at"},
		[]string{"item_name_snapshot", "status", "note"}, "")
}

func TestSCMigrationMatrix(t *testing.T) {
	for _, dialect := range adSlotsTestDialects() {
		for _, upgrade := range []bool{false, true} {
			t.Run(fmt.Sprintf("%s/upgrade=%v", dialect.name, upgrade), func(t *testing.T) {
				dsn := os.Getenv(dialect.env)
				if dialect.env != "" && dsn == "" {
					t.Skip("set " + dialect.env + " to run the " + dialect.name + " SC migration matrix")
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
				common.SessionSecret = "sc-migration-secret"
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
					// table with a row that must survive the SC migration.
					require.NoError(t, db.AutoMigrate(&releasedAuditUser{}))
					released := &releasedAuditUser{
						Username: "released-owner", Password: "placeholder", AffCode: "released-aff", Quota: 1234, AuthVersion: 1,
					}
					require.NoError(t, db.Create(released).Error)
					releasedID = released.Id
				}

				// First startup creates the four SC tables, their indexes and
				// unique constraints.
				require.NoError(t, model.InitDB())
				if initial, err := db.DB(); err == nil {
					require.NoError(t, initial.Close())
				}
				verifySCSchema(t, model.DB, dialect.name)
				if upgrade {
					var releasedRow model.User
					require.NoError(t, model.DB.First(&releasedRow, releasedID).Error)
					assert.Equal(t, "released-owner", releasedRow.Username)
					assert.Equal(t, 1234, releasedRow.Quota)
				}

				buyer := &model.User{
					Username: "migration-buyer", Password: "placeholder", Role: common.RoleCommonUser,
					Status: common.UserStatusEnabled, Group: "default", AffCode: "migration-buyer-aff", AuthVersion: 1,
				}
				require.NoError(t, model.DB.Create(buyer).Error)
				operator := &model.User{
					Username: "migration-operator", Password: "placeholder", Role: common.RoleRootUser,
					Status: common.UserStatusEnabled, Group: "default", AffCode: "migration-operator-aff", AuthVersion: 1,
				}
				require.NoError(t, model.DB.Create(operator).Error)
				buyerID, operatorID := int64(buyer.Id), int64(operator.Id)

				item, err := model.CreateSCShopItem(model.SCShopItem{
					Name: "迁移商品", Description: "migration", PriceSC: 100, Stock: 2, Enabled: true, SortOrder: 1,
				})
				require.NoError(t, err)
				assert.Equal(t, 2, item.Stock)

				grant, err := model.AdjustSC(buyerID, 500, "migration grant")
				require.NoError(t, err)
				assert.Equal(t, int64(500), grant.Balance)

				order1, balance, err := model.PurchaseSCShopItem(buyerID, item.Id, 2)
				require.NoError(t, err)
				assert.Equal(t, int64(200), order1.TotalSC)
				assert.Equal(t, int64(300), balance)
				assert.Equal(t, 0, scReloadItem(t, item.Id).Stock)

				cancelled, err := model.CancelSCOrder(order1.Id, "migration cancel")
				require.NoError(t, err)
				assert.Equal(t, model.SCOrderStatusCancelled, cancelled.Status)
				assert.Equal(t, int64(500), scAccountBalance(t, buyerID))
				assert.Equal(t, 2, scReloadItem(t, item.Id).Stock)

				order2, balance, err := model.PurchaseSCShopItem(buyerID, item.Id, 1)
				require.NoError(t, err)
				assert.Equal(t, int64(400), balance)
				assert.Equal(t, 1, scReloadItem(t, item.Id).Stock)
				fulfilled, err := model.FulfillSCOrder(order2.Id, operatorID, "migration fulfil")
				require.NoError(t, err)
				assert.Equal(t, model.SCOrderStatusFulfilled, fulfilled.Status)

				// A review reward row also survives the restart; the marketplace
				// review table is migrated before the reward is granted.
				require.NoError(t, model.DB.AutoMigrate(&marketplace.ListingReview{}))
				review := scCreateReview(t, buyerID, 7777, 555)
				savedConfig, err := model.SaveReviewRewardConfig(model.ReviewRewardConfig{DailyReviewsPerChannel: 2, SCReviewReward: 25})
				require.NoError(t, err)
				assert.Equal(t, model.ReviewRewardConfig{DailyReviewsPerChannel: 2, SCReviewReward: 25}, savedConfig)
				rewarded, err := model.RewardReviewSC(review.ID, buyerID, 555, 7777)
				require.NoError(t, err)
				assert.True(t, rewarded)
				assert.Equal(t, int64(425), scAccountBalance(t, buyerID))
				assert.EqualValues(t, 5, scLedgerCount(t, buyerID))

				// Second startup: migration must be idempotent and keep data,
				// indexes, unique constraints and the option row intact.
				firstSQL, err := model.DB.DB()
				require.NoError(t, err)
				require.NoError(t, firstSQL.Close())
				require.NoError(t, model.InitDB())
				verifySCSchema(t, model.DB, dialect.name)
				if upgrade {
					var releasedRow model.User
					require.NoError(t, model.DB.First(&releasedRow, releasedID).Error)
					assert.Equal(t, "released-owner", releasedRow.Username)
				}

				assert.Equal(t, int64(425), scAccountBalance(t, buyerID))
				assert.Equal(t, model.SCOrderStatusCancelled, scReloadOrder(t, order1.Id).Status)
				assert.Equal(t, model.SCOrderStatusFulfilled, scReloadOrder(t, order2.Id).Status)
				assert.Equal(t, operatorID, scReloadOrder(t, order2.Id).FulfilledBy)
				assert.Equal(t, "migration fulfil", scReloadOrder(t, order2.Id).Note)
				assert.Equal(t, 1, scReloadItem(t, item.Id).Stock)
				assert.Equal(t, "迁移商品", scReloadItem(t, item.Id).Name)
				assert.EqualValues(t, 5, scLedgerCount(t, buyerID))
				rows := scLedgerRows(t, buyerID)
				require.Len(t, rows, 5)
				assert.Equal(t, []string{
					model.SCReasonAdminAdjust, model.SCReasonShopPurchase, model.SCReasonShopRefund,
					model.SCReasonShopPurchase, model.SCReasonReviewReward,
				}, []string{rows[0].Reason, rows[1].Reason, rows[2].Reason, rows[3].Reason, rows[4].Reason})
				assert.Equal(t, fmt.Sprintf("review:%d", review.ID), rows[4].Ref)
				assert.Equal(t, int64(25), rows[4].Delta)
				order1Ref := fmt.Sprintf("order:%d", order1.Id)
				assert.Equal(t, order1Ref, rows[1].Ref)
				assert.Equal(t, order1Ref, rows[2].Ref, "purchase and refund share the order ref under different reasons")

				var configOption model.Option
				require.NoError(t, model.DB.Where(&model.Option{Key: model.ReviewRewardConfigOptionKey}).First(&configOption).Error)
				var storedConfig model.ReviewRewardConfig
				require.NoError(t, common.UnmarshalJsonStr(configOption.Value, &storedConfig))
				assert.Equal(t, savedConfig, storedConfig)

				// Unique constraints survived the re-migration.
				now := common.GetTimestamp()
				require.Error(t, model.DB.Create(&model.SCAccount{UserId: buyerID, Balance: 0, UpdatedAt: now}).Error,
					dialect.name+": mp_sc_accounts.user_id must stay unique")
				require.Error(t, model.DB.Create(&model.SCLedger{
					UserId: buyerID, Delta: 1, Reason: model.SCReasonReviewReward,
					Ref: fmt.Sprintf("review:%d", review.ID), Note: "", CreatedAt: now,
				}).Error, dialect.name+": mp_sc_ledger (user_id, reason, ref) must stay unique")
				require.Error(t, model.DB.Create(&model.SCLedger{
					UserId: buyerID, Delta: 1, Reason: model.SCReasonShopRefund,
					Ref: order1Ref, Note: "", CreatedAt: now,
				}).Error, dialect.name+": refund ref uniqueness must survive")

				// A fresh purchase/cancel still works on the migrated database.
				order3, balance, err := model.PurchaseSCShopItem(buyerID, item.Id, 1)
				require.NoError(t, err)
				assert.Equal(t, int64(325), balance)
				assert.Equal(t, 0, scReloadItem(t, item.Id).Stock)
				cancelled3, err := model.CancelSCOrder(order3.Id, "")
				require.NoError(t, err)
				assert.Equal(t, model.SCOrderStatusCancelled, cancelled3.Status)
				assert.Equal(t, int64(425), scAccountBalance(t, buyerID))
				assert.Equal(t, 1, scReloadItem(t, item.Id).Stock)
			})
		}
	}
}
