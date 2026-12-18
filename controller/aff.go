package controller

import (
	"net/http"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/model"

	"github.com/gin-gonic/gin"
)

// affInviteePageResponse is the inviter-visible invitee list. All monetary
// values use the project quota semantics: *_quota is the authoritative internal
// quota (same unit as user.quota/aff_quota), *_amount is quota / quota_per_unit
// for display convenience. Invitees are identified by a masked alias only.
type affInviteePageResponse struct {
	Page         int                    `json:"page"`
	PageSize     int                    `json:"page_size"`
	Total        int                    `json:"total"`
	QuotaPerUnit float64                `json:"quota_per_unit"`
	Items        []model.AffInviteeView `json:"items"`
}

// affBonusResponse combines the inviter's lifetime rebate summary with one page
// of awarded rebate records (zero-rebate rows from a disabled period are not
// listed).
type affBonusResponse struct {
	Summary  *model.AffRebateSummary `json:"summary"`
	Page     int                     `json:"page"`
	PageSize int                     `json:"page_size"`
	Total    int                     `json:"total"`
	Items    []model.AffRebateView   `json:"items"`
}

// GetAffInvitees returns the authenticated inviter's invited users. The inviter
// is always taken from the authenticated session, never from request
// parameters, so one user cannot read another user's invitees.
func GetAffInvitees(c *gin.Context) {
	inviterId := c.GetInt("id")
	if inviterId <= 0 {
		common.ApiErrorStatus(c, http.StatusUnauthorized, common.NewMessage("Unauthorized, insufficient privileges"))
		return
	}
	pageInfo := common.GetPageQuery(c)
	items, total, err := model.GetAffInvitees(inviterId, pageInfo)
	if err != nil {
		common.ApiError(c, err)
		return
	}
	common.ApiSuccess(c, affInviteePageResponse{
		Page:         pageInfo.Page,
		PageSize:     pageInfo.PageSize,
		Total:        int(total),
		QuotaPerUnit: common.QuotaPerUnit,
		Items:        items,
	})
}

// GetAffBonus returns the authenticated inviter's rebate summary and records.
func GetAffBonus(c *gin.Context) {
	inviterId := c.GetInt("id")
	if inviterId <= 0 {
		common.ApiErrorStatus(c, http.StatusUnauthorized, common.NewMessage("Unauthorized, insufficient privileges"))
		return
	}
	pageInfo := common.GetPageQuery(c)
	summary, err := model.GetAffRebateSummary(inviterId)
	if err != nil {
		common.ApiError(c, err)
		return
	}
	items, total, err := model.GetAffRebateRecords(inviterId, pageInfo)
	if err != nil {
		common.ApiError(c, err)
		return
	}
	common.ApiSuccess(c, affBonusResponse{
		Summary:  summary,
		Page:     pageInfo.Page,
		PageSize: pageInfo.PageSize,
		Total:    int(total),
		Items:    items,
	})
}
