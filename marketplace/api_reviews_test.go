package marketplace

import (
	"bytes"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"gorm.io/gorm"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/constant"
	"github.com/QuantumNous/new-api/model"
)

// ---------------------------------------------------------------------------
// fixture: square + UserAuth review routes + AdminAuth moderation routes
// ---------------------------------------------------------------------------

type reviewFixture struct {
	db      *gorm.DB
	engine  *gin.Engine
	fpSeq   int
	reqSeq  int
	sellerA int64
	sellerB int64
	buyerA  int64
	buyerB  int64
	buyerC  int64
	buyerD  int64
	buyerE  int64
	buyerF  int64
}

// headerReviewAuth stands in for middleware.UserAuth()/AdminAuth(): the
// X-Test-User-Id header is the dashboard session and X-Test-Role the role.
// A missing session is a 401; the admin handlers themselves enforce the role,
// so a common user reaching an /admin/reviews route is rejected by production
// code, not by this stand-in.
func headerReviewAuth() gin.HandlerFunc {
	return func(c *gin.Context) {
		raw := strings.TrimSpace(c.GetHeader("X-Test-User-Id"))
		id, err := strconv.Atoi(raw)
		if raw == "" || err != nil || id <= 0 {
			c.AbortWithStatusJSON(http.StatusUnauthorized, gin.H{"success": false, "message": "unauthorized"})
			return
		}
		common.SetContextKey(c, constant.ContextKeyUserId, id)
		role := common.RoleCommonUser
		if rawRole := strings.TrimSpace(c.GetHeader("X-Test-Role")); rawRole != "" {
			if parsed, err := strconv.Atoi(rawRole); err == nil {
				role = parsed
			}
		}
		c.Set("role", role)
		c.Next()
	}
}

func newReviewFixture(t *testing.T) *reviewFixture {
	t.Helper()
	gin.SetMode(gin.TestMode)
	db := newTestDB(t)
	migrateAll(t, db)
	cal, err := LoadCalendar(db)
	require.NoError(t, err)

	preserveAnonSecret(t)
	SetAnonSecret("review-test-secret")

	relayStateMu.Lock()
	oldDB, oldCal := relayDB, defaultCalendar
	relayDB, defaultCalendar = db, cal
	relayStateMu.Unlock()
	t.Cleanup(func() {
		relayStateMu.Lock()
		relayDB, defaultCalendar = oldDB, oldCal
		relayStateMu.Unlock()
	})

	engine := gin.New()
	registerSquareRoutes(engine.Group("/api/marketplace"))
	auth := engine.Group("/api/marketplace", headerReviewAuth())
	registerReviewRoutes(auth)
	registerReviewAdminRoutes(auth)

	return &reviewFixture{
		db: db, engine: engine,
		sellerA: 8101, sellerB: 8102,
		buyerA: 8201, buyerB: 8202, buyerC: 8203, buyerD: 8204, buyerE: 8205, buyerF: 8206,
	}
}

func (f *reviewFixture) do(t *testing.T, method, path string, userID int64, role int, body any) *httptest.ResponseRecorder {
	t.Helper()
	raw := []byte(nil)
	if body != nil {
		var err error
		raw, err = common.Marshal(body)
		require.NoError(t, err)
	}
	req := httptest.NewRequest(method, path, bytes.NewReader(raw))
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	if userID > 0 {
		req.Header.Set("X-Test-User-Id", strconv.FormatInt(userID, 10))
	}
	if role > 0 {
		req.Header.Set("X-Test-Role", strconv.Itoa(role))
	}
	w := httptest.NewRecorder()
	f.engine.ServeHTTP(w, req)
	return w
}

func (f *reviewFixture) addListing(t *testing.T, sellerID int64, vendor string, models []string, status string) Listing {
	t.Helper()
	f.fpSeq++
	listing := Listing{
		SellerID: sellerID, ChannelID: 1, Vendor: vendor, Models: models,
		MultiplierMilli: 300, ConcurrencyLimit: 5, Status: status,
		KeyFingerprint: fmt.Sprintf("fp-review-%s-%d", t.Name(), f.fpSeq),
		KeyCiphertext:  []byte("review-test-ciphertext"),
	}
	require.NoError(t, f.db.Create(&listing).Error)
	return listing
}

// seedRequest writes one mp_requests row: eligibility is judged from these
// rows (status='success', buyer_user_id + listing_id), not from a relay path.
func (f *reviewFixture) seedRequest(t *testing.T, buyerID int64, listing Listing, status string) {
	t.Helper()
	f.reqSeq++
	model := "deepseek-flash"
	if len(listing.Models) > 0 {
		model = listing.Models[0]
	}
	seedRequest(t, f.db, Request{
		RequestID:       fmt.Sprintf("req-review-%s-%d", t.Name(), f.reqSeq),
		BuyerUserID:     buyerID,
		BuyerTokenID:    buyerID + 1000,
		SellerID:        listing.SellerID,
		ListingID:       listing.ID,
		Model:           model,
		Tier:            TierFlat,
		PriceVersion:    1,
		MultiplierMilli: listing.MultiplierMilli,
		Status:          status,
	})
}

// reviewBody is the POST /reviews payload. Images are only present when the
// caller supplies at least one so omission is exercised too.
func reviewBody(listingID int64, model string, rating int, content string, images ...string) map[string]any {
	body := map[string]any{
		"listing_id": listingID,
		"model":      model,
		"rating":     rating,
		"content":    content,
	}
	if images != nil {
		body["images"] = images
	}
	return body
}

// submitReview posts a valid review and returns the response data object
// {"created": bool, "review": {...}}.
func (f *reviewFixture) submitReview(t *testing.T, buyerID int64, listing Listing, model string, rating int, content string, images ...string) map[string]any {
	t.Helper()
	w := f.do(t, http.MethodPost, "/api/marketplace/reviews", buyerID, 0,
		reviewBody(listing.ID, model, rating, content, images...))
	require.Equal(t, http.StatusOK, w.Code, "body: %s", w.Body.String())
	return apiData(t, decodeAPIBody(t, w))
}

func apiFloat(t *testing.T, m map[string]any, key string) float64 {
	t.Helper()
	v, ok := m[key].(float64)
	require.True(t, ok, "field %q must be a number, map: %v", key, m)
	return v
}

func mapKeys(m map[string]any) []string {
	keys := make([]string, 0, len(m))
	for k := range m {
		keys = append(keys, k)
	}
	return keys
}

func findReviewByContent(t *testing.T, items []any, content string) map[string]any {
	t.Helper()
	for _, it := range items {
		m, ok := it.(map[string]any)
		require.True(t, ok)
		if m["content"] == content {
			return m
		}
	}
	require.FailNow(t, "review not found in items", "content=%s items=%v", content, items)
	return nil
}

// assertNoBuyerIdentity asserts that a response body never carries the real
// buyer id or e-mail fields: only the anonymous code may identify the buyer.
func assertNoBuyerIdentity(t *testing.T, body string, buyerIDs ...int64) {
	t.Helper()
	for _, forbidden := range []string{"buyer_user_id", "buyer_email", "email", "user_id"} {
		assert.NotContains(t, body, forbidden, "response leaks %s", forbidden)
	}
	for _, id := range buyerIDs {
		assert.NotContains(t, body, strconv.FormatInt(id, 10), "response leaks buyer id %d", id)
	}
}

// ---------------------------------------------------------------------------
// 1. eligibility + request validation
// ---------------------------------------------------------------------------

func TestReviewEligibilityAndValidation(t *testing.T) {
	f := newReviewFixture(t)
	listing := f.addListing(t, f.sellerA, SeedVendorDeepSeek, []string{"deepseek-flash"}, ListingLive)
	other := f.addListing(t, f.sellerA, SeedVendorDeepSeek, []string{"deepseek-flash"}, ListingLive)
	deleted := f.addListing(t, f.sellerA, SeedVendorDeepSeek, []string{"deepseek-flash"}, ListingDeleted)
	f.seedRequest(t, f.buyerA, listing, RequestSuccess)
	f.seedRequest(t, f.buyerB, listing, RequestFailed)
	f.seedRequest(t, f.buyerA, deleted, RequestSuccess)

	// buyerA has a successful request on listing → accepted and stored.
	data := f.submitReview(t, f.buyerA, listing, "deepseek-flash", 5, "  很稳  ", "https://img.example/a.png")
	assert.Equal(t, true, data["created"])
	first := data["review"].(map[string]any)
	assert.ElementsMatch(t, []string{
		"id", "listing_id", "model", "rating", "content", "images", "status", "created_at", "updated_at",
	}, mapKeys(first))
	assert.Equal(t, "很稳", first["content"], "content is trimmed")
	assert.Equal(t, []any{"https://img.example/a.png"}, first["images"])
	assert.Equal(t, "visible", first["status"])
	assert.Equal(t, int64(5), apiNum(t, first, "rating"))

	// buyerB has only a failed request; buyerC never called the listing.
	for _, tc := range []struct {
		name  string
		buyer int64
	}{
		{"failed request only", f.buyerB},
		{"no request at all", f.buyerC},
	} {
		w := f.do(t, http.MethodPost, "/api/marketplace/reviews", tc.buyer, 0,
			reviewBody(listing.ID, "deepseek-flash", 5, "not allowed"))
		assert.Equal(t, http.StatusForbidden, w.Code, "%s: %s", tc.name, w.Body.String())
		assert.NotContains(t, w.Body.String(), "buyer_user_id")
	}

	// A successful request on a DIFFERENT listing does not qualify this one.
	w := f.do(t, http.MethodPost, "/api/marketplace/reviews", f.buyerA, 0,
		reviewBody(other.ID, "deepseek-flash", 5, "not allowed"))
	assert.Equal(t, http.StatusForbidden, w.Code, "body: %s", w.Body.String())

	longContent := strings.Repeat("字", 1001)
	fourImages := []string{"https://a.example/1.png", "https://a.example/2.png", "https://a.example/3.png", "https://a.example/4.png"}
	cases := []struct {
		name string
		body map[string]any
		want int
	}{
		{"rating below 1", reviewBody(listing.ID, "deepseek-flash", 0, "x"), http.StatusBadRequest},
		{"rating above 5", reviewBody(listing.ID, "deepseek-flash", 6, "x"), http.StatusBadRequest},
		{"content over 1000 characters", reviewBody(listing.ID, "deepseek-flash", 5, longContent), http.StatusBadRequest},
		{"more than 3 images", reviewBody(listing.ID, "deepseek-flash", 5, "x", fourImages...), http.StatusBadRequest},
		{"http image", reviewBody(listing.ID, "deepseek-flash", 5, "x", "http://img.example/a.png"), http.StatusBadRequest},
		{"javascript image", reviewBody(listing.ID, "deepseek-flash", 5, "x", "javascript:alert(1)"), http.StatusBadRequest},
		{"data image", reviewBody(listing.ID, "deepseek-flash", 5, "x", "data:image/png;base64,AAAA"), http.StatusBadRequest},
		{"empty image", reviewBody(listing.ID, "deepseek-flash", 5, "x", "   "), http.StatusBadRequest},
		{"empty model", reviewBody(listing.ID, "", 5, "x"), http.StatusBadRequest},
		{"unknown model", reviewBody(listing.ID, "no-such-model", 5, "x"), http.StatusBadRequest},
		{"model not served by listing", reviewBody(listing.ID, "deepseek-v4-pro", 5, "x"), http.StatusBadRequest},
		{"missing listing_id", reviewBody(0, "deepseek-flash", 5, "x"), http.StatusBadRequest},
		{"unknown listing", reviewBody(999999, "deepseek-flash", 5, "x"), http.StatusNotFound},
		{"deleted listing", reviewBody(deleted.ID, "deepseek-flash", 5, "x"), http.StatusNotFound},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			w := f.do(t, http.MethodPost, "/api/marketplace/reviews", f.buyerA, 0, tc.body)
			assert.Equal(t, tc.want, w.Code, "body: %s", w.Body.String())
		})
	}

	var count int64
	require.NoError(t, f.db.Model(&ListingReview{}).Count(&count).Error)
	assert.EqualValues(t, 1, count, "rejected submissions must not create rows")
	var stored ListingReview
	require.NoError(t, f.db.Where("buyer_user_id = ?", f.buyerA).Take(&stored).Error)
	assert.Equal(t, 5, stored.Rating, "rejected submissions must not update the accepted review")

	// A 1000-character content is accepted: the limit is in runes, not bytes.
	data = f.submitReview(t, f.buyerA, listing, "deepseek-flash", 4, strings.Repeat("好", 1000))
	assert.Equal(t, false, data["created"])
	review := data["review"].(map[string]any)
	assert.Equal(t, int64(4), apiNum(t, review, "rating"))
	assert.Equal(t, 1000, len([]rune(review["content"].(string))), "boundary content is kept in full")
	require.NoError(t, f.db.Model(&ListingReview{}).Count(&count).Error)
	assert.EqualValues(t, 1, count)
}

func TestEligibleReviewListings(t *testing.T) {
	f := newReviewFixture(t)
	listing := f.addListing(t, f.sellerA, SeedVendorDeepSeek, []string{"deepseek-flash"}, ListingLive)
	other := f.addListing(t, f.sellerA, SeedVendorDeepSeek, []string{"deepseek-flash"}, ListingLive)
	f.seedRequest(t, f.buyerA, listing, RequestSuccess)
	f.seedRequest(t, f.buyerA, other, "failed")

	w := f.do(t, http.MethodGet, "/api/marketplace/reviews/eligible", f.buyerA, 0, nil)
	require.Equal(t, http.StatusOK, w.Code, "body: %s", w.Body.String())
	data := apiData(t, decodeAPIBody(t, w))
	items, ok := data["items"].([]any)
	require.True(t, ok)
	require.Len(t, items, 1)
	first, ok := items[0].(map[string]any)
	require.True(t, ok)
	assert.Equal(t, float64(listing.ID), first["listing_id"])
	assert.Equal(t, "deepseek-flash", first["model"])
	assert.Equal(t, false, first["reviewed"])
	assert.Equal(t, float64(1), first["success_count"])

	f.submitReview(t, f.buyerA, listing, "deepseek-flash", 5, "很好用")
	w = f.do(t, http.MethodGet, "/api/marketplace/reviews/eligible", f.buyerA, 0, nil)
	require.Equal(t, http.StatusOK, w.Code)
	data = apiData(t, decodeAPIBody(t, w))
	items = data["items"].([]any)
	require.Len(t, items, 1)
	first = items[0].(map[string]any)
	assert.Equal(t, true, first["reviewed"])
	assert.Equal(t, ReviewStatusVisible, first["review_status"])

	// A buyer with no successful request gets an empty list, not an error.
	w = f.do(t, http.MethodGet, "/api/marketplace/reviews/eligible", f.buyerB, 0, nil)
	require.Equal(t, http.StatusOK, w.Code)
	data = apiData(t, decodeAPIBody(t, w))
	assert.Empty(t, data["items"])
}

// ---------------------------------------------------------------------------
// 2. one review per (listing, buyer): repeat POST updates it idempotently and
//    never un-hides an operator-hidden review
// ---------------------------------------------------------------------------

func TestReviewUpsertIdempotentAndPreservesHidden(t *testing.T) {
	f := newReviewFixture(t)
	listing := f.addListing(t, f.sellerA, SeedVendorDeepSeek, []string{"deepseek-flash"}, ListingLive)
	f.seedRequest(t, f.buyerA, listing, RequestSuccess)

	first := f.submitReview(t, f.buyerA, listing, "deepseek-flash", 4, "first", "https://img.example/1.png")
	firstReview := first["review"].(map[string]any)
	require.Equal(t, true, first["created"])
	id := apiNum(t, firstReview, "id")

	// Same buyer + listing: a pool alias, a new rating, content and images all
	// update the same row; the canonical model name is stored.
	second := f.submitReview(t, f.buyerA, listing, "DeepSeek-Flash", 5, "second", "https://img.example/2.png", "https://img.example/3.png")
	assert.Equal(t, false, second["created"])
	secondReview := second["review"].(map[string]any)
	assert.Equal(t, id, apiNum(t, secondReview, "id"), "repeat POST updates the same review")
	assert.Equal(t, "deepseek-flash", secondReview["model"], "an alias is stored as the standard model name")
	assert.Equal(t, int64(5), apiNum(t, secondReview, "rating"))
	assert.Equal(t, "second", secondReview["content"])
	assert.Equal(t, []any{"https://img.example/2.png", "https://img.example/3.png"}, secondReview["images"])
	assert.Equal(t, "visible", secondReview["status"])

	var count int64
	require.NoError(t, f.db.Model(&ListingReview{}).Count(&count).Error)
	assert.EqualValues(t, 1, count, "one row per (listing, buyer)")
	// The unique index is the database-level guard behind the upsert.
	require.Error(t, f.db.Create(&ListingReview{
		ListingID: listing.ID, SellerID: listing.SellerID, BuyerUserID: f.buyerA,
		Model: "deepseek-flash", Rating: 1, Content: "duplicate", Images: "[]", Status: ReviewStatusVisible,
	}).Error, "unique (listing_id, buyer_user_id) must reject a second row")

	// Operator hides it; the author's next edit must keep it hidden.
	hide := f.do(t, http.MethodPost, fmt.Sprintf("/api/marketplace/admin/reviews/%d/hide", id), 1, common.RoleAdminUser, nil)
	require.Equal(t, http.StatusOK, hide.Code, "body: %s", hide.Body.String())
	edited := f.submitReview(t, f.buyerA, listing, "deepseek-flash", 3, "edited while hidden")
	assert.Equal(t, false, edited["created"])
	editedReview := edited["review"].(map[string]any)
	assert.Equal(t, "hidden", editedReview["status"], "author edits do not bypass moderation")
	assert.Equal(t, []any{}, editedReview["images"], "an omitted image list is an empty array")
	assert.Equal(t, int64(3), apiNum(t, editedReview, "rating"))
	assert.Equal(t, "edited while hidden", editedReview["content"])

	var row ListingReview
	require.NoError(t, f.db.Where("id = ?", id).Take(&row).Error)
	assert.Equal(t, ReviewStatusHidden, row.Status)
	assert.Equal(t, 3, row.Rating)
	assert.Equal(t, "[]", row.Images, "images are stored as JSON text")

	// Hidden reviews stay out of the public list; seller and author views see
	// them with their status.
	w := f.do(t, http.MethodGet, "/api/marketplace/square/models/deepseek-flash/reviews", 0, 0, nil)
	require.Equal(t, http.StatusOK, w.Code, "body: %s", w.Body.String())
	assert.Equal(t, int64(0), apiNum(t, apiData(t, decodeAPIBody(t, w)), "total"))

	w = f.do(t, http.MethodGet, fmt.Sprintf("/api/marketplace/seller/listings/%d/reviews", listing.ID), f.sellerA, 0, nil)
	require.Equal(t, http.StatusOK, w.Code, "body: %s", w.Body.String())
	sellerItems := apiPageItems(t, apiData(t, decodeAPIBody(t, w)))
	require.Len(t, sellerItems, 1)
	assert.Equal(t, "hidden", sellerItems[0].(map[string]any)["status"])

	w = f.do(t, http.MethodGet, "/api/marketplace/reviews/mine", f.buyerA, 0, nil)
	require.Equal(t, http.StatusOK, w.Code, "body: %s", w.Body.String())
	mineItems := apiPageItems(t, apiData(t, decodeAPIBody(t, w)))
	require.Len(t, mineItems, 1)
	assert.Equal(t, "hidden", mineItems[0].(map[string]any)["status"])

	// Showing it again publishes the edited content.
	show := f.do(t, http.MethodPost, fmt.Sprintf("/api/marketplace/admin/reviews/%d/show", id), 1, common.RoleAdminUser, nil)
	require.Equal(t, http.StatusOK, show.Code, "body: %s", show.Body.String())
	w = f.do(t, http.MethodGet, "/api/marketplace/square/models/deepseek-flash/reviews", 0, 0, nil)
	require.Equal(t, http.StatusOK, w.Code)
	publicItems := apiPageItems(t, apiData(t, decodeAPIBody(t, w)))
	require.Len(t, publicItems, 1)
	assert.Equal(t, "edited while hidden", publicItems[0].(map[string]any)["content"])
	assert.Equal(t, int64(3), apiNum(t, publicItems[0].(map[string]any), "rating"))
}

// ---------------------------------------------------------------------------
// 3. public list: visible only, anonymous codes, no buyer identity, filters
// ---------------------------------------------------------------------------

func TestReviewPublicListPrivacyAndFilters(t *testing.T) {
	f := newReviewFixture(t)
	l1 := f.addListing(t, f.sellerA, SeedVendorDeepSeek, []string{"deepseek-flash"}, ListingLive)
	l2 := f.addListing(t, f.sellerB, SeedVendorDeepSeek, []string{"deepseek-flash"}, ListingLive)
	pro := f.addListing(t, f.sellerA, SeedVendorDeepSeek, []string{"deepseek-v4-pro"}, ListingLive)

	f.seedRequest(t, f.buyerA, l1, RequestSuccess)
	f.seedRequest(t, f.buyerB, l1, RequestSuccess)
	f.seedRequest(t, f.buyerC, l2, RequestSuccess)
	f.seedRequest(t, f.buyerD, l2, RequestSuccess)
	f.seedRequest(t, f.buyerA, pro, RequestSuccess)

	f.submitReview(t, f.buyerA, l1, "deepseek-flash", 5, "L1-A")
	f.submitReview(t, f.buyerB, l1, "deepseek-flash", 4, "L1-B")
	f.submitReview(t, f.buyerC, l2, "deepseek-flash", 3, "L2-C")
	hidden := f.submitReview(t, f.buyerD, l2, "deepseek-flash", 2, "L2-D-hidden")
	hiddenID := apiNum(t, hidden["review"].(map[string]any), "id")
	require.NoError(t, f.db.Model(&ListingReview{}).Where("id = ?", hiddenID).
		Update("status", ReviewStatusHidden).Error)
	f.submitReview(t, f.buyerA, pro, "deepseek-v4-pro", 1, "pro")

	// Full visible list: newest first, hidden row excluded.
	w := f.do(t, http.MethodGet, "/api/marketplace/square/models/deepseek-flash/reviews", 0, 0, nil)
	require.Equal(t, http.StatusOK, w.Code, "body: %s", w.Body.String())
	body := w.Body.String()
	assertNoBuyerIdentity(t, body, f.buyerA, f.buyerB, f.buyerC, f.buyerD)
	page := apiData(t, decodeAPIBody(t, w))
	assert.Equal(t, int64(1), apiNum(t, page, "page"))
	assert.Equal(t, int64(20), apiNum(t, page, "page_size"))
	assert.Equal(t, int64(3), apiNum(t, page, "total"), "hidden review is not counted")
	items := apiPageItems(t, page)
	require.Len(t, items, 3)
	assert.Equal(t, []any{"L2-C", "L1-B", "L1-A"}, []any{
		items[0].(map[string]any)["content"],
		items[1].(map[string]any)["content"],
		items[2].(map[string]any)["content"],
	}, "newest first")

	codeL1A, err := AnonBuyerCode(f.sellerA, f.buyerA)
	require.NoError(t, err)
	codeL1B, err := AnonBuyerCode(f.sellerA, f.buyerB)
	require.NoError(t, err)
	codeL2C, err := AnonBuyerCode(f.sellerB, f.buyerC)
	require.NoError(t, err)
	want := []struct {
		content string
		code    string
	}{
		{"L2-C", codeL2C},
		{"L1-B", codeL1B},
		{"L1-A", codeL1A},
	}
	for i, tc := range want {
		item := items[i].(map[string]any)
		assert.ElementsMatch(t, []string{
			"id", "model", "rating", "content", "images", "buyer_code", "buyer_name", "created_at", "updated_at",
		}, mapKeys(item), "public review item carries no listing/seller/buyer id field")
		assert.Equal(t, tc.content, item["content"])
		assert.Equal(t, tc.code, item["buyer_code"], "buyer appears as the seller-scoped anonymous code")
		assert.Equal(t, "匿名买家", item["buyer_name"])
		assert.Equal(t, "deepseek-flash", item["model"])
		assert.Equal(t, []any{}, item["images"])
	}

	// The optional listing_id filter narrows without echoing the id back.
	w = f.do(t, http.MethodGet, fmt.Sprintf("/api/marketplace/square/models/deepseek-flash/reviews?listing_id=%d", l1.ID), 0, 0, nil)
	require.Equal(t, http.StatusOK, w.Code, "body: %s", w.Body.String())
	assert.NotContains(t, w.Body.String(), "listing_id")
	filtered := apiData(t, decodeAPIBody(t, w))
	assert.Equal(t, int64(2), apiNum(t, filtered, "total"))
	for _, it := range apiPageItems(t, filtered) {
		assert.NotEqual(t, "L2-C", it.(map[string]any)["content"])
	}

	// A pool alias in the path resolves to the standard model.
	w = f.do(t, http.MethodGet, "/api/marketplace/square/models/DeepSeek-Flash/reviews", 0, 0, nil)
	require.Equal(t, http.StatusOK, w.Code, "body: %s", w.Body.String())
	assert.Equal(t, int64(3), apiNum(t, apiData(t, decodeAPIBody(t, w)), "total"))

	// Pagination: p + page_size with total over all visible rows.
	w = f.do(t, http.MethodGet, "/api/marketplace/square/models/deepseek-flash/reviews?p=2&page_size=1", 0, 0, nil)
	require.Equal(t, http.StatusOK, w.Code, "body: %s", w.Body.String())
	secondPage := apiData(t, decodeAPIBody(t, w))
	assert.Equal(t, int64(2), apiNum(t, secondPage, "page"))
	assert.Equal(t, int64(1), apiNum(t, secondPage, "page_size"))
	assert.Equal(t, int64(3), apiNum(t, secondPage, "total"))
	secondItems := apiPageItems(t, secondPage)
	require.Len(t, secondItems, 1)
	assert.Equal(t, "L1-B", secondItems[0].(map[string]any)["content"])
	w = f.do(t, http.MethodGet, "/api/marketplace/square/models/deepseek-flash/reviews?p=4&page_size=1", 0, 0, nil)
	require.Equal(t, http.StatusOK, w.Code)
	pastEnd := apiData(t, decodeAPIBody(t, w))
	assert.Equal(t, int64(3), apiNum(t, pastEnd, "total"))
	assert.Empty(t, apiPageItems(t, pastEnd))

	// Reviews of another model never mix in.
	w = f.do(t, http.MethodGet, "/api/marketplace/square/models/deepseek-v4-pro/reviews", 0, 0, nil)
	require.Equal(t, http.StatusOK, w.Code, "body: %s", w.Body.String())
	proPage := apiData(t, decodeAPIBody(t, w))
	assert.Equal(t, int64(1), apiNum(t, proPage, "total"))
	proItems := apiPageItems(t, proPage)
	require.Len(t, proItems, 1)
	assert.Equal(t, "pro", proItems[0].(map[string]any)["content"])

	// Unknown models are 404; a malformed listing_id filter is 400.
	assert.Equal(t, http.StatusNotFound, f.do(t, http.MethodGet, "/api/marketplace/square/models/no-such-model/reviews", 0, 0, nil).Code)
	assert.Equal(t, http.StatusBadRequest, f.do(t, http.MethodGet, "/api/marketplace/square/models/deepseek-flash/reviews?listing_id=abc", 0, 0, nil).Code)
	assert.Equal(t, http.StatusBadRequest, f.do(t, http.MethodGet, "/api/marketplace/square/models/deepseek-flash/reviews?listing_id=0", 0, 0, nil).Code)
}

// ---------------------------------------------------------------------------
// 4. seller view: visible + hidden for own listings only, anonymous buyer
// ---------------------------------------------------------------------------

func TestReviewSellerListingViewAndOwnership(t *testing.T) {
	f := newReviewFixture(t)
	l1 := f.addListing(t, f.sellerA, SeedVendorDeepSeek, []string{"deepseek-flash"}, ListingLive)
	l2 := f.addListing(t, f.sellerB, SeedVendorDeepSeek, []string{"deepseek-flash"}, ListingLive)
	f.seedRequest(t, f.buyerA, l1, RequestSuccess)
	f.seedRequest(t, f.buyerB, l1, RequestSuccess)
	f.seedRequest(t, f.buyerA, l2, RequestSuccess)

	f.submitReview(t, f.buyerA, l1, "deepseek-flash", 5, "visible review")
	hidden := f.submitReview(t, f.buyerB, l1, "deepseek-flash", 2, "hidden review")
	hiddenID := apiNum(t, hidden["review"].(map[string]any), "id")
	require.NoError(t, f.db.Model(&ListingReview{}).Where("id = ?", hiddenID).
		Update("status", ReviewStatusHidden).Error)
	f.submitReview(t, f.buyerA, l2, "deepseek-flash", 4, "other seller review")

	// The owner sees visible AND hidden reviews of the listing.
	w := f.do(t, http.MethodGet, fmt.Sprintf("/api/marketplace/seller/listings/%d/reviews", l1.ID), f.sellerA, 0, nil)
	require.Equal(t, http.StatusOK, w.Code, "body: %s", w.Body.String())
	body := w.Body.String()
	assertNoBuyerIdentity(t, body, f.buyerA, f.buyerB)
	page := apiData(t, decodeAPIBody(t, w))
	assert.Equal(t, int64(2), apiNum(t, page, "total"))
	items := apiPageItems(t, page)
	require.Len(t, items, 2)
	visibleByContent := map[string]map[string]any{}
	for _, it := range items {
		item := it.(map[string]any)
		assert.ElementsMatch(t, []string{
			"id", "listing_id", "model", "rating", "content", "images", "status", "buyer_code", "created_at", "updated_at",
		}, mapKeys(item), "seller item exposes no buyer_user_id/seller_id/email")
		visibleByContent[item["content"].(string)] = item
	}
	codeA, err := AnonBuyerCode(f.sellerA, f.buyerA)
	require.NoError(t, err)
	codeB, err := AnonBuyerCode(f.sellerA, f.buyerB)
	require.NoError(t, err)
	first := visibleByContent["visible review"]
	second := visibleByContent["hidden review"]
	require.NotNil(t, first)
	require.NotNil(t, second)
	assert.Equal(t, "visible", first["status"])
	assert.Equal(t, codeA, first["buyer_code"])
	assert.Equal(t, "deepseek-flash", first["model"])
	assert.Equal(t, int64(5), apiNum(t, first, "rating"))
	assert.Equal(t, "hidden", second["status"])
	assert.Equal(t, codeB, second["buyer_code"])

	// Optional status filter.
	w = f.do(t, http.MethodGet, fmt.Sprintf("/api/marketplace/seller/listings/%d/reviews?status=hidden", l1.ID), f.sellerA, 0, nil)
	require.Equal(t, http.StatusOK, w.Code, "body: %s", w.Body.String())
	hiddenPage := apiData(t, decodeAPIBody(t, w))
	assert.Equal(t, int64(1), apiNum(t, hiddenPage, "total"))
	hiddenItems := apiPageItems(t, hiddenPage)
	require.Len(t, hiddenItems, 1)
	assert.Equal(t, "hidden review", hiddenItems[0].(map[string]any)["content"])
	w = f.do(t, http.MethodGet, fmt.Sprintf("/api/marketplace/seller/listings/%d/reviews?status=visible", l1.ID), f.sellerA, 0, nil)
	require.Equal(t, http.StatusOK, w.Code)
	assert.Equal(t, int64(1), apiNum(t, apiData(t, decodeAPIBody(t, w)), "total"))
	w = f.do(t, http.MethodGet, fmt.Sprintf("/api/marketplace/seller/listings/%d/reviews?status=all", l1.ID), f.sellerA, 0, nil)
	assert.Equal(t, http.StatusBadRequest, w.Code)

	// A foreign listing and a missing listing give the identical 404.
	foreign := f.do(t, http.MethodGet, fmt.Sprintf("/api/marketplace/seller/listings/%d/reviews", l2.ID), f.sellerA, 0, nil)
	missing := f.do(t, http.MethodGet, "/api/marketplace/seller/listings/999999/reviews", f.sellerA, 0, nil)
	assert.Equal(t, http.StatusNotFound, foreign.Code)
	assert.Equal(t, http.StatusNotFound, missing.Code)
	assert.Equal(t, decodeAPIBody(t, missing)["message"], decodeAPIBody(t, foreign)["message"],
		"foreign and missing listings are indistinguishable")
	assert.Equal(t, http.StatusNotFound, f.do(t, http.MethodGet, fmt.Sprintf("/api/marketplace/seller/listings/%d/reviews", l1.ID), f.sellerB, 0, nil).Code)
	assert.Equal(t, http.StatusBadRequest, f.do(t, http.MethodGet, "/api/marketplace/seller/listings/not-a-number/reviews", f.sellerA, 0, nil).Code)
	assert.Equal(t, http.StatusUnauthorized, f.do(t, http.MethodGet, fmt.Sprintf("/api/marketplace/seller/listings/%d/reviews", l1.ID), 0, 0, nil).Code)
}

// ---------------------------------------------------------------------------
// 5. GET /reviews/mine: only the caller's own reviews, paginated
// ---------------------------------------------------------------------------

func TestReviewMineList(t *testing.T) {
	f := newReviewFixture(t)
	l1 := f.addListing(t, f.sellerA, SeedVendorDeepSeek, []string{"deepseek-flash"}, ListingLive)
	l2 := f.addListing(t, f.sellerB, SeedVendorDeepSeek, []string{"deepseek-flash"}, ListingLive)
	f.seedRequest(t, f.buyerA, l1, RequestSuccess)
	f.seedRequest(t, f.buyerA, l2, RequestSuccess)
	f.seedRequest(t, f.buyerB, l1, RequestSuccess)

	f.submitReview(t, f.buyerA, l1, "deepseek-flash", 5, "A on L1", "https://img.example/a.png")
	f.submitReview(t, f.buyerA, l2, "deepseek-flash", 4, "A on L2")
	f.submitReview(t, f.buyerB, l1, "deepseek-flash", 2, "B on L1")

	w := f.do(t, http.MethodGet, "/api/marketplace/reviews/mine", f.buyerA, 0, nil)
	require.Equal(t, http.StatusOK, w.Code, "body: %s", w.Body.String())
	body := w.Body.String()
	assertNoBuyerIdentity(t, body, f.buyerA, f.buyerB)
	page := apiData(t, decodeAPIBody(t, w))
	assert.Equal(t, int64(2), apiNum(t, page, "total"), "only the caller's reviews")
	items := apiPageItems(t, page)
	require.Len(t, items, 2)
	for _, it := range items {
		item := it.(map[string]any)
		assert.ElementsMatch(t, []string{
			"id", "listing_id", "model", "rating", "content", "images", "status", "created_at", "updated_at",
		}, mapKeys(item))
		assert.NotEqual(t, "B on L1", item["content"], "another buyer's review must not leak into mine")
	}
	// Newest first: l2's review was written after l1's.
	assert.Equal(t, "A on L2", items[0].(map[string]any)["content"])
	assert.Equal(t, l1.ID, apiNum(t, items[1].(map[string]any), "listing_id"))
	assert.Equal(t, []any{"https://img.example/a.png"}, items[1].(map[string]any)["images"])

	// Paging keeps total fixed and pages disjoint.
	w = f.do(t, http.MethodGet, "/api/marketplace/reviews/mine?p=1&page_size=1", f.buyerA, 0, nil)
	require.Equal(t, http.StatusOK, w.Code, "body: %s", w.Body.String())
	firstPage := apiData(t, decodeAPIBody(t, w))
	assert.Equal(t, int64(2), apiNum(t, firstPage, "total"))
	assert.Len(t, apiPageItems(t, firstPage), 1)
	w = f.do(t, http.MethodGet, "/api/marketplace/reviews/mine?p=2&page_size=1", f.buyerA, 0, nil)
	require.Equal(t, http.StatusOK, w.Code)
	secondPage := apiData(t, decodeAPIBody(t, w))
	assert.Equal(t, int64(2), apiNum(t, secondPage, "total"))
	secondItems := apiPageItems(t, secondPage)
	require.Len(t, secondItems, 1)
	assert.Equal(t, "A on L1", secondItems[0].(map[string]any)["content"])

	// A buyer with no reviews gets an empty page, not an error.
	w = f.do(t, http.MethodGet, "/api/marketplace/reviews/mine", f.buyerC, 0, nil)
	require.Equal(t, http.StatusOK, w.Code, "body: %s", w.Body.String())
	empty := apiData(t, decodeAPIBody(t, w))
	assert.Equal(t, int64(0), apiNum(t, empty, "total"))
	assert.Empty(t, apiPageItems(t, empty))

	assert.Equal(t, http.StatusUnauthorized, f.do(t, http.MethodGet, "/api/marketplace/reviews/mine", 0, 0, nil).Code)
}

// ---------------------------------------------------------------------------
// 6. square aggregates: rating_avg (two decimals) / rating_count, visible only,
//    per model and per channel
// ---------------------------------------------------------------------------

func TestSquareReviewAggregates(t *testing.T) {
	f := newReviewFixture(t)
	// The hosted cloud channels ship unverified; verify them so the detail
	// page lists them and their channel aggregates are observable.
	require.NoError(t, f.db.Model(&ChannelModel{}).
		Where("channel_slug IN ? AND model = ?", []string{"volcengine-ark", "aliyun-bailian"}, "deepseek-flash").
		Updates(map[string]any{"verified": true, "fingerprint_ratio": 1.0}).Error)

	lDeep1 := f.addListing(t, f.sellerA, SeedVendorDeepSeek, []string{"deepseek-flash"}, ListingLive)
	lDeep2 := f.addListing(t, f.sellerB, SeedVendorDeepSeek, []string{"deepseek-flash"}, ListingLive)
	lArk := f.addListing(t, f.sellerA, "volcengine-ark", []string{"deepseek-flash"}, ListingLive)
	lPro := f.addListing(t, f.sellerA, SeedVendorDeepSeek, []string{"deepseek-v4-pro"}, ListingLive)

	f.seedRequest(t, f.buyerA, lDeep1, RequestSuccess)
	f.seedRequest(t, f.buyerB, lDeep2, RequestSuccess)
	f.seedRequest(t, f.buyerC, lArk, RequestSuccess)
	f.seedRequest(t, f.buyerD, lDeep1, RequestSuccess)
	f.seedRequest(t, f.buyerE, lDeep2, RequestSuccess)
	f.seedRequest(t, f.buyerF, lArk, RequestSuccess)
	f.seedRequest(t, f.buyerA, lPro, RequestSuccess)

	// deepseek-flash visible ratings: 5 (deepseek) + 4,5 (deepseek) + 3,4 (ark)
	// = 21/5 = 4.2; hidden 1 on deepseek is never counted.
	f.submitReview(t, f.buyerA, lDeep1, "deepseek-flash", 5, "deep1-a")
	f.submitReview(t, f.buyerB, lDeep2, "deepseek-flash", 4, "deep2-b")
	f.submitReview(t, f.buyerC, lArk, "deepseek-flash", 3, "ark-c")
	hidden := f.submitReview(t, f.buyerD, lDeep1, "deepseek-flash", 1, "deep1-d-hidden")
	f.submitReview(t, f.buyerE, lDeep2, "deepseek-flash", 5, "deep2-e")
	f.submitReview(t, f.buyerF, lArk, "deepseek-flash", 4, "ark-f")
	f.submitReview(t, f.buyerA, lPro, "deepseek-v4-pro", 1, "pro-g")
	hiddenID := apiNum(t, hidden["review"].(map[string]any), "id")
	require.NoError(t, f.db.Model(&ListingReview{}).Where("id = ?", hiddenID).
		Update("status", ReviewStatusHidden).Error)

	// List endpoint: per-model aggregates, zero for models without reviews.
	w := f.do(t, http.MethodGet, "/api/marketplace/square/models", 0, 0, nil)
	require.Equal(t, http.StatusOK, w.Code, "body: %s", w.Body.String())
	assert.NotContains(t, w.Body.String(), "buyer_user_id")
	items := decodeAPIBody(t, w)["data"].([]any)
	flash := findSquareItem(t, items, "deepseek-flash")
	assert.InDelta(t, 4.2, apiFloat(t, flash, "rating_avg"), 1e-9)
	assert.Equal(t, int64(5), apiNum(t, flash, "rating_count"))
	// Existing aggregate fields stay intact next to the rating fields.
	assert.Equal(t, int64(3), apiNum(t, flash, "listing_count"))
	assert.Equal(t, int64(2), apiNum(t, flash, "channel_count"))

	pro := findSquareItem(t, items, "deepseek-v4-pro")
	assert.InDelta(t, 1.0, apiFloat(t, pro, "rating_avg"), 1e-9)
	assert.Equal(t, int64(1), apiNum(t, pro, "rating_count"), "other models' reviews do not leak in")

	qwen := findSquareItem(t, items, "qwen3.8-max")
	assert.InDelta(t, 0.0, apiFloat(t, qwen, "rating_avg"), 0)
	assert.Equal(t, int64(0), apiNum(t, qwen, "rating_count"), "no visible reviews → zero aggregate")

	// Detail endpoint: model aggregate plus per-channel aggregates.
	w = f.do(t, http.MethodGet, "/api/marketplace/square/models/deepseek-flash", 0, 0, nil)
	require.Equal(t, http.StatusOK, w.Code, "body: %s", w.Body.String())
	detail := apiData(t, decodeAPIBody(t, w))
	assert.InDelta(t, 4.2, apiFloat(t, detail, "rating_avg"), 1e-9)
	assert.Equal(t, int64(5), apiNum(t, detail, "rating_count"))
	channels, ok := detail["channels"].([]any)
	require.True(t, ok, "channels must be an array: %v", detail)
	deepseek := findSquareChannel(t, channels, "deepseek")
	assert.InDelta(t, 4.67, apiFloat(t, deepseek, "rating_avg"), 1e-9, "14/3 rounds to two decimals")
	assert.Equal(t, int64(3), apiNum(t, deepseek, "rating_count"))
	ark := findSquareChannel(t, channels, "volcengine-ark")
	assert.InDelta(t, 3.5, apiFloat(t, ark, "rating_avg"), 1e-9)
	assert.Equal(t, int64(2), apiNum(t, ark, "rating_count"))
	aliyun := findSquareChannel(t, channels, "aliyun-bailian")
	assert.InDelta(t, 0.0, apiFloat(t, aliyun, "rating_avg"), 0)
	assert.Equal(t, int64(0), apiNum(t, aliyun, "rating_count"))

	// Hiding a visible review removes it from both the model and channel
	// aggregates on the next request: visible ratings become 5,3,5,4 = 17/4.
	var bRow ListingReview
	require.NoError(t, f.db.Where("content = ?", "deep2-b").Take(&bRow).Error)
	bID := bRow.ID
	hide := f.do(t, http.MethodPost, fmt.Sprintf("/api/marketplace/admin/reviews/%d/hide", bID), 1, common.RoleAdminUser, nil)
	require.Equal(t, http.StatusOK, hide.Code, "body: %s", hide.Body.String())

	w = f.do(t, http.MethodGet, "/api/marketplace/square/models/deepseek-flash", 0, 0, nil)
	require.Equal(t, http.StatusOK, w.Code, "body: %s", w.Body.String())
	detail = apiData(t, decodeAPIBody(t, w))
	assert.InDelta(t, 4.25, apiFloat(t, detail, "rating_avg"), 1e-9)
	assert.Equal(t, int64(4), apiNum(t, detail, "rating_count"))
	channels, ok = detail["channels"].([]any)
	require.True(t, ok)
	deepseek = findSquareChannel(t, channels, "deepseek")
	assert.InDelta(t, 5.0, apiFloat(t, deepseek, "rating_avg"), 1e-9, "deepseek: (5+5)/2")
	assert.Equal(t, int64(2), apiNum(t, deepseek, "rating_count"))
	ark = findSquareChannel(t, channels, "volcengine-ark")
	assert.InDelta(t, 3.5, apiFloat(t, ark, "rating_avg"), 1e-9, "ark aggregate is unaffected")

	w = f.do(t, http.MethodGet, "/api/marketplace/square/models", 0, 0, nil)
	require.Equal(t, http.StatusOK, w.Code)
	flash = findSquareItem(t, decodeAPIBody(t, w)["data"].([]any), "deepseek-flash")
	assert.InDelta(t, 4.25, apiFloat(t, flash, "rating_avg"), 1e-9)
	assert.Equal(t, int64(4), apiNum(t, flash, "rating_count"))
}

// ---------------------------------------------------------------------------
// 7. operator moderation: admin-only, anonymous buyer code only, hide/show
// ---------------------------------------------------------------------------

func TestReviewAdminModeration(t *testing.T) {
	f := newReviewFixture(t)
	listing := f.addListing(t, f.sellerA, SeedVendorDeepSeek, []string{"deepseek-flash"}, ListingLive)
	f.seedRequest(t, f.buyerA, listing, RequestSuccess)
	f.seedRequest(t, f.buyerB, listing, RequestSuccess)
	f.submitReview(t, f.buyerA, listing, "deepseek-flash", 5, "keep", "https://img.example/keep.png")
	toHide := f.submitReview(t, f.buyerB, listing, "deepseek-flash", 2, "to hide")
	toHideID := apiNum(t, toHide["review"].(map[string]any), "id")

	// A common user and an anonymous caller cannot reach moderation.
	assert.Equal(t, http.StatusUnauthorized, f.do(t, http.MethodGet, "/api/marketplace/admin/reviews", 0, 0, nil).Code)
	assert.Equal(t, http.StatusForbidden, f.do(t, http.MethodGet, "/api/marketplace/admin/reviews", f.buyerA, common.RoleCommonUser, nil).Code)
	assert.Equal(t, http.StatusForbidden, f.do(t, http.MethodPost, fmt.Sprintf("/api/marketplace/admin/reviews/%d/hide", toHideID), f.buyerA, common.RoleCommonUser, nil).Code)
	assert.Equal(t, http.StatusForbidden, f.do(t, http.MethodPost, "/api/marketplace/admin/reviews/1/show", f.buyerA, common.RoleCommonUser, nil).Code)

	w := f.do(t, http.MethodGet, "/api/marketplace/admin/reviews", 1, common.RoleAdminUser, nil)
	require.Equal(t, http.StatusOK, w.Code, "body: %s", w.Body.String())
	body := w.Body.String()
	assertNoBuyerIdentity(t, body, f.buyerA, f.buyerB)
	page := apiData(t, decodeAPIBody(t, w))
	assert.Equal(t, int64(2), apiNum(t, page, "total"), "moderation sees visible and hidden reviews")
	items := apiPageItems(t, page)
	require.Len(t, items, 2)
	keep := findReviewByContent(t, items, "keep")
	hideRow := findReviewByContent(t, items, "to hide")
	for _, item := range []map[string]any{keep, hideRow} {
		assert.ElementsMatch(t, []string{
			"id", "listing_id", "seller_id", "model", "rating", "content", "images", "status", "buyer_code", "created_at", "updated_at",
		}, mapKeys(item), "operator item carries the anonymous code, never buyer_user_id")
		assert.Equal(t, listing.ID, apiNum(t, item, "listing_id"))
		assert.Equal(t, f.sellerA, apiNum(t, item, "seller_id"))
		assert.Equal(t, "deepseek-flash", item["model"])
		assert.Equal(t, "visible", item["status"])
	}
	codeA, err := AnonBuyerCode(f.sellerA, f.buyerA)
	require.NoError(t, err)
	codeB, err := AnonBuyerCode(f.sellerA, f.buyerB)
	require.NoError(t, err)
	assert.Equal(t, codeA, keep["buyer_code"])
	assert.Equal(t, codeB, hideRow["buyer_code"])
	assert.Equal(t, []any{"https://img.example/keep.png"}, keep["images"])

	// status filter validation.
	w = f.do(t, http.MethodGet, "/api/marketplace/admin/reviews?status=hidden", 1, common.RoleAdminUser, nil)
	require.Equal(t, http.StatusOK, w.Code, "body: %s", w.Body.String())
	assert.Equal(t, int64(0), apiNum(t, apiData(t, decodeAPIBody(t, w)), "total"))
	assert.Equal(t, http.StatusBadRequest, f.do(t, http.MethodGet, "/api/marketplace/admin/reviews?status=pending", 1, common.RoleAdminUser, nil).Code)

	// Hide: status flips, content is untouched, the public list drops the row.
	w = f.do(t, http.MethodPost, fmt.Sprintf("/api/marketplace/admin/reviews/%d/hide", toHideID), 1, common.RoleAdminUser, nil)
	require.Equal(t, http.StatusOK, w.Code, "body: %s", w.Body.String())
	hiddenView := apiData(t, decodeAPIBody(t, w))
	assert.Equal(t, toHideID, apiNum(t, hiddenView, "id"))
	assert.Equal(t, "hidden", hiddenView["status"])
	assert.Equal(t, "to hide", hiddenView["content"])
	assert.Equal(t, codeB, hiddenView["buyer_code"])

	// Repeating the same status is idempotent.
	w = f.do(t, http.MethodPost, fmt.Sprintf("/api/marketplace/admin/reviews/%d/hide", toHideID), 1, common.RoleAdminUser, nil)
	require.Equal(t, http.StatusOK, w.Code, "body: %s", w.Body.String())
	assert.Equal(t, "hidden", apiData(t, decodeAPIBody(t, w))["status"])

	w = f.do(t, http.MethodGet, "/api/marketplace/admin/reviews?status=hidden", 1, common.RoleAdminUser, nil)
	require.Equal(t, http.StatusOK, w.Code, "body: %s", w.Body.String())
	hiddenPage := apiData(t, decodeAPIBody(t, w))
	assert.Equal(t, int64(1), apiNum(t, hiddenPage, "total"))
	assert.Equal(t, "to hide", apiPageItems(t, hiddenPage)[0].(map[string]any)["content"])

	w = f.do(t, http.MethodGet, "/api/marketplace/square/models/deepseek-flash/reviews", 0, 0, nil)
	require.Equal(t, http.StatusOK, w.Code)
	publicPage := apiData(t, decodeAPIBody(t, w))
	assert.Equal(t, int64(1), apiNum(t, publicPage, "total"))
	assert.Equal(t, "keep", apiPageItems(t, publicPage)[0].(map[string]any)["content"])

	w = f.do(t, http.MethodGet, fmt.Sprintf("/api/marketplace/seller/listings/%d/reviews", listing.ID), f.sellerA, 0, nil)
	require.Equal(t, http.StatusOK, w.Code)
	assert.Equal(t, int64(2), apiNum(t, apiData(t, decodeAPIBody(t, w)), "total"), "seller still sees the hidden row")

	// Show: publishes it again; root passes the admin gate too.
	w = f.do(t, http.MethodPost, fmt.Sprintf("/api/marketplace/admin/reviews/%d/show", toHideID), 1, common.RoleRootUser, nil)
	require.Equal(t, http.StatusOK, w.Code, "body: %s", w.Body.String())
	assert.Equal(t, "visible", apiData(t, decodeAPIBody(t, w))["status"])
	w = f.do(t, http.MethodGet, "/api/marketplace/square/models/deepseek-flash/reviews", 0, 0, nil)
	require.Equal(t, http.StatusOK, w.Code)
	assert.Equal(t, int64(2), apiNum(t, apiData(t, decodeAPIBody(t, w)), "total"))

	// Unknown / malformed review ids.
	assert.Equal(t, http.StatusNotFound, f.do(t, http.MethodPost, "/api/marketplace/admin/reviews/999999/hide", 1, common.RoleAdminUser, nil).Code)
	assert.Equal(t, http.StatusBadRequest, f.do(t, http.MethodPost, "/api/marketplace/admin/reviews/not-a-number/hide", 1, common.RoleAdminUser, nil).Code)
}

// ---------------------------------------------------------------------------
// 8. anonymous-code reads fail closed when MP_KEY_SECRET is not configured,
//    matching the existing seller share-record endpoints
// ---------------------------------------------------------------------------

func TestReviewAnonymousCodeRequiresSecret(t *testing.T) {
	f := newReviewFixture(t)
	listing := f.addListing(t, f.sellerA, SeedVendorDeepSeek, []string{"deepseek-flash"}, ListingLive)
	f.seedRequest(t, f.buyerA, listing, RequestSuccess)
	f.submitReview(t, f.buyerA, listing, "deepseek-flash", 5, "needs a code")

	SetAnonSecret("")
	// Public list, seller list and operator list cannot derive the anonymous
	// code: they answer 500 like GET /records/shares and never fall back to the
	// real buyer id.
	for _, tc := range []struct {
		name string
		path string
		role int
	}{
		{"public", "/api/marketplace/square/models/deepseek-flash/reviews", 0},
		{"seller", fmt.Sprintf("/api/marketplace/seller/listings/%d/reviews", listing.ID), 0},
		{"admin", "/api/marketplace/admin/reviews", common.RoleAdminUser},
	} {
		w := f.do(t, http.MethodGet, tc.path, f.sellerA, tc.role, nil)
		assert.Equal(t, http.StatusInternalServerError, w.Code, "%s: %s", tc.name, w.Body.String())
		assert.NotContains(t, w.Body.String(), "buyer_user_id")
		assert.NotContains(t, w.Body.String(), "8201")
	}

	// The author's own list needs no anonymous code and keeps working.
	w := f.do(t, http.MethodGet, "/api/marketplace/reviews/mine", f.buyerA, 0, nil)
	assert.Equal(t, http.StatusOK, w.Code, "body: %s", w.Body.String())
	assert.NotContains(t, w.Body.String(), "buyer_user_id")
	assert.Equal(t, int64(1), apiNum(t, apiData(t, decodeAPIBody(t, w)), "total"))

	// Submitting a review needs no anonymous code either.
	edited := f.submitReview(t, f.buyerA, listing, "deepseek-flash", 4, "still writable")
	assert.Equal(t, false, edited["created"])
	assert.Equal(t, "visible", edited["review"].(map[string]any)["status"])
}

// ---------------------------------------------------------------------------
// SC review reward hook: only the first creation of a review earns SC, a repeat
// POST never rewards again, the daily cap is per buyer and per seller channel,
// and 0/0 disables rewards without affecting the review response.
// ---------------------------------------------------------------------------

func reviewSCLedgerRows(t *testing.T, db *gorm.DB, userID int64) []model.SCLedger {
	t.Helper()
	var rows []model.SCLedger
	require.NoError(t, db.Where("user_id = ?", userID).Order("id ASC").Find(&rows).Error)
	return rows
}

func reviewSCBalance(t *testing.T, db *gorm.DB, userID int64) int64 {
	t.Helper()
	var account model.SCAccount
	err := db.Where("user_id = ?", userID).Take(&account).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return 0
	}
	require.NoError(t, err)
	return account.Balance
}

func TestReviewRewardSC(t *testing.T) {
	f := newReviewFixture(t)

	// The reward hook reads model.DB and the option map; point both at the
	// review fixture and restore them afterwards so every other review test
	// stays hermetic.
	oldModelDB := model.DB
	model.DB = f.db
	t.Cleanup(func() { model.DB = oldModelDB })
	require.NoError(t, f.db.AutoMigrate(
		&model.Option{},
		&model.SCAccount{},
		&model.SCLedger{},
		&model.SCShopItem{},
		&model.SCOrder{},
	))
	common.OptionMapRWMutex.Lock()
	oldOptionMap := common.OptionMap
	common.OptionMap = map[string]string{}
	common.OptionMapRWMutex.Unlock()
	t.Cleanup(func() {
		common.OptionMapRWMutex.Lock()
		common.OptionMap = oldOptionMap
		common.OptionMapRWMutex.Unlock()
	})

	listing1 := f.addListing(t, f.sellerA, SeedVendorDeepSeek, []string{"deepseek-flash"}, ListingLive)
	listing2 := f.addListing(t, f.sellerA, SeedVendorDeepSeek, []string{"deepseek-flash"}, ListingLive)
	listing3 := f.addListing(t, f.sellerA, SeedVendorDeepSeek, []string{"deepseek-flash"}, ListingLive)
	listingB := f.addListing(t, f.sellerB, SeedVendorDeepSeek, []string{"deepseek-flash"}, ListingLive)
	listingB2 := f.addListing(t, f.sellerB, SeedVendorDeepSeek, []string{"deepseek-flash"}, ListingLive)
	f.seedRequest(t, f.buyerA, listing1, RequestSuccess)
	f.seedRequest(t, f.buyerA, listing2, RequestSuccess)
	f.seedRequest(t, f.buyerA, listing3, RequestSuccess)
	f.seedRequest(t, f.buyerB, listing1, RequestSuccess)
	f.seedRequest(t, f.buyerC, listingB, RequestSuccess)
	f.seedRequest(t, f.buyerC, listingB2, RequestSuccess)

	// Default configuration (0/0): a first review is created normally and earns
	// no SC; no account or ledger row appears.
	first := f.submitReview(t, f.buyerA, listing1, "deepseek-flash", 5, "first")
	assert.Equal(t, true, first["created"])
	assert.Empty(t, reviewSCLedgerRows(t, f.db, f.buyerA))
	assert.Zero(t, reviewSCBalance(t, f.db, f.buyerA))

	// Enable rewards: 25 SC per review, 5 rewarded reviews per buyer per seller
	// channel per day.
	saved, err := model.SaveReviewRewardConfig(model.ReviewRewardConfig{DailyReviewsPerChannel: 5, SCReviewReward: 25})
	require.NoError(t, err)
	assert.Equal(t, model.ReviewRewardConfig{DailyReviewsPerChannel: 5, SCReviewReward: 25}, saved)

	// Editing an already existing review is an upsert, not a first creation, so
	// enabling the config later does not backfill a reward.
	updated := f.submitReview(t, f.buyerA, listing1, "deepseek-flash", 4, "edited")
	assert.Equal(t, false, updated["created"])
	assert.Empty(t, reviewSCLedgerRows(t, f.db, f.buyerA))
	assert.Zero(t, reviewSCBalance(t, f.db, f.buyerA))

	// First creation on a new listing rewards exactly once.
	rewarded := f.submitReview(t, f.buyerA, listing2, "deepseek-flash", 5, "fresh review")
	assert.Equal(t, true, rewarded["created"])
	reviewID := apiNum(t, rewarded["review"].(map[string]any), "id")
	rowsA := reviewSCLedgerRows(t, f.db, f.buyerA)
	require.Len(t, rowsA, 1)
	assert.Equal(t, int64(25), rowsA[0].Delta)
	assert.Equal(t, model.SCReasonReviewReward, rowsA[0].Reason)
	assert.Equal(t, fmt.Sprintf("review:%d", reviewID), rowsA[0].Ref)
	assert.Equal(t, fmt.Sprintf("Review reward (listing #%d)", listing2.ID), rowsA[0].Note)
	assert.Equal(t, int64(25), reviewSCBalance(t, f.db, f.buyerA))

	// Updating the rewarded review keeps "created": false and never credits again.
	again := f.submitReview(t, f.buyerA, listing2, "deepseek-flash", 5, "updated review")
	assert.Equal(t, false, again["created"])
	assert.Len(t, reviewSCLedgerRows(t, f.db, f.buyerA), 1)
	assert.Equal(t, int64(25), reviewSCBalance(t, f.db, f.buyerA))

	// The cap is per buyer: another buyer reviewing the same seller's listing
	// gets their own reward.
	otherBuyer := f.submitReview(t, f.buyerB, listing1, "deepseek-flash", 5, "buyer b")
	assert.Equal(t, true, otherBuyer["created"])
	rowsB := reviewSCLedgerRows(t, f.db, f.buyerB)
	require.Len(t, rowsB, 1)
	assert.Equal(t, int64(25), rowsB[0].Delta)
	assert.Equal(t, int64(25), reviewSCBalance(t, f.db, f.buyerB))
	assert.Equal(t, int64(25), reviewSCBalance(t, f.db, f.buyerA), "buyer B's reward never credits buyer A")

	// Lower the cap to 1: buyer A already earned one reward for seller A today,
	// so a first review on another listing of seller A is not rewarded even
	// though the review itself is created.
	saved, err = model.SaveReviewRewardConfig(model.ReviewRewardConfig{DailyReviewsPerChannel: 1, SCReviewReward: 40})
	require.NoError(t, err)
	assert.Equal(t, int64(40), saved.SCReviewReward)
	capped := f.submitReview(t, f.buyerA, listing3, "deepseek-flash", 5, "over the daily cap")
	assert.Equal(t, true, capped["created"])
	assert.Len(t, reviewSCLedgerRows(t, f.db, f.buyerA), 1, "over-cap review must not earn SC")
	assert.Equal(t, int64(25), reviewSCBalance(t, f.db, f.buyerA))

	// The cap is per seller channel: a fresh buyer reviewing a different
	// seller's listing is rewarded in full.
	sellerB := f.submitReview(t, f.buyerC, listingB, "deepseek-flash", 5, "other seller")
	assert.Equal(t, true, sellerB["created"])
	rowsC := reviewSCLedgerRows(t, f.db, f.buyerC)
	require.Len(t, rowsC, 1)
	assert.Equal(t, int64(40), rowsC[0].Delta)
	assert.Equal(t, int64(40), reviewSCBalance(t, f.db, f.buyerC))

	// A second listing of the same seller channel for buyer C exceeds cap 1.
	sellerB2 := f.submitReview(t, f.buyerC, listingB2, "deepseek-flash", 5, "over seller cap")
	assert.Equal(t, true, sellerB2["created"])
	assert.Len(t, reviewSCLedgerRows(t, f.db, f.buyerC), 1)
	assert.Equal(t, int64(40), reviewSCBalance(t, f.db, f.buyerC))

	// reward 0 disables rewards even with a positive daily cap; the review is
	// still created and the response contract is unchanged.
	saved, err = model.SaveReviewRewardConfig(model.ReviewRewardConfig{DailyReviewsPerChannel: 5, SCReviewReward: 0})
	require.NoError(t, err)
	assert.Zero(t, saved.SCReviewReward)
	sellerB3 := f.addListing(t, f.sellerB, SeedVendorDeepSeek, []string{"deepseek-flash"}, ListingLive)
	f.seedRequest(t, f.buyerC, sellerB3, RequestSuccess)
	disabled := f.submitReview(t, f.buyerC, sellerB3, "deepseek-flash", 5, "reward disabled")
	assert.Equal(t, true, disabled["created"])
	assert.Len(t, reviewSCLedgerRows(t, f.db, f.buyerC), 1)
	assert.Equal(t, int64(40), reviewSCBalance(t, f.db, f.buyerC))
}

// SC bad-review removal through the marketplace domain: hiding the review and
// debiting the seller's SC commit together, the public list and rating
// aggregates drop the hidden row, while the seller and operator views still
// see it with the anonymous buyer code only. The HTTP contract/error mapping,
// audit, concurrency and rollback cases live in controller/sc_test.go.
func TestReviewSCRemovalVisibility(t *testing.T) {
	f := newReviewFixture(t)

	// RemoveReviewWithSC reads the option map and model.DB; point both at the
	// review fixture and restore them afterwards so other review tests stay
	// hermetic.
	oldModelDB := model.DB
	model.DB = f.db
	t.Cleanup(func() { model.DB = oldModelDB })
	require.NoError(t, f.db.AutoMigrate(&model.Option{}, &model.SCAccount{}, &model.SCLedger{}))
	common.OptionMapRWMutex.Lock()
	oldOptionMap := common.OptionMap
	common.OptionMap = map[string]string{}
	common.OptionMapRWMutex.Unlock()
	t.Cleanup(func() {
		common.OptionMapRWMutex.Lock()
		common.OptionMap = oldOptionMap
		common.OptionMapRWMutex.Unlock()
	})

	listing := f.addListing(t, f.sellerA, SeedVendorDeepSeek, []string{"deepseek-flash"}, ListingLive)
	f.seedRequest(t, f.buyerA, listing, RequestSuccess)
	f.seedRequest(t, f.buyerB, listing, RequestSuccess)
	bad := f.submitReview(t, f.buyerA, listing, "deepseek-flash", 2, "bad service")
	good := f.submitReview(t, f.buyerB, listing, "deepseek-flash", 5, "good service")
	badID := apiNum(t, bad["review"].(map[string]any), "id")
	goodID := apiNum(t, good["review"].(map[string]any), "id")

	// A configured cost is required: 0/unset disables the feature.
	_, err := RemoveReviewWithSC(f.sellerA, badID)
	require.ErrorIs(t, err, ErrReviewRemovalDisabled)
	saved, err := model.SaveChannelReviewConfig(model.ChannelReviewConfig{SCRemoveBadCost: 50, BadRatingThreshold: 3})
	require.NoError(t, err)
	assert.Equal(t, int64(50), saved.SCRemoveBadCost)
	require.NoError(t, f.db.Create(&model.SCAccount{UserId: f.sellerA, Balance: 500, UpdatedAt: common.GetTimestamp()}).Error)

	// Before removal: two visible reviews, aggregate (2+5)/2 = 3.5.
	w := f.do(t, http.MethodGet, "/api/marketplace/square/models/deepseek-flash", 0, 0, nil)
	require.Equal(t, http.StatusOK, w.Code, "body: %s", w.Body.String())
	before := apiData(t, decodeAPIBody(t, w))
	assert.InDelta(t, 3.5, apiFloat(t, before, "rating_avg"), 1e-9)
	assert.Equal(t, int64(2), apiNum(t, before, "rating_count"))

	// A non-seller gets the same not-found error as a missing review; a review
	// above the threshold is rejected without debiting.
	_, err = RemoveReviewWithSC(f.sellerB, badID)
	require.ErrorIs(t, err, ErrReviewNotFound)
	_, err = RemoveReviewWithSC(f.sellerA, goodID)
	require.ErrorIs(t, err, ErrReviewNotBad)
	assert.Equal(t, int64(500), reviewSCBalance(t, f.db, f.sellerA))
	assert.Empty(t, reviewSCLedgerRows(t, f.db, f.sellerA))
	var stillVisible ListingReview
	require.NoError(t, f.db.First(&stillVisible, badID).Error)
	assert.Equal(t, ReviewStatusVisible, stillVisible.Status)

	result, err := RemoveReviewWithSC(f.sellerA, badID)
	require.NoError(t, err)
	assert.Equal(t, badID, result.ReviewID)
	assert.Equal(t, listing.ID, result.ListingID)
	assert.Equal(t, ReviewStatusHidden, result.Review.Status)
	assert.Equal(t, "bad service", result.Review.Content)
	assert.Equal(t, int64(50), result.Cost)
	assert.Equal(t, int64(450), result.Balance)
	codeA, err := AnonBuyerCode(f.sellerA, f.buyerA)
	require.NoError(t, err)
	assert.Equal(t, codeA, result.Review.BuyerCode)
	assert.Equal(t, int64(450), reviewSCBalance(t, f.db, f.sellerA))
	ledger := reviewSCLedgerRows(t, f.db, f.sellerA)
	require.Len(t, ledger, 1)
	assert.Equal(t, int64(-50), ledger[0].Delta)
	assert.Equal(t, model.SCReasonReviewRemove, ledger[0].Reason)
	assert.Equal(t, fmt.Sprintf("review:%d", badID), ledger[0].Ref)

	// A duplicate removal is refused and never debits a second time.
	_, err = RemoveReviewWithSC(f.sellerA, badID)
	require.ErrorIs(t, err, ErrReviewAlreadyRemoved)
	assert.Equal(t, int64(450), reviewSCBalance(t, f.db, f.sellerA))
	assert.Len(t, reviewSCLedgerRows(t, f.db, f.sellerA), 1)

	// Public list drops the hidden review; public aggregates exclude it.
	w = f.do(t, http.MethodGet, "/api/marketplace/square/models/deepseek-flash/reviews", 0, 0, nil)
	require.Equal(t, http.StatusOK, w.Code, "body: %s", w.Body.String())
	assert.NotContains(t, w.Body.String(), "bad service")
	assertNoBuyerIdentity(t, w.Body.String(), f.buyerA, f.buyerB)
	publicPage := apiData(t, decodeAPIBody(t, w))
	assert.Equal(t, int64(1), apiNum(t, publicPage, "total"))
	assert.Equal(t, "good service", apiPageItems(t, publicPage)[0].(map[string]any)["content"])

	w = f.do(t, http.MethodGet, "/api/marketplace/square/models/deepseek-flash", 0, 0, nil)
	require.Equal(t, http.StatusOK, w.Code, "body: %s", w.Body.String())
	after := apiData(t, decodeAPIBody(t, w))
	assert.InDelta(t, 5.0, apiFloat(t, after, "rating_avg"), 1e-9)
	assert.Equal(t, int64(1), apiNum(t, after, "rating_count"))

	// Seller view still lists both: the removed one is hidden and carries the
	// seller-scoped anonymous buyer code.
	w = f.do(t, http.MethodGet, fmt.Sprintf("/api/marketplace/seller/listings/%d/reviews", listing.ID), f.sellerA, 0, nil)
	require.Equal(t, http.StatusOK, w.Code, "body: %s", w.Body.String())
	sellerPage := apiData(t, decodeAPIBody(t, w))
	assert.Equal(t, int64(2), apiNum(t, sellerPage, "total"))
	hiddenRow := findReviewByContent(t, apiPageItems(t, sellerPage), "bad service")
	assert.Equal(t, ReviewStatusHidden, hiddenRow["status"])
	assert.Equal(t, codeA, hiddenRow["buyer_code"])

	// Operator moderation still sees the hidden review and its listing/seller,
	// without the buyer's real identity.
	w = f.do(t, http.MethodGet, "/api/marketplace/admin/reviews?status=hidden", 1, common.RoleAdminUser, nil)
	require.Equal(t, http.StatusOK, w.Code, "body: %s", w.Body.String())
	assertNoBuyerIdentity(t, w.Body.String(), f.buyerA, f.buyerB)
	adminPage := apiData(t, decodeAPIBody(t, w))
	assert.Equal(t, int64(1), apiNum(t, adminPage, "total"))
	adminRow := apiPageItems(t, adminPage)[0].(map[string]any)
	assert.Equal(t, badID, apiNum(t, adminRow, "id"))
	assert.Equal(t, listing.ID, apiNum(t, adminRow, "listing_id"))
	assert.Equal(t, f.sellerA, apiNum(t, adminRow, "seller_id"))
	assert.Equal(t, ReviewStatusHidden, adminRow["status"])
	assert.Equal(t, codeA, adminRow["buyer_code"])
}
