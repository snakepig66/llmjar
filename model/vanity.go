package model

import (
	"errors"
	"fmt"
	"strings"
	"unicode/utf8"

	"gorm.io/gorm"

	"github.com/QuantumNous/new-api/common"
)

// Vanity numbers (渠道靓号).
//
// A seller can buy a memorable number for a channel: the number itself is a
// digits-only string of 4..12 characters, its price is set by the operator per
// pattern tier, and it is paid with SC. Buying reserves the number globally
// (unique) and optionally binds it to one of the buyer's own listings, where it
// is displayed instead of the raw listing id. Nothing here touches the wallet
// quota or the relay: a vanity number is a cosmetic identifier.
//
// Pricing is operator-defined and off by default: growth.vanity_config holds
// the enabled flag and up to VanityMaxTiers tiers, each covering one or more
// detected patterns with a minimum length and a price. An unpriced number is
// simply not for sale, so the feature never invents a price on its own.

const (
	// VanityOptionKey stores the operator configuration.
	VanityOptionKey = "growth.vanity_config"
	// VanityMinNumberLen / VanityMaxNumberLen bound the digits of a number.
	VanityMinNumberLen = 4
	VanityMaxNumberLen = 12
	// VanityMaxTiers bounds the configured tier list.
	VanityMaxTiers = 12
	// VanityMaxPriceSC bounds one tier price.
	VanityMaxPriceSC int64 = 1_000_000_000_000
	// VanityMaxNameRunes bounds a tier display name (varchar(50)).
	VanityMaxNameRunes = 50
	// VanityMaxCodeRunes bounds a tier code (varchar(32)).
	VanityMaxCodeRunes = 32
	// VanityShowcaseLimit bounds the public showcase page.
	VanityShowcaseLimit = 50
)

// Detected number patterns. They are the vocabulary the operator prices.
const (
	VanityPatternRepdigit   = "repdigit"   // 8888: every digit equal
	VanityPatternStraight   = "straight"   // 4567 or 9876: consecutive run
	VanityPatternABAB       = "abab"       // 1313: one block repeated twice
	VanityPatternPalindrome = "palindrome" // 1221: reads the same backwards
	VanityPatternRepeated   = "repeated"   // 123123: a block repeated
	VanityPatternRound      = "round"      // 8800: ends with at least two zeros
	VanityPatternPlain      = "plain"      // anything else
)

// ErrVanityTaken reports a number already bought by someone else.
var ErrVanityTaken = errors.New("vanity number is already taken")

// VanityTier prices one or more detected patterns.
type VanityTier struct {
	Code     string   `json:"code"`
	Name     string   `json:"name"`
	Patterns []string `json:"patterns"`
	MinLen   int      `json:"min_len"`
	PriceSC  int64    `json:"price_sc"`
}

// VanityConfig is the operator configuration of the feature.
type VanityConfig struct {
	Enabled bool         `json:"enabled"`
	Tiers   []VanityTier `json:"tiers"`
}

// VanityNumber is one bought number.
type VanityNumber struct {
	Id        int64  `json:"id"`
	Number    string `json:"number" gorm:"type:varchar(12);not null;uniqueIndex:idx_vanity_number"`
	UserId    int64  `json:"user_id" gorm:"type:bigint;not null;index:idx_vanity_user"`
	ListingId int64  `json:"listing_id" gorm:"type:bigint;not null"`
	TierCode  string `json:"tier_code" gorm:"type:varchar(32);not null"`
	Pattern   string `json:"pattern" gorm:"type:varchar(16);not null"`
	PriceSC   int64  `json:"price_sc" gorm:"type:bigint;not null"`
	CreatedAt int64  `json:"created_at" gorm:"type:bigint;not null"`
}

func (VanityNumber) TableName() string { return "mp_vanity_numbers" }

// VanityQuote is the price of one number before buying.
type VanityQuote struct {
	Number    string `json:"number"`
	Pattern   string `json:"pattern"`
	TierCode  string `json:"tier_code"`
	TierName  string `json:"tier_name"`
	PriceSC   int64  `json:"price_sc"`
	Available bool   `json:"available"`
	ForSale   bool   `json:"for_sale"`
}

// DetectVanityPattern classifies a digits-only number. Longer, more specific
// shapes win: a repdigit is also a palindrome, and 123123 is also round-free
// repetition, so the order matters for pricing.
func DetectVanityPattern(number string) string {
	if number == "" {
		return VanityPatternPlain
	}
	allSame := true
	for i := 1; i < len(number); i++ {
		if number[i] != number[0] {
			allSame = false
			break
		}
	}
	if allSame {
		return VanityPatternRepdigit
	}
	ascending := true
	descending := true
	for i := 1; i < len(number); i++ {
		step := int(number[i]) - int(number[i-1])
		switch step {
		case 1, -9:
			descending = false
		case -1, 9:
			ascending = false
		default:
			ascending = false
			descending = false
		}
	}
	if ascending || descending {
		return VanityPatternStraight
	}
	palindrome := true
	for i, j := 0, len(number)-1; i < j; i, j = i+1, j-1 {
		if number[i] != number[j] {
			palindrome = false
			break
		}
	}
	if palindrome {
		return VanityPatternPalindrome
	}
	if len(number)%2 == 0 {
		half := len(number) / 2
		if number[:half] == number[half:] {
			if half == 2 {
				return VanityPatternABAB
			}
			return VanityPatternRepeated
		}
	}
	if len(number)%3 == 0 {
		third := len(number) / 3
		if number[:third] == number[third:2*third] && number[:third] == number[2*third:] {
			return VanityPatternRepeated
		}
	}
	if strings.HasSuffix(number, "00") {
		return VanityPatternRound
	}
	return VanityPatternPlain
}

func normalizeVanityNumber(raw string) (string, error) {
	number := strings.TrimSpace(raw)
	if number == "" {
		return "", common.NewMessage("number is required")
	}
	for i := 0; i < len(number); i++ {
		if number[i] < '0' || number[i] > '9' {
			return "", common.NewMessage("number must contain digits only")
		}
	}
	if utf8.RuneCountInString(number) < VanityMinNumberLen || utf8.RuneCountInString(number) > VanityMaxNumberLen {
		return "", common.NewMessage("number must be {{min}} to {{max}} digits",
			map[string]any{"min": VanityMinNumberLen, "max": VanityMaxNumberLen})
	}
	return number, nil
}

// parseVanityConfig reads growth.vanity_config; a missing or malformed value
// falls back to the disabled default so the feature never runs on bad JSON.
func parseVanityConfig(raw string) VanityConfig {
	config := VanityConfig{Tiers: []VanityTier{}}
	if strings.TrimSpace(raw) == "" {
		return config
	}
	if err := common.UnmarshalJsonStr(raw, &config); err != nil {
		return VanityConfig{Tiers: []VanityTier{}}
	}
	if config.Tiers == nil {
		config.Tiers = []VanityTier{}
	}
	return config
}

// GetVanityConfig returns the operator configuration.
func GetVanityConfig() VanityConfig {
	common.OptionMapRWMutex.RLock()
	raw := common.OptionMap[VanityOptionKey]
	common.OptionMapRWMutex.RUnlock()
	return parseVanityConfig(raw)
}

// ValidateVanityConfig enforces the write-side contract: at most
// VanityMaxTiers tiers; unique lower-case codes; names 1..50; non-empty
// pattern lists drawn from the detected vocabulary with no duplicates; min_len
// inside the number bounds; price 0..VanityMaxPriceSC. A disabled config may
// keep unpriced tiers, an enabled one needs at least one priced tier.
func ValidateVanityConfig(config VanityConfig) (VanityConfig, error) {
	if len(config.Tiers) > VanityMaxTiers {
		return VanityConfig{}, common.NewMessage("tiers must contain at most {{max}} entries",
			map[string]any{"max": VanityMaxTiers})
	}
	known := map[string]bool{
		VanityPatternRepdigit: true, VanityPatternStraight: true,
		VanityPatternABAB: true, VanityPatternPalindrome: true,
		VanityPatternRepeated: true, VanityPatternRound: true,
		VanityPatternPlain: true,
	}
	normalized := make([]VanityTier, 0, len(config.Tiers))
	seenCodes := make(map[string]bool, len(config.Tiers))
	seenPatterns := make(map[string]bool, len(config.Tiers))
	priced := 0
	for i := range config.Tiers {
		index := i + 1
		tier := config.Tiers[i]
		code := strings.ToLower(strings.TrimSpace(tier.Code))
		if runes := utf8.RuneCountInString(code); runes < 1 || runes > VanityMaxCodeRunes {
			return VanityConfig{}, common.NewMessage("tier code at index {{index}} must be 1 to {{max}} characters",
				map[string]any{"index": index, "max": VanityMaxCodeRunes})
		}
		if seenCodes[code] {
			return VanityConfig{}, common.NewMessage("tier code at index {{index}} is duplicated",
				map[string]any{"index": index})
		}
		seenCodes[code] = true
		name := strings.TrimSpace(tier.Name)
		if runes := utf8.RuneCountInString(name); runes < 1 || runes > VanityMaxNameRunes {
			return VanityConfig{}, common.NewMessage("tier name at index {{index}} must be 1 to {{max}} characters",
				map[string]any{"index": index, "max": VanityMaxNameRunes})
		}
		patterns := make([]string, 0, len(tier.Patterns))
		for _, pattern := range tier.Patterns {
			normalizedPattern := strings.ToLower(strings.TrimSpace(pattern))
			if !known[normalizedPattern] {
				return VanityConfig{}, common.NewMessage("tier pattern at index {{index}} must be a known pattern",
					map[string]any{"index": index})
			}
			if seenPatterns[normalizedPattern] {
				return VanityConfig{}, common.NewMessage("tier pattern at index {{index}} is already priced by another tier",
					map[string]any{"index": index})
			}
			seenPatterns[normalizedPattern] = true
			patterns = append(patterns, normalizedPattern)
		}
		if len(patterns) == 0 {
			return VanityConfig{}, common.NewMessage("tier patterns at index {{index}} must not be empty",
				map[string]any{"index": index})
		}
		if tier.MinLen < VanityMinNumberLen || tier.MinLen > VanityMaxNumberLen {
			return VanityConfig{}, common.NewMessage("tier min_len at index {{index}} must be between {{min}} and {{max}}",
				map[string]any{"index": index, "min": VanityMinNumberLen, "max": VanityMaxNumberLen})
		}
		if tier.PriceSC < 0 || tier.PriceSC > VanityMaxPriceSC {
			return VanityConfig{}, common.NewMessage("tier price_sc at index {{index}} must be between 0 and {{max}}",
				map[string]any{"index": index, "max": VanityMaxPriceSC})
		}
		if tier.PriceSC > 0 {
			priced++
		}
		normalized = append(normalized, VanityTier{
			Code:     code,
			Name:     name,
			Patterns: patterns,
			MinLen:   tier.MinLen,
			PriceSC:  tier.PriceSC,
		})
	}
	if config.Enabled && priced == 0 {
		return VanityConfig{}, common.NewMessage("at least one tier must be priced when vanity numbers are enabled")
	}
	return VanityConfig{Enabled: config.Enabled, Tiers: normalized}, nil
}

// SaveVanityConfig validates and persists the configuration.
func SaveVanityConfig(config VanityConfig) (VanityConfig, error) {
	validated, err := ValidateVanityConfig(config)
	if err != nil {
		return VanityConfig{}, err
	}
	encoded, err := common.Marshal(validated)
	if err != nil {
		return VanityConfig{}, common.NewMessage("Failed to save vanity config")
	}
	if err := UpdateOption(VanityOptionKey, string(encoded)); err != nil {
		var message *common.Message
		if errors.As(err, &message) {
			return VanityConfig{}, message
		}
		return VanityConfig{}, common.NewMessage("Failed to save vanity config")
	}
	return validated, nil
}

// vanityTierFor resolves the price tier of one number, or nil when the pattern
// is not for sale.
func vanityTierFor(config VanityConfig, number, pattern string) *VanityTier {
	for i := range config.Tiers {
		tier := config.Tiers[i]
		if tier.PriceSC <= 0 || len(number) < tier.MinLen {
			continue
		}
		for _, priced := range tier.Patterns {
			if priced == pattern {
				return &config.Tiers[i]
			}
		}
	}
	return nil
}

// QuoteVanityNumber reports the pattern, price and availability of one number.
// It never writes, so the site can price as the user types.
func QuoteVanityNumber(raw string) (VanityQuote, error) {
	number, err := normalizeVanityNumber(raw)
	if err != nil {
		return VanityQuote{}, err
	}
	pattern := DetectVanityPattern(number)
	config := GetVanityConfig()
	quote := VanityQuote{Number: number, Pattern: pattern}
	var taken int64
	if err := DB.Model(&VanityNumber{}).Where("number = ?", number).Count(&taken).Error; err != nil {
		return VanityQuote{}, err
	}
	quote.Available = taken == 0
	if tier := vanityTierFor(config, number, pattern); tier != nil {
		quote.ForSale = config.Enabled && quote.Available
		quote.TierCode = tier.Code
		quote.TierName = tier.Name
		quote.PriceSC = tier.PriceSC
	}
	return quote, nil
}

// ListUserVanityNumbers returns the caller's numbers, newest first.
func ListUserVanityNumbers(userID int64) ([]VanityNumber, error) {
	rows := make([]VanityNumber, 0)
	if userID <= 0 {
		return rows, nil
	}
	if err := DB.Where("user_id = ?", userID).Order("created_at DESC, id DESC").Find(&rows).Error; err != nil {
		return nil, err
	}
	return rows, nil
}

// VanityNumbersByListing returns the number of each listing in one query, for
// the seller and plaza views to display instead of the raw listing id.
func VanityNumbersByListing(listingIDs []int64) (map[int64]string, error) {
	numbers := make(map[int64]string, len(listingIDs))
	if len(listingIDs) == 0 {
		return numbers, nil
	}
	rows := make([]VanityNumber, 0)
	if err := DB.Select("number", "listing_id").
		Where("listing_id IN ?", listingIDs).Find(&rows).Error; err != nil {
		return nil, err
	}
	for i := range rows {
		numbers[rows[i].ListingId] = rows[i].Number
	}
	return numbers, nil
}

// ListVanityShowcase returns the bought numbers bound to a listing for the
// public showcase, newest first.
func ListVanityShowcase(limit int) ([]VanityNumber, error) {
	if limit <= 0 || limit > VanityShowcaseLimit {
		limit = VanityShowcaseLimit
	}
	rows := make([]VanityNumber, 0)
	if err := DB.Where("listing_id > 0").Order("created_at DESC, id DESC").Limit(limit).Find(&rows).Error; err != nil {
		return nil, err
	}
	return rows, nil
}

// DebitSCForVanityTx charges one vanity number inside the caller's transaction.
// The ledger ref is derived from the number, so the unique (user_id, reason,
// ref) index makes a repeated debit for the same number impossible.
func DebitSCForVanityTx(tx *gorm.DB, userID, amount int64, number string, now int64) error {
	if userID <= 0 || amount <= 0 || number == "" {
		return common.NewMessage("Invalid vanity purchase")
	}
	if _, err := lockSCAccountForUpdateTx(tx, userID, now); err != nil {
		return err
	}
	if err := debitSCAccountTx(tx, userID, amount, now); err != nil {
		return err
	}
	return tx.Create(&SCLedger{
		UserId:    userID,
		Delta:     -amount,
		Reason:    SCReasonVanityPurchase,
		Ref:       fmt.Sprintf("vanity:%s", number),
		Note:      fmt.Sprintf("vanity number %s", number),
		CreatedAt: now,
	}).Error
}

// NormalizeVanityNumber validates and trims a digits-only number.
func NormalizeVanityNumber(raw string) (string, error) {
	return normalizeVanityNumber(raw)
}

// ResolveVanitySale returns the normalized number, its detected pattern and the
// tier that prices it. A nil tier means the number is not for sale under the
// current configuration.
func ResolveVanitySale(raw string) (string, string, *VanityTier, error) {
	number, err := normalizeVanityNumber(raw)
	if err != nil {
		return "", "", nil, err
	}
	pattern := DetectVanityPattern(number)
	config := GetVanityConfig()
	if !config.Enabled {
		return number, pattern, nil, nil
	}
	return number, pattern, vanityTierFor(config, number, pattern), nil
}
