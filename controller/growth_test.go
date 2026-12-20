package controller

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/i18n"
	"github.com/QuantumNous/new-api/middleware"
	"github.com/QuantumNous/new-api/model"

	"github.com/gin-gonic/gin"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"gorm.io/gorm"
)

// Growth tier and growth value tests.
//
// TestGrowthTierAPI, TestGrowthValueAndHistory and TestGrowthMigrationMatrix
// run against every configured dialect (SQLite always; MySQL 8 / PostgreSQL 16
// when TEST_MYSQL_DSN / TEST_POSTGRES_DSN are set). Seeding, validation,
// permissions and PAT scopes run on SQLite. Shared HTTP envelope, dialect,
// session and column helpers live in ad_slots_test.go, sidebar_ads_test.go,
// sc_test.go and access_token_audit_test.go.
//
// Contracts asserted here:
//   - mp_growth_tiers is seeded with Lv.1..Lv.5 (0/100/500/2000/10000) only
//     when empty; restarts, repeated EnsureGrowthTiers calls and any existing
//     operator row never overwrite the configured tiers
//   - PUT /api/growth/tiers validates and replaces the complete list in one
//     transaction (delete/update/insert), trims text, reuses freed levels and
//     audits growth.tiers.update with only count and levels
//   - growth = sum over the user's success TopUps of floor(money_cents / 100),
//     with exact decimal money conversion, per-order flooring, non-success
//     statuses excluded and other users isolated
//   - tier/next tier/progress boundaries (0/99/100/500/2000/10000, above top,
//     no tiers), history ordering/pagination/ownership and own-only reads
//   - authorization (anonymous 401, common/admin PUT 403, root read/write) and
//     PAT scopes (wallet:read for every growth read, option:write for PUT)
//   - real InitDB twice on fresh and upgraded databases per dialect: schema
//     columns/indexes without database defaults, level uniqueness, default
//     seed, retained pre-upgrade rows and custom tiers across restarts

type growthTestEnv struct {
	router     *gin.Engine
	rootToken  string
	adminToken string
	buyerToken string
	otherToken string
	rootID     int64
	adminID    int64
	buyerID    int64
	otherID    int64
}

type growthTiersResult struct {
	Tiers []model.GrowthTierView `json:"tiers"`
}

func newGrowthTestRouter() *gin.Engine {
	gin.SetMode(gin.TestMode)
	router := gin.New()
	api := router.Group("/api")
	api.GET("/growth/tiers", middleware.UserAuth(), GetGrowthTiers)
	growthRoot := api.Group("/growth", middleware.RootAuth())
	growthRoot.PUT("/tiers", UpdateGrowthTiers)
	growthRoot.POST("/adjust", AdminAdjustGrowth)
	growthRoot.GET("/medals", GetGrowthMedals)
	growthRoot.PUT("/medals", UpdateGrowthMedals)
	growthRoot.GET("/free-window", GetFreeWindowConfig)
	growthRoot.PUT("/free-window", UpdateFreeWindowConfig)
	growthRoot.POST("/free-window/reset", ResetFreeWindow)

	userRoute := api.Group("/user", middleware.UserAuth())
	userRoute.GET("/growth", GetUserGrowth)
	userRoute.GET("/growth/history", GetUserGrowthHistory)
	userRoute.GET("/growth/adjustments", GetUserGrowthAdjustments)
	userRoute.GET("/free-window", GetFreeWindow)
	userRoute.POST("/free-window/start", StartFreeWindow)
	userRoute.POST("/free-window/renew", RenewFreeWindow)
	return router
}

func setupGrowthTestEnv(t *testing.T, kind, dsn string) *growthTestEnv {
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
	common.SessionSecret = "growth-test-secret"
	common.IsMasterNode = true
	require.NoError(t, i18n.Init())
	require.NoError(t, db.AutoMigrate(
		&model.User{},
		&model.UserSession{},
		&model.UserAccessToken{},
		&model.AuditLog{},
		&model.Option{},
		&model.TopUp{},
		&model.GrowthTier{},
		&model.GrowthAdjustment{},
		&model.GrowthMedal{},
		&model.OwnedMedal{},
		&model.FreeWindow{},
		&model.VanityNumber{},
		&model.SCAccount{},
		&model.SCLedger{},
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

	env := &growthTestEnv{router: newGrowthTestRouter()}
	root, rootToken := createSidebarAdsSessionUser(t, "growth-root", common.RoleRootUser)
	admin, adminToken := createSidebarAdsSessionUser(t, "growth-admin", common.RoleAdminUser)
	buyer, buyerToken := createSidebarAdsSessionUser(t, "growth-buyer", common.RoleCommonUser)
	other, otherToken := createSidebarAdsSessionUser(t, "growth-other", common.RoleCommonUser)
	env.rootID, env.rootToken = int64(root.Id), rootToken
	env.adminID, env.adminToken = int64(admin.Id), adminToken
	env.buyerID, env.buyerToken = int64(buyer.Id), buyerToken
	env.otherID, env.otherToken = int64(other.Id), otherToken
	return env
}

var growthTopUpSeq atomic.Int64

func growthSeedTopUp(t *testing.T, userID int64, money float64, status string, createTime int64) string {
	t.Helper()
	tradeNo := fmt.Sprintf("growth-topup-%d-%d", userID, growthTopUpSeq.Add(1))
	if createTime == 0 {
		createTime = common.GetTimestamp()
	}
	require.NoError(t, model.DB.Create(&model.TopUp{
		UserId:       int(userID),
		Money:        money,
		TradeNo:      tradeNo,
		Status:       status,
		CreateTime:   createTime,
		CompleteTime: createTime,
	}).Error)
	return tradeNo
}

func growthNewUser(t *testing.T, username string) (int64, string) {
	t.Helper()
	user, token := createSidebarAdsSessionUser(t, username, common.RoleCommonUser)
	return int64(user.Id), token
}

func growthDefaultTierViews() []model.GrowthTierView {
	return []model.GrowthTierView{
		{Level: 1, Name: "Lv.1", MinGrowth: 0, Benefits: ""},
		{Level: 2, Name: "Lv.2", MinGrowth: 100, Benefits: ""},
		{Level: 3, Name: "Lv.3", MinGrowth: 500, Benefits: ""},
		{Level: 4, Name: "Lv.4", MinGrowth: 2000, Benefits: ""},
		{Level: 5, Name: "Lv.5", MinGrowth: 10000, Benefits: ""},
	}
}

func growthDefaultTierAt(level int) model.GrowthTierView {
	return growthDefaultTierViews()[level-1]
}

func growthGetTiers(t *testing.T, env *growthTestEnv, token string) []model.GrowthTierView {
	t.Helper()
	result := adSlotsDecodeSuccess[growthTiersResult](t,
		adSlotsRequest(env.router, http.MethodGet, "/api/growth/tiers", token, ""))
	require.NotNil(t, result.Tiers)
	return result.Tiers
}

func growthPutTiers(t *testing.T, env *growthTestEnv, token, body string) growthTiersResult {
	t.Helper()
	return adSlotsDecodeSuccess[growthTiersResult](t,
		adSlotsRequest(env.router, http.MethodPut, "/api/growth/tiers", token, body))
}

func growthGet(t *testing.T, env *growthTestEnv, token string) model.UserGrowthView {
	t.Helper()
	return adSlotsDecodeSuccess[model.UserGrowthView](t,
		adSlotsRequest(env.router, http.MethodGet, "/api/user/growth", token, ""))
}

func growthHistory(t *testing.T, env *growthTestEnv, token, query string) adSlotsTestPage[model.GrowthHistoryItem] {
	t.Helper()
	return adSlotsDecodeSuccess[adSlotsTestPage[model.GrowthHistoryItem]](t,
		adSlotsRequest(env.router, http.MethodGet, "/api/user/growth/history"+query, token, ""))
}

func growthAudits(t *testing.T, action string) []model.AuditLog {
	t.Helper()
	audits := make([]model.AuditLog, 0)
	require.NoError(t, model.DB.Where("action = ?", action).Order("id ASC").Find(&audits).Error)
	return audits
}

// growthAuditLevels decodes the levels audit parameter from its stored JSON
// form; MySQL/PostgreSQL JSON columns may normalize spacing inside arrays.
func growthAuditLevels(t *testing.T, params model.AuditFields) []int {
	t.Helper()
	encoded := adSlotsAuditParam(t, params, "levels")
	var levels []int
	require.NoError(t, common.UnmarshalJsonStr(encoded, &levels), encoded)
	return levels
}

func growthTierLevels(tiers []model.GrowthTierView) []int {
	levels := make([]int, len(tiers))
	for i := range tiers {
		levels[i] = tiers[i].Level
	}
	return levels
}

// ---------------------------------------------------------------------------
// Tier configuration API: defaults, replacement with trim/delete/update/insert,
// audit redaction, freed-level reuse and the documented boundaries.
// ---------------------------------------------------------------------------

func TestGrowthTierAPI(t *testing.T) {
	for _, dialect := range adSlotsTestDialects() {
		t.Run(dialect.name, func(t *testing.T) {
			dsn := os.Getenv(dialect.env)
			if dialect.env != "" && dsn == "" {
				t.Skip("set " + dialect.env + " to run the " + dialect.name + " growth tier API checks")
			}
			runGrowthTierAPI(t, dialect, dsn)
		})
	}
}

func runGrowthTierAPI(t *testing.T, dialect adSlotsTestDialect, dsn string) {
	env := setupGrowthTestEnv(t, dialect.name, dsn)
	require.NoError(t, model.EnsureGrowthTiers())

	resetViews := growthDefaultTierViews()
	assert.Equal(t, resetViews, growthGetTiers(t, env, env.buyerToken))
	assert.Equal(t, resetViews, growthGetTiers(t, env, env.rootToken))
	assert.Equal(t, resetViews, growthGetTiers(t, env, env.adminToken))

	var seeded []model.GrowthTier
	require.NoError(t, model.DB.Order("level ASC").Find(&seeded).Error)
	require.Len(t, seeded, 5)
	seededByLevel := make(map[int]model.GrowthTier, len(seeded))
	for i := range seeded {
		seededByLevel[seeded[i].Level] = seeded[i]
	}

	// Replace 5 seeded tiers with levels 1, 3 and 7; names/benefits are trimmed.
	putBody := scBody(t, map[string]any{"tiers": []map[string]any{
		{"level": 1, "name": " Starter ", "min_growth": 0, "benefits": "  Welcome  "},
		{"level": 3, "name": "Explorer", "min_growth": 200, "benefits": ""},
		{"level": 7, "name": "Legend", "min_growth": 1000, "benefits": " Priority support "},
	}})
	saved := growthPutTiers(t, env, env.rootToken, putBody)
	expectedSaved := []model.GrowthTierView{
		{Level: 1, Name: "Starter", MinGrowth: 0, Benefits: "Welcome"},
		{Level: 3, Name: "Explorer", MinGrowth: 200, Benefits: ""},
		{Level: 7, Name: "Legend", MinGrowth: 1000, Benefits: "Priority support"},
	}
	assert.Equal(t, expectedSaved, saved.Tiers)
	assert.Equal(t, expectedSaved, growthGetTiers(t, env, env.buyerToken))
	assert.Equal(t, expectedSaved, growthGetTiers(t, env, env.rootToken))

	var rows []model.GrowthTier
	require.NoError(t, model.DB.Order("level ASC").Find(&rows).Error)
	require.Len(t, rows, 3, "levels 2, 4 and 5 must be deleted")
	assert.Equal(t, seededByLevel[1].Id, rows[0].Id, "level 1 must be updated in place")
	assert.Equal(t, seededByLevel[1].CreatedAt, rows[0].CreatedAt)
	assert.Equal(t, seededByLevel[3].Id, rows[1].Id, "level 3 must be updated in place")
	assert.Equal(t, seededByLevel[3].CreatedAt, rows[1].CreatedAt)
	assert.Greater(t, rows[2].Id, seededByLevel[5].Id, "level 7 must be inserted")

	audits := growthAudits(t, "growth.tiers.update")
	require.Len(t, audits, 1)
	audit := audits[0]
	assert.Equal(t, int(env.rootID), audit.UserId)
	assert.Equal(t, common.RoleRootUser, audit.ActorRole)
	assert.True(t, audit.Success)
	require.NotNil(t, audit.Other.Op)
	assert.Equal(t, "growth.tiers.update", audit.Other.Op.Action)
	assert.Equal(t, "3", adSlotsAuditParam(t, audit.Other.Op.Params, "count"))
	assert.Equal(t, []int{1, 3, 7}, growthAuditLevels(t, audit.Other.Op.Params))
	rawAudit, err := common.Marshal(audit.Other)
	require.NoError(t, err)
	for _, text := range []string{"Starter", "Explorer", "Legend", "Welcome", "Priority support"} {
		assert.NotContains(t, string(rawAudit), text, "audit must carry only count and levels")
	}

	// Replacing with a subset deletes rows; a later replacement can reuse the
	// freed level without tripping the unique index.
	subset := growthPutTiers(t, env, env.rootToken, scBody(t, map[string]any{"tiers": []map[string]any{
		{"level": 2, "name": "Rising", "min_growth": 0, "benefits": ""},
		{"level": 3, "name": "Explorer", "min_growth": 100, "benefits": "Updated"},
	}}))
	assert.Equal(t, []int{2, 3}, growthTierLevels(subset.Tiers))
	assert.Equal(t, []model.GrowthTierView{
		{Level: 2, Name: "Rising", MinGrowth: 0, Benefits: ""},
		{Level: 3, Name: "Explorer", MinGrowth: 100, Benefits: "Updated"},
	}, subset.Tiers)

	reused := growthPutTiers(t, env, env.rootToken, scBody(t, map[string]any{"tiers": []map[string]any{
		{"level": 1, "name": "Restart", "min_growth": 0, "benefits": ""},
		{"level": 2, "name": "Rising", "min_growth": 100, "benefits": ""},
		{"level": 3, "name": "Explorer", "min_growth": 200, "benefits": ""},
	}}))
	assert.Equal(t, []int{1, 2, 3}, growthTierLevels(reused.Tiers))
	var reusedRows []model.GrowthTier
	require.NoError(t, model.DB.Order("level ASC").Find(&reusedRows).Error)
	require.Len(t, reusedRows, 3)
	assert.NotEqual(t, seededByLevel[1].Id, reusedRows[0].Id, "a deleted level is reinserted with a new row")
	assert.Equal(t, "Rising", reusedRows[1].Name, "an existing level keeps its row")
	assert.Equal(t, "Explorer", reusedRows[2].Name, "an existing level keeps its row")

	// Boundaries: 20 tiers, 50-rune name, 500-rune benefits, level 99 and
	// min_growth 1e12 are all accepted and persisted.
	maxTiers := make([]model.GrowthTierInput, 0, model.GrowthMaxTiers)
	for i := 1; i < model.GrowthMaxTiers; i++ {
		maxTiers = append(maxTiers, model.GrowthTierInput{
			Level: i, Name: fmt.Sprintf("Tier %d", i), MinGrowth: int64(i-1) * 10,
		})
	}
	maxTiers = append(maxTiers, model.GrowthTierInput{
		Level:     99,
		Name:      strings.Repeat("N", model.GrowthMaxNameRunes),
		MinGrowth: model.GrowthMaxMinGrowth,
		Benefits:  strings.Repeat("B", model.GrowthMaxBenefitsRunes),
	})
	savedMax := growthPutTiers(t, env, env.rootToken, scBody(t, map[string]any{"tiers": maxTiers}))
	require.Len(t, savedMax.Tiers, model.GrowthMaxTiers)
	assert.Equal(t, 99, savedMax.Tiers[19].Level)
	assert.Equal(t, model.GrowthMaxMinGrowth, savedMax.Tiers[19].MinGrowth)
	assert.Len(t, savedMax.Tiers[19].Name, model.GrowthMaxNameRunes)
	assert.Len(t, savedMax.Tiers[19].Benefits, model.GrowthMaxBenefitsRunes)
	assert.Equal(t, savedMax.Tiers, growthGetTiers(t, env, env.buyerToken))
	var tierCount int64
	require.NoError(t, model.DB.Model(&model.GrowthTier{}).Count(&tierCount).Error)
	assert.Equal(t, int64(model.GrowthMaxTiers), tierCount)

	audits = growthAudits(t, "growth.tiers.update")
	require.Len(t, audits, 4)
	latest := audits[3]
	require.NotNil(t, latest.Other.Op)
	assert.Equal(t, "20", adSlotsAuditParam(t, latest.Other.Op.Params, "count"))
	assert.Equal(t, growthTierLevels(savedMax.Tiers), growthAuditLevels(t, latest.Other.Op.Params))
}

// ---------------------------------------------------------------------------
// Growth value, tier boundaries, progress, history and ownership.
// ---------------------------------------------------------------------------

func TestGrowthValueAndHistory(t *testing.T) {
	for _, dialect := range adSlotsTestDialects() {
		t.Run(dialect.name, func(t *testing.T) {
			dsn := os.Getenv(dialect.env)
			if dialect.env != "" && dsn == "" {
				t.Skip("set " + dialect.env + " to run the " + dialect.name + " growth value checks")
			}
			runGrowthValueAndHistory(t, dialect, dsn)
		})
	}
}

func runGrowthValueAndHistory(t *testing.T, dialect adSlotsTestDialect, dsn string) {
	env := setupGrowthTestEnv(t, dialect.name, dsn)
	require.NoError(t, model.EnsureGrowthTiers())

	// Tier and progress boundaries against the seeded 0/100/500/2000/10000 tiers.
	boundaries := []struct {
		name         string
		topups       []float64
		wantGrowth   int64
		wantTier     int
		wantNext     int
		wantProgress model.GrowthProgress
	}{
		{"no topups", nil, 0, 1, 2, model.GrowthProgress{Current: 0, Span: 100, Remaining: 100, ToNext: 100, Percent: 0}},
		{"99 growth", []float64{99.99}, 99, 1, 2, model.GrowthProgress{Current: 99, Span: 100, Remaining: 1, ToNext: 1, Percent: 99}},
		{"100 growth enters Lv.2", []float64{100.00}, 100, 2, 3, model.GrowthProgress{Current: 0, Span: 400, Remaining: 400, ToNext: 400, Percent: 0}},
		{"250 growth floors percent", []float64{250.50}, 250, 2, 3, model.GrowthProgress{Current: 150, Span: 400, Remaining: 250, ToNext: 250, Percent: 37}},
		{"500 growth enters Lv.3", []float64{500.00}, 500, 3, 4, model.GrowthProgress{Current: 0, Span: 1500, Remaining: 1500, ToNext: 1500, Percent: 0}},
		{"2000 growth enters Lv.4", []float64{2000.00}, 2000, 4, 5, model.GrowthProgress{Current: 0, Span: 8000, Remaining: 8000, ToNext: 8000, Percent: 0}},
		{"10000 growth reaches Lv.5", []float64{10000.00}, 10000, 5, 0, model.GrowthProgress{Current: 0, Span: 0, Remaining: 0, ToNext: 0, Percent: 100}},
		{"above Lv.5 stays at top", []float64{12345.67}, 12345, 5, 0, model.GrowthProgress{Current: 2345, Span: 0, Remaining: 0, ToNext: 0, Percent: 100}},
	}
	for i, tc := range boundaries {
		t.Run(tc.name, func(t *testing.T) {
			userID, token := growthNewUser(t, fmt.Sprintf("gb%d", i))
			for j, money := range tc.topups {
				growthSeedTopUp(t, userID, money, common.TopUpStatusSuccess, int64(100+j))
			}
			view := growthGet(t, env, token)
			assert.Equal(t, tc.wantGrowth, view.Growth)
			if tc.wantTier == 0 {
				assert.Nil(t, view.Tier)
			} else {
				require.NotNil(t, view.Tier)
				expectedTier := growthDefaultTierAt(tc.wantTier)
				assert.Equal(t, &expectedTier, view.Tier)
			}
			if tc.wantNext == 0 {
				assert.Nil(t, view.NextTier)
			} else {
				require.NotNil(t, view.NextTier)
				expectedNext := growthDefaultTierAt(tc.wantNext)
				assert.Equal(t, &expectedNext, view.NextTier)
			}
			assert.Equal(t, tc.wantProgress, view.Progress)
		})
	}

	// Exact decimal conversion and per-order flooring:
	// 1.99 -> 1, 0.99 -> 0, 0.01 -> 0, 29.99 -> 29, 19.99 -> 19, 0.10/0.20/0.29 -> 0.
	// The two 0.99 top-ups never combine into one growth point.
	calcID, calcToken := growthNewUser(t, "gcalc")
	type topupCase struct {
		money      float64
		status     string
		createTime int64
		cents      int64
		growth     int64
		tradeNo    string
	}
	calcTopUps := []topupCase{
		{money: 1.99, status: common.TopUpStatusSuccess, createTime: 100, cents: 199, growth: 1},
		{money: 0.99, status: common.TopUpStatusSuccess, createTime: 200, cents: 99, growth: 0},
		{money: 0.99, status: common.TopUpStatusSuccess, createTime: 300, cents: 99, growth: 0},
		{money: 0.01, status: common.TopUpStatusSuccess, createTime: 400, cents: 1, growth: 0},
		{money: 29.99, status: common.TopUpStatusSuccess, createTime: 500, cents: 2999, growth: 29},
		{money: 19.99, status: common.TopUpStatusSuccess, createTime: 600, cents: 1999, growth: 19},
		{money: 0.10, status: common.TopUpStatusSuccess, createTime: 700, cents: 10, growth: 0},
		{money: 0.20, status: common.TopUpStatusSuccess, createTime: 800, cents: 20, growth: 0},
		{money: 0.29, status: common.TopUpStatusSuccess, createTime: 900, cents: 29, growth: 0},
		{money: 500.00, status: common.TopUpStatusPending, createTime: 1000},
		{money: 500.00, status: common.TopUpStatusFailed, createTime: 1100},
		{money: 500.00, status: common.TopUpStatusExpired, createTime: 1200},
		{money: 500.00, status: "", createTime: 1300},
	}
	for i := range calcTopUps {
		calcTopUps[i].tradeNo = growthSeedTopUp(t, calcID, calcTopUps[i].money, calcTopUps[i].status, calcTopUps[i].createTime)
	}
	const calcGrowth, calcCents int64 = 49, 5455
	totalGrowth, err := model.GetUserGrowthValue(calcID)
	require.NoError(t, err)
	assert.Equal(t, calcGrowth, totalGrowth)

	calcView := growthGet(t, env, calcToken)
	assert.Equal(t, calcGrowth, calcView.Growth)
	require.NotNil(t, calcView.Tier)
	require.NotNil(t, calcView.NextTier)
	assert.Equal(t, growthDefaultTierAt(1), *calcView.Tier)
	assert.Equal(t, growthDefaultTierAt(2), *calcView.NextTier)
	assert.Equal(t, model.GrowthProgress{Current: 49, Span: 100, Remaining: 51, ToNext: 51, Percent: 49}, calcView.Progress)

	// History: only success top-ups, newest first (created_at DESC, id DESC),
	// each with exact cents and earned growth; zero-growth orders are included.
	expectedOrder := make([]topupCase, 0, len(calcTopUps))
	for i := len(calcTopUps) - 1; i >= 0; i-- {
		if calcTopUps[i].status == common.TopUpStatusSuccess {
			expectedOrder = append(expectedOrder, calcTopUps[i])
		}
	}
	assertHistoryPage := func(t *testing.T, page adSlotsTestPage[model.GrowthHistoryItem], expected []topupCase) {
		t.Helper()
		require.Len(t, page.Items, len(expected))
		for i, want := range expected {
			item := page.Items[i]
			assert.Positive(t, item.Id)
			assert.Equal(t, want.tradeNo, item.TradeNo)
			assert.Equal(t, want.cents, item.MoneyCents)
			assert.Equal(t, want.growth, item.Growth)
			assert.Equal(t, want.createTime, item.CreatedAt)
		}
	}

	page1 := growthHistory(t, env, calcToken, "?page=1&page_size=4")
	assert.Equal(t, 1, page1.Page)
	assert.Equal(t, 4, page1.PageSize)
	assert.Equal(t, len(expectedOrder), page1.Total)
	assertHistoryPage(t, page1, expectedOrder[0:4])

	page2 := growthHistory(t, env, calcToken, "?page=2&page_size=4")
	assert.Equal(t, 2, page2.Page)
	assertHistoryPage(t, page2, expectedOrder[4:8])

	page2Legacy := growthHistory(t, env, calcToken, "?p=2&page_size=4")
	assert.Equal(t, page2, page2Legacy, "p and page must address the same page")

	page3 := growthHistory(t, env, calcToken, "?page=3&page_size=4")
	assertHistoryPage(t, page3, expectedOrder[8:9])

	clamped := growthHistory(t, env, calcToken, "?page_size=500")
	assert.Equal(t, 100, clamped.PageSize, "page_size is capped at 100")
	assertHistoryPage(t, clamped, expectedOrder)

	beyond := growthHistory(t, env, calcToken, "?page=99&page_size=4")
	assert.Equal(t, len(expectedOrder), beyond.Total)
	assert.NotNil(t, beyond.Items)
	assert.Empty(t, beyond.Items)

	var sumGrowth, sumCents int64
	for _, item := range clamped.Items {
		sumGrowth += item.Growth
		sumCents += item.MoneyCents
	}
	assert.Equal(t, calcGrowth, sumGrowth, "history growth must sum to the user's growth")
	assert.Equal(t, calcCents, sumCents, "history cents must sum to the exact top-up cents")

	// Another user's top-ups never leak into this user's growth or history.
	otherID, otherToken := growthNewUser(t, "gother")
	growthSeedTopUp(t, otherID, 1000.00, common.TopUpStatusSuccess, 50)
	otherView := growthGet(t, env, otherToken)
	assert.Equal(t, int64(1000), otherView.Growth)
	assert.Equal(t, model.GrowthProgress{Current: 500, Span: 1500, Remaining: 1000, ToNext: 1000, Percent: 33}, otherView.Progress)
	otherHistory := growthHistory(t, env, otherToken, "?page_size=10")
	assert.Equal(t, 1, otherHistory.Total)
	require.Len(t, otherHistory.Items, 1)
	assert.Equal(t, int64(100000), otherHistory.Items[0].MoneyCents)
	assert.Equal(t, int64(1000), otherHistory.Items[0].Growth)
	assert.Equal(t, calcGrowth, growthGet(t, env, calcToken).Growth)
	assert.Equal(t, len(expectedOrder), growthHistory(t, env, calcToken, "?page_size=10").Total)

	// No configured tiers: the user has no tier and no next tier, progress is
	// zero except for the raw current growth.
	require.NoError(t, model.DB.Where("1 = 1").Delete(&model.GrowthTier{}).Error)
	assert.Equal(t, []model.GrowthTierView{}, growthGetTiers(t, env, env.buyerToken))
	noTier := growthGet(t, env, calcToken)
	assert.Equal(t, calcGrowth, noTier.Growth)
	assert.Nil(t, noTier.Tier)
	assert.Nil(t, noTier.NextTier)
	assert.Equal(t, model.GrowthProgress{Current: calcGrowth, Span: 0, Remaining: 0, ToNext: 0, Percent: 0}, noTier.Progress)
}

// ---------------------------------------------------------------------------
// Seeding: defaults only when the table is empty, idempotent, never overwrites
// operator edits.
// ---------------------------------------------------------------------------

func TestGrowthSeedIdempotence(t *testing.T) {
	env := setupGrowthTestEnv(t, "sqlite", "")

	// Before the startup seed runs the table is empty and the API reports [].
	assert.Equal(t, []model.GrowthTierView{}, growthGetTiers(t, env, env.buyerToken))

	require.NoError(t, model.EnsureGrowthTiers())
	first, err := model.ListGrowthTiers()
	require.NoError(t, err)
	assert.Equal(t, growthDefaultTierViews(), model.GrowthTierViews(first))
	for i := range first {
		assert.Positive(t, first[i].Id)
		assert.Positive(t, first[i].CreatedAt)
		assert.Equal(t, first[i].CreatedAt, first[i].UpdatedAt)
		assert.Empty(t, first[i].Benefits)
	}

	// A repeated seed is a no-op: rows, ids and timestamps are untouched.
	require.NoError(t, model.EnsureGrowthTiers())
	second, err := model.ListGrowthTiers()
	require.NoError(t, err)
	assert.Equal(t, first, second)

	// Operator edits survive later startups.
	saved := growthPutTiers(t, env, env.rootToken, scBody(t, map[string]any{"tiers": []map[string]any{
		{"level": 4, "name": " Custom ", "min_growth": 0, "benefits": " Only tier "},
		{"level": 9, "name": "Top", "min_growth": 500, "benefits": ""},
	}}))
	require.Len(t, saved.Tiers, 2)
	require.NoError(t, model.EnsureGrowthTiers())
	afterEdit, err := model.ListGrowthTiers()
	require.NoError(t, err)
	assert.Equal(t, saved.Tiers, model.GrowthTierViews(afterEdit), "EnsureGrowthTiers must not overwrite operator edits")

	// Any existing row skips seeding, even when the table holds no defaults.
	require.NoError(t, model.DB.Where("1 = 1").Delete(&model.GrowthTier{}).Error)
	require.NoError(t, model.DB.Create(&model.GrowthTier{Level: 6, Name: "Solo", MinGrowth: 77, CreatedAt: 1, UpdatedAt: 1}).Error)
	require.NoError(t, model.EnsureGrowthTiers())
	solo, err := model.ListGrowthTiers()
	require.NoError(t, err)
	require.Len(t, solo, 1)
	assert.Equal(t, 6, solo[0].Level)
	assert.Equal(t, "Solo", solo[0].Name)
}

// ---------------------------------------------------------------------------
// Tier payload validation and the authorization matrix.
// ---------------------------------------------------------------------------

func TestGrowthTierValidationAndPermissions(t *testing.T) {
	env := setupGrowthTestEnv(t, "sqlite", "")
	require.NoError(t, model.EnsureGrowthTiers())
	seeded, err := model.ListGrowthTiers()
	require.NoError(t, err)
	require.Len(t, seeded, 5)

	overName := strings.Repeat("n", model.GrowthMaxNameRunes+1)
	overBenefits := strings.Repeat("b", model.GrowthMaxBenefitsRunes+1)
	tooMany := make([]model.GrowthTierInput, model.GrowthMaxTiers+1)
	for i := range tooMany {
		tooMany[i] = model.GrowthTierInput{Level: i + 1, Name: fmt.Sprintf("Tier %d", i+1), MinGrowth: int64(i) * 10}
	}
	tiersBody := func(tiers ...model.GrowthTierInput) string {
		return scBody(t, map[string]any{"tiers": tiers})
	}
	invalid := []struct {
		name    string
		body    string
		message string
	}{
		{"malformed json", `{"tiers":`, "Invalid growth tiers payload"},
		{"null body", `null`, "Invalid growth tiers payload"},
		{"wrong tiers type", `{"tiers":"bad"}`, "Invalid growth tiers payload"},
		{"wrong tiers object", `{"tiers":{}}`, "Invalid growth tiers payload"},
		{"fractional level", `{"tiers":[{"level":1.5,"name":"A","min_growth":0,"benefits":""}]}`, "Invalid growth tiers payload"},
		{"string level", `{"tiers":[{"level":"1","name":"A","min_growth":0,"benefits":""}]}`, "Invalid growth tiers payload"},
		{"string min_growth", `{"tiers":[{"level":1,"name":"A","min_growth":"0","benefits":""}]}`, "Invalid growth tiers payload"},
		{"empty list", `{"tiers":[]}`, "tiers must contain between 1 and 20 entries"},
		{"missing list", `{}`, "tiers must contain between 1 and 20 entries"},
		{"too many tiers", scBody(t, map[string]any{"tiers": tooMany}), "tiers must contain between 1 and 20 entries"},
		{"level zero", tiersBody(model.GrowthTierInput{Level: 0, Name: "A", MinGrowth: 0}), "level at index 1 must be between 1 and 99"},
		{"missing level", tiersBody(model.GrowthTierInput{Name: "A", MinGrowth: 0}), "level at index 1 must be between 1 and 99"},
		{"level over 99", tiersBody(model.GrowthTierInput{Level: 100, Name: "A", MinGrowth: 0}), "level at index 1 must be between 1 and 99"},
		{"duplicate level", tiersBody(
			model.GrowthTierInput{Level: 2, Name: "A", MinGrowth: 0},
			model.GrowthTierInput{Level: 2, Name: "B", MinGrowth: 100},
		), "tier levels must be strictly ascending without duplicates"},
		{"descending level", tiersBody(
			model.GrowthTierInput{Level: 3, Name: "A", MinGrowth: 0},
			model.GrowthTierInput{Level: 2, Name: "B", MinGrowth: 100},
		), "tier levels must be strictly ascending without duplicates"},
		{"first tier nonzero", tiersBody(model.GrowthTierInput{Level: 1, Name: "A", MinGrowth: 100}), "the first tier must start at min_growth 0"},
		{"negative min_growth", tiersBody(model.GrowthTierInput{Level: 1, Name: "A", MinGrowth: -1}), "min_growth at index 1 must not be negative"},
		{"non-increasing min_growth", tiersBody(
			model.GrowthTierInput{Level: 1, Name: "A", MinGrowth: 0},
			model.GrowthTierInput{Level: 2, Name: "B", MinGrowth: 0},
		), "min_growth at index 2 must be greater than the previous tier"},
		{"third tier not increasing", tiersBody(
			model.GrowthTierInput{Level: 1, Name: "A", MinGrowth: 0},
			model.GrowthTierInput{Level: 2, Name: "B", MinGrowth: 100},
			model.GrowthTierInput{Level: 3, Name: "C", MinGrowth: 100},
		), "min_growth at index 3 must be greater than the previous tier"},
		{"min_growth over limit", tiersBody(
			model.GrowthTierInput{Level: 1, Name: "A", MinGrowth: 0},
			model.GrowthTierInput{Level: 2, Name: "B", MinGrowth: model.GrowthMaxMinGrowth + 1},
		), "min_growth at index 2 must not exceed 1000000000000"},
		{"blank name", tiersBody(model.GrowthTierInput{Level: 1, Name: "   ", MinGrowth: 0}), "name at index 1 must be 1 to 50 characters"},
		{"missing name", tiersBody(model.GrowthTierInput{Level: 1, MinGrowth: 0}), "name at index 1 must be 1 to 50 characters"},
		{"long name", tiersBody(model.GrowthTierInput{Level: 1, Name: overName, MinGrowth: 0}), "name at index 1 must be 1 to 50 characters"},
		{"long benefits", tiersBody(model.GrowthTierInput{Level: 1, Name: "A", MinGrowth: 0, Benefits: overBenefits}), "benefits at index 1 must not exceed 500 characters"},
	}
	for _, tc := range invalid {
		t.Run("invalid "+tc.name, func(t *testing.T) {
			adSlotsExpectError(t, adSlotsRequest(env.router, http.MethodPut, "/api/growth/tiers", env.rootToken, tc.body),
				http.StatusBadRequest, tc.message)
		})
	}
	afterInvalid, err := model.ListGrowthTiers()
	require.NoError(t, err)
	assert.Equal(t, seeded, afterInvalid, "rejected tier payloads must not change stored tiers")
	assert.Empty(t, growthAudits(t, "growth.tiers.update"), "rejected tier payloads must not be audited")

	// Anonymous requests are unauthenticated on every growth route.
	validBody := tiersBody(model.GrowthTierInput{Level: 1, Name: "Lv.1", MinGrowth: 0})
	anonymousRoutes := []struct{ method, path, body string }{
		{http.MethodGet, "/api/growth/tiers", ""},
		{http.MethodPut, "/api/growth/tiers", validBody},
		{http.MethodGet, "/api/user/growth", ""},
		{http.MethodGet, "/api/user/growth/history", ""},
		{http.MethodGet, "/api/user/growth/adjustments", ""},
		{http.MethodPost, "/api/growth/adjust", `{"user_id":1,"delta":10}`},
		{http.MethodGet, "/api/growth/medals", ""},
		{http.MethodPut, "/api/growth/medals", `{"medals":[]}`},
	}
	for _, route := range anonymousRoutes {
		t.Run("anonymous "+route.method+" "+route.path, func(t *testing.T) {
			adSlotsExpectStatus(t, adSlotsRequest(env.router, route.method, route.path, "", route.body), http.StatusUnauthorized)
		})
	}

	// Tier writes and growth adjustments are root-only: common and admin
	// tokens get 403 and change nothing.
	for _, token := range []string{env.buyerToken, env.adminToken} {
		adSlotsExpectError(t, adSlotsRequest(env.router, http.MethodPut, "/api/growth/tiers", token, validBody),
			http.StatusForbidden, "Unauthorized, insufficient privileges")
		adSlotsExpectError(t, adSlotsRequest(env.router, http.MethodPost, "/api/growth/adjust", token,
			scBody(t, map[string]any{"user_id": env.buyerID, "delta": 10})),
			http.StatusForbidden, "Unauthorized, insufficient privileges")
		adSlotsExpectError(t, adSlotsRequest(env.router, http.MethodPut, "/api/growth/medals", token,
			`{"medals":[]}`), http.StatusForbidden, "Unauthorized, insufficient privileges")
	}
	afterDenied, err := model.ListGrowthTiers()
	require.NoError(t, err)
	assert.Equal(t, seeded, afterDenied)

	// Every signed-in role (common, admin, root) may read tiers, growth and history.
	for _, token := range []string{env.buyerToken, env.adminToken, env.rootToken} {
		assert.Equal(t, growthDefaultTierViews(), growthGetTiers(t, env, token))
		view := growthGet(t, env, token)
		assert.Zero(t, view.Growth)
		require.NotNil(t, view.Tier)
		assert.Equal(t, growthDefaultTierAt(1), *view.Tier)
		require.NotNil(t, view.NextTier)
		assert.Equal(t, growthDefaultTierAt(2), *view.NextTier)
		history := growthHistory(t, env, token, "")
		assert.Zero(t, history.Total)
		assert.NotNil(t, history.Items)
		assert.Empty(t, history.Items)
		adjustments := growthAdjustments(t, env, token, "")
		assert.Zero(t, adjustments.Total)
		assert.NotNil(t, adjustments.Items)
		assert.Empty(t, adjustments.Items)
	}

	// Root can save the replacement.
	saved := growthPutTiers(t, env, env.rootToken, tiersBody(model.GrowthTierInput{Level: 1, Name: "Lv.1", MinGrowth: 0, Benefits: "Updated"}))
	assert.Equal(t, []model.GrowthTierView{{Level: 1, Name: "Lv.1", MinGrowth: 0, Benefits: "Updated"}}, saved.Tiers)
	assert.Equal(t, saved.Tiers, growthGetTiers(t, env, env.buyerToken))
	require.Len(t, growthAudits(t, "growth.tiers.update"), 1)
}

// ---------------------------------------------------------------------------
// PAT scopes: every growth read needs wallet:read, tier writes need option:write;
// wallet scopes do not grant operator writes and option scopes do not grant
// growth reads.
// ---------------------------------------------------------------------------

func TestGrowthPATScopes(t *testing.T) {
	env := setupGrowthTestEnv(t, "sqlite", "")
	require.NoError(t, model.EnsureGrowthTiers())
	growthSeedTopUp(t, env.buyerID, 1.00, common.TopUpStatusSuccess, 100)

	buyerRead, _ := createScopedAccessToken(t, int(env.buyerID), 0, "wallet:read")
	buyerWrite, _ := createScopedAccessToken(t, int(env.buyerID), 0, "wallet:write")
	buyerWrong, _ := createScopedAccessToken(t, int(env.buyerID), 0, "profile:read")
	rootOptionRead, _ := createScopedAccessToken(t, int(env.rootID), 0, "option:read")
	rootOptionWrite, _ := createScopedAccessToken(t, int(env.rootID), 0, "option:write")
	rootWalletRead, _ := createScopedAccessToken(t, int(env.rootID), 0, "wallet:read")

	expectScopeDenied := func(t *testing.T, recorder *httptest.ResponseRecorder, scope string) {
		t.Helper()
		adSlotsExpectStatus(t, recorder, http.StatusForbidden)
		assert.Contains(t, recorder.Body.String(), `"code":"ACCESS_TOKEN_SCOPE_DENIED"`)
		assert.Contains(t, recorder.Body.String(), "The access token lacks the required permission: "+scope)
	}

	// Growth reads (tiers, summary, history) all need wallet:read.
	assert.Equal(t, growthDefaultTierViews(), growthGetTiers(t, env, buyerRead))
	assert.Equal(t, int64(1), growthGet(t, env, buyerRead).Growth)
	assert.Equal(t, 1, growthHistory(t, env, buyerRead, "").Total)
	assert.Zero(t, growthAdjustments(t, env, buyerRead, "").Total)
	assert.Equal(t, growthDefaultTierViews(), growthGetTiers(t, env, rootWalletRead))
	for _, token := range []string{buyerWrite, buyerWrong, rootOptionRead} {
		expectScopeDenied(t, adSlotsRequest(env.router, http.MethodGet, "/api/growth/tiers", token, ""), "wallet:read")
		expectScopeDenied(t, adSlotsRequest(env.router, http.MethodGet, "/api/user/growth", token, ""), "wallet:read")
		expectScopeDenied(t, adSlotsRequest(env.router, http.MethodGet, "/api/user/growth/history", token, ""), "wallet:read")
		expectScopeDenied(t, adSlotsRequest(env.router, http.MethodGet, "/api/user/growth/adjustments", token, ""), "wallet:read")
	}

	// Tier writes need option:write; wallet scopes never grant operator writes.
	validBody := scBody(t, map[string]any{"tiers": []map[string]any{
		{"level": 1, "name": "Lv.1", "min_growth": 0, "benefits": "PAT"},
	}})
	expectScopeDenied(t, adSlotsRequest(env.router, http.MethodPut, "/api/growth/tiers", rootOptionRead, validBody), "option:write")
	expectScopeDenied(t, adSlotsRequest(env.router, http.MethodPut, "/api/growth/tiers", rootWalletRead, validBody), "option:write")
	assert.NotNil(t, growthGetMedals(t, env, rootOptionRead), "option:read lists the medal configuration")
	expectScopeDenied(t, adSlotsRequest(env.router, http.MethodGet, "/api/growth/medals", rootWalletRead, ""), "option:read")
	medalBody := growthMedalBody(t, map[string]any{"code": "pat", "name": "PAT", "min_growth": 0, "enabled": true})
	expectScopeDenied(t, adSlotsRequest(env.router, http.MethodPut, "/api/growth/medals", rootOptionRead, medalBody), "option:write")
	expectScopeDenied(t, adSlotsRequest(env.router, http.MethodPut, "/api/growth/medals", rootWalletRead, medalBody), "option:write")
	// The free window follows the same split: the operator configuration needs
	// option scopes, the caller's own window needs wallet scopes.
	assert.Equal(t, model.FreeWindowDefaultHours, freeWindowGetConfig(t, env, rootOptionRead).Hours)
	expectScopeDenied(t, adSlotsRequest(env.router, http.MethodGet, "/api/growth/free-window", rootWalletRead, ""), "option:read")
	windowBody := freeWindowBody(t, false, 5, 0, []string{"free-model"})
	expectScopeDenied(t, adSlotsRequest(env.router, http.MethodPut, "/api/growth/free-window", rootOptionRead, windowBody), "option:write")
	expectScopeDenied(t, adSlotsRequest(env.router, http.MethodPost, "/api/growth/free-window/reset", rootWalletRead,
		scBody(t, map[string]any{"user_id": env.buyerID})), "option:write")
	expectScopeDenied(t, adSlotsRequest(env.router, http.MethodGet, "/api/user/free-window", buyerWrite, ""), "wallet:read")
	expectScopeDenied(t, adSlotsRequest(env.router, http.MethodPost, "/api/user/free-window/start", buyerRead, ""), "wallet:write")
	adSlotsDecodeSuccess[model.FreeWindowState](t,
		adSlotsRequest(env.router, http.MethodGet, "/api/user/free-window", buyerRead, ""))
	adjustBody := scBody(t, map[string]any{"user_id": env.buyerID, "delta": 5})
	expectScopeDenied(t, adSlotsRequest(env.router, http.MethodPost, "/api/growth/adjust", rootOptionRead, adjustBody), "option:write")
	expectScopeDenied(t, adSlotsRequest(env.router, http.MethodPost, "/api/growth/adjust", rootWalletRead, adjustBody), "option:write")
	// A common user's token is rejected by the root-only role check first.
	for _, token := range []string{buyerRead, buyerWrite} {
		adSlotsExpectError(t, adSlotsRequest(env.router, http.MethodPut, "/api/growth/tiers", token, validBody),
			http.StatusForbidden, "Unauthorized, insufficient privileges")
	}
	seeded, err := model.ListGrowthTiers()
	require.NoError(t, err)
	assert.Equal(t, growthDefaultTierViews(), model.GrowthTierViews(seeded), "denied tier writes must not change the stored tiers")

	saved := growthPutTiers(t, env, rootOptionWrite, validBody)
	assert.Equal(t, []model.GrowthTierView{{Level: 1, Name: "Lv.1", MinGrowth: 0, Benefits: "PAT"}}, saved.Tiers)
	// option:write also covers a growth adjustment; the token's owner is the
	// operator of record.
	adjusted := growthPostAdjust(t, env, rootOptionWrite, adjustBody)
	assert.Equal(t, int64(6), adjusted.Growth)

	// Browser sessions still work alongside tokens, and the adjustment made
	// through the PAT is visible to the buyer it applied to.
	assert.Equal(t, saved.Tiers, growthGetTiers(t, env, env.buyerToken))
	assert.Equal(t, int64(6), growthGet(t, env, env.buyerToken).Growth)
}

// ---------------------------------------------------------------------------
// Migration matrix: real InitDB twice on fresh and upgraded databases, schema,
// seed, unique index, retained data and core API matrix.
// ---------------------------------------------------------------------------

func verifyGrowthSchema(t *testing.T, db *gorm.DB, dialect string) {
	t.Helper()
	require.True(t, db.Migrator().HasTable(&model.GrowthTier{}), dialect+": mp_growth_tiers table missing")
	require.True(t, db.Migrator().HasIndex(&model.GrowthTier{}, "idx_growth_tier_level"), dialect+": unique index idx_growth_tier_level missing")
	verifySCTableColumns(t, db, dialect, "mp_growth_tiers", &model.GrowthTier{},
		[]string{"id", "level", "name", "min_growth", "benefits", "created_at", "updated_at"},
		[]string{"min_growth", "created_at", "updated_at"},
		[]string{"name", "benefits"}, "")
	require.True(t, db.Migrator().HasTable(&model.GrowthAdjustment{}), dialect+": mp_growth_adjustments table missing")
	require.True(t, db.Migrator().HasIndex(&model.GrowthAdjustment{}, "idx_growth_adjustment_ref"), dialect+": unique index idx_growth_adjustment_ref missing")
	verifySCTableColumns(t, db, dialect, "mp_growth_adjustments", &model.GrowthAdjustment{},
		[]string{"id", "user_id", "delta", "reason", "operator_id", "ref", "created_at"},
		[]string{"user_id", "delta", "operator_id", "created_at"},
		[]string{"reason", "ref"}, "")
	require.True(t, db.Migrator().HasTable(&model.VanityNumber{}), dialect+": mp_vanity_numbers table missing")
	require.True(t, db.Migrator().HasIndex(&model.VanityNumber{}, "idx_vanity_number"), dialect+": unique index idx_vanity_number missing")
	verifySCTableColumns(t, db, dialect, "mp_vanity_numbers", &model.VanityNumber{},
		[]string{"id", "number", "user_id", "listing_id", "tier_code", "pattern", "price_sc", "created_at"},
		[]string{"user_id", "listing_id", "price_sc", "created_at"},
		[]string{"number", "tier_code", "pattern"}, "")
	require.True(t, db.Migrator().HasTable(&model.OwnedMedal{}), dialect+": mp_owned_medals table missing")
	require.True(t, db.Migrator().HasIndex(&model.OwnedMedal{}, "idx_owned_medal_user_code"), dialect+": unique index idx_owned_medal_user_code missing")
	verifySCTableColumns(t, db, dialect, "mp_owned_medals", &model.OwnedMedal{},
		[]string{"id", "user_id", "code", "order_id", "created_at"},
		[]string{"user_id", "order_id", "created_at"}, []string{"code"}, "")
	require.True(t, db.Migrator().HasTable(&model.FreeWindow{}), dialect+": mp_free_windows table missing")
	require.True(t, db.Migrator().HasIndex(&model.FreeWindow{}, "idx_free_window_user"), dialect+": unique index idx_free_window_user missing")
	verifySCTableColumns(t, db, dialect, "mp_free_windows", &model.FreeWindow{},
		[]string{"id", "user_id", "week_key", "starts_at", "expires_at", "created_at", "updated_at"},
		[]string{"user_id", "starts_at", "expires_at", "created_at", "updated_at"},
		[]string{"week_key"}, "")
	require.True(t, db.Migrator().HasTable(&model.GrowthMedal{}), dialect+": mp_growth_medals table missing")
	require.True(t, db.Migrator().HasIndex(&model.GrowthMedal{}, "idx_growth_medal_code"), dialect+": unique index idx_growth_medal_code missing")
	verifySCTableColumns(t, db, dialect, "mp_growth_medals", &model.GrowthMedal{},
		[]string{"id", "code", "name", "description", "icon", "min_growth", "sort", "enabled", "created_at", "updated_at"},
		[]string{"min_growth", "sort", "created_at", "updated_at"},
		[]string{"code", "name", "description", "icon"}, "")
}

func TestGrowthMigrationMatrix(t *testing.T) {
	for _, dialect := range adSlotsTestDialects() {
		for _, upgrade := range []bool{false, true} {
			t.Run(fmt.Sprintf("%s/upgrade=%v", dialect.name, upgrade), func(t *testing.T) {
				dsn := os.Getenv(dialect.env)
				if dialect.env != "" && dsn == "" {
					t.Skip("set " + dialect.env + " to run the " + dialect.name + " growth migration matrix")
				}
				runGrowthMigrationMatrix(t, dialect, upgrade, dsn)
			})
		}
	}
}

func runGrowthMigrationMatrix(t *testing.T, dialect adSlotsTestDialect, upgrade bool, dsn string) {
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
	common.SessionSecret = "growth-migration-secret"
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

	// Upgrade: a representative pre-upgrade database with users, top-ups and an
	// option row that must survive the migration and feed growth after it.
	preBuyerID := int64(0)
	preTradeNos := make([]string, 0)
	preOptionKey := "growth.pre_upgrade_keep"
	if upgrade {
		require.NoError(t, db.AutoMigrate(&releasedAuditUser{}, &model.TopUp{}, &model.Option{}))
		buyer := &releasedAuditUser{Username: "growth-pre-buyer", Password: "placeholder", AffCode: "growth-pre-buyer-aff", Quota: 4321, AuthVersion: 1}
		require.NoError(t, db.Create(buyer).Error)
		preBuyerID = int64(buyer.Id)
		for i, money := range []float64{19.99, 0.99} {
			tradeNo := fmt.Sprintf("growth-pre-topup-%d", i+1)
			preTradeNos = append(preTradeNos, tradeNo)
			require.NoError(t, db.Create(&model.TopUp{
				UserId: buyer.Id, Money: money, TradeNo: tradeNo, Status: common.TopUpStatusSuccess,
				CreateTime: int64(100 + i), CompleteTime: int64(100 + i),
			}).Error)
		}
		require.NoError(t, db.Create(&model.TopUp{
			UserId: buyer.Id, Money: 50, TradeNo: "growth-pre-pending", Status: common.TopUpStatusPending, CreateTime: 150,
		}).Error)
		require.NoError(t, db.Create(&model.TopUp{
			UserId: buyer.Id, Money: 50, TradeNo: "growth-pre-failed", Status: common.TopUpStatusFailed, CreateTime: 151,
		}).Error)
		require.NoError(t, db.Create(&model.Option{Key: preOptionKey, Value: "keep-me"}).Error)
	}
	require.False(t, db.Migrator().HasTable(&model.GrowthTier{}), "mp_growth_tiers must not pre-exist before migration")

	// First startup creates mp_growth_tiers, its unique index and the default seed.
	require.NoError(t, model.InitDB())
	if initial, err := db.DB(); err == nil {
		require.NoError(t, initial.Close())
	}
	model.LOG_DB = model.DB
	require.NoError(t, model.MigrateAuditLogs())
	verifyGrowthSchema(t, model.DB, dialect.name)
	seeded, err := model.ListGrowthTiers()
	require.NoError(t, err)
	assert.Equal(t, growthDefaultTierViews(), model.GrowthTierViews(seeded))
	require.Len(t, seeded, 5)

	require.Error(t, model.DB.Create(&model.GrowthTier{Level: 1, Name: "Duplicate", MinGrowth: 0, CreatedAt: 1, UpdatedAt: 1}).Error,
		dialect.name+": mp_growth_tiers.level must stay unique")
	var seededCount int64
	require.NoError(t, model.DB.Model(&model.GrowthTier{}).Count(&seededCount).Error)
	assert.Equal(t, int64(5), seededCount)

	verifyPreUpgradeRows := func() {
		if !upgrade {
			return
		}
		var buyer model.User
		require.NoError(t, model.DB.First(&buyer, preBuyerID).Error)
		assert.Equal(t, "growth-pre-buyer", buyer.Username)
		assert.Equal(t, 4321, buyer.Quota)
		for _, tradeNo := range preTradeNos {
			var count int64
			require.NoError(t, model.DB.Model(&model.TopUp{}).Where("trade_no = ?", tradeNo).Count(&count).Error)
			assert.Equal(t, int64(1), count, "pre-upgrade top-up must survive")
		}
		var option model.Option
		require.NoError(t, model.DB.Where(&model.Option{Key: preOptionKey}).First(&option).Error)
		assert.Equal(t, "keep-me", option.Value)
		growth, err := model.GetUserGrowthValue(preBuyerID)
		require.NoError(t, err)
		assert.Equal(t, int64(19), growth, "19.99 -> 19 growth, 0.99/pending/failed earn 0")
	}
	verifyPreUpgradeRows()

	if upgrade {
		// With the seeded tiers the pre-upgrade buyer is 19 points into Lv.1.
		view, err := model.GetUserGrowth(preBuyerID)
		require.NoError(t, err)
		assert.Equal(t, int64(19), view.Growth)
		require.NotNil(t, view.Tier)
		assert.Equal(t, growthDefaultTierAt(1), *view.Tier)
		require.NotNil(t, view.NextTier)
		assert.Equal(t, growthDefaultTierAt(2), *view.NextTier)
		assert.Equal(t, model.GrowthProgress{Current: 19, Span: 100, Remaining: 81, ToNext: 81, Percent: 19}, view.Progress)
	}

	// Core API matrix over the migrated database.
	env := &growthTestEnv{router: newGrowthTestRouter()}
	root, rootToken := createSidebarAdsSessionUser(t, "growth-mig-root", common.RoleRootUser)
	apiBuyer, buyerToken := createSidebarAdsSessionUser(t, "growth-mig-buyer", common.RoleCommonUser)
	apiOther, otherToken := createSidebarAdsSessionUser(t, "growth-mig-other", common.RoleCommonUser)
	env.rootID, env.rootToken = int64(root.Id), rootToken
	env.buyerID, env.buyerToken = int64(apiBuyer.Id), buyerToken
	env.otherID, env.otherToken = int64(apiOther.Id), otherToken

	assert.Equal(t, growthDefaultTierViews(), growthGetTiers(t, env, buyerToken))
	apiTopUps := []struct {
		money      float64
		status     string
		createTime int64
		cents      int64
		growth     int64
	}{
		{money: 0.99, status: common.TopUpStatusSuccess, createTime: 101, cents: 99, growth: 0},
		{money: 4.99, status: common.TopUpStatusSuccess, createTime: 102, cents: 499, growth: 4},
		{money: 100.00, status: common.TopUpStatusSuccess, createTime: 103, cents: 10000, growth: 100},
	}
	for i := range apiTopUps {
		growthSeedTopUp(t, env.buyerID, apiTopUps[i].money, apiTopUps[i].status, apiTopUps[i].createTime)
	}
	growthSeedTopUp(t, env.buyerID, 77.00, common.TopUpStatusPending, 104)
	growthSeedTopUp(t, env.otherID, 1000.00, common.TopUpStatusSuccess, 105)

	expectedSeedGrowth := model.UserGrowthView{
		Growth:   104,
		Tier:     &model.GrowthTierView{Level: 2, Name: "Lv.2", MinGrowth: 100, Benefits: ""},
		NextTier: &model.GrowthTierView{Level: 3, Name: "Lv.3", MinGrowth: 500, Benefits: ""},
		Progress: model.GrowthProgress{Current: 4, Span: 400, Remaining: 396, ToNext: 396, Percent: 1},
		Medals:   []model.GrowthMedalView{},
	}
	assert.Equal(t, expectedSeedGrowth, growthGet(t, env, buyerToken))

	history := growthHistory(t, env, buyerToken, "?page_size=10")
	assert.Equal(t, 3, history.Total)
	require.Len(t, history.Items, 3)
	for i := range history.Items {
		want := apiTopUps[2-i]
		assert.Positive(t, history.Items[i].Id)
		assert.Equal(t, want.cents, history.Items[i].MoneyCents)
		assert.Equal(t, want.growth, history.Items[i].Growth)
		assert.Equal(t, want.createTime, history.Items[i].CreatedAt)
		assert.NotEmpty(t, history.Items[i].TradeNo)
	}
	assert.Equal(t, int64(1000), growthGet(t, env, otherToken).Growth)

	// Operator replacement: growth now maps to the custom thresholds.
	customBody := scBody(t, map[string]any{"tiers": []map[string]any{
		{"level": 1, "name": "Seedling", "min_growth": 0, "benefits": ""},
		{"level": 2, "name": "Builder", "min_growth": 50, "benefits": "Custom benefit"},
		{"level": 5, "name": "Elite", "min_growth": 500, "benefits": ""},
	}})
	saved := growthPutTiers(t, env, rootToken, customBody)
	expectedCustom := []model.GrowthTierView{
		{Level: 1, Name: "Seedling", MinGrowth: 0, Benefits: ""},
		{Level: 2, Name: "Builder", MinGrowth: 50, Benefits: "Custom benefit"},
		{Level: 5, Name: "Elite", MinGrowth: 500, Benefits: ""},
	}
	assert.Equal(t, expectedCustom, saved.Tiers)
	assert.Equal(t, saved.Tiers, growthGetTiers(t, env, buyerToken))
	expectedCustomGrowth := model.UserGrowthView{
		Growth:   104,
		Tier:     &model.GrowthTierView{Level: 2, Name: "Builder", MinGrowth: 50, Benefits: "Custom benefit"},
		NextTier: &model.GrowthTierView{Level: 5, Name: "Elite", MinGrowth: 500, Benefits: ""},
		Progress: model.GrowthProgress{Current: 54, Span: 450, Remaining: 396, ToNext: 396, Percent: 12},
		Medals:   []model.GrowthMedalView{},
	}
	assert.Equal(t, expectedCustomGrowth, growthGet(t, env, buyerToken))
	audits := growthAudits(t, "growth.tiers.update")
	require.Len(t, audits, 1)
	require.NotNil(t, audits[0].Other.Op)
	assert.Equal(t, "growth.tiers.update", audits[0].Other.Op.Action)
	assert.Equal(t, "3", adSlotsAuditParam(t, audits[0].Other.Op.Params, "count"))
	assert.Equal(t, []int{1, 2, 5}, growthAuditLevels(t, audits[0].Other.Op.Params))
	apiBuyerID := env.buyerID

	// Second startup: migration is idempotent, the operator's tiers are not
	// replaced by the default seed and all rows, indexes and audit survive.
	firstSQL, err := model.DB.DB()
	require.NoError(t, err)
	require.NoError(t, firstSQL.Close())
	require.NoError(t, model.InitDB())
	model.LOG_DB = model.DB
	verifyGrowthSchema(t, model.DB, dialect.name)

	restartedTiers, err := model.ListGrowthTiers()
	require.NoError(t, err)
	assert.Equal(t, expectedCustom, model.GrowthTierViews(restartedTiers), "restart must not overwrite operator tiers")
	require.Error(t, model.DB.Create(&model.GrowthTier{Level: 1, Name: "Duplicate", MinGrowth: 0, CreatedAt: 1, UpdatedAt: 1}).Error,
		dialect.name+": mp_growth_tiers.level must stay unique after restart")
	verifyPreUpgradeRows()
	var customCount int64
	require.NoError(t, model.DB.Model(&model.GrowthTier{}).Count(&customCount).Error)
	assert.Equal(t, int64(3), customCount)
	restartedGrowth, err := model.GetUserGrowth(apiBuyerID)
	require.NoError(t, err)
	assert.Equal(t, expectedCustomGrowth, restartedGrowth, "top-ups survive the restart and map to the persisted tiers")
	require.Len(t, growthAudits(t, "growth.tiers.update"), 1, "tier audit must survive the restart")
	if upgrade {
		view, err := model.GetUserGrowth(preBuyerID)
		require.NoError(t, err)
		assert.Equal(t, int64(19), view.Growth)
		require.NotNil(t, view.Tier)
		assert.Equal(t, expectedCustom[0], *view.Tier)
		require.NotNil(t, view.NextTier)
		assert.Equal(t, expectedCustom[1], *view.NextTier)
		assert.Equal(t, model.GrowthProgress{Current: 19, Span: 50, Remaining: 31, ToNext: 31, Percent: 38}, view.Progress)
	}

	// Fresh operations after the restart use the persisted custom tiers.
	afterID, afterToken := growthNewUser(t, "growth-mig-after")
	growthSeedTopUp(t, afterID, 5.00, common.TopUpStatusSuccess, 200)
	expectedAfter := model.UserGrowthView{
		Growth:   5,
		Tier:     &model.GrowthTierView{Level: 1, Name: "Seedling", MinGrowth: 0, Benefits: ""},
		NextTier: &model.GrowthTierView{Level: 2, Name: "Builder", MinGrowth: 50, Benefits: "Custom benefit"},
		Progress: model.GrowthProgress{Current: 5, Span: 50, Remaining: 45, ToNext: 45, Percent: 10},
		Medals:   []model.GrowthMedalView{},
	}
	assert.Equal(t, expectedAfter, growthGet(t, env, afterToken))
	assert.Equal(t, 1, growthHistory(t, env, afterToken, "?page_size=10").Total)
}

// ---------------------------------------------------------------------------
// Manual adjustments: operator-only writes, the non-negative guard, stacking on
// top-up growth, own-only reads, ordering/pagination and the audit trail.
// ---------------------------------------------------------------------------

func growthPostAdjust(
	t *testing.T,
	env *growthTestEnv,
	token, body string,
) model.GrowthAdjustmentResult {
	t.Helper()
	return adSlotsDecodeSuccess[model.GrowthAdjustmentResult](t,
		adSlotsRequest(env.router, http.MethodPost, "/api/growth/adjust", token, body))
}

func growthAdjustments(
	t *testing.T,
	env *growthTestEnv,
	token, query string,
) adSlotsTestPage[model.GrowthAdjustmentItem] {
	t.Helper()
	return adSlotsDecodeSuccess[adSlotsTestPage[model.GrowthAdjustmentItem]](t,
		adSlotsRequest(env.router, http.MethodGet, "/api/user/growth/adjustments"+query, token, ""))
}

func TestGrowthAdjustments(t *testing.T) {
	for _, dialect := range adSlotsTestDialects() {
		t.Run(dialect.name, func(t *testing.T) {
			dsn := os.Getenv(dialect.env)
			if dialect.env != "" && dsn == "" {
				t.Skip("set " + dialect.env + " to run the " + dialect.name + " growth adjustment checks")
			}
			runGrowthAdjustments(t, dialect, dsn)
		})
	}
}

func runGrowthAdjustments(t *testing.T, dialect adSlotsTestDialect, dsn string) {
	env := setupGrowthTestEnv(t, dialect.name, dsn)
	require.NoError(t, model.EnsureGrowthTiers())

	userID, token := growthNewUser(t, "gadj")

	// A user with no top-ups starts at zero and can be granted growth; the
	// reason is trimmed and the ledger row keeps its own ref.
	grant := growthPostAdjust(t, env, env.rootToken, scBody(t, map[string]any{
		"user_id": userID, "delta": 250, "reason": "  活动补发  ",
	}))
	assert.Equal(t, userID, grant.UserId)
	assert.Equal(t, int64(250), grant.Delta)
	assert.Equal(t, int64(250), grant.Growth)
	assert.True(t, strings.HasPrefix(grant.Ref, "growth:"), grant.Ref)

	view := growthGet(t, env, token)
	assert.Equal(t, int64(250), view.Growth)
	require.NotNil(t, view.Tier)
	assert.Equal(t, 2, view.Tier.Level)

	// Adjustments stack on top of top-up growth (¥100 = 100 growth).
	growthSeedTopUp(t, userID, 100.00, common.TopUpStatusSuccess, 700)
	assert.Equal(t, int64(350), growthGet(t, env, token).Growth)

	debit := growthPostAdjust(t, env, env.rootToken, scBody(t, map[string]any{
		"user_id": userID, "delta": -50, "reason": " 误发回收 ",
	}))
	assert.Equal(t, int64(-50), debit.Delta)
	assert.Equal(t, int64(300), debit.Growth)

	var stored model.GrowthAdjustment
	require.NoError(t, model.DB.Where("user_id = ? AND delta = ?", userID, int64(250)).Take(&stored).Error)
	assert.Equal(t, "活动补发", stored.Reason)
	assert.Equal(t, env.rootID, stored.OperatorId)
	assert.Equal(t, grant.Ref, stored.Ref)

	// The total may reach zero but never go negative, and a rejected
	// adjustment writes nothing.
	zero := growthPostAdjust(t, env, env.rootToken, scBody(t, map[string]any{
		"user_id": userID, "delta": -300,
	}))
	assert.Equal(t, int64(0), zero.Growth)
	adSlotsExpectError(t, adSlotsRequest(env.router, http.MethodPost, "/api/growth/adjust", env.rootToken,
		scBody(t, map[string]any{"user_id": userID, "delta": -1, "reason": "too much"})),
		http.StatusConflict, "growth must not become negative")
	assert.Equal(t, int64(0), growthGet(t, env, token).Growth)

	invalid := []struct {
		name    string
		body    string
		message string
	}{
		{"malformed json", `{"user_id":`, "Invalid growth adjustment payload"},
		{"null body", `null`, "Invalid growth adjustment payload"},
		{"fractional delta", `{"user_id":1,"delta":1.5}`, "Invalid growth adjustment payload"},
		{"string delta", `{"user_id":1,"delta":"5"}`, "Invalid growth adjustment payload"},
		{"user id zero", scBody(t, map[string]any{"user_id": 0, "delta": 10}), "growth user_id must be a positive integer"},
		{"delta zero", scBody(t, map[string]any{"user_id": userID, "delta": 0}), "growth delta must not be zero"},
		{"delta over limit", scBody(t, map[string]any{"user_id": userID, "delta": model.GrowthMaxAdjustment + 1}), "growth delta is out of range"},
		{"delta under limit", scBody(t, map[string]any{"user_id": userID, "delta": -(model.GrowthMaxAdjustment + 1)}), "growth delta is out of range"},
		{"reason too long", scBody(t, map[string]any{"user_id": userID, "delta": 10, "reason": strings.Repeat("r", model.GrowthMaxAdjustReasonRunes+1)}), "growth reason must not exceed 500 characters"},
	}
	for _, tc := range invalid {
		t.Run("invalid "+tc.name, func(t *testing.T) {
			adSlotsExpectError(t, adSlotsRequest(env.router, http.MethodPost, "/api/growth/adjust", env.rootToken, tc.body),
				http.StatusBadRequest, tc.message)
		})
	}
	adSlotsExpectError(t, adSlotsRequest(env.router, http.MethodPost, "/api/growth/adjust", env.rootToken,
		scBody(t, map[string]any{"user_id": userID + 100000, "delta": 10})),
		http.StatusNotFound, "Growth adjustment user not found")
	require.Equal(t, 3, growthAdjustments(t, env, token, "").Total, "rejected adjustments must not be stored")

	// Newest first, paged, and only the caller's own rows.
	first := growthAdjustments(t, env, token, "?page=1&page_size=2")
	require.Equal(t, 3, first.Total)
	require.Len(t, first.Items, 2)
	assert.Equal(t, int64(-300), first.Items[0].Delta)
	assert.Equal(t, int64(-50), first.Items[1].Delta)
	assert.Equal(t, "误发回收", first.Items[1].Reason)
	second := growthAdjustments(t, env, token, "?page=2&page_size=2")
	require.Len(t, second.Items, 1)
	assert.Equal(t, int64(250), second.Items[0].Delta)
	assert.Equal(t, "活动补发", second.Items[0].Reason)
	assert.NotZero(t, second.Items[0].CreatedAt)

	_, otherToken := growthNewUser(t, "gadj-other")
	assert.Zero(t, growthAdjustments(t, env, otherToken, "").Total)

	// Every stored adjustment is audited with its target, delta and new total.
	audits := growthAudits(t, "growth.adjust")
	require.Len(t, audits, 3)
	audit := audits[2]
	assert.Equal(t, int(env.rootID), audit.UserId)
	assert.True(t, audit.Success)
	require.NotNil(t, audit.Other.Op)
	assert.Equal(t, "growth.adjust", audit.Other.Op.Action)
	assert.Equal(t, fmt.Sprint(userID), adSlotsAuditParam(t, audit.Other.Op.Params, "user_id"))
	assert.Equal(t, "-300", adSlotsAuditParam(t, audit.Other.Op.Params, "delta"))
	assert.Equal(t, "0", adSlotsAuditParam(t, audit.Other.Op.Params, "growth_after"))
}

// ---------------------------------------------------------------------------
// Growth medals: operator-configured badges derived from the growth value, the
// earned rule at read time, list replacement, validation and the audit trail.
// ---------------------------------------------------------------------------

func growthGetMedals(t *testing.T, env *growthTestEnv, token string) []growthMedalView {
	t.Helper()
	result := adSlotsDecodeSuccess[growthMedalsResponse](t,
		adSlotsRequest(env.router, http.MethodGet, "/api/growth/medals", token, ""))
	require.NotNil(t, result.Medals)
	return result.Medals
}

func growthPutMedals(t *testing.T, env *growthTestEnv, token, body string) []growthMedalView {
	t.Helper()
	result := adSlotsDecodeSuccess[growthMedalsResponse](t,
		adSlotsRequest(env.router, http.MethodPut, "/api/growth/medals", token, body))
	require.NotNil(t, result.Medals)
	return result.Medals
}

func growthMedalBody(t *testing.T, medals ...map[string]any) string {
	t.Helper()
	return scBody(t, map[string]any{"medals": medals})
}

func TestGrowthMedals(t *testing.T) {
	for _, dialect := range adSlotsTestDialects() {
		t.Run(dialect.name, func(t *testing.T) {
			dsn := os.Getenv(dialect.env)
			if dialect.env != "" && dsn == "" {
				t.Skip("set " + dialect.env + " to run the " + dialect.name + " growth medal checks")
			}
			runGrowthMedals(t, dialect, dsn)
		})
	}
}

func runGrowthMedals(t *testing.T, dialect adSlotsTestDialect, dsn string) {
	env := setupGrowthTestEnv(t, dialect.name, dsn)
	require.NoError(t, model.EnsureGrowthTiers())

	assert.Empty(t, growthGetMedals(t, env, env.rootToken), "a fresh installation has no medals")

	saved := growthPutMedals(t, env, env.rootToken, growthMedalBody(t,
		map[string]any{"code": "veteran", "name": "老将", "description": "累计 500 成长值", "icon": "🏅", "min_growth": 500, "sort": 30, "enabled": true},
		map[string]any{"code": "starter", "name": "启程", "description": "", "icon": "🌱", "min_growth": 0, "sort": 10, "enabled": true},
		map[string]any{"code": "riser", "name": " Rising ", "description": " 累计 100 成长值 ", "icon": "📈", "min_growth": 100, "sort": 20, "enabled": true},
		map[string]any{"code": "hidden", "name": "未上线", "description": "", "icon": "", "min_growth": 0, "sort": 40, "enabled": false},
	))
	require.Len(t, saved, 4)
	assert.Equal(t, []string{"starter", "riser", "veteran", "hidden"}, []string{saved[0].Code, saved[1].Code, saved[2].Code, saved[3].Code})
	assert.Equal(t, "Rising", saved[1].Name, "names are trimmed")
	assert.Equal(t, "riser", saved[1].Code, "codes are lower-cased")
	assert.Equal(t, "累计 100 成长值", saved[1].Description, "descriptions are trimmed")

	// A user with no growth has earned the zero threshold medal only; the
	// disabled medal is not offered and the count matches.
	userID, token := growthNewUser(t, "gmedal")
	view := growthGet(t, env, token)
	require.Len(t, view.Medals, 3, "disabled medals are hidden from the caller")
	assert.Equal(t, []string{"starter", "riser", "veteran"}, []string{view.Medals[0].Code, view.Medals[1].Code, view.Medals[2].Code})
	assert.True(t, view.Medals[0].Earned)
	assert.False(t, view.Medals[1].Earned)
	assert.False(t, view.Medals[2].Earned)
	assert.Equal(t, 1, view.EarnedMedals)

	// Growth from a top-up crosses the second threshold; the third needs more.
	growthSeedTopUp(t, userID, 120.00, common.TopUpStatusSuccess, 900)
	view = growthGet(t, env, token)
	assert.True(t, view.Medals[1].Earned)
	assert.False(t, view.Medals[2].Earned)
	assert.Equal(t, 2, view.EarnedMedals)

	// Dropping below the threshold through an adjustment removes the medal
	// again: awards are derived, never stored.
	growthPostAdjust(t, env, env.rootToken, scBody(t, map[string]any{"user_id": userID, "delta": -100, "reason": "test"}))
	view = growthGet(t, env, token)
	assert.False(t, view.Medals[1].Earned)
	assert.Equal(t, 1, view.EarnedMedals)

	invalid := []struct {
		name    string
		body    string
		message string
	}{
		{"malformed json", `{"medals":`, "Invalid growth medals payload"},
		{"null body", `null`, "Invalid growth medals payload"},
		{"wrong medals type", `{"medals":"bad"}`, "Invalid growth medals payload"},
		{"too many medals", growthMedalBody(t, tooManyMedals()...), "medals must contain at most 50 entries"},
		{"blank code", growthMedalBody(t, map[string]any{"code": "  ", "name": "A", "min_growth": 0}), "code at index 1 must be 1 to 32 characters"},
		{"leading hyphen code", growthMedalBody(t, map[string]any{"code": "-bad", "name": "A", "min_growth": 0}), "code at index 1 must be a lower-case slug"},
		{"bad code characters", growthMedalBody(t, map[string]any{"code": "star ter", "name": "A", "min_growth": 0}), "code at index 1 must be a lower-case slug"},
		{"duplicate code", growthMedalBody(t,
			map[string]any{"code": "dup", "name": "A", "min_growth": 0},
			map[string]any{"code": "DUP", "name": "B", "min_growth": 10},
		), "code at index 2 is duplicated"},
		{"blank name", growthMedalBody(t, map[string]any{"code": "a", "name": "  ", "min_growth": 0}), "medal name at index 1 must be 1 to 50 characters"},
		{"long name", growthMedalBody(t, map[string]any{"code": "a", "name": strings.Repeat("名", model.GrowthMaxMedalNameRunes+1), "min_growth": 0}), "medal name at index 1 must be 1 to 50 characters"},
		{"long description", growthMedalBody(t, map[string]any{"code": "a", "name": "A", "description": strings.Repeat("d", model.GrowthMaxMedalDescRunes+1), "min_growth": 0}), "description at index 1 must not exceed 200 characters"},
		{"long icon", growthMedalBody(t, map[string]any{"code": "a", "name": "A", "icon": strings.Repeat("i", model.GrowthMaxMedalIconRunes+1), "min_growth": 0}), "icon at index 1 must not exceed 16 characters"},
		{"negative threshold", growthMedalBody(t, map[string]any{"code": "a", "name": "A", "min_growth": -1}), "medal min_growth at index 1 must be between 0 and 1000000000000"},
		{"threshold too big", growthMedalBody(t, map[string]any{"code": "a", "name": "A", "min_growth": model.GrowthMaxMinGrowth + 1}), "medal min_growth at index 1 must be between 0 and 1000000000000"},
		{"negative sort", growthMedalBody(t, map[string]any{"code": "a", "name": "A", "min_growth": 0, "sort": -1}), "medal sort at index 1 must be between 0 and 10000"},
		{"sort too big", growthMedalBody(t, map[string]any{"code": "a", "name": "A", "min_growth": 0, "sort": model.GrowthMaxMedalSort + 1}), "medal sort at index 1 must be between 0 and 10000"},
	}
	for _, tc := range invalid {
		t.Run("invalid "+tc.name, func(t *testing.T) {
			adSlotsExpectError(t, adSlotsRequest(env.router, http.MethodPut, "/api/growth/medals", env.rootToken, tc.body),
				http.StatusBadRequest, tc.message)
		})
	}
	assert.Len(t, growthGetMedals(t, env, env.rootToken), 4, "rejected payloads must not change the stored medals")

	// Replacing the list drops removed codes and can add them back.
	trimmed := growthPutMedals(t, env, env.rootToken, growthMedalBody(t,
		map[string]any{"code": "starter", "name": "启程", "min_growth": 0, "sort": 10, "enabled": true},
	))
	require.Len(t, trimmed, 1)
	readded := growthPutMedals(t, env, env.rootToken, growthMedalBody(t,
		map[string]any{"code": "starter", "name": "启程", "min_growth": 0, "sort": 10, "enabled": true},
		map[string]any{"code": "riser", "name": "Rising", "min_growth": 100, "sort": 20, "enabled": true},
	))
	assert.Equal(t, []string{"starter", "riser"}, []string{readded[0].Code, readded[1].Code})

	// The audit carries the codes only, never names or descriptions.
	audits := growthAudits(t, "growth.medals.update")
	require.Len(t, audits, 3)
	audit := audits[len(audits)-1]
	require.NotNil(t, audit.Other.Op)
	assert.Equal(t, "growth.medals.update", audit.Other.Op.Action)
	assert.Equal(t, "2", adSlotsAuditParam(t, audit.Other.Op.Params, "count"))
	rawAudit, err := common.Marshal(audit.Other)
	require.NoError(t, err)
	assert.Contains(t, string(rawAudit), "starter")
	assert.NotContains(t, string(rawAudit), "启程")
	assert.NotContains(t, string(rawAudit), "Rising")
}

// tooManyMedals builds one more medal than the list allows, each with a unique
// code so the count bound is what fails.
func tooManyMedals() []map[string]any {
	medals := make([]map[string]any, 0, model.GrowthMaxMedals+1)
	for i := range model.GrowthMaxMedals + 1 {
		medals = append(medals, map[string]any{
			"code": fmt.Sprintf("m%d", i), "name": fmt.Sprintf("Medal %d", i), "min_growth": i, "sort": i,
		})
	}
	return medals
}

// ---------------------------------------------------------------------------
// Weekly free-model window
// ---------------------------------------------------------------------------

// TestGrowthFreeWindow covers the weekly free-model window end to end on
// SQLite. Contracts asserted here:
//   - the default configuration is disabled, five hours and no models; a
//     disabled window is not eligible, cannot be started and covers nothing
//   - PUT /api/growth/free-window validates hours (1..168), min_tier_level
//     (0..99) and requires at least one model when enabled, trims and
//     de-duplicates the model list, is root-only and audited without secrets
//   - POST /api/user/free-window/start opens exactly one window per ISO week,
//     refuses a second start in the same week and reports the interval back
//   - the tier gate refuses a start below min_tier_level and allows it once a
//     top-up crosses the threshold
//   - covers is case-insensitive, per user and limited to the open interval
//   - POST /api/growth/free-window/reset is root-only, validates user_id and
//     lets the caller start again
func TestGrowthFreeWindow(t *testing.T) {
	env := setupGrowthTestEnv(t, "sqlite", "")
	require.NoError(t, model.EnsureGrowthTiers())

	// Disabled by default: the feature never runs until the operator opts in.
	config := freeWindowGetConfig(t, env, env.rootToken)
	assert.False(t, config.Enabled)
	assert.Equal(t, model.FreeWindowDefaultHours, config.Hours)
	assert.Equal(t, 0, config.MinTierLevel)

	disabledState := freeWindowGetState(t, env, env.buyerToken)
	assert.False(t, disabledState.Enabled)
	assert.False(t, disabledState.Eligible)
	assert.False(t, disabledState.CanStart)
	adSlotsExpectError(t, adSlotsRequest(env.router, http.MethodPost, "/api/user/free-window/start", env.buyerToken, ""),
		http.StatusBadRequest, "The free window is not available")

	invalid := []struct {
		name    string
		body    string
		message string
	}{
		{"malformed json", `{"enabled":`, "Invalid free window payload"},
		{"null body", `null`, "Invalid free window payload"},
		{"zero hours", freeWindowBody(t, true, 0, 0, []string{"free-model"}), "hours must be between 1 and 168"},
		{"too many hours", freeWindowBody(t, true, model.FreeWindowMaxHours+1, 0, []string{"free-model"}), "hours must be between 1 and 168"},
		{"negative tier", freeWindowBody(t, true, 5, -1, []string{"free-model"}), "min_tier_level must be between 0 and 99"},
		{"tier too high", freeWindowBody(t, true, 5, model.GrowthMaxLevel+1, []string{"free-model"}), "min_tier_level must be between 0 and 99"},
		{"enabled without models", freeWindowBody(t, true, 5, 0, nil), "at least one model is required when the free window is enabled"},
		{"blank models only", freeWindowBody(t, true, 5, 0, []string{" ", ""}), "at least one model is required when the free window is enabled"},
	}
	for _, tc := range invalid {
		t.Run("invalid "+tc.name, func(t *testing.T) {
			adSlotsExpectError(t, adSlotsRequest(env.router, http.MethodPut, "/api/growth/free-window", env.rootToken, tc.body),
				http.StatusBadRequest, tc.message)
		})
	}
	adSlotsExpectError(t, adSlotsRequest(env.router, http.MethodPut, "/api/growth/free-window", env.buyerToken,
		freeWindowBody(t, true, 5, 0, []string{"free-model"})),
		http.StatusForbidden, "Unauthorized, insufficient privileges")
	assert.False(t, freeWindowGetConfig(t, env, env.rootToken).Enabled, "rejected payloads must not change the configuration")

	// A valid save trims, de-duplicates and preserves the operator's order.
	saved := freeWindowPutConfig(t, env, env.rootToken, freeWindowBody(t, true, 3, 0, []string{" free-model ", "", "Free-Model", "free-model", "text-model"}))
	assert.True(t, saved.Enabled)
	assert.Equal(t, 3, saved.Hours)
	assert.Equal(t, []string{"free-model", "Free-Model", "text-model"}, saved.Models)

	configAudits := growthAudits(t, "growth.free_window.config")
	require.Len(t, configAudits, 1)
	assert.Equal(t, "3", adSlotsAuditParam(t, configAudits[0].Other.Op.Params, "hours"))
	assert.Equal(t, "0", adSlotsAuditParam(t, configAudits[0].Other.Op.Params, "min_tier_level"))

	// The caller can open the window once and reads it back.
	before := freeWindowGetState(t, env, env.buyerToken)
	assert.True(t, before.Enabled)
	assert.True(t, before.Eligible)
	assert.True(t, before.CanStart)
	assert.False(t, before.Active)

	started := freeWindowStart(t, env, env.buyerToken)
	assert.True(t, started.Active)
	assert.False(t, started.CanStart, "the week is used")
	assert.Equal(t, 3*3600, int(started.ExpiresAt-started.StartsAt))
	assert.Positive(t, started.Remaining)

	now := time.Now().Unix()
	assert.True(t, model.FreeWindowCovers(env.buyerID, "FREE-MODEL", now), "covers is case-insensitive")
	assert.True(t, model.FreeWindowCovers(env.buyerID, "free-model", now+60))
	assert.False(t, model.FreeWindowCovers(env.buyerID, "text-model", now+3*3600), "expires after the configured hours")
	assert.False(t, model.FreeWindowCovers(env.buyerID, "paid-model", now), "unlisted models are charged")
	assert.False(t, model.FreeWindowCovers(env.otherID, "free-model", now), "the window is per user")

	adSlotsExpectError(t, adSlotsRequest(env.router, http.MethodPost, "/api/user/free-window/start", env.buyerToken, ""),
		http.StatusConflict, "The free window was already used this week")

	// The operator reset is root-only, validated and audited.
	adSlotsExpectError(t, adSlotsRequest(env.router, http.MethodPost, "/api/growth/free-window/reset", env.buyerToken,
		scBody(t, map[string]any{"user_id": env.buyerID})),
		http.StatusForbidden, "Unauthorized, insufficient privileges")
	adSlotsExpectError(t, adSlotsRequest(env.router, http.MethodPost, "/api/growth/free-window/reset", env.rootToken,
		scBody(t, map[string]any{"user_id": 0})),
		http.StatusBadRequest, "user_id must be a positive integer")
	adSlotsDecodeSuccess[gin.H](t, adSlotsRequest(env.router, http.MethodPost, "/api/growth/free-window/reset", env.rootToken,
		scBody(t, map[string]any{"user_id": env.buyerID})))
	assert.True(t, freeWindowGetState(t, env, env.buyerToken).CanStart, "a reset lets the caller start again")
	freeWindowStart(t, env, env.buyerToken)

	resetAudits := growthAudits(t, "growth.free_window.reset")
	require.Len(t, resetAudits, 1)
	assert.Equal(t, fmt.Sprint(env.buyerID), adSlotsAuditParam(t, resetAudits[0].Other.Op.Params, "user_id"))

	// One row per user: next week's start replaces the stored window instead of
	// adding a second one.
	require.NoError(t, model.DB.Model(&model.FreeWindow{}).Where("user_id = ?", env.buyerID).Updates(map[string]any{
		"week_key":   "2000-W01",
		"starts_at":  now - 10*24*3600,
		"expires_at": now - 9*24*3600,
	}).Error)
	next := freeWindowGetState(t, env, env.buyerToken)
	assert.False(t, next.Active)
	assert.True(t, next.CanStart)
	freeWindowStart(t, env, env.buyerToken)
	var rows int64
	require.NoError(t, model.DB.Model(&model.FreeWindow{}).Where("user_id = ?", env.buyerID).Count(&rows).Error)
	assert.Equal(t, int64(1), rows)

	// Tier gate: a fresh user below min_tier_level is refused, then allowed once
	// growth crosses the threshold.
	freeWindowPutConfig(t, env, env.rootToken, freeWindowBody(t, true, 5, 3, []string{"free-model"}))
	climberID, climberToken := growthNewUser(t, "gwindow")
	below := freeWindowGetState(t, env, climberToken)
	assert.False(t, below.Eligible)
	assert.False(t, below.CanStart)
	adSlotsExpectError(t, adSlotsRequest(env.router, http.MethodPost, "/api/user/free-window/start", climberToken, ""),
		http.StatusForbidden, "The growth tier does not unlock the free window")

	growthSeedTopUp(t, climberID, 500.00, common.TopUpStatusSuccess, 700)
	assert.True(t, freeWindowGetState(t, env, climberToken).Eligible)
	freeWindowStart(t, env, climberToken)

	// Renewal extends an open window and charges SC per hour.
	freeWindowPutConfig(t, env, env.rootToken, freeWindowBodyWithRenew(t, true, 5, 0, []string{"free-model"}, 10, 5))
	renewerID, renewerToken := growthNewUser(t, "grenew")
	renewer := freeWindowStart(t, env, renewerToken)
	_ = renewer
	scSetBalance(t, renewerID, 100)
	expiresBefore := renewer.ExpiresAt
	renewed := adSlotsDecodeSuccess[struct {
		State   model.FreeWindowState `json:"state"`
		Balance int64                 `json:"balance"`
	}](t, adSlotsRequest(env.router, http.MethodPost, "/api/user/free-window/renew", renewerToken,
		scBody(t, map[string]any{"hours": 2})))
	assert.Equal(t, expiresBefore+2*3600, renewed.State.ExpiresAt, "the window is extended by the bought hours")
	assert.True(t, renewed.State.CanRenew)
	assert.Equal(t, int64(80), renewed.Balance, "two hours at 10 SC each")
	renewLedger := scLedgerRows(t, renewerID)
	require.Len(t, renewLedger, 1)
	assert.Equal(t, model.SCReasonWindowRenew, renewLedger[0].Reason)
	assert.Equal(t, int64(-20), renewLedger[0].Delta)

	// A renewal never pushes the window past one week from its start.
	require.NoError(t, model.DB.Model(&model.FreeWindow{}).Where("user_id = ?", renewerID).Updates(map[string]any{
		"expires_at": renewed.State.StartsAt + (model.FreeWindowMaxHours-1)*3600,
	}).Error)
	capped := adSlotsDecodeSuccess[struct {
		State   model.FreeWindowState `json:"state"`
		Balance int64                 `json:"balance"`
	}](t, adSlotsRequest(env.router, http.MethodPost, "/api/user/free-window/renew", renewerToken,
		scBody(t, map[string]any{"hours": 5})))
	assert.Equal(t, renewed.State.StartsAt+model.FreeWindowMaxHours*3600, capped.State.ExpiresAt)
	assert.Equal(t, int64(70), capped.Balance, "only the remaining hour is charged")
	assert.False(t, capped.State.CanRenew, "a full week cannot be extended further")

	// An insufficient balance, an invalid step and a closed window are refused.
	adSlotsExpectError(t, adSlotsRequest(env.router, http.MethodPost, "/api/user/free-window/renew", renewerToken,
		scBody(t, map[string]any{"hours": 0})), http.StatusBadRequest, "hours must be between 1 and 5")
	scSetBalance(t, renewerID, 5)
	require.NoError(t, model.DB.Model(&model.FreeWindow{}).Where("user_id = ?", renewerID).Updates(map[string]any{
		"expires_at": capped.State.StartsAt + 2*3600,
	}).Error)
	adSlotsExpectError(t, adSlotsRequest(env.router, http.MethodPost, "/api/user/free-window/renew", renewerToken,
		scBody(t, map[string]any{"hours": 1})), http.StatusPaymentRequired, "Insufficient SC balance")
	require.NoError(t, model.DB.Model(&model.FreeWindow{}).Where("user_id = ?", renewerID).Updates(map[string]any{
		"starts_at":  now - 10*3600,
		"expires_at": now - 5*3600,
	}).Error)
	adSlotsExpectError(t, adSlotsRequest(env.router, http.MethodPost, "/api/user/free-window/renew", renewerToken,
		scBody(t, map[string]any{"hours": 1})), http.StatusConflict, "The free window is not open")
	// A zero price turns renewal off.
	freeWindowPutConfig(t, env, env.rootToken, freeWindowBodyWithRenew(t, true, 5, 0, []string{"free-model"}, 0, 5))
	adSlotsExpectError(t, adSlotsRequest(env.router, http.MethodPost, "/api/user/free-window/renew", renewerToken,
		scBody(t, map[string]any{"hours": 1})), http.StatusBadRequest, "Free window renewal is not available")

	// Turning the feature off stops covering immediately, even for an open
	// window, and the caller can no longer start one.
	freeWindowPutConfig(t, env, env.rootToken, freeWindowBody(t, false, 5, 0, []string{"free-model"}))
	assert.False(t, model.FreeWindowCovers(climberID, "free-model", time.Now().Unix()))
	assert.False(t, freeWindowGetState(t, env, climberToken).Enabled)
	adSlotsExpectError(t, adSlotsRequest(env.router, http.MethodPost, "/api/user/free-window/start", env.otherToken, ""),
		http.StatusBadRequest, "The free window is not available")
}

func freeWindowBody(t *testing.T, enabled bool, hours, minTierLevel int, models []string) string {
	t.Helper()
	if models == nil {
		models = []string{}
	}
	return scBody(t, map[string]any{
		"enabled":        enabled,
		"hours":          hours,
		"min_tier_level": minTierLevel,
		"models":         models,
	})
}

func freeWindowBodyWithRenew(t *testing.T, enabled bool, hours, minTierLevel int, models []string, renewPrice int64, renewMaxHours int) string {
	t.Helper()
	return scBody(t, map[string]any{
		"enabled":                 enabled,
		"hours":                   hours,
		"min_tier_level":          minTierLevel,
		"models":                  models,
		"renew_price_sc_per_hour": renewPrice,
		"renew_max_hours":         renewMaxHours,
	})
}

func freeWindowGetConfig(t *testing.T, env *growthTestEnv, token string) model.FreeWindowConfig {
	t.Helper()
	return adSlotsDecodeSuccess[model.FreeWindowConfig](t,
		adSlotsRequest(env.router, http.MethodGet, "/api/growth/free-window", token, ""))
}

func freeWindowPutConfig(t *testing.T, env *growthTestEnv, token, body string) model.FreeWindowConfig {
	t.Helper()
	return adSlotsDecodeSuccess[model.FreeWindowConfig](t,
		adSlotsRequest(env.router, http.MethodPut, "/api/growth/free-window", token, body))
}

func freeWindowGetState(t *testing.T, env *growthTestEnv, token string) model.FreeWindowState {
	t.Helper()
	return adSlotsDecodeSuccess[model.FreeWindowState](t,
		adSlotsRequest(env.router, http.MethodGet, "/api/user/free-window", token, ""))
}

func freeWindowStart(t *testing.T, env *growthTestEnv, token string) model.FreeWindowState {
	t.Helper()
	return adSlotsDecodeSuccess[model.FreeWindowState](t,
		adSlotsRequest(env.router, http.MethodPost, "/api/user/free-window/start", token, ""))
}
