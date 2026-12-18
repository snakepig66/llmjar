package controller

import (
	"errors"
	"fmt"
	"io"
	"net/http"
	"strconv"
	"strings"
	"unicode/utf8"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/model"

	"github.com/gin-gonic/gin"
	"gorm.io/gorm"
)

// systemNoticeView is the public shape. Read state is per user and never part
// of this response.
type systemNoticeView struct {
	Id        int    `json:"id"`
	Content   string `json:"content"`
	IsPinned  bool   `json:"is_pinned"`
	UpdatedAt int64  `json:"updated_at"`
}

// systemNoticeAdminView adds created_at for the operations console.
type systemNoticeAdminView struct {
	Id        int    `json:"id"`
	Content   string `json:"content"`
	IsPinned  bool   `json:"is_pinned"`
	CreatedAt int64  `json:"created_at"`
	UpdatedAt int64  `json:"updated_at"`
}

type systemNoticeCreateRequest struct {
	Content  string `json:"content"`
	IsPinned *bool  `json:"is_pinned"`
}

type systemNoticeUpdateRequest struct {
	Content  string `json:"content"`
	IsPinned *bool  `json:"is_pinned"`
}

type systemNoticePinnedRequest struct {
	IsPinned *bool `json:"is_pinned"`
}

// systemNoticePinnedReadRequest is accepted for API compatibility, but its
// updated_at is deliberately ignored: the read version is always the notice's
// current server-side updated_at, so a client can neither forge a future read
// version nor keep an old version hidden after an edit.
type systemNoticePinnedReadRequest struct {
	UpdatedAt int64 `json:"updated_at"`
}

type systemNoticeReadResult struct {
	NoticeId      int   `json:"notice_id"`
	ReadUpdatedAt int64 `json:"read_updated_at"`
}

func toSystemNoticeView(notice model.SystemNotice) systemNoticeView {
	return systemNoticeView{
		Id:        notice.Id,
		Content:   notice.Content,
		IsPinned:  notice.IsPinned,
		UpdatedAt: notice.UpdatedAt,
	}
}

func toSystemNoticeAdminView(notice model.SystemNotice) systemNoticeAdminView {
	return systemNoticeAdminView{
		Id:        notice.Id,
		Content:   notice.Content,
		IsPinned:  notice.IsPinned,
		CreatedAt: notice.CreatedAt,
		UpdatedAt: notice.UpdatedAt,
	}
}

func parseSystemNoticeID(c *gin.Context) (int, bool) {
	id, err := strconv.Atoi(c.Param("id"))
	if err != nil || id <= 0 {
		common.ApiErrorStatus(c, http.StatusBadRequest, common.NewMessage("Invalid notice ID"))
		return 0, false
	}
	return id, true
}

func validateSystemNoticeContent(content string) (string, error) {
	trimmed := strings.TrimSpace(content)
	if trimmed == "" {
		return "", common.NewMessage("Notice content is required")
	}
	if utf8.RuneCountInString(trimmed) > model.SystemNoticeMaxContentLength {
		return "", common.NewMessage(fmt.Sprintf("Notice content must not exceed %d characters", model.SystemNoticeMaxContentLength))
	}
	return trimmed, nil
}

// GetSystemNotices lists every notice publicly, pinned first and then newest
// first.
func GetSystemNotices(c *gin.Context) {
	notices, err := model.ListSystemNotices()
	if err != nil {
		common.ApiErrorStatus(c, http.StatusInternalServerError, common.NewMessage("Failed to load notices"))
		return
	}
	data := make([]systemNoticeView, 0, len(notices))
	for i := range notices {
		data = append(data, toSystemNoticeView(notices[i]))
	}
	common.ApiSuccess(c, data)
}

// GetUnreadPinnedSystemNotices lists pinned notices the authenticated user has
// not read at the notice's current version.
func GetUnreadPinnedSystemNotices(c *gin.Context) {
	userID := c.GetInt("id")
	if userID <= 0 {
		common.ApiErrorStatus(c, http.StatusUnauthorized, common.NewMessage("Unauthorized, insufficient privileges"))
		return
	}
	notices, err := model.GetUnreadPinnedSystemNotices(userID)
	if err != nil {
		common.ApiErrorStatus(c, http.StatusInternalServerError, common.NewMessage("Failed to load notices"))
		return
	}
	data := make([]systemNoticeView, 0, len(notices))
	for i := range notices {
		data = append(data, toSystemNoticeView(notices[i]))
	}
	common.ApiSuccess(c, data)
}

// MarkSystemNoticePinnedRead marks the notice's current version read for the
// authenticated user. The call is idempotent and works for any existing
// notice; the server records the notice's actual updated_at.
func MarkSystemNoticePinnedRead(c *gin.Context) {
	userID := c.GetInt("id")
	if userID <= 0 {
		common.ApiErrorStatus(c, http.StatusUnauthorized, common.NewMessage("Unauthorized, insufficient privileges"))
		return
	}
	noticeID, ok := parseSystemNoticeID(c)
	if !ok {
		return
	}
	var request systemNoticePinnedReadRequest
	if err := common.DecodeJson(c.Request.Body, &request); err != nil && !errors.Is(err, io.EOF) {
		common.ApiErrorStatus(c, http.StatusBadRequest, common.NewMessage("Invalid request body"))
		return
	}
	notice, err := model.MarkSystemNoticePinnedRead(userID, noticeID)
	if errors.Is(err, gorm.ErrRecordNotFound) {
		common.ApiErrorStatus(c, http.StatusNotFound, common.NewMessage("Notice not found"))
		return
	}
	if err != nil {
		common.ApiErrorStatus(c, http.StatusInternalServerError, common.NewMessage("Failed to mark notice as read"))
		return
	}
	common.ApiSuccess(c, systemNoticeReadResult{
		NoticeId:      notice.Id,
		ReadUpdatedAt: notice.UpdatedAt,
	})
}

// AdminGetSystemNotices lists all notices, including unpinned ones, for the
// operations console.
func AdminGetSystemNotices(c *gin.Context) {
	notices, err := model.ListSystemNotices()
	if err != nil {
		common.ApiErrorStatus(c, http.StatusInternalServerError, common.NewMessage("Failed to load notices"))
		return
	}
	data := make([]systemNoticeAdminView, 0, len(notices))
	for i := range notices {
		data = append(data, toSystemNoticeAdminView(notices[i]))
	}
	common.ApiSuccess(c, data)
}

// AdminCreateSystemNotice creates a notice. is_pinned defaults to false.
func AdminCreateSystemNotice(c *gin.Context) {
	var request systemNoticeCreateRequest
	if err := common.DecodeJson(c.Request.Body, &request); err != nil {
		common.ApiErrorStatus(c, http.StatusBadRequest, common.NewMessage("Invalid request body"))
		return
	}
	content, err := validateSystemNoticeContent(request.Content)
	if err != nil {
		common.ApiErrorStatus(c, http.StatusBadRequest, err)
		return
	}
	isPinned := false
	if request.IsPinned != nil {
		isPinned = *request.IsPinned
	}
	notice, err := model.CreateSystemNotice(content, isPinned)
	if err != nil {
		common.ApiErrorStatus(c, http.StatusInternalServerError, common.NewMessage("Failed to save notice"))
		return
	}
	common.ApiSuccess(c, toSystemNoticeAdminView(*notice))
}

// AdminUpdateSystemNotice rewrites a notice and bumps its version. When
// is_pinned is omitted the current pin state is preserved.
func AdminUpdateSystemNotice(c *gin.Context) {
	noticeID, ok := parseSystemNoticeID(c)
	if !ok {
		return
	}
	var request systemNoticeUpdateRequest
	if err := common.DecodeJson(c.Request.Body, &request); err != nil {
		common.ApiErrorStatus(c, http.StatusBadRequest, common.NewMessage("Invalid request body"))
		return
	}
	content, err := validateSystemNoticeContent(request.Content)
	if err != nil {
		common.ApiErrorStatus(c, http.StatusBadRequest, err)
		return
	}
	existing, err := model.GetSystemNotice(noticeID)
	if errors.Is(err, gorm.ErrRecordNotFound) {
		common.ApiErrorStatus(c, http.StatusNotFound, common.NewMessage("Notice not found"))
		return
	}
	if err != nil {
		common.ApiErrorStatus(c, http.StatusInternalServerError, common.NewMessage("Failed to load notices"))
		return
	}
	isPinned := existing.IsPinned
	if request.IsPinned != nil {
		isPinned = *request.IsPinned
	}
	notice, err := model.UpdateSystemNotice(noticeID, content, isPinned)
	if errors.Is(err, gorm.ErrRecordNotFound) {
		common.ApiErrorStatus(c, http.StatusNotFound, common.NewMessage("Notice not found"))
		return
	}
	if err != nil {
		common.ApiErrorStatus(c, http.StatusInternalServerError, common.NewMessage("Failed to save notice"))
		return
	}
	common.ApiSuccess(c, toSystemNoticeAdminView(*notice))
}

// AdminUpdateSystemNoticePinned changes only the pin state. The request must
// include is_pinned (explicit false is meaningful); a real change bumps the
// notice version.
func AdminUpdateSystemNoticePinned(c *gin.Context) {
	noticeID, ok := parseSystemNoticeID(c)
	if !ok {
		return
	}
	var request systemNoticePinnedRequest
	if err := common.DecodeJson(c.Request.Body, &request); err != nil {
		common.ApiErrorStatus(c, http.StatusBadRequest, common.NewMessage("Invalid request body"))
		return
	}
	if request.IsPinned == nil {
		common.ApiErrorStatus(c, http.StatusBadRequest, common.NewMessage("is_pinned is required"))
		return
	}
	notice, err := model.UpdateSystemNoticePinned(noticeID, *request.IsPinned)
	if errors.Is(err, gorm.ErrRecordNotFound) {
		common.ApiErrorStatus(c, http.StatusNotFound, common.NewMessage("Notice not found"))
		return
	}
	if err != nil {
		common.ApiErrorStatus(c, http.StatusInternalServerError, common.NewMessage("Failed to save notice"))
		return
	}
	common.ApiSuccess(c, toSystemNoticeAdminView(*notice))
}

// AdminDeleteSystemNotice removes a notice and its per-user read records.
func AdminDeleteSystemNotice(c *gin.Context) {
	noticeID, ok := parseSystemNoticeID(c)
	if !ok {
		return
	}
	err := model.DeleteSystemNotice(noticeID)
	if errors.Is(err, gorm.ErrRecordNotFound) {
		common.ApiErrorStatus(c, http.StatusNotFound, common.NewMessage("Notice not found"))
		return
	}
	if err != nil {
		common.ApiErrorStatus(c, http.StatusInternalServerError, common.NewMessage("Failed to delete notice"))
		return
	}
	common.ApiSuccess(c, gin.H{"id": noticeID})
}
