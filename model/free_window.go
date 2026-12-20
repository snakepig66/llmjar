package model

import (
	"errors"
	"fmt"
	"strings"
	"time"

	"gorm.io/gorm"

	"github.com/QuantumNous/new-api/common"
)

// Weekly free-model window (免费模型窗口).
//
// A qualifying user may open one window per ISO week (the week is computed in
// Asia/Shanghai, which has no DST) and during that window the models the
// operator lists are relayed without charging the buyer. The window is a time
// interval, not an hour budget: it starts when the user opens it, runs for the
// configured number of hours and expires on its own. Every request in the
// window is free, so the operator chooses the interval length carefully.
//
// The window is one row per user (mp_free_windows) holding the week it belongs
// to. Opening reduces to "insert when absent, replace an older week, refuse the
// same week" under a row lock, so two concurrent starts cannot both win. Free
// relays reuse the existing free-model path (a zero ratio), which means no new
// billing arithmetic is introduced here.
//
// This batch covers platform-served models only. A marketplace listing still
// owes its seller, and subsidising that would need its own ledger entry, so the
// relay hook skips marketplace requests.

const (
	// FreeWindowOptionKey stores the operator configuration.
	FreeWindowOptionKey = "growth.free_window"
	// FreeWindowDefaultHours is the default interval shared by ShareLLM.
	FreeWindowDefaultHours = 5
	// FreeWindowMaxHours bounds one window (one week).
	FreeWindowMaxHours = 168
	// FreeWindowMaxModels bounds the configured model list.
	FreeWindowMaxModels = 100
)

// Free window errors the HTTP layer maps to its own status codes.
var (
	ErrFreeWindowDisabled = errors.New("free window is disabled")
	ErrFreeWindowUsed     = errors.New("free window already used this week")
	ErrFreeWindowTier     = errors.New("growth tier does not unlock the free window")
	// ErrFreeWindowRenewUnavailable reports that renewal is off or mispriced.
	ErrFreeWindowRenewUnavailable = errors.New("free window renewal is not available")
	// ErrFreeWindowNotActive reports a renewal for a window that is not open.
	ErrFreeWindowNotActive = errors.New("the free window is not open")
)

// FreeWindowMaxRenewHours bounds one renewal when the operator leaves the
// configured step at its default.
const FreeWindowMaxRenewHours = 24

// FreeWindowConfig is the operator configuration of the feature. An empty model
// list makes the window a no-op even when it is enabled.
type FreeWindowConfig struct {
	Enabled      bool     `json:"enabled"`
	Hours        int      `json:"hours"`
	MinTierLevel int      `json:"min_tier_level"`
	Models       []string `json:"models"`
	// RenewPriceSCPerHour prices one extra hour of an open window in SC; 0
	// disables renewal entirely (the default), so the feature never charges
	// without the operator opting in.
	RenewPriceSCPerHour int64 `json:"renew_price_sc_per_hour"`
	// RenewMaxHours bounds one renewal step.
	RenewMaxHours int `json:"renew_max_hours"`
}

// FreeWindow is one user's window for one week.
type FreeWindow struct {
	Id        int64  `json:"id" gorm:"primaryKey;autoIncrement"`
	UserId    int64  `json:"user_id" gorm:"type:bigint;not null;uniqueIndex:idx_free_window_user"`
	WeekKey   string `json:"week_key" gorm:"type:varchar(16);not null"`
	StartsAt  int64  `json:"starts_at" gorm:"type:bigint;not null"`
	ExpiresAt int64  `json:"expires_at" gorm:"type:bigint;not null"`
	CreatedAt int64  `json:"created_at" gorm:"type:bigint;not null"`
	UpdatedAt int64  `json:"updated_at" gorm:"type:bigint;not null"`
}

func (FreeWindow) TableName() string { return "mp_free_windows" }

// FreeWindowState is what the caller and the operator page read.
type FreeWindowState struct {
	Enabled      bool     `json:"enabled"`
	Hours        int      `json:"hours"`
	MinTierLevel int      `json:"min_tier_level"`
	Models       []string `json:"models"`
	Eligible     bool     `json:"eligible"`
	Active       bool     `json:"active"`
	CanStart     bool     `json:"can_start"`
	WeekKey      string   `json:"week_key"`
	StartsAt     int64    `json:"starts_at"`
	ExpiresAt    int64    `json:"expires_at"`
	Remaining    int64    `json:"remaining_seconds"`
	// Renewal pricing and whether the caller can buy more time right now.
	RenewPriceSCPerHour int64 `json:"renew_price_sc_per_hour"`
	RenewMaxHours       int   `json:"renew_max_hours"`
	CanRenew            bool  `json:"can_renew"`
}

// freeWindowZone is fixed +08:00: China has no daylight saving, so the ISO week
// boundary is deterministic regardless of the host timezone.
var freeWindowZone = time.FixedZone("CST", 8*60*60)

// freeWindowWeekKey returns the ISO week of now in Asia/Shanghai, e.g. "2026-W52".
func freeWindowWeekKey(now time.Time) string {
	year, week := now.In(freeWindowZone).ISOWeek()
	return fmt.Sprintf("%d-W%02d", year, week)
}

// GetFreeWindowConfig reads growth.free_window from the option map. A missing or
// malformed value falls back to the disabled default so the feature never runs
// on a corrupt configuration.
func GetFreeWindowConfig() FreeWindowConfig {
	common.OptionMapRWMutex.RLock()
	raw := common.OptionMap[FreeWindowOptionKey]
	common.OptionMapRWMutex.RUnlock()
	return parseFreeWindowConfig(raw)
}

func parseFreeWindowConfig(raw string) FreeWindowConfig {
	config := FreeWindowConfig{Hours: FreeWindowDefaultHours}
	if strings.TrimSpace(raw) == "" {
		return config
	}
	if err := common.UnmarshalJsonStr(raw, &config); err != nil {
		return FreeWindowConfig{Hours: FreeWindowDefaultHours}
	}
	if config.Hours < 1 || config.Hours > FreeWindowMaxHours {
		config.Hours = FreeWindowDefaultHours
	}
	if config.MinTierLevel < 0 || config.MinTierLevel > GrowthMaxLevel {
		config.MinTierLevel = 0
	}
	if config.RenewPriceSCPerHour < 0 || config.RenewPriceSCPerHour > SCShopMaxPriceSC {
		config.RenewPriceSCPerHour = 0
	}
	if config.RenewMaxHours < 1 || config.RenewMaxHours > FreeWindowMaxHours {
		config.RenewMaxHours = FreeWindowMaxRenewHours
	}
	config.Models = normalizeFreeWindowModels(config.Models)
	return config
}

func normalizeFreeWindowModels(models []string) []string {
	normalized := make([]string, 0, len(models))
	seen := make(map[string]bool, len(models))
	for _, name := range models {
		trimmed := strings.TrimSpace(name)
		if trimmed == "" || seen[trimmed] {
			continue
		}
		seen[trimmed] = true
		normalized = append(normalized, trimmed)
		if len(normalized) >= FreeWindowMaxModels {
			break
		}
	}
	return normalized
}

// ValidateFreeWindowConfig enforces the write-side contract: hours 1..168,
// min_tier_level 0..99 and at most 100 distinct trimmed model names.
func ValidateFreeWindowConfig(config FreeWindowConfig) (FreeWindowConfig, error) {
	if config.Hours < 1 || config.Hours > FreeWindowMaxHours {
		return FreeWindowConfig{}, common.NewMessage("hours must be between 1 and {{max}}",
			map[string]any{"max": FreeWindowMaxHours})
	}
	if config.MinTierLevel < 0 || config.MinTierLevel > GrowthMaxLevel {
		return FreeWindowConfig{}, common.NewMessage("min_tier_level must be between 0 and {{max}}",
			map[string]any{"max": GrowthMaxLevel})
	}
	if config.RenewPriceSCPerHour < 0 || config.RenewPriceSCPerHour > SCShopMaxPriceSC {
		return FreeWindowConfig{}, common.NewMessage("renew_price_sc_per_hour must be between 0 and {{max}}",
			map[string]any{"max": SCShopMaxPriceSC})
	}
	if config.RenewMaxHours == 0 {
		// The field is optional in the payload; an omitted step means the
		// default one-hour-bounded step of 24 hours.
		config.RenewMaxHours = FreeWindowMaxRenewHours
	}
	if config.RenewMaxHours < 1 || config.RenewMaxHours > FreeWindowMaxHours {
		return FreeWindowConfig{}, common.NewMessage("renew_max_hours must be between 1 and {{max}}",
			map[string]any{"max": FreeWindowMaxHours})
	}
	if len(config.Models) > FreeWindowMaxModels {
		config.Models = config.Models[:FreeWindowMaxModels]
	}
	config.Models = normalizeFreeWindowModels(config.Models)
	if config.Enabled && len(config.Models) == 0 {
		return FreeWindowConfig{}, common.NewMessage("at least one model is required when the free window is enabled")
	}
	if config.Models == nil {
		config.Models = []string{}
	}
	return config, nil
}

// SaveFreeWindowConfig validates and persists the configuration.
func SaveFreeWindowConfig(config FreeWindowConfig) (FreeWindowConfig, error) {
	validated, err := ValidateFreeWindowConfig(config)
	if err != nil {
		return FreeWindowConfig{}, err
	}
	encoded, err := common.Marshal(validated)
	if err != nil {
		return FreeWindowConfig{}, common.NewMessage("Failed to save free window config")
	}
	if err := UpdateOption(FreeWindowOptionKey, string(encoded)); err != nil {
		var message *common.Message
		if errors.As(err, &message) {
			return FreeWindowConfig{}, message
		}
		common.SysError(common.LogText("failed to save free window config: %s", err.Error()))
		return FreeWindowConfig{}, common.NewMessage("Failed to save free window config")
	}
	return validated, nil
}

// growthTierLevelAt returns the level of the highest tier whose threshold the
// growth value has reached, or 0 when the user is below every tier.
func growthTierLevelAt(growth int64, tiers []GrowthTier) int {
	level := 0
	for i := range tiers {
		if tiers[i].MinGrowth > growth {
			break
		}
		level = tiers[i].Level
	}
	return level
}

// freeWindowEligible reports whether the caller's growth value unlocks the
// window: the configured min_tier_level must be 0 (nobody) or reached.
func freeWindowEligible(userID int64, config FreeWindowConfig) (bool, error) {
	if config.MinTierLevel <= 0 {
		return true, nil
	}
	growth, err := GetUserGrowthValue(userID)
	if err != nil {
		return false, err
	}
	tiers, err := ListGrowthTiers()
	if err != nil {
		return false, err
	}
	return growthTierLevelAt(growth, tiers) >= config.MinTierLevel, nil
}

// GetFreeWindowState returns the caller's configuration, eligibility and window.
func GetFreeWindowState(userID int64, now time.Time) (FreeWindowState, error) {
	config := GetFreeWindowConfig()
	state := FreeWindowState{
		Enabled:             config.Enabled,
		Hours:               config.Hours,
		MinTierLevel:        config.MinTierLevel,
		Models:              config.Models,
		WeekKey:             freeWindowWeekKey(now),
		RenewPriceSCPerHour: config.RenewPriceSCPerHour,
		RenewMaxHours:       config.RenewMaxHours,
	}
	if !config.Enabled {
		return state, nil
	}
	eligible, err := freeWindowEligible(userID, config)
	if err != nil {
		return FreeWindowState{}, err
	}
	state.Eligible = eligible
	var window FreeWindow
	err = DB.Where("user_id = ?", userID).Take(&window).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		state.CanStart = eligible
		return state, nil
	}
	if err != nil {
		return FreeWindowState{}, err
	}
	state.WeekKey = window.WeekKey
	state.StartsAt = window.StartsAt
	state.ExpiresAt = window.ExpiresAt
	nowUnix := now.Unix()
	if nowUnix >= window.StartsAt && nowUnix < window.ExpiresAt {
		state.Active = true
		state.Remaining = window.ExpiresAt - nowUnix
		state.CanRenew = config.RenewPriceSCPerHour > 0 && window.ExpiresAt < window.StartsAt+FreeWindowMaxHours*3600
	}
	// One window per week, whether it is still running or already expired.
	state.CanStart = eligible && window.WeekKey != freeWindowWeekKey(now)
	return state, nil
}

// ActivateFreeWindow opens the caller's window for the current week. It refuses
// when the feature is off, the tier is too low or the week is already used, and
// serialises concurrent starts on the user row.
func ActivateFreeWindow(userID int64, now time.Time) (FreeWindowState, error) {
	config := GetFreeWindowConfig()
	if !config.Enabled {
		return FreeWindowState{}, ErrFreeWindowDisabled
	}
	if len(config.Models) == 0 {
		return FreeWindowState{}, ErrFreeWindowDisabled
	}
	eligible, err := freeWindowEligible(userID, config)
	if err != nil {
		return FreeWindowState{}, err
	}
	if !eligible {
		return FreeWindowState{}, ErrFreeWindowTier
	}
	nowUnix := now.Unix()
	weekKey := freeWindowWeekKey(now)
	expiresAt := nowUnix + int64(config.Hours)*3600
	err = DB.Transaction(func(tx *gorm.DB) error {
		var locked User
		if err := lockForUpdate(tx).Select("id").Where("id = ?", userID).Take(&locked).Error; err != nil {
			return err
		}
		var window FreeWindow
		err := tx.Where("user_id = ?", userID).Take(&window).Error
		switch {
		case errors.Is(err, gorm.ErrRecordNotFound):
			return tx.Create(&FreeWindow{
				UserId:    userID,
				WeekKey:   weekKey,
				StartsAt:  nowUnix,
				ExpiresAt: expiresAt,
				CreatedAt: nowUnix,
				UpdatedAt: nowUnix,
			}).Error
		case err != nil:
			return err
		case window.WeekKey == weekKey:
			return ErrFreeWindowUsed
		default:
			return tx.Model(&FreeWindow{}).Where("id = ?", window.Id).Updates(map[string]any{
				"week_key":   weekKey,
				"starts_at":  nowUnix,
				"expires_at": expiresAt,
				"updated_at": nowUnix,
			}).Error
		}
	})
	if err != nil {
		return FreeWindowState{}, err
	}
	return GetFreeWindowState(userID, now)
}

// RenewFreeWindow extends an open window by hours and charges SC for it. The
// window never exceeds FreeWindowMaxHours from its start, and a closed window
// cannot be renewed (the caller opens next week's window instead).
func RenewFreeWindow(userID int64, hours int, now time.Time) (FreeWindowState, int64, error) {
	config := GetFreeWindowConfig()
	if !config.Enabled || config.RenewPriceSCPerHour <= 0 {
		return FreeWindowState{}, 0, ErrFreeWindowRenewUnavailable
	}
	if hours < 1 || hours > config.RenewMaxHours {
		return FreeWindowState{}, 0, common.NewMessage("hours must be between 1 and {{max}}",
			map[string]any{"max": config.RenewMaxHours})
	}
	nowUnix := now.Unix()
	cost := int64(hours) * config.RenewPriceSCPerHour
	err := DB.Transaction(func(tx *gorm.DB) error {
		var window FreeWindow
		if err := lockForUpdate(tx).Where("user_id = ?", userID).Take(&window).Error; err != nil {
			if errors.Is(err, gorm.ErrRecordNotFound) {
				return ErrFreeWindowNotActive
			}
			return err
		}
		if nowUnix < window.StartsAt || nowUnix >= window.ExpiresAt {
			return ErrFreeWindowNotActive
		}
		extended := window.ExpiresAt + int64(hours)*3600
		if limit := window.StartsAt + FreeWindowMaxHours*3600; extended > limit {
			extended = limit
		}
		if extended <= window.ExpiresAt {
			return ErrFreeWindowRenewUnavailable
		}
		charged := int64(extended-window.ExpiresAt) * config.RenewPriceSCPerHour / 3600
		if charged != cost {
			cost = charged
		}
		if _, err := lockSCAccountForUpdateTx(tx, userID, nowUnix); err != nil {
			return err
		}
		if err := debitSCAccountTx(tx, userID, cost, nowUnix); err != nil {
			return err
		}
		if err := tx.Model(&FreeWindow{}).Where("id = ?", window.Id).Updates(map[string]any{
			"expires_at": extended,
			"updated_at": nowUnix,
		}).Error; err != nil {
			return err
		}
		return tx.Create(&SCLedger{
			UserId:    userID,
			Delta:     -cost,
			Reason:    SCReasonWindowRenew,
			Ref:       fmt.Sprintf("window:%d:%s:%d", userID, window.WeekKey, extended),
			Note:      fmt.Sprintf("free window renewal %dh", hours),
			CreatedAt: nowUnix,
		}).Error
	})
	if err != nil {
		return FreeWindowState{}, 0, err
	}
	state, err := GetFreeWindowState(userID, now)
	if err != nil {
		return FreeWindowState{}, 0, err
	}
	account, err := GetSCAccount(userID)
	if err != nil {
		return FreeWindowState{}, 0, err
	}
	return state, account.Balance, nil
}

// ResetFreeWindow clears one user's window so support can resolve a mistaken
// start. It does not shorten an already-charged-free period retroactively.
func ResetFreeWindow(userID int64) error {
	if userID <= 0 {
		return common.NewMessage("Invalid user id")
	}
	return DB.Where("user_id = ?", userID).Delete(&FreeWindow{}).Error
}

// FreeWindowCovers reports whether a relay of modelName by userID is free right
// now: the feature is on, the model is listed and the window is open.
func FreeWindowCovers(userID int64, modelName string, now int64) bool {
	if userID <= 0 || modelName == "" {
		return false
	}
	config := GetFreeWindowConfig()
	if !config.Enabled || len(config.Models) == 0 {
		return false
	}
	listed := false
	for _, name := range config.Models {
		if strings.EqualFold(name, modelName) {
			listed = true
			break
		}
	}
	if !listed {
		return false
	}
	var count int64
	if err := DB.Model(&FreeWindow{}).
		Where("user_id = ? AND starts_at <= ? AND expires_at > ?", userID, now, now).
		Count(&count).Error; err != nil {
		common.SysError(common.LogText("free window lookup failed: %s", err.Error()))
		return false
	}
	return count > 0
}
