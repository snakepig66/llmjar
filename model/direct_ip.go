package model

import (
	"errors"
	"net"
	"slices"
	"strings"
	"unicode/utf8"

	"github.com/shopspring/decimal"
	"gorm.io/gorm"

	"github.com/QuantumNous/new-api/common"
)

// IP direct connection applications. This module only records the request and
// the operator review loop: approving an application never calls an external
// firewall, RainYun, Cloudflare or any other edge provider. Operators apply the
// approved address/node out of band.
//
// Occupancy: at most one pending or approved application may hold an address.
// The mp_direct_ip_addresses table holds one row per occupied address, keyed by
// the normalized address, with the owning application id. Creating an
// application inserts the application and the address lock in one transaction;
// the address primary key makes concurrent claims for the same address admit
// exactly one writer on SQLite, MySQL and PostgreSQL. Rejecting or cancelling a
// pending application deletes its lock row; an approved application keeps the
// lock until an operator acts outside this API (there is no release endpoint
// in this batch). A user may hold at most one pending application; the user
// row is locked for update during creation so concurrent requests from the same
// user cannot both pass the pending check.

const (
	// DirectIPConfigOptionKey stores the JSON direct_ip.config value.
	DirectIPConfigOptionKey = "direct_ip.config"

	// DirectIPKindIPv4, DirectIPKindIPv6 and DirectIPKindDomain are the only
	// accepted address kinds.
	DirectIPKindIPv4   = "ipv4"
	DirectIPKindIPv6   = "ipv6"
	DirectIPKindDomain = "domain"

	// DirectIPStatusPending is an application waiting for operator review.
	DirectIPStatusPending = "pending"
	// DirectIPStatusApproved is an approved application; it keeps the address
	// occupied.
	DirectIPStatusApproved = "approved"
	// DirectIPStatusRejected is a rejected application; its address lock is
	// released.
	DirectIPStatusRejected = "rejected"
	// DirectIPStatusCancelled is a user-cancelled application; its address lock
	// is released.
	DirectIPStatusCancelled = "cancelled"

	// DirectIPMaxAddressRunes bounds the stored address column (varchar(255)).
	DirectIPMaxAddressRunes = 255
	// DirectIPMaxNodeRunes bounds application and node-option names.
	DirectIPMaxNodeRunes = 50
	// DirectIPMaxNoteRunes bounds the applicant note (varchar(500)).
	DirectIPMaxNoteRunes = 500
	// DirectIPMaxRejectReasonRunes bounds the rejection reason (varchar(500)).
	DirectIPMaxRejectReasonRunes = 500
	// DirectIPMinTopUpCentsMax bounds the configured minimum cumulative top-up.
	DirectIPMinTopUpCentsMax int64 = 1_000_000_000_000
	// DirectIPMaxNodeOptions bounds the configured node option list.
	DirectIPMaxNodeOptions = 100
)

// DirectIPConfig is stored at direct_ip.config. Enabled defaults to false,
// MinTopUpCents to 0 and NodeOptions to an empty list (which means any node
// name is accepted; operators may still assign one at approval time).
type DirectIPConfig struct {
	Enabled       bool     `json:"enabled"`
	MinTopUpCents int64    `json:"min_topup_cents"`
	NodeOptions   []string `json:"node_options"`
}

// DirectIPApplication is one IP direct connection request. Kind is ipv4, ipv6
// or domain; Address is the normalized value (IPv4 dotted decimal, canonical
// compressed IPv6 or lower-case domain) so occupancy checks compare equal
// addresses written differently. ReviewedBy/ReviewedAt stay zero until an
// operator approves or rejects the row.
type DirectIPApplication struct {
	Id           int64  `json:"id" gorm:"primaryKey;autoIncrement"`
	UserId       int64  `json:"user_id" gorm:"not null;index:idx_direct_ip_user_status,priority:1"`
	Kind         string `json:"kind" gorm:"type:varchar(16);not null"`
	Address      string `json:"address" gorm:"type:varchar(255);not null;index:idx_direct_ip_address_status,priority:1"`
	Node         string `json:"node" gorm:"type:varchar(100);not null"`
	Note         string `json:"note" gorm:"type:varchar(500);not null"`
	Status       string `json:"status" gorm:"type:varchar(16);not null;index:idx_direct_ip_user_status,priority:2;index:idx_direct_ip_status_created,priority:1;index:idx_direct_ip_address_status,priority:2"`
	RejectReason string `json:"reject_reason" gorm:"type:varchar(500);not null"`
	ReviewedBy   int64  `json:"reviewed_by" gorm:"bigint;not null"`
	ReviewedAt   int64  `json:"reviewed_at" gorm:"bigint;not null"`
	CreatedAt    int64  `json:"created_at" gorm:"bigint;not null;index:idx_direct_ip_status_created,priority:2"`
	UpdatedAt    int64  `json:"updated_at" gorm:"bigint;not null"`
}

func (DirectIPApplication) TableName() string { return "mp_direct_ip_applications" }

// DirectIPAddress is the occupancy lock row of one normalized address. The
// address is the primary key; ApplicationId points at the pending or approved
// application holding it.
type DirectIPAddress struct {
	Address       string `json:"address" gorm:"type:varchar(255);primaryKey;not null"`
	ApplicationId int64  `json:"application_id" gorm:"bigint;not null;index:idx_direct_ip_addresses_application"`
	CreatedAt     int64  `json:"created_at" gorm:"bigint;not null"`
}

func (DirectIPAddress) TableName() string { return "mp_direct_ip_addresses" }

// DirectIPApplicationAdminView is one operator row with the applicant's
// username attached for support.
type DirectIPApplicationAdminView struct {
	DirectIPApplication
	Username string `json:"username"`
}

var (
	// ErrDirectIPNotConfigured means direct_ip.config is disabled.
	ErrDirectIPNotConfigured = errors.New("direct ip not configured")
	// ErrDirectIPIneligible means the user's cumulative successful top-ups are
	// below the configured minimum.
	ErrDirectIPIneligible = errors.New("direct ip ineligible")
	// ErrDirectIPPendingExists means the user already has a pending request.
	ErrDirectIPPendingExists = errors.New("direct ip pending exists")
	// ErrDirectIPAddressInUse means another pending or approved application
	// already holds the address.
	ErrDirectIPAddressInUse = errors.New("direct ip address in use")
	// ErrDirectIPApplicationNotFound means the application does not exist or
	// belongs to another user.
	ErrDirectIPApplicationNotFound = errors.New("direct ip application not found")
	// ErrDirectIPApplicationNotPending means the application has already left
	// the pending state.
	ErrDirectIPApplicationNotPending = errors.New("direct ip application not pending")
	// ErrDirectIPUserNotFound means the authenticated user row disappeared.
	ErrDirectIPUserNotFound = errors.New("direct ip user not found")

	// errDirectIPAddressLocked is internal: inserting the address lock lost a
	// race (or the lock row already existed), so the transaction is rolled back
	// and the caller classifies the conflict after the rollback.
	errDirectIPAddressLocked = errors.New("direct ip address locked")
)

var directIPApplicationStatuses = map[string]struct{}{
	DirectIPStatusPending:   {},
	DirectIPStatusApproved:  {},
	DirectIPStatusRejected:  {},
	DirectIPStatusCancelled: {},
}

// IsValidDirectIPApplicationStatus reports whether status is a known
// application state.
func IsValidDirectIPApplicationStatus(status string) bool {
	_, ok := directIPApplicationStatuses[status]
	return ok
}

// normalizeDirectIPNodeName trims a node name and reports whether it fits the
// 1..50 rune printable contract. Empty names are handled by the callers.
func normalizeDirectIPNodeName(raw string) (string, bool) {
	node := strings.TrimSpace(raw)
	if node == "" || utf8.RuneCountInString(node) > DirectIPMaxNodeRunes {
		return "", false
	}
	if strings.IndexFunc(node, func(r rune) bool { return r < 0x20 || r == 0x7f }) >= 0 {
		return "", false
	}
	return node, true
}

// normalizeDirectIPNode validates an optional application or approval node
// against the configured node options. An empty node means "unspecified"
// everywhere; a non-empty node must be a printable 1..50 rune name and, when
// node_options is non-empty, one of those options.
func normalizeDirectIPNode(raw string, nodeOptions []string) (string, error) {
	if strings.TrimSpace(raw) == "" {
		return "", nil
	}
	node, ok := normalizeDirectIPNodeName(raw)
	if !ok {
		return "", common.NewMessage("node must be 1 to {{max}} printable characters", map[string]any{"max": DirectIPMaxNodeRunes})
	}
	if len(nodeOptions) > 0 && !slices.Contains(nodeOptions, node) {
		return "", common.NewMessage("node must be one of the configured node options")
	}
	return node, nil
}

// normalizeDirectIPKind accepts ipv4, ipv6 or domain, ignoring case and
// surrounding whitespace.
func normalizeDirectIPKind(raw string) (string, error) {
	kind := strings.ToLower(strings.TrimSpace(raw))
	switch kind {
	case DirectIPKindIPv4, DirectIPKindIPv6, DirectIPKindDomain:
		return kind, nil
	default:
		return "", common.NewMessage("kind must be one of ipv4, ipv6, domain")
	}
}

// isValidDirectIPDomain enforces a lower-case ASCII host name: 2..253 bytes,
// at least two labels of 1..63 [a-z0-9-] characters that neither start nor end
// with a hyphen, and a final label of at least two characters containing a
// letter (so a bare numeric suffix like 123.456 is rejected and punycode TLDs
// are accepted). URLs, ports, paths, whitespace, control characters and
// non-ASCII characters all fail the label character check.
func isValidDirectIPDomain(domain string) bool {
	if len(domain) < 4 || len(domain) > 253 {
		return false
	}
	labels := strings.Split(domain, ".")
	if len(labels) < 2 {
		return false
	}
	for i, label := range labels {
		if len(label) == 0 || len(label) > 63 {
			return false
		}
		if label[0] == '-' || label[len(label)-1] == '-' {
			return false
		}
		for j := range len(label) {
			ch := label[j]
			if (ch < 'a' || ch > 'z') && (ch < '0' || ch > '9') && ch != '-' {
				return false
			}
		}
		if i == len(labels)-1 {
			if len(label) < 2 {
				return false
			}
			hasLetter := false
			for j := range len(label) {
				if label[j] >= 'a' && label[j] <= 'z' {
					hasLetter = true
					break
				}
			}
			if !hasLetter {
				return false
			}
		}
	}
	return true
}

// normalizeDirectIPAddress validates raw against kind and returns the stored
// canonical form. Surrounding or embedded whitespace is never trimmed: an
// address containing whitespace is invalid.
func normalizeDirectIPAddress(kind, raw string) (string, error) {
	if strings.TrimSpace(raw) == "" {
		return "", common.NewMessage("address is required")
	}
	if utf8.RuneCountInString(raw) > DirectIPMaxAddressRunes {
		return "", common.NewMessage("address must not exceed {{max}} characters", map[string]any{"max": DirectIPMaxAddressRunes})
	}
	switch kind {
	case DirectIPKindIPv4:
		ip := net.ParseIP(raw)
		// An IPv4-mapped IPv6 literal ("::ffff:192.0.2.1") also reports a
		// non-nil To4, so require the dotted form without a colon.
		if ip == nil || ip.To4() == nil || strings.Contains(raw, ":") {
			return "", common.NewMessage("address must be a valid IPv4 address")
		}
		return ip.To4().String(), nil
	case DirectIPKindIPv6:
		ip := net.ParseIP(raw)
		if ip == nil || ip.To4() != nil {
			return "", common.NewMessage("address must be a valid IPv6 address")
		}
		return ip.String(), nil
	case DirectIPKindDomain:
		domain := strings.ToLower(raw)
		if !isValidDirectIPDomain(domain) {
			return "", common.NewMessage("address must be a valid domain name")
		}
		return domain, nil
	default:
		return "", common.NewMessage("kind must be one of ipv4, ipv6, domain")
	}
}

// GetDirectIPConfig reads direct_ip.config from the in-memory option map. A
// missing or malformed value falls back to the disabled defaults; min is
// clamped to its valid range, node options are trimmed, de-duplicated, capped
// and invalid entries are dropped.
func GetDirectIPConfig() DirectIPConfig {
	common.OptionMapRWMutex.RLock()
	raw := common.OptionMap[DirectIPConfigOptionKey]
	common.OptionMapRWMutex.RUnlock()
	return parseDirectIPConfig(raw)
}

func parseDirectIPConfig(raw string) DirectIPConfig {
	config := DirectIPConfig{NodeOptions: []string{}}
	if strings.TrimSpace(raw) == "" {
		return config
	}
	if err := common.UnmarshalJsonStr(raw, &config); err != nil {
		return DirectIPConfig{NodeOptions: []string{}}
	}
	if config.MinTopUpCents < 0 {
		config.MinTopUpCents = 0
	}
	if config.MinTopUpCents > DirectIPMinTopUpCentsMax {
		config.MinTopUpCents = DirectIPMinTopUpCentsMax
	}
	options := make([]string, 0, len(config.NodeOptions))
	seen := make(map[string]bool, len(config.NodeOptions))
	for _, rawNode := range config.NodeOptions {
		node, ok := normalizeDirectIPNodeName(rawNode)
		if !ok || seen[node] {
			continue
		}
		seen[node] = true
		options = append(options, node)
		if len(options) >= DirectIPMaxNodeOptions {
			break
		}
	}
	config.NodeOptions = options
	return config
}

// ValidateDirectIPConfig enforces the strict write-side contract of the
// operator direct_ip.config value: min_topup_cents in [0, 1e12]; each node
// option trimmed, 1..50 printable runes, non-empty and de-duplicated (at most
// 100 after de-duplication). An empty node_options list is allowed and means
// any node name may be used.
func ValidateDirectIPConfig(config DirectIPConfig) (DirectIPConfig, error) {
	if config.MinTopUpCents < 0 {
		return DirectIPConfig{}, common.NewMessage("min_topup_cents must not be negative")
	}
	if config.MinTopUpCents > DirectIPMinTopUpCentsMax {
		return DirectIPConfig{}, common.NewMessage("min_topup_cents must not exceed {{max}}", map[string]any{"max": DirectIPMinTopUpCentsMax})
	}
	normalized := DirectIPConfig{
		Enabled:       config.Enabled,
		MinTopUpCents: config.MinTopUpCents,
		NodeOptions:   make([]string, 0, len(config.NodeOptions)),
	}
	seen := make(map[string]bool, len(config.NodeOptions))
	for i, rawNode := range config.NodeOptions {
		if strings.TrimSpace(rawNode) == "" {
			return DirectIPConfig{}, common.NewMessage("node_options must not contain empty values")
		}
		node, ok := normalizeDirectIPNodeName(rawNode)
		if !ok {
			return DirectIPConfig{}, common.NewMessage("node option at index {{index}} must be 1 to {{max}} printable characters",
				map[string]any{"index": i + 1, "max": DirectIPMaxNodeRunes})
		}
		if seen[node] {
			continue
		}
		seen[node] = true
		normalized.NodeOptions = append(normalized.NodeOptions, node)
	}
	if len(normalized.NodeOptions) > DirectIPMaxNodeOptions {
		return DirectIPConfig{}, common.NewMessage("node_options must not exceed {{max}} entries", map[string]any{"max": DirectIPMaxNodeOptions})
	}
	return normalized, nil
}

// SaveDirectIPConfig validates and persists direct_ip.config through the
// shared option path so the database and OptionMap stay in sync.
func SaveDirectIPConfig(config DirectIPConfig) (DirectIPConfig, error) {
	validated, err := ValidateDirectIPConfig(config)
	if err != nil {
		return DirectIPConfig{}, err
	}
	encoded, err := common.Marshal(validated)
	if err != nil {
		return DirectIPConfig{}, common.NewMessage("Failed to save IP direct connection config")
	}
	if err := UpdateOption(DirectIPConfigOptionKey, string(encoded)); err != nil {
		var message *common.Message
		if errors.As(err, &message) {
			return DirectIPConfig{}, message
		}
		common.SysError(common.LogText("failed to save IP direct connection config: %s", err.Error()))
		return DirectIPConfig{}, common.NewMessage("Failed to save IP direct connection config")
	}
	return validated, nil
}

// GetCumulativeTopUpCents sums the money (yuan) of the user's successful top-up
// orders and converts the total to cents exactly with decimal arithmetic:
// each float64 yuan value is read as its decimal value, summed, multiplied by
// 100 and rounded once to whole cents (half away from zero). Pending, failed
// and expired top-ups are excluded. Manual adjustments and other operations
// never change this value; an administrator completing a top-up creates a
// success top-up and therefore counts like any other successful top-up.
func GetCumulativeTopUpCents(userID int64) (int64, error) {
	var topUps []TopUp
	if err := DB.Select("money").Where("user_id = ? AND status = ?", userID, common.TopUpStatusSuccess).Find(&topUps).Error; err != nil {
		return 0, err
	}
	total := decimal.NewFromInt(0)
	for i := range topUps {
		total = total.Add(decimal.NewFromFloat(topUps[i].Money))
	}
	return total.Mul(decimal.NewFromInt(100)).Round(0).IntPart(), nil
}

// GetDirectIPUserOverview returns the caller's pending application (at most
// one) and the most recent approved application, either nil when absent.
func GetDirectIPUserOverview(userID int64) (pending *DirectIPApplication, approved *DirectIPApplication, err error) {
	var pendingRow DirectIPApplication
	err = DB.Where("user_id = ? AND status = ?", userID, DirectIPStatusPending).
		Order("created_at DESC, id DESC").Take(&pendingRow).Error
	if err == nil {
		pending = &pendingRow
	} else if !errors.Is(err, gorm.ErrRecordNotFound) {
		return nil, nil, err
	}
	var approvedRow DirectIPApplication
	err = DB.Where("user_id = ? AND status = ?", userID, DirectIPStatusApproved).
		Order("created_at DESC, id DESC").Take(&approvedRow).Error
	if err == nil {
		approved = &approvedRow
	} else if !errors.Is(err, gorm.ErrRecordNotFound) {
		return nil, nil, err
	}
	return pending, approved, nil
}

func directIPApplicationListQuery(userID int64, status string) *gorm.DB {
	query := DB.Model(&DirectIPApplication{})
	if userID > 0 {
		query = query.Where("user_id = ?", userID)
	}
	if status != "" {
		query = query.Where("status = ?", status)
	}
	return query
}

// ListDirectIPApplicationsByUser returns one page of a user's own
// applications, newest first.
func ListDirectIPApplicationsByUser(userID int64, status string, pageInfo *common.PageInfo) ([]DirectIPApplication, int64, error) {
	applications := make([]DirectIPApplication, 0)
	var total int64
	if err := directIPApplicationListQuery(userID, status).Count(&total).Error; err != nil {
		return nil, 0, err
	}
	start, ok := scPageStart(pageInfo, total)
	if !ok {
		return applications, total, nil
	}
	if err := directIPApplicationListQuery(userID, status).
		Order("created_at DESC, id DESC").
		Limit(pageInfo.GetPageSize()).
		Offset(start).
		Find(&applications).Error; err != nil {
		return nil, 0, err
	}
	return applications, total, nil
}

// ListDirectIPApplicationsAdmin returns one page of every application with the
// applicant's username attached for operator support, newest first.
func ListDirectIPApplicationsAdmin(status string, pageInfo *common.PageInfo) ([]DirectIPApplicationAdminView, int64, error) {
	views := make([]DirectIPApplicationAdminView, 0)
	var total int64
	if err := directIPApplicationListQuery(0, status).Count(&total).Error; err != nil {
		return nil, 0, err
	}
	start, ok := scPageStart(pageInfo, total)
	if !ok {
		return views, total, nil
	}
	applications := make([]DirectIPApplication, 0)
	if err := directIPApplicationListQuery(0, status).
		Order("created_at DESC, id DESC").
		Limit(pageInfo.GetPageSize()).
		Offset(start).
		Find(&applications).Error; err != nil {
		return nil, 0, err
	}
	ids := make([]int64, 0, len(applications))
	seen := make(map[int64]bool, len(applications))
	for i := range applications {
		if !seen[applications[i].UserId] {
			seen[applications[i].UserId] = true
			ids = append(ids, applications[i].UserId)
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
	for i := range applications {
		views = append(views, DirectIPApplicationAdminView{
			DirectIPApplication: applications[i],
			Username:            usernames[applications[i].UserId],
		})
	}
	return views, total, nil
}

// releaseDirectIPAddressTx deletes the lock row owned by one application. It
// matches both address and application id so a stale lock can never release
// another application's address.
func releaseDirectIPAddressTx(tx *gorm.DB, address string, applicationID int64) error {
	return tx.Where("address = ? AND application_id = ?", address, applicationID).Delete(&DirectIPAddress{}).Error
}

// createDirectIPApplicationTx inserts one pending application and its address
// lock in a single transaction. The user row is locked first so two concurrent
// requests of one user serialize on the pending check; the lock row primary key
// then decides a cross-user race for the same address. Any failure rolls back
// both rows, so a loser never leaves an application or an address lock behind.
func createDirectIPApplicationTx(userID int64, kind, address, node, note string) (*DirectIPApplication, error) {
	var created DirectIPApplication
	err := DB.Transaction(func(tx *gorm.DB) error {
		var user User
		err := lockForUpdate(tx).Select("id").Where("id = ?", userID).First(&user).Error
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return ErrDirectIPUserNotFound
		}
		if err != nil {
			return err
		}
		var pendingCount int64
		if err := tx.Model(&DirectIPApplication{}).
			Where("user_id = ? AND status = ?", userID, DirectIPStatusPending).
			Count(&pendingCount).Error; err != nil {
			return err
		}
		if pendingCount > 0 {
			return ErrDirectIPPendingExists
		}
		var existingLock DirectIPAddress
		err = tx.Where("address = ?", address).Take(&existingLock).Error
		if err == nil {
			return errDirectIPAddressLocked
		}
		if !errors.Is(err, gorm.ErrRecordNotFound) {
			return err
		}
		now := common.GetTimestamp()
		application := DirectIPApplication{
			UserId:    userID,
			Kind:      kind,
			Address:   address,
			Node:      node,
			Note:      note,
			Status:    DirectIPStatusPending,
			CreatedAt: now,
			UpdatedAt: now,
		}
		if err := tx.Create(&application).Error; err != nil {
			return err
		}
		lock := DirectIPAddress{Address: address, ApplicationId: application.Id, CreatedAt: now}
		if err := tx.Create(&lock).Error; err != nil {
			// The primary key rejection decided the race; rolling back removes
			// the application row inserted above.
			return errDirectIPAddressLocked
		}
		created = application
		return nil
	})
	if err != nil {
		return nil, err
	}
	return &created, nil
}

// classifyDirectIPAddressConflict runs after the creation transaction rolled
// back and reads the committed owner of the address. A nil conflict with a nil
// error means the lock vanished (the holder was cancelled/rejected between the
// rollback and the read), so the caller may retry once. A stale lock whose
// application is neither pending nor approved is deleted and treated the same.
func classifyDirectIPAddressConflict(userID int64, address string) (conflict, err error) {
	var lock DirectIPAddress
	lookupErr := DB.Where("address = ?", address).Take(&lock).Error
	if errors.Is(lookupErr, gorm.ErrRecordNotFound) {
		return nil, nil
	}
	if lookupErr != nil {
		return nil, lookupErr
	}
	var application DirectIPApplication
	lookupErr = DB.Where("id = ?", lock.ApplicationId).Take(&application).Error
	if errors.Is(lookupErr, gorm.ErrRecordNotFound) {
		return ErrDirectIPAddressInUse, nil
	}
	if lookupErr != nil {
		return nil, lookupErr
	}
	if application.Status != DirectIPStatusPending && application.Status != DirectIPStatusApproved {
		cleanupErr := DB.Where("address = ? AND application_id = ?", address, lock.ApplicationId).Delete(&DirectIPAddress{}).Error
		if cleanupErr != nil {
			return nil, cleanupErr
		}
		return nil, nil
	}
	if application.Status == DirectIPStatusPending && application.UserId == userID {
		return ErrDirectIPPendingExists, nil
	}
	return ErrDirectIPAddressInUse, nil
}

// RequestDirectIPApplication creates one pending application. It enforces, in
// order: config enabled, cumulative top-up eligibility, kind/address/node/note
// validation, then inside one transaction the one-pending-per-user rule and the
// one-pending-or-approved-application-per-address rule.
func RequestDirectIPApplication(userID int64, kind, rawAddress, rawNode, rawNote string) (*DirectIPApplication, error) {
	config := GetDirectIPConfig()
	if !config.Enabled {
		return nil, ErrDirectIPNotConfigured
	}
	cumulative, err := GetCumulativeTopUpCents(userID)
	if err != nil {
		return nil, err
	}
	if cumulative < config.MinTopUpCents {
		return nil, ErrDirectIPIneligible
	}
	normalizedKind, err := normalizeDirectIPKind(kind)
	if err != nil {
		return nil, err
	}
	address, err := normalizeDirectIPAddress(normalizedKind, rawAddress)
	if err != nil {
		return nil, err
	}
	node, err := normalizeDirectIPNode(rawNode, config.NodeOptions)
	if err != nil {
		return nil, err
	}
	note := strings.TrimSpace(rawNote)
	if utf8.RuneCountInString(note) > DirectIPMaxNoteRunes {
		return nil, common.NewMessage("note must not exceed {{max}} characters", map[string]any{"max": DirectIPMaxNoteRunes})
	}
	for range 2 {
		application, err := createDirectIPApplicationTx(userID, normalizedKind, address, node, note)
		if err == nil {
			return application, nil
		}
		if !errors.Is(err, errDirectIPAddressLocked) {
			return nil, err
		}
		conflict, classifyErr := classifyDirectIPAddressConflict(userID, address)
		if classifyErr != nil {
			return nil, classifyErr
		}
		if conflict != nil {
			return nil, conflict
		}
	}
	return nil, ErrDirectIPAddressInUse
}

// CancelDirectIPApplication cancels one pending application owned by userID
// and releases its address lock in the same transaction. A missing application
// and another user's application both answer ErrDirectIPApplicationNotFound;
// a non-pending application answers ErrDirectIPApplicationNotPending.
func CancelDirectIPApplication(userID, applicationID int64) (*DirectIPApplication, error) {
	var updated DirectIPApplication
	err := DB.Transaction(func(tx *gorm.DB) error {
		var application DirectIPApplication
		err := lockForUpdate(tx).Where("id = ?", applicationID).First(&application).Error
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return ErrDirectIPApplicationNotFound
		}
		if err != nil {
			return err
		}
		if application.UserId != userID {
			return ErrDirectIPApplicationNotFound
		}
		if application.Status != DirectIPStatusPending {
			return ErrDirectIPApplicationNotPending
		}
		now := common.GetTimestamp()
		result := tx.Model(&DirectIPApplication{}).
			Where("id = ? AND user_id = ? AND status = ?", applicationID, userID, DirectIPStatusPending).
			Updates(map[string]any{"status": DirectIPStatusCancelled, "updated_at": now})
		if result.Error != nil {
			return result.Error
		}
		if result.RowsAffected != 1 {
			return ErrDirectIPApplicationNotPending
		}
		if err := releaseDirectIPAddressTx(tx, application.Address, application.Id); err != nil {
			return err
		}
		application.Status = DirectIPStatusCancelled
		application.UpdatedAt = now
		updated = application
		return nil
	})
	if err != nil {
		return nil, err
	}
	return &updated, nil
}

// ApproveDirectIPApplication approves one pending application. An optional
// override node replaces the requested node; an empty override keeps the
// requested node. The resulting node, when non-empty, must be a printable
// 1..50 rune name and a member of the current node_options when that list is
// non-empty. The address lock is kept because approved addresses stay occupied.
func ApproveDirectIPApplication(applicationID, operatorID int64, rawNode string) (*DirectIPApplication, error) {
	config := GetDirectIPConfig()
	override := strings.TrimSpace(rawNode)
	var updated DirectIPApplication
	err := DB.Transaction(func(tx *gorm.DB) error {
		var application DirectIPApplication
		err := lockForUpdate(tx).Where("id = ?", applicationID).First(&application).Error
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return ErrDirectIPApplicationNotFound
		}
		if err != nil {
			return err
		}
		if application.Status != DirectIPStatusPending {
			return ErrDirectIPApplicationNotPending
		}
		node := override
		if node == "" {
			node = application.Node
		}
		if node != "" {
			validatedNode, err := normalizeDirectIPNode(node, config.NodeOptions)
			if err != nil {
				return err
			}
			node = validatedNode
		}
		now := common.GetTimestamp()
		result := tx.Model(&DirectIPApplication{}).
			Where("id = ? AND status = ?", applicationID, DirectIPStatusPending).
			Updates(map[string]any{
				"status":      DirectIPStatusApproved,
				"node":        node,
				"reviewed_by": operatorID,
				"reviewed_at": now,
				"updated_at":  now,
			})
		if result.Error != nil {
			return result.Error
		}
		if result.RowsAffected != 1 {
			return ErrDirectIPApplicationNotPending
		}
		application.Status = DirectIPStatusApproved
		application.Node = node
		application.ReviewedBy = operatorID
		application.ReviewedAt = now
		application.UpdatedAt = now
		updated = application
		return nil
	})
	if err != nil {
		return nil, err
	}
	return &updated, nil
}

// RejectDirectIPApplication rejects one pending application with an optional
// reason (trimmed, up to 500 runes) and releases its address lock in the same
// transaction. A repeated or concurrent rejection loses the status
// compare-and-swap and answers ErrDirectIPApplicationNotPending.
func RejectDirectIPApplication(applicationID, operatorID int64, rawReason string) (*DirectIPApplication, error) {
	reason := strings.TrimSpace(rawReason)
	if utf8.RuneCountInString(reason) > DirectIPMaxRejectReasonRunes {
		return nil, common.NewMessage("note must not exceed {{max}} characters", map[string]any{"max": DirectIPMaxRejectReasonRunes})
	}
	var updated DirectIPApplication
	err := DB.Transaction(func(tx *gorm.DB) error {
		var application DirectIPApplication
		err := lockForUpdate(tx).Where("id = ?", applicationID).First(&application).Error
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return ErrDirectIPApplicationNotFound
		}
		if err != nil {
			return err
		}
		if application.Status != DirectIPStatusPending {
			return ErrDirectIPApplicationNotPending
		}
		now := common.GetTimestamp()
		result := tx.Model(&DirectIPApplication{}).
			Where("id = ? AND status = ?", applicationID, DirectIPStatusPending).
			Updates(map[string]any{
				"status":        DirectIPStatusRejected,
				"reject_reason": reason,
				"reviewed_by":   operatorID,
				"reviewed_at":   now,
				"updated_at":    now,
			})
		if result.Error != nil {
			return result.Error
		}
		if result.RowsAffected != 1 {
			return ErrDirectIPApplicationNotPending
		}
		if err := releaseDirectIPAddressTx(tx, application.Address, application.Id); err != nil {
			return err
		}
		application.Status = DirectIPStatusRejected
		application.RejectReason = reason
		application.ReviewedBy = operatorID
		application.ReviewedAt = now
		application.UpdatedAt = now
		updated = application
		return nil
	})
	if err != nil {
		return nil, err
	}
	return &updated, nil
}
