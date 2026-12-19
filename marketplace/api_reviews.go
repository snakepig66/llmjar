package marketplace

// api_reviews.go — 市场渠道评价与信誉 (ShareLLM 渠道评价, 不含 SC 积分奖励).
//
// A buyer with at least one successful request on a listing (mp_requests
// status='success' for buyer_user_id + listing_id) may review that listing.
// The same (listing_id, buyer_user_id) pair is unique: a repeat POST updates
// the existing row instead of creating a second review, and a review an
// operator hid stays hidden when its author edits it.
//
// Privacy contract (§3.1/§3.5):
//   - public review items never carry buyer_user_id, e-mail or any real buyer
//     identity; the buyer appears only as the seller-scoped anonymous code
//     AnonBuyerCode(seller_id, buyer_user_id) plus the fixed label 匿名买家;
//   - the seller view shows the same anonymous code; operator moderation lists
//     show the code only as well (full de-anonymization stays on the root-only
//     /admin/deanon endpoint);
//   - public responses never carry seller_id or listing_id; the optional
//     listing_id query filter narrows the list without echoing the id back.
//
// These are web-console APIs: they answer in the upstream console envelope
// (common.ApiSuccess / common.ApiErrorStatus).

import (
	"errors"
	"math"
	"net/http"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/gin-gonic/gin"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/constant"
	"github.com/QuantumNous/new-api/model"
)

const (
	// reviewContentMaxLen bounds the review body in characters (runes), not
	// bytes, so Chinese text gets the same 1000-character allowance as ASCII.
	reviewContentMaxLen = 1000
	// reviewImagesMaxCount bounds the image list attached to one review.
	reviewImagesMaxCount = 3
	// reviewModelMaxLen matches the mp_listing_reviews.model column width.
	reviewModelMaxLen = 128
	// reviewBuyerDisplayName is the only buyer label the public endpoint shows
	// besides the anonymous code.
	reviewBuyerDisplayName = "匿名买家"
)

// Errors returned by RemoveReviewWithSC; the HTTP layer maps them to statuses
// and English messages.
var (
	// ErrReviewNotFound hides both a missing review and a review owned by
	// another seller, so ownership can never be probed.
	ErrReviewNotFound = errors.New("review not found")
	// ErrReviewAlreadyRemoved means the review is already hidden (by an operator
	// or by an earlier SC removal).
	ErrReviewAlreadyRemoved = errors.New("review has already been removed")
	// ErrReviewNotBad means the review rating is above the configured threshold.
	ErrReviewNotBad = errors.New("only bad reviews can be removed with SC")
	// ErrReviewSelfRemoval means the caller is also the review's author.
	ErrReviewSelfRemoval = errors.New("cannot remove your own review")
	// ErrReviewRemovalDisabled means sc_remove_bad_cost is 0 or unset.
	ErrReviewRemovalDisabled = errors.New("SC review removal is not enabled")
	// ErrReviewRemovalUnavailable means the review/SC store is not initialized.
	ErrReviewRemovalUnavailable = errors.New("review store is not initialized")
)

// RegisterReviewRoutes mounts the buyer and seller review endpoints on g. g
// must already carry middleware.UserAuth() (built by the router seam, §4.4).
func RegisterReviewRoutes(g *gin.RouterGroup) { registerReviewRoutes(g) }

func registerReviewRoutes(g *gin.RouterGroup) {
	g.POST("/reviews", postReview)
	g.GET("/reviews/mine", listMyReviews)
	g.GET("/reviews/eligible", listEligibleReviewListings)
	g.GET("/seller/listings/:id/reviews", listSellerListingReviews)
}

// RegisterReviewAdminRoutes mounts the operator moderation endpoints on g. g
// must carry middleware.AdminAuth(); the handlers re-check the admin role as
// defense in depth.
func RegisterReviewAdminRoutes(g *gin.RouterGroup) { registerReviewAdminRoutes(g) }

func registerReviewAdminRoutes(g *gin.RouterGroup) {
	g.GET("/admin/reviews", adminListReviews)
	g.POST("/admin/reviews/:id/hide", adminHideReview)
	g.POST("/admin/reviews/:id/show", adminShowReview)
}

// reviewSubmitRequest is the POST /reviews body.
type reviewSubmitRequest struct {
	ListingID int64    `json:"listing_id"`
	Model     string   `json:"model"`
	Rating    int      `json:"rating"`
	Content   string   `json:"content"`
	Images    []string `json:"images"`
}

// myReviewView is the caller's own review (POST response and GET /reviews/mine).
// It carries no anonymous code: the caller already knows who they are.
type myReviewView struct {
	ID        int64     `json:"id"`
	ListingID int64     `json:"listing_id"`
	Model     string    `json:"model"`
	Rating    int       `json:"rating"`
	Content   string    `json:"content"`
	Images    []string  `json:"images"`
	Status    string    `json:"status"`
	CreatedAt time.Time `json:"created_at"`
	UpdatedAt time.Time `json:"updated_at"`
}

// sellerReviewView is one review on the seller's own listing, visible or
// hidden. The buyer appears only as the seller-scoped anonymous code.
type sellerReviewView struct {
	ID        int64     `json:"id"`
	ListingID int64     `json:"listing_id"`
	Model     string    `json:"model"`
	Rating    int       `json:"rating"`
	Content   string    `json:"content"`
	Images    []string  `json:"images"`
	Status    string    `json:"status"`
	BuyerCode string    `json:"buyer_code"`
	CreatedAt time.Time `json:"created_at"`
	UpdatedAt time.Time `json:"updated_at"`
}

// adminReviewView is one row of the operator moderation list: listing, seller
// and the anonymous buyer code; never the buyer's real user id or e-mail.
type adminReviewView struct {
	ID        int64     `json:"id"`
	ListingID int64     `json:"listing_id"`
	SellerID  int64     `json:"seller_id"`
	Model     string    `json:"model"`
	Rating    int       `json:"rating"`
	Content   string    `json:"content"`
	Images    []string  `json:"images"`
	Status    string    `json:"status"`
	BuyerCode string    `json:"buyer_code"`
	CreatedAt time.Time `json:"created_at"`
	UpdatedAt time.Time `json:"updated_at"`
}

// publicReviewView is the anonymous public review item. It intentionally has
// no buyer_user_id, e-mail, seller_id or listing_id: the buyer is shown only as
// the seller-scoped anonymous code and the fixed label 匿名买家.
type publicReviewView struct {
	ID        int64     `json:"id"`
	Model     string    `json:"model"`
	Rating    int       `json:"rating"`
	Content   string    `json:"content"`
	Images    []string  `json:"images"`
	BuyerCode string    `json:"buyer_code"`
	BuyerName string    `json:"buyer_name"`
	CreatedAt time.Time `json:"created_at"`
	UpdatedAt time.Time `json:"updated_at"`
}

// reviewImages decodes the stored JSON array; malformed or empty data reads as
// an empty array so a bad legacy row never breaks a list response.
func reviewImages(raw string) []string {
	out := make([]string, 0)
	if strings.TrimSpace(raw) == "" {
		return out
	}
	if err := common.UnmarshalJsonStr(raw, &out); err != nil || out == nil {
		return []string{}
	}
	return out
}

func myReviewViewOf(row ListingReview) myReviewView {
	return myReviewView{
		ID: row.ID, ListingID: row.ListingID, Model: row.Model,
		Rating: row.Rating, Content: row.Content, Images: reviewImages(row.Images),
		Status: row.Status, CreatedAt: row.CreatedAt, UpdatedAt: row.UpdatedAt,
	}
}

func sellerReviewViewOf(row ListingReview) (sellerReviewView, error) {
	code, err := AnonBuyerCode(row.SellerID, row.BuyerUserID)
	if err != nil {
		return sellerReviewView{}, err
	}
	return sellerReviewView{
		ID: row.ID, ListingID: row.ListingID, Model: row.Model,
		Rating: row.Rating, Content: row.Content, Images: reviewImages(row.Images),
		Status: row.Status, BuyerCode: code, CreatedAt: row.CreatedAt, UpdatedAt: row.UpdatedAt,
	}, nil
}

func adminReviewViewOf(row ListingReview) (adminReviewView, error) {
	code, err := AnonBuyerCode(row.SellerID, row.BuyerUserID)
	if err != nil {
		return adminReviewView{}, err
	}
	return adminReviewView{
		ID: row.ID, ListingID: row.ListingID, SellerID: row.SellerID, Model: row.Model,
		Rating: row.Rating, Content: row.Content, Images: reviewImages(row.Images),
		Status: row.Status, BuyerCode: code, CreatedAt: row.CreatedAt, UpdatedAt: row.UpdatedAt,
	}, nil
}

func publicReviewViewOf(row ListingReview) (publicReviewView, error) {
	code, err := AnonBuyerCode(row.SellerID, row.BuyerUserID)
	if err != nil {
		return publicReviewView{}, err
	}
	return publicReviewView{
		ID: row.ID, Model: row.Model, Rating: row.Rating, Content: row.Content,
		Images: reviewImages(row.Images), BuyerCode: code, BuyerName: reviewBuyerDisplayName,
		CreatedAt: row.CreatedAt, UpdatedAt: row.UpdatedAt,
	}, nil
}

// normalizeReviewImages validates the image attachment contract: at most
// reviewImagesMaxCount https URLs. An absent list normalizes to an empty array.
func normalizeReviewImages(raw []string) ([]string, error) {
	if len(raw) > reviewImagesMaxCount {
		return nil, errors.New("at most 3 images are allowed")
	}
	out := make([]string, 0, len(raw))
	for _, item := range raw {
		trimmed := strings.TrimSpace(item)
		parsed, err := url.Parse(trimmed)
		if trimmed == "" || err != nil || !strings.EqualFold(parsed.Scheme, "https") || parsed.Host == "" {
			return nil, errors.New("images must be https URLs")
		}
		out = append(out, trimmed)
	}
	return out, nil
}

// reviewModelForListing resolves the submitted model to its canonical standard
// model name and confirms the listing serves it. Storing the canonical name
// keeps public filters and rating aggregates on one spelling even when the
// buyer submits a pool alias.
func reviewModelForListing(db *gorm.DB, listing Listing, raw string) (string, bool) {
	pool, err := loadActiveModelPool(db)
	if err != nil || len(pool) == 0 {
		return "", false
	}
	idx := newModelPoolIndex(pool)
	canonical, ok := idx.resolve(raw)
	if !ok {
		return "", false
	}
	for _, served := range listing.Models {
		if name, ok := idx.resolve(served); ok && name == canonical {
			return canonical, true
		}
	}
	return "", false
}

// postReview serves POST /reviews — create or update the caller's review of
// one listing. Only a buyer with at least one successful request on that
// listing may review it; a repeat POST updates the same row and keeps an
// operator-hidden status. The response is {"created": bool, "review": {...}}.
func postReview(c *gin.Context) {
	buyerID, ok := sellerUserID(c)
	if !ok {
		return
	}
	db := sellerDB(c)
	if db == nil {
		return
	}
	var req reviewSubmitRequest
	if err := c.ShouldBindJSON(&req); err != nil {
		common.ApiErrorStatus(c, http.StatusBadRequest, errors.New("invalid request body"))
		return
	}
	if req.ListingID <= 0 {
		common.ApiErrorStatus(c, http.StatusBadRequest, errors.New("listing_id must be a positive integer"))
		return
	}
	if req.Rating < 1 || req.Rating > 5 {
		common.ApiErrorStatus(c, http.StatusBadRequest, errors.New("rating must be between 1 and 5"))
		return
	}
	content := strings.TrimSpace(req.Content)
	if utf8.RuneCountInString(content) > reviewContentMaxLen {
		common.ApiErrorStatus(c, http.StatusBadRequest, errors.New("content must be at most 1000 characters"))
		return
	}
	images, err := normalizeReviewImages(req.Images)
	if err != nil {
		common.ApiErrorStatus(c, http.StatusBadRequest, err)
		return
	}
	modelInput := strings.TrimSpace(req.Model)
	if modelInput == "" {
		common.ApiErrorStatus(c, http.StatusBadRequest, errors.New("model is required"))
		return
	}
	if utf8.RuneCountInString(modelInput) > reviewModelMaxLen {
		common.ApiErrorStatus(c, http.StatusBadRequest, errors.New("model is too long"))
		return
	}
	listing, err := GetListing(db, req.ListingID)
	if err != nil {
		if errors.Is(err, ErrListingNotFound) {
			common.ApiErrorStatus(c, http.StatusNotFound, errors.New("listing not found"))
			return
		}
		common.ApiErrorStatus(c, http.StatusInternalServerError, errors.New("failed to query listing"))
		return
	}
	if listing.Status == ListingDeleted {
		common.ApiErrorStatus(c, http.StatusNotFound, errors.New("listing not found"))
		return
	}
	canonicalModel, ok := reviewModelForListing(db, listing, modelInput)
	if !ok {
		common.ApiErrorStatus(c, http.StatusBadRequest, errors.New("model is not served by this listing"))
		return
	}
	var successes int64
	if err := db.Model(&Request{}).
		Where("buyer_user_id = ? AND listing_id = ? AND status = ?", buyerID, listing.ID, RequestSuccess).
		Count(&successes).Error; err != nil {
		common.ApiErrorStatus(c, http.StatusInternalServerError, errors.New("failed to check review eligibility"))
		return
	}
	if successes == 0 {
		common.ApiErrorStatus(c, http.StatusForbidden, errors.New("only buyers with a successful request on this listing may review it"))
		return
	}
	imagesJSON, err := common.Marshal(images)
	if err != nil {
		common.ApiErrorStatus(c, http.StatusInternalServerError, errors.New("failed to encode review images"))
		return
	}
	now := time.Now()
	var existing ListingReview
	err = db.Where("listing_id = ? AND buyer_user_id = ?", listing.ID, buyerID).Take(&existing).Error
	created := errors.Is(err, gorm.ErrRecordNotFound)
	if err != nil && !created {
		common.ApiErrorStatus(c, http.StatusInternalServerError, errors.New("failed to query review"))
		return
	}
	row := ListingReview{
		ListingID: listing.ID, SellerID: listing.SellerID, BuyerUserID: buyerID,
		Model: canonicalModel, Rating: req.Rating, Content: content, Images: string(imagesJSON),
		Status: ReviewStatusVisible, CreatedAt: now, UpdatedAt: now,
	}
	if !created {
		row.ID = existing.ID
		row.Status = existing.Status
		row.CreatedAt = existing.CreatedAt
	}
	// The unique (listing_id, buyer_user_id) index makes the write a single
	// dialect-neutral upsert; status and created_at stay untouched on conflict
	// so a hidden review stays hidden when its author edits it.
	err = db.Clauses(clause.OnConflict{
		Columns:   []clause.Column{{Name: "listing_id"}, {Name: "buyer_user_id"}},
		DoUpdates: clause.AssignmentColumns([]string{"model", "rating", "content", "images", "updated_at"}),
	}).Create(&row).Error
	if err != nil {
		common.ApiErrorStatus(c, http.StatusInternalServerError, errors.New("failed to save review"))
		return
	}
	var saved ListingReview
	if err := db.Where("listing_id = ? AND buyer_user_id = ?", listing.ID, buyerID).Take(&saved).Error; err != nil {
		common.ApiErrorStatus(c, http.StatusInternalServerError, errors.New("failed to load review"))
		return
	}
	// MP-HOOK: only the first creation of a review can earn the SC review
	// reward; a repeat POST that updates the same row never rewards again.
	// RewardReviewSC is idempotent per review id (ledger ref review:<id>) and
	// enforces the daily per-seller-channel cap. A reward failure is logged and
	// ignored so it can never fail the review creation that already committed.
	if created {
		if _, err := model.RewardReviewSC(saved.ID, saved.BuyerUserID, saved.ListingID, saved.SellerID); err != nil {
			common.SysError(common.LogText("marketplace: review reward failed: review_id=%d buyer_user_id=%d seller_id=%d error=%s",
				saved.ID, saved.BuyerUserID, saved.SellerID, err.Error()))
		}
	}
	common.ApiSuccess(c, gin.H{"created": created, "review": myReviewViewOf(saved)})
}

// listMyReviews serves GET /reviews/mine?p=&page_size= — the caller's own
// reviews, newest first, in the console PageInfo envelope.
func listMyReviews(c *gin.Context) {
	buyerID, ok := sellerUserID(c)
	if !ok {
		return
	}
	db := sellerDB(c)
	if db == nil {
		return
	}
	page, pageSize := parseWalletPageQuery(c)
	const where = "buyer_user_id = ?"
	var total int64
	if err := db.Model(&ListingReview{}).Where(where, buyerID).Count(&total).Error; err != nil {
		common.ApiErrorStatus(c, http.StatusInternalServerError, errors.New("failed to query reviews"))
		return
	}
	var rows []ListingReview
	if err := db.Where(where, buyerID).Order("created_at DESC, id DESC").
		Offset((page - 1) * pageSize).Limit(pageSize).Find(&rows).Error; err != nil {
		common.ApiErrorStatus(c, http.StatusInternalServerError, errors.New("failed to query reviews"))
		return
	}
	items := make([]myReviewView, 0, len(rows))
	for i := range rows {
		items = append(items, myReviewViewOf(rows[i]))
	}
	pageInfo := &common.PageInfo{Page: page, PageSize: pageSize}
	pageInfo.SetTotal(int(total))
	pageInfo.SetItems(items)
	common.ApiSuccess(c, pageInfo)
}

// eligibleReviewListing is one listing the caller has successfully used and
// may review or edit a review for. Public label fields come from the listing
// itself (no seller key material or private channel details).
type eligibleReviewListing struct {
	ListingID    int64  `json:"listing_id"`
	Model        string `json:"model"`
	Vendor       string `json:"vendor,omitempty"`
	Label        string `json:"label,omitempty"`
	SuccessCount int64  `json:"success_count"`
	Reviewed     bool   `json:"reviewed"`
	ReviewStatus string `json:"review_status,omitempty"`
}

// listEligibleReviewListings serves GET /reviews/eligible — the listings the
// signed-in buyer has at least one successful request on, plus whether the
// buyer already reviewed that listing. This is the discovery surface for the
// review form: the public square deliberately hides listing ids.
func listEligibleReviewListings(c *gin.Context) {
	buyerID, ok := sellerUserID(c)
	if !ok {
		return
	}
	db := sellerDB(c)
	if db == nil {
		return
	}
	var rows []struct {
		ListingID    int64
		Model        string
		SuccessCount int64
	}
	if err := db.Model(&Request{}).
		Select("listing_id, model, COUNT(*) AS success_count").
		Where("buyer_user_id = ? AND status = ? AND listing_id > 0", buyerID, RequestSuccess).
		Group("listing_id, model").
		Order("MAX(created_at) DESC").
		Find(&rows).Error; err != nil {
		common.ApiErrorStatus(c, http.StatusInternalServerError, errors.New("failed to query eligible listings"))
		return
	}
	listingIDs := make([]int64, 0, len(rows))
	for i := range rows {
		if !slices.Contains(listingIDs, rows[i].ListingID) {
			listingIDs = append(listingIDs, rows[i].ListingID)
		}
	}
	labels := make(map[int64]Listing, len(listingIDs))
	if len(listingIDs) > 0 {
		var listings []Listing
		if err := db.Select("id, seller_id, vendor, label, status").
			Where("id IN ? AND status <> ?", listingIDs, ListingDeleted).
			Find(&listings).Error; err == nil {
			for i := range listings {
				labels[listings[i].ID] = listings[i]
			}
		}
	}
	reviews := make(map[int64]ListingReview)
	if len(listingIDs) > 0 {
		var own []ListingReview
		if err := db.Select("id, listing_id, status").
			Where("buyer_user_id = ? AND listing_id IN ?", buyerID, listingIDs).
			Find(&own).Error; err == nil {
			for i := range own {
				reviews[own[i].ListingID] = own[i]
			}
		}
	}
	items := make([]eligibleReviewListing, 0, len(rows))
	for i := range rows {
		listing, active := labels[rows[i].ListingID]
		if !active {
			continue
		}
		item := eligibleReviewListing{
			ListingID:    rows[i].ListingID,
			Model:        rows[i].Model,
			Vendor:       listing.Vendor,
			Label:        listing.Label,
			SuccessCount: rows[i].SuccessCount,
		}
		if review, ok := reviews[rows[i].ListingID]; ok {
			item.Reviewed = true
			item.ReviewStatus = review.Status
		}
		items = append(items, item)
	}
	common.ApiSuccess(c, gin.H{"items": items})
}

// listSellerListingReviews serves
// GET /seller/listings/:id/reviews?status=&p=&page_size= — every review of the
// caller's own listing, visible and hidden. A foreign or missing listing id
// answers the same 404 so ownership can never be probed.
func listSellerListingReviews(c *gin.Context) {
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
	if !shareCodesReady() {
		common.ApiErrorStatus(c, http.StatusInternalServerError, errors.New("marketplace is not initialized"))
		return
	}
	status := strings.TrimSpace(c.Query("status"))
	if status != "" && status != ReviewStatusVisible && status != ReviewStatusHidden {
		common.ApiErrorStatus(c, http.StatusBadRequest, errors.New("status must be visible or hidden"))
		return
	}
	page, pageSize := parseWalletPageQuery(c)
	where := "listing_id = ? AND seller_id = ?"
	args := []any{id, sellerID}
	if status != "" {
		where += " AND status = ?"
		args = append(args, status)
	}
	var total int64
	if err := db.Model(&ListingReview{}).Where(where, args...).Count(&total).Error; err != nil {
		common.ApiErrorStatus(c, http.StatusInternalServerError, errors.New("failed to query reviews"))
		return
	}
	var rows []ListingReview
	if err := db.Where(where, args...).Order("created_at DESC, id DESC").
		Offset((page - 1) * pageSize).Limit(pageSize).Find(&rows).Error; err != nil {
		common.ApiErrorStatus(c, http.StatusInternalServerError, errors.New("failed to query reviews"))
		return
	}
	items := make([]sellerReviewView, 0, len(rows))
	for i := range rows {
		view, err := sellerReviewViewOf(rows[i])
		if err != nil {
			common.ApiErrorStatus(c, http.StatusInternalServerError, errors.New("failed to generate buyer code"))
			return
		}
		items = append(items, view)
	}
	pageInfo := &common.PageInfo{Page: page, PageSize: pageSize}
	pageInfo.SetTotal(int(total))
	pageInfo.SetItems(items)
	common.ApiSuccess(c, pageInfo)
}

// ReviewRemovalResult is the response of a successful SC review removal: the
// updated seller-facing review (hidden, anonymous buyer code only), the
// seller's SC balance after the debit and the SC cost charged. ReviewID and
// ListingID carry audit metadata and are never serialized.
type ReviewRemovalResult struct {
	Review    sellerReviewView `json:"review"`
	Balance   int64            `json:"balance"`
	Cost      int64            `json:"cost"`
	ReviewID  int64            `json:"-"`
	ListingID int64            `json:"-"`
}

// RemoveReviewWithSC hides one bad review of the seller's own listing and
// debits the configured SC cost from the seller's SC account in a single
// transaction, returning the hidden review view, the balance after the debit
// and the cost charged.
//
// Contract:
//   - sc_remove_bad_cost 0 (or an unset/malformed config) disables the feature
//     with ErrReviewRemovalDisabled; the threshold defaults to 3 stars, so only
//     reviews rated at or below it (<= 3 by default) are eligible;
//   - a missing review and a review owned by another seller both return
//     ErrReviewNotFound, so a seller can never probe other sellers' reviews;
//   - an already hidden review returns ErrReviewAlreadyRemoved (an operator
//     hidden row stays hidden, and a second SC removal is refused);
//   - a review written by the caller for their own listing returns
//     ErrReviewSelfRemoval;
//   - an insufficient SC balance returns model.ErrSCInsufficientBalance.
//
// Atomicity and concurrency: the review row is locked (SELECT ... FOR UPDATE on
// MySQL/PostgreSQL; SQLite serializes writers), the SC ledger row
// (user_id, reason="review_remove", ref="review:<id>") is inserted before the
// debit so its unique index rejects a concurrent second removal, the account is
// debited with a conditional balance >= cost UPDATE, and only then the review
// is flipped to hidden with a status='visible' compare-and-swap. Any failure
// rolls the whole transaction back, so SC is never debited without the review
// being hidden.
func RemoveReviewWithSC(sellerID, reviewID int64) (*ReviewRemovalResult, error) {
	if model.DB == nil {
		return nil, ErrReviewRemovalUnavailable
	}
	config := model.GetChannelReviewConfig()
	if config.SCRemoveBadCost <= 0 {
		return nil, ErrReviewRemovalDisabled
	}
	if sellerID <= 0 || reviewID <= 0 {
		return nil, ErrReviewNotFound
	}
	nowTime := time.Now()
	now := nowTime.Unix()
	var result ReviewRemovalResult
	err := model.DB.Transaction(func(tx *gorm.DB) error {
		var review ListingReview
		if err := lockForUpdate(tx).Where("id = ?", reviewID).Take(&review).Error; err != nil {
			if errors.Is(err, gorm.ErrRecordNotFound) {
				return ErrReviewNotFound
			}
			return err
		}
		if review.SellerID != sellerID {
			return ErrReviewNotFound
		}
		if review.BuyerUserID == sellerID {
			return ErrReviewSelfRemoval
		}
		if review.Status != ReviewStatusVisible {
			return ErrReviewAlreadyRemoved
		}
		if review.Rating > config.BadRatingThreshold {
			return ErrReviewNotBad
		}
		balance, err := model.DebitSCForReviewRemovalTx(tx, sellerID, reviewID, config.SCRemoveBadCost, now)
		if err != nil {
			if errors.Is(err, model.ErrSCReviewRemovalAlreadyApplied) {
				return ErrReviewAlreadyRemoved
			}
			return err
		}
		hidden := tx.Model(&ListingReview{}).
			Where("id = ? AND status = ?", reviewID, ReviewStatusVisible).
			Updates(map[string]any{"status": ReviewStatusHidden, "updated_at": nowTime})
		if hidden.Error != nil {
			return hidden.Error
		}
		if hidden.RowsAffected != 1 {
			return ErrReviewAlreadyRemoved
		}
		review.Status = ReviewStatusHidden
		review.UpdatedAt = nowTime
		// Building the view inside the transaction keeps an unconfigured
		// anonymous-code secret from failing after the debit committed.
		view, err := sellerReviewViewOf(review)
		if err != nil {
			return err
		}
		result = ReviewRemovalResult{
			Review: view, Balance: balance, Cost: config.SCRemoveBadCost,
			ReviewID: review.ID, ListingID: review.ListingID,
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	return &result, nil
}

// listModelReviews serves
// GET /square/models/:model/reviews?listing_id=&p=&page_size= — the visible
// reviews of one active standard model, newest first. An alias path resolves
// to the standard model name. The optional listing_id filter narrows the list
// without echoing the listing id back.
func listModelReviews(c *gin.Context) {
	db, _ := relayState()
	if db == nil {
		common.ApiErrorStatus(c, http.StatusInternalServerError, errors.New("marketplace is not initialized"))
		return
	}
	model, ok := ModelPoolResolveAlias(db, c.Param("model"))
	if !ok {
		common.ApiErrorStatus(c, http.StatusNotFound, errors.New("model not found"))
		return
	}
	if !shareCodesReady() {
		common.ApiErrorStatus(c, http.StatusInternalServerError, errors.New("marketplace is not initialized"))
		return
	}
	where := "model = ? AND status = ?"
	args := []any{model, ReviewStatusVisible}
	if raw := strings.TrimSpace(c.Query("listing_id")); raw != "" {
		listingID, err := strconv.ParseInt(raw, 10, 64)
		if err != nil || listingID <= 0 {
			common.ApiErrorStatus(c, http.StatusBadRequest, errors.New("listing_id must be a positive integer"))
			return
		}
		where += " AND listing_id = ?"
		args = append(args, listingID)
	}
	page, pageSize := parseWalletPageQuery(c)
	var total int64
	if err := db.Model(&ListingReview{}).Where(where, args...).Count(&total).Error; err != nil {
		common.ApiErrorStatus(c, http.StatusInternalServerError, errors.New("failed to query reviews"))
		return
	}
	var rows []ListingReview
	if err := db.Where(where, args...).Order("created_at DESC, id DESC").
		Offset((page - 1) * pageSize).Limit(pageSize).Find(&rows).Error; err != nil {
		common.ApiErrorStatus(c, http.StatusInternalServerError, errors.New("failed to query reviews"))
		return
	}
	items := make([]publicReviewView, 0, len(rows))
	for i := range rows {
		view, err := publicReviewViewOf(rows[i])
		if err != nil {
			common.ApiErrorStatus(c, http.StatusInternalServerError, errors.New("failed to generate buyer code"))
			return
		}
		items = append(items, view)
	}
	pageInfo := &common.PageInfo{Page: page, PageSize: pageSize}
	pageInfo.SetTotal(int(total))
	pageInfo.SetItems(items)
	common.ApiSuccess(c, pageInfo)
}

// reviewAdminActor authorizes an operator moderation request: AdminAuth
// already gates the group, and this re-check keeps the handlers safe if they
// are ever mounted on a user-level group.
func reviewAdminActor(c *gin.Context) bool {
	if int64(common.GetContextKeyInt(c, constant.ContextKeyUserId)) <= 0 {
		common.ApiErrorStatus(c, http.StatusUnauthorized, errors.New("unauthorized"))
		return false
	}
	if c.GetInt("role") < common.RoleAdminUser {
		common.ApiErrorStatus(c, http.StatusForbidden, errors.New("admin privileges required"))
		return false
	}
	return true
}

// adminListReviews serves GET /admin/reviews?status=&p=&page_size= — every
// review (visible and hidden by default) with listing, seller and the
// anonymous buyer code, never the buyer's real user id or e-mail.
func adminListReviews(c *gin.Context) {
	if !reviewAdminActor(c) {
		return
	}
	db := adminDB(c)
	if db == nil {
		return
	}
	if !shareCodesReady() {
		common.ApiErrorStatus(c, http.StatusInternalServerError, errors.New("marketplace is not initialized"))
		return
	}
	where := "status IN ?"
	args := []any{[]string{ReviewStatusVisible, ReviewStatusHidden}}
	if status := strings.TrimSpace(c.Query("status")); status != "" {
		if status != ReviewStatusVisible && status != ReviewStatusHidden {
			common.ApiErrorStatus(c, http.StatusBadRequest, errors.New("status must be visible or hidden"))
			return
		}
		where = "status = ?"
		args = []any{status}
	}
	page, pageSize := parseWalletPageQuery(c)
	var total int64
	if err := db.Model(&ListingReview{}).Where(where, args...).Count(&total).Error; err != nil {
		common.ApiErrorStatus(c, http.StatusInternalServerError, errors.New("failed to query reviews"))
		return
	}
	var rows []ListingReview
	if err := db.Where(where, args...).Order("created_at DESC, id DESC").
		Offset((page - 1) * pageSize).Limit(pageSize).Find(&rows).Error; err != nil {
		common.ApiErrorStatus(c, http.StatusInternalServerError, errors.New("failed to query reviews"))
		return
	}
	items := make([]adminReviewView, 0, len(rows))
	for i := range rows {
		view, err := adminReviewViewOf(rows[i])
		if err != nil {
			common.ApiErrorStatus(c, http.StatusInternalServerError, errors.New("failed to generate buyer code"))
			return
		}
		items = append(items, view)
	}
	pageInfo := &common.PageInfo{Page: page, PageSize: pageSize}
	pageInfo.SetTotal(int(total))
	pageInfo.SetItems(items)
	common.ApiSuccess(c, pageInfo)
}

// adminHideReview serves POST /admin/reviews/:id/hide.
func adminHideReview(c *gin.Context) { adminSetReviewStatus(c, ReviewStatusHidden) }

// adminShowReview serves POST /admin/reviews/:id/show.
func adminShowReview(c *gin.Context) { adminSetReviewStatus(c, ReviewStatusVisible) }

// adminSetReviewStatus is the conditional moderation update shared by hide and
// show: only the status (and updated_at) changes, never the review's content.
// Repeating the same status is an idempotent 200.
func adminSetReviewStatus(c *gin.Context, status string) {
	if !reviewAdminActor(c) {
		return
	}
	db := adminDB(c)
	if db == nil {
		return
	}
	if !shareCodesReady() {
		common.ApiErrorStatus(c, http.StatusInternalServerError, errors.New("marketplace is not initialized"))
		return
	}
	id, err := strconv.ParseInt(c.Param("id"), 10, 64)
	if err != nil || id <= 0 {
		common.ApiErrorStatus(c, http.StatusBadRequest, errors.New("invalid review id"))
		return
	}
	var row ListingReview
	if err := db.Where("id = ?", id).Take(&row).Error; err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			common.ApiErrorStatus(c, http.StatusNotFound, errors.New("review not found"))
			return
		}
		common.ApiErrorStatus(c, http.StatusInternalServerError, errors.New("failed to query review"))
		return
	}
	if row.Status != status {
		now := time.Now()
		if err := db.Model(&ListingReview{}).Where("id = ?", id).
			Updates(map[string]any{"status": status, "updated_at": now}).Error; err != nil {
			common.ApiErrorStatus(c, http.StatusInternalServerError, errors.New("failed to update review"))
			return
		}
		row.Status = status
		row.UpdatedAt = now
	}
	view, err := adminReviewViewOf(row)
	if err != nil {
		common.ApiErrorStatus(c, http.StatusInternalServerError, errors.New("failed to generate buyer code"))
		return
	}
	common.ApiSuccess(c, view)
}

// reviewRatingAggregate is the visible-review rating aggregate of one model or
// one channel: Count visible reviews summing to Sum. average rounds the mean to
// two decimals once, at the API boundary, and returns 0 when there is none.
type reviewRatingAggregate struct {
	Sum   int64
	Count int64
}

func (a reviewRatingAggregate) average() float64 {
	if a.Count == 0 {
		return 0
	}
	return math.Round(float64(a.Sum)/float64(a.Count)*100) / 100
}

// loadModelRatingAggregates returns every model's visible-review aggregate in
// one grouped query. Hidden reviews are never counted.
func loadModelRatingAggregates(db *gorm.DB) (map[string]reviewRatingAggregate, error) {
	type modelRatingRow struct {
		Model       string
		RatingCount int64
		RatingSum   int64
	}
	var rows []modelRatingRow
	if err := db.Model(&ListingReview{}).
		Select("model, COUNT(*) AS rating_count, COALESCE(SUM(rating), 0) AS rating_sum").
		Where("status = ?", ReviewStatusVisible).
		Group("model").
		Scan(&rows).Error; err != nil {
		return nil, err
	}
	out := make(map[string]reviewRatingAggregate, len(rows))
	for i := range rows {
		out[rows[i].Model] = reviewRatingAggregate{Sum: rows[i].RatingSum, Count: rows[i].RatingCount}
	}
	return out, nil
}

// loadModelRatingDetail returns one model's overall visible-review aggregate
// and its per-channel aggregates keyed by the public channel slug the square
// detail publishes. A review counts toward the channel of the listing it was
// written on (listing.vendor); a seller-defined channel stays under its hashed
// public label. Hidden reviews and other models are never included.
func loadModelRatingDetail(db *gorm.DB, model string) (reviewRatingAggregate, map[string]reviewRatingAggregate, error) {
	var rows []ListingReview
	if err := db.Select("listing_id", "rating").
		Where("model = ? AND status = ?", model, ReviewStatusVisible).
		Find(&rows).Error; err != nil {
		return reviewRatingAggregate{}, nil, err
	}
	overall := reviewRatingAggregate{}
	byChannel := make(map[string]reviewRatingAggregate)
	if len(rows) == 0 {
		return overall, byChannel, nil
	}
	listingIDs := make([]int64, 0, len(rows))
	seen := make(map[int64]struct{}, len(rows))
	for i := range rows {
		overall.Sum += int64(rows[i].Rating)
		overall.Count++
		if _, ok := seen[rows[i].ListingID]; !ok {
			seen[rows[i].ListingID] = struct{}{}
			listingIDs = append(listingIDs, rows[i].ListingID)
		}
	}
	var listings []Listing
	if err := db.Select("id", "vendor").Where("id IN ?", listingIDs).Find(&listings).Error; err != nil {
		return reviewRatingAggregate{}, nil, err
	}
	vendorByListing := make(map[int64]string, len(listings))
	for i := range listings {
		vendorByListing[listings[i].ID] = strings.TrimSpace(listings[i].Vendor)
	}
	publicSlugs := make(map[string]string)
	for _, ch := range ChannelPoolAll(db) {
		slug := strings.TrimSpace(ch.Slug)
		if slug == "" {
			continue
		}
		if isCustomChannelSlug(slug) {
			publicSlugs[slug] = customPublicChannelSlug(slug)
		} else {
			publicSlugs[slug] = slug
		}
	}
	for i := range rows {
		vendor := vendorByListing[rows[i].ListingID]
		if vendor == "" {
			continue
		}
		slug := vendor
		if mapped, ok := publicSlugs[vendor]; ok {
			slug = mapped
		}
		agg := byChannel[slug]
		agg.Sum += int64(rows[i].Rating)
		agg.Count++
		byChannel[slug] = agg
	}
	return overall, byChannel, nil
}
