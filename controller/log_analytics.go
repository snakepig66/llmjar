package controller

import (
	"net/http"
	"strconv"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/model"

	"github.com/gin-gonic/gin"
)

// GetLogAnalytics serves GET /api/log/self/analytics: the signed-in caller's
// own settled consumption (type=2) aggregated by Asia/Shanghai calendar day and
// model. The caller always comes from the authenticated context; user_id is
// neither read nor accepted.
//
// ?days= defaults to 7 and must be an integer in 1..90. A missing or empty
// parameter uses the default; anything else outside that range is a 400 with
// code "invalid_analytics_range".
func GetLogAnalytics(c *gin.Context) {
	days := model.UserLogAnalyticsDefaultDays
	if raw := c.Query("days"); raw != "" {
		parsed, err := strconv.Atoi(raw)
		if err != nil || parsed < 1 || parsed > model.UserLogAnalyticsMaxDays {
			common.ApiErrorStatus(c, http.StatusBadRequest,
				common.NewMessage("Invalid analytics range"),
				gin.H{"code": "invalid_analytics_range"})
			return
		}
		days = parsed
	}
	analytics, err := model.GetUserLogAnalytics(c.GetInt("id"), days, time.Now())
	if err != nil {
		common.ApiErrorStatus(c, http.StatusInternalServerError, err, gin.H{"code": "analytics_query_failed"})
		return
	}
	common.ApiSuccess(c, analytics)
}
