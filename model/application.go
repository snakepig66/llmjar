package model

import (
	"errors"
	"strings"
	"unicode/utf8"

	"gorm.io/gorm"

	"github.com/QuantumNous/new-api/common"
)

// Seller application center: certification, new-model and unban requests plus
// the operator review workflow. This module only records the request and the
// decision; approving an application never changes a listing's status, adds a
// model to the pool or lifts a ban. Operators apply the approved outcome out of
// band.
//
// The mp_applications table stores one row per application. A user may hold at
// most one pending application per type + target; the target is the listing id
// for certification/unban and the canonical (lower-case) model name for
// new_model. Creation runs in one transaction that locks the applicant's user
// row before counting pending rows, so concurrent requests for the same target
// serialize on SQLite (single writer), MySQL and PostgreSQL and admit at most
// one pending row. After an application is approved or rejected the same target
// may be applied for again (a new round).

const (
	// ApplicationTypeCertification marks a seller certification request.
	ApplicationTypeCertification = "certification"
	// ApplicationTypeNewModel marks a request to add a new model to the pool.
	ApplicationTypeNewModel = "new_model"
	// ApplicationTypeUnban marks a request to lift a seller ban.
	ApplicationTypeUnban = "unban"

	// ApplicationStatusPending is an application waiting for operator review.
	ApplicationStatusPending = "pending"
	// ApplicationStatusApproved is an approved application.
	ApplicationStatusApproved = "approved"
	// ApplicationStatusRejected is a rejected application.
	ApplicationStatusRejected = "rejected"

	// ApplicationMaxMessageRunes bounds the applicant message (varchar(1000)).
	ApplicationMaxMessageRunes = 1000
	// ApplicationMaxModelRunes bounds a new-model target name (varchar(100)).
	ApplicationMaxModelRunes = 100
	// ApplicationMaxNoteRunes bounds the operator review note (varchar(500)).
	ApplicationMaxNoteRunes = 500
	// applicationListingDeletedStatus mirrors marketplace.ListingDeleted. The
	// root model package cannot import marketplace (marketplace imports model),
	// so the one non-deleted listing predicate is kept in sync by name.
	applicationListingDeletedStatus = "deleted"
)

// Application is one seller application record. ListingId is the target
// listing for certification/unban and 0 for new_model; Model is the canonical
// lower-case target model for new_model and empty otherwise. ReviewedBy and
// ReviewedAt stay zero until an operator approves or rejects the row.
type Application struct {
	Id         int64  `json:"id" gorm:"primaryKey;autoIncrement"`
	UserId     int64  `json:"user_id" gorm:"bigint;not null;index:idx_mp_app_user_status,priority:1"`
	Type       string `json:"type" gorm:"type:varchar(16);not null;index:idx_mp_app_user_status,priority:2;index:idx_mp_app_type_status,priority:1"`
	ListingId  int64  `json:"listing_id" gorm:"bigint;not null"`
	Model      string `json:"model" gorm:"type:varchar(100);not null"`
	Message    string `json:"message" gorm:"type:varchar(1000);not null"`
	Status     string `json:"status" gorm:"type:varchar(16);not null;index:idx_mp_app_user_status,priority:3;index:idx_mp_app_status_created,priority:1;index:idx_mp_app_type_status,priority:2"`
	ReviewNote string `json:"review_note" gorm:"type:varchar(500);not null"`
	ReviewedBy int64  `json:"reviewed_by" gorm:"bigint;not null"`
	ReviewedAt int64  `json:"reviewed_at" gorm:"bigint;not null"`
	CreatedAt  int64  `json:"created_at" gorm:"bigint;not null;index:idx_mp_app_status_created,priority:2"`
	UpdatedAt  int64  `json:"updated_at" gorm:"bigint;not null"`
}

func (Application) TableName() string { return "mp_applications" }

// ApplicationUserView is the applicant-facing projection of an application. It
// deliberately omits ReviewedBy so the administrator id never reaches the
// applicant's console.
type ApplicationUserView struct {
	Id         int64  `json:"id"`
	Type       string `json:"type"`
	ListingId  int64  `json:"listing_id"`
	Model      string `json:"model"`
	Message    string `json:"message"`
	Status     string `json:"status"`
	ReviewNote string `json:"review_note"`
	ReviewedAt int64  `json:"reviewed_at"`
	CreatedAt  int64  `json:"created_at"`
	UpdatedAt  int64  `json:"updated_at"`
}

// UserView returns the applicant-facing projection without the reviewer id.
func (a Application) UserView() ApplicationUserView {
	return ApplicationUserView{
		Id:         a.Id,
		Type:       a.Type,
		ListingId:  a.ListingId,
		Model:      a.Model,
		Message:    a.Message,
		Status:     a.Status,
		ReviewNote: a.ReviewNote,
		ReviewedAt: a.ReviewedAt,
		CreatedAt:  a.CreatedAt,
		UpdatedAt:  a.UpdatedAt,
	}
}

// ApplicationAdminView is one operator row with the applicant's username
// attached for support, alongside the reviewer id.
type ApplicationAdminView struct {
	Application
	Username string `json:"username"`
}

var (
	// ErrApplicationUserNotFound means the authenticated user row disappeared.
	ErrApplicationUserNotFound = errors.New("application user not found")
	// ErrApplicationListingNotFound means the target listing does not exist,
	// belongs to another seller or is soft-deleted. The three cases are
	// deliberately indistinguishable so the API cannot probe listing existence.
	ErrApplicationListingNotFound = errors.New("application listing not found")
	// ErrApplicationPendingExists means the applicant already holds a pending
	// application for the same type and target.
	ErrApplicationPendingExists = errors.New("application pending exists")
	// ErrApplicationNotFound means the application does not exist or belongs to
	// another user.
	ErrApplicationNotFound = errors.New("application not found")
	// ErrApplicationNotPending means the application has already left the
	// pending state.
	ErrApplicationNotPending = errors.New("application not pending")
)

var applicationTypes = map[string]struct{}{
	ApplicationTypeCertification: {},
	ApplicationTypeNewModel:      {},
	ApplicationTypeUnban:         {},
}

var applicationStatuses = map[string]struct{}{
	ApplicationStatusPending:  {},
	ApplicationStatusApproved: {},
	ApplicationStatusRejected: {},
}

// IsValidApplicationType reports whether t is an exact known application type.
func IsValidApplicationType(t string) bool {
	_, ok := applicationTypes[t]
	return ok
}

// IsValidApplicationStatus reports whether s is an exact known application
// state.
func IsValidApplicationStatus(s string) bool {
	_, ok := applicationStatuses[s]
	return ok
}

// normalizeApplicationType accepts the three request types after trimming and
// lower-casing the submitted value. Query filters use IsValidApplicationType
// directly and therefore stay exact.
func normalizeApplicationType(raw string) (string, error) {
	appType := strings.ToLower(strings.TrimSpace(raw))
	if !IsValidApplicationType(appType) {
		return "", common.NewMessage("type must be one of certification, new_model, unban")
	}
	return appType, nil
}

// normalizeApplicationModel canonicalizes a new_model target: surrounding
// whitespace is trimmed, the name is stored lower-case so pending dedupe
// behaves identically on case-insensitive MySQL collations and case-sensitive
// SQLite/PostgreSQL collations, control characters are rejected and the rune
// length is bounded to the varchar(100) column.
func normalizeApplicationModel(raw string) (string, error) {
	modelName := strings.ToLower(strings.TrimSpace(raw))
	if modelName == "" {
		return "", common.NewMessage("model is required for new_model applications")
	}
	if strings.IndexFunc(modelName, func(r rune) bool { return r < 0x20 || r == 0x7f }) >= 0 {
		return "", common.NewMessage("model must not contain control characters")
	}
	if utf8.RuneCountInString(modelName) > ApplicationMaxModelRunes {
		return "", common.NewMessage("model must not exceed {{max}} characters", map[string]any{"max": ApplicationMaxModelRunes})
	}
	return modelName, nil
}

func normalizeApplicationMessage(raw string) (string, error) {
	message := strings.TrimSpace(raw)
	if message == "" {
		return "", common.NewMessage("message is required")
	}
	if utf8.RuneCountInString(message) > ApplicationMaxMessageRunes {
		return "", common.NewMessage("message must not exceed {{max}} characters", map[string]any{"max": ApplicationMaxMessageRunes})
	}
	return message, nil
}

func normalizeApplicationReviewNote(raw string) (string, error) {
	note := strings.TrimSpace(raw)
	if utf8.RuneCountInString(note) > ApplicationMaxNoteRunes {
		return "", common.NewMessage("note must not exceed {{max}} characters", map[string]any{"max": ApplicationMaxNoteRunes})
	}
	return note, nil
}

// applicationListQuery builds the shared filtered query. A non-positive userID
// selects every applicant (operator view); empty type/status mean no filter.
func applicationListQuery(userID int64, appType, status string) *gorm.DB {
	query := DB.Model(&Application{})
	if userID > 0 {
		query = query.Where("user_id = ?", userID)
	}
	if appType != "" {
		query = query.Where("type = ?", appType)
	}
	if status != "" {
		query = query.Where("status = ?", status)
	}
	return query
}

// ListApplicationsByUser returns one page of a user's own applications, newest
// first.
func ListApplicationsByUser(userID int64, appType, status string, pageInfo *common.PageInfo) ([]Application, int64, error) {
	applications := make([]Application, 0)
	var total int64
	if err := applicationListQuery(userID, appType, status).Count(&total).Error; err != nil {
		return nil, 0, err
	}
	start, ok := scPageStart(pageInfo, total)
	if !ok {
		return applications, total, nil
	}
	if err := applicationListQuery(userID, appType, status).
		Order("created_at DESC, id DESC").
		Limit(pageInfo.GetPageSize()).
		Offset(start).
		Find(&applications).Error; err != nil {
		return nil, 0, err
	}
	return applications, total, nil
}

// GetApplicationForUser returns one application owned by userID. A missing
// application and another user's application both answer
// ErrApplicationNotFound.
func GetApplicationForUser(userID, applicationID int64) (*Application, error) {
	var application Application
	err := DB.Where("id = ? AND user_id = ?", applicationID, userID).Take(&application).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return nil, ErrApplicationNotFound
	}
	if err != nil {
		return nil, err
	}
	return &application, nil
}

// ListApplicationsAdmin returns one page of every application with the
// applicant's username attached, newest first.
func ListApplicationsAdmin(appType, status string, pageInfo *common.PageInfo) ([]ApplicationAdminView, int64, error) {
	views := make([]ApplicationAdminView, 0)
	var total int64
	if err := applicationListQuery(0, appType, status).Count(&total).Error; err != nil {
		return nil, 0, err
	}
	start, ok := scPageStart(pageInfo, total)
	if !ok {
		return views, total, nil
	}
	applications := make([]Application, 0)
	if err := applicationListQuery(0, appType, status).
		Order("created_at DESC, id DESC").
		Limit(pageInfo.GetPageSize()).
		Offset(start).
		Find(&applications).Error; err != nil {
		return nil, 0, err
	}
	ids := make([]int64, 0, len(applications))
	seen := make(map[int64]bool, len(applications))
	for i := range applications {
		if !seen[applications[i].UserId] {
			seen[applications[i].UserId] = true
			ids = append(ids, applications[i].UserId)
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
	for i := range applications {
		views = append(views, ApplicationAdminView{
			Application: applications[i],
			Username:    usernames[applications[i].UserId],
		})
	}
	return views, total, nil
}

// createApplicationTx inserts one pending application in a transaction that
// first locks the applicant's user row. The lock serializes concurrent requests
// from the same user; the pending count then sees every earlier committed
// application before the insert. Any validation or conflict rolls the whole
// transaction back, leaving no row behind.
func createApplicationTx(userID int64, appType string, listingID int64, modelName, message string) (*Application, error) {
	var created Application
	err := DB.Transaction(func(tx *gorm.DB) error {
		var user User
		err := lockForUpdate(tx).Select("id").Where("id = ?", userID).First(&user).Error
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return ErrApplicationUserNotFound
		}
		if err != nil {
			return err
		}
		if appType == ApplicationTypeCertification || appType == ApplicationTypeUnban {
			var listingIDs []int64
			if err := tx.Table("mp_listings").
				Where("id = ? AND seller_id = ? AND status <> ?", listingID, userID, applicationListingDeletedStatus).
				Pluck("id", &listingIDs).Error; err != nil {
				return err
			}
			if len(listingIDs) == 0 {
				return ErrApplicationListingNotFound
			}
		}
		pendingQuery := tx.Model(&Application{}).
			Where("user_id = ? AND type = ? AND status = ?", userID, appType, ApplicationStatusPending)
		if appType == ApplicationTypeNewModel {
			pendingQuery = pendingQuery.Where("model = ?", modelName)
		} else {
			pendingQuery = pendingQuery.Where("listing_id = ?", listingID)
		}
		var pendingCount int64
		if err := pendingQuery.Count(&pendingCount).Error; err != nil {
			return err
		}
		if pendingCount > 0 {
			return ErrApplicationPendingExists
		}
		now := common.GetTimestamp()
		application := Application{
			UserId:     userID,
			Type:       appType,
			ListingId:  listingID,
			Model:      modelName,
			Message:    message,
			Status:     ApplicationStatusPending,
			ReviewNote: "",
			ReviewedBy: 0,
			ReviewedAt: 0,
			CreatedAt:  now,
			UpdatedAt:  now,
		}
		if err := tx.Create(&application).Error; err != nil {
			return err
		}
		created = application
		return nil
	})
	if err != nil {
		return nil, err
	}
	return &created, nil
}

// RequestApplication validates and creates one pending application. Validation
// order: type, message, then type-specific target (listing ownership for
// certification/unban, new-model name for new_model); the pending-conflict
// check and insert happen inside the user-row-locked transaction.
func RequestApplication(userID int64, rawType string, listingID int64, rawModel, rawMessage string) (*Application, error) {
	appType, err := normalizeApplicationType(rawType)
	if err != nil {
		return nil, err
	}
	message, err := normalizeApplicationMessage(rawMessage)
	if err != nil {
		return nil, err
	}
	modelName := ""
	switch appType {
	case ApplicationTypeCertification, ApplicationTypeUnban:
		if strings.TrimSpace(rawModel) != "" {
			return nil, common.NewMessage("model must be empty for this application type")
		}
		if listingID <= 0 {
			return nil, common.NewMessage("listing_id is required")
		}
	case ApplicationTypeNewModel:
		if listingID != 0 {
			return nil, common.NewMessage("listing_id must be omitted for new_model applications")
		}
		modelName, err = normalizeApplicationModel(rawModel)
		if err != nil {
			return nil, err
		}
	}
	return createApplicationTx(userID, appType, listingID, modelName, message)
}

// decideApplication transitions one pending application to approved or
// rejected under a row lock, recording the review note, reviewer and time. A
// repeated or concurrent decision loses the pending compare-and-swap and
// answers ErrApplicationNotPending; the decision never touches listings,
// models or bans.
func decideApplication(applicationID, operatorID int64, rawNote, targetStatus string) (*Application, error) {
	note, err := normalizeApplicationReviewNote(rawNote)
	if err != nil {
		return nil, err
	}
	var updated Application
	err = DB.Transaction(func(tx *gorm.DB) error {
		var application Application
		err := lockForUpdate(tx).Where("id = ?", applicationID).First(&application).Error
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return ErrApplicationNotFound
		}
		if err != nil {
			return err
		}
		if application.Status != ApplicationStatusPending {
			return ErrApplicationNotPending
		}
		now := common.GetTimestamp()
		result := tx.Model(&Application{}).
			Where("id = ? AND status = ?", applicationID, ApplicationStatusPending).
			Updates(map[string]any{
				"status":      targetStatus,
				"review_note": note,
				"reviewed_by": operatorID,
				"reviewed_at": now,
				"updated_at":  now,
			})
		if result.Error != nil {
			return result.Error
		}
		if result.RowsAffected != 1 {
			return ErrApplicationNotPending
		}
		application.Status = targetStatus
		application.ReviewNote = note
		application.ReviewedBy = operatorID
		application.ReviewedAt = now
		application.UpdatedAt = now
		updated = application
		return nil
	})
	if err != nil {
		return nil, err
	}
	return &updated, nil
}

// ApproveApplication approves one pending application with an optional note
// (trimmed, up to 500 runes). Only the workflow record changes.
func ApproveApplication(applicationID, operatorID int64, rawNote string) (*Application, error) {
	return decideApplication(applicationID, operatorID, rawNote, ApplicationStatusApproved)
}

// RejectApplication rejects one pending application with an optional note
// (trimmed, up to 500 runes). Only the workflow record changes.
func RejectApplication(applicationID, operatorID int64, rawNote string) (*Application, error) {
	return decideApplication(applicationID, operatorID, rawNote, ApplicationStatusRejected)
}
