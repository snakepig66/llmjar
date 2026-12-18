package model

import (
	"errors"
	"strings"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/logger"
	"github.com/QuantumNous/new-api/setting/operation_setting"

	"github.com/shopspring/decimal"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

// AffRebate is the per-order invitation rebate ledger. TradeNo carries a
// unique index so one top-up order can be rebated at most once, even when the
// same payment callback is delivered to several instances concurrently.
//
// BaseQuota is the credited quota of the completed top-up (the "到账额" the
// rebate is calculated from). RebateQuota is the part credited to the inviter's
// pending AffQuota; it is 0 when the rebate is disabled (InviteRebatePercent=0
// or payment compliance is not confirmed), while BaseQuota is still recorded so
// the inviter's cumulative invitee top-up statistics stay accurate.
type AffRebate struct {
	Id          int    `json:"id"`
	TopUpId     int    `json:"top_up_id" gorm:"not null;index"`
	TradeNo     string `json:"trade_no" gorm:"type:varchar(255);not null;uniqueIndex:idx_aff_rebates_trade_no"`
	InviterId   int    `json:"inviter_id" gorm:"not null;index"`
	InviteeId   int    `json:"invitee_id" gorm:"not null;index"`
	BaseQuota   int    `json:"base_quota" gorm:"not null"`
	RebateQuota int    `json:"rebate_quota" gorm:"not null"`
	Percent     int    `json:"percent" gorm:"not null"`
	CreatedAt   int64  `json:"created_at"`
}

// InviteRebateGrant describes the rebate credited by one completed top-up.
// Recharge paths log it after the database transaction commits.
type InviteRebateGrant struct {
	TradeNo     string
	InviterId   int
	InviteeId   int
	BaseQuota   int
	RebateQuota int
	Percent     int
}

// AffInviteeView is the privacy-preserving invitee row returned to the inviter.
// The username is masked; email, display name and user ID are never exposed.
type AffInviteeView struct {
	Alias            string  `json:"alias"`
	RegisteredAt     int64   `json:"registered_at"`
	Status           string  `json:"status"`
	TopupStatus      string  `json:"topup_status"`
	TopupCount       int64   `json:"topup_count"`
	TotalTopupQuota  int64   `json:"total_topup_quota"`
	TotalTopupAmount float64 `json:"total_topup_amount"`
}

// AffRebateView is one rebate record returned to the inviter. TradeNo and user
// IDs are omitted; the invitee is identified by a masked alias only.
type AffRebateView struct {
	Id           int     `json:"id"`
	InviteeAlias string  `json:"invitee_alias"`
	BaseQuota    int     `json:"base_quota"`
	BaseAmount   float64 `json:"base_amount"`
	RebateQuota  int     `json:"rebate_quota"`
	RebateAmount float64 `json:"rebate_amount"`
	Percent      int     `json:"percent"`
	CreatedAt    int64   `json:"created_at"`
}

// AffRebateSummary aggregates the inviter's lifetime rebate statistics.
// PendingQuota is the claimable aff_quota; HistoryQuota is aff_history_quota
// (lifetime invitation quota including the registration bonus).
type AffRebateSummary struct {
	InviteeCount      int64   `json:"invitee_count"`
	TotalTopupQuota   int64   `json:"total_topup_quota"`
	TotalTopupAmount  float64 `json:"total_topup_amount"`
	TotalRebateQuota  int64   `json:"total_rebate_quota"`
	TotalRebateAmount float64 `json:"total_rebate_amount"`
	PendingQuota      int     `json:"pending_quota"`
	HistoryQuota      int     `json:"history_quota"`
	RebatePercent     int     `json:"rebate_percent"`
	RebateEnabled     bool    `json:"rebate_enabled"`
	QuotaPerUnit      float64 `json:"quota_per_unit"`
}

func currentInviteRebatePercent() int {
	common.OptionMapRWMutex.RLock()
	defer common.OptionMapRWMutex.RUnlock()
	return common.InviteRebatePercent
}

// effectiveInviteRebatePercent returns the percentage actually applied to new
// top-ups. 0 disables the rebate, and payment compliance must be confirmed
// before any invitation reward is granted (matching existing invitation
// bonuses in model/user.go).
func effectiveInviteRebatePercent() int {
	percent := currentInviteRebatePercent()
	if percent <= 0 || percent > 100 || !operation_setting.IsPaymentComplianceConfirmed() {
		return 0
	}
	return percent
}

// applyInviteRebateTx records the rebate for one top-up order and credits the
// inviter's pending aff_quota inside the caller's completion transaction.
//
// The caller has already locked the order row and verified it was pending, so
// a duplicate callback never reaches this function; the unique TradeNo index
// and ON CONFLICT DO NOTHING are a second line of defense against double
// crediting. Valid but non-rewarding cases (no inviter, self-invite, deleted
// inviter, rebate disabled) still complete the top-up and record the base
// quota without touching aff_quota.
func applyInviteRebateTx(tx *gorm.DB, topUp *TopUp, creditedQuota int) (*InviteRebateGrant, error) {
	if tx == nil || topUp == nil || topUp.Id <= 0 || topUp.TradeNo == "" || topUp.UserId <= 0 || creditedQuota <= 0 {
		return nil, nil
	}

	var invitee User
	if err := tx.Select("id", "inviter_id").Where("id = ?", topUp.UserId).First(&invitee).Error; err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return nil, nil
		}
		return nil, err
	}
	inviterId := invitee.InviterId
	if inviterId <= 0 || inviterId == topUp.UserId {
		return nil, nil
	}

	// Lock the inviter row where the dialect supports it so a concurrent
	// deletion cannot leave a ledger row without the matching quota credit.
	var inviter User
	if err := lockForUpdate(tx).Select("id").Where("id = ?", inviterId).First(&inviter).Error; err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return nil, nil
		}
		return nil, err
	}

	percent := effectiveInviteRebatePercent()
	rebateQuota := 0
	if percent > 0 {
		// creditedQuota is capped at common.MaxWalletQuota (2^53-1) and percent
		// is at most 100, so the int64 product cannot overflow. Truncation keeps
		// the rebate from ever rounding up above the configured percentage.
		rebateQuota = int(int64(creditedQuota) * int64(percent) / 100)
	}

	createdAt := topUp.CompleteTime
	if createdAt <= 0 {
		createdAt = common.GetTimestamp()
	}
	rebate := &AffRebate{
		TopUpId:     topUp.Id,
		TradeNo:     topUp.TradeNo,
		InviterId:   inviterId,
		InviteeId:   topUp.UserId,
		BaseQuota:   creditedQuota,
		RebateQuota: rebateQuota,
		Percent:     percent,
		CreatedAt:   createdAt,
	}
	result := tx.Clauses(clause.OnConflict{DoNothing: true}).Create(rebate)
	if result.Error != nil {
		return nil, result.Error
	}
	if result.RowsAffected == 0 {
		// This order already has a rebate ledger row (duplicate completion):
		// idempotent no-op, do not credit the inviter again.
		return nil, nil
	}
	if rebateQuota <= 0 {
		return nil, nil
	}

	result = tx.Model(&User{}).Where("id = ?", inviterId).Updates(map[string]any{
		"aff_quota":   gorm.Expr("aff_quota + ?", rebateQuota),
		"aff_history": gorm.Expr("aff_history + ?", rebateQuota),
	})
	if result.Error != nil {
		return nil, result.Error
	}
	if result.RowsAffected == 0 {
		// The inviter disappeared after the locked existence check. Drop the
		// ledger row so it does not claim a rebate that was never credited.
		if err := tx.Where("id = ?", rebate.Id).Delete(&AffRebate{}).Error; err != nil {
			return nil, err
		}
		return nil, nil
	}

	return &InviteRebateGrant{
		TradeNo:     topUp.TradeNo,
		InviterId:   inviterId,
		InviteeId:   topUp.UserId,
		BaseQuota:   creditedQuota,
		RebateQuota: rebateQuota,
		Percent:     percent,
	}, nil
}

// recordInviteRebate writes the post-commit audit trail for a credited rebate.
// The server log carries identifiers and amounts only (no usernames or emails);
// the inviter's balance log reuses the existing invitation bonus message key so
// no new frontend translation is required.
func recordInviteRebate(grant *InviteRebateGrant) {
	if grant == nil || grant.RebateQuota <= 0 {
		return
	}
	common.SysLog(common.LogText("invite rebate credited trade_no=%s inviter_id=%d invitee_id=%d base_quota=%d rebate_quota=%d percent=%d", grant.TradeNo, grant.InviterId, grant.InviteeId, grant.BaseQuota, grant.RebateQuota, grant.Percent))
	RecordLog(grant.InviterId, LogTypeSystem, common.NewMessage("Bonus for inviting a user {{quota}}", map[string]any{"quota": logger.FormatQuota(grant.RebateQuota)}))
}

func maskAffUsername(username string) string {
	runes := []rune(strings.TrimSpace(username))
	switch len(runes) {
	case 0:
		return "***"
	case 1, 2:
		return string(runes[0]) + "***"
	default:
		return string(runes[0]) + "***" + string(runes[len(runes)-1])
	}
}

// affQuotaAmount converts an internal quota amount to the equivalent currency
// amount (quota / QuotaPerUnit), rounded to 6 decimal places. The *_quota
// fields are authoritative; *_amount is a display convenience.
func affQuotaAmount(quota int64) float64 {
	if quota <= 0 || common.QuotaPerUnit <= 0 {
		return 0
	}
	return decimal.NewFromInt(quota).
		Div(decimal.NewFromFloat(common.QuotaPerUnit)).
		Round(6).
		InexactFloat64()
}

// GetAffInvitees returns one page of users invited by inviterId. Identity is
// masked; cumulative top-up quota is aggregated from the rebate ledger.
func GetAffInvitees(inviterId int, pageInfo *common.PageInfo) ([]AffInviteeView, int64, error) {
	if inviterId <= 0 {
		return nil, 0, errors.New("invalid inviter id")
	}
	var total int64
	if err := DB.Model(&User{}).Where("inviter_id = ?", inviterId).Count(&total).Error; err != nil {
		return nil, 0, err
	}
	views := make([]AffInviteeView, 0)
	if total == 0 {
		return views, 0, nil
	}
	if pageInfo.GetStartIdx() >= int(total) || pageInfo.GetPageSize() <= 0 {
		return views, total, nil
	}

	var invitees []User
	if err := DB.Select("id", "username", "status", "created_at").
		Where("inviter_id = ?", inviterId).
		Order("id desc").
		Limit(pageInfo.GetPageSize()).
		Offset(pageInfo.GetStartIdx()).
		Find(&invitees).Error; err != nil {
		return nil, 0, err
	}
	ids := make([]int, 0, len(invitees))
	for _, invitee := range invitees {
		ids = append(ids, invitee.Id)
	}

	type inviteeAggregate struct {
		InviteeId  int
		TotalBase  int64
		TopupCount int64
	}
	aggregates := make([]inviteeAggregate, 0, len(ids))
	if len(ids) > 0 {
		if err := DB.Model(&AffRebate{}).
			Select("invitee_id, COALESCE(SUM(base_quota), 0) AS total_base, COUNT(*) AS topup_count").
			Where("inviter_id = ? AND invitee_id IN ?", inviterId, ids).
			Group("invitee_id").
			Scan(&aggregates).Error; err != nil {
			return nil, 0, err
		}
	}
	byInvitee := make(map[int]inviteeAggregate, len(aggregates))
	for _, aggregate := range aggregates {
		byInvitee[aggregate.InviteeId] = aggregate
	}

	for _, invitee := range invitees {
		aggregate := byInvitee[invitee.Id]
		status := "disabled"
		if invitee.Status == common.UserStatusEnabled {
			status = "enabled"
		}
		topupStatus := "no_topup"
		if aggregate.TopupCount > 0 {
			topupStatus = "topped_up"
		}
		views = append(views, AffInviteeView{
			Alias:            maskAffUsername(invitee.Username),
			RegisteredAt:     invitee.CreatedAt,
			Status:           status,
			TopupStatus:      topupStatus,
			TopupCount:       aggregate.TopupCount,
			TotalTopupQuota:  aggregate.TotalBase,
			TotalTopupAmount: affQuotaAmount(aggregate.TotalBase),
		})
	}
	return views, total, nil
}

// GetAffRebateSummary returns the inviter's lifetime rebate totals and current
// claimable invitation quota.
func GetAffRebateSummary(inviterId int) (*AffRebateSummary, error) {
	if inviterId <= 0 {
		return nil, errors.New("invalid inviter id")
	}
	var inviter User
	if err := DB.Select("id", "aff_quota", "aff_history").Where("id = ?", inviterId).First(&inviter).Error; err != nil {
		return nil, err
	}
	var inviteeCount int64
	if err := DB.Model(&User{}).Where("inviter_id = ?", inviterId).Count(&inviteeCount).Error; err != nil {
		return nil, err
	}
	var aggregate struct {
		TotalBase   int64
		TotalRebate int64
	}
	if err := DB.Model(&AffRebate{}).
		Select("COALESCE(SUM(base_quota), 0) AS total_base, COALESCE(SUM(rebate_quota), 0) AS total_rebate").
		Where("inviter_id = ?", inviterId).
		Scan(&aggregate).Error; err != nil {
		return nil, err
	}

	percent := currentInviteRebatePercent()
	enabled := percent > 0 && percent <= 100 && operation_setting.IsPaymentComplianceConfirmed()
	if percent < 0 || percent > 100 {
		percent = 0
	}
	return &AffRebateSummary{
		InviteeCount:      inviteeCount,
		TotalTopupQuota:   aggregate.TotalBase,
		TotalTopupAmount:  affQuotaAmount(aggregate.TotalBase),
		TotalRebateQuota:  aggregate.TotalRebate,
		TotalRebateAmount: affQuotaAmount(aggregate.TotalRebate),
		PendingQuota:      inviter.AffQuota,
		HistoryQuota:      inviter.AffHistoryQuota,
		RebatePercent:     percent,
		RebateEnabled:     enabled,
		QuotaPerUnit:      common.QuotaPerUnit,
	}, nil
}

// GetAffRebateRecords returns one page of rebates actually awarded to
// inviterId. Zero-rebate ledger rows (disabled period) are excluded.
func GetAffRebateRecords(inviterId int, pageInfo *common.PageInfo) ([]AffRebateView, int64, error) {
	if inviterId <= 0 {
		return nil, 0, errors.New("invalid inviter id")
	}
	var total int64
	if err := DB.Model(&AffRebate{}).Where("inviter_id = ? AND rebate_quota > 0", inviterId).Count(&total).Error; err != nil {
		return nil, 0, err
	}
	views := make([]AffRebateView, 0)
	if total == 0 || pageInfo.GetStartIdx() >= int(total) || pageInfo.GetPageSize() <= 0 {
		return views, total, nil
	}
	var rebates []AffRebate
	if err := DB.Where("inviter_id = ? AND rebate_quota > 0", inviterId).
		Order("id desc").
		Limit(pageInfo.GetPageSize()).
		Offset(pageInfo.GetStartIdx()).
		Find(&rebates).Error; err != nil {
		return nil, 0, err
	}

	inviteeIds := make([]int, 0, len(rebates))
	for _, rebate := range rebates {
		inviteeIds = append(inviteeIds, rebate.InviteeId)
	}
	aliases := make(map[int]string, len(inviteeIds))
	if len(inviteeIds) > 0 {
		var invitees []User
		if err := DB.Unscoped().Select("id", "username").Where("id IN ?", inviteeIds).Find(&invitees).Error; err != nil {
			return nil, 0, err
		}
		for _, invitee := range invitees {
			aliases[invitee.Id] = maskAffUsername(invitee.Username)
		}
	}

	for _, rebate := range rebates {
		alias, ok := aliases[rebate.InviteeId]
		if !ok {
			alias = "***"
		}
		views = append(views, AffRebateView{
			Id:           rebate.Id,
			InviteeAlias: alias,
			BaseQuota:    rebate.BaseQuota,
			BaseAmount:   affQuotaAmount(int64(rebate.BaseQuota)),
			RebateQuota:  rebate.RebateQuota,
			RebateAmount: affQuotaAmount(int64(rebate.RebateQuota)),
			Percent:      rebate.Percent,
			CreatedAt:    rebate.CreatedAt,
		})
	}
	return views, total, nil
}
