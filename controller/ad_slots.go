package controller

import (
	"errors"
	"io"
	"net/http"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/model"

	"github.com/gin-gonic/gin"
)

// Sidebar ad slot rental HTTP layer. Model state machines, wallet reservation
// and refunds live in model/ad_slots.go; this file validates requests, keeps
// the sidebar_ads option merge (which shares normalization helpers with
// sidebar_ads.go), maps errors to English messages and records operator audit.

type adOrderCreateRequest struct {
	SlotKey   string `json:"slot_key"`
	Days      int    `json:"days"`
	ImageUrl  string `json:"image_url"`
	TargetUrl string `json:"target_url"`
	Text      string `json:"text"`
}

type adOrderMaterialsRequest struct {
	ImageUrl  string `json:"image_url"`
	TargetUrl string `json:"target_url"`
	Text      string `json:"text"`
}

type adOrderRejectRequest struct {
	Note string `json:"note"`
}

type adSlotMetricsRequest struct {
	OrderId     int    `json:"order_id"`
	Impressions *int64 `json:"impressions"`
	Clicks      *int64 `json:"clicks"`
}

type adSlotValueResponse struct {
	Days                  int   `json:"days"`
	ImagePriceMicroPerDay int64 `json:"image_price_micro_per_day"`
	TextPriceMicroPerDay  int64 `json:"text_price_micro_per_day"`
	ImageTotalMicro       int64 `json:"image_total_micro"`
	TextTotalMicro        int64 `json:"text_total_micro"`
}

type adSlotAdminStatusResponse struct {
	Sale  model.AdSlotSaleConfig  `json:"sale"`
	Slots []model.AdSlotView      `json:"slots"`
	Stats *model.AdSlotAdminStats `json:"stats"`
}

// currentAdSlotRentable reads the rentable slot set from the current
// sidebar_ads option using the same normalization as the public read.
func currentAdSlotRentable() map[string]bool {
	common.OptionMapRWMutex.RLock()
	stored := common.OptionMap[sidebarAdsOptionKey]
	common.OptionMapRWMutex.RUnlock()

	var raw SidebarAds
	if strings.TrimSpace(stored) != "" {
		if err := common.UnmarshalJsonStr(stored, &raw); err != nil {
			raw = SidebarAds{}
		}
	}
	normalized := normalizeSidebarAds(raw, time.Now())
	rentable := make(map[string]bool, len(normalized.Rentable))
	for _, slot := range normalized.Rentable {
		rentable[slot] = true
	}
	return rentable
}

// validateAdOrderMaterials validates the creative for a slot kind. URL rules
// reuse the sidebar ads contract: empty is not allowed for order creatives,
// only site-relative "/..." paths or absolute http(s) URLs pass.
func validateAdOrderMaterials(kind, imageURL, targetURL, text string) (model.AdOrderMaterials, error) {
	imageURL = strings.TrimSpace(imageURL)
	targetURL = strings.TrimSpace(targetURL)
	text = strings.TrimSpace(text)

	switch kind {
	case model.AdSlotKindImage:
		if text != "" {
			return model.AdOrderMaterials{}, common.NewMessage("text is only allowed for text ad slots")
		}
		if imageURL == "" {
			return model.AdOrderMaterials{}, common.NewMessage("image_url is required for image ad slots")
		}
		if !isSafeSidebarAdsURL(imageURL) {
			return model.AdOrderMaterials{}, common.NewMessage("image_url must be an http(s) URL or a site-relative path")
		}
		if utf8.RuneCountInString(imageURL) > model.AdSlotMaxURLRunes {
			return model.AdOrderMaterials{}, common.NewMessage("image_url must not exceed {{max}} characters", map[string]any{"max": model.AdSlotMaxURLRunes})
		}
		if targetURL == "" {
			return model.AdOrderMaterials{}, common.NewMessage("target_url is required")
		}
		if !isSafeSidebarAdsURL(targetURL) {
			return model.AdOrderMaterials{}, common.NewMessage("target_url must be an http(s) URL or a site-relative path")
		}
		if utf8.RuneCountInString(targetURL) > model.AdSlotMaxURLRunes {
			return model.AdOrderMaterials{}, common.NewMessage("target_url must not exceed {{max}} characters", map[string]any{"max": model.AdSlotMaxURLRunes})
		}
		return model.AdOrderMaterials{ImageUrl: imageURL, TargetUrl: targetURL}, nil
	case model.AdSlotKindText:
		if imageURL != "" {
			return model.AdOrderMaterials{}, common.NewMessage("image_url is only allowed for image ad slots")
		}
		if text == "" {
			return model.AdOrderMaterials{}, common.NewMessage("text is required for text ad slots")
		}
		if utf8.RuneCountInString(text) > model.AdSlotMaxTextRunes {
			return model.AdOrderMaterials{}, common.NewMessage("text must not exceed {{max}} characters", map[string]any{"max": model.AdSlotMaxTextRunes})
		}
		if targetURL == "" {
			return model.AdOrderMaterials{}, common.NewMessage("target_url is required")
		}
		if !isSafeSidebarAdsURL(targetURL) {
			return model.AdOrderMaterials{}, common.NewMessage("target_url must be an http(s) URL or a site-relative path")
		}
		if utf8.RuneCountInString(targetURL) > model.AdSlotMaxURLRunes {
			return model.AdOrderMaterials{}, common.NewMessage("target_url must not exceed {{max}} characters", map[string]any{"max": model.AdSlotMaxURLRunes})
		}
		return model.AdOrderMaterials{TargetUrl: targetURL, Text: text}, nil
	default:
		return model.AdOrderMaterials{}, common.NewMessage("Invalid ad slot")
	}
}

// respondAdOrderError maps model errors to HTTP statuses and English messages.
// notPendingMessage lets each transition report its own action-specific error.
func respondAdOrderError(c *gin.Context, err error, notPendingMessage string) {
	var message *common.Message
	switch {
	case errors.As(err, &message):
		common.ApiErrorStatus(c, http.StatusBadRequest, message)
	case errors.Is(err, model.ErrAdOrderNotFound):
		common.ApiErrorStatus(c, http.StatusNotFound, common.NewMessage("Ad order not found"))
	case errors.Is(err, model.ErrAdOrderNotPending):
		if notPendingMessage == "" {
			notPendingMessage = "Ad order is not pending review"
		}
		common.ApiErrorStatus(c, http.StatusConflict, common.NewMessage(notPendingMessage))
	case errors.Is(err, model.ErrAdOrderNotActive):
		common.ApiErrorStatus(c, http.StatusConflict, common.NewMessage("Only active ad orders accept metrics"))
	case errors.Is(err, model.ErrAdSlotSalesDisabled):
		common.ApiErrorStatus(c, http.StatusBadRequest, common.NewMessage("Ad slot sales are not enabled"))
	case errors.Is(err, model.ErrAdSlotPending):
		common.ApiErrorStatus(c, http.StatusConflict, common.NewMessage("Ad slot has a pending order"))
	case errors.Is(err, model.ErrAdSlotOccupied):
		common.ApiErrorStatus(c, http.StatusConflict, common.NewMessage("Ad slot is occupied"))
	case errors.Is(err, model.ErrAdSlotUnavailable):
		common.ApiErrorStatus(c, http.StatusConflict, common.NewMessage("Ad slot is no longer available"))
	case errors.Is(err, model.ErrAdSlotNotHeld):
		common.ApiErrorStatus(c, http.StatusConflict, common.NewMessage("Ad slot is no longer held by this order"))
	case errors.Is(err, model.ErrAdOrderInsufficientBalance):
		common.ApiErrorStatus(c, http.StatusPaymentRequired, common.NewMessage("Insufficient balance"), gin.H{"code": "insufficient_balance"})
	case errors.Is(err, model.ErrAdOrderBalanceReserveFailed):
		common.ApiErrorStatus(c, http.StatusInternalServerError, common.NewMessage("Failed to reserve balance"))
	case errors.Is(err, model.ErrAdOrderRefundFailed):
		common.ApiErrorStatus(c, http.StatusInternalServerError, common.NewMessage("Failed to refund ad order payment"))
	default:
		common.ApiErrorStatus(c, http.StatusInternalServerError, common.NewMessage("Failed to process ad order"))
	}
}

// adSlotPageQuery accepts both the legacy `p` and the `page` query parameter.
func adSlotPageQuery(c *gin.Context) *common.PageInfo {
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

func parseAdOrderID(c *gin.Context) (int, bool) {
	id, err := strconv.Atoi(c.Param("id"))
	if err != nil || id <= 0 {
		common.ApiErrorStatus(c, http.StatusBadRequest, common.NewMessage("Invalid ad order ID"))
		return 0, false
	}
	return id, true
}

// GetAdSlots returns the sale config and the six slot states for the signed-in
// buyer. Other users' identities are never included in active/pending order
// summaries.
func GetAdSlots(c *gin.Context) {
	if c.GetInt("id") <= 0 {
		common.ApiErrorStatus(c, http.StatusUnauthorized, common.NewMessage("Unauthorized, insufficient privileges"))
		return
	}
	overview, err := model.GetAdSlotOverview(currentAdSlotRentable(), false)
	if err != nil {
		common.ApiErrorStatus(c, http.StatusInternalServerError, common.NewMessage("Failed to load ad slots"))
		return
	}
	common.ApiSuccess(c, overview)
}

// GetAdSlotValue prices one image and one text slot for the requested days
// according to the current sale config.
func GetAdSlotValue(c *gin.Context) {
	if c.GetInt("id") <= 0 {
		common.ApiErrorStatus(c, http.StatusUnauthorized, common.NewMessage("Unauthorized, insufficient privileges"))
		return
	}
	days, err := strconv.Atoi(strings.TrimSpace(c.Query("days")))
	if err != nil {
		common.ApiErrorStatus(c, http.StatusBadRequest, common.NewMessage("Invalid days parameter"))
		return
	}
	sale := model.GetAdSlotSaleConfig()
	if days < sale.MinDays || days > sale.MaxDays {
		common.ApiErrorStatus(c, http.StatusBadRequest, common.NewMessage("days must be between {{min}} and {{max}}", map[string]any{"min": sale.MinDays, "max": sale.MaxDays}))
		return
	}
	imageTotal, err := model.AdSlotTotalMicro(sale.ImagePriceMicroPerDay, days)
	if err != nil {
		respondAdOrderError(c, err, "")
		return
	}
	textTotal, err := model.AdSlotTotalMicro(sale.TextPriceMicroPerDay, days)
	if err != nil {
		respondAdOrderError(c, err, "")
		return
	}
	common.ApiSuccess(c, adSlotValueResponse{
		Days:                  days,
		ImagePriceMicroPerDay: sale.ImagePriceMicroPerDay,
		TextPriceMicroPerDay:  sale.TextPriceMicroPerDay,
		ImageTotalMicro:       imageTotal,
		TextTotalMicro:        textTotal,
	})
}

// CreateAdOrder creates a pending_review order for the signed-in buyer after
// validating sale state, rentability, duration and creative, then reserves the
// exact total from the wallet.
func CreateAdOrder(c *gin.Context) {
	userID := c.GetInt("id")
	if userID <= 0 {
		common.ApiErrorStatus(c, http.StatusUnauthorized, common.NewMessage("Unauthorized, insufficient privileges"))
		return
	}
	var request *adOrderCreateRequest
	if err := common.DecodeJson(c.Request.Body, &request); err != nil || request == nil {
		common.ApiErrorStatus(c, http.StatusBadRequest, common.NewMessage("Invalid ad order payload"))
		return
	}
	kind, ok := model.AdSlotKindForKey(request.SlotKey)
	if !ok {
		common.ApiErrorStatus(c, http.StatusBadRequest, common.NewMessage("Invalid ad slot"))
		return
	}
	sale := model.GetAdSlotSaleConfig()
	if !sale.Enabled {
		common.ApiErrorStatus(c, http.StatusBadRequest, common.NewMessage("Ad slot sales are not enabled"))
		return
	}
	if !currentAdSlotRentable()[request.SlotKey] {
		common.ApiErrorStatus(c, http.StatusBadRequest, common.NewMessage("Ad slot is not rentable"))
		return
	}
	if request.Days < sale.MinDays || request.Days > sale.MaxDays {
		common.ApiErrorStatus(c, http.StatusBadRequest, common.NewMessage("days must be between {{min}} and {{max}}", map[string]any{"min": sale.MinDays, "max": sale.MaxDays}))
		return
	}
	materials, err := validateAdOrderMaterials(kind, request.ImageUrl, request.TargetUrl, request.Text)
	if err != nil {
		common.ApiErrorStatus(c, http.StatusBadRequest, err)
		return
	}
	order, err := model.PurchaseAdOrder(userID, request.SlotKey, request.Days, materials)
	if err != nil {
		respondAdOrderError(c, err, "")
		return
	}
	common.ApiSuccess(c, order)
}

// GetAdOrders lists the signed-in buyer's own orders with pagination.
func GetAdOrders(c *gin.Context) {
	userID := c.GetInt("id")
	if userID <= 0 {
		common.ApiErrorStatus(c, http.StatusUnauthorized, common.NewMessage("Unauthorized, insufficient privileges"))
		return
	}
	status := strings.TrimSpace(c.Query("status"))
	if status != "" && !model.IsValidAdOrderStatus(status) {
		common.ApiErrorStatus(c, http.StatusBadRequest, common.NewMessage("Invalid order status"))
		return
	}
	if err := model.ExpireAdOrders(); err != nil {
		common.ApiErrorStatus(c, http.StatusInternalServerError, common.NewMessage("Failed to load ad orders"))
		return
	}
	pageInfo := adSlotPageQuery(c)
	orders, total, err := model.ListAdOrdersByUser(userID, status, pageInfo)
	if err != nil {
		common.ApiErrorStatus(c, http.StatusInternalServerError, common.NewMessage("Failed to load ad orders"))
		return
	}
	pageInfo.SetTotal(int(total))
	pageInfo.SetItems(orders)
	common.ApiSuccess(c, pageInfo)
}

// UpdateAdOrderMaterials edits the creative of the buyer's own pending_review
// order.
func UpdateAdOrderMaterials(c *gin.Context) {
	userID := c.GetInt("id")
	if userID <= 0 {
		common.ApiErrorStatus(c, http.StatusUnauthorized, common.NewMessage("Unauthorized, insufficient privileges"))
		return
	}
	orderID, ok := parseAdOrderID(c)
	if !ok {
		return
	}
	var request *adOrderMaterialsRequest
	if err := common.DecodeJson(c.Request.Body, &request); err != nil || request == nil {
		common.ApiErrorStatus(c, http.StatusBadRequest, common.NewMessage("Invalid ad order materials payload"))
		return
	}
	order, err := model.GetAdOrderForUser(orderID, userID)
	if err != nil {
		respondAdOrderError(c, err, "")
		return
	}
	if order.Status != model.AdOrderStatusPendingReview {
		respondAdOrderError(c, model.ErrAdOrderNotPending, "Only pending review ad orders can be edited")
		return
	}
	materials, err := validateAdOrderMaterials(order.Kind, request.ImageUrl, request.TargetUrl, request.Text)
	if err != nil {
		common.ApiErrorStatus(c, http.StatusBadRequest, err)
		return
	}
	updated, err := model.UpdateAdOrderMaterials(orderID, userID, materials)
	if err != nil {
		respondAdOrderError(c, err, "Only pending review ad orders can be edited")
		return
	}
	common.ApiSuccess(c, updated)
}

// CancelAdOrder cancels the buyer's own pending_review order and refunds the
// full total.
func CancelAdOrder(c *gin.Context) {
	userID := c.GetInt("id")
	if userID <= 0 {
		common.ApiErrorStatus(c, http.StatusUnauthorized, common.NewMessage("Unauthorized, insufficient privileges"))
		return
	}
	orderID, ok := parseAdOrderID(c)
	if !ok {
		return
	}
	order, err := model.CancelAdOrder(orderID, userID)
	if err != nil {
		respondAdOrderError(c, err, "Only pending review ad orders can be cancelled")
		return
	}
	common.ApiSuccess(c, order)
}

// ReportAdOrderMetrics adds impressions/clicks to the buyer's own active order
// and returns the cumulative counters.
func ReportAdOrderMetrics(c *gin.Context) {
	userID := c.GetInt("id")
	if userID <= 0 {
		common.ApiErrorStatus(c, http.StatusUnauthorized, common.NewMessage("Unauthorized, insufficient privileges"))
		return
	}
	var request *adSlotMetricsRequest
	if err := common.DecodeJson(c.Request.Body, &request); err != nil || request == nil {
		common.ApiErrorStatus(c, http.StatusBadRequest, common.NewMessage("Invalid metrics payload"))
		return
	}
	if request.OrderId <= 0 {
		common.ApiErrorStatus(c, http.StatusBadRequest, common.NewMessage("Invalid ad order ID"))
		return
	}
	var impressions, clicks int64
	if request.Impressions != nil {
		impressions = *request.Impressions
	}
	if request.Clicks != nil {
		clicks = *request.Clicks
	}
	if impressions < 0 {
		common.ApiErrorStatus(c, http.StatusBadRequest, common.NewMessage("impressions must not be negative"))
		return
	}
	if clicks < 0 {
		common.ApiErrorStatus(c, http.StatusBadRequest, common.NewMessage("clicks must not be negative"))
		return
	}
	if impressions > model.AdSlotMetricMaxIncrement {
		common.ApiErrorStatus(c, http.StatusBadRequest, common.NewMessage("impressions must not exceed {{max}}", map[string]any{"max": model.AdSlotMetricMaxIncrement}))
		return
	}
	if clicks > model.AdSlotMetricMaxIncrement {
		common.ApiErrorStatus(c, http.StatusBadRequest, common.NewMessage("clicks must not exceed {{max}}", map[string]any{"max": model.AdSlotMetricMaxIncrement}))
		return
	}
	if impressions == 0 && clicks == 0 {
		common.ApiErrorStatus(c, http.StatusBadRequest, common.NewMessage("impressions and clicks cannot both be zero"))
		return
	}
	metric, err := model.RecordAdOrderMetrics(userID, request.OrderId, impressions, clicks)
	if err != nil {
		respondAdOrderError(c, err, "")
		return
	}
	common.ApiSuccess(c, metric)
}

// mergeSidebarAdsForAdOrder locks the ad creative into its slot in the stored
// console_setting.sidebar_ads JSON, preserving other slots, rentable and any
// still-valid manual_expires entries. It runs inside ApproveAdOrder's
// transaction while the option row is locked.
func mergeSidebarAdsForAdOrder(currentValue string, order *model.AdOrder) (string, error) {
	var raw SidebarAds
	if strings.TrimSpace(currentValue) != "" {
		if err := common.UnmarshalJsonStr(currentValue, &raw); err != nil {
			raw = SidebarAds{}
		}
	}
	normalized := normalizeSidebarAds(raw, time.Now())
	index, ok := model.AdSlotIndexForKey(order.SlotKey)
	if !ok {
		return "", common.NewMessage("Invalid ad slot")
	}
	switch order.Kind {
	case model.AdSlotKindImage:
		normalized.Images[index] = SidebarAdsImage{Image: order.ImageUrl, URL: order.TargetUrl}
	case model.AdSlotKindText:
		normalized.Texts[index] = SidebarAdsText{Text: order.Text, URL: order.TargetUrl}
	default:
		return "", common.NewMessage("Invalid ad slot")
	}
	normalized.ManualExpires[order.SlotKey] = order.ExpiresAt
	encoded, err := common.Marshal(normalized)
	if err != nil {
		return "", err
	}
	return string(encoded), nil
}

// AdminGetAdSlotStatus returns sale config, slot occupancy (with operator-only
// owner info) and the windowed order/metrics aggregate.
func AdminGetAdSlotStatus(c *gin.Context) {
	days := model.AdSlotDefaultStatsDays
	if raw := strings.TrimSpace(c.Query("days")); raw != "" {
		parsed, err := strconv.Atoi(raw)
		if err != nil || parsed < 1 || parsed > model.AdSlotStatsMaxDays {
			common.ApiErrorStatus(c, http.StatusBadRequest, common.NewMessage("days must be between 1 and {{max}}", map[string]any{"max": model.AdSlotStatsMaxDays}))
			return
		}
		days = parsed
	}
	overview, err := model.GetAdSlotOverview(currentAdSlotRentable(), true)
	if err != nil {
		common.ApiErrorStatus(c, http.StatusInternalServerError, common.NewMessage("Failed to load ad slot status"))
		return
	}
	stats, err := model.GetAdSlotAdminStats(days)
	if err != nil {
		respondAdOrderError(c, err, "")
		return
	}
	common.ApiSuccess(c, adSlotAdminStatusResponse{Sale: overview.Sale, Slots: overview.Slots, Stats: stats})
}

// AdminUpdateAdSlotConfig validates and persists the sale configuration.
func AdminUpdateAdSlotConfig(c *gin.Context) {
	var request *model.AdSlotSaleConfig
	if err := common.DecodeJson(c.Request.Body, &request); err != nil || request == nil {
		common.ApiErrorStatus(c, http.StatusBadRequest, common.NewMessage("Invalid ad slot sale config payload"))
		return
	}
	config, err := model.SaveAdSlotSaleConfig(*request)
	if err != nil {
		var message *common.Message
		if errors.As(err, &message) {
			common.ApiErrorStatus(c, http.StatusBadRequest, message)
			return
		}
		common.ApiErrorStatus(c, http.StatusInternalServerError, common.NewMessage("Failed to save ad slot sale config"))
		return
	}
	recordManageAudit(c, "option.update", map[string]any{"key": model.AdSlotSaleOptionKey})
	common.ApiSuccess(c, config)
}

// AdminGetAdOrders lists every order with owner usernames and pagination.
func AdminGetAdOrders(c *gin.Context) {
	status := strings.TrimSpace(c.Query("status"))
	if status != "" && !model.IsValidAdOrderStatus(status) {
		common.ApiErrorStatus(c, http.StatusBadRequest, common.NewMessage("Invalid order status"))
		return
	}
	if err := model.ExpireAdOrders(); err != nil {
		common.ApiErrorStatus(c, http.StatusInternalServerError, common.NewMessage("Failed to load ad orders"))
		return
	}
	pageInfo := adSlotPageQuery(c)
	orders, total, err := model.ListAdOrdersAdmin(status, pageInfo)
	if err != nil {
		common.ApiErrorStatus(c, http.StatusInternalServerError, common.NewMessage("Failed to load ad orders"))
		return
	}
	pageInfo.SetTotal(int(total))
	pageInfo.SetItems(orders)
	common.ApiSuccess(c, pageInfo)
}

// AdminApproveAdOrder activates a pending_review order and publishes its
// creative to sidebar_ads atomically.
func AdminApproveAdOrder(c *gin.Context) {
	operatorID := c.GetInt("id")
	if operatorID <= 0 {
		common.ApiErrorStatus(c, http.StatusUnauthorized, common.NewMessage("Unauthorized, insufficient privileges"))
		return
	}
	orderID, ok := parseAdOrderID(c)
	if !ok {
		return
	}
	sidebarAdsMutationMutex.Lock()
	order, err := model.ApproveAdOrder(orderID, operatorID, sidebarAdsOptionKey, mergeSidebarAdsForAdOrder)
	sidebarAdsMutationMutex.Unlock()
	if err != nil {
		respondAdOrderError(c, err, "Only pending review ad orders can be approved")
		return
	}
	recordManageAudit(c, "ad_order.approve", map[string]any{
		"order_id":    order.Id,
		"slot_key":    order.SlotKey,
		"user_id":     order.UserId,
		"days":        order.Days,
		"total_micro": order.TotalMicro,
		"expires_at":  order.ExpiresAt,
	})
	common.ApiSuccess(c, order)
}

// AdminRejectAdOrder rejects a pending_review order with an optional note and
// refunds the full total.
func AdminRejectAdOrder(c *gin.Context) {
	operatorID := c.GetInt("id")
	if operatorID <= 0 {
		common.ApiErrorStatus(c, http.StatusUnauthorized, common.NewMessage("Unauthorized, insufficient privileges"))
		return
	}
	orderID, ok := parseAdOrderID(c)
	if !ok {
		return
	}
	var request adOrderRejectRequest
	if err := common.DecodeJson(c.Request.Body, &request); err != nil && !errors.Is(err, io.EOF) {
		common.ApiErrorStatus(c, http.StatusBadRequest, common.NewMessage("Invalid ad order rejection payload"))
		return
	}
	reason := strings.TrimSpace(request.Note)
	if utf8.RuneCountInString(reason) > model.AdSlotMaxRejectReasonRunes {
		common.ApiErrorStatus(c, http.StatusBadRequest, common.NewMessage("Reject reason must not exceed {{max}} characters", map[string]any{"max": model.AdSlotMaxRejectReasonRunes}))
		return
	}
	order, err := model.RejectAdOrder(orderID, operatorID, reason)
	if err != nil {
		respondAdOrderError(c, err, "Only pending review ad orders can be rejected")
		return
	}
	recordManageAudit(c, "ad_order.reject", map[string]any{
		"order_id":    order.Id,
		"slot_key":    order.SlotKey,
		"user_id":     order.UserId,
		"total_micro": order.TotalMicro,
		"refunded":    true,
	})
	common.ApiSuccess(c, order)
}
