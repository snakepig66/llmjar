package controller

import (
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/model"

	"github.com/gin-gonic/gin"
)

// IP direct connection HTTP layer: user application/cancel endpoints and the
// operator review/config endpoints. State transitions, locking and address
// occupancy live in model/direct_ip.go; this file validates payload shapes,
// maps model errors to English messages/statuses and records audit. Approval
// only records the decision; no external firewall or edge provider is called.

const (
	directIPRequestAuditAction = "direct_ip.request"
	directIPCancelAuditAction  = "direct_ip.cancel"
	directIPApproveAuditAction = "direct_ip.approve"
	directIPRejectAuditAction  = "direct_ip.reject"
)

type directIPStatusResponse struct {
	Config               model.DirectIPConfig       `json:"config"`
	Eligible             bool                       `json:"eligible"`
	CumulativeTopUpCents int64                      `json:"cumulative_topup_cents"`
	Pending              *model.DirectIPApplication `json:"pending"`
	Approved             *model.DirectIPApplication `json:"approved"`
}

type directIPApplicationRequest struct {
	Kind    string `json:"kind"`
	Address string `json:"address"`
	Node    string `json:"node"`
	Note    string `json:"note"`
}

type directIPApproveRequest struct {
	Node string `json:"node"`
}

type directIPRejectRequest struct {
	Note string `json:"note"`
}

// respondDirectIPError maps model errors to HTTP statuses and English
// messages. notPendingMessage lets each transition report its own conflict;
// an unrecognized error falls back to 500.
func respondDirectIPError(c *gin.Context, err error, notPendingMessage, fallbackMessage string) {
	var message *common.Message
	switch {
	case errors.As(err, &message):
		common.ApiErrorStatus(c, http.StatusBadRequest, message)
	case errors.Is(err, model.ErrDirectIPNotConfigured):
		common.ApiErrorStatus(c, http.StatusBadRequest, common.NewMessage("IP direct connection is not configured yet"))
	case errors.Is(err, model.ErrDirectIPIneligible):
		common.ApiErrorStatus(c, http.StatusForbidden, common.NewMessage("Your cumulative top-ups have not reached the required amount"))
	case errors.Is(err, model.ErrDirectIPPendingExists):
		common.ApiErrorStatus(c, http.StatusConflict, common.NewMessage("You already have a request waiting for review"))
	case errors.Is(err, model.ErrDirectIPAddressInUse):
		common.ApiErrorStatus(c, http.StatusConflict, common.NewMessage("That address is already in use"))
	case errors.Is(err, model.ErrDirectIPUserNotFound):
		common.ApiErrorStatus(c, http.StatusNotFound, common.NewMessage("User not found"))
	case errors.Is(err, model.ErrDirectIPApplicationNotFound):
		common.ApiErrorStatus(c, http.StatusNotFound, common.NewMessage("Direct IP application not found"))
	case errors.Is(err, model.ErrDirectIPApplicationNotPending):
		if notPendingMessage == "" {
			notPendingMessage = "Only pending IP direct connection applications can be changed"
		}
		common.ApiErrorStatus(c, http.StatusConflict, common.NewMessage(notPendingMessage))
	default:
		if fallbackMessage == "" {
			fallbackMessage = "Failed to process IP direct connection request"
		}
		common.ApiErrorStatus(c, http.StatusInternalServerError, common.NewMessage(fallbackMessage))
	}
}

// GetDirectIP returns the caller's direct-IP configuration view: the operator
// config, the cumulative successful top-up total in cents, eligibility
// (enabled and at or above the configured minimum), the caller's pending
// application and the most recent approved application (either may be null).
func GetDirectIP(c *gin.Context) {
	userID, ok := scCurrentUserID(c)
	if !ok {
		return
	}
	config := model.GetDirectIPConfig()
	cumulative, err := model.GetCumulativeTopUpCents(userID)
	if err != nil {
		common.ApiErrorStatus(c, http.StatusInternalServerError, common.NewMessage("Failed to load IP direct connection status"))
		return
	}
	pending, approved, err := model.GetDirectIPUserOverview(userID)
	if err != nil {
		common.ApiErrorStatus(c, http.StatusInternalServerError, common.NewMessage("Failed to load IP direct connection status"))
		return
	}
	common.ApiSuccess(c, directIPStatusResponse{
		Config:               config,
		Eligible:             config.Enabled && cumulative >= config.MinTopUpCents,
		CumulativeTopUpCents: cumulative,
		Pending:              pending,
		Approved:             approved,
	})
}

// GetDirectIPApplications returns the caller's own applications, newest first,
// optionally filtered by status.
func GetDirectIPApplications(c *gin.Context) {
	userID, ok := scCurrentUserID(c)
	if !ok {
		return
	}
	status := strings.TrimSpace(c.Query("status"))
	if status != "" && !model.IsValidDirectIPApplicationStatus(status) {
		common.ApiErrorStatus(c, http.StatusBadRequest, common.NewMessage("Invalid IP direct connection application status"))
		return
	}
	pageInfo := scPageQuery(c)
	applications, total, err := model.ListDirectIPApplicationsByUser(userID, status, pageInfo)
	if err != nil {
		common.ApiErrorStatus(c, http.StatusInternalServerError, common.NewMessage("Failed to load IP direct connection applications"))
		return
	}
	pageInfo.SetTotal(int(total))
	pageInfo.SetItems(applications)
	common.ApiSuccess(c, pageInfo)
}

// RequestDirectIPApplication validates the request body, creates one pending
// application and audits direct_ip.request with the kind, normalized address
// and application id (never the note or other free text).
func RequestDirectIPApplication(c *gin.Context) {
	userID, ok := scCurrentUserID(c)
	if !ok {
		return
	}
	var request *directIPApplicationRequest
	if err := common.DecodeJson(c.Request.Body, &request); err != nil || request == nil {
		common.ApiErrorStatus(c, http.StatusBadRequest, common.NewMessage("Invalid IP direct connection application payload"))
		return
	}
	application, err := model.RequestDirectIPApplication(userID, request.Kind, request.Address, request.Node, request.Note)
	if err != nil {
		respondDirectIPError(c, err, "", "Failed to submit IP direct connection application")
		return
	}
	model.RecordAuditLog(c, model.AuditLog{
		UserId:    int(userID),
		ActorRole: c.GetInt("role"),
		Category:  model.AuditCategoryOperation,
		Action:    directIPRequestAuditAction,
		Content:   fmt.Sprintf("Requested IP direct connection for %s (%s)", application.Address, application.Kind),
		Other: model.AuditOther{Op: &model.AuditOperation{
			Action: directIPRequestAuditAction,
			Params: model.AuditFields{
				"kind":           application.Kind,
				"address":        application.Address,
				"application_id": application.Id,
			},
		}},
		Success: true,
	})
	common.ApiSuccess(c, application)
}

// CancelDirectIPApplication cancels one pending application owned by the
// caller and releases its address lock. Another user's application answers the
// same 404 as a missing one.
func CancelDirectIPApplication(c *gin.Context) {
	userID, ok := scCurrentUserID(c)
	if !ok {
		return
	}
	applicationID, ok := parseSCPathID(c, "Invalid IP direct connection application ID")
	if !ok {
		return
	}
	application, err := model.CancelDirectIPApplication(userID, applicationID)
	if err != nil {
		respondDirectIPError(c, err, "Only pending IP direct connection applications can be cancelled", "Failed to cancel IP direct connection application")
		return
	}
	model.RecordAuditLog(c, model.AuditLog{
		UserId:    int(userID),
		ActorRole: c.GetInt("role"),
		Category:  model.AuditCategoryOperation,
		Action:    directIPCancelAuditAction,
		Content:   fmt.Sprintf("Cancelled IP direct connection application #%d for %s (%s)", application.Id, application.Address, application.Kind),
		Other: model.AuditOther{Op: &model.AuditOperation{
			Action: directIPCancelAuditAction,
			Params: model.AuditFields{
				"application_id": application.Id,
				"kind":           application.Kind,
				"address":        application.Address,
			},
		}},
		Success: true,
	})
	common.ApiSuccess(c, application)
}

// decodeDirectIPOptionalBody decodes an optional JSON body: an empty body is
// accepted as the zero value, malformed JSON or wrong field types answer 400.
func decodeDirectIPOptionalBody(c *gin.Context, target any, invalidMessage string) bool {
	if err := common.DecodeJson(c.Request.Body, target); err != nil {
		if errors.Is(err, io.EOF) {
			return true
		}
		common.ApiErrorStatus(c, http.StatusBadRequest, common.NewMessage(invalidMessage))
		return false
	}
	return true
}

// AdminGetDirectIPApplications lists every application with applicant
// usernames, newest first, optionally filtered by status.
func AdminGetDirectIPApplications(c *gin.Context) {
	status := strings.TrimSpace(c.Query("status"))
	if status != "" && !model.IsValidDirectIPApplicationStatus(status) {
		common.ApiErrorStatus(c, http.StatusBadRequest, common.NewMessage("Invalid IP direct connection application status"))
		return
	}
	pageInfo := scPageQuery(c)
	applications, total, err := model.ListDirectIPApplicationsAdmin(status, pageInfo)
	if err != nil {
		common.ApiErrorStatus(c, http.StatusInternalServerError, common.NewMessage("Failed to load IP direct connection applications"))
		return
	}
	pageInfo.SetTotal(int(total))
	pageInfo.SetItems(applications)
	common.ApiSuccess(c, pageInfo)
}

// AdminApproveDirectIPApplication approves one pending application, optionally
// overriding the requested node. The decision is only recorded; no external
// firewall is contacted. Audit direct_ip.approve carries kind, address,
// application id and the final node.
func AdminApproveDirectIPApplication(c *gin.Context) {
	operatorID := c.GetInt("id")
	if operatorID <= 0 {
		common.ApiErrorStatus(c, http.StatusUnauthorized, common.NewMessage("Unauthorized, insufficient privileges"))
		return
	}
	applicationID, ok := parseSCPathID(c, "Invalid IP direct connection application ID")
	if !ok {
		return
	}
	var request directIPApproveRequest
	if !decodeDirectIPOptionalBody(c, &request, "Invalid IP direct connection approval payload") {
		return
	}
	application, err := model.ApproveDirectIPApplication(applicationID, int64(operatorID), request.Node)
	if err != nil {
		respondDirectIPError(c, err, "Only pending IP direct connection applications can be approved", "Failed to approve IP direct connection application")
		return
	}
	recordManageAudit(c, directIPApproveAuditAction, map[string]any{
		"kind":           application.Kind,
		"address":        application.Address,
		"application_id": application.Id,
		"node":           application.Node,
	})
	common.ApiSuccess(c, application)
}

// AdminRejectDirectIPApplication rejects one pending application with an
// optional reason and releases its address lock. Audit direct_ip.reject carries
// the application id only.
func AdminRejectDirectIPApplication(c *gin.Context) {
	operatorID := c.GetInt("id")
	if operatorID <= 0 {
		common.ApiErrorStatus(c, http.StatusUnauthorized, common.NewMessage("Unauthorized, insufficient privileges"))
		return
	}
	applicationID, ok := parseSCPathID(c, "Invalid IP direct connection application ID")
	if !ok {
		return
	}
	var request directIPRejectRequest
	if !decodeDirectIPOptionalBody(c, &request, "Invalid IP direct connection rejection payload") {
		return
	}
	application, err := model.RejectDirectIPApplication(applicationID, int64(operatorID), request.Note)
	if err != nil {
		respondDirectIPError(c, err, "Only pending IP direct connection applications can be rejected", "Failed to reject IP direct connection application")
		return
	}
	recordManageAudit(c, directIPRejectAuditAction, map[string]any{
		"application_id": application.Id,
	})
	common.ApiSuccess(c, application)
}

// AdminGetDirectIPConfig returns the normalized direct_ip.config values.
func AdminGetDirectIPConfig(c *gin.Context) {
	common.ApiSuccess(c, model.GetDirectIPConfig())
}

// AdminUpdateDirectIPConfig validates and persists direct_ip.config and audits
// the option key only (never the configured threshold or node list).
func AdminUpdateDirectIPConfig(c *gin.Context) {
	var request *model.DirectIPConfig
	if err := common.DecodeJson(c.Request.Body, &request); err != nil || request == nil {
		common.ApiErrorStatus(c, http.StatusBadRequest, common.NewMessage("Invalid IP direct connection config payload"))
		return
	}
	config, err := model.SaveDirectIPConfig(*request)
	if err != nil {
		var message *common.Message
		if errors.As(err, &message) {
			common.ApiErrorStatus(c, http.StatusBadRequest, message)
			return
		}
		common.ApiErrorStatus(c, http.StatusInternalServerError, common.NewMessage("Failed to save IP direct connection config"))
		return
	}
	recordManageAudit(c, "option.update", map[string]any{"key": model.DirectIPConfigOptionKey})
	common.ApiSuccess(c, config)
}
