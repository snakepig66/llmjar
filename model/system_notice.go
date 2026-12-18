package model

import (
	"github.com/QuantumNous/new-api/common"

	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

// SystemNoticeMaxContentLength is the maximum notice content length in
// Unicode code points. TEXT holds the worst case (5000 four-byte runes =
// 20,000 bytes) comfortably on MySQL, whose TEXT column caps at 64 KiB.
const SystemNoticeMaxContentLength = 5000

// SystemNotice is a public system announcement. Pinned notices appear in the
// console until a signed-in user marks them read. UpdatedAt is the notice
// version: every edit bumps it monotonically, so reads recorded against the
// previous version stop counting.
type SystemNotice struct {
	Id        int    `json:"id" gorm:"primaryKey;autoIncrement"`
	Content   string `json:"content" gorm:"type:text;not null"`
	IsPinned  bool   `json:"is_pinned" gorm:"not null"`
	CreatedAt int64  `json:"created_at" gorm:"bigint;not null"`
	UpdatedAt int64  `json:"updated_at" gorm:"bigint;not null;index:idx_system_notices_updated_at"`
}

func (SystemNotice) TableName() string {
	return "system_notices"
}

// SystemNoticeRead is the version of one notice a user has read. The unique
// index makes the pinned-read endpoint an idempotent upsert per user and notice.
type SystemNoticeRead struct {
	Id            int   `json:"id" gorm:"primaryKey;autoIncrement"`
	UserId        int   `json:"user_id" gorm:"not null;uniqueIndex:idx_system_notice_reads_user_notice,priority:1"`
	NoticeId      int   `json:"notice_id" gorm:"not null;uniqueIndex:idx_system_notice_reads_user_notice,priority:2;index:idx_system_notice_reads_notice_id"`
	ReadUpdatedAt int64 `json:"read_updated_at" gorm:"bigint;not null"`
}

func (SystemNoticeRead) TableName() string {
	return "system_notice_reads"
}

// nextSystemNoticeUpdatedAt returns a timestamp strictly greater than previous
// so a read recorded for the old version never hides the new one, even when two
// edits land within the same second.
func nextSystemNoticeUpdatedAt(previous int64) int64 {
	now := common.GetTimestamp()
	if now <= previous {
		return previous + 1
	}
	return now
}

// ListSystemNotices returns every notice with pinned ones first, then newest
// first.
func ListSystemNotices() ([]SystemNotice, error) {
	notices := make([]SystemNotice, 0)
	err := DB.Order("is_pinned DESC, updated_at DESC, id DESC").Find(&notices).Error
	return notices, err
}

// GetUnreadPinnedSystemNotices returns the pinned notices that userID has not
// read at their current version. Reading another user's rows is impossible:
// the join is filtered by the supplied userID and the caller takes it only from
// the authenticated session.
func GetUnreadPinnedSystemNotices(userID int) ([]SystemNotice, error) {
	notices := make([]SystemNotice, 0)
	err := DB.Table("system_notices AS n").
		Select("n.*").
		Joins("LEFT JOIN system_notice_reads AS r ON r.notice_id = n.id AND r.user_id = ?", userID).
		Where("n.is_pinned = ?", true).
		Where("r.id IS NULL OR r.read_updated_at < n.updated_at").
		Order("n.updated_at DESC, n.id DESC").
		Find(&notices).Error
	return notices, err
}

// GetSystemNotice returns one notice, or gorm.ErrRecordNotFound.
func GetSystemNotice(id int) (*SystemNotice, error) {
	var notice SystemNotice
	if err := DB.First(&notice, id).Error; err != nil {
		return nil, err
	}
	return &notice, nil
}

// CreateSystemNotice stores a notice with explicit timestamps and pin state;
// the boolean column has no database default, so it is always written here.
func CreateSystemNotice(content string, isPinned bool) (*SystemNotice, error) {
	now := common.GetTimestamp()
	notice := &SystemNotice{
		Content:   content,
		IsPinned:  isPinned,
		CreatedAt: now,
		UpdatedAt: now,
	}
	if err := DB.Create(notice).Error; err != nil {
		return nil, err
	}
	return notice, nil
}

// UpdateSystemNotice rewrites content and pin state and bumps UpdatedAt so
// earlier reads of this notice become unread again.
func UpdateSystemNotice(id int, content string, isPinned bool) (*SystemNotice, error) {
	var notice SystemNotice
	err := DB.Transaction(func(tx *gorm.DB) error {
		if err := lockForUpdate(tx).First(&notice, id).Error; err != nil {
			return err
		}
		updatedAt := nextSystemNoticeUpdatedAt(notice.UpdatedAt)
		if err := tx.Model(&SystemNotice{}).Where("id = ?", id).Updates(map[string]any{
			"content":    content,
			"is_pinned":  isPinned,
			"updated_at": updatedAt,
		}).Error; err != nil {
			return err
		}
		notice.Content = content
		notice.IsPinned = isPinned
		notice.UpdatedAt = updatedAt
		return nil
	})
	if err != nil {
		return nil, err
	}
	return &notice, nil
}

// UpdateSystemNoticePinned changes only the pin state. A real state change
// bumps UpdatedAt (so pinning a notice notifies users again); an idempotent
// request that repeats the current state leaves the version untouched.
func UpdateSystemNoticePinned(id int, isPinned bool) (*SystemNotice, error) {
	var notice SystemNotice
	err := DB.Transaction(func(tx *gorm.DB) error {
		if err := lockForUpdate(tx).First(&notice, id).Error; err != nil {
			return err
		}
		if notice.IsPinned == isPinned {
			return nil
		}
		updatedAt := nextSystemNoticeUpdatedAt(notice.UpdatedAt)
		if err := tx.Model(&SystemNotice{}).Where("id = ?", id).Updates(map[string]any{
			"is_pinned":  isPinned,
			"updated_at": updatedAt,
		}).Error; err != nil {
			return err
		}
		notice.IsPinned = isPinned
		notice.UpdatedAt = updatedAt
		return nil
	})
	if err != nil {
		return nil, err
	}
	return &notice, nil
}

// DeleteSystemNotice removes a notice and every user's read record for it.
func DeleteSystemNotice(id int) error {
	return DB.Transaction(func(tx *gorm.DB) error {
		result := tx.Where("id = ?", id).Delete(&SystemNotice{})
		if result.Error != nil {
			return result.Error
		}
		if result.RowsAffected == 0 {
			return gorm.ErrRecordNotFound
		}
		return tx.Where("notice_id = ?", id).Delete(&SystemNoticeRead{}).Error
	})
}

// MarkSystemNoticePinnedRead records that userID has read the notice's
// current version. The state written is the server's current UpdatedAt, never
// a client timestamp; the CASE keeps an out-of-order concurrent request from
// moving the read version backwards. Returns gorm.ErrRecordNotFound when the
// notice does not exist.
func MarkSystemNoticePinnedRead(userID, noticeID int) (*SystemNotice, error) {
	notice, err := GetSystemNotice(noticeID)
	if err != nil {
		return nil, err
	}
	read := &SystemNoticeRead{
		UserId:        userID,
		NoticeId:      noticeID,
		ReadUpdatedAt: notice.UpdatedAt,
	}
	err = DB.Clauses(clause.OnConflict{
		Columns: []clause.Column{{Name: "user_id"}, {Name: "notice_id"}},
		DoUpdates: clause.Assignments(map[string]any{
			"read_updated_at": gorm.Expr(
				// Qualify the target column: PostgreSQL sees both the target row
				// and EXCLUDED in ON CONFLICT DO UPDATE, so an unqualified name
				// is ambiguous. The bare table name is valid on all three dialects.
				"CASE WHEN system_notice_reads.read_updated_at < ? THEN ? ELSE system_notice_reads.read_updated_at END",
				notice.UpdatedAt, notice.UpdatedAt,
			),
		}),
	}).Create(read).Error
	if err != nil {
		return nil, err
	}
	return notice, nil
}
