package controller

import (
	"errors"
	"fmt"
	"net/http"
	"strconv"
	"strings"
	"unicode/utf8"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/model"

	"github.com/gin-gonic/gin"
)

// The site ledger records operator income and expense. All timestamps and
// filters are Unix seconds; amounts are signed integer cents (positive income,
// negative expense). The routes are registered under RootAuth, so every write
// also passes the operator audit path in middleware.

type siteLedgerCategoryCreateRequest struct {
	Name      string `json:"name"`
	SortOrder *int   `json:"sort_order"`
}

type siteLedgerCategoryUpdateRequest struct {
	Name      *string `json:"name"`
	SortOrder *int    `json:"sort_order"`
}

type siteLedgerEntryRequest struct {
	CategoryId  int    `json:"category_id"`
	AmountCents int64  `json:"amount_cents"`
	OccurredAt  int64  `json:"occurred_at"`
	Note        string `json:"note"`
}

// parseSiteLedgerID reads a positive :id path parameter and writes the
// invalid-ID error itself so every handler reports malformed ids consistently.
func parseSiteLedgerID(c *gin.Context, invalidMessage string) (int, bool) {
	id, err := strconv.Atoi(c.Param("id"))
	if err != nil || id <= 0 {
		common.ApiErrorStatus(c, http.StatusBadRequest, common.NewMessage(invalidMessage))
		return 0, false
	}
	return id, true
}

func validateSiteLedgerCategoryName(raw string) (string, error) {
	name := strings.TrimSpace(raw)
	if name == "" {
		return "", common.NewMessage("Category name is required")
	}
	if utf8.RuneCountInString(name) > model.SiteLedgerCategoryNameMaxLength {
		return "", common.NewMessage(fmt.Sprintf("Category name must not exceed %d characters", model.SiteLedgerCategoryNameMaxLength))
	}
	return name, nil
}

// validateSiteLedgerEntryFields validates the shared create/update payload and
// returns the trimmed note. category_id <= 0 is an input error; a positive but
// missing category is reported by the model as ErrSiteLedgerCategoryNotFound.
func validateSiteLedgerEntryFields(categoryId int, amountCents, occurredAt int64, note string) (string, error) {
	if categoryId <= 0 {
		return "", common.NewMessage("Invalid category ID")
	}
	if amountCents == 0 {
		return "", common.NewMessage("Amount must not be zero")
	}
	if amountCents < -model.SiteLedgerMaxAbsAmountCents || amountCents > model.SiteLedgerMaxAbsAmountCents {
		return "", common.NewMessage(fmt.Sprintf("Amount must be between -%d and %d cents", model.SiteLedgerMaxAbsAmountCents, model.SiteLedgerMaxAbsAmountCents))
	}
	if occurredAt <= 0 {
		return "", common.NewMessage("occurred_at must be a positive Unix timestamp in seconds")
	}
	trimmedNote := strings.TrimSpace(note)
	if utf8.RuneCountInString(trimmedNote) > model.SiteLedgerNoteMaxLength {
		return "", common.NewMessage(fmt.Sprintf("Note must not exceed %d characters", model.SiteLedgerNoteMaxLength))
	}
	return trimmedNote, nil
}

// parseSiteLedgerEntryFilter parses the shared list/summary filters. `from` and
// `to` are inclusive Unix-second bounds; an invalid range is rejected.
func parseSiteLedgerEntryFilter(c *gin.Context) (*model.SiteLedgerEntryFilter, error) {
	filter := &model.SiteLedgerEntryFilter{Keyword: strings.TrimSpace(c.Query("keyword"))}
	if raw := strings.TrimSpace(c.Query("category_id")); raw != "" {
		categoryId, err := strconv.Atoi(raw)
		if err != nil || categoryId <= 0 {
			return nil, common.NewMessage("Invalid category ID")
		}
		filter.CategoryId = categoryId
	}
	if raw := strings.TrimSpace(c.Query("from")); raw != "" {
		from, err := strconv.ParseInt(raw, 10, 64)
		if err != nil || from < 0 {
			return nil, common.NewMessage("Invalid from timestamp")
		}
		filter.From = &from
	}
	if raw := strings.TrimSpace(c.Query("to")); raw != "" {
		to, err := strconv.ParseInt(raw, 10, 64)
		if err != nil || to < 0 {
			return nil, common.NewMessage("Invalid to timestamp")
		}
		filter.To = &to
	}
	if filter.From != nil && filter.To != nil && *filter.From > *filter.To {
		return nil, common.NewMessage("Invalid time range")
	}
	return filter, nil
}

// GetSiteLedgerCategories lists categories ordered by sort_order, id.
func GetSiteLedgerCategories(c *gin.Context) {
	categories, err := model.ListSiteLedgerCategories()
	if err != nil {
		common.ApiErrorStatus(c, http.StatusInternalServerError, common.NewMessage("Failed to load categories"))
		return
	}
	common.ApiSuccess(c, categories)
}

// CreateSiteLedgerCategory creates a category. sort_order defaults to 0.
func CreateSiteLedgerCategory(c *gin.Context) {
	var request siteLedgerCategoryCreateRequest
	if err := common.DecodeJson(c.Request.Body, &request); err != nil {
		common.ApiErrorStatus(c, http.StatusBadRequest, common.NewMessage("Invalid request body"))
		return
	}
	name, err := validateSiteLedgerCategoryName(request.Name)
	if err != nil {
		common.ApiErrorStatus(c, http.StatusBadRequest, err)
		return
	}
	sortOrder := 0
	if request.SortOrder != nil {
		sortOrder = *request.SortOrder
	}
	category, err := model.CreateSiteLedgerCategory(name, sortOrder)
	if errors.Is(err, model.ErrSiteLedgerCategoryNameExists) {
		common.ApiErrorStatus(c, http.StatusConflict, common.NewMessage("Category name already exists"))
		return
	}
	if err != nil {
		common.ApiErrorStatus(c, http.StatusInternalServerError, common.NewMessage("Failed to save category"))
		return
	}
	common.ApiSuccess(c, category)
}

// UpdateSiteLedgerCategory applies the supplied name and/or sort_order fields.
// An empty object is a no-op that returns the stored category.
func UpdateSiteLedgerCategory(c *gin.Context) {
	categoryId, ok := parseSiteLedgerID(c, "Invalid category ID")
	if !ok {
		return
	}
	var request siteLedgerCategoryUpdateRequest
	if err := common.DecodeJson(c.Request.Body, &request); err != nil {
		common.ApiErrorStatus(c, http.StatusBadRequest, common.NewMessage("Invalid request body"))
		return
	}
	var name *string
	if request.Name != nil {
		validated, err := validateSiteLedgerCategoryName(*request.Name)
		if err != nil {
			common.ApiErrorStatus(c, http.StatusBadRequest, err)
			return
		}
		name = &validated
	}
	category, err := model.UpdateSiteLedgerCategory(categoryId, name, request.SortOrder)
	if errors.Is(err, model.ErrSiteLedgerCategoryNotFound) {
		common.ApiErrorStatus(c, http.StatusNotFound, common.NewMessage("Category not found"))
		return
	}
	if errors.Is(err, model.ErrSiteLedgerCategoryNameExists) {
		common.ApiErrorStatus(c, http.StatusConflict, common.NewMessage("Category name already exists"))
		return
	}
	if err != nil {
		common.ApiErrorStatus(c, http.StatusInternalServerError, common.NewMessage("Failed to save category"))
		return
	}
	common.ApiSuccess(c, category)
}

// DeleteSiteLedgerCategory removes a category that no entry references.
func DeleteSiteLedgerCategory(c *gin.Context) {
	categoryId, ok := parseSiteLedgerID(c, "Invalid category ID")
	if !ok {
		return
	}
	err := model.DeleteSiteLedgerCategory(categoryId)
	if errors.Is(err, model.ErrSiteLedgerCategoryNotFound) {
		common.ApiErrorStatus(c, http.StatusNotFound, common.NewMessage("Category not found"))
		return
	}
	if errors.Is(err, model.ErrSiteLedgerCategoryInUse) {
		common.ApiErrorStatus(c, http.StatusConflict, common.NewMessage("Category is in use by ledger entries"))
		return
	}
	if err != nil {
		common.ApiErrorStatus(c, http.StatusInternalServerError, common.NewMessage("Failed to delete category"))
		return
	}
	common.ApiSuccess(c, gin.H{"id": categoryId})
}

// GetSiteLedgerEntries lists filtered entries ordered by occurred_at DESC,
// id DESC. Both `p` and `page` are accepted for the page number; page_size is
// capped by common.GetPageQuery (default 20, max 100).
func GetSiteLedgerEntries(c *gin.Context) {
	filter, err := parseSiteLedgerEntryFilter(c)
	if err != nil {
		common.ApiErrorStatus(c, http.StatusBadRequest, err)
		return
	}
	pageInfo := common.GetPageQuery(c)
	if pageInfo.Page < 1 {
		pageInfo.Page = 1
	}
	if pageInfo.PageSize <= 0 {
		pageInfo.PageSize = common.ItemsPerPage
	}
	if c.Query("p") == "" {
		if page, err := strconv.Atoi(c.Query("page")); err == nil && page > 0 {
			pageInfo.Page = page
		}
	}
	entries, total, err := model.ListSiteLedgerEntries(*filter, pageInfo)
	if err != nil {
		common.ApiErrorStatus(c, http.StatusInternalServerError, common.NewMessage("Failed to load entries"))
		return
	}
	pageInfo.SetTotal(int(total))
	pageInfo.SetItems(entries)
	common.ApiSuccess(c, pageInfo)
}

// CreateSiteLedgerEntry records an income or expense entry. created_by is
// taken from the authenticated root session.
func CreateSiteLedgerEntry(c *gin.Context) {
	var request siteLedgerEntryRequest
	if err := common.DecodeJson(c.Request.Body, &request); err != nil {
		common.ApiErrorStatus(c, http.StatusBadRequest, common.NewMessage("Invalid request body"))
		return
	}
	note, err := validateSiteLedgerEntryFields(request.CategoryId, request.AmountCents, request.OccurredAt, request.Note)
	if err != nil {
		common.ApiErrorStatus(c, http.StatusBadRequest, err)
		return
	}
	operatorId := c.GetInt("id")
	entry, err := model.CreateSiteLedgerEntry(request.CategoryId, request.AmountCents, request.OccurredAt, note, operatorId)
	if errors.Is(err, model.ErrSiteLedgerCategoryNotFound) {
		common.ApiErrorStatus(c, http.StatusNotFound, common.NewMessage("Category not found"))
		return
	}
	if err != nil {
		common.ApiErrorStatus(c, http.StatusInternalServerError, common.NewMessage("Failed to save entry"))
		return
	}
	common.ApiSuccess(c, entry)
}

// UpdateSiteLedgerEntry is a full replacement of the editable fields:
// category_id, amount_cents and occurred_at are required, and an omitted note
// clears the stored note. created_by is preserved.
func UpdateSiteLedgerEntry(c *gin.Context) {
	entryId, ok := parseSiteLedgerID(c, "Invalid entry ID")
	if !ok {
		return
	}
	var request siteLedgerEntryRequest
	if err := common.DecodeJson(c.Request.Body, &request); err != nil {
		common.ApiErrorStatus(c, http.StatusBadRequest, common.NewMessage("Invalid request body"))
		return
	}
	note, err := validateSiteLedgerEntryFields(request.CategoryId, request.AmountCents, request.OccurredAt, request.Note)
	if err != nil {
		common.ApiErrorStatus(c, http.StatusBadRequest, err)
		return
	}
	entry, err := model.UpdateSiteLedgerEntry(entryId, request.CategoryId, request.AmountCents, request.OccurredAt, note)
	if errors.Is(err, model.ErrSiteLedgerEntryNotFound) {
		common.ApiErrorStatus(c, http.StatusNotFound, common.NewMessage("Entry not found"))
		return
	}
	if errors.Is(err, model.ErrSiteLedgerCategoryNotFound) {
		common.ApiErrorStatus(c, http.StatusNotFound, common.NewMessage("Category not found"))
		return
	}
	if err != nil {
		common.ApiErrorStatus(c, http.StatusInternalServerError, common.NewMessage("Failed to save entry"))
		return
	}
	common.ApiSuccess(c, entry)
}

// DeleteSiteLedgerEntry removes one entry.
func DeleteSiteLedgerEntry(c *gin.Context) {
	entryId, ok := parseSiteLedgerID(c, "Invalid entry ID")
	if !ok {
		return
	}
	err := model.DeleteSiteLedgerEntry(entryId)
	if errors.Is(err, model.ErrSiteLedgerEntryNotFound) {
		common.ApiErrorStatus(c, http.StatusNotFound, common.NewMessage("Entry not found"))
		return
	}
	if err != nil {
		common.ApiErrorStatus(c, http.StatusInternalServerError, common.NewMessage("Failed to delete entry"))
		return
	}
	common.ApiSuccess(c, gin.H{"id": entryId})
}

// GetSiteLedgerSummary returns the count, income, expense and net totals for
// the entries matching the same filters as the list endpoint.
func GetSiteLedgerSummary(c *gin.Context) {
	filter, err := parseSiteLedgerEntryFilter(c)
	if err != nil {
		common.ApiErrorStatus(c, http.StatusBadRequest, err)
		return
	}
	summary, err := model.GetSiteLedgerSummary(*filter)
	if err != nil {
		common.ApiErrorStatus(c, http.StatusInternalServerError, common.NewMessage("Failed to load summary"))
		return
	}
	common.ApiSuccess(c, summary)
}
