package model

import (
	"errors"
	"regexp"
	"strings"
	"unicode/utf8"

	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"github.com/QuantumNous/new-api/common"
)

// Growth medals (荣誉勋章).
//
// A medal is an operator-defined threshold badge: it is earned while the user's
// growth value is at or above MinGrowth and lost again if the value drops below
// it, so no per-user row is written and no award can drift from the ledger. The
// list is display-only, like the tier benefits text: nothing here grants quota,
// discounts or benefits. Medals are configured as a whole list (add/edit/delete
// in one payload) so codes stay unique and the display order is explicit.

const (
	// GrowthMaxMedals bounds the configured medal list.
	GrowthMaxMedals = 50
	// GrowthMaxMedalCodeRunes bounds a medal code (varchar(32)).
	GrowthMaxMedalCodeRunes = 32
	// GrowthMaxMedalNameRunes bounds a medal name (varchar(50)).
	GrowthMaxMedalNameRunes = 50
	// GrowthMaxMedalDescRunes bounds a medal description (varchar(200)).
	GrowthMaxMedalDescRunes = 200
	// GrowthMaxMedalIconRunes bounds the icon text (varchar(16), often one emoji).
	GrowthMaxMedalIconRunes = 16
	// GrowthMaxMedalSort bounds the display order value.
	GrowthMaxMedalSort = 10000
)

// ErrGrowthMedalCodeTaken reports a duplicate medal code inside one payload.
var ErrGrowthMedalCodeTaken = errors.New("growth medal code is duplicated")

// growthMedalCodePattern keeps codes URL- and i18n-safe: lower-case slugs only,
// because the code is the stable identity the site uses as a React key.
var growthMedalCodePattern = regexp.MustCompile(`^[a-z0-9][a-z0-9_-]*$`)

// GrowthMedal is one configured medal.
type GrowthMedal struct {
	Id          int64  `json:"id" gorm:"primaryKey;autoIncrement"`
	Code        string `json:"code" gorm:"type:varchar(32);not null;uniqueIndex:idx_growth_medal_code"`
	Name        string `json:"name" gorm:"type:varchar(50);not null"`
	Description string `json:"description" gorm:"type:varchar(200);not null"`
	Icon        string `json:"icon" gorm:"type:varchar(16);not null"`
	MinGrowth   int64  `json:"min_growth" gorm:"type:bigint;not null"`
	Sort        int    `json:"sort" gorm:"type:int;not null"`
	Enabled     bool   `json:"enabled" gorm:"type:bool;not null"`
	CreatedAt   int64  `json:"created_at" gorm:"type:bigint;not null"`
	UpdatedAt   int64  `json:"updated_at" gorm:"type:bigint;not null"`
}

func (GrowthMedal) TableName() string { return "mp_growth_medals" }

// GrowthMedalInput is one medal in the operator PUT payload.
type GrowthMedalInput struct {
	Code        string `json:"code"`
	Name        string `json:"name"`
	Description string `json:"description"`
	Icon        string `json:"icon"`
	MinGrowth   int64  `json:"min_growth"`
	Sort        int    `json:"sort"`
	Enabled     bool   `json:"enabled"`
}

// GrowthMedalView is the public shape of one medal, including whether the
// reader has earned it and whether it came from the medal shop instead of the
// growth threshold.
type GrowthMedalView struct {
	Code        string `json:"code"`
	Name        string `json:"name"`
	Description string `json:"description"`
	Icon        string `json:"icon"`
	MinGrowth   int64  `json:"min_growth"`
	Sort        int    `json:"sort"`
	Earned      bool   `json:"earned"`
	Purchased   bool   `json:"purchased"`
}

// OwnedMedal is one medal a user owns from the medal shop. Earning a medal by
// growth value is derived on read and never stored; a purchased medal is owned
// permanently, so it needs its own row. The granting order is kept for audit
// and the (user_id, code) pair is unique, which makes granting idempotent even
// if a fulfilment were replayed.
type OwnedMedal struct {
	Id        int64  `json:"id" gorm:"primaryKey;autoIncrement"`
	UserId    int64  `json:"user_id" gorm:"type:bigint;not null;uniqueIndex:idx_owned_medal_user_code,priority:1"`
	Code      string `json:"code" gorm:"type:varchar(32);not null;uniqueIndex:idx_owned_medal_user_code,priority:2"`
	OrderId   int64  `json:"order_id" gorm:"type:bigint;not null"`
	CreatedAt int64  `json:"created_at" gorm:"type:bigint;not null"`
}

func (OwnedMedal) TableName() string { return "mp_owned_medals" }

// grantOwnedMedal records that userID owns code because of the given shop order.
// A duplicate grant is a no-op: the unique (user_id, code) pair keeps the first
// row, so a replayed fulfilment cannot create a second badge.
func grantOwnedMedal(tx *gorm.DB, userID int64, code string, orderID int64) error {
	code = strings.ToLower(strings.TrimSpace(code))
	if userID <= 0 || code == "" {
		return nil
	}
	return tx.Clauses(clause.OnConflict{DoNothing: true}).Create(&OwnedMedal{
		UserId:    userID,
		Code:      code,
		OrderId:   orderID,
		CreatedAt: common.GetTimestamp(),
	}).Error
}

// ListOwnedMedalCodes returns the codes userID owns through the medal shop.
func ListOwnedMedalCodes(userID int64) (map[string]bool, error) {
	owned := make(map[string]bool)
	if userID <= 0 {
		return owned, nil
	}
	codes := make([]string, 0)
	if err := DB.Model(&OwnedMedal{}).Where("user_id = ?", userID).Pluck("code", &codes).Error; err != nil {
		return nil, err
	}
	for _, code := range codes {
		owned[code] = true
	}
	return owned, nil
}

// GrowthMedalCodeExists reports whether code is a configured medal, so a shop
// item can only be bound to a medal the operator actually defined.
func GrowthMedalCodeExists(code string) (bool, error) {
	normalized := strings.ToLower(strings.TrimSpace(code))
	if normalized == "" {
		return false, nil
	}
	var count int64
	if err := DB.Model(&GrowthMedal{}).Where("code = ?", normalized).Count(&count).Error; err != nil {
		return false, err
	}
	return count > 0, nil
}

// ValidateGrowthMedalInputs enforces the write-side contract: 0..50 medals;
// codes are lower-case slugs of 1..32 characters and unique inside the payload;
// names 1..50; descriptions at most 200; icons at most 16; min_growth 0..1e12;
// sort 0..10000. Text is trimmed, so the stored values are already normalized.
func ValidateGrowthMedalInputs(inputs []GrowthMedalInput) ([]GrowthMedalInput, error) {
	if len(inputs) > GrowthMaxMedals {
		return nil, common.NewMessage("medals must contain at most {{max}} entries",
			map[string]any{"max": GrowthMaxMedals})
	}
	normalized := make([]GrowthMedalInput, 0, len(inputs))
	seen := make(map[string]bool, len(inputs))
	for i := range inputs {
		index := i + 1
		input := inputs[i]
		code := strings.ToLower(strings.TrimSpace(input.Code))
		if runes := utf8.RuneCountInString(code); runes < 1 || runes > GrowthMaxMedalCodeRunes {
			return nil, common.NewMessage("code at index {{index}} must be 1 to {{max}} characters",
				map[string]any{"index": index, "max": GrowthMaxMedalCodeRunes})
		}
		if !growthMedalCodePattern.MatchString(code) {
			return nil, common.NewMessage("code at index {{index}} must be a lower-case slug",
				map[string]any{"index": index})
		}
		if seen[code] {
			return nil, common.NewMessage("code at index {{index}} is duplicated", map[string]any{"index": index})
		}
		seen[code] = true
		name := strings.TrimSpace(input.Name)
		if runes := utf8.RuneCountInString(name); runes < 1 || runes > GrowthMaxMedalNameRunes {
			return nil, common.NewMessage("medal name at index {{index}} must be 1 to {{max}} characters",
				map[string]any{"index": index, "max": GrowthMaxMedalNameRunes})
		}
		description := strings.TrimSpace(input.Description)
		if utf8.RuneCountInString(description) > GrowthMaxMedalDescRunes {
			return nil, common.NewMessage("description at index {{index}} must not exceed {{max}} characters",
				map[string]any{"index": index, "max": GrowthMaxMedalDescRunes})
		}
		icon := strings.TrimSpace(input.Icon)
		if utf8.RuneCountInString(icon) > GrowthMaxMedalIconRunes {
			return nil, common.NewMessage("icon at index {{index}} must not exceed {{max}} characters",
				map[string]any{"index": index, "max": GrowthMaxMedalIconRunes})
		}
		if input.MinGrowth < 0 || input.MinGrowth > GrowthMaxMinGrowth {
			return nil, common.NewMessage("medal min_growth at index {{index}} must be between 0 and {{max}}",
				map[string]any{"index": index, "max": GrowthMaxMinGrowth})
		}
		if input.Sort < 0 || input.Sort > GrowthMaxMedalSort {
			return nil, common.NewMessage("medal sort at index {{index}} must be between 0 and {{max}}",
				map[string]any{"index": index, "max": GrowthMaxMedalSort})
		}
		normalized = append(normalized, GrowthMedalInput{
			Code:        code,
			Name:        name,
			Description: description,
			Icon:        icon,
			MinGrowth:   input.MinGrowth,
			Sort:        input.Sort,
			Enabled:     input.Enabled,
		})
	}
	return normalized, nil
}

// ListGrowthMedals returns every configured medal ordered for display.
func ListGrowthMedals() ([]GrowthMedal, error) {
	medals := make([]GrowthMedal, 0)
	if err := DB.Order("sort ASC, id ASC").Find(&medals).Error; err != nil {
		return nil, err
	}
	return medals, nil
}

// SaveGrowthMedals validates the payload and replaces the complete medal list in
// one transaction: codes that disappeared are deleted, existing codes are
// updated in place (keeping the row id and created_at) and new codes inserted.
func SaveGrowthMedals(inputs []GrowthMedalInput) ([]GrowthMedal, error) {
	normalized, err := ValidateGrowthMedalInputs(inputs)
	if err != nil {
		return nil, err
	}
	now := common.GetTimestamp()
	err = DB.Transaction(func(tx *gorm.DB) error {
		existing := make([]GrowthMedal, 0)
		if err := tx.Find(&existing).Error; err != nil {
			return err
		}
		byCode := make(map[string]GrowthMedal, len(existing))
		for i := range existing {
			byCode[existing[i].Code] = existing[i]
		}
		wanted := make(map[string]bool, len(normalized))
		for i := range normalized {
			wanted[normalized[i].Code] = true
		}
		discard := make([]int64, 0)
		for i := range existing {
			if !wanted[existing[i].Code] {
				discard = append(discard, existing[i].Id)
			}
		}
		if len(discard) > 0 {
			if err := tx.Where("id IN ?", discard).Delete(&GrowthMedal{}).Error; err != nil {
				return err
			}
		}
		for i := range normalized {
			medal := normalized[i]
			if current, ok := byCode[medal.Code]; ok {
				if err := tx.Model(&GrowthMedal{}).Where("id = ?", current.Id).Updates(map[string]any{
					"name":        medal.Name,
					"description": medal.Description,
					"icon":        medal.Icon,
					"min_growth":  medal.MinGrowth,
					"sort":        medal.Sort,
					"enabled":     medal.Enabled,
					"updated_at":  now,
				}).Error; err != nil {
					return err
				}
				continue
			}
			row := GrowthMedal{
				Code:        medal.Code,
				Name:        medal.Name,
				Description: medal.Description,
				Icon:        medal.Icon,
				MinGrowth:   medal.MinGrowth,
				Sort:        medal.Sort,
				Enabled:     medal.Enabled,
				CreatedAt:   now,
				UpdatedAt:   now,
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
	return ListGrowthMedals()
}

// GrowthMedalViews converts the enabled medals into the reader's view, marking
// each one earned when the growth value has reached its threshold. Disabled
// medals are omitted: turning a medal off hides it from everyone without
// deleting its configuration.
func GrowthMedalViews(medals []GrowthMedal, growth int64, owned map[string]bool) ([]GrowthMedalView, int) {
	views := make([]GrowthMedalView, 0, len(medals))
	earnedCount := 0
	for i := range medals {
		if !medals[i].Enabled {
			continue
		}
		purchased := owned[medals[i].Code]
		earned := growth >= medals[i].MinGrowth || purchased
		if earned {
			earnedCount++
		}
		views = append(views, GrowthMedalView{
			Code:        medals[i].Code,
			Name:        medals[i].Name,
			Description: medals[i].Description,
			Icon:        medals[i].Icon,
			MinGrowth:   medals[i].MinGrowth,
			Sort:        medals[i].Sort,
			Earned:      earned,
			Purchased:   purchased,
		})
	}
	return views, earnedCount
}
