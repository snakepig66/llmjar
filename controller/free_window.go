package controller

import (
	"errors"
	"net/http"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/model"

	"github.com/gin-gonic/gin"
)

// Weekly free-model window HTTP layer. The caller reads their own state and
// opens the window; the operator owns the configuration and can reset one
// user's window for support. Eligibility, the once-per-week rule and the
// interval itself live in model/free_window.go; the relay applies the grant in
// relay/helper/price.go.

const (
	freeWindowConfigAuditAction = "growth.free_window.config"
	freeWindowResetAuditAction  = "growth.free_window.reset"
)

type freeWindowConfigRequest struct {
	Enabled             bool     `json:"enabled"`
	Hours               int      `json:"hours"`
	MinTierLevel        int      `json:"min_tier_level"`
	Models              []string `json:"models"`
	RenewPriceSCPerHour int64    `json:"renew_price_sc_per_hour"`
	RenewMaxHours       int      `json:"renew_max_hours"`
}

type freeWindowResetRequest struct {
	UserId int64 `json:"user_id"`
}

type freeWindowRenewRequest struct {
	Hours int `json:"hours"`
}

// GetFreeWindow returns the caller's window state: configuration, eligibility,
// the current week, whether a window is open and whether one may be opened.
func GetFreeWindow(c *gin.Context) {
	userID, ok := scCurrentUserID(c)
	if !ok {
		return
	}
	state, err := model.GetFreeWindowState(userID, time.Now())
	if err != nil {
		common.ApiErrorStatus(c, http.StatusInternalServerError, common.NewMessage("Failed to load free window"))
		return
	}
	common.ApiSuccess(c, state)
}

// StartFreeWindow opens the caller's window for the current week and returns
// the resulting state.
func StartFreeWindow(c *gin.Context) {
	userID, ok := scCurrentUserID(c)
	if !ok {
		return
	}
	state, err := model.ActivateFreeWindow(userID, time.Now())
	if err != nil {
		switch {
		case errors.Is(err, model.ErrFreeWindowDisabled):
			common.ApiErrorStatus(c, http.StatusBadRequest, common.NewMessage("The free window is not available"))
		case errors.Is(err, model.ErrFreeWindowTier):
			common.ApiErrorStatus(c, http.StatusForbidden, common.NewMessage("The growth tier does not unlock the free window"))
		case errors.Is(err, model.ErrFreeWindowUsed):
			common.ApiErrorStatus(c, http.StatusConflict, common.NewMessage("The free window was already used this week"))
		default:
			common.ApiErrorStatus(c, http.StatusInternalServerError, common.NewMessage("Failed to start the free window"))
		}
		return
	}
	common.ApiSuccess(c, state)
}

// RenewFreeWindow buys more hours for the caller's open window and charges SC.
func RenewFreeWindow(c *gin.Context) {
	userID, ok := scCurrentUserID(c)
	if !ok {
		return
	}
	var request *freeWindowRenewRequest
	if err := common.DecodeJson(c.Request.Body, &request); err != nil || request == nil {
		common.ApiErrorStatus(c, http.StatusBadRequest, common.NewMessage("Invalid free window payload"))
		return
	}
	state, balance, err := model.RenewFreeWindow(userID, request.Hours, time.Now())
	if err != nil {
		switch {
		case errors.Is(err, model.ErrFreeWindowRenewUnavailable):
			common.ApiErrorStatus(c, http.StatusBadRequest, common.NewMessage("Free window renewal is not available"))
		case errors.Is(err, model.ErrFreeWindowNotActive):
			common.ApiErrorStatus(c, http.StatusConflict, common.NewMessage("The free window is not open"))
		case errors.Is(err, model.ErrSCInsufficientBalance):
			common.ApiErrorStatus(c, http.StatusPaymentRequired, common.NewMessage("Insufficient SC balance"))
		default:
			var message *common.Message
			if errors.As(err, &message) {
				common.ApiErrorStatus(c, http.StatusBadRequest, message)
				return
			}
			common.ApiErrorStatus(c, http.StatusInternalServerError, common.NewMessage("Failed to renew the free window"))
		}
		return
	}
	common.ApiSuccess(c, gin.H{"state": state, "balance": balance})
}

// GetFreeWindowConfig returns the operator configuration.
func GetFreeWindowConfig(c *gin.Context) {
	common.ApiSuccess(c, model.GetFreeWindowConfig())
}

// UpdateFreeWindowConfig validates and persists the configuration and audits
// the changed values.
func UpdateFreeWindowConfig(c *gin.Context) {
	var request *freeWindowConfigRequest
	if err := common.DecodeJson(c.Request.Body, &request); err != nil || request == nil {
		common.ApiErrorStatus(c, http.StatusBadRequest, common.NewMessage("Invalid free window payload"))
		return
	}
	saved, err := model.SaveFreeWindowConfig(model.FreeWindowConfig{
		Enabled:             request.Enabled,
		Hours:               request.Hours,
		MinTierLevel:        request.MinTierLevel,
		Models:              request.Models,
		RenewPriceSCPerHour: request.RenewPriceSCPerHour,
		RenewMaxHours:       request.RenewMaxHours,
	})
	if err != nil {
		var message *common.Message
		if errors.As(err, &message) {
			common.ApiErrorStatus(c, http.StatusBadRequest, message)
			return
		}
		common.ApiErrorStatus(c, http.StatusInternalServerError, common.NewMessage("Failed to save free window config"))
		return
	}
	recordManageAudit(c, freeWindowConfigAuditAction, map[string]any{
		"enabled":                 saved.Enabled,
		"hours":                   saved.Hours,
		"min_tier_level":          saved.MinTierLevel,
		"models":                  saved.Models,
		"renew_price_sc_per_hour": saved.RenewPriceSCPerHour,
		"renew_max_hours":         saved.RenewMaxHours,
	})
	common.ApiSuccess(c, saved)
}

// ResetFreeWindow clears one user's window so support can undo a mistaken start.
func ResetFreeWindow(c *gin.Context) {
	var request *freeWindowResetRequest
	if err := common.DecodeJson(c.Request.Body, &request); err != nil || request == nil {
		common.ApiErrorStatus(c, http.StatusBadRequest, common.NewMessage("Invalid free window payload"))
		return
	}
	if request.UserId <= 0 {
		common.ApiErrorStatus(c, http.StatusBadRequest, common.NewMessage("user_id must be a positive integer"))
		return
	}
	if err := model.ResetFreeWindow(request.UserId); err != nil {
		common.ApiErrorStatus(c, http.StatusInternalServerError, common.NewMessage("Failed to reset the free window"))
		return
	}
	recordManageAuditFor(c, int(request.UserId), freeWindowResetAuditAction, map[string]any{
		"user_id": request.UserId,
	})
	common.ApiSuccess(c, gin.H{"user_id": request.UserId})
}
