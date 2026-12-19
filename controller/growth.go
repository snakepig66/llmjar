package controller

import (
	"errors"
	"net/http"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/model"

	"github.com/gin-gonic/gin"
)

// Growth tier and user growth HTTP layer. Growth value is derived from
// successful top-ups in model/growth.go; this file validates the tier payload,
// maps model errors to the English API contract and records the tier audit.
// Benefits text is display-only: saving tiers never grants or revokes anything.

const growthTiersUpdateAuditAction = "growth.tiers.update"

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
