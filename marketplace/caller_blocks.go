package marketplace

import (
	"errors"
	"net/http"
	"slices"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"github.com/QuantumNous/new-api/common"
)

// ListingCallerBlock is one seller's per-listing blocklist entry for an
// anonymous buyer code (ShareLLM contributor caller-blocks). The code is the
// seller-scoped HMAC alias the seller sees in their records, so blocking it
// never reveals the buyer's real identity and does not affect other sellers.
type ListingCallerBlock struct {
	ID        int64     `gorm:"primaryKey" json:"id"`
	ListingID int64     `gorm:"not null;uniqueIndex:idx_mp_listing_caller_block" json:"listing_id"`
	SellerID  int64     `gorm:"not null;index" json:"-"`
	BuyerCode string    `gorm:"type:varchar(8);not null;uniqueIndex:idx_mp_listing_caller_block" json:"buyer_code"`
	Note      string    `gorm:"type:varchar(255);not null;default:''" json:"note"`
	CreatedAt time.Time `json:"created_at"`
}

// TableName pins the table name; GORM's default would be plural of the struct
// name, which does not follow the mp_ prefix used by every marketplace table.
func (ListingCallerBlock) TableName() string { return "mp_listing_caller_blocks" }

// normalizeCallerBlockCode validates the seller-visible anonymous buyer code:
// exactly eight lower-case hexadecimal characters (matches AnonBuyerCode).
func normalizeCallerBlockCode(raw string) (string, bool) {
	code := strings.ToLower(strings.TrimSpace(raw))
	if len(code) != 8 {
		return "", false
	}
	for i := 0; i < len(code); i++ {
		c := code[i]
		if (c < '0' || c > '9') && (c < 'a' || c > 'f') {
			return "", false
		}
	}
	return code, true
}

// callerBlockedListingIDs returns the listing ids blocked by the buyer's
// seller-scoped code. It is called once per selection so filtering all
// candidates costs one query. A missing secret or non-positive buyer id
// disables the filter rather than failing selection.
func callerBlockedListingIDs(db *gorm.DB, in SelectInput, rows []Listing) map[int64]struct{} {
	out := make(map[int64]struct{})
	if db == nil || in.BuyerID <= 0 || len(anonSecret) == 0 {
		return out
	}
	sellerIDs := make([]int64, 0, len(rows))
	for i := range rows {
		if !slices.Contains(sellerIDs, rows[i].SellerID) {
			sellerIDs = append(sellerIDs, rows[i].SellerID)
		}
	}
	if len(sellerIDs) == 0 {
		return out
	}
	var blocks []ListingCallerBlock
	if err := db.Select("listing_id, seller_id, buyer_code").
		Where("seller_id IN ?", sellerIDs).Find(&blocks).Error; err != nil {
		return out
	}
	for i := range blocks {
		if blocks[i].BuyerCode != anonBuyerCode(anonSecret, blocks[i].SellerID, in.BuyerID) {
			continue
		}
		out[blocks[i].ListingID] = struct{}{}
	}
	return out
}

// listListingCallerBlocks serves GET /seller/listings/:id/caller-blocks.
func listListingCallerBlocks(c *gin.Context) {
	sellerID, ok := sellerUserID(c)
	if !ok {
		return
	}
	db := sellerDB(c)
	if db == nil {
		return
	}
	id, ok := sellerIDParam(c)
	if !ok {
		return
	}
	if _, ok := requireOwnListing(c, db, id, sellerID); !ok {
		return
	}
	var rows []ListingCallerBlock
	if err := db.Where("listing_id = ? AND seller_id = ?", id, sellerID).
		Order("id DESC").Find(&rows).Error; err != nil {
		common.ApiErrorStatus(c, http.StatusInternalServerError, errors.New("failed to load caller blocks"))
		return
	}
	common.ApiSuccess(c, gin.H{"blocks": rows})
}

// postListingCallerBlock serves POST /seller/listings/:id/caller-blocks.
// Re-adding an existing code updates its note (idempotent).
func postListingCallerBlock(c *gin.Context) {
	sellerID, ok := sellerUserID(c)
	if !ok {
		return
	}
	db := sellerDB(c)
	if db == nil {
		return
	}
	if err := RequireActiveSeller(db, sellerID); err != nil {
		status, msg := sellerGateStatus(err)
		common.ApiErrorStatus(c, status, errors.New(msg))
		return
	}
	id, ok := sellerIDParam(c)
	if !ok {
		return
	}
	if _, ok := requireOwnListing(c, db, id, sellerID); !ok {
		return
	}
	var req struct {
		BuyerCode string `json:"buyer_code"`
		Note      string `json:"note"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		common.ApiErrorStatus(c, http.StatusBadRequest, errors.New("invalid request body"))
		return
	}
	code, valid := normalizeCallerBlockCode(req.BuyerCode)
	if !valid {
		common.ApiErrorStatus(c, http.StatusBadRequest, errors.New("buyer_code must be an 8-character hexadecimal code"))
		return
	}
	note := strings.TrimSpace(req.Note)
	if len(note) > 255 {
		common.ApiErrorStatus(c, http.StatusBadRequest, errors.New("note is too long"))
		return
	}
	row := ListingCallerBlock{
		ListingID: id,
		SellerID:  sellerID,
		BuyerCode: code,
		Note:      note,
		CreatedAt: time.Now(),
	}
	err := db.Clauses(clause.OnConflict{
		Columns:   []clause.Column{{Name: "listing_id"}, {Name: "buyer_code"}},
		DoUpdates: clause.AssignmentColumns([]string{"note"}),
	}).Create(&row).Error
	if err != nil {
		common.ApiErrorStatus(c, http.StatusInternalServerError, errors.New("failed to save caller block"))
		return
	}
	common.ApiSuccess(c, row)
}

// deleteListingCallerBlock serves DELETE
// /seller/listings/:id/caller-blocks/:code.
func deleteListingCallerBlock(c *gin.Context) {
	sellerID, ok := sellerUserID(c)
	if !ok {
		return
	}
	db := sellerDB(c)
	if db == nil {
		return
	}
	if err := RequireActiveSeller(db, sellerID); err != nil {
		status, msg := sellerGateStatus(err)
		common.ApiErrorStatus(c, status, errors.New(msg))
		return
	}
	id, ok := sellerIDParam(c)
	if !ok {
		return
	}
	if _, ok := requireOwnListing(c, db, id, sellerID); !ok {
		return
	}
	code, valid := normalizeCallerBlockCode(c.Param("code"))
	if !valid {
		common.ApiErrorStatus(c, http.StatusBadRequest, errors.New("buyer_code must be an 8-character hexadecimal code"))
		return
	}
	result := db.Where("listing_id = ? AND seller_id = ? AND buyer_code = ?", id, sellerID, code).
		Delete(&ListingCallerBlock{})
	if result.Error != nil {
		common.ApiErrorStatus(c, http.StatusInternalServerError, errors.New("failed to remove caller block"))
		return
	}
	if result.RowsAffected == 0 {
		common.ApiErrorStatus(c, http.StatusNotFound, errors.New("caller block not found"))
		return
	}
	common.ApiSuccess(c, gin.H{"removed": true, "buyer_code": code})
}
