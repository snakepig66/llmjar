package model

import (
	"errors"
	"strings"
	"unicode/utf8"

	"github.com/google/uuid"
	"github.com/shopspring/decimal"
	"gorm.io/gorm"

	"github.com/QuantumNous/new-api/common"
)

// Growth tiers and growth value.
//
// Growth value is derived from the user's successful top-up orders and from
// manual operator adjustments, which are the only growth rows this package
// writes. Only TopUp rows with status "success" count, which includes top-ups
// completed by an administrator because that path creates a success TopUp as
// well. For each successful top-up the money (yuan) is read as its decimal
// value, converted once to whole cents (round half away from zero) and the
// earned growth is floor(money_cents / 100): one full yuan is one growth point
// and the remainder of a single top-up never carries over. The user's total
// growth is the sum of each top-up's earned growth plus every adjustment delta.
// Totals are never a float sum and never floor(total cents / 100), so two 0.99
// top-ups earn zero points.
//
// Operator adjustments live in mp_growth_adjustments, one append-only row per
// change carrying the delta, the reason, the operator and a random ref. An
// adjustment may never pull a user below zero growth, and concurrent
// adjustments of one user serialize on that user's row, so the guard cannot be
// raced. Top-ups stay the only positive source the platform bills for; nothing
// in this package grants tiers or benefits, it only counts.
//
// Tiers are operator-configured rows ordered by level. A user's tier is the
// highest tier whose min_growth is <= the user's growth; progress compares the
// user against the next tier. The table is seeded with five tiers only when it
// is empty, so subsequent operator edits are never overwritten by a restart.

const (
	// GrowthMaxTiers bounds the configured tier list.
	GrowthMaxTiers = 20
	// GrowthMinLevel and GrowthMaxLevel bound one tier's level.
	GrowthMinLevel = 1
	GrowthMaxLevel = 99
	// GrowthMaxMinGrowth bounds a tier's minimum growth value.
	GrowthMaxMinGrowth int64 = 1_000_000_000_000
	// GrowthMaxNameRunes bounds a tier display name (varchar(50)).
	GrowthMaxNameRunes = 50
	// GrowthMaxBenefitsRunes bounds the benefits description (varchar(500)).
	GrowthMaxBenefitsRunes = 500

	// GrowthMaxAdjustment bounds one manual operator adjustment (either sign).
	GrowthMaxAdjustment int64 = 1_000_000_000_000
	// GrowthMaxAdjustReasonRunes bounds an adjustment reason (varchar(500)).
	GrowthMaxAdjustReasonRunes = 500

	// growthCentsPerPoint is the number of cents in one growth point.
	growthCentsPerPoint int64 = 100
)

// Growth adjustment errors the HTTP layer maps to its own status codes.
var (
	ErrGrowthUserNotFound = errors.New("growth user not found")
	ErrGrowthBelowZero    = errors.New("growth adjustment would make the total negative")
)

// GrowthTier is one configured growth tier. Level is unique across the table;
// MinGrowth is the threshold at which the tier is reached. Benefits is a
// display-only operator description: nothing in this batch grants or enforces
// benefits automatically.
type GrowthTier struct {
	Id        int64  `json:"id" gorm:"primaryKey;autoIncrement"`
	Level     int    `json:"level" gorm:"type:int;not null;uniqueIndex:idx_growth_tier_level"`
	Name      string `json:"name" gorm:"type:varchar(50);not null"`
	MinGrowth int64  `json:"min_growth" gorm:"type:bigint;not null"`
	Benefits  string `json:"benefits" gorm:"type:varchar(500);not null"`
	CreatedAt int64  `json:"created_at" gorm:"type:bigint;not null"`
	UpdatedAt int64  `json:"updated_at" gorm:"type:bigint;not null"`
}

func (GrowthTier) TableName() string { return "mp_growth_tiers" }

// GrowthTierView is the public JSON shape of one tier: the API exposes the
// configuration fields only, not storage ids or timestamps.
type GrowthTierView struct {
	Level     int    `json:"level"`
	Name      string `json:"name"`
	MinGrowth int64  `json:"min_growth"`
	Benefits  string `json:"benefits"`
}

// GrowthTierInput is one tier in the operator PUT payload. Trimming and range
// validation happen in ValidateGrowthTierInputs so the stored values are
// already normalized.
type GrowthTierInput struct {
	Level     int    `json:"level"`
	Name      string `json:"name"`
	MinGrowth int64  `json:"min_growth"`
	Benefits  string `json:"benefits"`
}

func (tier GrowthTier) view() GrowthTierView {
	return GrowthTierView{
		Level:     tier.Level,
		Name:      tier.Name,
		MinGrowth: tier.MinGrowth,
		Benefits:  tier.Benefits,
	}
}

// GrowthTierViews converts stored tiers to the public API shape.
func GrowthTierViews(tiers []GrowthTier) []GrowthTierView {
	views := make([]GrowthTierView, 0, len(tiers))
	for i := range tiers {
		views = append(views, tiers[i].view())
	}
	return views
}

// GrowthProgress describes the user's position between the current and next
// tier. Current/Span are relative to the current tier's threshold (or 0 when no
// tier matches). ToNext and Remaining are the same value: how much growth is
// still needed to reach the next tier, 0 when there is no next tier. Percent is
// an integer 0..100 floored from Current/Span; it is 100 at the highest tier
// and 0 when the user has no tier and no next tier.
type GrowthProgress struct {
	Current   int64 `json:"current"`
	Span      int64 `json:"span"`
	Remaining int64 `json:"remaining"`
	ToNext    int64 `json:"to_next"`
	Percent   int   `json:"percent"`
}

// GrowthHistoryItem is one successful top-up in the current user's growth
// history. MoneyCents is the exact integer-cent value of the top-up money and
// Growth is the growth earned by that top-up alone (floor(MoneyCents / 100)).
type GrowthHistoryItem struct {
	Id         int64  `json:"id"`
	TradeNo    string `json:"trade_no"`
	MoneyCents int64  `json:"money_cents"`
	Growth     int64  `json:"growth"`
	CreatedAt  int64  `json:"created_at"`
}

// UserGrowthView is the current user's growth summary. Medals lists every
// enabled medal with the reader's earned state; EarnedMedals counts them.
type UserGrowthView struct {
	Growth       int64             `json:"growth"`
	Tier         *GrowthTierView   `json:"tier"`
	NextTier     *GrowthTierView   `json:"next_tier"`
	Progress     GrowthProgress    `json:"progress"`
	Medals       []GrowthMedalView `json:"medals"`
	EarnedMedals int               `json:"earned_medals"`
}

// GrowthAdjustment is one manual operator change of a user's growth value.
// Delta is signed (positive grants, negative removes), OperatorId is the
// administrator who made the change and Ref gives the row a stable identity in
// the manage audit trail.
type GrowthAdjustment struct {
	Id         int64  `json:"id" gorm:"primaryKey;autoIncrement"`
	UserId     int64  `json:"user_id" gorm:"type:bigint;not null;index:idx_growth_adjustment_user,priority:1"`
	Delta      int64  `json:"delta" gorm:"type:bigint;not null"`
	Reason     string `json:"reason" gorm:"type:varchar(500);not null"`
	OperatorId int64  `json:"operator_id" gorm:"type:bigint;not null"`
	Ref        string `json:"ref" gorm:"type:varchar(64);not null;uniqueIndex:idx_growth_adjustment_ref"`
	CreatedAt  int64  `json:"created_at" gorm:"type:bigint;not null;index:idx_growth_adjustment_user,priority:2"`
}

func (GrowthAdjustment) TableName() string { return "mp_growth_adjustments" }

// GrowthAdjustmentResult is returned to the operator after one adjustment.
// Username is internal: the API response carries the id and the new total.
type GrowthAdjustmentResult struct {
	UserId   int64  `json:"user_id"`
	Username string `json:"-"`
	Growth   int64  `json:"growth"`
	Delta    int64  `json:"delta"`
	Ref      string `json:"ref"`
}

// GrowthAdjustmentItem is one row of a user's own adjustment history.
type GrowthAdjustmentItem struct {
	Id        int64  `json:"id"`
	Delta     int64  `json:"delta"`
	Reason    string `json:"reason"`
	CreatedAt int64  `json:"created_at"`
}

type growthTierSeed struct {
	level     int
	name      string
	minGrowth int64
}

// defaultGrowthTierSeeds is the seed written only when mp_growth_tiers is
// empty: five levels starting at 0/100/500/2000/10000 growth. Benefits stay
// empty on purpose; operators configure any descriptions themselves.
var defaultGrowthTierSeeds = []growthTierSeed{
	{level: 1, name: "Lv.1", minGrowth: 0},
	{level: 2, name: "Lv.2", minGrowth: 100},
	{level: 3, name: "Lv.3", minGrowth: 500},
	{level: 4, name: "Lv.4", minGrowth: 2000},
	{level: 5, name: "Lv.5", minGrowth: 10000},
}

// EnsureGrowthTiers writes the default tiers when the table is empty. It is
// idempotent and never overwrites operator edits: any existing row, even a
// single custom tier, skips seeding. The count is rechecked inside the insert
// transaction and a duplicate-key race from a concurrent starter is treated as
// already seeded.
func EnsureGrowthTiers() error {
	var count int64
	if err := DB.Model(&GrowthTier{}).Count(&count).Error; err != nil {
		return err
	}
	if count > 0 {
		return nil
	}
	now := common.GetTimestamp()
	tiers := make([]GrowthTier, 0, len(defaultGrowthTierSeeds))
	for _, seed := range defaultGrowthTierSeeds {
		tiers = append(tiers, GrowthTier{
			Level:     seed.level,
			Name:      seed.name,
			MinGrowth: seed.minGrowth,
			CreatedAt: now,
			UpdatedAt: now,
		})
	}
	err := DB.Transaction(func(tx *gorm.DB) error {
		var existing int64
		if err := tx.Model(&GrowthTier{}).Count(&existing).Error; err != nil {
			return err
		}
		if existing > 0 {
			return nil
		}
		return tx.Create(&tiers).Error
	})
	if err == nil {
		return nil
	}
	// Another process may have seeded the table between the counts; a recount
	// proves the seed is present and the transaction rolled back cleanly.
	if recountErr := DB.Model(&GrowthTier{}).Count(&count).Error; recountErr == nil && count > 0 {
		return nil
	}
	return err
}

// ListGrowthTiers returns every tier ordered by level ascending.
func ListGrowthTiers() ([]GrowthTier, error) {
	tiers := make([]GrowthTier, 0)
	if err := DB.Order("level ASC").Find(&tiers).Error; err != nil {
		return nil, err
	}
	return tiers, nil
}

// ValidateGrowthTierInputs enforces the strict write-side contract of the tier
// list: 1..20 tiers; levels 1..99 strictly ascending (hence unique, no
// duplicates); the first tier starts at min_growth 0 and later tiers strictly
// increase; min_growth within 0..1e12; names trimmed to 1..50 runes; benefits
// trimmed to at most 500 runes (empty allowed). It returns the trimmed payload.
func ValidateGrowthTierInputs(inputs []GrowthTierInput) ([]GrowthTierInput, error) {
	if len(inputs) < 1 || len(inputs) > GrowthMaxTiers {
		return nil, common.NewMessage("tiers must contain between 1 and 20 entries")
	}
	normalized := make([]GrowthTierInput, 0, len(inputs))
	for i := range inputs {
		index := i + 1
		input := inputs[i]
		if input.Level < GrowthMinLevel || input.Level > GrowthMaxLevel {
			return nil, common.NewMessage("level at index {{index}} must be between {{min}} and {{max}}",
				map[string]any{"index": index, "min": GrowthMinLevel, "max": GrowthMaxLevel})
		}
		if i > 0 && input.Level <= normalized[i-1].Level {
			return nil, common.NewMessage("tier levels must be strictly ascending without duplicates")
		}
		if input.MinGrowth < 0 {
			return nil, common.NewMessage("min_growth at index {{index}} must not be negative", map[string]any{"index": index})
		}
		if input.MinGrowth > GrowthMaxMinGrowth {
			return nil, common.NewMessage("min_growth at index {{index}} must not exceed {{max}}",
				map[string]any{"index": index, "max": GrowthMaxMinGrowth})
		}
		if i == 0 && input.MinGrowth != 0 {
			return nil, common.NewMessage("the first tier must start at min_growth 0")
		}
		if i > 0 && input.MinGrowth <= normalized[i-1].MinGrowth {
			return nil, common.NewMessage("min_growth at index {{index}} must be greater than the previous tier", map[string]any{"index": index})
		}
		name := strings.TrimSpace(input.Name)
		if runes := utf8.RuneCountInString(name); runes < 1 || runes > GrowthMaxNameRunes {
			return nil, common.NewMessage("name at index {{index}} must be 1 to {{max}} characters",
				map[string]any{"index": index, "max": GrowthMaxNameRunes})
		}
		benefits := strings.TrimSpace(input.Benefits)
		if utf8.RuneCountInString(benefits) > GrowthMaxBenefitsRunes {
			return nil, common.NewMessage("benefits at index {{index}} must not exceed {{max}} characters",
				map[string]any{"index": index, "max": GrowthMaxBenefitsRunes})
		}
		normalized = append(normalized, GrowthTierInput{
			Level:     input.Level,
			Name:      name,
			MinGrowth: input.MinGrowth,
			Benefits:  benefits,
		})
	}
	return normalized, nil
}

// SaveGrowthTiers validates the payload and replaces the complete tier list in
// one transaction. Rows whose level is no longer configured are deleted first so
// a reused or reordered level never trips the unique index; existing levels are
// updated in place (keeping the row id and created_at) and new levels are
// inserted. The saved list is returned ordered by level ascending.
func SaveGrowthTiers(inputs []GrowthTierInput) ([]GrowthTier, error) {
	normalized, err := ValidateGrowthTierInputs(inputs)
	if err != nil {
		return nil, err
	}
	now := common.GetTimestamp()
	err = DB.Transaction(func(tx *gorm.DB) error {
		existing := make([]GrowthTier, 0)
		if err := tx.Find(&existing).Error; err != nil {
			return err
		}
		existingByLevel := make(map[int]GrowthTier, len(existing))
		for i := range existing {
			existingByLevel[existing[i].Level] = existing[i]
		}
		wanted := make(map[int]bool, len(normalized))
		for i := range normalized {
			wanted[normalized[i].Level] = true
		}
		discard := make([]int64, 0)
		for i := range existing {
			if !wanted[existing[i].Level] {
				discard = append(discard, existing[i].Id)
			}
		}
		if len(discard) > 0 {
			if err := tx.Where("id IN ?", discard).Delete(&GrowthTier{}).Error; err != nil {
				return err
			}
		}
		for i := range normalized {
			tier := normalized[i]
			if current, ok := existingByLevel[tier.Level]; ok {
				if err := tx.Model(&GrowthTier{}).Where("id = ?", current.Id).Updates(map[string]any{
					"name":       tier.Name,
					"min_growth": tier.MinGrowth,
					"benefits":   tier.Benefits,
					"updated_at": now,
				}).Error; err != nil {
					return err
				}
				continue
			}
			row := GrowthTier{
				Level:     tier.Level,
				Name:      tier.Name,
				MinGrowth: tier.MinGrowth,
				Benefits:  tier.Benefits,
				CreatedAt: now,
				UpdatedAt: now,
			}
			if err := tx.Create(&row).Error; err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	return ListGrowthTiers()
}

// topUpGrowth converts one successful top-up's money (yuan, float64) into exact
// integer cents and the growth earned by that order. The decimal conversion
// rounds the cent value once (half away from zero); negative money, which a
// valid top-up cannot carry, is clamped to zero so corrupted rows never reduce a
// user's growth. Growth is the whole yuan part of the cent value.
func topUpGrowth(money float64) (moneyCents, growth int64) {
	cents := decimal.NewFromFloat(money).Mul(decimal.NewFromInt(100)).Round(0).IntPart()
	if cents <= 0 {
		return 0, 0
	}
	return cents, cents / growthCentsPerPoint
}

// GetUserGrowthValue sums the growth earned by the user's successful top-ups
// and every operator adjustment. Each order is floored independently before
// summing, so partial yuan never combine across orders and the result is exact
// integer arithmetic. The total is clamped at zero so no arithmetic path can
// hand a negative growth value to the tier calculation.
func GetUserGrowthValue(userID int64) (int64, error) {
	return growthValueTx(DB, userID)
}

// growthValueTx is GetUserGrowthValue against an explicit handle so the
// adjustment transaction reads the same total it is about to change.
func growthValueTx(tx *gorm.DB, userID int64) (int64, error) {
	topUps := make([]TopUp, 0)
	if err := tx.Select("money").Where("user_id = ? AND status = ?", userID, common.TopUpStatusSuccess).Find(&topUps).Error; err != nil {
		return 0, err
	}
	var growth int64
	for i := range topUps {
		_, earned := topUpGrowth(topUps[i].Money)
		growth += earned
	}
	var adjusted struct{ Total int64 }
	if err := tx.Model(&GrowthAdjustment{}).
		Select("COALESCE(SUM(delta), 0) AS total").
		Where("user_id = ?", userID).
		Scan(&adjusted).Error; err != nil {
		return 0, err
	}
	return max(int64(0), growth+adjusted.Total), nil
}

// AdjustUserGrowth applies one manual operator change. Validation mirrors the
// tier contract (positive user, non-zero bounded delta, trimmed reason within
// the column width); the row insert and the non-negative guard commit in one
// transaction while the user row is locked, so two operators adjusting the same
// user cannot both spend the same growth headroom.
func AdjustUserGrowth(userID, operatorID, delta int64, reason string) (*GrowthAdjustmentResult, error) {
	if userID <= 0 || delta == 0 || delta > GrowthMaxAdjustment || delta < -GrowthMaxAdjustment {
		return nil, common.NewMessage("Invalid growth adjustment")
	}
	reason = strings.TrimSpace(reason)
	if utf8.RuneCountInString(reason) > GrowthMaxAdjustReasonRunes {
		return nil, common.NewMessage("reason must not exceed {{max}} characters",
			map[string]any{"max": GrowthMaxAdjustReasonRunes})
	}
	var user User
	if err := DB.Select("id", "username").Where("id = ?", userID).Take(&user).Error; err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return nil, ErrGrowthUserNotFound
		}
		return nil, err
	}
	now := common.GetTimestamp()
	result := &GrowthAdjustmentResult{
		UserId:   userID,
		Username: user.Username,
		Delta:    delta,
		Ref:      "growth:" + uuid.NewString(),
	}
	err := DB.Transaction(func(tx *gorm.DB) error {
		var locked User
		if err := lockForUpdate(tx).Select("id").Where("id = ?", userID).Take(&locked).Error; err != nil {
			if errors.Is(err, gorm.ErrRecordNotFound) {
				return ErrGrowthUserNotFound
			}
			return err
		}
		current, err := growthValueTx(tx, userID)
		if err != nil {
			return err
		}
		if current+delta < 0 {
			return ErrGrowthBelowZero
		}
		row := GrowthAdjustment{
			UserId:     userID,
			Delta:      delta,
			Reason:     reason,
			OperatorId: operatorID,
			Ref:        result.Ref,
			CreatedAt:  now,
		}
		if err := tx.Create(&row).Error; err != nil {
			return err
		}
		result.Growth = current + delta
		return nil
	})
	if err != nil {
		return nil, err
	}
	return result, nil
}

// buildUserGrowthView computes the tier, next tier and progress from a growth
// total and the level-ascending tier list.
func buildUserGrowthView(growth int64, tiers []GrowthTier) UserGrowthView {
	view := UserGrowthView{Growth: growth}
	tierIndex := -1
	for i := range tiers {
		if tiers[i].MinGrowth > growth {
			break
		}
		tierIndex = i
	}
	base := int64(0)
	if tierIndex >= 0 {
		current := tiers[tierIndex].view()
		view.Tier = &current
		base = tiers[tierIndex].MinGrowth
	}
	nextIndex := -1
	if tierIndex >= 0 {
		if tierIndex+1 < len(tiers) {
			nextIndex = tierIndex + 1
		}
	} else if len(tiers) > 0 {
		nextIndex = 0
	}
	progress := GrowthProgress{Current: growth - base}
	if nextIndex >= 0 {
		next := tiers[nextIndex].view()
		view.NextTier = &next
		progress.Span = tiers[nextIndex].MinGrowth - base
		progress.ToNext = max(int64(0), tiers[nextIndex].MinGrowth-growth)
		progress.Remaining = progress.ToNext
		if progress.Span > 0 {
			percent := progress.Current * 100 / progress.Span
			progress.Percent = int(min(int64(100), max(int64(0), percent)))
		}
	} else if view.Tier != nil {
		// The user already holds the highest configured tier: the progress bar
		// is full even though no next threshold exists.
		progress.Percent = 100
	}
	view.Progress = progress
	return view
}

// GetUserGrowth returns the caller's growth value, matching tier, next tier,
// progress and medal state. Only the caller's successful top-ups and
// adjustments are read.
func GetUserGrowth(userID int64) (UserGrowthView, error) {
	growth, err := GetUserGrowthValue(userID)
	if err != nil {
		return UserGrowthView{}, err
	}
	tiers, err := ListGrowthTiers()
	if err != nil {
		return UserGrowthView{}, err
	}
	medals, err := ListGrowthMedals()
	if err != nil {
		return UserGrowthView{}, err
	}
	owned, err := ListOwnedMedalCodes(userID)
	if err != nil {
		return UserGrowthView{}, err
	}
	view := buildUserGrowthView(growth, tiers)
	view.Medals, view.EarnedMedals = GrowthMedalViews(medals, growth, owned)
	return view, nil
}

// ListUserGrowthHistory returns one page of the user's successful top-ups,
// newest first (create_time DESC, id DESC), each with its exact cent value and
// earned growth. Successful top-ups earning zero growth are included so the
// page sums to the growth the user earned by topping up; operator adjustments
// are listed separately by ListUserGrowthAdjustments.
func ListUserGrowthHistory(userID int64, pageInfo *common.PageInfo) ([]GrowthHistoryItem, int64, error) {
	items := make([]GrowthHistoryItem, 0)
	var total int64
	query := DB.Model(&TopUp{}).Where("user_id = ? AND status = ?", userID, common.TopUpStatusSuccess)
	if err := query.Count(&total).Error; err != nil {
		return nil, 0, err
	}
	start, ok := scPageStart(pageInfo, total)
	if !ok {
		return items, total, nil
	}
	topUps := make([]TopUp, 0)
	if err := DB.Select("id, trade_no, money, create_time").
		Where("user_id = ? AND status = ?", userID, common.TopUpStatusSuccess).
		Order("create_time DESC, id DESC").
		Limit(pageInfo.GetPageSize()).
		Offset(start).
		Find(&topUps).Error; err != nil {
		return nil, 0, err
	}
	for i := range topUps {
		cents, earned := topUpGrowth(topUps[i].Money)
		items = append(items, GrowthHistoryItem{
			Id:         int64(topUps[i].Id),
			TradeNo:    topUps[i].TradeNo,
			MoneyCents: cents,
			Growth:     earned,
			CreatedAt:  topUps[i].CreateTime,
		})
	}
	return items, total, nil
}

// ListUserGrowthAdjustments returns one page of the caller's operator
// adjustments, newest first. The operator id and the audit ref stay internal:
// the user reads the delta, the reason and when it happened.
func ListUserGrowthAdjustments(userID int64, pageInfo *common.PageInfo) ([]GrowthAdjustmentItem, int64, error) {
	items := make([]GrowthAdjustmentItem, 0)
	var total int64
	if err := DB.Model(&GrowthAdjustment{}).Where("user_id = ?", userID).Count(&total).Error; err != nil {
		return nil, 0, err
	}
	start, ok := scPageStart(pageInfo, total)
	if !ok {
		return items, total, nil
	}
	rows := make([]GrowthAdjustment, 0)
	if err := DB.Select("id, delta, reason, created_at").
		Where("user_id = ?", userID).
		Order("created_at DESC, id DESC").
		Limit(pageInfo.GetPageSize()).
		Offset(start).
		Find(&rows).Error; err != nil {
		return nil, 0, err
	}
	for i := range rows {
		items = append(items, GrowthAdjustmentItem{
			Id:        rows[i].Id,
			Delta:     rows[i].Delta,
			Reason:    rows[i].Reason,
			CreatedAt: rows[i].CreatedAt,
		})
	}
	return items, total, nil
}
