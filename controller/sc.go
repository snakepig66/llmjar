package controller

import (
	"errors"
	"io"
	"net/http"
	"strconv"
	"strings"
	"unicode/utf8"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/model"

	"github.com/gin-gonic/gin"
)

// SC (sharer credits) HTTP layer: user account/ledger, the SC shop, operator
// item/order management and the manual adjustment endpoint. State transitions,
// locking and ledger idempotency live in model/sc.go; this file validates
// requests, maps model errors to English messages/statuses and records audit.

const (
	scInsufficientCreditsMessage = "Insufficient sharer credits for this purchase."
	scAdjustAuditAction          = "user.manage"
)

type scAccountResponse struct {
	Balance     int64 `json:"balance"`
	LedgerCount int64 `json:"ledger_count"`
}

// scShopItemView is the public buyer view of a shop item. Timestamps are not
// part of the buyer contract.
type scShopItemView struct {
	Id          int64  `json:"id"`
	Name        string `json:"name"`
	Description string `json:"description"`
	PriceSC     int64  `json:"price_sc"`
	Stock       int    `json:"stock"`
	Enabled     bool   `json:"enabled"`
	SortOrder   int    `json:"sort_order"`
	ImageUrl    string `json:"image_url"`
	// MedalCode binds the item to a configured medal; fulfilling an order for
	// it grants that medal to the buyer. Empty for an ordinary good.
	MedalCode string `json:"medal_code"`
}

type scShopResponse struct {
	Balance int64            `json:"balance"`
	Items   []scShopItemView `json:"items"`
}

type scPurchaseRequest struct {
	ItemId   int64 `json:"item_id"`
	Quantity int   `json:"quantity"`
}

type scPurchaseResponse struct {
	Order   model.SCOrder `json:"order"`
	Balance int64         `json:"balance"`
}

type scShopItemCreateRequest struct {
	Name        string `json:"name"`
	Description string `json:"description"`
	PriceSC     int64  `json:"price_sc"`
	Stock       int    `json:"stock"`
	Enabled     bool   `json:"enabled"`
	SortOrder   int    `json:"sort_order"`
	ImageUrl    string `json:"image_url"`
	// MedalCode binds the item to a configured medal; fulfilling an order for
	// it grants that medal to the buyer. Empty for an ordinary good.
	MedalCode string `json:"medal_code"`
}

type scShopItemUpdateRequest struct {
	Name        *string `json:"name"`
	Description *string `json:"description"`
	PriceSC     *int64  `json:"price_sc"`
	Stock       *int    `json:"stock"`
	Enabled     *bool   `json:"enabled"`
	SortOrder   *int    `json:"sort_order"`
	ImageUrl    *string `json:"image_url"`
	MedalCode   *string `json:"medal_code"`
}

type scOrderActionRequest struct {
	Note string `json:"note"`
}

type scAdjustRequest struct {
	UserId int64  `json:"user_id"`
	Delta  int64  `json:"delta"`
	Reason string `json:"reason"`
	Note   string `json:"note"`
}

func scCurrentUserID(c *gin.Context) (int64, bool) {
	userID := int64(c.GetInt("id"))
	if userID <= 0 {
		common.ApiErrorStatus(c, http.StatusUnauthorized, common.NewMessage("Unauthorized, insufficient privileges"))
		return 0, false
	}
	return userID, true
}

// parseSCPathID reads a positive :id path parameter and writes the
// invalid-ID error itself so every SC handler reports malformed ids alike.
func parseSCPathID(c *gin.Context, invalidMessage string) (int64, bool) {
	id, err := strconv.ParseInt(c.Param("id"), 10, 64)
	if err != nil || id <= 0 {
		common.ApiErrorStatus(c, http.StatusBadRequest, common.NewMessage(invalidMessage))
		return 0, false
	}
	return id, true
}

// scPageQuery accepts both the console `page` and the legacy `p` parameter,
// with the shared page-size cap (100) and default (ItemsPerPage).
func scPageQuery(c *gin.Context) *common.PageInfo {
	pageInfo := common.GetPageQuery(c)
	if c.Query("p") == "" {
		if page, err := strconv.Atoi(c.Query("page")); err == nil && page > 0 {
			pageInfo.Page = page
		}
	}
	if pageInfo.Page < 1 {
		pageInfo.Page = 1
	}
	if pageInfo.PageSize <= 0 {
		pageInfo.PageSize = common.ItemsPerPage
	}
	return pageInfo
}

func validateSCShopItemName(raw string) (string, error) {
	name := strings.TrimSpace(raw)
	if name == "" {
		return "", common.NewMessage("name is required")
	}
	if utf8.RuneCountInString(name) > model.SCShopMaxNameRunes {
		return "", common.NewMessage("name must not exceed {{max}} characters", map[string]any{"max": model.SCShopMaxNameRunes})
	}
	return name, nil
}

func validateSCShopItemDescription(raw string) (string, error) {
	description := strings.TrimSpace(raw)
	if utf8.RuneCountInString(description) > model.SCShopMaxDescriptionRunes {
		return "", common.NewMessage("description must not exceed {{max}} characters", map[string]any{"max": model.SCShopMaxDescriptionRunes})
	}
	return description, nil
}

func validateSCShopItemPriceSC(value int64) error {
	if value < 1 || value > model.SCShopMaxPriceSC {
		return common.NewMessage("price_sc must be between {{min}} and {{max}}", map[string]any{"min": 1, "max": model.SCShopMaxPriceSC})
	}
	return nil
}

func validateSCShopItemStock(value int) error {
	if value < model.SCShopStockUnlimited || value > model.SCShopMaxStock {
		return common.NewMessage("stock must be between {{min}} and {{max}}", map[string]any{"min": model.SCShopStockUnlimited, "max": model.SCShopMaxStock})
	}
	return nil
}

func validateSCShopItemSortOrder(value int) error {
	if value < 0 || value > model.SCShopMaxSortOrder {
		return common.NewMessage("sort_order must be between 0 and {{max}}", map[string]any{"max": model.SCShopMaxSortOrder})
	}
	return nil
}

// validateSCShopImageUrl accepts empty, a site-relative "/..." path or an
// absolute http(s) URL, and bounds the value to the stored column width.
func validateSCShopImageUrl(raw string) (string, error) {
	imageURL := strings.TrimSpace(raw)
	if imageURL == "" {
		return "", nil
	}
	if !isSafeSidebarAdsURL(imageURL) {
		return "", common.NewMessage("image_url must be an http(s) URL or a site-relative path")
	}
	if utf8.RuneCountInString(imageURL) > model.SCShopMaxImageURLRunes {
		return "", common.NewMessage("image_url must not exceed {{max}} characters", map[string]any{"max": model.SCShopMaxImageURLRunes})
	}
	return imageURL, nil
}

// validateSCShopItemMedalCode normalizes the optional medal binding: lower-case,
// trimmed, at most 32 characters. Whether the medal exists is checked by the
// model against the configured medal list.
func validateSCShopItemMedalCode(raw string) (string, error) {
	code := strings.ToLower(strings.TrimSpace(raw))
	if utf8.RuneCountInString(code) > model.GrowthMaxMedalCodeRunes {
		return "", common.NewMessage("medal_code must not exceed {{max}} characters", map[string]any{"max": model.GrowthMaxMedalCodeRunes})
	}
	return code, nil
}

// respondSCError maps model errors to HTTP statuses and English messages.
// notPendingMessage lets each order transition report its own error; it is
// mapped to 409 by default while an unrecognized error falls back to 500.
func respondSCError(c *gin.Context, err error, notPendingMessage, fallbackMessage string) {
	var message *common.Message
	switch {
	case errors.As(err, &message):
		common.ApiErrorStatus(c, http.StatusBadRequest, message)
	case errors.Is(err, model.ErrSCUserNotFound):
		common.ApiErrorStatus(c, http.StatusNotFound, common.NewMessage("User not found"))
	case errors.Is(err, model.ErrSCItemNotFound):
		common.ApiErrorStatus(c, http.StatusNotFound, common.NewMessage("SC shop item not found"))
	case errors.Is(err, model.ErrSCItemUnavailable):
		common.ApiErrorStatus(c, http.StatusBadRequest, common.NewMessage("SC shop item is not available"))
	case errors.Is(err, model.ErrSCItemHasPendingOrders):
		common.ApiErrorStatus(c, http.StatusConflict, common.NewMessage("SC shop item has pending orders and cannot be deleted"))
	case errors.Is(err, model.ErrSCInsufficientStock):
		common.ApiErrorStatus(c, http.StatusConflict, common.NewMessage("Insufficient SC shop stock"), gin.H{"code": "insufficient_stock"})
	case errors.Is(err, model.ErrSCInsufficientBalance):
		common.ApiErrorStatus(c, http.StatusConflict, common.NewMessage("Insufficient SC balance"))
	case errors.Is(err, model.ErrSCBalanceLimitExceeded):
		common.ApiErrorStatus(c, http.StatusConflict, common.NewMessage("SC balance limit exceeded"))
	case errors.Is(err, model.ErrSCOrderNotFound):
		common.ApiErrorStatus(c, http.StatusNotFound, common.NewMessage("SC shop order not found"))
	case errors.Is(err, model.ErrSCOrderNotPending):
		if notPendingMessage == "" {
			notPendingMessage = "SC shop order is not pending"
		}
		common.ApiErrorStatus(c, http.StatusConflict, common.NewMessage(notPendingMessage))
	case errors.Is(err, model.ErrSCRefundAlreadyApplied):
		common.ApiErrorStatus(c, http.StatusConflict, common.NewMessage("SC shop order has already been refunded"))
	default:
		if fallbackMessage == "" {
			fallbackMessage = "Failed to process SC request"
		}
		common.ApiErrorStatus(c, http.StatusInternalServerError, common.NewMessage(fallbackMessage))
	}
}

// GetSCAccount returns the caller's SC balance and ledger row count.
func GetSCAccount(c *gin.Context) {
	userID, ok := scCurrentUserID(c)
	if !ok {
		return
	}
	account, err := model.GetSCAccount(userID)
	if err != nil {
		common.ApiErrorStatus(c, http.StatusInternalServerError, common.NewMessage("Failed to load SC account"))
		return
	}
	count, err := model.CountSCLedger(userID)
	if err != nil {
		common.ApiErrorStatus(c, http.StatusInternalServerError, common.NewMessage("Failed to load SC ledger"))
		return
	}
	common.ApiSuccess(c, scAccountResponse{Balance: account.Balance, LedgerCount: count})
}

// GetSCLedger returns the caller's own SC ledger, newest first.
func GetSCLedger(c *gin.Context) {
	userID, ok := scCurrentUserID(c)
	if !ok {
		return
	}
	pageInfo := scPageQuery(c)
	rows, total, err := model.ListSCLedger(userID, pageInfo)
	if err != nil {
		common.ApiErrorStatus(c, http.StatusInternalServerError, common.NewMessage("Failed to load SC ledger"))
		return
	}
	pageInfo.SetTotal(int(total))
	pageInfo.SetItems(rows)
	common.ApiSuccess(c, pageInfo)
}

// GetSCShop returns the caller's balance and the enabled shop items ordered by
// sort_order, id. Sold-out (stock 0) items stay visible; disabled items do not.
func GetSCShop(c *gin.Context) {
	userID, ok := scCurrentUserID(c)
	if !ok {
		return
	}
	account, err := model.GetSCAccount(userID)
	if err != nil {
		common.ApiErrorStatus(c, http.StatusInternalServerError, common.NewMessage("Failed to load SC account"))
		return
	}
	items, err := model.ListSCShopItems(false)
	if err != nil {
		common.ApiErrorStatus(c, http.StatusInternalServerError, common.NewMessage("Failed to load SC shop"))
		return
	}
	views := make([]scShopItemView, 0, len(items))
	for i := range items {
		views = append(views, scShopItemView{
			Id: items[i].Id, Name: items[i].Name, Description: items[i].Description,
			PriceSC: items[i].PriceSC, Stock: items[i].Stock, Enabled: items[i].Enabled,
			SortOrder: items[i].SortOrder, ImageUrl: items[i].ImageUrl,
			MedalCode: items[i].MedalCode,
		})
	}
	common.ApiSuccess(c, scShopResponse{Balance: account.Balance, Items: views})
}

// PurchaseSCShopItem buys one enabled shop item: SC balance is debited, finite
// stock is reduced and a pending order plus ledger debit are written in one
// transaction. Insufficient SC answers 402 with code insufficient_sc.
func PurchaseSCShopItem(c *gin.Context) {
	userID, ok := scCurrentUserID(c)
	if !ok {
		return
	}
	var request *scPurchaseRequest
	if err := common.DecodeJson(c.Request.Body, &request); err != nil || request == nil {
		common.ApiErrorStatus(c, http.StatusBadRequest, common.NewMessage("Invalid SC shop purchase payload"))
		return
	}
	if request.ItemId <= 0 {
		common.ApiErrorStatus(c, http.StatusBadRequest, common.NewMessage("item_id must be a positive integer"))
		return
	}
	if request.Quantity < 1 || request.Quantity > model.SCShopMaxQuantity {
		common.ApiErrorStatus(c, http.StatusBadRequest, common.NewMessage("quantity must be between 1 and 100"))
		return
	}
	order, balance, err := model.PurchaseSCShopItem(userID, request.ItemId, request.Quantity)
	if err != nil {
		if errors.Is(err, model.ErrSCInsufficientBalance) {
			common.ApiErrorStatus(c, http.StatusPaymentRequired, common.NewMessage(scInsufficientCreditsMessage), gin.H{"code": "insufficient_sc"})
			return
		}
		respondSCError(c, err, "", "Failed to process SC shop purchase")
		return
	}
	common.ApiSuccess(c, scPurchaseResponse{Order: *order, Balance: balance})
}

// GetSCOrders returns the caller's own SC orders, optionally filtered by
// status, newest first.
func GetSCOrders(c *gin.Context) {
	userID, ok := scCurrentUserID(c)
	if !ok {
		return
	}
	status := strings.TrimSpace(c.Query("status"))
	if status != "" && !model.IsValidSCOrderStatus(status) {
		common.ApiErrorStatus(c, http.StatusBadRequest, common.NewMessage("Invalid SC order status"))
		return
	}
	pageInfo := scPageQuery(c)
	orders, total, err := model.ListSCOrdersByUser(userID, status, pageInfo)
	if err != nil {
		common.ApiErrorStatus(c, http.StatusInternalServerError, common.NewMessage("Failed to load SC shop orders"))
		return
	}
	pageInfo.SetTotal(int(total))
	pageInfo.SetItems(orders)
	common.ApiSuccess(c, pageInfo)
}

// decodeSCShopOrderNote reads the optional {"note"} body of a fulfil/cancel
// action; an empty body means no note and a malformed body is a 400.
func decodeSCShopOrderNote(c *gin.Context) (string, bool) {
	var request scOrderActionRequest
	if err := common.DecodeJson(c.Request.Body, &request); err != nil {
		if errors.Is(err, io.EOF) {
			return "", true
		}
		common.ApiErrorStatus(c, http.StatusBadRequest, common.NewMessage("Invalid SC shop order payload"))
		return "", false
	}
	note := strings.TrimSpace(request.Note)
	if utf8.RuneCountInString(note) > model.SCNoteMaxRunes {
		common.ApiErrorStatus(c, http.StatusBadRequest, common.NewMessage("note must not exceed {{max}} characters", map[string]any{"max": model.SCNoteMaxRunes}))
		return "", false
	}
	return note, true
}

// AdminListSCShopItems returns every item, enabled and disabled, in display order.
func AdminListSCShopItems(c *gin.Context) {
	items, err := model.ListSCShopItems(true)
	if err != nil {
		common.ApiErrorStatus(c, http.StatusInternalServerError, common.NewMessage("Failed to load SC shop items"))
		return
	}
	common.ApiSuccess(c, gin.H{"items": items})
}

// AdminCreateSCShopItem validates and creates one shop item. Omitted optional
// fields default to empty description/image, stock 0 (sold out), sort_order 0
// and enabled=false; price_sc is required and must be positive.
func AdminCreateSCShopItem(c *gin.Context) {
	var request *scShopItemCreateRequest
	if err := common.DecodeJson(c.Request.Body, &request); err != nil || request == nil {
		common.ApiErrorStatus(c, http.StatusBadRequest, common.NewMessage("Invalid SC shop item payload"))
		return
	}
	name, err := validateSCShopItemName(request.Name)
	if err != nil {
		common.ApiErrorStatus(c, http.StatusBadRequest, err)
		return
	}
	description, err := validateSCShopItemDescription(request.Description)
	if err != nil {
		common.ApiErrorStatus(c, http.StatusBadRequest, err)
		return
	}
	if err := validateSCShopItemPriceSC(request.PriceSC); err != nil {
		common.ApiErrorStatus(c, http.StatusBadRequest, err)
		return
	}
	if err := validateSCShopItemStock(request.Stock); err != nil {
		common.ApiErrorStatus(c, http.StatusBadRequest, err)
		return
	}
	if err := validateSCShopItemSortOrder(request.SortOrder); err != nil {
		common.ApiErrorStatus(c, http.StatusBadRequest, err)
		return
	}
	imageURL, err := validateSCShopImageUrl(request.ImageUrl)
	if err != nil {
		common.ApiErrorStatus(c, http.StatusBadRequest, err)
		return
	}
	medalCode, err := validateSCShopItemMedalCode(request.MedalCode)
	if err != nil {
		common.ApiErrorStatus(c, http.StatusBadRequest, err)
		return
	}
	item, err := model.CreateSCShopItem(model.SCShopItem{
		Name: name, Description: description, PriceSC: request.PriceSC,
		Stock: request.Stock, Enabled: request.Enabled, SortOrder: request.SortOrder, ImageUrl: imageURL,
		MedalCode: medalCode,
	})
	if err != nil {
		respondSCError(c, err, "", "Failed to save SC shop item")
		return
	}
	common.ApiSuccess(c, item)
}

// AdminUpdateSCShopItem applies a partial item update; an empty object is a
// no-op returning the stored item. Supplied fields follow the create rules.
func AdminUpdateSCShopItem(c *gin.Context) {
	itemID, ok := parseSCPathID(c, "Invalid SC shop item ID")
	if !ok {
		return
	}
	var request *scShopItemUpdateRequest
	if err := common.DecodeJson(c.Request.Body, &request); err != nil || request == nil {
		common.ApiErrorStatus(c, http.StatusBadRequest, common.NewMessage("Invalid SC shop item payload"))
		return
	}
	var update model.SCShopItemUpdate
	if request.Name != nil {
		name, err := validateSCShopItemName(*request.Name)
		if err != nil {
			common.ApiErrorStatus(c, http.StatusBadRequest, err)
			return
		}
		update.Name = &name
	}
	if request.Description != nil {
		description, err := validateSCShopItemDescription(*request.Description)
		if err != nil {
			common.ApiErrorStatus(c, http.StatusBadRequest, err)
			return
		}
		update.Description = &description
	}
	if request.PriceSC != nil {
		if err := validateSCShopItemPriceSC(*request.PriceSC); err != nil {
			common.ApiErrorStatus(c, http.StatusBadRequest, err)
			return
		}
		update.PriceSC = request.PriceSC
	}
	if request.Stock != nil {
		if err := validateSCShopItemStock(*request.Stock); err != nil {
			common.ApiErrorStatus(c, http.StatusBadRequest, err)
			return
		}
		update.Stock = request.Stock
	}
	if request.SortOrder != nil {
		if err := validateSCShopItemSortOrder(*request.SortOrder); err != nil {
			common.ApiErrorStatus(c, http.StatusBadRequest, err)
			return
		}
		update.SortOrder = request.SortOrder
	}
	if request.ImageUrl != nil {
		imageURL, err := validateSCShopImageUrl(*request.ImageUrl)
		if err != nil {
			common.ApiErrorStatus(c, http.StatusBadRequest, err)
			return
		}
		update.ImageUrl = &imageURL
	}
	if request.MedalCode != nil {
		medalCode, err := validateSCShopItemMedalCode(*request.MedalCode)
		if err != nil {
			common.ApiErrorStatus(c, http.StatusBadRequest, err)
			return
		}
		update.MedalCode = &medalCode
	}
	update.Enabled = request.Enabled
	item, err := model.UpdateSCShopItem(itemID, update)
	if err != nil {
		respondSCError(c, err, "", "Failed to save SC shop item")
		return
	}
	common.ApiSuccess(c, item)
}

// AdminDeleteSCShopItem removes an item that no pending order references.
// Orders keep their item_id and name snapshot so history survives the delete.
func AdminDeleteSCShopItem(c *gin.Context) {
	itemID, ok := parseSCPathID(c, "Invalid SC shop item ID")
	if !ok {
		return
	}
	if err := model.DeleteSCShopItem(itemID); err != nil {
		respondSCError(c, err, "", "Failed to delete SC shop item")
		return
	}
	common.ApiSuccess(c, gin.H{"id": itemID, "deleted": true})
}

// AdminGetSCOrders lists every SC order with the buyer's username for support.
func AdminGetSCOrders(c *gin.Context) {
	status := strings.TrimSpace(c.Query("status"))
	if status != "" && !model.IsValidSCOrderStatus(status) {
		common.ApiErrorStatus(c, http.StatusBadRequest, common.NewMessage("Invalid SC order status"))
		return
	}
	pageInfo := scPageQuery(c)
	orders, total, err := model.ListSCOrdersAdmin(status, pageInfo)
	if err != nil {
		common.ApiErrorStatus(c, http.StatusInternalServerError, common.NewMessage("Failed to load SC shop orders"))
		return
	}
	pageInfo.SetTotal(int(total))
	pageInfo.SetItems(orders)
	common.ApiSuccess(c, pageInfo)
}

// AdminFulfillSCOrder marks one pending order fulfilled; repeat calls answer
// 409 because the status compare-and-swap admits a single winner.
func AdminFulfillSCOrder(c *gin.Context) {
	operatorID, ok := scCurrentUserID(c)
	if !ok {
		return
	}
	orderID, ok := parseSCPathID(c, "Invalid SC shop order ID")
	if !ok {
		return
	}
	note, ok := decodeSCShopOrderNote(c)
	if !ok {
		return
	}
	order, err := model.FulfillSCOrder(orderID, operatorID, note)
	if err != nil {
		respondSCError(c, err, "Only pending SC orders can be fulfilled", "Failed to fulfill SC shop order")
		return
	}
	common.ApiSuccess(c, order)
}

// AdminCancelSCOrder cancels one pending order and refunds its total SC in the
// same transaction, restoring finite stock. Repeat calls answer 409 and never
// refund twice.
func AdminCancelSCOrder(c *gin.Context) {
	if _, ok := scCurrentUserID(c); !ok {
		return
	}
	orderID, ok := parseSCPathID(c, "Invalid SC shop order ID")
	if !ok {
		return
	}
	note, ok := decodeSCShopOrderNote(c)
	if !ok {
		return
	}
	order, err := model.CancelSCOrder(orderID, note)
	if err != nil {
		respondSCError(c, err, "Only pending SC orders can be cancelled", "Failed to cancel SC shop order")
		return
	}
	common.ApiSuccess(c, order)
}

// AdminAdjustSC applies a manual positive or negative SC adjustment. The ledger
// note is the trimmed `reason` (falling back to `note`), bounded to 500 runes.
// A negative adjustment can never make the balance negative; a positive one
// can never cross SCMaxBalance. The audit entry records the target user, delta
// and reason and no sensitive data.
func AdminAdjustSC(c *gin.Context) {
	var request *scAdjustRequest
	if err := common.DecodeJson(c.Request.Body, &request); err != nil || request == nil {
		common.ApiErrorStatus(c, http.StatusBadRequest, common.NewMessage("Invalid SC adjustment payload"))
		return
	}
	if request.UserId <= 0 {
		common.ApiErrorStatus(c, http.StatusBadRequest, common.NewMessage("user_id must be a positive integer"))
		return
	}
	if request.Delta == 0 {
		common.ApiErrorStatus(c, http.StatusBadRequest, common.NewMessage("delta must not be zero"))
		return
	}
	if request.Delta > model.SCMaxBalance || request.Delta < -model.SCMaxBalance {
		common.ApiErrorStatus(c, http.StatusBadRequest, common.NewMessage("delta is out of range"))
		return
	}
	note := strings.TrimSpace(request.Reason)
	if note == "" {
		note = strings.TrimSpace(request.Note)
	}
	if utf8.RuneCountInString(note) > model.SCNoteMaxRunes {
		common.ApiErrorStatus(c, http.StatusBadRequest, common.NewMessage("reason must not exceed {{max}} characters", map[string]any{"max": model.SCNoteMaxRunes}))
		return
	}
	result, err := model.AdjustSC(request.UserId, request.Delta, note)
	if err != nil {
		respondSCError(c, err, "", "Failed to adjust SC balance")
		return
	}
	recordManageAuditFor(c, int(result.UserId), scAdjustAuditAction, map[string]any{
		"action":        "SC credit adjustment",
		"username":      result.Username,
		"id":            result.UserId,
		"user_id":       result.UserId,
		"delta":         result.Delta,
		"reason":        note,
		"balance_after": result.Balance,
	})
	common.ApiSuccess(c, result)
}

// GetReviewRewardConfig returns the current growth.review_config values
// (0/0 when unset). Mounted behind RootAuth.
func GetReviewRewardConfig(c *gin.Context) {
	common.ApiSuccess(c, model.GetReviewRewardConfig())
}

// UpdateReviewRewardConfig validates and persists growth.review_config and
// audits the option key only.
func UpdateReviewRewardConfig(c *gin.Context) {
	var request *model.ReviewRewardConfig
	if err := common.DecodeJson(c.Request.Body, &request); err != nil || request == nil {
		common.ApiErrorStatus(c, http.StatusBadRequest, common.NewMessage("Invalid review reward config payload"))
		return
	}
	saved, err := model.SaveReviewRewardConfig(*request)
	if err != nil {
		var message *common.Message
		if errors.As(err, &message) {
			common.ApiErrorStatus(c, http.StatusBadRequest, message)
			return
		}
		common.ApiErrorStatus(c, http.StatusInternalServerError, common.NewMessage("Failed to save review reward config"))
		return
	}
	recordManageAudit(c, "option.update", map[string]any{"key": model.ReviewRewardConfigOptionKey})
	common.ApiSuccess(c, saved)
}
