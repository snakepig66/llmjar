package model

import (
	"errors"
	"fmt"
	"math/big"
	"strings"
	"time"

	"github.com/google/uuid"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"github.com/QuantumNous/new-api/common"
)

// SC (sharer credits) is the in-site credit currency used by the SC shop and
// the review reward. It is deliberately independent from the wallet quota:
// SC is never converted to money and never touches users.quota. Every balance,
// stock and ledger change runs in one database transaction and uses
// conditional UPDATE statements (balance >= amount, balance <= max - amount,
// stock >= quantity) so concurrent purchases, refunds and rewards cannot
// overdraw, oversell or double-credit on SQLite, MySQL and PostgreSQL.
//
// Idempotency: every ledger row carries a non-empty Ref and the unique index
// (user_id, reason, ref) is the final guard for rewards and refunds
// ("review:<id>", "order:<id>"). Admin adjustments use a random
// "admin:<uuid>" ref, so each call is its own ledger row.

const (
	// SCMaxBalance bounds a single account balance and any cash-equivalent SC
	// amount; it is far above the largest legal order total
	// (SCShopMaxPriceSC * SCShopMaxQuantity).
	SCMaxBalance int64 = 1_000_000_000_000_000

	// SCShopMaxQuantity is the largest quantity allowed in one SC shop order.
	SCShopMaxQuantity = 100
	// SCShopStockUnlimited is the stock value meaning unlimited supply; 0 means
	// sold out and any positive value is the remaining finite stock.
	SCShopStockUnlimited = -1
	// SCShopMaxStock bounds a finite stock value.
	SCShopMaxStock = 1_000_000_000
	// SCShopMaxPriceSC bounds one unit price.
	SCShopMaxPriceSC int64 = 1_000_000_000_000
	// SCShopMaxSortOrder bounds the display sort order.
	SCShopMaxSortOrder = 1_000_000
	// SCShopMaxNameRunes bounds the item name column (varchar(100)).
	SCShopMaxNameRunes = 100
	// SCShopMaxDescriptionRunes bounds the description column (varchar(500)).
	SCShopMaxDescriptionRunes = 500
	// SCShopMaxImageURLRunes bounds the image URL column (varchar(500)).
	SCShopMaxImageURLRunes = 500
	// SCNoteMaxRunes bounds a ledger/order note (varchar(500)).
	SCNoteMaxRunes = 500

	// SCReviewRewardMax bounds the per-review reward configured by an operator.
	SCReviewRewardMax int64 = 1_000_000
	// SCDailyReviewsPerChannelMax bounds the daily per-channel reward count.
	SCDailyReviewsPerChannelMax = 1_000_000

	// SCReasonReviewReward marks a review reward credit.
	SCReasonReviewReward = "review_reward"
	// SCReasonAdminAdjust marks a manual operator adjustment.
	SCReasonAdminAdjust = "admin_adjust"
	// SCReasonShopPurchase marks a shop order debit.
	SCReasonShopPurchase = "shop_purchase"
	// SCReasonShopRefund marks a cancelled order refund.
	SCReasonShopRefund = "shop_refund"
	// SCReasonVanityPurchase marks a vanity number purchase debit.
	SCReasonVanityPurchase = "vanity_purchase"
	// SCReasonWindowRenew marks a free-window renewal debit.
	SCReasonWindowRenew = "window_renew"
	// SCReasonReviewRemove marks an SC debit for a seller removing a bad review.
	SCReasonReviewRemove = "review_remove"

	// SCOrderStatusPending is a paid order waiting for operator fulfilment.
	SCOrderStatusPending = "pending"
	// SCOrderStatusFulfilled is an order an operator delivered.
	SCOrderStatusFulfilled = "fulfilled"
	// SCOrderStatusCancelled is a refunded order.
	SCOrderStatusCancelled = "cancelled"

	// ReviewRewardConfigOptionKey stores the JSON review reward configuration.
	ReviewRewardConfigOptionKey = "growth.review_config"

	// ChannelReviewConfigOptionKey stores the JSON channel review removal
	// configuration (SC cost and bad-review rating threshold).
	ChannelReviewConfigOptionKey = "channel_review.config"
	// ChannelReviewMaxRemoveBadCost bounds the SC cost of removing one review.
	ChannelReviewMaxRemoveBadCost int64 = 1_000_000_000_000
	// ChannelReviewDefaultBadRatingThreshold is the default highest rating
	// (inclusive) that counts as a bad review: 1..3 stars are bad, 4..5 are good.
	ChannelReviewDefaultBadRatingThreshold = 3
	// ChannelReviewMaxBadRatingThreshold is the highest rating value (5 stars).
	ChannelReviewMaxBadRatingThreshold = 5
)

var (
	ErrSCUserNotFound         = errors.New("sc user not found")
	ErrSCItemNotFound         = errors.New("sc shop item not found")
	ErrSCItemUnavailable      = errors.New("sc shop item is not available")
	ErrSCItemHasPendingOrders = errors.New("sc shop item has pending orders")
	ErrSCInsufficientBalance  = errors.New("insufficient sc balance")
	ErrSCInsufficientStock    = errors.New("insufficient sc shop stock")
	ErrSCBalanceLimitExceeded = errors.New("sc balance limit exceeded")
	ErrSCOrderNotFound        = errors.New("sc shop order not found")
	ErrSCOrderNotPending      = errors.New("sc shop order is not pending")
	ErrSCRefundAlreadyApplied = errors.New("sc refund already applied")
	// ErrSCReviewRemovalAlreadyApplied means the (user_id, reason="review_remove",
	// ref="review:<id>") ledger row already exists, so this removal must not
	// debit again.
	ErrSCReviewRemovalAlreadyApplied = errors.New("sc review removal already applied")
)

// SCAccount is the SC balance of one user. UserId is the primary key, so a
// user has at most one account row; missing rows read as balance 0 and are
// created lazily on the first mutation.
type SCAccount struct {
	UserId    int64 `json:"user_id" gorm:"primaryKey;autoIncrement:false;not null"`
	Balance   int64 `json:"balance" gorm:"bigint;not null"`
	UpdatedAt int64 `json:"updated_at" gorm:"bigint;not null"`
}

func (SCAccount) TableName() string { return "mp_sc_accounts" }

// SCLedger is one immutable SC balance movement. Delta is positive for credits
// and negative for debits; Ref is always non-empty and (user_id, reason, ref)
// is unique so retried rewards/refunds cannot double-credit.
type SCLedger struct {
	Id        int64  `json:"id" gorm:"primaryKey;autoIncrement"`
	UserId    int64  `json:"-" gorm:"not null;index:idx_sc_ledger_user_created,priority:1;uniqueIndex:uk_sc_ledger_user_reason_ref,priority:1"`
	Delta     int64  `json:"delta" gorm:"bigint;not null"`
	Reason    string `json:"reason" gorm:"type:varchar(32);not null;uniqueIndex:uk_sc_ledger_user_reason_ref,priority:2"`
	Ref       string `json:"ref" gorm:"type:varchar(128);not null;index:idx_sc_ledger_ref;uniqueIndex:uk_sc_ledger_user_reason_ref,priority:3"`
	Note      string `json:"note" gorm:"type:varchar(500);not null"`
	CreatedAt int64  `json:"created_at" gorm:"bigint;not null;index:idx_sc_ledger_user_created,priority:2"`
}

func (SCLedger) TableName() string { return "mp_sc_ledger" }

// SCShopItem is one product of the SC shop. Stock is -1 for unlimited supply,
// 0 for sold out and positive otherwise. Enabled is written explicitly on every
// row (no database default).
type SCShopItem struct {
	Id          int64  `json:"id" gorm:"primaryKey;autoIncrement"`
	Name        string `json:"name" gorm:"type:varchar(100);not null"`
	Description string `json:"description" gorm:"type:varchar(500);not null"`
	PriceSC     int64  `json:"price_sc" gorm:"bigint;not null"`
	Stock       int    `json:"stock" gorm:"not null"`
	Enabled     bool   `json:"enabled" gorm:"not null"`
	SortOrder   int    `json:"sort_order" gorm:"not null"`
	ImageUrl    string `json:"image_url" gorm:"type:varchar(500);not null"`
	// MedalCode binds the item to a configured medal: fulfilling an order for
	// it grants that medal to the buyer permanently (mp_owned_medals). Empty
	// means the item is a plain physical/digital good with no badge.
	MedalCode string `json:"medal_code" gorm:"type:varchar(32);not null"`
	CreatedAt int64  `json:"created_at" gorm:"bigint;not null"`
	UpdatedAt int64  `json:"updated_at" gorm:"bigint;not null"`
}

func (SCShopItem) TableName() string { return "mp_sc_shop_items" }

// SCOrder is one SC shop purchase. The item name and unit price are snapshotted
// so a later item edit or deletion never rewrites history.
type SCOrder struct {
	Id               int64  `json:"id" gorm:"primaryKey;autoIncrement"`
	UserId           int64  `json:"user_id" gorm:"not null;index:idx_sc_orders_user_status,priority:1"`
	ItemId           int64  `json:"item_id" gorm:"not null;index:idx_sc_orders_item"`
	ItemNameSnapshot string `json:"item_name_snapshot" gorm:"type:varchar(100);not null"`
	Quantity         int    `json:"quantity" gorm:"not null"`
	UnitPriceSC      int64  `json:"unit_price_sc" gorm:"bigint;not null"`
	TotalSC          int64  `json:"total_sc" gorm:"bigint;not null"`
	Status           string `json:"status" gorm:"type:varchar(16);not null;index:idx_sc_orders_user_status,priority:2;index:idx_sc_orders_status_created,priority:1"`
	Note             string `json:"note" gorm:"type:varchar(500);not null"`
	CreatedAt        int64  `json:"created_at" gorm:"bigint;not null;index:idx_sc_orders_status_created,priority:2"`
	UpdatedAt        int64  `json:"updated_at" gorm:"bigint;not null"`
	FulfilledBy      int64  `json:"fulfilled_by" gorm:"bigint;not null"`
	FulfilledAt      int64  `json:"fulfilled_at" gorm:"bigint;not null"`
}

func (SCOrder) TableName() string { return "mp_sc_orders" }

// SCOrderAdminView is one operator order row with the buyer's username.
type SCOrderAdminView struct {
	SCOrder
	Username string `json:"username"`
}

// SCShopItemUpdate is the partial update payload for an admin item edit. A nil
// field keeps the stored value.
type SCShopItemUpdate struct {
	Name        *string
	Description *string
	PriceSC     *int64
	Stock       *int
	Enabled     *bool
	SortOrder   *int
	ImageUrl    *string
	MedalCode   *string
}

// ReviewRewardConfig is stored at growth.review_config. Both values default to
// 0, which disables review rewards. DailyReviewsPerChannel caps how many
// rewarded reviews one buyer can collect per day for one seller channel
// (listing.seller_id); a single listing is a special case of that channel.
type ReviewRewardConfig struct {
	DailyReviewsPerChannel int   `json:"daily_reviews_per_channel"`
	SCReviewReward         int64 `json:"sc_review_reward"`
}

// ChannelReviewConfig is stored at channel_review.config and controls the
// "remove a bad review with SC" feature. SCRemoveBadCost is the SC cost of one
// removal (0 disables the feature); BadRatingThreshold is the highest rating
// (inclusive) still treated as a bad review. Both default to 0 / 3.
type ChannelReviewConfig struct {
	SCRemoveBadCost    int64 `json:"sc_remove_bad_cost"`
	BadRatingThreshold int   `json:"bad_rating_threshold"`
}

// SCAdjustResult is returned to the operator after a manual SC adjustment.
type SCAdjustResult struct {
	UserId   int64  `json:"user_id"`
	Username string `json:"-"`
	Balance  int64  `json:"balance"`
	Delta    int64  `json:"delta"`
	Ref      string `json:"ref"`
}

var scOrderStatuses = map[string]struct{}{
	SCOrderStatusPending:   {},
	SCOrderStatusFulfilled: {},
	SCOrderStatusCancelled: {},
}

// IsValidSCOrderStatus reports whether status is a known SC order state.
func IsValidSCOrderStatus(status string) bool {
	_, ok := scOrderStatuses[status]
	return ok
}

// scPageStart converts a page query into a row offset, reporting false when
// the page lies past the result set.
func scPageStart(pageInfo *common.PageInfo, total int64) (int, bool) {
	start := pageInfo.GetStartIdx()
	if total == 0 || pageInfo.GetPageSize() <= 0 || start < 0 || start >= int(total) {
		return 0, false
	}
	return start, true
}

// lockSCAccountForUpdateTx ensures the caller's account row exists and locks it
// for the rest of the transaction. Serializing every SC mutation of one user on
// this row makes the daily reward count and the ledger-first idempotency checks
// reliable on MySQL/PostgreSQL; SQLite serializes writers through its own
// transaction lock.
func lockSCAccountForUpdateTx(tx *gorm.DB, userID, now int64) (SCAccount, error) {
	account := SCAccount{UserId: userID, UpdatedAt: now}
	if err := tx.Clauses(clause.OnConflict{DoNothing: true}).Create(&account).Error; err != nil {
		return SCAccount{}, err
	}
	var locked SCAccount
	if err := lockForUpdate(tx).Where("user_id = ?", userID).First(&locked).Error; err != nil {
		return SCAccount{}, err
	}
	return locked, nil
}

// scBalanceTx reads the committed-in-transaction balance of a locked account.
func scBalanceTx(tx *gorm.DB, userID int64) (int64, error) {
	var balance int64
	err := tx.Model(&SCAccount{}).Where("user_id = ?", userID).Pluck("balance", &balance).Error
	return balance, err
}

// creditSCAccountTx atomically adds amount to a locked account, refusing to
// cross SCMaxBalance. The caller must hold the account lock.
func creditSCAccountTx(tx *gorm.DB, userID, amount, now int64) error {
	if amount <= 0 || amount > SCMaxBalance {
		return ErrSCBalanceLimitExceeded
	}
	result := tx.Model(&SCAccount{}).
		Where("user_id = ? AND balance <= ?", userID, SCMaxBalance-amount).
		Updates(map[string]any{"balance": gorm.Expr("balance + ?", amount), "updated_at": now})
	if result.Error != nil {
		return result.Error
	}
	if result.RowsAffected != 1 {
		return ErrSCBalanceLimitExceeded
	}
	return nil
}

// debitSCAccountTx atomically subtracts amount from a locked account only when
// the balance covers it; it can never make the balance negative.
func debitSCAccountTx(tx *gorm.DB, userID, amount, now int64) error {
	if amount <= 0 || amount > SCMaxBalance {
		return ErrSCInsufficientBalance
	}
	result := tx.Model(&SCAccount{}).
		Where("user_id = ? AND balance >= ?", userID, amount).
		Updates(map[string]any{"balance": gorm.Expr("balance - ?", amount), "updated_at": now})
	if result.Error != nil {
		return result.Error
	}
	if result.RowsAffected != 1 {
		return ErrSCInsufficientBalance
	}
	return nil
}

// GetSCAccount returns the caller's SC balance; a user without an account row
// reads as balance 0.
func GetSCAccount(userID int64) (SCAccount, error) {
	account := SCAccount{UserId: userID}
	err := DB.Where("user_id = ?", userID).Take(&account).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return SCAccount{UserId: userID}, nil
	}
	if err != nil {
		return SCAccount{}, err
	}
	return account, nil
}

// CountSCLedger returns the number of ledger rows owned by userID.
func CountSCLedger(userID int64) (int64, error) {
	var count int64
	if err := DB.Model(&SCLedger{}).Where("user_id = ?", userID).Count(&count).Error; err != nil {
		return 0, err
	}
	return count, nil
}

// ListSCLedger returns one page of a user's SC ledger, newest first.
func ListSCLedger(userID int64, pageInfo *common.PageInfo) ([]SCLedger, int64, error) {
	rows := make([]SCLedger, 0)
	var total int64
	if err := DB.Model(&SCLedger{}).Where("user_id = ?", userID).Count(&total).Error; err != nil {
		return nil, 0, err
	}
	start, ok := scPageStart(pageInfo, total)
	if !ok {
		return rows, total, nil
	}
	if err := DB.Where("user_id = ?", userID).
		Order("created_at DESC, id DESC").
		Limit(pageInfo.GetPageSize()).
		Offset(start).
		Find(&rows).Error; err != nil {
		return nil, 0, err
	}
	return rows, total, nil
}

// AdjustSC applies one manual operator adjustment: positive delta credits,
// negative delta debits and may never make the balance negative. The ledger row
// and the balance change commit or roll back together; a random admin ref keeps
// every adjustment as its own auditable ledger row.
func AdjustSC(userID, delta int64, note string) (*SCAdjustResult, error) {
	if userID <= 0 || delta == 0 || delta > SCMaxBalance || delta < -SCMaxBalance {
		return nil, common.NewMessage("Invalid SC adjustment")
	}
	var user User
	if err := DB.Select("id", "username").Where("id = ?", userID).Take(&user).Error; err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return nil, ErrSCUserNotFound
		}
		return nil, err
	}
	now := common.GetTimestamp()
	ref := "admin:" + uuid.NewString()
	result := &SCAdjustResult{UserId: userID, Username: user.Username, Delta: delta, Ref: ref}
	err := DB.Transaction(func(tx *gorm.DB) error {
		if _, err := lockSCAccountForUpdateTx(tx, userID, now); err != nil {
			return err
		}
		ledger := SCLedger{UserId: userID, Delta: delta, Reason: SCReasonAdminAdjust, Ref: ref, Note: note, CreatedAt: now}
		if err := tx.Create(&ledger).Error; err != nil {
			return err
		}
		var updateErr error
		if delta > 0 {
			updateErr = creditSCAccountTx(tx, userID, delta, now)
		} else {
			updateErr = debitSCAccountTx(tx, userID, -delta, now)
		}
		if updateErr != nil {
			return updateErr
		}
		balance, err := scBalanceTx(tx, userID)
		if err != nil {
			return err
		}
		result.Balance = balance
		return nil
	})
	if err != nil {
		return nil, err
	}
	return result, nil
}

// GetReviewRewardConfig reads growth.review_config from the in-memory option
// map. Missing or malformed values fall back to the disabled 0/0 defaults.
func GetReviewRewardConfig() ReviewRewardConfig {
	common.OptionMapRWMutex.RLock()
	raw := common.OptionMap[ReviewRewardConfigOptionKey]
	common.OptionMapRWMutex.RUnlock()
	return parseReviewRewardConfig(raw)
}

func parseReviewRewardConfig(raw string) ReviewRewardConfig {
	config := ReviewRewardConfig{}
	if strings.TrimSpace(raw) == "" {
		return config
	}
	if err := common.UnmarshalJsonStr(raw, &config); err != nil {
		return ReviewRewardConfig{}
	}
	if config.DailyReviewsPerChannel < 0 {
		config.DailyReviewsPerChannel = 0
	}
	if config.DailyReviewsPerChannel > SCDailyReviewsPerChannelMax {
		config.DailyReviewsPerChannel = SCDailyReviewsPerChannelMax
	}
	if config.SCReviewReward < 0 {
		config.SCReviewReward = 0
	}
	if config.SCReviewReward > SCReviewRewardMax {
		config.SCReviewReward = SCReviewRewardMax
	}
	return config
}

// ValidateReviewRewardConfig enforces the strict write-side contract of the
// operator review reward configuration.
func ValidateReviewRewardConfig(config ReviewRewardConfig) (ReviewRewardConfig, error) {
	if config.DailyReviewsPerChannel < 0 {
		return ReviewRewardConfig{}, common.NewMessage("daily_reviews_per_channel must not be negative")
	}
	if config.DailyReviewsPerChannel > SCDailyReviewsPerChannelMax {
		return ReviewRewardConfig{}, common.NewMessage("daily_reviews_per_channel must not exceed {{max}}", map[string]any{"max": SCDailyReviewsPerChannelMax})
	}
	if config.SCReviewReward < 0 {
		return ReviewRewardConfig{}, common.NewMessage("sc_review_reward must not be negative")
	}
	if config.SCReviewReward > SCReviewRewardMax {
		return ReviewRewardConfig{}, common.NewMessage("sc_review_reward must not exceed {{max}}", map[string]any{"max": SCReviewRewardMax})
	}
	return config, nil
}

// SaveReviewRewardConfig validates and persists the review reward config
// through the shared option path so the database and OptionMap stay in sync.
func SaveReviewRewardConfig(config ReviewRewardConfig) (ReviewRewardConfig, error) {
	validated, err := ValidateReviewRewardConfig(config)
	if err != nil {
		return ReviewRewardConfig{}, err
	}
	encoded, err := common.Marshal(validated)
	if err != nil {
		return ReviewRewardConfig{}, common.NewMessage("Failed to save review reward config")
	}
	if err := UpdateOption(ReviewRewardConfigOptionKey, string(encoded)); err != nil {
		var message *common.Message
		if errors.As(err, &message) {
			return ReviewRewardConfig{}, message
		}
		common.SysError(common.LogText("failed to save review reward config: %s", err.Error()))
		return ReviewRewardConfig{}, common.NewMessage("Failed to save review reward config")
	}
	return validated, nil
}

// GetChannelReviewConfig reads channel_review.config from the in-memory option
// map. A missing or malformed value falls back to the disabled defaults
// (cost 0, threshold 3 stars) so the feature never runs on a corrupt config.
func GetChannelReviewConfig() ChannelReviewConfig {
	common.OptionMapRWMutex.RLock()
	raw := common.OptionMap[ChannelReviewConfigOptionKey]
	common.OptionMapRWMutex.RUnlock()
	return parseChannelReviewConfig(raw)
}

func parseChannelReviewConfig(raw string) ChannelReviewConfig {
	config := ChannelReviewConfig{BadRatingThreshold: ChannelReviewDefaultBadRatingThreshold}
	if strings.TrimSpace(raw) == "" {
		return config
	}
	// Pointer fields distinguish an absent threshold (default 3) from an
	// explicit 0, which is a valid operator setting meaning "no rating is bad".
	var stored struct {
		SCRemoveBadCost    *int64 `json:"sc_remove_bad_cost"`
		BadRatingThreshold *int   `json:"bad_rating_threshold"`
	}
	if err := common.UnmarshalJsonStr(raw, &stored); err != nil {
		return ChannelReviewConfig{BadRatingThreshold: ChannelReviewDefaultBadRatingThreshold}
	}
	if stored.SCRemoveBadCost != nil {
		config.SCRemoveBadCost = *stored.SCRemoveBadCost
	}
	if stored.BadRatingThreshold != nil {
		config.BadRatingThreshold = *stored.BadRatingThreshold
	}
	if config.SCRemoveBadCost < 0 {
		config.SCRemoveBadCost = 0
	}
	if config.SCRemoveBadCost > ChannelReviewMaxRemoveBadCost {
		config.SCRemoveBadCost = ChannelReviewMaxRemoveBadCost
	}
	if config.BadRatingThreshold < 0 || config.BadRatingThreshold > ChannelReviewMaxBadRatingThreshold {
		config.BadRatingThreshold = ChannelReviewDefaultBadRatingThreshold
	}
	return config
}

// ValidateChannelReviewConfig enforces the strict write-side contract of the
// operator channel review removal configuration.
func ValidateChannelReviewConfig(config ChannelReviewConfig) (ChannelReviewConfig, error) {
	if config.SCRemoveBadCost < 0 {
		return ChannelReviewConfig{}, common.NewMessage("sc_remove_bad_cost must not be negative")
	}
	if config.SCRemoveBadCost > ChannelReviewMaxRemoveBadCost {
		return ChannelReviewConfig{}, common.NewMessage("sc_remove_bad_cost must not exceed {{max}}", map[string]any{"max": ChannelReviewMaxRemoveBadCost})
	}
	if config.BadRatingThreshold < 0 {
		return ChannelReviewConfig{}, common.NewMessage("bad_rating_threshold must not be negative")
	}
	if config.BadRatingThreshold > ChannelReviewMaxBadRatingThreshold {
		return ChannelReviewConfig{}, common.NewMessage("bad_rating_threshold must not exceed {{max}}", map[string]any{"max": ChannelReviewMaxBadRatingThreshold})
	}
	return config, nil
}

// SaveChannelReviewConfig validates and persists the channel review removal
// config through the shared option path so the database and OptionMap stay in
// sync.
func SaveChannelReviewConfig(config ChannelReviewConfig) (ChannelReviewConfig, error) {
	validated, err := ValidateChannelReviewConfig(config)
	if err != nil {
		return ChannelReviewConfig{}, err
	}
	encoded, err := common.Marshal(validated)
	if err != nil {
		return ChannelReviewConfig{}, common.NewMessage("Failed to save channel review config")
	}
	if err := UpdateOption(ChannelReviewConfigOptionKey, string(encoded)); err != nil {
		var message *common.Message
		if errors.As(err, &message) {
			return ChannelReviewConfig{}, message
		}
		common.SysError(common.LogText("failed to save channel review config: %s", err.Error()))
		return ChannelReviewConfig{}, common.NewMessage("Failed to save channel review config")
	}
	return validated, nil
}

// RewardReviewSC credits the configured review reward to buyerUserID for one
// newly created review. It returns true only when this call actually inserted
// the ledger row and credited the account.
//
// Rules:
//   - reward <= 0 or daily limit <= 0 disables rewards;
//   - only the first creation of a review is eligible (the caller passes the
//     freshly created review id; repeat calls are idempotent through the
//     ledger unique (user_id, reason, ref) with ref "review:<reviewID>");
//   - the daily limit is counted per buyer and per seller channel
//     (listing.seller_id) in the Asia/Shanghai calendar day: a buyer can be
//     rewarded at most N times a day for reviews whose listing belongs to the
//     same seller. A single listing is a special case of that channel; the
//     (listing_id, buyer_user_id) review uniqueness already bounds one listing
//     to one reward per buyer ever, so the seller-channel dimension is what
//     makes the daily cap observable and meaningful.
//
// Failure of this function is logged by the caller and never affects review
// creation: the review row is committed before the reward is attempted.
func RewardReviewSC(reviewID, buyerUserID, listingID, sellerID int64) (bool, error) {
	if DB == nil {
		return false, nil
	}
	config := GetReviewRewardConfig()
	if config.SCReviewReward <= 0 || config.DailyReviewsPerChannel <= 0 {
		return false, nil
	}
	if reviewID <= 0 || buyerUserID <= 0 || listingID <= 0 || sellerID <= 0 {
		return false, nil
	}

	nowTime := time.Now()
	loc, err := time.LoadLocation("Asia/Shanghai")
	if err != nil {
		// Shanghai has no DST, so a fixed +08:00 zone is an exact fallback for
		// hosts without a zoneinfo database.
		loc = time.FixedZone("CST", 8*3600)
	}
	localNow := nowTime.In(loc)
	dayStart := time.Date(localNow.Year(), localNow.Month(), localNow.Day(), 0, 0, 0, 0, loc)
	dayStartUnix := dayStart.Unix()
	dayEndUnix := dayStart.AddDate(0, 0, 1).Unix()
	now := nowTime.Unix()
	ref := fmt.Sprintf("review:%d", reviewID)

	rewarded := false
	err = DB.Transaction(func(tx *gorm.DB) error {
		// Lock the buyer's account first: every reward for this user is
		// serialized here, so the daily count below cannot race another reward
		// in flight on MySQL/PostgreSQL.
		if _, err := lockSCAccountForUpdateTx(tx, buyerUserID, now); err != nil {
			return err
		}
		// Collect the buyer's reviews on this seller's listings. The review
		// row carries seller_id, so the seller-channel dimension needs no join.
		var reviewIDs []int64
		if err := tx.Table("mp_listing_reviews").
			Where("buyer_user_id = ? AND seller_id = ?", buyerUserID, sellerID).
			Pluck("id", &reviewIDs).Error; err != nil {
			return err
		}
		refs := make([]string, 0, len(reviewIDs))
		for _, id := range reviewIDs {
			refs = append(refs, fmt.Sprintf("review:%d", id))
		}
		var rewardedToday int64
		if len(refs) > 0 {
			if err := tx.Model(&SCLedger{}).
				Where("user_id = ? AND reason = ? AND ref IN ? AND created_at >= ? AND created_at < ?",
					buyerUserID, SCReasonReviewReward, refs, dayStartUnix, dayEndUnix).
				Count(&rewardedToday).Error; err != nil {
				return err
			}
		}
		if rewardedToday >= int64(config.DailyReviewsPerChannel) {
			return nil
		}
		// Insert the idempotency ledger row first: a duplicate reward for the
		// same review (retry or concurrent first submission) affects no rows and
		// therefore credits nothing. A later failure rolls this row back.
		ledger := SCLedger{
			UserId:    buyerUserID,
			Delta:     config.SCReviewReward,
			Reason:    SCReasonReviewReward,
			Ref:       ref,
			Note:      fmt.Sprintf("Review reward (listing #%d)", listingID),
			CreatedAt: now,
		}
		inserted := tx.Clauses(clause.OnConflict{DoNothing: true}).Create(&ledger)
		if inserted.Error != nil {
			return inserted.Error
		}
		if inserted.RowsAffected != 1 {
			return nil
		}
		if err := creditSCAccountTx(tx, buyerUserID, config.SCReviewReward, now); err != nil {
			return err
		}
		rewarded = true
		return nil
	})
	if err != nil {
		return false, err
	}
	return rewarded, nil
}

// DebitSCForReviewRemovalTx subtracts cost from userID's SC account inside the
// caller's transaction and records the review_remove ledger row keyed by
// ref "review:<reviewID>". It locks the account row, inserts the ledger row
// first (the unique (user_id, reason, ref) index rejects a second removal of
// the same review with ErrSCReviewRemovalAlreadyApplied), then debits with the
// shared conditional balance >= cost UPDATE so the balance can never go
// negative. It returns the committed-in-transaction balance after the debit.
//
// The caller owns the transaction and must roll it back on any later failure,
// so a failed review hide can never leave SC debited without the removal.
func DebitSCForReviewRemovalTx(tx *gorm.DB, userID, reviewID, cost, now int64) (int64, error) {
	if userID <= 0 || reviewID <= 0 || cost <= 0 || cost > SCMaxBalance {
		return 0, common.NewMessage("Invalid SC review removal")
	}
	if _, err := lockSCAccountForUpdateTx(tx, userID, now); err != nil {
		return 0, err
	}
	ledger := SCLedger{
		UserId:    userID,
		Delta:     -cost,
		Reason:    SCReasonReviewRemove,
		Ref:       fmt.Sprintf("review:%d", reviewID),
		Note:      fmt.Sprintf("Removed review #%d with SC", reviewID),
		CreatedAt: now,
	}
	inserted := tx.Clauses(clause.OnConflict{DoNothing: true}).Create(&ledger)
	if inserted.Error != nil {
		return 0, inserted.Error
	}
	if inserted.RowsAffected != 1 {
		return 0, ErrSCReviewRemovalAlreadyApplied
	}
	if err := debitSCAccountTx(tx, userID, cost, now); err != nil {
		return 0, err
	}
	return scBalanceTx(tx, userID)
}

// ListSCShopItems returns shop items ordered by sort_order, id. Buyers only see
// enabled items; operators pass includeDisabled=true.
func ListSCShopItems(includeDisabled bool) ([]SCShopItem, error) {
	items := make([]SCShopItem, 0)
	query := DB.Model(&SCShopItem{})
	if !includeDisabled {
		query = query.Where("enabled = ?", true)
	}
	if err := query.Order("sort_order ASC, id ASC").Find(&items).Error; err != nil {
		return nil, err
	}
	return items, nil
}

// GetSCShopItem loads one item by id, including disabled ones.
func GetSCShopItem(id int64) (*SCShopItem, error) {
	var item SCShopItem
	if err := DB.First(&item, id).Error; err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return nil, ErrSCItemNotFound
		}
		return nil, err
	}
	return &item, nil
}

// CreateSCShopItem persists a validated shop item with explicit timestamps.
func CreateSCShopItem(item SCShopItem) (*SCShopItem, error) {
	item.Name = strings.TrimSpace(item.Name)
	item.Description = strings.TrimSpace(item.Description)
	item.ImageUrl = strings.TrimSpace(item.ImageUrl)
	item.MedalCode = strings.ToLower(strings.TrimSpace(item.MedalCode))
	if item.Name == "" || item.PriceSC <= 0 || item.PriceSC > SCShopMaxPriceSC ||
		item.Stock < SCShopStockUnlimited || item.Stock > SCShopMaxStock ||
		item.SortOrder < 0 || item.SortOrder > SCShopMaxSortOrder {
		return nil, common.NewMessage("Invalid SC shop item")
	}
	if item.MedalCode != "" {
		exists, err := GrowthMedalCodeExists(item.MedalCode)
		if err != nil {
			return nil, err
		}
		if !exists {
			return nil, common.NewMessage("medal_code must match a configured medal")
		}
	}
	now := common.GetTimestamp()
	item.CreatedAt = now
	item.UpdatedAt = now
	if err := DB.Create(&item).Error; err != nil {
		return nil, err
	}
	return &item, nil
}

// UpdateSCShopItem applies the supplied partial fields to one item. The item
// row is locked so a concurrent purchase/delete cannot interleave with the edit.
func UpdateSCShopItem(id int64, update SCShopItemUpdate) (*SCShopItem, error) {
	var updated SCShopItem
	err := DB.Transaction(func(tx *gorm.DB) error {
		var item SCShopItem
		if err := lockForUpdate(tx).First(&item, id).Error; err != nil {
			if errors.Is(err, gorm.ErrRecordNotFound) {
				return ErrSCItemNotFound
			}
			return err
		}
		now := common.GetTimestamp()
		updates := map[string]any{}
		if update.Name != nil {
			updates["name"] = *update.Name
		}
		if update.Description != nil {
			updates["description"] = *update.Description
		}
		if update.PriceSC != nil {
			updates["price_sc"] = *update.PriceSC
		}
		if update.Stock != nil {
			updates["stock"] = *update.Stock
		}
		if update.Enabled != nil {
			updates["enabled"] = *update.Enabled
		}
		if update.SortOrder != nil {
			updates["sort_order"] = *update.SortOrder
		}
		if update.ImageUrl != nil {
			updates["image_url"] = *update.ImageUrl
		}
		if update.MedalCode != nil {
			medalCode := strings.ToLower(strings.TrimSpace(*update.MedalCode))
			if medalCode != "" {
				exists, err := GrowthMedalCodeExists(medalCode)
				if err != nil {
					return err
				}
				if !exists {
					return common.NewMessage("medal_code must match a configured medal")
				}
			}
			updates["medal_code"] = medalCode
		}
		if len(updates) == 0 {
			updated = item
			return nil
		}
		updates["updated_at"] = now
		if err := tx.Model(&SCShopItem{}).Where("id = ?", id).Updates(updates).Error; err != nil {
			return err
		}
		if err := tx.First(&updated, id).Error; err != nil {
			return err
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	return &updated, nil
}

// DeleteSCShopItem hard-deletes an item that no pending order references.
// Historical orders keep their item_id and name snapshot, so deleting an item
// with only fulfilled/cancelled orders is safe; a pending order blocks deletion
// so an operator cannot strand a paid order.
func DeleteSCShopItem(id int64) error {
	return DB.Transaction(func(tx *gorm.DB) error {
		var item SCShopItem
		if err := lockForUpdate(tx).First(&item, id).Error; err != nil {
			if errors.Is(err, gorm.ErrRecordNotFound) {
				return ErrSCItemNotFound
			}
			return err
		}
		var pending int64
		if err := tx.Model(&SCOrder{}).Where("item_id = ? AND status = ?", id, SCOrderStatusPending).Count(&pending).Error; err != nil {
			return err
		}
		if pending > 0 {
			return ErrSCItemHasPendingOrders
		}
		return tx.Where("id = ?", id).Delete(&SCShopItem{}).Error
	})
}

// PurchaseSCShopItem buys quantity units of one enabled item in a single
// transaction: it locks the item row, claims finite stock with a conditional
// UPDATE, debits the SC account with a conditional UPDATE, creates the pending
// order and then writes the ledger row keyed by "order:<id>".
//
// Failure modes roll the whole transaction back, so a failed purchase leaves
// the balance, stock, orders and ledger untouched. The balance predicate
// (balance >= total) and the stock predicate (stock = -1 or stock >= quantity)
// are evaluated by the database, which is what makes concurrent purchases safe
// on every dialect.
func PurchaseSCShopItem(userID, itemID int64, quantity int) (*SCOrder, int64, error) {
	if userID <= 0 {
		return nil, 0, common.NewMessage("Invalid SC shop purchase")
	}
	if itemID <= 0 {
		return nil, 0, common.NewMessage("item_id must be a positive integer")
	}
	if quantity < 1 || quantity > SCShopMaxQuantity {
		return nil, 0, common.NewMessage("quantity must be between 1 and 100")
	}
	now := common.GetTimestamp()
	var order SCOrder
	var balance int64
	err := DB.Transaction(func(tx *gorm.DB) error {
		var item SCShopItem
		if err := lockForUpdate(tx).First(&item, itemID).Error; err != nil {
			if errors.Is(err, gorm.ErrRecordNotFound) {
				return ErrSCItemNotFound
			}
			return err
		}
		if !item.Enabled {
			return ErrSCItemUnavailable
		}
		if item.Stock != SCShopStockUnlimited && item.Stock < quantity {
			return ErrSCInsufficientStock
		}
		if item.PriceSC <= 0 || item.PriceSC > SCShopMaxPriceSC {
			return common.NewMessage("SC shop item price is invalid")
		}
		totalBig := new(big.Int).Mul(big.NewInt(item.PriceSC), big.NewInt(int64(quantity)))
		if !totalBig.IsInt64() || totalBig.Int64() > SCMaxBalance {
			return common.NewMessage("SC shop order total exceeds the supported limit")
		}
		total := totalBig.Int64()

		if _, err := lockSCAccountForUpdateTx(tx, userID, now); err != nil {
			return err
		}
		// Claim finite stock first; a conditional UPDATE re-checks the latest
		// committed stock, so a racing purchase can never oversell the last
		// units. Unlimited stock (-1) changes nothing and is not updated: MySQL
		// reports 0 affected rows for an UPDATE that leaves the row identical,
		// so an "updated_at only" touch could not be used as a guarded no-op.
		// The item row is already locked above, so an admin edit or delete
		// cannot interleave here.
		if item.Stock != SCShopStockUnlimited {
			stockResult := tx.Model(&SCShopItem{}).
				Where("id = ? AND enabled = ? AND stock >= ?", itemID, true, quantity).
				Updates(map[string]any{
					"stock":      gorm.Expr("stock - ?", quantity),
					"updated_at": now,
				})
			if stockResult.Error != nil {
				return stockResult.Error
			}
			if stockResult.RowsAffected != 1 {
				return ErrSCInsufficientStock
			}
		}
		// Debit only when the balance covers the total; an insufficient balance
		// rolls the stock claim back in the same transaction.
		if err := debitSCAccountTx(tx, userID, total, now); err != nil {
			return err
		}
		order = SCOrder{
			UserId:           userID,
			ItemId:           itemID,
			ItemNameSnapshot: item.Name,
			Quantity:         quantity,
			UnitPriceSC:      item.PriceSC,
			TotalSC:          total,
			Status:           SCOrderStatusPending,
			CreatedAt:        now,
			UpdatedAt:        now,
		}
		if err := tx.Create(&order).Error; err != nil {
			return err
		}
		ledger := SCLedger{
			UserId:    userID,
			Delta:     -total,
			Reason:    SCReasonShopPurchase,
			Ref:       fmt.Sprintf("order:%d", order.Id),
			Note:      fmt.Sprintf("SC shop order #%d", order.Id),
			CreatedAt: now,
		}
		if err := tx.Create(&ledger).Error; err != nil {
			return err
		}
		var readErr error
		balance, readErr = scBalanceTx(tx, userID)
		return readErr
	})
	if err != nil {
		return nil, 0, err
	}
	return &order, balance, nil
}

func scOrderListQuery(status string) *gorm.DB {
	query := DB.Model(&SCOrder{})
	if status != "" {
		query = query.Where("status = ?", status)
	}
	return query
}

// ListSCOrdersByUser returns one page of a buyer's own orders, newest first.
func ListSCOrdersByUser(userID int64, status string, pageInfo *common.PageInfo) ([]SCOrder, int64, error) {
	orders := make([]SCOrder, 0)
	var total int64
	if err := scOrderListQuery(status).Where("user_id = ?", userID).Count(&total).Error; err != nil {
		return nil, 0, err
	}
	start, ok := scPageStart(pageInfo, total)
	if !ok {
		return orders, total, nil
	}
	if err := scOrderListQuery(status).Where("user_id = ?", userID).
		Order("created_at DESC, id DESC").
		Limit(pageInfo.GetPageSize()).
		Offset(start).
		Find(&orders).Error; err != nil {
		return nil, 0, err
	}
	return orders, total, nil
}

// ListSCOrdersAdmin returns one page of every SC order with the buyer's
// username attached for operator support.
func ListSCOrdersAdmin(status string, pageInfo *common.PageInfo) ([]SCOrderAdminView, int64, error) {
	views := make([]SCOrderAdminView, 0)
	var total int64
	if err := scOrderListQuery(status).Count(&total).Error; err != nil {
		return nil, 0, err
	}
	start, ok := scPageStart(pageInfo, total)
	if !ok {
		return views, total, nil
	}
	orders := make([]SCOrder, 0)
	if err := scOrderListQuery(status).
		Order("created_at DESC, id DESC").
		Limit(pageInfo.GetPageSize()).
		Offset(start).
		Find(&orders).Error; err != nil {
		return nil, 0, err
	}
	ids := make([]int64, 0, len(orders))
	seen := make(map[int64]bool, len(orders))
	for i := range orders {
		if !seen[orders[i].UserId] {
			seen[orders[i].UserId] = true
			ids = append(ids, orders[i].UserId)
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
	for i := range orders {
		views = append(views, SCOrderAdminView{SCOrder: orders[i], Username: usernames[orders[i].UserId]})
	}
	return views, total, nil
}

// FulfillSCOrder transitions one pending order to fulfilled. Repeat or
// concurrent calls lose the status compare-and-swap and get
// ErrSCOrderNotPending, so an order is fulfilled exactly once.
func FulfillSCOrder(orderID, operatorID int64, note string) (*SCOrder, error) {
	now := common.GetTimestamp()
	var updated SCOrder
	err := DB.Transaction(func(tx *gorm.DB) error {
		var order SCOrder
		if err := lockForUpdate(tx).First(&order, orderID).Error; err != nil {
			if errors.Is(err, gorm.ErrRecordNotFound) {
				return ErrSCOrderNotFound
			}
			return err
		}
		if order.Status != SCOrderStatusPending {
			return ErrSCOrderNotPending
		}
		result := tx.Model(&SCOrder{}).
			Where("id = ? AND status = ?", orderID, SCOrderStatusPending).
			Updates(map[string]any{
				"status":       SCOrderStatusFulfilled,
				"note":         note,
				"fulfilled_by": operatorID,
				"fulfilled_at": now,
				"updated_at":   now,
			})
		if result.Error != nil {
			return result.Error
		}
		if result.RowsAffected != 1 {
			return ErrSCOrderNotPending
		}
		// A medal item delivers its badge with the fulfilment; a deleted item
		// cannot happen for a pending order (deletion is blocked while one
		// exists), so a missing row only means a plain good.
		var item SCShopItem
		switch err := tx.First(&item, order.ItemId).Error; {
		case err == nil:
			if item.MedalCode != "" {
				if err := grantOwnedMedal(tx, order.UserId, item.MedalCode, order.Id); err != nil {
					return err
				}
			}
		case errors.Is(err, gorm.ErrRecordNotFound):
		default:
			return err
		}
		order.Status = SCOrderStatusFulfilled
		order.Note = note
		order.FulfilledBy = operatorID
		order.FulfilledAt = now
		order.UpdatedAt = now
		updated = order
		return nil
	})
	if err != nil {
		return nil, err
	}
	return &updated, nil
}

// CancelSCOrder transitions one pending order to cancelled and refunds its
// total SC in the same transaction, restoring finite stock.
//
// Refund-once guarantee: the transaction locks the order row first and flips
// its status with a compare-and-swap UPDATE ... WHERE status='pending'. Only
// the winning transaction reaches the refund. The refund ledger row uses
// (user_id, reason, ref="order:<id>") uniqueness as a second guard; if it
// already exists the whole transaction rolls back so stock and status cannot
// diverge from the balance. Lock order (order -> item -> account) matches
// PurchaseSCShopItem (item -> account) and the account-only reward/adjust path,
// so these transactions cannot deadlock each other.
func CancelSCOrder(orderID int64, note string) (*SCOrder, error) {
	now := common.GetTimestamp()
	var cancelled SCOrder
	err := DB.Transaction(func(tx *gorm.DB) error {
		var order SCOrder
		if err := lockForUpdate(tx).First(&order, orderID).Error; err != nil {
			if errors.Is(err, gorm.ErrRecordNotFound) {
				return ErrSCOrderNotFound
			}
			return err
		}
		if order.Status != SCOrderStatusPending {
			return ErrSCOrderNotPending
		}
		updates := map[string]any{
			"status":     SCOrderStatusCancelled,
			"updated_at": now,
		}
		if note != "" {
			updates["note"] = note
		}
		result := tx.Model(&SCOrder{}).
			Where("id = ? AND status = ?", orderID, SCOrderStatusPending).
			Updates(updates)
		if result.Error != nil {
			return result.Error
		}
		if result.RowsAffected != 1 {
			return ErrSCOrderNotPending
		}
		if order.TotalSC <= 0 || order.TotalSC > SCMaxBalance {
			return common.NewMessage("SC shop order total is invalid")
		}
		// Restore finite stock only. An item switched to unlimited (-1) after
		// the purchase must stay unlimited, and a deleted item (impossible for
		// a pending order, but tolerated) is left alone.
		var item SCShopItem
		itemErr := lockForUpdate(tx).First(&item, order.ItemId).Error
		if itemErr != nil && !errors.Is(itemErr, gorm.ErrRecordNotFound) {
			return itemErr
		}
		if itemErr == nil && item.Stock >= 0 {
			if err := tx.Model(&SCShopItem{}).
				Where("id = ? AND stock >= 0", order.ItemId).
				Updates(map[string]any{
					"stock":      gorm.Expr("stock + ?", order.Quantity),
					"updated_at": now,
				}).Error; err != nil {
				return err
			}
		}
		if _, err := lockSCAccountForUpdateTx(tx, order.UserId, now); err != nil {
			return err
		}
		refund := SCLedger{
			UserId:    order.UserId,
			Delta:     order.TotalSC,
			Reason:    SCReasonShopRefund,
			Ref:       fmt.Sprintf("order:%d", order.Id),
			Note:      fmt.Sprintf("Refund for SC shop order #%d", order.Id),
			CreatedAt: now,
		}
		inserted := tx.Clauses(clause.OnConflict{DoNothing: true}).Create(&refund)
		if inserted.Error != nil {
			return inserted.Error
		}
		if inserted.RowsAffected != 1 {
			return ErrSCRefundAlreadyApplied
		}
		if err := creditSCAccountTx(tx, order.UserId, order.TotalSC, now); err != nil {
			return err
		}
		order.Status = SCOrderStatusCancelled
		if note != "" {
			order.Note = note
		}
		order.UpdatedAt = now
		cancelled = order
		return nil
	})
	if err != nil {
		return nil, err
	}
	return &cancelled, nil
}
