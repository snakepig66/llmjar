package model

import (
	"fmt"
	"time"

	"github.com/QuantumNous/new-api/common"

	"gorm.io/gorm"
)

const (
	// UserLogAnalyticsDefaultDays is the default natural-day window returned by
	// the user usage analytics endpoint.
	UserLogAnalyticsDefaultDays = 7
	// UserLogAnalyticsMaxDays bounds the analytics window.
	UserLogAnalyticsMaxDays = 90

	userLogAnalyticsTopModels = 20
	// Asia/Shanghai is UTC+8 all year round (it has had no daylight saving
	// since 1991), so a fixed offset keeps day boundaries independent of the
	// host timezone database and of the server's local timezone.
	userLogAnalyticsShanghaiOffset = 8 * 60 * 60
	userLogAnalyticsDaySeconds     = 24 * 60 * 60
)

var userLogAnalyticsShanghai = time.FixedZone("Asia/Shanghai", userLogAnalyticsShanghaiOffset)

// UserLogAnalyticsRange describes the inclusive Asia/Shanghai calendar-day
// window covered by the analytics.
type UserLogAnalyticsRange struct {
	Days int    `json:"days"`
	From string `json:"from"`
	To   string `json:"to"`
}

// UserLogAnalyticsTotals is one aggregation bucket of the caller's settled
// consumption logs. Quota is the raw sum of logs.quota (accounting quota units,
// not currency); tokens are raw log token counts; TotalTokens is
// PromptTokens + CompletionTokens, the same definition as SumUsedQuota's tpm.
type UserLogAnalyticsTotals struct {
	Requests         int64 `json:"requests"`
	Quota            int64 `json:"quota"`
	PromptTokens     int64 `json:"prompt_tokens"`
	CompletionTokens int64 `json:"completion_tokens"`
	TotalTokens      int64 `json:"total_tokens"`
}

// UserLogAnalyticsDay is one Asia/Shanghai calendar day in the window. Days
// without consumption logs are still returned with zero totals.
type UserLogAnalyticsDay struct {
	Date string `json:"date"`
	UserLogAnalyticsTotals
}

// UserLogAnalyticsModel is one model's share of the window. At most the top 20
// models by quota are returned.
type UserLogAnalyticsModel struct {
	Model string `json:"model"`
	UserLogAnalyticsTotals
}

// UserLogAnalytics is the payload behind GET /api/log/self/analytics.
//
// Totals and daily are exact over the whole window: they are computed with SQL
// aggregates, so raw log rows are never loaded into Go. Models lists the top 20
// models by quota; when more models exist, Truncated is true and ModelsOther
// carries the aggregate of the remaining models, so
// sum(Models) + ModelsOther == Totals for every counter.
type UserLogAnalytics struct {
	Range       UserLogAnalyticsRange   `json:"range"`
	Totals      UserLogAnalyticsTotals  `json:"totals"`
	Daily       []UserLogAnalyticsDay   `json:"daily"`
	Models      []UserLogAnalyticsModel `json:"models"`
	ModelsOther UserLogAnalyticsTotals  `json:"models_other"`
	GeneratedAt time.Time               `json:"generated_at"`
	Truncated   bool                    `json:"truncated"`
}

type logAnalyticsDailyRow struct {
	Bucket           int64 `gorm:"column:bucket"`
	Requests         int64 `gorm:"column:requests"`
	Quota            int64 `gorm:"column:quota"`
	PromptTokens     int64 `gorm:"column:prompt_tokens"`
	CompletionTokens int64 `gorm:"column:completion_tokens"`
}

type logAnalyticsModelRow struct {
	ModelName        string `gorm:"column:model_name"`
	Requests         int64  `gorm:"column:requests"`
	Quota            int64  `gorm:"column:quota"`
	PromptTokens     int64  `gorm:"column:prompt_tokens"`
	CompletionTokens int64  `gorm:"column:completion_tokens"`
}

// userLogAnalyticsDayBucketExpr returns the SQL expression mapping a
// created_at Unix timestamp to its Asia/Shanghai day number (days since
// 1970-01-01 at UTC+8). It uses integer arithmetic only so the same bucket
// comes out of SQLite, MySQL 8, PostgreSQL 16 and ClickHouse:
//   - SQLite and PostgreSQL divide integers with truncation toward zero, which
//     equals floor for positive Unix timestamps;
//   - MySQL "/" is decimal division, so FLOOR is explicit there;
//   - ClickHouse integer division is intDiv.
func userLogAnalyticsDayBucketExpr() string {
	offset := userLogAnalyticsShanghaiOffset
	day := userLogAnalyticsDaySeconds
	switch {
	case common.UsingLogDatabase(common.DatabaseTypeMySQL):
		return fmt.Sprintf("FLOOR((created_at + %d) / %d)", offset, day)
	case common.UsingLogDatabase(common.DatabaseTypeClickHouse):
		return fmt.Sprintf("intDiv(created_at + %d, %d)", offset, day)
	default:
		return fmt.Sprintf("(created_at + %d) / %d", offset, day)
	}
}

// GetUserLogAnalytics aggregates one user's settled consumption logs
// (type = LogTypeConsume) over the last days Asia/Shanghai calendar days ending
// today. now fixes both the window and generated_at; HTTP handlers pass
// time.Now().
//
// The window is [from 00:00:00, tomorrow 00:00:00) Asia/Shanghai, so the whole
// current day is included and a log written at the next midnight belongs to the
// next day. Logs of other users and all non-consume log types are excluded by
// the SQL predicates; logs are never filtered in Go.
func GetUserLogAnalytics(userId int, days int, now time.Time) (UserLogAnalytics, error) {
	if days < 1 || days > UserLogAnalyticsMaxDays {
		return UserLogAnalytics{}, fmt.Errorf("invalid analytics range: days must be between 1 and %d", UserLogAnalyticsMaxDays)
	}
	localNow := now.In(userLogAnalyticsShanghai)
	today := time.Date(localNow.Year(), localNow.Month(), localNow.Day(), 0, 0, 0, 0, userLogAnalyticsShanghai)
	rangeStart := today.AddDate(0, 0, -(days - 1))
	rangeEnd := today.AddDate(0, 0, 1)

	result := UserLogAnalytics{
		Range: UserLogAnalyticsRange{
			Days: days,
			From: rangeStart.Format("2006-01-02"),
			To:   today.Format("2006-01-02"),
		},
		Daily:       make([]UserLogAnalyticsDay, days),
		Models:      make([]UserLogAnalyticsModel, 0, userLogAnalyticsTopModels),
		GeneratedAt: localNow,
	}
	for i := range days {
		result.Daily[i].Date = rangeStart.AddDate(0, 0, i).Format("2006-01-02")
	}

	// A GORM chain shares and mutates its statement, so each aggregate starts
	// from a fresh window query instead of reusing one chain (otherwise the
	// daily GROUP BY leaks into the model GROUP BY).
	consumptionWindow := func() *gorm.DB {
		return LOG_DB.Table("logs").
			Where("user_id = ? AND type = ? AND created_at >= ? AND created_at < ?",
				userId, LogTypeConsume, rangeStart.Unix(), rangeEnd.Unix())
	}

	// Exact totals: one aggregate row, no raw logs loaded.
	if err := consumptionWindow().
		Select("COUNT(*) AS requests, COALESCE(SUM(quota), 0) AS quota, COALESCE(SUM(prompt_tokens), 0) AS prompt_tokens, COALESCE(SUM(completion_tokens), 0) AS completion_tokens").
		Scan(&result.Totals).Error; err != nil {
		common.SysError(common.LogText("failed to aggregate user analytics totals: %s", err.Error()))
		return UserLogAnalytics{}, common.NewMessage("Failed to query analytics")
	}
	result.Totals.TotalTokens = result.Totals.PromptTokens + result.Totals.CompletionTokens

	// One row per day (at most 90 rows). Grouping by the dialect-specific day
	// bucket keeps all aggregation in SQL and returns zero rows for days with
	// no logs; those days stay zero-filled in result.Daily.
	dayBucketExpr := userLogAnalyticsDayBucketExpr()
	var dailyRows []logAnalyticsDailyRow
	if err := consumptionWindow().
		Select(fmt.Sprintf("%s AS bucket, COUNT(*) AS requests, COALESCE(SUM(quota), 0) AS quota, COALESCE(SUM(prompt_tokens), 0) AS prompt_tokens, COALESCE(SUM(completion_tokens), 0) AS completion_tokens", dayBucketExpr)).
		Group(dayBucketExpr).
		Scan(&dailyRows).Error; err != nil {
		common.SysError(common.LogText("failed to aggregate user analytics by day: %s", err.Error()))
		return UserLogAnalytics{}, common.NewMessage("Failed to query analytics")
	}
	startBucket := (rangeStart.Unix() + userLogAnalyticsShanghaiOffset) / userLogAnalyticsDaySeconds
	for _, row := range dailyRows {
		index := row.Bucket - startBucket
		if index < 0 || index >= int64(days) {
			// The window is aligned to Shanghai midnights, so every row belongs
			// to a returned day; guard against a timezone/driver mismatch instead
			// of folding it into a neighbouring day.
			continue
		}
		day := &result.Daily[index]
		day.Requests = row.Requests
		day.Quota = row.Quota
		day.PromptTokens = row.PromptTokens
		day.CompletionTokens = row.CompletionTokens
		day.TotalTokens = row.PromptTokens + row.CompletionTokens
	}

	// Top 20 models by quota, then requests, then name for a deterministic
	// order. Read one extra row to detect truncation without a second count.
	var modelRows []logAnalyticsModelRow
	if err := consumptionWindow().
		Select("model_name, COUNT(*) AS requests, COALESCE(SUM(quota), 0) AS quota, COALESCE(SUM(prompt_tokens), 0) AS prompt_tokens, COALESCE(SUM(completion_tokens), 0) AS completion_tokens").
		Group("model_name").
		Order("SUM(quota) DESC, COUNT(*) DESC, model_name ASC").
		Limit(userLogAnalyticsTopModels + 1).
		Scan(&modelRows).Error; err != nil {
		common.SysError(common.LogText("failed to aggregate user analytics by model: %s", err.Error()))
		return UserLogAnalytics{}, common.NewMessage("Failed to query analytics")
	}
	if len(modelRows) > userLogAnalyticsTopModels {
		modelRows = modelRows[:userLogAnalyticsTopModels]
		result.Truncated = true
	}
	var topTotals UserLogAnalyticsTotals
	for _, row := range modelRows {
		totals := UserLogAnalyticsTotals{
			Requests:         row.Requests,
			Quota:            row.Quota,
			PromptTokens:     row.PromptTokens,
			CompletionTokens: row.CompletionTokens,
			TotalTokens:      row.PromptTokens + row.CompletionTokens,
		}
		result.Models = append(result.Models, UserLogAnalyticsModel{Model: row.ModelName, UserLogAnalyticsTotals: totals})
		topTotals.Requests += totals.Requests
		topTotals.Quota += totals.Quota
		topTotals.PromptTokens += totals.PromptTokens
		topTotals.CompletionTokens += totals.CompletionTokens
		topTotals.TotalTokens += totals.TotalTokens
	}
	// The remainder of the totals is exactly the models outside the top 20.
	// It is all zeroes when every model fits in the list, which keeps the
	// reconciliation sum(Models) + ModelsOther == Totals true in both cases.
	result.ModelsOther = UserLogAnalyticsTotals{
		Requests:         result.Totals.Requests - topTotals.Requests,
		Quota:            result.Totals.Quota - topTotals.Quota,
		PromptTokens:     result.Totals.PromptTokens - topTotals.PromptTokens,
		CompletionTokens: result.Totals.CompletionTokens - topTotals.CompletionTokens,
		TotalTokens:      result.Totals.TotalTokens - topTotals.TotalTokens,
	}
	return result, nil
}
