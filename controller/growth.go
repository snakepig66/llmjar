package controller

import (
	"errors"
	"net/http"
	"strings"
	"unicode/utf8"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/model"

	"github.com/gin-gonic/gin"
)

// Growth tier and user growth HTTP layer. Growth value is derived from
// successful top-ups and operator adjustments in model/growth.go; this file
// validates the payloads, maps model errors to the English API contract and
// records the tier and adjustment audits. Benefits text is display-only:
// saving tiers never grants or revokes anything.

const (
	growthTiersUpdateAuditAction = "growth.tiers.update"
	growthAdjustAuditAction      = "growth.adjust"
)

type growthTiersRequest struct {
	Tiers []model.GrowthTierInput `json:"tiers"`
}

type growthTiersResponse struct {
	Tiers []model.GrowthTierView `json:"tiers"`
}

// GetGrowthTiers returns every configured tier ordered by level ascending.
func GetGrowthTiers(c *gin.Context) {
	tiers, err := model.ListGrowthTiers()
	if err != nil {
		common.ApiErrorStatus(c, http.StatusInternalServerError, common.NewMessage("Failed to load growth tiers"))
		return
	}
	common.ApiSuccess(c, growthTiersResponse{Tiers: model.GrowthTierViews(tiers)})
}

// UpdateGrowthTiers validates the payload, replaces the complete tier list in
// one transaction and returns the saved list. Audit growth.tiers.update carries
// only the tier count and levels, never names or benefits text.
func UpdateGrowthTiers(c *gin.Context) {
	var request *growthTiersRequest
	if err := common.DecodeJson(c.Request.Body, &request); err != nil || request == nil {
		common.ApiErrorStatus(c, http.StatusBadRequest, common.NewMessage("Invalid growth tiers payload"))
		return
	}
	tiers, err := model.SaveGrowthTiers(request.Tiers)
	if err != nil {
		var message *common.Message
		if errors.As(err, &message) {
			common.ApiErrorStatus(c, http.StatusBadRequest, message)
			return
		}
		common.ApiErrorStatus(c, http.StatusInternalServerError, common.NewMessage("Failed to save growth tiers"))
		return
	}
	levels := make([]int, 0, len(tiers))
	for i := range tiers {
		levels = append(levels, tiers[i].Level)
	}
	recordManageAudit(c, growthTiersUpdateAuditAction, map[string]any{
		"count":  len(tiers),
		"levels": levels,
	})
	common.ApiSuccess(c, growthTiersResponse{Tiers: model.GrowthTierViews(tiers)})
}

// GetUserGrowth returns the caller's own growth value, current tier, next tier
// and progress. No other user's data is read.
func GetUserGrowth(c *gin.Context) {
	userID, ok := scCurrentUserID(c)
	if !ok {
		return
	}
	growth, err := model.GetUserGrowth(userID)
	if err != nil {
		common.ApiErrorStatus(c, http.StatusInternalServerError, common.NewMessage("Failed to load growth"))
		return
	}
	common.ApiSuccess(c, growth)
}

// GetUserGrowthHistory returns one page of the caller's successful top-ups with
// their money in cents and earned growth, newest first.
func GetUserGrowthHistory(c *gin.Context) {
	userID, ok := scCurrentUserID(c)
	if !ok {
		return
	}
	pageInfo := scPageQuery(c)
	items, total, err := model.ListUserGrowthHistory(userID, pageInfo)
	if err != nil {
		common.ApiErrorStatus(c, http.StatusInternalServerError, common.NewMessage("Failed to load growth history"))
		return
	}
	pageInfo.SetTotal(int(total))
	pageInfo.SetItems(items)
	common.ApiSuccess(c, pageInfo)
}

// growthAdjustRequest is the operator payload of one manual growth adjustment.
// Reason is optional in the wire contract and trimmed before validation.
type growthAdjustRequest struct {
	UserId int64  `json:"user_id"`
	Delta  int64  `json:"delta"`
	Reason string `json:"reason"`
}

// AdminAdjustGrowth applies one manual operator adjustment to a user's growth
// value and returns the new total. The model layer re-validates every bound and
// refuses an adjustment that would push the user below zero growth; the manage
// audit carries the target, the delta, the note, the resulting total and the
// ledger ref.
func AdminAdjustGrowth(c *gin.Context) {
	var request *growthAdjustRequest
	if err := common.DecodeJson(c.Request.Body, &request); err != nil || request == nil {
		common.ApiErrorStatus(c, http.StatusBadRequest, common.NewMessage("Invalid growth adjustment payload"))
		return
	}
	if request.UserId <= 0 {
		common.ApiErrorStatus(c, http.StatusBadRequest, common.NewMessage("growth user_id must be a positive integer"))
		return
	}
	if request.Delta == 0 {
		common.ApiErrorStatus(c, http.StatusBadRequest, common.NewMessage("growth delta must not be zero"))
		return
	}
	if request.Delta > model.GrowthMaxAdjustment || request.Delta < -model.GrowthMaxAdjustment {
		common.ApiErrorStatus(c, http.StatusBadRequest, common.NewMessage("growth delta is out of range"))
		return
	}
	reason := strings.TrimSpace(request.Reason)
	if utf8.RuneCountInString(reason) > model.GrowthMaxAdjustReasonRunes {
		common.ApiErrorStatus(c, http.StatusBadRequest, common.NewMessage("growth reason must not exceed {{max}} characters",
			map[string]any{"max": model.GrowthMaxAdjustReasonRunes}))
		return
	}
	result, err := model.AdjustUserGrowth(request.UserId, int64(c.GetInt("id")), request.Delta, reason)
	if err != nil {
		var message *common.Message
		switch {
		case errors.As(err, &message):
			common.ApiErrorStatus(c, http.StatusBadRequest, message)
		case errors.Is(err, model.ErrGrowthUserNotFound):
			common.ApiErrorStatus(c, http.StatusNotFound, common.NewMessage("Growth adjustment user not found"))
		case errors.Is(err, model.ErrGrowthBelowZero):
			common.ApiErrorStatus(c, http.StatusConflict, common.NewMessage("growth must not become negative"))
		default:
			common.ApiErrorStatus(c, http.StatusInternalServerError, common.NewMessage("Failed to adjust growth"))
		}
		return
	}
	recordManageAuditFor(c, int(result.UserId), growthAdjustAuditAction, map[string]any{
		"action":       "Growth value adjustment",
		"username":     result.Username,
		"id":           result.UserId,
		"user_id":      result.UserId,
		"delta":        result.Delta,
		"reason":       reason,
		"growth_after": result.Growth,
		"ref":          result.Ref,
	})
	common.ApiSuccess(c, result)
}

// GetUserGrowthAdjustments returns one page of the caller's own operator
// adjustments, newest first, so the growth page can explain a total that the
// top-up history alone does not reach.
func GetUserGrowthAdjustments(c *gin.Context) {
	userID, ok := scCurrentUserID(c)
	if !ok {
		return
	}
	pageInfo := scPageQuery(c)
	items, total, err := model.ListUserGrowthAdjustments(userID, pageInfo)
	if err != nil {
		common.ApiErrorStatus(c, http.StatusInternalServerError, common.NewMessage("Failed to load growth adjustments"))
		return
	}
	pageInfo.SetTotal(int(total))
	pageInfo.SetItems(items)
	common.ApiSuccess(c, pageInfo)
}
