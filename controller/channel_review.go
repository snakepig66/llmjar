package controller

import (
	"errors"
	"fmt"
	"net/http"

	"github.com/gin-gonic/gin"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/marketplace"
	"github.com/QuantumNous/new-api/model"
)

// Channel review (SC bad-review removal) HTTP layer: operator configuration and
// the seller removal endpoint. The atomic SC debit plus review-hide transaction
// lives in marketplace.RemoveReviewWithSC; this file validates requests, maps
// errors to English messages/statuses and records audit.

const (
	channelReviewInsufficientSCMessage = "Insufficient sharer credits for this review removal."
	channelReviewRemovalAuditAction    = "channel_review.remove_sc"
)

// channelReviewConfigRequest is the PUT /channel-review/config body.
// BadRatingThreshold is optional: omitted means the default 3 stars, while an
// explicit 0 is a valid setting that marks no rating as bad.
type channelReviewConfigRequest struct {
	SCRemoveBadCost    int64 `json:"sc_remove_bad_cost"`
	BadRatingThreshold *int  `json:"bad_rating_threshold"`
}

// GetChannelReviewConfig returns the channel_review.config values (cost 0 and
// threshold 3 when unset). Mounted behind RootAuth.
func GetChannelReviewConfig(c *gin.Context) {
	common.ApiSuccess(c, model.GetChannelReviewConfig())
}

// GetChannelReviewRemovalConfig returns the normalized channel_review.config
// values to signed-in users so the seller console can decide whether to offer
// the SC bad-review removal action. Mounted behind UserAuth; it is read-only
// and returns only the same two fields as the operator GET: the SC cost (0
// disables the feature) and the bad-review rating threshold (default 3).
func GetChannelReviewRemovalConfig(c *gin.Context) {
	common.ApiSuccess(c, model.GetChannelReviewConfig())
}

// UpdateChannelReviewConfig validates and persists channel_review.config and
// audits the option key only (never the configured cost or threshold values).
func UpdateChannelReviewConfig(c *gin.Context) {
	var request *channelReviewConfigRequest
	if err := common.DecodeJson(c.Request.Body, &request); err != nil || request == nil {
		common.ApiErrorStatus(c, http.StatusBadRequest, common.NewMessage("Invalid channel review config payload"))
		return
	}
	config := model.ChannelReviewConfig{
		SCRemoveBadCost:    request.SCRemoveBadCost,
		BadRatingThreshold: model.ChannelReviewDefaultBadRatingThreshold,
	}
	if request.BadRatingThreshold != nil {
		config.BadRatingThreshold = *request.BadRatingThreshold
	}
	saved, err := model.SaveChannelReviewConfig(config)
	if err != nil {
		var message *common.Message
		if errors.As(err, &message) {
			common.ApiErrorStatus(c, http.StatusBadRequest, message)
			return
		}
		common.ApiErrorStatus(c, http.StatusInternalServerError, common.NewMessage("Failed to save channel review config"))
		return
	}
	recordManageAudit(c, "option.update", map[string]any{"key": model.ChannelReviewConfigOptionKey})
	common.ApiSuccess(c, saved)
}

// RemoveChannelReviewWithSC hides one bad review of the caller's own listing
// and debits the configured SC cost from the caller's SC account. A missing
// review and a review owned by another seller answer the same 404 so ownership
// can never be probed.
func RemoveChannelReviewWithSC(c *gin.Context) {
	sellerID, ok := scCurrentUserID(c)
	if !ok {
		return
	}
	reviewID, ok := parseSCPathID(c, "Invalid review ID")
	if !ok {
		return
	}
	result, err := marketplace.RemoveReviewWithSC(sellerID, reviewID)
	if err != nil {
		switch {
		case errors.Is(err, marketplace.ErrReviewNotFound):
			common.ApiErrorStatus(c, http.StatusNotFound, common.NewMessage("Review not found"))
		case errors.Is(err, marketplace.ErrReviewRemovalDisabled):
			common.ApiErrorStatus(c, http.StatusBadRequest, common.NewMessage("SC review removal is not enabled"))
		case errors.Is(err, marketplace.ErrReviewAlreadyRemoved):
			common.ApiErrorStatus(c, http.StatusConflict, common.NewMessage("Review has already been removed"))
		case errors.Is(err, marketplace.ErrReviewNotBad):
			common.ApiErrorStatus(c, http.StatusBadRequest, common.NewMessage("Only bad reviews can be removed with SC"))
		case errors.Is(err, marketplace.ErrReviewSelfRemoval):
			common.ApiErrorStatus(c, http.StatusBadRequest, common.NewMessage("Cannot remove your own review"))
		case errors.Is(err, model.ErrSCInsufficientBalance):
			common.ApiErrorStatus(c, http.StatusPaymentRequired, common.NewMessage(channelReviewInsufficientSCMessage), gin.H{"code": "insufficient_sc"})
		case errors.Is(err, model.ErrSCReviewRemovalAlreadyApplied):
			common.ApiErrorStatus(c, http.StatusConflict, common.NewMessage("Review has already been removed"))
		default:
			common.ApiErrorStatus(c, http.StatusInternalServerError, common.NewMessage("Failed to remove review with SC"))
		}
		return
	}
	model.RecordAuditLog(c, model.AuditLog{
		UserId:    int(sellerID),
		ActorRole: c.GetInt("role"),
		Category:  model.AuditCategoryOperation,
		Action:    channelReviewRemovalAuditAction,
		Content:   fmt.Sprintf("Removed review #%d on listing #%d with SC (cost %d SC)", result.ReviewID, result.ListingID, result.Cost),
		Other: model.AuditOther{Op: &model.AuditOperation{
			Action: channelReviewRemovalAuditAction,
			Params: model.AuditFields{
				"review_id":     result.ReviewID,
				"listing_id":    result.ListingID,
				"cost":          result.Cost,
				"balance_after": result.Balance,
			},
		}},
		Success: true,
	})
	common.ApiSuccess(c, result)
}
