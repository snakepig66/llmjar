package controller

import (
	"errors"
	"io"
	"net/http"
	"strings"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/model"

	"github.com/gin-gonic/gin"
)

// Seller application center HTTP layer: applicant endpoints (list, detail,
// submit) and operator review endpoints (list, approve, reject). Validation,
// pending dedupe, row locking and the review state machine live in
// model/application.go; this file decodes payloads, maps model errors to the
// English API contract and records the review audit. Approving an application
// only records the workflow decision: no listing status, pool model or ban is
// changed here.

const (
	applicationApproveAuditAction = "application.approve"
	applicationRejectAuditAction  = "application.reject"
)

type sellerApplicationRequest struct {
	Type      string `json:"type"`
	ListingId int64  `json:"listing_id"`
	Model     string `json:"model"`
	Message   string `json:"message"`
}

type applicationReviewRequest struct {
	Note string `json:"note"`
}

// respondApplicationError maps model errors to HTTP statuses and English
// messages. notPendingMessage lets approve and reject report their own conflict;
// an unrecognized error falls back to 500 with the caller's message.
func respondApplicationError(c *gin.Context, err error, notPendingMessage, fallbackMessage string) {
	var message *common.Message
	switch {
	case errors.As(err, &message):
		common.ApiErrorStatus(c, http.StatusBadRequest, message)
	case errors.Is(err, model.ErrApplicationUserNotFound):
		common.ApiErrorStatus(c, http.StatusNotFound, common.NewMessage("User not found"))
	case errors.Is(err, model.ErrApplicationListingNotFound):
		common.ApiErrorStatus(c, http.StatusNotFound, common.NewMessage("Listing not found"))
	case errors.Is(err, model.ErrApplicationPendingExists):
		common.ApiErrorStatus(c, http.StatusConflict, common.NewMessage("You already have a pending application for this target"))
	case errors.Is(err, model.ErrApplicationNotFound):
		common.ApiErrorStatus(c, http.StatusNotFound, common.NewMessage("Application not found"))
	case errors.Is(err, model.ErrApplicationNotPending):
		if notPendingMessage == "" {
			notPendingMessage = "Only pending applications can be changed"
		}
		common.ApiErrorStatus(c, http.StatusConflict, common.NewMessage(notPendingMessage))
	default:
		if fallbackMessage == "" {
			fallbackMessage = "Failed to process application"
		}
		common.ApiErrorStatus(c, http.StatusInternalServerError, common.NewMessage(fallbackMessage))
	}
}

// GetSellerApplications returns the caller's own applications, newest first,
// optionally filtered by type and status.
func GetSellerApplications(c *gin.Context) {
	userID, ok := scCurrentUserID(c)
	if !ok {
		return
	}
	appType := strings.TrimSpace(c.Query("type"))
	if appType != "" && !model.IsValidApplicationType(appType) {
		common.ApiErrorStatus(c, http.StatusBadRequest, common.NewMessage("Invalid application type"))
		return
	}
	status := strings.TrimSpace(c.Query("status"))
	if status != "" && !model.IsValidApplicationStatus(status) {
		common.ApiErrorStatus(c, http.StatusBadRequest, common.NewMessage("Invalid application status"))
		return
	}
	pageInfo := scPageQuery(c)
	applications, total, err := model.ListApplicationsByUser(userID, appType, status, pageInfo)
	if err != nil {
		common.ApiErrorStatus(c, http.StatusInternalServerError, common.NewMessage("Failed to load applications"))
		return
	}
	items := make([]model.ApplicationUserView, 0, len(applications))
	for i := range applications {
		items = append(items, applications[i].UserView())
	}
	pageInfo.SetTotal(int(total))
	pageInfo.SetItems(items)
	common.ApiSuccess(c, pageInfo)
}

// GetSellerApplication returns one application owned by the caller. Another
// user's application answers the same 404 as a missing one.
func GetSellerApplication(c *gin.Context) {
	userID, ok := scCurrentUserID(c)
	if !ok {
		return
	}
	applicationID, ok := parseSCPathID(c, "Invalid application ID")
	if !ok {
		return
	}
	application, err := model.GetApplicationForUser(userID, applicationID)
	if err != nil {
		respondApplicationError(c, err, "", "Failed to load application")
		return
	}
	common.ApiSuccess(c, application.UserView())
}

// CreateSellerApplication validates the payload and creates one pending
// application for the caller. A duplicate pending target answers 409; a missing,
// foreign or soft-deleted listing answers the same 404.
func CreateSellerApplication(c *gin.Context) {
	userID, ok := scCurrentUserID(c)
	if !ok {
		return
	}
	var request *sellerApplicationRequest
	if err := common.DecodeJson(c.Request.Body, &request); err != nil || request == nil {
		common.ApiErrorStatus(c, http.StatusBadRequest, common.NewMessage("Invalid application payload"))
		return
	}
	application, err := model.RequestApplication(userID, request.Type, request.ListingId, request.Model, request.Message)
	if err != nil {
		respondApplicationError(c, err, "", "Failed to submit application")
		return
	}
	common.ApiSuccess(c, application.UserView())
}

// AdminGetApplications lists every application with applicant usernames,
// newest first, optionally filtered by type and status.
func AdminGetApplications(c *gin.Context) {
	appType := strings.TrimSpace(c.Query("type"))
	if appType != "" && !model.IsValidApplicationType(appType) {
		common.ApiErrorStatus(c, http.StatusBadRequest, common.NewMessage("Invalid application type"))
		return
	}
	status := strings.TrimSpace(c.Query("status"))
	if status != "" && !model.IsValidApplicationStatus(status) {
		common.ApiErrorStatus(c, http.StatusBadRequest, common.NewMessage("Invalid application status"))
		return
	}
	pageInfo := scPageQuery(c)
	applications, total, err := model.ListApplicationsAdmin(appType, status, pageInfo)
	if err != nil {
		common.ApiErrorStatus(c, http.StatusInternalServerError, common.NewMessage("Failed to load applications"))
		return
	}
	pageInfo.SetTotal(int(total))
	pageInfo.SetItems(applications)
	common.ApiSuccess(c, pageInfo)
}

// adminApplicationReviewAudit records the decision with the application id,
// type, applicant, listing id and model only. Free text (message, review note)
// never enters audit params.
func adminApplicationReviewAudit(c *gin.Context, action string, application *model.Application) {
	recordManageAudit(c, action, map[string]any{
		"application_id": application.Id,
		"type":           application.Type,
		"target_user_id": application.UserId,
		"listing_id":     application.ListingId,
		"model":          application.Model,
	})
}

// AdminApproveApplication approves one pending application with an optional
// note (≤500 runes). Only the decision is recorded; no listing, model pool or
// ban is changed. Audit application.approve carries ids/type only.
func AdminApproveApplication(c *gin.Context) {
	operatorID := c.GetInt("id")
	if operatorID <= 0 {
		common.ApiErrorStatus(c, http.StatusUnauthorized, common.NewMessage("Unauthorized, insufficient privileges"))
		return
	}
	applicationID, ok := parseSCPathID(c, "Invalid application ID")
	if !ok {
		return
	}
	var request applicationReviewRequest
	if err := common.DecodeJson(c.Request.Body, &request); err != nil && !errors.Is(err, io.EOF) {
		common.ApiErrorStatus(c, http.StatusBadRequest, common.NewMessage("Invalid application approval payload"))
		return
	}
	application, err := model.ApproveApplication(applicationID, int64(operatorID), request.Note)
	if err != nil {
		respondApplicationError(c, err, "Only pending applications can be approved", "Failed to approve application")
		return
	}
	adminApplicationReviewAudit(c, applicationApproveAuditAction, application)
	common.ApiSuccess(c, application)
}

// AdminRejectApplication rejects one pending application with an optional note
// (≤500 runes). Only the decision is recorded. Audit application.reject carries
// ids/type only.
func AdminRejectApplication(c *gin.Context) {
	operatorID := c.GetInt("id")
	if operatorID <= 0 {
		common.ApiErrorStatus(c, http.StatusUnauthorized, common.NewMessage("Unauthorized, insufficient privileges"))
		return
	}
	applicationID, ok := parseSCPathID(c, "Invalid application ID")
	if !ok {
		return
	}
	var request applicationReviewRequest
	if err := common.DecodeJson(c.Request.Body, &request); err != nil && !errors.Is(err, io.EOF) {
		common.ApiErrorStatus(c, http.StatusBadRequest, common.NewMessage("Invalid application rejection payload"))
		return
	}
	application, err := model.RejectApplication(applicationID, int64(operatorID), request.Note)
	if err != nil {
		respondApplicationError(c, err, "Only pending applications can be rejected", "Failed to reject application")
		return
	}
	adminApplicationReviewAudit(c, applicationRejectAuditAction, application)
	common.ApiSuccess(c, application)
}
