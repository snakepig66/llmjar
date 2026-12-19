package model

import (
	"errors"
	"strings"
	"sync"
	"unicode/utf8"

	"github.com/shopspring/decimal"
	"gorm.io/gorm"

	"github.com/QuantumNous/new-api/common"
)

// Invoice requests: a user requests an invoice against the money of their
// successful top-up orders, an operator issues it with a unique invoice number
// or rejects it. This batch records the request/issue/review loop only: no
// invoice file is uploaded or stored and no tax authority is contacted.
//
// Amounts are integer cents everywhere (never float). The invoiceable amount of
// a user is:
//
//	available = sum(success top-up money * 100) - sum(amount_cents of pending and issued requests)
//
// Rejected and cancelled requests release their amount. A request's
// amount_cents is the net amount extracted from the top-ups; tax is computed at
// request time from the kind snapshot:
//
//	tax_cents = round(amount_cents * tax_rate_bps / 10000)   (half away from zero, decimal)
//	face_amount_cents = amount_cents + tax_cents
//
// Concurrency: creating a request opens a transaction, locks the user row for
// update (SQLite serializes writers through its immediate transaction), then
// recomputes the available amount and inserts the pending row. Two concurrent
// requests of one user therefore cannot both overdraw the invoiceable total on
// MySQL/PostgreSQL; on SQLite only one writer runs at a time.
//
// invoice_no is stored in a varchar(100) NOT NULL column with an ordinary
// index, not a unique constraint, because empty strings would collide for
// pending rows on MySQL/PostgreSQL. Uniqueness is enforced in code inside the
// issue transaction. A process-wide mutex serializes issuance in one process so
// two concurrent issue calls asking for the same number cannot both pass the
// duplicate check; across multiple processes the duplicate check still reads
// committed rows but is not a database constraint.

const (
	// InvoiceConfigOptionKey stores the JSON invoice.config value.
	InvoiceConfigOptionKey = "invoice.config"

	// InvoiceStatusPending is a request waiting for operator review.
	InvoiceStatusPending = "pending"
	// InvoiceStatusIssued is an issued invoice; its amount stays occupied.
	InvoiceStatusIssued = "issued"
	// InvoiceStatusRejected is a rejected request; its amount is released.
	InvoiceStatusRejected = "rejected"
	// InvoiceStatusCancelled is a user-withdrawn request; its amount is released.
	InvoiceStatusCancelled = "cancelled"

	// InvoiceMinAmountCentsMax bounds the configured minimum request amount.
	InvoiceMinAmountCentsMax int64 = 1_000_000_000_000
	// InvoiceMaxKinds bounds the configured invoice kind list.
	InvoiceMaxKinds = 20
	// InvoiceMaxKindCodeRunes bounds a kind code (varchar(32), [a-z0-9_-]).
	InvoiceMaxKindCodeRunes = 32
	// InvoiceMaxKindNameRunes bounds a kind display name (varchar(50)).
	InvoiceMaxKindNameRunes = 50
	// InvoiceMaxTaxRateBps bounds the tax rate in basis points (0..5000 = 0..50%).
	InvoiceMaxTaxRateBps = 5000
	// InvoiceMaxTitleRunes bounds the invoice title (varchar(100)).
	InvoiceMaxTitleRunes = 100
	// InvoiceMaxTaxNoRunes bounds the taxpayer number (varchar(100)).
	InvoiceMaxTaxNoRunes = 100
	// InvoiceMaxEmailRunes bounds the delivery email (varchar(255)).
	InvoiceMaxEmailRunes = 255
	// InvoiceMaxNoteRunes bounds the applicant note (varchar(500)).
	InvoiceMaxNoteRunes = 500
	// InvoiceMaxInvoiceNoRunes bounds the issued invoice number (varchar(100)).
	InvoiceMaxInvoiceNoRunes = 100
	// InvoiceMaxRejectReasonRunes bounds the rejection reason (varchar(500)).
	InvoiceMaxRejectReasonRunes = 500
)

// InvoiceKindConfig is one configured invoice kind. TaxRateBps is the tax rate
// in basis points: 600 means 6%, 5000 means 50%.
type InvoiceKindConfig struct {
	Code       string `json:"code"`
	Name       string `json:"name"`
	TaxRateBps int    `json:"tax_rate_bps"`
}

// InvoiceConfig is stored at invoice.config. Disabled, minimum 0, email not
// required and no kinds are the defaults. An enabled configuration may still
// have no kinds; requests then answer "This invoice kind is not available".
type InvoiceConfig struct {
	Enabled        bool                `json:"enabled"`
	MinAmountCents int64               `json:"min_amount_cents"`
	EmailRequired  bool                `json:"email_required"`
	Kinds          []InvoiceKindConfig `json:"kinds"`
}

// InvoiceRequest is one invoice request. Kind, KindName and TaxRateBps are
// snapshots taken when the request is created, so later operator configuration
// changes never alter an existing request's tax calculation. InvoiceNo stays
// empty until an operator issues the request; RejectReason stays empty unless
// it is rejected. ReviewedBy/ReviewedAt stay zero until review.
type InvoiceRequest struct {
	Id              int64  `json:"id" gorm:"primaryKey;autoIncrement"`
	UserId          int64  `json:"user_id" gorm:"bigint;not null;index:idx_invoice_user_status,priority:1"`
	Kind            string `json:"kind" gorm:"type:varchar(32);not null"`
	KindName        string `json:"kind_name" gorm:"type:varchar(50);not null"`
	TaxRateBps      int    `json:"tax_rate_bps" gorm:"type:int;not null"`
	AmountCents     int64  `json:"amount_cents" gorm:"bigint;not null"`
	TaxCents        int64  `json:"tax_cents" gorm:"bigint;not null"`
	FaceAmountCents int64  `json:"face_amount_cents" gorm:"bigint;not null"`
	Title           string `json:"title" gorm:"type:varchar(100);not null"`
	TaxNo           string `json:"tax_no" gorm:"type:varchar(100);not null"`
	Email           string `json:"email" gorm:"type:varchar(255);not null"`
	Note            string `json:"note" gorm:"type:varchar(500);not null"`
	Status          string `json:"status" gorm:"type:varchar(16);not null;index:idx_invoice_user_status,priority:2;index:idx_invoice_status_created,priority:1"`
	InvoiceNo       string `json:"invoice_no" gorm:"type:varchar(100);not null;index:idx_invoice_no"`
	RejectReason    string `json:"reject_reason" gorm:"type:varchar(500);not null"`
	ReviewedBy      int64  `json:"reviewed_by" gorm:"bigint;not null"`
	ReviewedAt      int64  `json:"reviewed_at" gorm:"bigint;not null"`
	CreatedAt       int64  `json:"created_at" gorm:"bigint;not null;index:idx_invoice_status_created,priority:2"`
	UpdatedAt       int64  `json:"updated_at" gorm:"bigint;not null"`
}

func (InvoiceRequest) TableName() string { return "mp_invoice_requests" }

// InvoiceRequestAdminView is one operator row with the applicant's username
// attached for support.
type InvoiceRequestAdminView struct {
	InvoiceRequest
	Username string `json:"username"`
}

var (
	// ErrInvoiceNotEnabled means invoice.config is disabled.
	ErrInvoiceNotEnabled = errors.New("invoice request not enabled")
	// ErrInvoiceKindUnavailable means the requested kind is not in the current
	// invoice.config kinds list.
	ErrInvoiceKindUnavailable = errors.New("invoice kind unavailable")
	// ErrInvoiceInsufficientAmount means the requested amount exceeds the
	// caller's invoiceable top-up amount.
	ErrInvoiceInsufficientAmount = errors.New("invoice amount exceeds invoiceable amount")
	// ErrInvoiceRequestNotFound means the request does not exist or belongs to
	// another user.
	ErrInvoiceRequestNotFound = errors.New("invoice request not found")
	// ErrInvoiceRequestNotPending means the request has already left pending.
	ErrInvoiceRequestNotPending = errors.New("invoice request not pending")
	// ErrInvoiceNumberExists means another request already carries the invoice
	// number.
	ErrInvoiceNumberExists = errors.New("invoice number exists")
)

var invoiceRequestStatuses = map[string]struct{}{
	InvoiceStatusPending:   {},
	InvoiceStatusIssued:    {},
	InvoiceStatusRejected:  {},
	InvoiceStatusCancelled: {},
}

// IsValidInvoiceRequestStatus reports whether status is a known request state.
func IsValidInvoiceRequestStatus(status string) bool {
	_, ok := invoiceRequestStatuses[status]
	return ok
}

// invoiceIssueMutex serializes invoice issuance inside one process so the
// code-level invoice_no duplicate check cannot admit two concurrent writers
// with the same number. See the package comment for the multi-process caveat.
var invoiceIssueMutex sync.Mutex

// isValidInvoiceKindCode enforces the 1..32 character [a-z0-9_-] code contract.
func isValidInvoiceKindCode(code string) bool {
	if len(code) < 1 || len(code) > InvoiceMaxKindCodeRunes {
		return false
	}
	for i := range len(code) {
		ch := code[i]
		if (ch < 'a' || ch > 'z') && (ch < '0' || ch > '9') && ch != '_' && ch != '-' {
			return false
		}
	}
	return true
}

// GetInvoiceConfig reads invoice.config from the in-memory option map. A
// missing or malformed value falls back to the disabled defaults; on read the
// minimum is clamped, invalid kinds are dropped, codes/names are trimmed,
// duplicate codes keep the first entry and the list is capped.
func GetInvoiceConfig() InvoiceConfig {
	common.OptionMapRWMutex.RLock()
	raw := common.OptionMap[InvoiceConfigOptionKey]
	common.OptionMapRWMutex.RUnlock()
	return parseInvoiceConfig(raw)
}

func parseInvoiceConfig(raw string) InvoiceConfig {
	config := InvoiceConfig{Kinds: []InvoiceKindConfig{}}
	if strings.TrimSpace(raw) == "" {
		return config
	}
	if err := common.UnmarshalJsonStr(raw, &config); err != nil {
		return InvoiceConfig{Kinds: []InvoiceKindConfig{}}
	}
	if config.MinAmountCents < 0 {
		config.MinAmountCents = 0
	}
	if config.MinAmountCents > InvoiceMinAmountCentsMax {
		config.MinAmountCents = InvoiceMinAmountCentsMax
	}
	kinds := make([]InvoiceKindConfig, 0, len(config.Kinds))
	seen := make(map[string]bool, len(config.Kinds))
	for _, rawKind := range config.Kinds {
		code := strings.TrimSpace(rawKind.Code)
		name := strings.TrimSpace(rawKind.Name)
		if !isValidInvoiceKindCode(code) || name == "" || utf8.RuneCountInString(name) > InvoiceMaxKindNameRunes {
			continue
		}
		if rawKind.TaxRateBps < 0 || rawKind.TaxRateBps > InvoiceMaxTaxRateBps {
			continue
		}
		if seen[code] {
			continue
		}
		seen[code] = true
		kinds = append(kinds, InvoiceKindConfig{Code: code, Name: name, TaxRateBps: rawKind.TaxRateBps})
		if len(kinds) >= InvoiceMaxKinds {
			break
		}
	}
	config.Kinds = kinds
	return config
}

// ValidateInvoiceConfig enforces the strict write-side contract of
// invoice.config: min_amount_cents in [0, 1e12]; each kind code trimmed and
// 1..32 characters of [a-z0-9_-]; each name trimmed and 1..50 characters; each
// tax_rate_bps in [0, 5000]; duplicate codes are de-duplicated keeping the
// first entry; at most 20 kinds after de-duplication. An enabled configuration
// may have an empty kinds list.
func ValidateInvoiceConfig(config InvoiceConfig) (InvoiceConfig, error) {
	if config.MinAmountCents < 0 {
		return InvoiceConfig{}, common.NewMessage("min_amount_cents must not be negative")
	}
	if config.MinAmountCents > InvoiceMinAmountCentsMax {
		return InvoiceConfig{}, common.NewMessage("min_amount_cents must not exceed {{max}}", map[string]any{"max": InvoiceMinAmountCentsMax})
	}
	normalized := InvoiceConfig{
		Enabled:        config.Enabled,
		MinAmountCents: config.MinAmountCents,
		EmailRequired:  config.EmailRequired,
		Kinds:          make([]InvoiceKindConfig, 0, len(config.Kinds)),
	}
	seen := make(map[string]bool, len(config.Kinds))
	for i, rawKind := range config.Kinds {
		code := strings.TrimSpace(rawKind.Code)
		if code == "" {
			return InvoiceConfig{}, common.NewMessage("kind code at index {{index}} is required", map[string]any{"index": i + 1})
		}
		if !isValidInvoiceKindCode(code) {
			return InvoiceConfig{}, common.NewMessage("kind code at index {{index}} must be 1 to {{max}} characters of a-z, 0-9, _ or -",
				map[string]any{"index": i + 1, "max": InvoiceMaxKindCodeRunes})
		}
		name := strings.TrimSpace(rawKind.Name)
		if name == "" {
			return InvoiceConfig{}, common.NewMessage("kind name at index {{index}} is required", map[string]any{"index": i + 1})
		}
		if utf8.RuneCountInString(name) > InvoiceMaxKindNameRunes {
			return InvoiceConfig{}, common.NewMessage("kind name at index {{index}} must not exceed {{max}} characters",
				map[string]any{"index": i + 1, "max": InvoiceMaxKindNameRunes})
		}
		if rawKind.TaxRateBps < 0 || rawKind.TaxRateBps > InvoiceMaxTaxRateBps {
			return InvoiceConfig{}, common.NewMessage("tax_rate_bps at index {{index}} must be between 0 and {{max}}",
				map[string]any{"index": i + 1, "max": InvoiceMaxTaxRateBps})
		}
		if seen[code] {
			continue
		}
		seen[code] = true
		normalized.Kinds = append(normalized.Kinds, InvoiceKindConfig{Code: code, Name: name, TaxRateBps: rawKind.TaxRateBps})
		if len(normalized.Kinds) > InvoiceMaxKinds {
			return InvoiceConfig{}, common.NewMessage("kinds must not exceed {{max}} entries", map[string]any{"max": InvoiceMaxKinds})
		}
	}
	return normalized, nil
}

// SaveInvoiceConfig validates and persists invoice.config through the shared
// option path so the database row and OptionMap stay in sync.
func SaveInvoiceConfig(config InvoiceConfig) (InvoiceConfig, error) {
	validated, err := ValidateInvoiceConfig(config)
	if err != nil {
		return InvoiceConfig{}, err
	}
	if validated.Kinds == nil {
		validated.Kinds = []InvoiceKindConfig{}
	}
	encoded, err := common.Marshal(validated)
	if err != nil {
		return InvoiceConfig{}, common.NewMessage("Failed to save invoice config")
	}
	if err := UpdateOption(InvoiceConfigOptionKey, string(encoded)); err != nil {
		var message *common.Message
		if errors.As(err, &message) {
			return InvoiceConfig{}, message
		}
		common.SysError(common.LogText("failed to save invoice config: %s", err.Error()))
		return InvoiceConfig{}, common.NewMessage("Failed to save invoice config")
	}
	return validated, nil
}

// invoiceTopUpCents sums the money (yuan) of a user's successful top-up orders
// and converts the exact decimal total to cents, using the same conversion as
// GetCumulativeTopUpCents so invoiceable and direct-IP eligibility totals agree.
// The db handle lets callers reuse the query inside a transaction.
func invoiceTopUpCents(db *gorm.DB, userID int64) (int64, error) {
	var topUps []TopUp
	if err := db.Select("money").Where("user_id = ? AND status = ?", userID, common.TopUpStatusSuccess).Find(&topUps).Error; err != nil {
		return 0, err
	}
	total := decimal.NewFromInt(0)
	for i := range topUps {
		total = total.Add(decimal.NewFromFloat(topUps[i].Money))
	}
	return total.Mul(decimal.NewFromInt(100)).Round(0).IntPart(), nil
}

// invoiceUsedCents sums the amount_cents of a user's pending and issued
// requests. Rejected and cancelled requests do not occupy invoiceable amount.
func invoiceUsedCents(db *gorm.DB, userID int64) (int64, error) {
	var requests []InvoiceRequest
	if err := db.Select("amount_cents").
		Where("user_id = ? AND status IN ?", userID, []string{InvoiceStatusPending, InvoiceStatusIssued}).
		Find(&requests).Error; err != nil {
		return 0, err
	}
	var used int64
	for i := range requests {
		used += requests[i].AmountCents
	}
	return used, nil
}

// GetInvoiceSummary returns the caller's total successful top-up cents, the
// cents currently occupied by pending and issued requests, and the remaining
// invoiceable cents. A user without successful top-ups (or without a user row)
// has zero totals. The available amount never goes below zero, which only
// matters for inconsistent data.
func GetInvoiceSummary(userID int64) (totalTopUpCents, usedCents, availableCents int64, err error) {
	totalTopUpCents, err = invoiceTopUpCents(DB, userID)
	if err != nil {
		return 0, 0, 0, err
	}
	usedCents, err = invoiceUsedCents(DB, userID)
	if err != nil {
		return 0, 0, 0, err
	}
	return totalTopUpCents, usedCents, max(totalTopUpCents-usedCents, 0), nil
}

// invoiceTaxCents computes round(amountCents * taxRateBps / 10000) with decimal
// arithmetic, rounding half away from zero.
func invoiceTaxCents(amountCents int64, taxRateBps int) int64 {
	if amountCents <= 0 || taxRateBps <= 0 {
		return 0
	}
	tax := decimal.NewFromInt(amountCents).
		Mul(decimal.NewFromInt(int64(taxRateBps))).
		Div(decimal.NewFromInt(10000)).
		Round(0)
	return tax.IntPart()
}

// normalizeInvoiceEmail trims and validates an optional delivery email: at most
// 255 characters, no whitespace or control characters, a single "@", a local
// part of at most 64 characters, and a syntactically valid lower-cased domain.
// An empty input is valid here; email_required is enforced by the caller.
func normalizeInvoiceEmail(raw string) (string, error) {
	email := strings.TrimSpace(raw)
	if email == "" {
		return "", nil
	}
	if utf8.RuneCountInString(email) > InvoiceMaxEmailRunes {
		return "", common.NewMessage("email must not exceed {{max}} characters", map[string]any{"max": InvoiceMaxEmailRunes})
	}
	if strings.IndexFunc(email, func(r rune) bool { return r <= 0x20 || r == 0x7f }) >= 0 {
		return "", common.NewMessage("email must be a valid email address")
	}
	local, domain, found := strings.Cut(email, "@")
	if !found || local == "" || strings.Contains(domain, "@") {
		return "", common.NewMessage("email must be a valid email address")
	}
	if utf8.RuneCountInString(local) > 64 || strings.HasPrefix(local, ".") || strings.HasSuffix(local, ".") || strings.Contains(local, "..") {
		return "", common.NewMessage("email must be a valid email address")
	}
	if !isValidDirectIPDomain(strings.ToLower(domain)) {
		return "", common.NewMessage("email must be a valid email address")
	}
	return email, nil
}

func invoiceRequestListQuery(userID int64, status string) *gorm.DB {
	query := DB.Model(&InvoiceRequest{})
	if userID > 0 {
		query = query.Where("user_id = ?", userID)
	}
	if status != "" {
		query = query.Where("status = ?", status)
	}
	return query
}

// ListInvoiceRequestsByUser returns one page of a user's own requests, newest
// first.
func ListInvoiceRequestsByUser(userID int64, status string, pageInfo *common.PageInfo) ([]InvoiceRequest, int64, error) {
	requests := make([]InvoiceRequest, 0)
	var total int64
	if err := invoiceRequestListQuery(userID, status).Count(&total).Error; err != nil {
		return nil, 0, err
	}
	start, ok := scPageStart(pageInfo, total)
	if !ok {
		return requests, total, nil
	}
	if err := invoiceRequestListQuery(userID, status).
		Order("created_at DESC, id DESC").
		Limit(pageInfo.GetPageSize()).
		Offset(start).
		Find(&requests).Error; err != nil {
		return nil, 0, err
	}
	return requests, total, nil
}

// ListInvoiceRequestsAdmin returns one page of every request with the
// applicant's username attached for operator support, newest first.
func ListInvoiceRequestsAdmin(status string, pageInfo *common.PageInfo) ([]InvoiceRequestAdminView, int64, error) {
	views := make([]InvoiceRequestAdminView, 0)
	var total int64
	if err := invoiceRequestListQuery(0, status).Count(&total).Error; err != nil {
		return nil, 0, err
	}
	start, ok := scPageStart(pageInfo, total)
	if !ok {
		return views, total, nil
	}
	requests := make([]InvoiceRequest, 0)
	if err := invoiceRequestListQuery(0, status).
		Order("created_at DESC, id DESC").
		Limit(pageInfo.GetPageSize()).
		Offset(start).
		Find(&requests).Error; err != nil {
		return nil, 0, err
	}
	ids := make([]int64, 0, len(requests))
	seen := make(map[int64]bool, len(requests))
	for i := range requests {
		if !seen[requests[i].UserId] {
			seen[requests[i].UserId] = true
			ids = append(ids, requests[i].UserId)
		}
	}
	usernames := make(map[int64]string, len(ids))
	if len(ids) > 0 {
		var rows []struct {
			Id       int64
			Username string
		}
		if err := DB.Table("users").Select("id, username").Where("id IN ?", ids).Scan(&rows).Error; err != nil {
			return nil, 0, err
		}
		for i := range rows {
			usernames[rows[i].Id] = rows[i].Username
		}
	}
	for i := range requests {
		views = append(views, InvoiceRequestAdminView{
			InvoiceRequest: requests[i],
			Username:       usernames[requests[i].UserId],
		})
	}
	return views, total, nil
}

// RequestInvoice creates one pending invoice request. Validation order is:
// config enabled, kind available, amount bounds, title/tax_no/email/note
// bounds, then inside one transaction (after locking the user row) the
// available-amount check and insertion. The kind name and tax rate are
// snapshotted into the row.
func RequestInvoice(userID int64, rawKind string, amountCents int64, rawTitle, rawTaxNo, rawEmail, rawNote string) (*InvoiceRequest, error) {
	config := GetInvoiceConfig()
	if !config.Enabled {
		return nil, ErrInvoiceNotEnabled
	}
	kindCode := strings.ToLower(strings.TrimSpace(rawKind))
	var kind *InvoiceKindConfig
	for i := range config.Kinds {
		if config.Kinds[i].Code == kindCode {
			kind = &config.Kinds[i]
			break
		}
	}
	if kind == nil {
		return nil, ErrInvoiceKindUnavailable
	}
	if amountCents <= 0 {
		return nil, common.NewMessage("amount_cents must be a positive integer")
	}
	if amountCents < config.MinAmountCents {
		return nil, common.NewMessage("amount_cents must be at least {{min}}", map[string]any{"min": config.MinAmountCents})
	}
	title := strings.TrimSpace(rawTitle)
	if title == "" {
		return nil, common.NewMessage("title is required")
	}
	if utf8.RuneCountInString(title) > InvoiceMaxTitleRunes {
		return nil, common.NewMessage("title must not exceed {{max}} characters", map[string]any{"max": InvoiceMaxTitleRunes})
	}
	taxNo := strings.TrimSpace(rawTaxNo)
	if utf8.RuneCountInString(taxNo) > InvoiceMaxTaxNoRunes {
		return nil, common.NewMessage("tax_no must not exceed {{max}} characters", map[string]any{"max": InvoiceMaxTaxNoRunes})
	}
	email, err := normalizeInvoiceEmail(rawEmail)
	if err != nil {
		return nil, err
	}
	if config.EmailRequired && email == "" {
		return nil, common.NewMessage("An email address is required: the issued invoice is delivered there.")
	}
	note := strings.TrimSpace(rawNote)
	if utf8.RuneCountInString(note) > InvoiceMaxNoteRunes {
		return nil, common.NewMessage("note must not exceed {{max}} characters", map[string]any{"max": InvoiceMaxNoteRunes})
	}
	taxCents := invoiceTaxCents(amountCents, kind.TaxRateBps)
	faceCents := amountCents + taxCents

	var created InvoiceRequest
	err = DB.Transaction(func(tx *gorm.DB) error {
		var user User
		userErr := lockForUpdate(tx).Select("id").Where("id = ?", userID).First(&user).Error
		if userErr != nil && !errors.Is(userErr, gorm.ErrRecordNotFound) {
			return userErr
		}
		total, totalErr := invoiceTopUpCents(tx, userID)
		if totalErr != nil {
			return totalErr
		}
		used, usedErr := invoiceUsedCents(tx, userID)
		if usedErr != nil {
			return usedErr
		}
		if amountCents > max(total-used, 0) {
			return ErrInvoiceInsufficientAmount
		}
		now := common.GetTimestamp()
		created = InvoiceRequest{
			UserId:          userID,
			Kind:            kind.Code,
			KindName:        kind.Name,
			TaxRateBps:      kind.TaxRateBps,
			AmountCents:     amountCents,
			TaxCents:        taxCents,
			FaceAmountCents: faceCents,
			Title:           title,
			TaxNo:           taxNo,
			Email:           email,
			Note:            note,
			Status:          InvoiceStatusPending,
			CreatedAt:       now,
			UpdatedAt:       now,
		}
		return tx.Create(&created).Error
	})
	if err != nil {
		return nil, err
	}
	return &created, nil
}

// CancelInvoiceRequest withdraws one pending request owned by userID. A missing
// request and another user's request both answer ErrInvoiceRequestNotFound; a
// non-pending request answers ErrInvoiceRequestNotPending. The amount is
// released because cancelled rows no longer occupy invoiceable cents.
func CancelInvoiceRequest(userID, requestID int64) (*InvoiceRequest, error) {
	var updated InvoiceRequest
	err := DB.Transaction(func(tx *gorm.DB) error {
		var request InvoiceRequest
		err := lockForUpdate(tx).Where("id = ?", requestID).First(&request).Error
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return ErrInvoiceRequestNotFound
		}
		if err != nil {
			return err
		}
		if request.UserId != userID {
			return ErrInvoiceRequestNotFound
		}
		if request.Status != InvoiceStatusPending {
			return ErrInvoiceRequestNotPending
		}
		now := common.GetTimestamp()
		result := tx.Model(&InvoiceRequest{}).
			Where("id = ? AND user_id = ? AND status = ?", requestID, userID, InvoiceStatusPending).
			Updates(map[string]any{"status": InvoiceStatusCancelled, "updated_at": now})
		if result.Error != nil {
			return result.Error
		}
		if result.RowsAffected != 1 {
			return ErrInvoiceRequestNotPending
		}
		request.Status = InvoiceStatusCancelled
		request.UpdatedAt = now
		updated = request
		return nil
	})
	if err != nil {
		return nil, err
	}
	return &updated, nil
}

// IssueInvoiceRequest issues one pending request with a globally unique invoice
// number. The optional note replaces the stored note when non-empty; an empty
// note keeps the applicant's original note. Issuance keeps the amount occupied
// because issued requests still consume invoiceable cents. A repeated or
// non-pending request answers ErrInvoiceRequestNotPending; an invoice number
// already present on any request answers ErrInvoiceNumberExists.
func IssueInvoiceRequest(requestID, operatorID int64, rawInvoiceNo, rawNote string) (*InvoiceRequest, error) {
	invoiceNo := strings.TrimSpace(rawInvoiceNo)
	if invoiceNo == "" {
		return nil, common.NewMessage("invoice_no is required")
	}
	if utf8.RuneCountInString(invoiceNo) > InvoiceMaxInvoiceNoRunes {
		return nil, common.NewMessage("invoice_no must not exceed {{max}} characters", map[string]any{"max": InvoiceMaxInvoiceNoRunes})
	}
	note := strings.TrimSpace(rawNote)
	if utf8.RuneCountInString(note) > InvoiceMaxNoteRunes {
		return nil, common.NewMessage("note must not exceed {{max}} characters", map[string]any{"max": InvoiceMaxNoteRunes})
	}

	invoiceIssueMutex.Lock()
	defer invoiceIssueMutex.Unlock()

	var updated InvoiceRequest
	err := DB.Transaction(func(tx *gorm.DB) error {
		var request InvoiceRequest
		err := lockForUpdate(tx).Where("id = ?", requestID).First(&request).Error
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return ErrInvoiceRequestNotFound
		}
		if err != nil {
			return err
		}
		if request.Status != InvoiceStatusPending {
			return ErrInvoiceRequestNotPending
		}
		var duplicateCount int64
		if err := tx.Model(&InvoiceRequest{}).Where("invoice_no = ?", invoiceNo).Count(&duplicateCount).Error; err != nil {
			return err
		}
		if duplicateCount > 0 {
			return ErrInvoiceNumberExists
		}
		now := common.GetTimestamp()
		updates := map[string]any{
			"status":      InvoiceStatusIssued,
			"invoice_no":  invoiceNo,
			"reviewed_by": operatorID,
			"reviewed_at": now,
			"updated_at":  now,
		}
		if note != "" {
			updates["note"] = note
		}
		result := tx.Model(&InvoiceRequest{}).
			Where("id = ? AND status = ?", requestID, InvoiceStatusPending).
			Updates(updates)
		if result.Error != nil {
			return result.Error
		}
		if result.RowsAffected != 1 {
			return ErrInvoiceRequestNotPending
		}
		request.Status = InvoiceStatusIssued
		request.InvoiceNo = invoiceNo
		if note != "" {
			request.Note = note
		}
		request.ReviewedBy = operatorID
		request.ReviewedAt = now
		request.UpdatedAt = now
		updated = request
		return nil
	})
	if err != nil {
		return nil, err
	}
	return &updated, nil
}

// RejectInvoiceRequest rejects one pending request with an optional reason
// (trimmed, up to 500 runes; empty is allowed). Rejection releases the amount
// because rejected rows no longer occupy invoiceable cents. The applicant's
// note is left untouched. A repeated or non-pending request answers
// ErrInvoiceRequestNotPending.
func RejectInvoiceRequest(requestID, operatorID int64, rawReason string) (*InvoiceRequest, error) {
	reason := strings.TrimSpace(rawReason)
	if utf8.RuneCountInString(reason) > InvoiceMaxRejectReasonRunes {
		return nil, common.NewMessage("note must not exceed {{max}} characters", map[string]any{"max": InvoiceMaxRejectReasonRunes})
	}
	var updated InvoiceRequest
	err := DB.Transaction(func(tx *gorm.DB) error {
		var request InvoiceRequest
		err := lockForUpdate(tx).Where("id = ?", requestID).First(&request).Error
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return ErrInvoiceRequestNotFound
		}
		if err != nil {
			return err
		}
		if request.Status != InvoiceStatusPending {
			return ErrInvoiceRequestNotPending
		}
		now := common.GetTimestamp()
		result := tx.Model(&InvoiceRequest{}).
			Where("id = ? AND status = ?", requestID, InvoiceStatusPending).
			Updates(map[string]any{
				"status":        InvoiceStatusRejected,
				"reject_reason": reason,
				"reviewed_by":   operatorID,
				"reviewed_at":   now,
				"updated_at":    now,
			})
		if result.Error != nil {
			return result.Error
		}
		if result.RowsAffected != 1 {
			return ErrInvoiceRequestNotPending
		}
		request.Status = InvoiceStatusRejected
		request.RejectReason = reason
		request.ReviewedBy = operatorID
		request.ReviewedAt = now
		request.UpdatedAt = now
		updated = request
		return nil
	})
	if err != nil {
		return nil, err
	}
	return &updated, nil
}
