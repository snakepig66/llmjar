package marketplace

// api_stats.go — usage trends and homepage public stats (FRONTEND-REBUILD §5).
//
//   GET /records/usage/stats?days=7  buyer-only daily aggregation of
//                                    mp_requests (requests, tokens, 实付, 省了)
//   GET /stats/public                public homepage strip: 在售模型数, 最低倍率,
//                                    今日调用量, 平台模型数 — cached for 60s
//
// The public endpoint carries aggregates only: no seller id, no listing id, no
// buyer id and no key material (§3.1/§3.5), so it is safe without login.
//
// Route wiring is central. Because one router group cannot be both public and
// UserAuth-gated, two registration functions are exported. Both expect a
// group already scoped to /marketplace (like RegisterRecordRoutes):
//
//	RegisterStatsRoutes(apiRouter.Group("/marketplace", middleware.UserAuth()))
//	RegisterPublicStatsRoutes(apiRouter.Group("/marketplace"))
//
// Both answer in the upstream console envelope (common.ApiSuccess /
// common.ApiErrorStatus).

import (
	"errors"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/gin-gonic/gin"
	"gorm.io/gorm"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/model"
)

// RegisterStatsRoutes mounts the buyer usage-trend endpoint on g. g MUST
// already carry middleware.UserAuth().
func RegisterStatsRoutes(g *gin.RouterGroup) {
	g.GET("/records/usage/stats", getUsageStats)
}

// RegisterPublicStatsRoutes mounts the public homepage-stats endpoint on g.
// g is the public /api group (no login required).
func RegisterPublicStatsRoutes(g *gin.RouterGroup) {
	g.GET("/stats/public", getPublicStats)
	g.GET("/stats/live", getPublicLiveStats)
	g.GET("/stats/events", getPublicRelayEvents)
}

// usageDaysDefault / usageDaysMax bound the ?days= parameter of the trend
// endpoint.
const (
	usageDaysDefault = 7
	usageDaysMax     = 90
)

// usageDayStat is one day (Asia/Shanghai calendar day) of a buyer's usage.
// All amounts are 微元; Tokens counts every token reported by upstream
// (input + output + cache read + cache write).
type usageDayStat struct {
	Date             string `json:"date"` // YYYY-MM-DD, Asia/Shanghai
	Requests         int64  `json:"requests"`
	InputTokens      int64  `json:"input_tokens"`
	OutputTokens     int64  `json:"output_tokens"`
	CacheReadTokens  int64  `json:"cache_read_tokens"`
	CacheWriteTokens int64  `json:"cache_write_tokens"`
	Tokens           int64  `json:"tokens"`
	TotalDebitMicro  int64  `json:"total_debit_micro"`
	SavedMicro       int64  `json:"saved_micro"` // 官方价 − 实付
}

// buyerUsageStats is GET /records/usage/stats's payload. Items is dense:
// every day in [start, end] appears, with zeros for days without traffic.
type buyerUsageStats struct {
	Days  int            `json:"days"`
	Start string         `json:"start"` // YYYY-MM-DD, inclusive
	End   string         `json:"end"`   // YYYY-MM-DD, inclusive (today)
	Items []usageDayStat `json:"items"`
}

// parseUsageDays reads ?days=; invalid or non-positive values fall back to the
// 7-day default and the horizon is capped at 90 days.
func parseUsageDays(c *gin.Context) int {
	raw := c.Query("days")
	if raw == "" {
		return usageDaysDefault
	}
	n, err := strconv.Atoi(raw)
	if err != nil || n < 1 {
		return usageDaysDefault
	}
	if n > usageDaysMax {
		n = usageDaysMax
	}
	return n
}

// aggregateUsageDaily buckets one buyer's mp_requests rows into Asia/Shanghai
// calendar days over [today-(days-1), today]. Aggregation runs in Go rather
// than SQL date functions so SQLite/MySQL/PostgreSQL behave identically.
func aggregateUsageDaily(db *gorm.DB, userID int64, days int, now time.Time) (buyerUsageStats, error) {
	if days < 1 {
		days = 1
	}
	loc, err := time.LoadLocation(shanghaiTZ)
	if err != nil {
		return buyerUsageStats{}, err
	}
	lt := now.In(loc)
	today := time.Date(lt.Year(), lt.Month(), lt.Day(), 0, 0, 0, 0, loc)
	startDay := today.AddDate(0, 0, -(days - 1))
	endExclusive := today.AddDate(0, 0, 1)

	items := make([]usageDayStat, days)
	index := make(map[string]int, days)
	for i := 0; i < days; i++ {
		date := startDay.AddDate(0, 0, i).Format("2006-01-02")
		items[i] = usageDayStat{Date: date}
		index[date] = i
	}

	var rows []Request
	if err := db.Model(&Request{}).
		Select("created_at", "input_tokens", "output_tokens", "cache_read_tokens",
			"cache_write_tokens", "total_debit_micro", "official_cost_micro").
		Where("buyer_user_id = ? AND created_at >= ? AND created_at < ?", userID, startDay, endExclusive).
		Find(&rows).Error; err != nil {
		return buyerUsageStats{}, err
	}
	for i := range rows {
		row := &rows[i]
		idx, ok := index[row.CreatedAt.In(loc).Format("2006-01-02")]
		if !ok {
			// Outside the requested horizon (can only happen on a timezone
			// mismatch); do not silently fold it into a neighbouring day.
			continue
		}
		day := &items[idx]
		day.Requests++
		day.InputTokens += row.InputTokens
		day.OutputTokens += row.OutputTokens
		day.CacheReadTokens += row.CacheReadTokens
		day.CacheWriteTokens += row.CacheWriteTokens
		day.Tokens += row.InputTokens + row.OutputTokens + row.CacheReadTokens + row.CacheWriteTokens
		day.TotalDebitMicro += row.TotalDebitMicro
		day.SavedMicro += row.OfficialCostMicro - row.TotalDebitMicro
	}
	return buyerUsageStats{
		Days:  days,
		Start: startDay.Format("2006-01-02"),
		End:   today.Format("2006-01-02"),
		Items: items,
	}, nil
}

// getUsageStats serves GET /records/usage/stats for the logged-in buyer only.
func getUsageStats(c *gin.Context) {
	userID := consoleUserID(c)
	if userID <= 0 {
		common.ApiErrorStatus(c, http.StatusUnauthorized, errors.New("unauthorized"))
		return
	}
	db := consoleDB(c)
	if db == nil {
		return
	}
	stats, err := aggregateUsageDaily(db, userID, parseUsageDays(c), time.Now())
	if err != nil {
		common.SysError(common.LogText("marketplace usage stats: %s", err.Error()))
		common.ApiErrorStatus(c, http.StatusInternalServerError, errors.New("failed to query usage stats"))
		return
	}
	common.ApiSuccess(c, stats)
}

// publicStats is GET /stats/public's payload. It deliberately contains only
// platform-level aggregates; every field is safe to show to anonymous
// visitors (§3.1/§3.5).
type publicStats struct {
	// ModelsOnSale is the number of distinct (model, vendor) pairs with at
	// least one live or canary listing.
	ModelsOnSale int64 `json:"models_on_sale"`
	// MinMultiplierMilli is the lowest multiplier_milli among live listings
	// (canary supply does not set the advertised floor); 0 when none is live.
	MinMultiplierMilli int64 `json:"min_multiplier_milli"`
	// TodayRequests is the number of mp_requests rows dated today
	// (Asia/Shanghai), including failed requests.
	TodayRequests int64 `json:"today_requests"`
	// PlatformModels is the number of active standard models (mp_models)
	// whose origin vendor has an official price book — the same set the
	// square can advertise (MODEL-CHANNEL-POOL P5).
	PlatformModels int64 `json:"platform_models"`
	// CallableModels is the number of distinct models a buyer can call right
	// now: every model with live/canary seller supply plus every active model
	// the platform serves itself through the plaza (enable_plaza). Models are
	// counted once even when both kinds of supply exist.
	CallableModels int64     `json:"callable_models"`
	GeneratedAt    time.Time `json:"generated_at"`
}

// publicStatsTTL is the FRONTEND-REBUILD §5 cache horizon: the homepage strip
// is refreshed at most once per minute.
const publicStatsTTL = time.Minute

// publicStatsCache is a single process-wide cache slot. The data is
// identical for every caller, so no per-user or per-query key is needed.
var publicStatsCache struct {
	mu    sync.Mutex
	at    time.Time
	value publicStats
	valid bool
}

// resetPublicStatsCache drops the cached snapshot (tests, and any future
// admin "refresh now" path).
func resetPublicStatsCache() {
	publicStatsCache.mu.Lock()
	publicStatsCache.valid = false
	publicStatsCache.at = time.Time{}
	publicStatsCache.value = publicStats{}
	publicStatsCache.mu.Unlock()
}

// cachedPublicStats returns the cached snapshot when it is younger than
// publicStatsTTL, otherwise recomputes and refreshes it. Cache misses are the
// only path that touches the database.
func cachedPublicStats(db *gorm.DB, now time.Time) (publicStats, error) {
	publicStatsCache.mu.Lock()
	defer publicStatsCache.mu.Unlock()
	if publicStatsCache.valid {
		age := now.Sub(publicStatsCache.at)
		if age >= 0 && age < publicStatsTTL {
			return publicStatsCache.value, nil
		}
	}
	stats, err := computePublicStats(db, now)
	if err != nil {
		return publicStats{}, err
	}
	publicStatsCache.value = stats
	publicStatsCache.at = now
	publicStatsCache.valid = true
	return stats, nil
}

// computePublicStats runs the four aggregate queries behind /stats/public.
func computePublicStats(db *gorm.DB, now time.Time) (publicStats, error) {
	stats := publicStats{GeneratedAt: now}

	// Distinct (model, vendor) with live/canary supply and the live-only
	// multiplier floor. The models column is JSON text, so grouping happens
	// in Go (same trade-off as hasLiveListingForModel / loadSquareSupply).
	var listings []Listing
	if err := db.Model(&Listing{}).
		Select("id", "vendor", "models", "multiplier_milli", "status").
		Where("status IN ?", []string{ListingLive, ListingCanary}).
		Find(&listings).Error; err != nil {
		return publicStats{}, err
	}
	ids := make([]int64, len(listings))
	for i := range listings {
		ids[i] = listings[i].ID
	}
	overrides := loadListingModelOverrides(db, ids, now)
	supply := make(map[[2]string]struct{})
	haveLive := false
	for i := range listings {
		l := &listings[i]
		for _, model := range l.Models {
			if !overrides.modelEnabled(l.ID, model) {
				continue
			}
			supply[[2]string{model, l.Vendor}] = struct{}{}
			if l.Status == ListingLive {
				multiplier := overrides.multiplierFor(l.ID, model, l.MultiplierMilli)
				if !haveLive || multiplier < stats.MinMultiplierMilli {
					stats.MinMultiplierMilli = multiplier
					haveLive = true
				}
			}
		}
	}
	stats.ModelsOnSale = int64(len(supply))
	if !haveLive {
		stats.MinMultiplierMilli = 0
	}

	loc, err := time.LoadLocation(shanghaiTZ)
	if err != nil {
		return publicStats{}, err
	}
	lt := now.In(loc)
	dayStart := time.Date(lt.Year(), lt.Month(), lt.Day(), 0, 0, 0, 0, loc)
	dayEnd := dayStart.AddDate(0, 0, 1)
	if err := db.Model(&Request{}).
		Where("created_at >= ? AND created_at < ?", dayStart, dayEnd).
		Count(&stats.TodayRequests).Error; err != nil {
		return publicStats{}, err
	}

	// 平台模型数: active standard models with an official price book under
	// their origin vendor. Counting raw price-book models would include
	// legacy vendor-side duplicates that have no standard-model row.
	pool, err := loadActiveModelPool(db)
	if err != nil {
		return publicStats{}, err
	}
	var platformModels int64
	for _, model := range pool {
		origin := strings.TrimSpace(model.OriginVendor)
		if origin == "" {
			origin = model.Name
		}
		var priced int64
		if err := db.Model(&PriceBook{}).
			Where("model = ? AND vendor = ?", model.Name, origin).
			Count(&priced).Error; err != nil {
			return publicStats{}, err
		}
		if priced > 0 {
			platformModels++
		}
	}
	stats.PlatformModels = platformModels

	// 可调用模型数: distinct model names across seller supply and the
	// platform's own plaza supply. supply above is keyed by (model, vendor),
	// so the model half is re-collected here to count each model once.
	callable := make(map[string]struct{}, len(supply))
	for pair := range supply {
		callable[pair[0]] = struct{}{}
	}
	// A plaza model is only callable when an enabled native channel can serve
	// it (the abilities table the relay selects from). Counting enable_plaza
	// alone would advertise models that fail on every call.
	plazaNames := make([]string, 0, len(pool))
	for _, model := range pool {
		if model.EnablePlaza {
			plazaNames = append(plazaNames, model.Name)
		}
	}
	if len(plazaNames) > 0 {
		var served []string
		if err := db.Model(&model.Ability{}).
			Distinct("abilities.model").
			Joins("JOIN channels ON abilities.channel_id = channels.id").
			Where("abilities.model IN ? AND abilities.enabled = ? AND channels.status = ?", plazaNames, true, common.ChannelStatusEnabled).
			Pluck("abilities.model", &served).Error; err != nil {
			// The plaza half is an add-on to the seller numbers; a failing
			// channel query must not take the whole public strip down.
			common.SysError(common.LogText("marketplace: public stats plaza models: %s", err.Error()))
			served = nil
		}
		for _, name := range served {
			callable[name] = struct{}{}
		}
	}
	stats.CallableModels = int64(len(callable))
	return stats, nil
}

// publicLivePoint is one minute of relay traffic for the anonymous homepage
// chart. Minute is the Unix timestamp at the start of that minute.
type publicLivePoint struct {
	Minute   int64 `json:"minute"`
	Requests int64 `json:"requests"`
	Tokens   int64 `json:"tokens"`
	Abnormal int64 `json:"abnormal"`
}

// publicLiveIncident is an anonymized abnormal-request notice. It deliberately
// omits users, channels, request ids, IP addresses and upstream error text.
type publicLiveIncident struct {
	CreatedAt      int64  `json:"created_at"`
	Model          string `json:"model"`
	Kind           string `json:"kind"`
	UseTimeSeconds int    `json:"use_time_seconds"`
}

type publicLiveStats struct {
	TodayRequests    int64                `json:"today_requests"`
	TodayTokens      int64                `json:"today_tokens"`
	SuccessRateMilli int64                `json:"success_rate_milli"` // 1000 = 100%; -1 = no requests yet
	AbnormalRequests int64                `json:"abnormal_requests"`
	Series           []publicLivePoint    `json:"series"`
	Incidents        []publicLiveIncident `json:"incidents"`
	GeneratedAt      time.Time            `json:"generated_at"`
}

const (
	publicLiveTTL           = 5 * time.Second
	publicLiveSeriesMinutes = 60
	publicLiveIncidentsMax  = 8
)

var publicLiveStatsCache struct {
	mu    sync.Mutex
	at    time.Time
	value publicLiveStats
	valid bool
}

func resetPublicLiveStatsCache() {
	publicLiveStatsCache.mu.Lock()
	publicLiveStatsCache.valid = false
	publicLiveStatsCache.at = time.Time{}
	publicLiveStatsCache.value = publicLiveStats{}
	publicLiveStatsCache.mu.Unlock()
}

func cachedPublicLiveStats(db *gorm.DB, now time.Time) (publicLiveStats, error) {
	publicLiveStatsCache.mu.Lock()
	defer publicLiveStatsCache.mu.Unlock()
	if publicLiveStatsCache.valid {
		age := now.Sub(publicLiveStatsCache.at)
		if age >= 0 && age < publicLiveTTL {
			return publicLiveStatsCache.value, nil
		}
	}
	stats, err := computePublicLiveStats(db, now)
	if err != nil {
		return publicLiveStats{}, err
	}
	publicLiveStatsCache.value = stats
	publicLiveStatsCache.at = now
	publicLiveStatsCache.valid = true
	return stats, nil
}

// classifyPublicLiveLog returns the public incident kind for an abnormal log,
// or an empty string for a normal completion. It mirrors the console's stream
// classification but never exposes the raw upstream error text.
func classifyPublicLiveLog(log *model.Log) string {
	if log == nil || log.Other == "" {
		return ""
	}
	var payload struct {
		StreamStatus struct {
			Status         string `json:"status"`
			EndReason      string `json:"end_reason"`
			ResponseStatus string `json:"response_status"`
		} `json:"stream_status"`
	}
	if err := common.Unmarshal([]byte(log.Other), &payload); err != nil {
		return ""
	}
	stream := payload.StreamStatus
	if stream.EndReason == "client_gone" {
		if log.CompletionTokens == 0 {
			return "client_no_output"
		}
		return "interrupted"
	}
	if stream.Status == "error" ||
		stream.ResponseStatus == "failed" ||
		stream.ResponseStatus == "incomplete" ||
		stream.EndReason == "eof" ||
		stream.EndReason == "scanner_error" {
		return "stream_error"
	}
	return ""
}

// computePublicLiveStats builds the anonymous relay-health snapshot. Rows are
// aggregated in Go rather than SQL date/division functions so SQLite, MySQL
// and PostgreSQL keep the same semantics.
func computePublicLiveStats(logDB *gorm.DB, now time.Time) (publicLiveStats, error) {
	loc, err := time.LoadLocation(shanghaiTZ)
	if err != nil {
		return publicLiveStats{}, err
	}
	lt := now.In(loc)
	dayStart := time.Date(lt.Year(), lt.Month(), lt.Day(), 0, 0, 0, 0, loc)
	dayEnd := dayStart.AddDate(0, 0, 1)
	startUnix := dayStart.Unix()
	endUnix := dayEnd.Unix()

	stats := publicLiveStats{
		SuccessRateMilli: -1,
		Series:           make([]publicLivePoint, publicLiveSeriesMinutes),
		Incidents:        []publicLiveIncident{},
		GeneratedAt:      now,
	}
	windowStart := now.Truncate(time.Minute).Add(-time.Duration(publicLiveSeriesMinutes-1) * time.Minute)
	seriesIndex := make(map[int64]int, publicLiveSeriesMinutes)
	for i := range stats.Series {
		minute := windowStart.Add(time.Duration(i) * time.Minute).Unix()
		stats.Series[i].Minute = minute
		seriesIndex[minute] = i
	}

	var rows []struct {
		CreatedAt        int64 `gorm:"column:created_at"`
		PromptTokens     int   `gorm:"column:prompt_tokens"`
		CompletionTokens int   `gorm:"column:completion_tokens"`
	}
	if err := logDB.Model(&model.Log{}).
		Select("created_at", "prompt_tokens", "completion_tokens").
		Where("type = ? AND created_at >= ? AND created_at < ?", model.LogTypeConsume, startUnix, endUnix).
		Find(&rows).Error; err != nil {
		return publicLiveStats{}, err
	}
	for i := range rows {
		row := &rows[i]
		stats.TodayRequests++
		tokens := int64(row.PromptTokens + row.CompletionTokens)
		stats.TodayTokens += tokens
		minute := time.Unix(row.CreatedAt, 0).Truncate(time.Minute).Unix()
		if idx, ok := seriesIndex[minute]; ok {
			stats.Series[idx].Requests++
			stats.Series[idx].Tokens += tokens
		}
	}

	// The relay writes compact JSON. Prefilter only rows carrying an abnormal
	// marker, then parse those few rows exactly; normal rows never need their
	// much larger `other` payload loaded into memory.
	abnormalCondition := "other LIKE ? OR other LIKE ? OR other LIKE ? OR other LIKE ? OR other LIKE ? OR other LIKE ?"
	abnormalArgs := []any{
		`%"status":"error"%`,
		`%"response_status":"failed"%`,
		`%"response_status":"incomplete"%`,
		`%"end_reason":"client_gone"%`,
		`%"end_reason":"eof"%`,
		`%"end_reason":"scanner_error"%`,
	}
	var candidates []model.Log
	if err := logDB.Model(&model.Log{}).
		Select("created_at", "model_name", "completion_tokens", "use_time", "other").
		Where("type = ? AND created_at >= ? AND created_at < ?", model.LogTypeConsume, startUnix, endUnix).
		Where(abnormalCondition, abnormalArgs...).
		Order("created_at desc").
		Find(&candidates).Error; err != nil {
		return publicLiveStats{}, err
	}
	for i := range candidates {
		candidate := &candidates[i]
		kind := classifyPublicLiveLog(candidate)
		if kind == "" {
			continue
		}
		stats.AbnormalRequests++
		minute := time.Unix(candidate.CreatedAt, 0).Truncate(time.Minute).Unix()
		if idx, ok := seriesIndex[minute]; ok {
			stats.Series[idx].Abnormal++
		}
		if len(stats.Incidents) < publicLiveIncidentsMax {
			stats.Incidents = append(stats.Incidents, publicLiveIncident{
				CreatedAt:      candidate.CreatedAt,
				Model:          candidate.ModelName,
				Kind:           kind,
				UseTimeSeconds: candidate.UseTime,
			})
		}
	}

	if stats.TodayRequests > 0 {
		successful := stats.TodayRequests - stats.AbnormalRequests
		if successful < 0 {
			successful = 0
		}
		stats.SuccessRateMilli = successful * 1000 / stats.TodayRequests
	}
	return stats, nil
}

// getPublicLiveStats serves GET /stats/live (no login). The payload is
// aggregate-only plus anonymized incident categories, so it is safe for the
// public homepage.
func getPublicLiveStats(c *gin.Context) {
	logDB := model.LOG_DB
	if logDB == nil {
		common.ApiErrorStatus(c, http.StatusInternalServerError, errors.New("log database is not initialized"))
		return
	}
	stats, err := cachedPublicLiveStats(logDB, time.Now())
	if err != nil {
		common.SysError(common.LogText("marketplace public live stats: %s", err.Error()))
		common.ApiErrorStatus(c, http.StatusInternalServerError, errors.New("failed to query public live stats"))
		return
	}
	common.ApiSuccess(c, stats)
}

// getPublicStats serves GET /stats/public (no login).
func getPublicStats(c *gin.Context) {
	db := consoleDB(c)
	if db == nil {
		return
	}
	stats, err := cachedPublicStats(db, time.Now())
	if err != nil {
		common.SysError(common.LogText("marketplace public stats: %s", err.Error()))
		common.ApiErrorStatus(c, http.StatusInternalServerError, errors.New("failed to query public stats"))
		return
	}
	common.ApiSuccess(c, stats)
}
