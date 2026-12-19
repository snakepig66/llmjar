package model

import (
	"errors"
	"fmt"
	"math/big"
	"slices"
	"strconv"
	"strings"

	"github.com/QuantumNous/new-api/common"

	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

// Sidebar ad slot rental: orders are paid from the user wallet in micro-units
// (1 micro == 1 wallet quota unit), reviewed by an operator, and published to
// console_setting.sidebar_ads on approval. The six slots, their sale config and
// order state live here; controller/ad_slots.go owns HTTP validation and the
// sidebar_ads JSON merge.

const (
	AdSlotSaleOptionKey = "console_setting.sidebar_ads_sale"

	AdSlotKindImage = "image"
	AdSlotKindText  = "text"

	AdOrderStatusPendingReview = "pending_review"
	AdOrderStatusActive        = "active"
	AdOrderStatusRejected      = "rejected"
	AdOrderStatusCancelled     = "cancelled"
	AdOrderStatusExpired       = "expired"

	// AdSlotMaxDays bounds a rental so expires_at arithmetic stays far inside
	// int64 and a single order can never reserve an unbounded wallet amount.
	AdSlotMaxDays = 365
	// AdSlotDefaultMaxDays is the read-side fallback for a missing or malformed
	// max_days value.
	AdSlotDefaultMaxDays = 30
	// AdSlotMinDays is the smallest rentable duration.
	AdSlotMinDays = 1
	// AdSlotMaxURLRunes bounds image_url and target_url storage.
	AdSlotMaxURLRunes = 2048
	// AdSlotMaxTextRunes matches the public sidebar_ads text slot limit.
	AdSlotMaxTextRunes = 60
	// AdSlotMaxRejectReasonRunes bounds the operator's rejection note.
	AdSlotMaxRejectReasonRunes = 500
	// AdSlotStatsMaxDays bounds the admin status aggregation window.
	AdSlotStatsMaxDays = 365
	// AdSlotDefaultStatsDays is the default admin status window.
	AdSlotDefaultStatsDays = 14
	// AdSlotMetricMaxIncrement caps one impressions/clicks report. Cumulative
	// counters are only grown by API calls bounded by this value.
	AdSlotMetricMaxIncrement int64 = 1_000_000

	adSlotSecondsPerDay       int64 = 86400
	adSlotMaxPriceMicroPerDay int64 = common.MaxWalletQuota
)

var (
	ErrAdOrderNotFound             = errors.New("ad order not found")
	ErrAdOrderNotPending           = errors.New("ad order is not pending review")
	ErrAdOrderNotActive            = errors.New("ad order is not active")
	ErrAdOrderInsufficientBalance  = errors.New("insufficient balance")
	ErrAdOrderBalanceReserveFailed = errors.New("failed to reserve ad order balance")
	ErrAdOrderRefundFailed         = errors.New("failed to refund ad order payment")
	ErrAdSlotSalesDisabled         = errors.New("ad slot sales are not enabled")
	ErrAdSlotPending               = errors.New("ad slot has a pending order")
	ErrAdSlotOccupied              = errors.New("ad slot is occupied")
	ErrAdSlotUnavailable           = errors.New("ad slot is not available")
	ErrAdSlotNotHeld               = errors.New("ad slot is no longer held by this order")
)

// adSlotKeyOrder is the fixed presentation order of the six sidebar ad slots.
var adSlotKeyOrder = []string{"image_1", "image_2", "image_3", "text_1", "text_2", "text_3"}

var adSlotKinds = map[string]string{
	"image_1": AdSlotKindImage,
	"image_2": AdSlotKindImage,
	"image_3": AdSlotKindImage,
	"text_1":  AdSlotKindText,
	"text_2":  AdSlotKindText,
	"text_3":  AdSlotKindText,
}

var adOrderStatuses = map[string]struct{}{
	AdOrderStatusPendingReview: {},
	AdOrderStatusActive:        {},
	AdOrderStatusRejected:      {},
	AdOrderStatusCancelled:     {},
	AdOrderStatusExpired:       {},
}

// AdSlotKeys returns a copy of the six slot keys in canonical order.
func AdSlotKeys() []string {
	return slices.Clone(adSlotKeyOrder)
}

// AdSlotKindForKey reports the content kind ("image" or "text") of a known
// slot key.
func AdSlotKindForKey(slotKey string) (string, bool) {
	kind, ok := adSlotKinds[slotKey]
	return kind, ok
}

// AdSlotIndexForKey maps a slot key to its 0-based index within the image or
// text slot list (image_1 -> 0 ... text_3 -> 2).
func AdSlotIndexForKey(slotKey string) (int, bool) {
	if _, ok := adSlotKinds[slotKey]; !ok {
		return 0, false
	}
	_, suffix, _ := strings.Cut(slotKey, "_")
	index, err := strconv.Atoi(suffix)
	if err != nil || index < 1 || index > 3 {
		return 0, false
	}
	return index - 1, true
}

// IsValidAdOrderStatus reports whether status is a known order state.
func IsValidAdOrderStatus(status string) bool {
	_, ok := adOrderStatuses[status]
	return ok
}

// AdSlotSaleConfig is the persisted console_setting.sidebar_ads_sale payload.
// Prices are integer micro-units per day; zero prices are allowed while sales
// are disabled, but enabling sales requires both prices to be positive.
type AdSlotSaleConfig struct {
	Enabled               bool  `json:"enabled"`
	ImagePriceMicroPerDay int64 `json:"image_price_micro_per_day"`
	TextPriceMicroPerDay  int64 `json:"text_price_micro_per_day"`
	MinDays               int   `json:"min_days"`
	MaxDays               int   `json:"max_days"`
}

// PricePerDayMicro returns the configured daily price for a slot kind.
func (config AdSlotSaleConfig) PricePerDayMicro(kind string) int64 {
	switch kind {
	case AdSlotKindImage:
		return config.ImagePriceMicroPerDay
	case AdSlotKindText:
		return config.TextPriceMicroPerDay
	default:
		return 0
	}
}

// DefaultAdSlotSaleConfig disables sales until an operator configures prices
// and enables them.
func DefaultAdSlotSaleConfig() AdSlotSaleConfig {
	return AdSlotSaleConfig{
		Enabled: false,
		MinDays: AdSlotMinDays,
		MaxDays: AdSlotDefaultMaxDays,
	}
}

// parseAdSlotSaleConfig reads the stored option leniently: missing, malformed
// or out-of-range values fall back to safe defaults, and an enabled config
// without positive prices for both kinds is treated as disabled.
func parseAdSlotSaleConfig(raw string) AdSlotSaleConfig {
	config := DefaultAdSlotSaleConfig()
	if strings.TrimSpace(raw) == "" {
		return config
	}
	if err := common.UnmarshalJsonStr(raw, &config); err != nil {
		return DefaultAdSlotSaleConfig()
	}
	return normalizeAdSlotSaleConfig(config)
}

func normalizeAdSlotSaleConfig(config AdSlotSaleConfig) AdSlotSaleConfig {
	if config.ImagePriceMicroPerDay < 0 {
		config.ImagePriceMicroPerDay = 0
	}
	if config.ImagePriceMicroPerDay > adSlotMaxPriceMicroPerDay {
		config.ImagePriceMicroPerDay = adSlotMaxPriceMicroPerDay
	}
	if config.TextPriceMicroPerDay < 0 {
		config.TextPriceMicroPerDay = 0
	}
	if config.TextPriceMicroPerDay > adSlotMaxPriceMicroPerDay {
		config.TextPriceMicroPerDay = adSlotMaxPriceMicroPerDay
	}
	if config.MinDays < AdSlotMinDays {
		config.MinDays = AdSlotMinDays
	}
	if config.MinDays > AdSlotMaxDays {
		config.MinDays = AdSlotMaxDays
	}
	if config.MaxDays < config.MinDays {
		config.MaxDays = max(config.MinDays, AdSlotDefaultMaxDays)
	}
	if config.MaxDays > AdSlotMaxDays {
		config.MaxDays = AdSlotMaxDays
	}
	if config.Enabled && (config.ImagePriceMicroPerDay <= 0 || config.TextPriceMicroPerDay <= 0) {
		config.Enabled = false
	}
	return config
}

// validateAdSlotSaleConfig is the strict write-side contract for the operator
// config endpoint. Every violation carries an English message the console can
// translate.
func validateAdSlotSaleConfig(config AdSlotSaleConfig) (AdSlotSaleConfig, error) {
	if config.ImagePriceMicroPerDay < 0 {
		return AdSlotSaleConfig{}, common.NewMessage("image_price_micro_per_day must not be negative")
	}
	if config.TextPriceMicroPerDay < 0 {
		return AdSlotSaleConfig{}, common.NewMessage("text_price_micro_per_day must not be negative")
	}
	if config.ImagePriceMicroPerDay > adSlotMaxPriceMicroPerDay {
		return AdSlotSaleConfig{}, common.NewMessage("image_price_micro_per_day exceeds the supported wallet limit")
	}
	if config.TextPriceMicroPerDay > adSlotMaxPriceMicroPerDay {
		return AdSlotSaleConfig{}, common.NewMessage("text_price_micro_per_day exceeds the supported wallet limit")
	}
	if config.MinDays < AdSlotMinDays {
		return AdSlotSaleConfig{}, common.NewMessage("min_days must be at least 1")
	}
	if config.MinDays > AdSlotMaxDays {
		return AdSlotSaleConfig{}, common.NewMessage("min_days must not exceed 365")
	}
	if config.MaxDays < config.MinDays {
		return AdSlotSaleConfig{}, common.NewMessage("max_days must be greater than or equal to min_days")
	}
	if config.MaxDays > AdSlotMaxDays {
		return AdSlotSaleConfig{}, common.NewMessage("max_days must not exceed 365")
	}
	if config.Enabled {
		if config.ImagePriceMicroPerDay <= 0 {
			return AdSlotSaleConfig{}, common.NewMessage("image_price_micro_per_day must be positive when ad slot sales are enabled")
		}
		if config.TextPriceMicroPerDay <= 0 {
			return AdSlotSaleConfig{}, common.NewMessage("text_price_micro_per_day must be positive when ad slot sales are enabled")
		}
	}
	return config, nil
}

// GetAdSlotSaleConfig returns the current sale configuration, normalized.
func GetAdSlotSaleConfig() AdSlotSaleConfig {
	common.OptionMapRWMutex.RLock()
	raw := common.OptionMap[AdSlotSaleOptionKey]
	common.OptionMapRWMutex.RUnlock()
	return parseAdSlotSaleConfig(raw)
}

// SaveAdSlotSaleConfig validates and persists the sale configuration through
// the shared option path so the database and OptionMap stay in sync.
func SaveAdSlotSaleConfig(config AdSlotSaleConfig) (AdSlotSaleConfig, error) {
	validated, err := validateAdSlotSaleConfig(config)
	if err != nil {
		return AdSlotSaleConfig{}, err
	}
	encoded, err := common.Marshal(validated)
	if err != nil {
		return AdSlotSaleConfig{}, common.NewMessage("Failed to save ad slot sale config")
	}
	if err := UpdateOption(AdSlotSaleOptionKey, string(encoded)); err != nil {
		var message *common.Message
		if errors.As(err, &message) {
			return AdSlotSaleConfig{}, message
		}
		common.SysError(common.LogText("failed to save ad slot sale config: %s", err.Error()))
		return AdSlotSaleConfig{}, common.NewMessage("Failed to save ad slot sale config")
	}
	return validated, nil
}

// AdSlotTotalMicro computes price_per_day_micro * days with exact integer
// arithmetic, rejecting negative prices and totals beyond the wallet ceiling.
func AdSlotTotalMicro(pricePerDayMicro int64, days int) (int64, error) {
	if pricePerDayMicro < 0 || days <= 0 {
		return 0, common.NewMessage("Invalid ad slot price or duration")
	}
	total := new(big.Int).Mul(big.NewInt(pricePerDayMicro), big.NewInt(int64(days)))
	if !total.IsInt64() || total.Int64() > int64(common.MaxWalletQuota) {
		return 0, common.NewMessage("Total price exceeds the supported wallet limit")
	}
	return total.Int64(), nil
}

// AdOrder is one paid sidebar ad rental. Money is stored as integer micro
// units (1 micro == 1 wallet quota unit). StartsAt and ExpiresAt are Unix
// seconds set on approval; they stay zero while pending or rejected/cancelled.
type AdOrder struct {
	Id               int    `json:"id" gorm:"primaryKey;autoIncrement"`
	UserId           int    `json:"user_id" gorm:"not null;index:idx_ad_orders_user_status,priority:1"`
	SlotKey          string `json:"slot_key" gorm:"type:varchar(20);not null;index:idx_ad_orders_slot_status,priority:1"`
	Kind             string `json:"kind" gorm:"type:varchar(10);not null"`
	Days             int    `json:"days" gorm:"not null"`
	PricePerDayMicro int64  `json:"price_per_day_micro" gorm:"bigint;not null"`
	TotalMicro       int64  `json:"total_micro" gorm:"bigint;not null"`
	Status           string `json:"status" gorm:"type:varchar(20);not null;index:idx_ad_orders_user_status,priority:2;index:idx_ad_orders_slot_status,priority:2;index:idx_ad_orders_status_expires,priority:1"`
	ImageUrl         string `json:"image_url" gorm:"type:text;not null"`
	TargetUrl        string `json:"target_url" gorm:"type:text;not null"`
	Text             string `json:"text" gorm:"type:varchar(255);not null"`
	RejectReason     string `json:"reject_reason" gorm:"type:varchar(500);not null"`
	StartsAt         int64  `json:"starts_at" gorm:"bigint;not null"`
	ExpiresAt        int64  `json:"expires_at" gorm:"bigint;not null;index:idx_ad_orders_status_expires,priority:2"`
	ReviewedBy       int    `json:"reviewed_by" gorm:"not null"`
	ReviewedAt       int64  `json:"reviewed_at" gorm:"bigint;not null"`
	CreatedAt        int64  `json:"created_at" gorm:"bigint;not null"`
	UpdatedAt        int64  `json:"updated_at" gorm:"bigint;not null"`
}

func (AdOrder) TableName() string {
	return "mp_ad_orders"
}

// AdOrderMaterials are the creative fields validated by the controller and
// stored on the order.
type AdOrderMaterials struct {
	ImageUrl  string `json:"image_url"`
	TargetUrl string `json:"target_url"`
	Text      string `json:"text"`
}

// AdOrderMetric holds the per-order impression and click counters. The unique
// index on order_id lets every report upsert one row atomically.
type AdOrderMetric struct {
	Id          int   `json:"id" gorm:"primaryKey;autoIncrement"`
	OrderId     int   `json:"order_id" gorm:"not null;uniqueIndex:idx_ad_order_metrics_order_id"`
	Impressions int64 `json:"impressions" gorm:"bigint;not null"`
	Clicks      int64 `json:"clicks" gorm:"bigint;not null"`
	UpdatedAt   int64 `json:"updated_at" gorm:"bigint;not null"`
}

func (AdOrderMetric) TableName() string {
	return "mp_ad_order_metrics"
}

// AdSlot is the cross-dialect occupancy lock for one of the six slots.
// OccupiedOrderId is 0 when free; otherwise it names the pending_review or
// active order holding the slot. Claiming a slot is a single conditional
// UPDATE ... WHERE occupied_order_id = 0, so exactly one concurrent order can
// win on every dialect (SQLite's single writer, MySQL/PostgreSQL row locks).
type AdSlot struct {
	SlotKey         string `json:"slot_key" gorm:"type:varchar(20);primaryKey"`
	OccupiedOrderId int    `json:"occupied_order_id" gorm:"not null"`
	UpdatedAt       int64  `json:"updated_at" gorm:"bigint;not null"`
}

func (AdSlot) TableName() string {
	return "mp_ad_slots"
}

// AdSlotOrderSummary is the public-safe order summary embedded in slot views.
// UserId and Username are only populated for operators (includeUser=true); the
// buyer-facing view never exposes other users' identity.
type AdSlotOrderSummary struct {
	Id               int    `json:"id"`
	SlotKey          string `json:"slot_key"`
	Kind             string `json:"kind"`
	Status           string `json:"status"`
	Days             int    `json:"days"`
	PricePerDayMicro int64  `json:"price_per_day_micro"`
	TotalMicro       int64  `json:"total_micro"`
	StartsAt         int64  `json:"starts_at"`
	ExpiresAt        int64  `json:"expires_at"`
	CreatedAt        int64  `json:"created_at"`
	UserId           int    `json:"user_id,omitempty"`
	Username         string `json:"username,omitempty"`
}

// AdSlotView describes one of the six fixed slots for the buyer or operator
// overview. Reason is empty when available, otherwise one of not_rentable,
// occupied, pending or sale_disabled.
type AdSlotView struct {
	SlotKey          string              `json:"slot_key"`
	Kind             string              `json:"kind"`
	Rentable         bool                `json:"rentable"`
	Available        bool                `json:"available"`
	Reason           string              `json:"reason"`
	PricePerDayMicro int64               `json:"price_per_day_micro"`
	ActiveOrder      *AdSlotOrderSummary `json:"active_order"`
	PendingOrder     *AdSlotOrderSummary `json:"pending_order"`
}

// AdSlotOverview is the GET /api/user/ad-slots payload.
type AdSlotOverview struct {
	Sale  AdSlotSaleConfig `json:"sale"`
	Slots []AdSlotView     `json:"slots"`
}

// AdSlotAdminStats is the windowed order/metrics aggregate for the operator
// status endpoint. NewOrders and IncomeTotalMicro cover orders created within
// the last Days days (income counts paid orders: active or expired);
// ActiveOrders/PendingOrders are the current counts; Impressions/Clicks sum
// metrics of orders created within the window.
type AdSlotAdminStats struct {
	Days             int   `json:"days"`
	WindowStart      int64 `json:"window_start"`
	WindowEnd        int64 `json:"window_end"`
	NewOrders        int64 `json:"new_orders"`
	ActiveOrders     int64 `json:"active_orders"`
	PendingOrders    int64 `json:"pending_orders"`
	IncomeTotalMicro int64 `json:"income_total_micro"`
	Impressions      int64 `json:"impressions"`
	Clicks           int64 `json:"clicks"`
}

// AdOrderAdminView is one order row in the operator list, with its owner's
// username.
type AdOrderAdminView struct {
	AdOrder
	Username string `json:"username"`
}

// EnsureAdSlots creates any missing row of the six fixed slots. It is
// idempotent and safe to call from migrations and request paths concurrently.
func EnsureAdSlots() error {
	now := common.GetTimestamp()
	for _, slotKey := range adSlotKeyOrder {
		slot := AdSlot{SlotKey: slotKey, UpdatedAt: now}
		if err := DB.Clauses(clause.OnConflict{DoNothing: true}).Create(&slot).Error; err != nil {
			return err
		}
	}
	return nil
}

// ExpireAdOrders lazily flips active orders whose expires_at has passed to
// expired and releases their slots. It is a no-op without an expired order.
func ExpireAdOrders() error {
	now := common.GetTimestamp()
	var count int64
	if err := DB.Model(&AdOrder{}).
		Where("status = ? AND expires_at <= ?", AdOrderStatusActive, now).
		Count(&count).Error; err != nil {
		return err
	}
	if count == 0 {
		return nil
	}
	return DB.Transaction(func(tx *gorm.DB) error {
		return expireAdOrdersTx(tx, now)
	})
}

// expireAdOrdersTx is the transactional expiry used at the start of every
// order-mutating transaction and by the read-side lazy expiry.
func expireAdOrdersTx(tx *gorm.DB, now int64) error {
	var expired []AdOrder
	if err := tx.Model(&AdOrder{}).
		Select("id", "slot_key").
		Where("status = ? AND expires_at <= ?", AdOrderStatusActive, now).
		Find(&expired).Error; err != nil {
		return err
	}
	for i := range expired {
		// Compare-and-swap on status: only the transaction that flips the order
		// releases its slot, so a racing expiry never frees another order's slot.
		result := tx.Model(&AdOrder{}).
			Where("id = ? AND status = ?", expired[i].Id, AdOrderStatusActive).
			Updates(map[string]any{"status": AdOrderStatusExpired, "updated_at": now})
		if result.Error != nil {
			return result.Error
		}
		if result.RowsAffected != 1 {
			continue
		}
		if err := tx.Model(&AdSlot{}).
			Where("slot_key = ? AND occupied_order_id = ?", expired[i].SlotKey, expired[i].Id).
			Updates(map[string]any{"occupied_order_id": 0, "updated_at": now}).Error; err != nil {
			return err
		}
	}
	return nil
}

// GetAdSlotOverview builds the six-slot overview for buyers (includeUser=false)
// or operators (includeUser=true). rentable comes from the current sidebar_ads
// option; only the lookup map is passed so this packages does not depend on
// the controller's sidebar_ads normalization.
func GetAdSlotOverview(rentable map[string]bool, includeUser bool) (*AdSlotOverview, error) {
	if err := ExpireAdOrders(); err != nil {
		return nil, err
	}
	sale := GetAdSlotSaleConfig()
	var current []AdOrder
	if err := DB.Where("slot_key IN ? AND status IN ?", adSlotKeyOrder, []string{AdOrderStatusActive, AdOrderStatusPendingReview}).
		Order("id ASC").
		Find(&current).Error; err != nil {
		return nil, err
	}
	activeBySlot := make(map[string]*AdOrder, len(current))
	pendingBySlot := make(map[string]*AdOrder, len(current))
	for i := range current {
		order := &current[i]
		switch order.Status {
		case AdOrderStatusActive:
			if _, exists := activeBySlot[order.SlotKey]; !exists {
				activeBySlot[order.SlotKey] = order
			}
		case AdOrderStatusPendingReview:
			if _, exists := pendingBySlot[order.SlotKey]; !exists {
				pendingBySlot[order.SlotKey] = order
			}
		}
	}
	usernames := make(map[int]string)
	if includeUser {
		ids := make([]int, 0, len(current))
		seen := make(map[int]bool, len(current))
		for i := range current {
			if !seen[current[i].UserId] {
				seen[current[i].UserId] = true
				ids = append(ids, current[i].UserId)
			}
		}
		if len(ids) > 0 {
			var rows []struct {
				Id       int
				Username string
			}
			if err := DB.Table("users").Select("id, username").Where("id IN ?", ids).Scan(&rows).Error; err != nil {
				return nil, err
			}
			for i := range rows {
				usernames[rows[i].Id] = rows[i].Username
			}
		}
	}
	slots := make([]AdSlotView, 0, len(adSlotKeyOrder))
	for _, slotKey := range adSlotKeyOrder {
		kind, _ := AdSlotKindForKey(slotKey)
		rentableSlot := rentable[slotKey]
		active := activeBySlot[slotKey]
		pending := pendingBySlot[slotKey]
		view := AdSlotView{
			SlotKey:          slotKey,
			Kind:             kind,
			Rentable:         rentableSlot,
			PricePerDayMicro: sale.PricePerDayMicro(kind),
		}
		switch {
		case !rentableSlot:
			view.Reason = "not_rentable"
		case active != nil:
			view.Reason = "occupied"
		case pending != nil:
			view.Reason = "pending"
		case !sale.Enabled:
			view.Reason = "sale_disabled"
		default:
			view.Available = true
		}
		if active != nil {
			summary := adSlotOrderSummary(active, includeUser, usernames)
			view.ActiveOrder = &summary
		}
		if pending != nil {
			summary := adSlotOrderSummary(pending, includeUser, usernames)
			view.PendingOrder = &summary
		}
		slots = append(slots, view)
	}
	return &AdSlotOverview{Sale: sale, Slots: slots}, nil
}

func adSlotOrderSummary(order *AdOrder, includeUser bool, usernames map[int]string) AdSlotOrderSummary {
	summary := AdSlotOrderSummary{
		Id:               order.Id,
		SlotKey:          order.SlotKey,
		Kind:             order.Kind,
		Status:           order.Status,
		Days:             order.Days,
		PricePerDayMicro: order.PricePerDayMicro,
		TotalMicro:       order.TotalMicro,
		StartsAt:         order.StartsAt,
		ExpiresAt:        order.ExpiresAt,
		CreatedAt:        order.CreatedAt,
	}
	if includeUser {
		summary.UserId = order.UserId
		summary.Username = usernames[order.UserId]
	}
	return summary
}

// checkAdSlotAvailable returns a user-facing conflict reason when the slot row
// currently holds a pending or active order. Stale terminal holders are ignored
// here and cleaned up under the claim transaction.
func checkAdSlotAvailable(slotKey string) error {
	var slot AdSlot
	if err := DB.Where("slot_key = ?", slotKey).First(&slot).Error; err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return nil
		}
		return err
	}
	if slot.OccupiedOrderId == 0 {
		return nil
	}
	var occupant AdOrder
	if err := DB.First(&occupant, slot.OccupiedOrderId).Error; err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return nil
		}
		return err
	}
	switch occupant.Status {
	case AdOrderStatusPendingReview:
		return ErrAdSlotPending
	case AdOrderStatusActive:
		return ErrAdSlotOccupied
	default:
		return nil
	}
}

// PurchaseAdOrder reserves the exact wallet amount and creates a pending_review
// order while claiming the slot. The wallet reservation happens first through
// TryReserveUserQuota; if the order transaction then fails (for example a
// concurrent request won the same slot), the reservation is refunded exactly
// once as compensation and the original error is returned.
func PurchaseAdOrder(userID int, slotKey string, days int, materials AdOrderMaterials) (*AdOrder, error) {
	kind, ok := AdSlotKindForKey(slotKey)
	if !ok {
		return nil, common.NewMessage("Invalid ad slot")
	}
	sale := GetAdSlotSaleConfig()
	if !sale.Enabled {
		return nil, ErrAdSlotSalesDisabled
	}
	if days < sale.MinDays || days > sale.MaxDays {
		return nil, common.NewMessage("days must be between {{min}} and {{max}}", map[string]any{"min": sale.MinDays, "max": sale.MaxDays})
	}
	pricePerDay := sale.PricePerDayMicro(kind)
	if pricePerDay <= 0 {
		return nil, ErrAdSlotSalesDisabled
	}
	totalMicro, err := AdSlotTotalMicro(pricePerDay, days)
	if err != nil {
		return nil, err
	}
	if err := ExpireAdOrders(); err != nil {
		return nil, err
	}
	// Cheap pre-check so an obviously occupied slot fails before charging.
	if err := checkAdSlotAvailable(slotKey); err != nil {
		return nil, err
	}
	reserved, err := TryReserveUserQuota(userID, int(totalMicro))
	if err != nil {
		common.SysError(common.LogText("failed to reserve user quota for ad order: user_id=%d slot_key=%s amount_micro=%d error=%s", userID, slotKey, totalMicro, err.Error()))
		return nil, fmt.Errorf("%w: %v", ErrAdOrderBalanceReserveFailed, err)
	}
	if !reserved {
		return nil, ErrAdOrderInsufficientBalance
	}

	now := common.GetTimestamp()
	var order AdOrder
	txErr := DB.Transaction(func(tx *gorm.DB) error {
		if err := expireAdOrdersTx(tx, now); err != nil {
			return err
		}
		if err := ensureAdSlotRowTx(tx, slotKey, now); err != nil {
			return err
		}
		var slot AdSlot
		if err := lockForUpdate(tx).Where("slot_key = ?", slotKey).First(&slot).Error; err != nil {
			return err
		}
		if slot.OccupiedOrderId != 0 {
			var occupant AdOrder
			// A locking read sees rows committed after this transaction's
			// snapshot (MySQL REPEATABLE READ would otherwise report the
			// occupant as missing and release a live slot).
			loadErr := lockForUpdate(tx).First(&occupant, slot.OccupiedOrderId).Error
			if loadErr == nil {
				switch occupant.Status {
				case AdOrderStatusPendingReview:
					return ErrAdSlotPending
				case AdOrderStatusActive:
					return ErrAdSlotOccupied
				}
			} else if !errors.Is(loadErr, gorm.ErrRecordNotFound) {
				return loadErr
			}
			// Stale holder reference (terminal or deleted order): release it so
			// the conditional claim below can take the slot.
			if err := tx.Model(&AdSlot{}).
				Where("slot_key = ? AND occupied_order_id = ?", slotKey, slot.OccupiedOrderId).
				Updates(map[string]any{"occupied_order_id": 0, "updated_at": now}).Error; err != nil {
				return err
			}
		}
		order = AdOrder{
			UserId:           userID,
			SlotKey:          slotKey,
			Kind:             kind,
			Days:             days,
			PricePerDayMicro: pricePerDay,
			TotalMicro:       totalMicro,
			Status:           AdOrderStatusPendingReview,
			ImageUrl:         materials.ImageUrl,
			TargetUrl:        materials.TargetUrl,
			Text:             materials.Text,
			CreatedAt:        now,
			UpdatedAt:        now,
		}
		if err := tx.Create(&order).Error; err != nil {
			return err
		}
		claim := tx.Model(&AdSlot{}).
			Where("slot_key = ? AND occupied_order_id = 0", slotKey).
			Updates(map[string]any{"occupied_order_id": order.Id, "updated_at": now})
		if claim.Error != nil {
			return claim.Error
		}
		if claim.RowsAffected != 1 {
			return ErrAdSlotUnavailable
		}
		return nil
	})
	if txErr != nil {
		// The order was not persisted (the transaction rolled back), so the
		// reserved wallet amount must be returned. This is the only refund for
		// this request; it is never retried to avoid double credits.
		if refundErr := IncreaseUserQuota(userID, int(totalMicro), false); refundErr != nil {
			common.SysError(common.LogText("failed to refund ad order reservation after failed creation: user_id=%d slot_key=%s amount_micro=%d order_error=%s refund_error=%s", userID, slotKey, totalMicro, txErr.Error(), refundErr.Error()))
			return nil, ErrAdOrderRefundFailed
		}
		return nil, txErr
	}
	return &order, nil
}

func ensureAdSlotRowTx(tx *gorm.DB, slotKey string, now int64) error {
	slot := AdSlot{SlotKey: slotKey, UpdatedAt: now}
	return tx.Clauses(clause.OnConflict{DoNothing: true}).Create(&slot).Error
}

// GetAdOrderForUser loads one order only when it belongs to userID; another
// user's order is reported as not found so ids cannot be enumerated.
func GetAdOrderForUser(orderID, userID int) (*AdOrder, error) {
	var order AdOrder
	if err := DB.First(&order, orderID).Error; err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return nil, ErrAdOrderNotFound
		}
		return nil, err
	}
	if order.UserId != userID {
		return nil, ErrAdOrderNotFound
	}
	return &order, nil
}

// UpdateAdOrderMaterials edits the creative of one pending_review order owned
// by userID. The controller validates the materials for the order's kind.
func UpdateAdOrderMaterials(orderID, userID int, materials AdOrderMaterials) (*AdOrder, error) {
	now := common.GetTimestamp()
	var updated AdOrder
	err := DB.Transaction(func(tx *gorm.DB) error {
		var order AdOrder
		if err := lockForUpdate(tx).First(&order, orderID).Error; err != nil {
			if errors.Is(err, gorm.ErrRecordNotFound) {
				return ErrAdOrderNotFound
			}
			return err
		}
		if order.UserId != userID {
			return ErrAdOrderNotFound
		}
		if order.Status != AdOrderStatusPendingReview {
			return ErrAdOrderNotPending
		}
		result := tx.Model(&AdOrder{}).
			Where("id = ? AND status = ?", orderID, AdOrderStatusPendingReview).
			Updates(map[string]any{
				"image_url":  materials.ImageUrl,
				"target_url": materials.TargetUrl,
				"text":       materials.Text,
				"updated_at": now,
			})
		if result.Error != nil {
			return result.Error
		}
		if result.RowsAffected != 1 {
			return ErrAdOrderNotPending
		}
		order.ImageUrl = materials.ImageUrl
		order.TargetUrl = materials.TargetUrl
		order.Text = materials.Text
		order.UpdatedAt = now
		updated = order
		return nil
	})
	if err != nil {
		return nil, err
	}
	return &updated, nil
}

// settlePendingAdOrder transitions one pending_review order to a terminal state
// that refunds the wallet, shared by buyer cancellation and operator rejection.
//
// Refund-once guarantee: the transaction locks the order, checks the expected
// status, and performs a compare-and-swap UPDATE ... WHERE status=pending_review.
// Only the transaction that wins the CAS releases the slot and credits the
// wallet; the credit runs inside the same transaction through
// creditTopUpQuota, so a failed credit rolls back the status change and slot
// release as well. Racing cancel/reject calls therefore cannot both refund.
func settlePendingAdOrder(orderID, ownerID int, targetStatus, rejectReason string, reviewerID int) (*AdOrder, error) {
	now := common.GetTimestamp()
	var settled AdOrder
	err := DB.Transaction(func(tx *gorm.DB) error {
		if err := expireAdOrdersTx(tx, now); err != nil {
			return err
		}
		var order AdOrder
		if err := lockForUpdate(tx).First(&order, orderID).Error; err != nil {
			if errors.Is(err, gorm.ErrRecordNotFound) {
				return ErrAdOrderNotFound
			}
			return err
		}
		if ownerID > 0 && order.UserId != ownerID {
			return ErrAdOrderNotFound
		}
		if order.Status != AdOrderStatusPendingReview {
			return ErrAdOrderNotPending
		}
		updates := map[string]any{
			"status":     targetStatus,
			"updated_at": now,
		}
		if targetStatus == AdOrderStatusRejected {
			updates["reject_reason"] = rejectReason
			updates["reviewed_by"] = reviewerID
			updates["reviewed_at"] = now
		}
		result := tx.Model(&AdOrder{}).
			Where("id = ? AND status = ?", orderID, AdOrderStatusPendingReview).
			Updates(updates)
		if result.Error != nil {
			return result.Error
		}
		if result.RowsAffected != 1 {
			return ErrAdOrderNotPending
		}
		if err := tx.Model(&AdSlot{}).
			Where("slot_key = ? AND occupied_order_id = ?", order.SlotKey, orderID).
			Updates(map[string]any{"occupied_order_id": 0, "updated_at": now}).Error; err != nil {
			return err
		}
		if order.TotalMicro <= 0 || order.TotalMicro > int64(common.MaxWalletQuota) {
			return fmt.Errorf("%w: invalid order amount %d", ErrAdOrderRefundFailed, order.TotalMicro)
		}
		if err := creditTopUpQuota(tx, order.UserId, int(order.TotalMicro), 0, nil); err != nil {
			common.SysError(common.LogText("failed to refund ad order in transaction: order_id=%d user_id=%d amount_micro=%d error=%s", orderID, order.UserId, order.TotalMicro, err.Error()))
			return fmt.Errorf("%w: %v", ErrAdOrderRefundFailed, err)
		}
		order.Status = targetStatus
		order.UpdatedAt = now
		if targetStatus == AdOrderStatusRejected {
			order.RejectReason = rejectReason
			order.ReviewedBy = reviewerID
			order.ReviewedAt = now
		}
		settled = order
		return nil
	})
	if err != nil {
		return nil, err
	}
	// The database credit committed above; mirror it into the Redis quota cache
	// on a best-effort basis (the DB remains authoritative).
	syncCreditUserQuotaCache(settled.UserId, int(settled.TotalMicro), common.LogText("ad order refund"))
	return &settled, nil
}

// CancelAdOrder cancels one pending_review order owned by userID and refunds
// its full total exactly once. Active orders cannot be cancelled.
func CancelAdOrder(orderID, userID int) (*AdOrder, error) {
	return settlePendingAdOrder(orderID, userID, AdOrderStatusCancelled, "", 0)
}

// RejectAdOrder rejects one pending_review order as an operator and refunds its
// full total exactly once.
func RejectAdOrder(orderID, operatorID int, reason string) (*AdOrder, error) {
	return settlePendingAdOrder(orderID, 0, AdOrderStatusRejected, reason, operatorID)
}

// AdOrderOptionMerge computes the new stored value of the sidebar ads option
// for an order being approved. It runs inside the approval transaction while
// the option row is locked, so concurrent approvals of different slots cannot
// overwrite each other.
type AdOrderOptionMerge func(currentValue string, order *AdOrder) (string, error)

// ApproveAdOrder activates one pending_review order, publishes its creative to
// the sidebar ads option named optionKey and locks the option update into the
// same transaction as the status change. The option row is created and locked
// first; merge then transforms the current stored JSON (preserving other slots
// and rentable) and the result is written before commit. OptionMap is synced
// after commit.
func ApproveAdOrder(orderID, operatorID int, optionKey string, merge AdOrderOptionMerge) (*AdOrder, error) {
	now := common.GetTimestamp()
	var approved AdOrder
	var optionValue string
	err := DB.Transaction(func(tx *gorm.DB) error {
		if err := expireAdOrdersTx(tx, now); err != nil {
			return err
		}
		var order AdOrder
		if err := lockForUpdate(tx).First(&order, orderID).Error; err != nil {
			if errors.Is(err, gorm.ErrRecordNotFound) {
				return ErrAdOrderNotFound
			}
			return err
		}
		if order.Status != AdOrderStatusPendingReview {
			return ErrAdOrderNotPending
		}
		var slot AdSlot
		if err := lockForUpdate(tx).Where("slot_key = ?", order.SlotKey).First(&slot).Error; err != nil {
			if errors.Is(err, gorm.ErrRecordNotFound) {
				return ErrAdSlotNotHeld
			}
			return err
		}
		if slot.OccupiedOrderId != orderID {
			return ErrAdSlotNotHeld
		}
		expiresAt := now + int64(order.Days)*adSlotSecondsPerDay
		result := tx.Model(&AdOrder{}).
			Where("id = ? AND status = ?", orderID, AdOrderStatusPendingReview).
			Updates(map[string]any{
				"status":        AdOrderStatusActive,
				"starts_at":     now,
				"expires_at":    expiresAt,
				"reviewed_by":   operatorID,
				"reviewed_at":   now,
				"reject_reason": "",
				"updated_at":    now,
			})
		if result.Error != nil {
			return result.Error
		}
		if result.RowsAffected != 1 {
			return ErrAdOrderNotPending
		}
		order.Status = AdOrderStatusActive
		order.StartsAt = now
		order.ExpiresAt = expiresAt
		order.ReviewedBy = operatorID
		order.ReviewedAt = now
		order.RejectReason = ""
		order.UpdatedAt = now

		// Ensure the option row exists, then lock it so the read-merge-write is
		// serialized across concurrent approvals and operator edits.
		if err := tx.Clauses(clause.OnConflict{DoNothing: true}).
			Create(&Option{Key: optionKey, Value: ""}).Error; err != nil {
			return err
		}
		var option Option
		if err := lockForUpdate(tx).Where(&Option{Key: optionKey}).First(&option).Error; err != nil {
			return err
		}
		merged, err := merge(option.Value, &order)
		if err != nil {
			return err
		}
		if err := tx.Model(&Option{}).Where(&Option{Key: optionKey}).Update("value", merged).Error; err != nil {
			return err
		}
		optionValue = merged
		approved = order
		return nil
	})
	if err != nil {
		return nil, err
	}
	if err := updateOptionMap(optionKey, optionValue); err != nil {
		common.SysError(common.LogText("failed to sync approved ad order into option map: key=%s order_id=%d error=%s", optionKey, orderID, err.Error()))
	}
	return &approved, nil
}

// adOrderListQuery builds the shared filtered order query for buyer and
// operator listings.
func adOrderListQuery(status string) *gorm.DB {
	query := DB.Model(&AdOrder{})
	if status != "" {
		query = query.Where("status = ?", status)
	}
	return query
}

func adOrderPageStart(pageInfo *common.PageInfo, total int64) (int, bool) {
	start := pageInfo.GetStartIdx()
	if total == 0 || pageInfo.GetPageSize() <= 0 || start < 0 || start >= int(total) {
		return 0, false
	}
	return start, true
}

// ListAdOrdersByUser returns one page of a buyer's own orders, newest first.
func ListAdOrdersByUser(userID int, status string, pageInfo *common.PageInfo) ([]AdOrder, int64, error) {
	orders := make([]AdOrder, 0)
	var total int64
	if err := adOrderListQuery(status).Where("user_id = ?", userID).Count(&total).Error; err != nil {
		return nil, 0, err
	}
	start, ok := adOrderPageStart(pageInfo, total)
	if !ok {
		return orders, total, nil
	}
	if err := adOrderListQuery(status).Where("user_id = ?", userID).
		Order("created_at DESC, id DESC").
		Limit(pageInfo.GetPageSize()).
		Offset(start).
		Find(&orders).Error; err != nil {
		return nil, 0, err
	}
	return orders, total, nil
}

// ListAdOrdersAdmin returns one page of all orders with owner usernames,
// newest first.
func ListAdOrdersAdmin(status string, pageInfo *common.PageInfo) ([]AdOrderAdminView, int64, error) {
	views := make([]AdOrderAdminView, 0)
	var total int64
	if err := adOrderListQuery(status).Count(&total).Error; err != nil {
		return nil, 0, err
	}
	start, ok := adOrderPageStart(pageInfo, total)
	if !ok {
		return views, total, nil
	}
	orders := make([]AdOrder, 0)
	if err := adOrderListQuery(status).
		Order("created_at DESC, id DESC").
		Limit(pageInfo.GetPageSize()).
		Offset(start).
		Find(&orders).Error; err != nil {
		return nil, 0, err
	}
	ids := make([]int, 0, len(orders))
	seen := make(map[int]bool, len(orders))
	for i := range orders {
		if !seen[orders[i].UserId] {
			seen[orders[i].UserId] = true
			ids = append(ids, orders[i].UserId)
		}
	}
	usernames := make(map[int]string, len(ids))
	if len(ids) > 0 {
		var rows []struct {
			Id       int
			Username string
		}
		if err := DB.Table("users").Select("id, username").Where("id IN ?", ids).Scan(&rows).Error; err != nil {
			return nil, 0, err
		}
		for i := range rows {
			usernames[rows[i].Id] = rows[i].Username
		}
	}
	for i := range orders {
		views = append(views, AdOrderAdminView{AdOrder: orders[i], Username: usernames[orders[i].UserId]})
	}
	return views, total, nil
}

// RecordAdOrderMetrics atomically adds one report's impressions and clicks to
// the metrics row of the caller's active order and returns the cumulative row.
// Other users' orders are not found; non-active orders are rejected.
func RecordAdOrderMetrics(userID, orderID int, impressions, clicks int64) (*AdOrderMetric, error) {
	if impressions < 0 || clicks < 0 {
		return nil, common.NewMessage("Metrics increments must not be negative")
	}
	if impressions > AdSlotMetricMaxIncrement || clicks > AdSlotMetricMaxIncrement {
		return nil, common.NewMessage("Metrics increments must not exceed {{max}}", map[string]any{"max": AdSlotMetricMaxIncrement})
	}
	if impressions == 0 && clicks == 0 {
		return nil, common.NewMessage("impressions and clicks cannot both be zero")
	}
	now := common.GetTimestamp()
	var metric AdOrderMetric
	err := DB.Transaction(func(tx *gorm.DB) error {
		if err := expireAdOrdersTx(tx, now); err != nil {
			return err
		}
		var order AdOrder
		// Locking read: an approval committed after this transaction's snapshot
		// must be visible to an immediate metrics report.
		if err := lockForUpdate(tx).First(&order, orderID).Error; err != nil {
			if errors.Is(err, gorm.ErrRecordNotFound) {
				return ErrAdOrderNotFound
			}
			return err
		}
		if order.UserId != userID {
			return ErrAdOrderNotFound
		}
		if order.Status != AdOrderStatusActive {
			return ErrAdOrderNotActive
		}
		// Upsert the row first (unique order_id) so concurrent reports only
		// contend on the increment UPDATE.
		if err := tx.Clauses(clause.OnConflict{DoNothing: true}).
			Create(&AdOrderMetric{OrderId: orderID, UpdatedAt: now}).Error; err != nil {
			return err
		}
		result := tx.Model(&AdOrderMetric{}).Where("order_id = ?", orderID).Updates(map[string]any{
			"impressions": gorm.Expr("impressions + ?", impressions),
			"clicks":      gorm.Expr("clicks + ?", clicks),
			"updated_at":  now,
		})
		if result.Error != nil {
			return result.Error
		}
		if result.RowsAffected != 1 {
			return fmt.Errorf("ad order metric row missing for order %d", orderID)
		}
		return tx.Where("order_id = ?", orderID).First(&metric).Error
	})
	if err != nil {
		return nil, err
	}
	return &metric, nil
}

// GetAdSlotAdminStats aggregates the operator status window. It lazily expires
// stale active orders first so current active/pending counts are accurate.
func GetAdSlotAdminStats(days int) (*AdSlotAdminStats, error) {
	if days < 1 || days > AdSlotStatsMaxDays {
		return nil, common.NewMessage("days must be between 1 and {{max}}", map[string]any{"max": AdSlotStatsMaxDays})
	}
	if err := ExpireAdOrders(); err != nil {
		return nil, err
	}
	now := common.GetTimestamp()
	windowStart := now - int64(days)*adSlotSecondsPerDay
	stats := &AdSlotAdminStats{
		Days:        days,
		WindowStart: windowStart,
		WindowEnd:   now,
	}
	if err := DB.Model(&AdOrder{}).Where("created_at >= ?", windowStart).Count(&stats.NewOrders).Error; err != nil {
		return nil, err
	}
	if err := DB.Model(&AdOrder{}).Where("status = ?", AdOrderStatusActive).Count(&stats.ActiveOrders).Error; err != nil {
		return nil, err
	}
	if err := DB.Model(&AdOrder{}).Where("status = ?", AdOrderStatusPendingReview).Count(&stats.PendingOrders).Error; err != nil {
		return nil, err
	}
	var income int64
	if err := DB.Model(&AdOrder{}).
		Where("created_at >= ? AND status IN ?", windowStart, []string{AdOrderStatusActive, AdOrderStatusExpired}).
		Select("COALESCE(SUM(total_micro), 0)").
		Scan(&income).Error; err != nil {
		return nil, err
	}
	stats.IncomeTotalMicro = income
	var metricSums struct {
		Impressions int64
		Clicks      int64
	}
	if err := DB.Table("mp_ad_order_metrics AS m").
		Joins("JOIN mp_ad_orders AS o ON o.id = m.order_id").
		Where("o.created_at >= ?", windowStart).
		Select("COALESCE(SUM(m.impressions), 0) AS impressions, COALESCE(SUM(m.clicks), 0) AS clicks").
		Scan(&metricSums).Error; err != nil {
		return nil, err
	}
	stats.Impressions = metricSums.Impressions
	stats.Clicks = metricSums.Clicks
	return stats, nil
}
