package model

import (
	"errors"
	"net"
	"strings"
	"unicode/utf8"

	"gorm.io/gorm"

	"github.com/QuantumNous/new-api/common"
)

// Local WAF IP ban ledger. This module only keeps the ban record and the
// configuration that gates incoming-request interception: it never calls
// Cloudflare, RainYun or any other external firewall. Operators still apply
// external edge rules out of band if they want the same IP blocked there.
//
// Active uniqueness: at most one ban may be active for a normalized IP at a
// time, where active means lifted_at = 0 AND expires_at > now. A partial unique
// index on (ip) WHERE lifted_at = 0 cannot be expressed portably across SQLite,
// MySQL and PostgreSQL, so mp_ip_ban_slots is an occupancy table keyed by the
// normalized IP. Creating a ban inserts the ban row and the slot row in one
// transaction; the slot primary key admits exactly one concurrent creator per
// IP on every dialect. Lifting deletes the slot, and a stale slot left behind by
// an expired ban is released and re-claimed by the next creator, so an IP can
// be banned again once its previous ban is lifted or expired. Listing computes
// the status from timestamps and never requires a cleanup job: an expired ban
// simply stops matching active lookups.

const (
	// WAFConfigOptionKey stores the JSON waf.config value.
	WAFConfigOptionKey = "waf.config"

	// WAFStatusActive is a ban that has not been lifted and has not expired.
	WAFStatusActive = "active"
	// WAFStatusLifted is a ban an operator explicitly lifted.
	WAFStatusLifted = "lifted"
	// WAFStatusExpired is an unlifted ban whose expiry time has passed.
	WAFStatusExpired = "expired"

	// WAFDefaultBanMinutes is the fallback ban duration when the stored config
	// is missing, malformed or omits the value.
	WAFDefaultBanMinutes = 60
	// WAFMinBanMinutes and WAFMaxBanMinutes bound ban durations (30 days).
	WAFMinBanMinutes = 1
	WAFMaxBanMinutes = 43200
	// WAFMaxReasonRunes bounds the stored reason column (varchar(255)).
	WAFMaxReasonRunes = 255
)

var (
	// ErrWAFBanAlreadyBanned means the normalized IP already has an active ban.
	ErrWAFBanAlreadyBanned = errors.New("waf: ip already banned")
	// ErrWAFBanNotActive means the ban is lifted or expired, so it cannot be lifted.
	ErrWAFBanNotActive = errors.New("waf: ip ban is not active")
	// ErrWAFBanNotFound means no ban row exists for the requested id.
	ErrWAFBanNotFound = errors.New("waf: ip ban not found")
)

// errWAFBanSlotTaken is an internal sentinel: the occupancy insert lost a race
// with another creator and the surrounding transaction was rolled back.
var errWAFBanSlotTaken = errors.New("waf: ip ban slot taken")

// maxWAFBanClaimAttempts bounds the retry loop when racing for a stale slot or
// when the database aborts one racer with a transient lock conflict.
const maxWAFBanClaimAttempts = 8

// WAFConfig is stored at waf.config. It defaults to disabled with a 60-minute
// default ban duration.
type WAFConfig struct {
	Enabled           bool `json:"enabled"`
	DefaultBanMinutes int  `json:"default_ban_minutes"`
}

// IPBan is one row of the local IP ban ledger. IP is the normalized address
// (dotted IPv4 or canonical compressed IPv6); Status is computed from the
// timestamps and is not a stored column.
type IPBan struct {
	Id        int64  `json:"id" gorm:"primaryKey;autoIncrement"`
	IP        string `json:"ip" gorm:"column:ip;type:varchar(64);not null;index:idx_ip_bans_ip_lifted_expires,priority:1"`
	Reason    string `json:"reason" gorm:"type:varchar(255);not null"`
	Minutes   int    `json:"minutes" gorm:"type:int;not null"`
	ExpiresAt int64  `json:"expires_at" gorm:"bigint;not null;index:idx_ip_bans_ip_lifted_expires,priority:3;index:idx_ip_bans_expires"`
	CreatedBy int    `json:"created_by" gorm:"type:int;not null"`
	CreatedAt int64  `json:"created_at" gorm:"bigint;not null;index:idx_ip_bans_created"`
	LiftedAt  int64  `json:"lifted_at" gorm:"bigint;not null;index:idx_ip_bans_ip_lifted_expires,priority:2"`
	LiftedBy  int    `json:"lifted_by" gorm:"type:int;not null"`
	Status    string `json:"status" gorm:"-"`
}

func (IPBan) TableName() string { return "mp_ip_bans" }

// IPBanSlot is the per-IP occupancy row of the active-ban uniqueness scheme.
// The IP primary key lets exactly one creator claim an IP at a time across
// SQLite, MySQL and PostgreSQL; BanID points at the ban that currently owns it.
type IPBanSlot struct {
	IP        string `json:"ip" gorm:"column:ip;type:varchar(64);primaryKey;not null"`
	BanID     int64  `json:"ban_id" gorm:"bigint;not null;index:idx_ip_ban_slots_ban"`
	CreatedAt int64  `json:"created_at" gorm:"bigint;not null"`
}

func (IPBanSlot) TableName() string { return "mp_ip_ban_slots" }

// GetWAFConfig reads waf.config from the in-memory option map. A missing or
// malformed value falls back to the disabled defaults; an out-of-range stored
// default duration is normalized to a usable value instead of failing reads.
func GetWAFConfig() WAFConfig {
	common.OptionMapRWMutex.RLock()
	raw := common.OptionMap[WAFConfigOptionKey]
	common.OptionMapRWMutex.RUnlock()
	return parseWAFConfig(raw)
}

func parseWAFConfig(raw string) WAFConfig {
	config := WAFConfig{Enabled: false, DefaultBanMinutes: WAFDefaultBanMinutes}
	if strings.TrimSpace(raw) == "" {
		return config
	}
	var stored struct {
		Enabled           bool `json:"enabled"`
		DefaultBanMinutes *int `json:"default_ban_minutes"`
	}
	if err := common.UnmarshalJsonStr(raw, &stored); err != nil {
		return WAFConfig{Enabled: false, DefaultBanMinutes: WAFDefaultBanMinutes}
	}
	config.Enabled = stored.Enabled
	if stored.DefaultBanMinutes == nil {
		return config
	}
	switch minutes := *stored.DefaultBanMinutes; {
	case minutes < WAFMinBanMinutes:
		// A non-positive stored default is treated like a missing one.
		config.DefaultBanMinutes = WAFDefaultBanMinutes
	case minutes > WAFMaxBanMinutes:
		config.DefaultBanMinutes = WAFMaxBanMinutes
	default:
		config.DefaultBanMinutes = minutes
	}
	return config
}

// ValidateWAFConfig enforces the strict write-side contract: default_ban_minutes
// must be an integer in [1, 43200]. enabled may be true or false with any valid
// default duration.
func ValidateWAFConfig(config WAFConfig) (WAFConfig, error) {
	if config.DefaultBanMinutes < WAFMinBanMinutes || config.DefaultBanMinutes > WAFMaxBanMinutes {
		return WAFConfig{}, common.NewMessage("default_ban_minutes must be between {{min}} and {{max}}",
			map[string]any{"min": WAFMinBanMinutes, "max": WAFMaxBanMinutes})
	}
	return WAFConfig{Enabled: config.Enabled, DefaultBanMinutes: config.DefaultBanMinutes}, nil
}

// SaveWAFConfig validates and persists waf.config through the shared option
// path so the database and OptionMap stay in sync.
func SaveWAFConfig(config WAFConfig) (WAFConfig, error) {
	validated, err := ValidateWAFConfig(config)
	if err != nil {
		return WAFConfig{}, err
	}
	encoded, err := common.Marshal(validated)
	if err != nil {
		return WAFConfig{}, common.NewMessage("Failed to save WAF config")
	}
	if err := UpdateOption(WAFConfigOptionKey, string(encoded)); err != nil {
		var message *common.Message
		if errors.As(err, &message) {
			return WAFConfig{}, message
		}
		common.SysError(common.LogText("failed to save WAF config: %s", err.Error()))
		return WAFConfig{}, common.NewMessage("Failed to save WAF config")
	}
	return validated, nil
}

// NormalizeWAFIP parses an address and returns its canonical text form: dotted
// IPv4 or RFC 5952 compressed lower-case IPv6. Empty input, surrounding or
// interior whitespace/control characters, CIDR ranges, ports, URL prefixes,
// hostnames and IPv6 zones are all rejected.
func NormalizeWAFIP(raw string) (string, bool) {
	if raw == "" || strings.TrimSpace(raw) != raw {
		return "", false
	}
	parsed := net.ParseIP(raw)
	if parsed == nil {
		return "", false
	}
	return parsed.String(), true
}

// IsValidWAFBanStatus reports whether status is one of the computed ban states.
// The empty status is handled by the caller as "all".
func IsValidWAFBanStatus(status string) bool {
	return status == WAFStatusActive || status == WAFStatusLifted || status == WAFStatusExpired
}

func wafBanStatus(ban IPBan, now int64) string {
	if ban.LiftedAt > 0 {
		return WAFStatusLifted
	}
	if ban.ExpiresAt <= now {
		return WAFStatusExpired
	}
	return WAFStatusActive
}

// isDuplicateKeyError recognizes a unique-constraint violation from the three
// supported drivers. GORM's TranslateError is not enabled, so the driver
// message is the portable signal; callers never expose it to clients.
func isDuplicateKeyError(err error) bool {
	if err == nil {
		return false
	}
	if errors.Is(err, gorm.ErrDuplicatedKey) {
		return true
	}
	msg := strings.ToLower(err.Error())
	return strings.Contains(msg, "unique constraint") || // SQLite
		strings.Contains(msg, "duplicate entry") || // MySQL 1062
		strings.Contains(msg, "duplicate key value") // PostgreSQL 23505
}

// isRetryableBanClaimError recognizes transient lock conflicts that can abort
// one racing creator's transaction without leaving any row behind: MySQL
// deadlock/lock-wait timeout, PostgreSQL serialization failure or SQLite busy.
// The caller rolls back and retries, converging on the committed winner.
func isRetryableBanClaimError(err error) bool {
	if err == nil {
		return false
	}
	msg := strings.ToLower(err.Error())
	return strings.Contains(msg, "deadlock") ||
		strings.Contains(msg, "lock wait timeout") ||
		strings.Contains(msg, "serialization failure") ||
		strings.Contains(msg, "could not serialize") ||
		strings.Contains(msg, "database is locked") ||
		strings.Contains(msg, "database table is locked")
}

// IsIPBanned reports whether the given client IP currently has an active ban.
// The client address is normalized the same way stored bans are, so an IPv6
// client written differently still matches its canonical ban. An unparseable
// address is never treated as banned. Expired bans are ignored without cleanup.
func IsIPBanned(clientIP string) (bool, error) {
	ip, ok := NormalizeWAFIP(clientIP)
	if !ok {
		return false, nil
	}
	now := common.GetTimestamp()
	var ban IPBan
	err := DB.Select("id").Where("ip = ? AND lifted_at = 0 AND expires_at > ?", ip, now).First(&ban).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	return true, nil
}

// CreateIPBan validates the request and creates one active ban. minutes == nil
// uses the configured default duration. An IP that already has an active ban is
// rejected with ErrWAFBanAlreadyBanned. Concurrent creators for the same IP race
// on the mp_ip_ban_slots primary key, so exactly one wins and every loser sees
// the active ban or a lost slot claim as ErrWAFBanAlreadyBanned. An expired or
// lifted ban does not block a new one.
func CreateIPBan(ip string, minutes *int, reason string, createdBy int) (*IPBan, error) {
	normalizedIP, ok := NormalizeWAFIP(ip)
	if !ok {
		return nil, common.NewMessage("ip must be a valid IPv4 or IPv6 address")
	}
	config := GetWAFConfig()
	banMinutes := config.DefaultBanMinutes
	if minutes != nil {
		banMinutes = *minutes
	}
	if banMinutes < WAFMinBanMinutes || banMinutes > WAFMaxBanMinutes {
		return nil, common.NewMessage("minutes must be between {{min}} and {{max}}",
			map[string]any{"min": WAFMinBanMinutes, "max": WAFMaxBanMinutes})
	}
	trimmedReason := strings.TrimSpace(reason)
	if trimmedReason == "" {
		return nil, common.NewMessage("reason is required")
	}
	if utf8.RuneCountInString(trimmedReason) > WAFMaxReasonRunes {
		return nil, common.NewMessage("reason must not exceed {{max}} characters",
			map[string]any{"max": WAFMaxReasonRunes})
	}

	now := common.GetTimestamp()
	expiresAt := now + int64(banMinutes)*60

	for range maxWAFBanClaimAttempts {
		// Pre-check for an existing active ban on every attempt. This also
		// catches an active row whose slot row was removed out of band; the
		// slot claim below remains the concurrency guard.
		var active IPBan
		err := DB.Where("ip = ? AND lifted_at = 0 AND expires_at > ?", normalizedIP, now).First(&active).Error
		if err == nil {
			return nil, ErrWAFBanAlreadyBanned
		}
		if !errors.Is(err, gorm.ErrRecordNotFound) {
			return nil, err
		}

		ban := IPBan{
			IP:        normalizedIP,
			Reason:    trimmedReason,
			Minutes:   banMinutes,
			ExpiresAt: expiresAt,
			CreatedBy: createdBy,
			CreatedAt: now,
			LiftedAt:  0,
			LiftedBy:  0,
		}
		err = DB.Transaction(func(tx *gorm.DB) error {
			if err := tx.Create(&ban).Error; err != nil {
				return err
			}
			slot := IPBanSlot{IP: normalizedIP, BanID: ban.Id, CreatedAt: now}
			if err := tx.Create(&slot).Error; err != nil {
				if isDuplicateKeyError(err) {
					return errWAFBanSlotTaken
				}
				return err
			}
			return nil
		})
		if err == nil {
			ban.Status = WAFStatusActive
			return &ban, nil
		}
		if !errors.Is(err, errWAFBanSlotTaken) {
			if isRetryableBanClaimError(err) {
				// The database aborted this racer's transaction (for example a
				// MySQL deadlock while claiming a slot under contention). Its
				// ban row was rolled back, so retry against the committed state.
				continue
			}
			return nil, err
		}

		// The slot is held. If its ban is still active the IP is banned;
		// otherwise release the stale slot and try to claim it again.
		var slot IPBanSlot
		if err := DB.Where("ip = ?", normalizedIP).First(&slot).Error; err != nil {
			if errors.Is(err, gorm.ErrRecordNotFound) {
				continue
			}
			return nil, err
		}
		var owner IPBan
		err = DB.Where("id = ?", slot.BanID).First(&owner).Error
		if err == nil && owner.LiftedAt == 0 && owner.ExpiresAt > now {
			return nil, ErrWAFBanAlreadyBanned
		}
		if err != nil && !errors.Is(err, gorm.ErrRecordNotFound) {
			return nil, err
		}
		// Only release the slot observed above; a concurrent creator may have
		// already replaced it with a live ban, in which case this deletes
		// nothing and the next attempt sees that ban.
		if err := DB.Where("ip = ? AND ban_id = ?", normalizedIP, slot.BanID).Delete(&IPBanSlot{}).Error; err != nil {
			return nil, err
		}
	}
	return nil, ErrWAFBanAlreadyBanned
}

// LiftIPBan lifts one active ban. Only a ban with lifted_at = 0 and
// expires_at > now can be lifted; a conditional UPDATE makes concurrent lifts
// (or a lift racing expiry) admit exactly one winner. The slot is released in
// the same transaction so the IP can be banned again immediately.
func LiftIPBan(id int64, liftedBy int) (*IPBan, error) {
	now := common.GetTimestamp()
	var ban IPBan
	err := DB.Transaction(func(tx *gorm.DB) error {
		if err := lockForUpdate(tx).Where("id = ?", id).First(&ban).Error; err != nil {
			if errors.Is(err, gorm.ErrRecordNotFound) {
				return ErrWAFBanNotFound
			}
			return err
		}
		if ban.LiftedAt > 0 || ban.ExpiresAt <= now {
			return ErrWAFBanNotActive
		}
		result := tx.Model(&IPBan{}).
			Where("id = ? AND lifted_at = 0 AND expires_at > ?", id, now).
			Updates(map[string]any{"lifted_at": now, "lifted_by": liftedBy})
		if result.Error != nil {
			return result.Error
		}
		if result.RowsAffected != 1 {
			return ErrWAFBanNotActive
		}
		if err := tx.Where("ip = ? AND ban_id = ?", ban.IP, id).Delete(&IPBanSlot{}).Error; err != nil {
			return err
		}
		ban.LiftedAt = now
		ban.LiftedBy = liftedBy
		return nil
	})
	if err != nil {
		return nil, err
	}
	ban.Status = wafBanStatus(ban, now)
	return &ban, nil
}

// wafBanListQuery builds the shared filter for the admin ban list. Status
// filters are expressed on the stored timestamps (never updated by a cleanup
// job), and keyword uses an escaped LIKE over ip and reason with LOWER so the
// three dialects agree on case-insensitive matching.
func wafBanListQuery(status, keyword string, now int64) *gorm.DB {
	query := DB.Model(&IPBan{})
	switch status {
	case WAFStatusActive:
		query = query.Where("lifted_at = 0 AND expires_at > ?", now)
	case WAFStatusLifted:
		query = query.Where("lifted_at > 0")
	case WAFStatusExpired:
		query = query.Where("lifted_at = 0 AND expires_at <= ?", now)
	}
	if keyword != "" {
		pattern := "%" + strings.NewReplacer("!", "!!", "%", "!%", "_", "!_").Replace(keyword) + "%"
		query = query.Where("(LOWER(ip) LIKE LOWER(?) ESCAPE '!' OR LOWER(reason) LIKE LOWER(?) ESCAPE '!')", pattern, pattern)
	}
	return query
}

// ListIPBans returns one page of bans newest first, optionally filtered by
// computed status and by a keyword matched against ip or reason.
func ListIPBans(status, keyword string, pageInfo *common.PageInfo) ([]IPBan, int64, error) {
	now := common.GetTimestamp()
	keyword = strings.TrimSpace(keyword)
	bans := make([]IPBan, 0)
	var total int64
	if err := wafBanListQuery(status, keyword, now).Count(&total).Error; err != nil {
		return nil, 0, err
	}
	start, ok := scPageStart(pageInfo, total)
	if !ok {
		return bans, total, nil
	}
	if err := wafBanListQuery(status, keyword, now).
		Order("created_at DESC, id DESC").
		Limit(pageInfo.GetPageSize()).
		Offset(start).
		Find(&bans).Error; err != nil {
		return nil, 0, err
	}
	for i := range bans {
		bans[i].Status = wafBanStatus(bans[i], now)
	}
	return bans, total, nil
}
