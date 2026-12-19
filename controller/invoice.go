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

// Invoice HTTP layer: user summary, request creation and withdrawal plus the
// operator configuration, review and issuance endpoints. State transitions,
// locking, amount accounting and invoice-number uniqueness live in
// model/invoice.go; this file validates payload shapes, maps model errors to
// English messages/statuses and records audit. Issuing only records the
// decision: no invoice file is generated or uploaded.

const (
	invoiceRequestAuditAction = "invoice.request"
	invoiceCancelAuditAction  = "invoice.cancel"
	invoiceIssueAuditAction   = "invoice.issue"
	invoiceRejectAuditAction  = "invoice.reject"
)

type invoiceUserSummary struct {
	Config          model.InvoiceConfig `json:"config"`
	TotalTopUpCents int64               `json:"total_topup_cents"`
	UsedCents       int64               `json:"used_cents"`
	AvailableCents  int64               `json:"available_cents"`
}

type invoiceCreateRequest struct {
	Kind        string `json:"kind"`
	AmountCents int64  `json:"amount_cents"`
	Title       string `json:"title"`
	TaxNo       string `json:"tax_no"`
	Email       string `json:"email"`
	Note        string `json:"note"`
}

type invoiceIssueRequest struct {
	InvoiceNo string `json:"invoice_no"`
	Note      string `json:"note"`
}

type invoiceRejectRequest struct {
	Note string `json:"note"`
}

// respondInvoiceError maps model errors to HTTP statuses and English messages.
// notPendingMessage lets each transition report its own conflict; an
// unrecognized error falls back to 500.
func respondInvoiceError(c *gin.Context, err error, notPendingMessage, fallbackMessage string) {
	var message *common.Message
	switch {
	case errors.As(err, &message):
		common.ApiErrorStatus(c, http.StatusBadRequest, message)
	case errors.Is(err, model.ErrInvoiceNotEnabled):
		common.ApiErrorStatus(c, http.StatusBadRequest, common.NewMessage("Invoice request is not enabled"))
	case errors.Is(err, model.ErrInvoiceKindUnavailable):
		common.ApiErrorStatus(c, http.StatusBadRequest, common.NewMessage("This invoice kind is not available"))
	case errors.Is(err, model.ErrInvoiceInsufficientAmount):
		common.ApiErrorStatus(c, http.StatusBadRequest, common.NewMessage("Invoice amount exceeds your invoiceable top-up amount"))
	case errors.Is(err, model.ErrInvoiceRequestNotFound):
		common.ApiErrorStatus(c, http.StatusNotFound, common.NewMessage("Invoice request not found"))
	case errors.Is(err, model.ErrInvoiceRequestNotPending):
		if notPendingMessage == "" {
			notPendingMessage = "Only pending invoice requests can be changed"
		}
		common.ApiErrorStatus(c, http.StatusConflict, common.NewMessage(notPendingMessage))
	case errors.Is(err, model.ErrInvoiceNumberExists):
		common.ApiErrorStatus(c, http.StatusConflict, common.NewMessage("Invoice number already exists"))
	default:
		if fallbackMessage == "" {
			fallbackMessage = "Failed to process invoice request"
		}
		common.ApiErrorStatus(c, http.StatusInternalServerError, common.NewMessage(fallbackMessage))
	}
}

// GetUserInvoices returns the normalized invoice configuration, the caller's
// total successful top-up cents, the cents occupied by pending and issued
// requests and the remaining invoiceable cents.
func GetUserInvoices(c *gin.Context) {
	userID, ok := scCurrentUserID(c)
	if !ok {
		return
	}
	total, used, available, err := model.GetInvoiceSummary(userID)
	if err != nil {
		common.ApiErrorStatus(c, http.StatusInternalServerError, common.NewMessage("Failed to load invoice summary"))
		return
	}
	common.ApiSuccess(c, invoiceUserSummary{
		Config:          model.GetInvoiceConfig(),
		TotalTopUpCents: total,
		UsedCents:       used,
		AvailableCents:  available,
	})
}

// GetUserInvoiceRequests returns the caller's own requests, newest first,
// optionally filtered by exact status.
func GetUserInvoiceRequests(c *gin.Context) {
	userID, ok := scCurrentUserID(c)
	if !ok {
		return
	}
	status := strings.TrimSpace(c.Query("status"))
	if status != "" && !model.IsValidInvoiceRequestStatus(status) {
		common.ApiErrorStatus(c, http.StatusBadRequest, common.NewMessage("Invalid invoice request status"))
		return
	}
	pageInfo := scPageQuery(c)
	requests, total, err := model.ListInvoiceRequestsByUser(userID, status, pageInfo)
	if err != nil {
		common.ApiErrorStatus(c, http.StatusInternalServerError, common.NewMessage("Failed to load invoice requests"))
		return
	}
	pageInfo.SetTotal(int(total))
	pageInfo.SetItems(requests)
	common.ApiSuccess(c, pageInfo)
}

// CreateUserInvoiceRequest validates the payload and creates one pending
// request. Audit invoice.request carries the request id, kind and integer
// amount snapshots only, never the title, tax number, email or note.
func CreateUserInvoiceRequest(c *gin.Context) {
	userID, ok := scCurrentUserID(c)
	if !ok {
		return
	}
	var request *invoiceCreateRequest
	if err := common.DecodeJson(c.Request.Body, &request); err != nil || request == nil {
		common.ApiErrorStatus(c, http.StatusBadRequest, common.NewMessage("Invalid invoice request payload"))
		return
	}
	created, err := model.RequestInvoice(userID, request.Kind, request.AmountCents, request.Title, request.TaxNo, request.Email, request.Note)
	if err != nil {
		respondInvoiceError(c, err, "", "Failed to submit invoice request")
		return
	}
	model.RecordAuditLog(c, model.AuditLog{
		UserId:    int(userID),
		ActorRole: c.GetInt("role"),
		Category:  model.AuditCategoryOperation,
		Action:    invoiceRequestAuditAction,
		Content:   fmt.Sprintf("Requested invoice #%d for %d cents (%s)", created.Id, created.AmountCents, created.Kind),
		Other: model.AuditOther{Op: &model.AuditOperation{
			Action: invoiceRequestAuditAction,
			Params: model.AuditFields{
				"request_id":        created.Id,
				"kind":              created.Kind,
				"amount_cents":      created.AmountCents,
				"tax_cents":         created.TaxCents,
				"face_amount_cents": created.FaceAmountCents,
			},
		}},
		Success: true,
	})
	common.ApiSuccess(c, created)
}

// CancelUserInvoiceRequest withdraws one pending request owned by the caller
// and releases its invoiceable amount. Another user's request answers the same
// 404 as a missing one.
func CancelUserInvoiceRequest(c *gin.Context) {
	userID, ok := scCurrentUserID(c)
	if !ok {
		return
	}
	requestID, ok := parseSCPathID(c, "Invalid invoice request ID")
	if !ok {
		return
	}
	updated, err := model.CancelInvoiceRequest(userID, requestID)
	if err != nil {
		respondInvoiceError(c, err, "This invoice request can no longer be withdrawn.", "Failed to cancel invoice request")
		return
	}
	model.RecordAuditLog(c, model.AuditLog{
		UserId:    int(userID),
		ActorRole: c.GetInt("role"),
		Category:  model.AuditCategoryOperation,
		Action:    invoiceCancelAuditAction,
		Content:   fmt.Sprintf("Withdrew invoice request #%d for %d cents", updated.Id, updated.AmountCents),
		Other: model.AuditOther{Op: &model.AuditOperation{
			Action: invoiceCancelAuditAction,
			Params: model.AuditFields{
				"request_id":        updated.Id,
				"amount_cents":      updated.AmountCents,
				"face_amount_cents": updated.FaceAmountCents,
			},
		}},
		Success: true,
	})
	common.ApiSuccess(c, updated)
}

// AdminGetInvoiceRequests lists every request with applicant usernames, newest
// first, optionally filtered by exact status.
func AdminGetInvoiceRequests(c *gin.Context) {
	status := strings.TrimSpace(c.Query("status"))
	if status != "" && !model.IsValidInvoiceRequestStatus(status) {
		common.ApiErrorStatus(c, http.StatusBadRequest, common.NewMessage("Invalid invoice request status"))
		return
	}
	pageInfo := scPageQuery(c)
	requests, total, err := model.ListInvoiceRequestsAdmin(status, pageInfo)
	if err != nil {
		common.ApiErrorStatus(c, http.StatusInternalServerError, common.NewMessage("Failed to load invoice requests"))
		return
	}
	pageInfo.SetTotal(int(total))
	pageInfo.SetItems(requests)
	common.ApiSuccess(c, pageInfo)
}

// AdminIssueInvoiceRequest issues one pending request with a unique invoice
// number. An optional note replaces the stored note when non-empty; an empty
// note keeps the applicant's note. Audit invoice.issue carries the request id,
// invoice number and integer amount snapshots only.
func AdminIssueInvoiceRequest(c *gin.Context) {
	operatorID := c.GetInt("id")
	if operatorID <= 0 {
		common.ApiErrorStatus(c, http.StatusUnauthorized, common.NewMessage("Unauthorized, insufficient privileges"))
		return
	}
	requestID, ok := parseSCPathID(c, "Invalid invoice request ID")
	if !ok {
		return
	}
	var request *invoiceIssueRequest
	if err := common.DecodeJson(c.Request.Body, &request); err != nil || request == nil {
		common.ApiErrorStatus(c, http.StatusBadRequest, common.NewMessage("Invalid invoice issue payload"))
		return
	}
	updated, err := model.IssueInvoiceRequest(requestID, int64(operatorID), request.InvoiceNo, request.Note)
	if err != nil {
		respondInvoiceError(c, err, "Only pending invoice requests can be issued", "Failed to issue invoice request")
		return
	}
	recordManageAudit(c, invoiceIssueAuditAction, map[string]any{
		"request_id":        updated.Id,
		"invoice_no":        updated.InvoiceNo,
		"amount_cents":      updated.AmountCents,
		"face_amount_cents": updated.FaceAmountCents,
	})
	common.ApiSuccess(c, updated)
}

// AdminRejectInvoiceRequest rejects one pending request with an optional reason
// and releases its invoiceable amount. Audit invoice.reject carries the request
// id and integer amount snapshots only, never the rejection reason.
func AdminRejectInvoiceRequest(c *gin.Context) {
	operatorID := c.GetInt("id")
	if operatorID <= 0 {
		common.ApiErrorStatus(c, http.StatusUnauthorized, common.NewMessage("Unauthorized, insufficient privileges"))
		return
	}
	requestID, ok := parseSCPathID(c, "Invalid invoice request ID")
	if !ok {
		return
	}
	var request invoiceRejectRequest
	if err := common.DecodeJson(c.Request.Body, &request); err != nil && !errors.Is(err, io.EOF) {
		common.ApiErrorStatus(c, http.StatusBadRequest, common.NewMessage("Invalid invoice rejection payload"))
		return
	}
	updated, err := model.RejectInvoiceRequest(requestID, int64(operatorID), request.Note)
	if err != nil {
		respondInvoiceError(c, err, "Only pending invoice requests can be rejected", "Failed to reject invoice request")
		return
	}
	recordManageAudit(c, invoiceRejectAuditAction, map[string]any{
		"request_id":        updated.Id,
		"amount_cents":      updated.AmountCents,
		"face_amount_cents": updated.FaceAmountCents,
	})
	common.ApiSuccess(c, updated)
}

// AdminGetInvoiceConfig returns the normalized invoice.config values.
func AdminGetInvoiceConfig(c *gin.Context) {
	common.ApiSuccess(c, model.GetInvoiceConfig())
}

// AdminUpdateInvoiceConfig validates and persists invoice.config and audits the
// option key only (never the minimum, email flag or kind list).
func AdminUpdateInvoiceConfig(c *gin.Context) {
	var request *model.InvoiceConfig
	if err := common.DecodeJson(c.Request.Body, &request); err != nil || request == nil {
		common.ApiErrorStatus(c, http.StatusBadRequest, common.NewMessage("Invalid invoice config payload"))
		return
	}
	config, err := model.SaveInvoiceConfig(*request)
	if err != nil {
		var message *common.Message
		if errors.As(err, &message) {
			common.ApiErrorStatus(c, http.StatusBadRequest, message)
			return
		}
		common.ApiErrorStatus(c, http.StatusInternalServerError, common.NewMessage("Failed to save invoice config"))
		return
	}
	recordManageAudit(c, "option.update", map[string]any{"key": model.InvoiceConfigOptionKey})
	common.ApiSuccess(c, config)
}
