package controller

import (
	"errors"
	"net/http"
	"strconv"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/marketplace"
	"github.com/QuantumNous/new-api/model"

	"github.com/gin-gonic/gin"
)

// Vanity numbers (渠道靓号) HTTP layer: the caller prices and buys a number for
// one of their own channels, reads the numbers they own and the plaza shows a
// public showcase. Prices are operator configured and the feature is off by
// default, so an unpriced number is simply not for sale.

const vanityConfigAuditAction = "growth.vanity.config"

type vanityPurchaseRequest struct {
	Number    string `json:"number"`
	ListingID int64  `json:"listing_id"`
}

// GetVanityQuote prices one number without buying it.
func GetVanityQuote(c *gin.Context) {
	if _, ok := scCurrentUserID(c); !ok {
		return
	}
	quote, err := model.QuoteVanityNumber(c.Query("number"))
	if err != nil {
		var message *common.Message
		if errors.As(err, &message) {
			common.ApiErrorStatus(c, http.StatusBadRequest, message)
			return
		}
		common.ApiErrorStatus(c, http.StatusInternalServerError, common.NewMessage("Failed to quote the vanity number"))
		return
	}
	common.ApiSuccess(c, quote)
}

// GetVanityNumbers lists the caller's own numbers.
func GetVanityNumbers(c *gin.Context) {
	userID, ok := scCurrentUserID(c)
	if !ok {
		return
	}
	numbers, err := model.ListUserVanityNumbers(userID)
	if err != nil {
		common.ApiErrorStatus(c, http.StatusInternalServerError, common.NewMessage("Failed to load vanity numbers"))
		return
	}
	common.ApiSuccess(c, gin.H{"numbers": numbers})
}

// PurchaseVanity buys one number with SC and optionally binds it to a listing.
func PurchaseVanity(c *gin.Context) {
	userID, ok := scCurrentUserID(c)
	if !ok {
		return
	}
	var request *vanityPurchaseRequest
	if err := common.DecodeJson(c.Request.Body, &request); err != nil || request == nil {
		common.ApiErrorStatus(c, http.StatusBadRequest, common.NewMessage("Invalid vanity payload"))
		return
	}
	if request.ListingID < 0 {
		common.ApiErrorStatus(c, http.StatusBadRequest, common.NewMessage("listing_id must not be negative"))
		return
	}
	purchased, balance, err := marketplace.PurchaseVanityNumber(userID, request.Number, request.ListingID)
	if err != nil {
		switch {
		case errors.Is(err, model.ErrVanityTaken):
			common.ApiErrorStatus(c, http.StatusConflict, common.NewMessage("This vanity number is already taken"))
		case errors.Is(err, model.ErrSCInsufficientBalance):
			common.ApiErrorStatus(c, http.StatusPaymentRequired, common.NewMessage("Insufficient SC balance"))
		default:
			var message *common.Message
			if errors.As(err, &message) {
				common.ApiErrorStatus(c, http.StatusBadRequest, message)
				return
			}
			common.ApiErrorStatus(c, http.StatusInternalServerError, common.NewMessage("Failed to buy the vanity number"))
		}
		return
	}
	common.ApiSuccess(c, gin.H{"number": purchased, "balance": balance})
}

// GetVanityShowcase lists bought numbers bound to a channel for the public page.
func GetVanityShowcase(c *gin.Context) {
	limit := 0
	if raw := c.Query("limit"); raw != "" {
		parsed, err := strconv.Atoi(raw)
		if err != nil || parsed < 1 {
			common.ApiErrorStatus(c, http.StatusBadRequest, common.NewMessage("limit must be a positive integer"))
			return
		}
		limit = parsed
	}
	numbers, err := model.ListVanityShowcase(limit)
	if err != nil {
		common.ApiErrorStatus(c, http.StatusInternalServerError, common.NewMessage("Failed to load the vanity showcase"))
		return
	}
	common.ApiSuccess(c, gin.H{"numbers": numbers})
}

// GetVanityConfig returns the operator configuration.
func GetVanityConfig(c *gin.Context) {
	common.ApiSuccess(c, model.GetVanityConfig())
}

// UpdateVanityConfig validates and persists the configuration and audits it.
func UpdateVanityConfig(c *gin.Context) {
	var request *model.VanityConfig
	if err := common.DecodeJson(c.Request.Body, &request); err != nil || request == nil {
		common.ApiErrorStatus(c, http.StatusBadRequest, common.NewMessage("Invalid vanity config payload"))
		return
	}
	saved, err := model.SaveVanityConfig(*request)
	if err != nil {
		var message *common.Message
		if errors.As(err, &message) {
			common.ApiErrorStatus(c, http.StatusBadRequest, message)
			return
		}
		common.ApiErrorStatus(c, http.StatusInternalServerError, common.NewMessage("Failed to save vanity config"))
		return
	}
	recordManageAudit(c, vanityConfigAuditAction, map[string]any{
		"enabled": saved.Enabled,
		"tiers":   len(saved.Tiers),
	})
	common.ApiSuccess(c, saved)
}
