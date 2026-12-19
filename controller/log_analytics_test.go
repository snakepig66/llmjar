package controller

import (
	"fmt"
	"net/http"
	"os"
	"strconv"
	"testing"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/middleware"
	"github.com/QuantumNous/new-api/model"

	"github.com/gin-gonic/gin"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// User usage analytics tests.
//
// TestLogAnalyticsAggregationDatabases runs the SQL aggregation contract
// against every configured dialect (SQLite always; MySQL 8 / PostgreSQL 16 when
// TEST_MYSQL_DSN / TEST_POSTGRES_DSN are set). TestLogAnalyticsEndpoint and the
// other endpoint tests run on SQLite and cover HTTP shape, range validation,
// authorization, caller isolation, PAT scopes and the 500 error envelope.
//
// Contracts asserted here:
//   - only the signed-in user's own type=LogTypeConsume logs count; user_id is
//     ignored and other users, topups, management/system/error/refund/login logs
//     never leak in
//   - the window is Asia/Shanghai natural days: start 00:00 inclusive, next
//     midnight exclusive; daily rows are ascending, dense and zero-filled
//   - totals/daily/models reconcile exactly (requests, quota, prompt tokens,
//     completion tokens, total = prompt + completion), including the top-20
//     model cap where models_other carries the remainder and truncated is set
//   - quota is the raw sum of logs.quota; a settled consume log with zero quota
//     still counts as one request
//   - days defaults to 7 and accepts 1..90; other values are 400
//     invalid_analytics_range
//   - anonymous is 401, usage:read PAT is allowed, profile:read is 403
//     ACCESS_TOKEN_SCOPE_DENIED, and a database failure is 500
//     analytics_query_failed

type logAnalyticsTestData struct {
	Range       model.UserLogAnalyticsRange   `json:"range"`
	Totals      model.UserLogAnalyticsTotals  `json:"totals"`
	Daily       []model.UserLogAnalyticsDay   `json:"daily"`
	Models      []model.UserLogAnalyticsModel `json:"models"`
	ModelsOther model.UserLogAnalyticsTotals  `json:"models_other"`
	GeneratedAt time.Time                     `json:"generated_at"`
	Truncated   bool                          `json:"truncated"`
}

type logAnalyticsTestEnv struct {
	router     *gin.Engine
	buyerID    int
	otherID    int
	buyerToken string
	otherToken string
}

func logAnalyticsTotals(requests, quota, prompt, completion int64) model.UserLogAnalyticsTotals {
	return model.UserLogAnalyticsTotals{
		Requests:         requests,
		Quota:            quota,
		PromptTokens:     prompt,
		CompletionTokens: completion,
		TotalTokens:      prompt + completion,
	}
}

func addLogAnalyticsTotals(a, b model.UserLogAnalyticsTotals) model.UserLogAnalyticsTotals {
	return model.UserLogAnalyticsTotals{
		Requests:         a.Requests + b.Requests,
		Quota:            a.Quota + b.Quota,
		PromptTokens:     a.PromptTokens + b.PromptTokens,
		CompletionTokens: a.CompletionTokens + b.CompletionTokens,
		TotalTokens:      a.TotalTokens + b.TotalTokens,
	}
}

// assertLogAnalyticsReconciled checks the two required identities:
// totals == sum(daily) and totals == sum(models) + models_other.
func assertLogAnalyticsReconciled(t *testing.T, analytics model.UserLogAnalytics) {
	t.Helper()
	var dailySum, modelSum model.UserLogAnalyticsTotals
	for _, day := range analytics.Daily {
		dailySum = addLogAnalyticsTotals(dailySum, day.UserLogAnalyticsTotals)
	}
	for _, m := range analytics.Models {
		modelSum = addLogAnalyticsTotals(modelSum, m.UserLogAnalyticsTotals)
	}
	modelSum = addLogAnalyticsTotals(modelSum, analytics.ModelsOther)
	assert.Equal(t, analytics.Totals, dailySum, "totals must equal the sum of daily rows")
	assert.Equal(t, analytics.Totals, modelSum, "totals must equal sum(models) + models_other")
}

func assertLogAnalyticsDataReconciled(t *testing.T, data logAnalyticsTestData) {
	t.Helper()
	assertLogAnalyticsReconciled(t, model.UserLogAnalytics{
		Totals:      data.Totals,
		Daily:       data.Daily,
		Models:      data.Models,
		ModelsOther: data.ModelsOther,
	})
}

func newLogAnalyticsTestRouter() *gin.Engine {
	gin.SetMode(gin.TestMode)
	router := gin.New()
	api := router.Group("/api")
	// Mirrors router/api-router.go: the caller identity comes from UserAuth.
	api.GET("/log/self/analytics", middleware.UserAuth(), GetLogAnalytics)
	return router
}

// setupLogAnalyticsTestEnv builds the endpoint on an isolated SQLite database
// and restores every global it touches on cleanup.
func setupLogAnalyticsTestEnv(t *testing.T) *logAnalyticsTestEnv {
	t.Helper()
	previousDB, previousLogDB := model.DB, model.LOG_DB
	previousMain, previousLog := common.MainDatabaseType(), common.LogDatabaseType()
	previousRedis := common.RedisEnabled
	previousBatch := common.BatchUpdateEnabled
	previousSecret := common.SessionSecret
	previousMaster, previousSQLite := common.IsMasterNode, common.SQLitePath

	db, isolatedDSN := newSCTestDatabase(t, "sqlite", "")
	common.SQLitePath = isolatedDSN
	t.Setenv("SQL_DSN", "local")
	t.Setenv("LOG_SQL_DSN", "")
	model.DB, model.LOG_DB = db, db
	common.SetDatabaseTypes(common.DatabaseTypeSQLite, common.DatabaseTypeSQLite)
	common.RedisEnabled = false
	common.BatchUpdateEnabled = false
	common.SessionSecret = "log-analytics-test-secret"
	common.IsMasterNode = true
	require.NoError(t, db.AutoMigrate(
		&model.User{},
		&model.UserSession{},
		&model.UserAccessToken{},
		&model.AuditLog{},
		&model.Option{},
		&model.Log{},
	))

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
		if sqlDB, err := db.DB(); err == nil {
			_ = sqlDB.Close()
		}
	})

	buyer, buyerToken := createSidebarAdsSessionUser(t, "analytics-buyer", common.RoleCommonUser)
	other, otherToken := createSidebarAdsSessionUser(t, "analytics-other", common.RoleCommonUser)
	return &logAnalyticsTestEnv{
		router:     newLogAnalyticsTestRouter(),
		buyerID:    buyer.Id,
		otherID:    other.Id,
		buyerToken: buyerToken,
		otherToken: otherToken,
	}
}

// seedLogAnalyticsLog inserts one log row directly. Content is deliberately
// sensitive-looking so tests can assert that analytics responses never echo
// log content.
func seedLogAnalyticsLog(t *testing.T, userId int, createdAt int64, logType int, modelName string, quota, prompt, completion int) {
	t.Helper()
	log := model.Log{
		UserId:           userId,
		Username:         "analytics-seed",
		CreatedAt:        createdAt,
		Type:             logType,
		Content:          "log-content-must-not-leak",
		ModelName:        modelName,
		Quota:            quota,
		PromptTokens:     prompt,
		CompletionTokens: completion,
	}
	require.NoError(t, model.LOG_DB.Create(&log).Error)
}

func seedLogAnalyticsNonConsumeLogs(t *testing.T, userId int, createdAt int64) {
	t.Helper()
	for _, logType := range []int{
		model.LogTypeTopup,
		model.LogTypeManage,
		model.LogTypeSystem,
		model.LogTypeError,
		model.LogTypeRefund,
		model.LogTypeLogin,
	} {
		seedLogAnalyticsLog(t, userId, createdAt, logType, "non-consume", 999, 999, 999)
	}
}

func TestLogAnalyticsEndpoint(t *testing.T) {
	env := setupLogAnalyticsTestEnv(t)
	now := time.Now().Unix()
	seedLogAnalyticsLog(t, env.buyerID, now-3600, model.LogTypeConsume, "gpt-b", 30, 50, 5)
	seedLogAnalyticsLog(t, env.buyerID, now-7200, model.LogTypeConsume, "gpt-a", 10, 100, 20)
	seedLogAnalyticsNonConsumeLogs(t, env.buyerID, now-1800)
	seedLogAnalyticsLog(t, env.otherID, now-60, model.LogTypeConsume, "other-only-model", 5000, 5000, 5000)

	expectedTotals := logAnalyticsTotals(2, 40, 150, 25)

	t.Run("default window contract", func(t *testing.T) {
		recorder := adSlotsRequest(env.router, http.MethodGet, "/api/log/self/analytics", env.buyerToken, "")
		data := adSlotsDecodeSuccess[logAnalyticsTestData](t, recorder)
		rawData := adSlotsDecodeSuccess[map[string]any](t, recorder)
		body := recorder.Body.String()

		// The response carries exactly the documented top-level keys.
		require.Len(t, rawData, 7, "unexpected analytics payload keys: %v", rawData)
		for _, key := range []string{"range", "totals", "daily", "models", "models_other", "generated_at", "truncated"} {
			assert.Contains(t, rawData, key)
		}
		// No raw log content or other user's model may appear in the payload.
		assert.NotContains(t, body, "log-content-must-not-leak")
		assert.NotContains(t, body, "other-only-model")
		assert.NotContains(t, body, "non-consume")

		assert.Equal(t, 7, data.Range.Days)
		require.Len(t, data.Daily, 7)
		for i, day := range data.Daily {
			_, err := time.Parse("2006-01-02", day.Date)
			require.NoError(t, err, "daily date must be YYYY-MM-DD")
			if i == 0 {
				assert.Equal(t, data.Range.From, day.Date)
			} else {
				previous, err := time.Parse("2006-01-02", data.Daily[i-1].Date)
				require.NoError(t, err)
				assert.Equal(t, previous.AddDate(0, 0, 1).Format("2006-01-02"), day.Date, "daily rows must be ascending consecutive days")
			}
		}
		assert.Equal(t, data.Daily[len(data.Daily)-1].Date, data.Range.To)

		assert.Equal(t, expectedTotals, data.Totals)
		require.Len(t, data.Models, 2)
		assert.Equal(t, "gpt-b", data.Models[0].Model, "models are sorted by quota descending")
		assert.Equal(t, logAnalyticsTotals(1, 30, 50, 5), data.Models[0].UserLogAnalyticsTotals)
		assert.Equal(t, "gpt-a", data.Models[1].Model)
		assert.Equal(t, logAnalyticsTotals(1, 10, 100, 20), data.Models[1].UserLogAnalyticsTotals)
		assert.Equal(t, model.UserLogAnalyticsTotals{}, data.ModelsOther)
		assert.False(t, data.Truncated)
		assertLogAnalyticsDataReconciled(t, data)

		require.False(t, data.GeneratedAt.IsZero())
		assert.WithinDuration(t, time.Now(), data.GeneratedAt, time.Minute)
		_, offset := data.GeneratedAt.Zone()
		assert.Equal(t, 8*3600, offset, "generated_at must be reported in Asia/Shanghai")
	})

	t.Run("caller identity ignores user_id", func(t *testing.T) {
		path := "/api/log/self/analytics?days=7&user_id=" + strconv.Itoa(env.otherID)
		recorder := adSlotsRequest(env.router, http.MethodGet, path, env.otherToken, "")
		data := adSlotsDecodeSuccess[logAnalyticsTestData](t, recorder)
		assert.Equal(t, logAnalyticsTotals(1, 5000, 5000, 5000), data.Totals)
		require.Len(t, data.Models, 1)
		assert.Equal(t, "other-only-model", data.Models[0].Model)
		assertLogAnalyticsDataReconciled(t, data)
	})

	t.Run("days range", func(t *testing.T) {
		for _, tc := range []struct {
			query string
			days  int
		}{
			{"", 7},
			{"days=", 7},
			{"days=1", 1},
			{"days=90", 90},
		} {
			recorder := adSlotsRequest(env.router, http.MethodGet, "/api/log/self/analytics?"+tc.query, env.buyerToken, "")
			data := adSlotsDecodeSuccess[logAnalyticsTestData](t, recorder)
			assert.Equal(t, tc.days, data.Range.Days, tc.query)
			require.Len(t, data.Daily, tc.days, tc.query)
			assert.Equal(t, data.Daily[0].Date, data.Range.From, tc.query)
			assert.Equal(t, data.Daily[len(data.Daily)-1].Date, data.Range.To, tc.query)
			assertLogAnalyticsDataReconciled(t, data)
		}
		// The seeded rows are within the last few hours, so the 7- and 90-day
		// windows always contain them.
		for _, days := range []int{7, 90} {
			recorder := adSlotsRequest(env.router, http.MethodGet, "/api/log/self/analytics?days="+strconv.Itoa(days), env.buyerToken, "")
			data := adSlotsDecodeSuccess[logAnalyticsTestData](t, recorder)
			assert.Equal(t, expectedTotals, data.Totals, "days=%d", days)
		}
	})

	t.Run("invalid days", func(t *testing.T) {
		for _, raw := range []string{"0", "-1", "91", "1000", "abc", "7.5", "%20"} {
			recorder := adSlotsRequest(env.router, http.MethodGet, "/api/log/self/analytics?days="+raw, env.buyerToken, "")
			envelope := adSlotsExpectError(t, recorder, http.StatusBadRequest, "Invalid analytics range")
			assert.Equal(t, "invalid_analytics_range", envelope.Code, raw)
			assert.Equal(t, "Invalid analytics range", envelope.MessageKey, raw)
		}
	})

	t.Run("anonymous is unauthorized", func(t *testing.T) {
		recorder := adSlotsRequest(env.router, http.MethodGet, "/api/log/self/analytics", "", "")
		envelope := adSlotsExpectStatus(t, recorder, http.StatusUnauthorized)
		assert.False(t, envelope.Success)
		assert.NotEmpty(t, envelope.Code)
	})
}

func TestLogAnalyticsEndpointModelsTruncation(t *testing.T) {
	env := setupLogAnalyticsTestEnv(t)
	now := time.Now().Unix()
	// 21 distinct models: gpt-b (30), gpt-a (10), and x00..x18 (1 each).
	// Top 20 keeps gpt-b, gpt-a and x00..x17; x18 lands in models_other.
	seedLogAnalyticsLog(t, env.buyerID, now-120, model.LogTypeConsume, "gpt-a", 10, 100, 20)
	seedLogAnalyticsLog(t, env.buyerID, now-120, model.LogTypeConsume, "gpt-b", 30, 50, 5)
	for i := range 19 {
		seedLogAnalyticsLog(t, env.buyerID, now-60, model.LogTypeConsume, fmt.Sprintf("x%02d", i), 1, 0, 0)
	}
	recorder := adSlotsRequest(env.router, http.MethodGet, "/api/log/self/analytics?days=7", env.buyerToken, "")
	data := adSlotsDecodeSuccess[logAnalyticsTestData](t, recorder)

	require.Len(t, data.Models, 20)
	assert.True(t, data.Truncated)
	assert.Equal(t, "gpt-b", data.Models[0].Model)
	assert.Equal(t, "gpt-a", data.Models[1].Model)
	assert.Equal(t, "x00", data.Models[2].Model)
	assert.Equal(t, "x17", data.Models[19].Model)
	total := logAnalyticsTotals(21, 59, 150, 25)
	assert.Equal(t, total, data.Totals)
	assert.Equal(t, logAnalyticsTotals(1, 1, 0, 0), data.ModelsOther, "the 21st model is folded into models_other")
	assertLogAnalyticsDataReconciled(t, data)
}

func TestLogAnalyticsEndpointPATScopes(t *testing.T) {
	env := setupLogAnalyticsTestEnv(t)
	seedLogAnalyticsLog(t, env.buyerID, time.Now().Unix()-60, model.LogTypeConsume, "pat-model", 10, 2, 3)
	seedLogAnalyticsLog(t, env.otherID, time.Now().Unix()-60, model.LogTypeConsume, "other-pat-model", 20, 4, 5)
	usageRead, _ := createScopedAccessToken(t, env.buyerID, 0, "usage:read")
	profileRead, _ := createScopedAccessToken(t, env.buyerID, 0, "profile:read")
	otherUsageRead, _ := createScopedAccessToken(t, env.otherID, 0, "usage:read")

	t.Run("session token", func(t *testing.T) {
		data := adSlotsDecodeSuccess[logAnalyticsTestData](t,
			adSlotsRequest(env.router, http.MethodGet, "/api/log/self/analytics", env.buyerToken, ""))
		assert.Equal(t, logAnalyticsTotals(1, 10, 2, 3), data.Totals)
	})

	t.Run("usage read PAT", func(t *testing.T) {
		data := adSlotsDecodeSuccess[logAnalyticsTestData](t,
			adSlotsRequest(env.router, http.MethodGet, "/api/log/self/analytics", usageRead, ""))
		assert.Equal(t, logAnalyticsTotals(1, 10, 2, 3), data.Totals)
	})

	t.Run("PAT identity still bounds data to its owner", func(t *testing.T) {
		data := adSlotsDecodeSuccess[logAnalyticsTestData](t,
			adSlotsRequest(env.router, http.MethodGet, "/api/log/self/analytics", otherUsageRead, ""))
		assert.Equal(t, logAnalyticsTotals(1, 20, 4, 5), data.Totals)
		require.Len(t, data.Models, 1)
		assert.Equal(t, "other-pat-model", data.Models[0].Model)
	})

	t.Run("profile read PAT is denied", func(t *testing.T) {
		recorder := adSlotsRequest(env.router, http.MethodGet, "/api/log/self/analytics", profileRead, "")
		envelope := adSlotsExpectStatus(t, recorder, http.StatusForbidden)
		assert.Equal(t, "ACCESS_TOKEN_SCOPE_DENIED", envelope.Code)
		assert.Contains(t, recorder.Body.String(), "usage:read")
	})
}

func TestLogAnalyticsEndpointQueryFailure(t *testing.T) {
	env := setupLogAnalyticsTestEnv(t)
	require.NoError(t, model.LOG_DB.Migrator().DropTable(&model.Log{}))
	recorder := adSlotsRequest(env.router, http.MethodGet, "/api/log/self/analytics", env.buyerToken, "")
	envelope := adSlotsExpectError(t, recorder, http.StatusInternalServerError, "Failed to query analytics")
	assert.Equal(t, "analytics_query_failed", envelope.Code)
	assert.Equal(t, "Failed to query analytics", envelope.MessageKey)
}

func TestLogAnalyticsAggregationDatabases(t *testing.T) {
	for _, dialect := range adSlotsTestDialects() {
		t.Run(dialect.name, func(t *testing.T) {
			dsn := os.Getenv(dialect.env)
			if dialect.env != "" && dsn == "" {
				t.Skip("set " + dialect.env + " to run the " + dialect.name + " analytics aggregation checks")
			}
			runLogAnalyticsAggregationMatrix(t, dialect.name, dsn)
		})
	}
}

// runLogAnalyticsAggregationMatrix exercises the SQL aggregation on one
// dialect. Each scenario uses its own user id so one isolated database can
// serve the whole matrix.
func runLogAnalyticsAggregationMatrix(t *testing.T, kind, dsn string) {
	t.Helper()
	previousLogDB := model.LOG_DB
	previousMain, previousLog := common.MainDatabaseType(), common.LogDatabaseType()
	db, _ := newSCTestDatabase(t, kind, dsn)
	model.LOG_DB = db
	common.SetDatabaseTypes(adSlotsDialectType(kind), adSlotsDialectType(kind))
	require.NoError(t, db.AutoMigrate(&model.Log{}))
	t.Cleanup(func() {
		model.LOG_DB = previousLogDB
		common.SetDatabaseTypes(previousMain, previousLog)
		if sqlDB, err := db.DB(); err == nil {
			_ = sqlDB.Close()
		}
	})

	beijing := time.FixedZone("Asia/Shanghai", 8*3600)
	now := time.Date(2026, 12, 19, 12, 0, 0, 0, beijing)

	t.Run("empty window pads every day with zeroes", func(t *testing.T) {
		empty, err := model.GetUserLogAnalytics(1, 7, now)
		require.NoError(t, err)
		assert.Equal(t, model.UserLogAnalyticsRange{Days: 7, From: "2026-12-13", To: "2026-12-19"}, empty.Range)
		require.Len(t, empty.Daily, 7)
		for i, day := range empty.Daily {
			expectedDate := time.Date(2026, 12, 13+i, 0, 0, 0, 0, beijing).Format("2006-01-02")
			assert.Equal(t, expectedDate, day.Date)
			assert.Equal(t, model.UserLogAnalyticsTotals{}, day.UserLogAnalyticsTotals)
		}
		assert.NotNil(t, empty.Models, "models must encode as [] instead of null")
		assert.Empty(t, empty.Models)
		assert.Equal(t, model.UserLogAnalyticsTotals{}, empty.ModelsOther)
		assert.False(t, empty.Truncated)
		assert.True(t, empty.GeneratedAt.Equal(now))
		_, offset := empty.GeneratedAt.Zone()
		assert.Equal(t, 8*3600, offset)
		assertLogAnalyticsReconciled(t, empty)
	})

	t.Run("Shanghai day boundaries, consume-only, owner isolation and zero-fill", func(t *testing.T) {
		start := time.Date(2026, 12, 17, 0, 0, 0, 0, beijing).Unix()
		beforeStart := start - 1
		midnight18 := time.Date(2026, 12, 18, 0, 0, 0, 0, beijing).Unix()
		endOf17 := midnight18 - 1
		midnight19 := time.Date(2026, 12, 19, 0, 0, 0, 0, beijing).Unix()
		endOf18 := midnight19 - 1
		endOfWindow := time.Date(2026, 12, 20, 0, 0, 0, 0, beijing).Unix()

		// Excluded: one second before the window and exactly at its exclusive end.
		seedLogAnalyticsLog(t, 2, beforeStart, model.LogTypeConsume, "outside-before", 1000, 1000, 1000)
		seedLogAnalyticsLog(t, 2, endOfWindow, model.LogTypeConsume, "outside-after", 1000, 1000, 1000)
		// Day 2026-12-17: the window start (00:00:00) and the last second of the day.
		seedLogAnalyticsLog(t, 2, start, model.LogTypeConsume, "m1", 11, 3, 5)
		seedLogAnalyticsLog(t, 2, endOf17, model.LogTypeConsume, "m2", 7, 2, 1)
		// Day 2026-12-18: exactly midnight and the last second of the day; the
		// zero-quota consume row still counts as a request.
		seedLogAnalyticsLog(t, 2, midnight18, model.LogTypeConsume, "m1", 5, 4, 2)
		seedLogAnalyticsLog(t, 2, endOf18, model.LogTypeConsume, "free", 0, 0, 0)
		// Day 2026-12-19 has no logs and must still be returned with zeroes.
		seedLogAnalyticsNonConsumeLogs(t, 2, start+3600)
		// Another user's consumption in the same window must not leak in.
		seedLogAnalyticsLog(t, 3, midnight18+1800, model.LogTypeConsume, "other-user", 999, 999, 999)

		result, err := model.GetUserLogAnalytics(2, 3, now)
		require.NoError(t, err)
		assert.Equal(t, model.UserLogAnalyticsRange{Days: 3, From: "2026-12-17", To: "2026-12-19"}, result.Range)
		require.Len(t, result.Daily, 3)
		assert.Equal(t, "2026-12-17", result.Daily[0].Date)
		assert.Equal(t, logAnalyticsTotals(2, 18, 5, 6), result.Daily[0].UserLogAnalyticsTotals)
		assert.Equal(t, "2026-12-18", result.Daily[1].Date)
		assert.Equal(t, logAnalyticsTotals(2, 5, 4, 2), result.Daily[1].UserLogAnalyticsTotals)
		assert.Equal(t, "2026-12-19", result.Daily[2].Date)
		assert.Equal(t, model.UserLogAnalyticsTotals{}, result.Daily[2].UserLogAnalyticsTotals, "a day with no logs is zero-filled")

		assert.Equal(t, logAnalyticsTotals(4, 23, 9, 8), result.Totals)
		require.Len(t, result.Models, 3)
		assert.Equal(t, "m1", result.Models[0].Model)
		assert.Equal(t, logAnalyticsTotals(2, 16, 7, 7), result.Models[0].UserLogAnalyticsTotals)
		assert.Equal(t, "m2", result.Models[1].Model)
		assert.Equal(t, logAnalyticsTotals(1, 7, 2, 1), result.Models[1].UserLogAnalyticsTotals)
		assert.Equal(t, "free", result.Models[2].Model)
		assert.Equal(t, logAnalyticsTotals(1, 0, 0, 0), result.Models[2].UserLogAnalyticsTotals)
		assert.Equal(t, model.UserLogAnalyticsTotals{}, result.ModelsOther)
		assert.False(t, result.Truncated)
		assertLogAnalyticsReconciled(t, result)
	})

	t.Run("top 20 models by quota then requests then name with models_other remainder", func(t *testing.T) {
		at := now.Unix() - 60
		// 20 a-models (requests 1), plus z00 with 2 requests at the same quota:
		// z00 first by requests desc, a00..a18 next by name asc; a19 is the
		// 21st model and falls into models_other together with three low-quota
		// models (alpha, beta, gamma).
		seedLogAnalyticsLog(t, 4, at, model.LogTypeConsume, "z00", 500, 1, 1)
		seedLogAnalyticsLog(t, 4, at, model.LogTypeConsume, "z00", 500, 1, 1)
		for i := range 20 {
			seedLogAnalyticsLog(t, 4, at, model.LogTypeConsume, fmt.Sprintf("a%02d", i), 1000, 1, 1)
		}
		seedLogAnalyticsLog(t, 4, at, model.LogTypeConsume, "alpha", 100, 1, 1)
		seedLogAnalyticsLog(t, 4, at, model.LogTypeConsume, "beta", 100, 2, 2)
		seedLogAnalyticsLog(t, 4, at, model.LogTypeConsume, "gamma", 100, 1, 1)
		seedLogAnalyticsLog(t, 4, at, model.LogTypeConsume, "gamma", 100, 1, 1)

		result, err := model.GetUserLogAnalytics(4, 1, now)
		require.NoError(t, err)
		assert.Equal(t, model.UserLogAnalyticsRange{Days: 1, From: "2026-12-19", To: "2026-12-19"}, result.Range)
		require.Len(t, result.Daily, 1)
		assert.Equal(t, logAnalyticsTotals(26, 21400, 27, 27), result.Totals)
		assert.Equal(t, result.Totals, result.Daily[0].UserLogAnalyticsTotals, "a one-day window's daily row is the total")

		assert.True(t, result.Truncated)
		require.Len(t, result.Models, 20)
		assert.Equal(t, "z00", result.Models[0].Model, "more requests wins a quota tie")
		assert.Equal(t, logAnalyticsTotals(2, 1000, 2, 2), result.Models[0].UserLogAnalyticsTotals)
		assert.Equal(t, "a00", result.Models[1].Model)
		assert.Equal(t, "a18", result.Models[19].Model)
		for _, m := range result.Models {
			assert.NotEqual(t, "a19", m.Model)
			assert.NotEqual(t, "alpha", m.Model)
		}
		// a19 (1/1000/1/1) + alpha (1/100/1/1) + beta (1/100/2/2) + gamma (2/200/2/2).
		assert.Equal(t, logAnalyticsTotals(5, 1400, 6, 6), result.ModelsOther)
		assertLogAnalyticsReconciled(t, result)
	})

	t.Run("exactly 20 models is not truncated", func(t *testing.T) {
		at := now.Unix() - 60
		for i := range 20 {
			seedLogAnalyticsLog(t, 5, at, model.LogTypeConsume, fmt.Sprintf("b%02d", i), 10, 1, 1)
		}
		result, err := model.GetUserLogAnalytics(5, 1, now)
		require.NoError(t, err)
		assert.False(t, result.Truncated)
		require.Len(t, result.Models, 20)
		assert.Equal(t, logAnalyticsTotals(20, 200, 20, 20), result.Totals)
		assert.Equal(t, model.UserLogAnalyticsTotals{}, result.ModelsOther)
		assertLogAnalyticsReconciled(t, result)
	})

	t.Run("90 day range", func(t *testing.T) {
		result, err := model.GetUserLogAnalytics(6, 90, now)
		require.NoError(t, err)
		assert.Equal(t, model.UserLogAnalyticsRange{Days: 90, From: "2026-09-21", To: "2026-12-19"}, result.Range)
		require.Len(t, result.Daily, 90)
		assert.Equal(t, "2026-09-21", result.Daily[0].Date)
		assert.Equal(t, "2026-12-19", result.Daily[89].Date)
		assertLogAnalyticsReconciled(t, result)
	})

	t.Run("out of range days is rejected", func(t *testing.T) {
		for _, days := range []int{0, -1, 91} {
			_, err := model.GetUserLogAnalytics(6, days, now)
			assert.Error(t, err, "days=%d", days)
		}
	})
}
