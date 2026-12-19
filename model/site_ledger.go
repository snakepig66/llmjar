package model

import (
	"errors"
	"strings"

	"github.com/QuantumNous/new-api/common"

	"gorm.io/gorm"
)

const (
	// SiteLedgerCategoryNameMaxLength matches the varchar(100) category name
	// column and is counted in Unicode code points.
	SiteLedgerCategoryNameMaxLength = 100
	// SiteLedgerNoteMaxLength matches the varchar(500) note column and is
	// counted in Unicode code points.
	SiteLedgerNoteMaxLength = 500
	// SiteLedgerMaxAbsAmountCents bounds a single ledger amount to ±10^12
	// cents (ten billion currency units) so aggregates stay well inside the
	// signed 64-bit integer range used by every supported database.
	SiteLedgerMaxAbsAmountCents int64 = 1_000_000_000_000
)

var (
	ErrSiteLedgerCategoryNotFound   = errors.New("site ledger category not found")
	ErrSiteLedgerEntryNotFound      = errors.New("site ledger entry not found")
	ErrSiteLedgerCategoryNameExists = errors.New("site ledger category name already exists")
	ErrSiteLedgerCategoryInUse      = errors.New("site ledger category is in use by ledger entries")
)

// SiteLedgerCategory groups site ledger entries for operator accounting.
// SortOrder is written explicitly by every create/update path (with a database
// default of 0 for any external insert), and Name carries the unique index that
// enforces cross-dialect uniqueness in addition to the code-level check.
type SiteLedgerCategory struct {
	Id        int    `json:"id" gorm:"primaryKey;autoIncrement"`
	Name      string `json:"name" gorm:"type:varchar(100);not null;uniqueIndex:idx_site_ledger_categories_name"`
	SortOrder int    `json:"sort_order" gorm:"not null;default:0"`
	CreatedAt int64  `json:"created_at" gorm:"bigint;not null"`
	UpdatedAt int64  `json:"updated_at" gorm:"bigint;not null"`
}

func (SiteLedgerCategory) TableName() string {
	return "site_ledger_categories"
}

// SiteLedgerEntry is one operator-recorded income or expense. AmountCents is a
// signed integer count of cents: positive is income, negative is expense. It is
// never a float, so sums on every dialect stay exact.
type SiteLedgerEntry struct {
	Id          int    `json:"id" gorm:"primaryKey;autoIncrement"`
	CategoryId  int    `json:"category_id" gorm:"not null;index:idx_site_ledger_entries_category_id"`
	AmountCents int64  `json:"amount_cents" gorm:"bigint;not null"`
	OccurredAt  int64  `json:"occurred_at" gorm:"bigint;not null;index:idx_site_ledger_entries_occurred_at"`
	Note        string `json:"note" gorm:"type:varchar(500);not null"`
	CreatedBy   int    `json:"created_by" gorm:"not null"`
	CreatedAt   int64  `json:"created_at" gorm:"bigint;not null"`
	UpdatedAt   int64  `json:"updated_at" gorm:"bigint;not null"`
}

func (SiteLedgerEntry) TableName() string {
	return "site_ledger_entries"
}

// SiteLedgerEntryView is an entry with its category name for list and write
// responses. The category name is joined from site_ledger_categories; callers
// that only have an entry should use the model returned by a write method.
type SiteLedgerEntryView struct {
	Id           int    `json:"id"`
	CategoryId   int    `json:"category_id"`
	CategoryName string `json:"category_name"`
	AmountCents  int64  `json:"amount_cents"`
	OccurredAt   int64  `json:"occurred_at"`
	Note         string `json:"note"`
	CreatedBy    int    `json:"created_by"`
	CreatedAt    int64  `json:"created_at"`
	UpdatedAt    int64  `json:"updated_at"`
}

// SiteLedgerEntryFilter selects entries for both the list and the summary so
// the two views always agree on the same time window and category/keyword.
// From and To are inclusive Unix-second bounds; nil means unbounded.
type SiteLedgerEntryFilter struct {
	CategoryId int
	Keyword    string
	From       *int64
	To         *int64
}

// SiteLedgerSummary aggregates filtered entries. Income and expense are
// reported as non-negative magnitudes and NetCents is income minus expense
// (the signed sum of amount_cents).
type SiteLedgerSummary struct {
	TotalCount        int64 `json:"total_count" gorm:"column:total_count"`
	TotalIncomeCents  int64 `json:"total_income_cents" gorm:"column:total_income_cents"`
	TotalExpenseCents int64 `json:"total_expense_cents" gorm:"column:total_expense_cents"`
	NetCents          int64 `json:"net_cents" gorm:"column:net_cents"`
}

// siteLedgerCategoryNameTaken reports whether a category other than excludeId
// already uses name. The LOWER comparison makes uniqueness behave the same on
// PostgreSQL/SQLite as on MySQL's case-insensitive utf8mb4_unicode_ci indexes;
// the unique index still guards exact duplicates under concurrency.
func siteLedgerCategoryNameTaken(db *gorm.DB, name string, excludeId int) (bool, error) {
	query := db.Model(&SiteLedgerCategory{}).Where("LOWER(name) = LOWER(?)", name)
	if excludeId > 0 {
		query = query.Where("id <> ?", excludeId)
	}
	var count int64
	if err := query.Count(&count).Error; err != nil {
		return false, err
	}
	return count > 0, nil
}

// siteLedgerEntryFilterQuery applies the shared entry filters to a joined
// entries/categories query.
func siteLedgerEntryFilterQuery(filter SiteLedgerEntryFilter) *gorm.DB {
	query := DB.Table("site_ledger_entries AS e").
		Joins("LEFT JOIN site_ledger_categories AS c ON c.id = e.category_id")
	if filter.CategoryId > 0 {
		query = query.Where("e.category_id = ?", filter.CategoryId)
	}
	if filter.Keyword != "" {
		// Escape LIKE metacharacters so an operator searching for a literal
		// "%" or "_" does not turn it into a wildcard. "!" is used as the escape
		// character because ESCAPE '!' is a plain one-character literal on
		// SQLite, MySQL and PostgreSQL alike, whereas a backslash literal is
		// parsed differently by each dialect.
		var pattern strings.Builder
		pattern.WriteByte('%')
		for _, r := range filter.Keyword {
			if r == '!' || r == '%' || r == '_' {
				pattern.WriteByte('!')
			}
			pattern.WriteRune(r)
		}
		pattern.WriteByte('%')
		query = query.Where(
			"(LOWER(e.note) LIKE ? ESCAPE '!' OR LOWER(c.name) LIKE ? ESCAPE '!')",
			pattern.String(), pattern.String(),
		)
	}
	if filter.From != nil {
		query = query.Where("e.occurred_at >= ?", *filter.From)
	}
	if filter.To != nil {
		query = query.Where("e.occurred_at <= ?", *filter.To)
	}
	return query
}

func newSiteLedgerEntryView(entry *SiteLedgerEntry, categoryName string) SiteLedgerEntryView {
	return SiteLedgerEntryView{
		Id:           entry.Id,
		CategoryId:   entry.CategoryId,
		CategoryName: categoryName,
		AmountCents:  entry.AmountCents,
		OccurredAt:   entry.OccurredAt,
		Note:         entry.Note,
		CreatedBy:    entry.CreatedBy,
		CreatedAt:    entry.CreatedAt,
		UpdatedAt:    entry.UpdatedAt,
	}
}

// ListSiteLedgerCategories returns every category ordered by sort_order and id.
func ListSiteLedgerCategories() ([]SiteLedgerCategory, error) {
	categories := make([]SiteLedgerCategory, 0)
	err := DB.Order("sort_order ASC, id ASC").Find(&categories).Error
	return categories, err
}

// CreateSiteLedgerCategory stores a trimmed, validated category name and
// returns ErrSiteLedgerCategoryNameExists when the name is taken.
func CreateSiteLedgerCategory(name string, sortOrder int) (*SiteLedgerCategory, error) {
	taken, err := siteLedgerCategoryNameTaken(DB, name, 0)
	if err != nil {
		return nil, err
	}
	if taken {
		return nil, ErrSiteLedgerCategoryNameExists
	}
	now := common.GetTimestamp()
	category := &SiteLedgerCategory{
		Name:      name,
		SortOrder: sortOrder,
		CreatedAt: now,
		UpdatedAt: now,
	}
	if err := DB.Create(category).Error; err != nil {
		// A concurrent insert can win the unique index between the check and
		// the insert; translate that race into the same conflict error.
		if taken, checkErr := siteLedgerCategoryNameTaken(DB, name, 0); checkErr == nil && taken {
			return nil, ErrSiteLedgerCategoryNameExists
		}
		return nil, err
	}
	return category, nil
}

// UpdateSiteLedgerCategory applies the provided fields only. A nil field keeps
// the stored value, and when both are nil the existing row is returned without
// writing (so updated_at is not bumped by an empty update).
func UpdateSiteLedgerCategory(id int, name *string, sortOrder *int) (*SiteLedgerCategory, error) {
	var category SiteLedgerCategory
	err := DB.Transaction(func(tx *gorm.DB) error {
		if err := lockForUpdate(tx).First(&category, id).Error; err != nil {
			if errors.Is(err, gorm.ErrRecordNotFound) {
				return ErrSiteLedgerCategoryNotFound
			}
			return err
		}
		if name == nil && sortOrder == nil {
			return nil
		}
		updates := map[string]any{}
		if name != nil {
			taken, err := siteLedgerCategoryNameTaken(tx, *name, id)
			if err != nil {
				return err
			}
			if taken {
				return ErrSiteLedgerCategoryNameExists
			}
			updates["name"] = *name
			category.Name = *name
		}
		if sortOrder != nil {
			updates["sort_order"] = *sortOrder
			category.SortOrder = *sortOrder
		}
		updatedAt := common.GetTimestamp()
		updates["updated_at"] = updatedAt
		if err := tx.Model(&SiteLedgerCategory{}).Where("id = ?", id).Updates(updates).Error; err != nil {
			if name != nil {
				if taken, checkErr := siteLedgerCategoryNameTaken(DB, *name, id); checkErr == nil && taken {
					return ErrSiteLedgerCategoryNameExists
				}
			}
			return err
		}
		category.UpdatedAt = updatedAt
		return nil
	})
	if err != nil {
		return nil, err
	}
	return &category, nil
}

// DeleteSiteLedgerCategory removes a category only when no entry references it.
// The category row is locked first so a concurrent entry insert into the same
// category cannot commit between the reference count and the delete.
func DeleteSiteLedgerCategory(id int) error {
	return DB.Transaction(func(tx *gorm.DB) error {
		var category SiteLedgerCategory
		if err := lockForUpdate(tx).First(&category, id).Error; err != nil {
			if errors.Is(err, gorm.ErrRecordNotFound) {
				return ErrSiteLedgerCategoryNotFound
			}
			return err
		}
		var referenceCount int64
		if err := tx.Model(&SiteLedgerEntry{}).Where("category_id = ?", id).Count(&referenceCount).Error; err != nil {
			return err
		}
		if referenceCount > 0 {
			return ErrSiteLedgerCategoryInUse
		}
		return tx.Delete(&SiteLedgerCategory{}, id).Error
	})
}

// ListSiteLedgerEntries returns one page of filtered entries ordered by
// occurred_at DESC, id DESC, together with the filtered total.
func ListSiteLedgerEntries(filter SiteLedgerEntryFilter, pageInfo *common.PageInfo) ([]SiteLedgerEntryView, int64, error) {
	entries := make([]SiteLedgerEntryView, 0)
	var total int64
	if err := siteLedgerEntryFilterQuery(filter).Count(&total).Error; err != nil {
		return nil, 0, err
	}
	start := pageInfo.GetStartIdx()
	if total == 0 || pageInfo.GetPageSize() <= 0 || start < 0 || start >= int(total) {
		return entries, total, nil
	}
	err := siteLedgerEntryFilterQuery(filter).
		Select("e.*, c.name AS category_name").
		Order("e.occurred_at DESC, e.id DESC").
		Limit(pageInfo.GetPageSize()).
		Offset(pageInfo.GetStartIdx()).
		Scan(&entries).Error
	if err != nil {
		return nil, 0, err
	}
	return entries, total, nil
}

// CreateSiteLedgerEntry inserts an entry after locking its category so the
// category cannot be deleted concurrently. createdBy comes from the
// authenticated operator session, never from the request body.
func CreateSiteLedgerEntry(categoryId int, amountCents, occurredAt int64, note string, createdBy int) (*SiteLedgerEntryView, error) {
	var view SiteLedgerEntryView
	err := DB.Transaction(func(tx *gorm.DB) error {
		var category SiteLedgerCategory
		if err := lockForUpdate(tx).First(&category, categoryId).Error; err != nil {
			if errors.Is(err, gorm.ErrRecordNotFound) {
				return ErrSiteLedgerCategoryNotFound
			}
			return err
		}
		now := common.GetTimestamp()
		entry := &SiteLedgerEntry{
			CategoryId:  categoryId,
			AmountCents: amountCents,
			OccurredAt:  occurredAt,
			Note:        note,
			CreatedBy:   createdBy,
			CreatedAt:   now,
			UpdatedAt:   now,
		}
		if err := tx.Create(entry).Error; err != nil {
			return err
		}
		view = newSiteLedgerEntryView(entry, category.Name)
		return nil
	})
	if err != nil {
		return nil, err
	}
	return &view, nil
}

// UpdateSiteLedgerEntry replaces the editable fields of an entry. The entry
// must exist and the target category must exist; created_by is not changed.
func UpdateSiteLedgerEntry(id, categoryId int, amountCents, occurredAt int64, note string) (*SiteLedgerEntryView, error) {
	var view SiteLedgerEntryView
	err := DB.Transaction(func(tx *gorm.DB) error {
		var entry SiteLedgerEntry
		if err := lockForUpdate(tx).First(&entry, id).Error; err != nil {
			if errors.Is(err, gorm.ErrRecordNotFound) {
				return ErrSiteLedgerEntryNotFound
			}
			return err
		}
		var category SiteLedgerCategory
		if err := lockForUpdate(tx).First(&category, categoryId).Error; err != nil {
			if errors.Is(err, gorm.ErrRecordNotFound) {
				return ErrSiteLedgerCategoryNotFound
			}
			return err
		}
		updatedAt := common.GetTimestamp()
		if err := tx.Model(&SiteLedgerEntry{}).Where("id = ?", id).Updates(map[string]any{
			"category_id":  categoryId,
			"amount_cents": amountCents,
			"occurred_at":  occurredAt,
			"note":         note,
			"updated_at":   updatedAt,
		}).Error; err != nil {
			return err
		}
		entry.CategoryId = categoryId
		entry.AmountCents = amountCents
		entry.OccurredAt = occurredAt
		entry.Note = note
		entry.UpdatedAt = updatedAt
		view = newSiteLedgerEntryView(&entry, category.Name)
		return nil
	})
	if err != nil {
		return nil, err
	}
	return &view, nil
}

// DeleteSiteLedgerEntry removes one entry.
func DeleteSiteLedgerEntry(id int) error {
	result := DB.Where("id = ?", id).Delete(&SiteLedgerEntry{})
	if result.Error != nil {
		return result.Error
	}
	if result.RowsAffected == 0 {
		return ErrSiteLedgerEntryNotFound
	}
	return nil
}

// GetSiteLedgerSummary aggregates every entry matching filter. The income and
// expense components use CASE rather than database-specific functions, so the
// same SQL runs on SQLite, MySQL and PostgreSQL.
func GetSiteLedgerSummary(filter SiteLedgerEntryFilter) (*SiteLedgerSummary, error) {
	summary := &SiteLedgerSummary{}
	err := siteLedgerEntryFilterQuery(filter).
		Select(
			"COUNT(*) AS total_count, " +
				"COALESCE(SUM(CASE WHEN e.amount_cents > 0 THEN e.amount_cents ELSE 0 END), 0) AS total_income_cents, " +
				"COALESCE(SUM(CASE WHEN e.amount_cents < 0 THEN -e.amount_cents ELSE 0 END), 0) AS total_expense_cents, " +
				"COALESCE(SUM(e.amount_cents), 0) AS net_cents",
		).
		Scan(summary).Error
	if err != nil {
		return nil, err
	}
	return summary, nil
}
