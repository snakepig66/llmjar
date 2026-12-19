package controller

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/i18n"
	"github.com/QuantumNous/new-api/marketplace"
	"github.com/QuantumNous/new-api/middleware"
	"github.com/QuantumNous/new-api/model"

	"github.com/gin-gonic/gin"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"gorm.io/gorm"
)

// Seller application center and operator review tests.
//
// TestApplicationFlow, TestApplicationConcurrency and
// TestApplicationMigrationMatrix run against every configured dialect (SQLite
// always; MySQL 8 / PostgreSQL 16 when TEST_MYSQL_DSN / TEST_POSTGRES_DSN are
// set). Validation, authorization, pagination and PAT scope enforcement run on
// SQLite. Shared HTTP envelope, pagination, dialect and session helpers live in
// ad_slots_test.go, sc_test.go and sidebar_ads_test.go.
//
// Contracts asserted here:
//   - mp_applications migration (fresh and upgraded database, twice), indexes,
//     NOT NULL columns without database defaults and retained pre-existing rows
//   - type/target/message/model validation; unified 404 for a missing, foreign
//     or soft-deleted listing; new_model canonical lower-case target
//   - one pending application per user + type + target; concurrency admits one
//     winner and a decision opens the target for a new round
//   - approve/reject only record the workflow state (no listing status, pool
//     model or ban change), note bounds, conflict on non-pending rows and
//     audit application.approve / application.reject with ids/type only
//   - pagination/filter/sort, user isolation (no reviewed_by on user views),
//     admin username attachment, root-only review matrix and PAT scopes

const (
	applicationSellerPath = "/api/marketplace/seller/applications"
	applicationAdminPath  = "/api/marketplace/admin/applications"
)

type applicationTestEnv struct {
	router     *gin.Engine
	rootToken  string
	adminToken string
	buyerToken string
	otherToken string
	rootID     int64
	buyerID    int64
	otherID    int64
}

func applicationReviewPath(id int64, action string) string {
	return fmt.Sprintf("%s/%d/%s", applicationAdminPath, id, action)
}

func applicationDetailPath(id int64) string {
	return fmt.Sprintf("%s/%d", applicationSellerPath, id)
}

func newApplicationTestRouter() *gin.Engine {
	gin.SetMode(gin.TestMode)
	router := gin.New()
	api := router.Group("/api/marketplace")
	seller := api.Group("/seller", middleware.UserAuth())
	seller.GET("/applications", GetSellerApplications)
	seller.POST("/applications", CreateSellerApplication)
	seller.GET("/applications/:id", GetSellerApplication)
	admin := api.Group("/admin", middleware.RootAuth())
	admin.GET("/applications", AdminGetApplications)
	admin.POST("/applications/:id/approve", AdminApproveApplication)
	admin.POST("/applications/:id/reject", AdminRejectApplication)
	return router
}

func setupApplicationTestEnv(t *testing.T, kind, dsn string) *applicationTestEnv {
	t.Helper()
	previousDB, previousLogDB := model.DB, model.LOG_DB
	previousMain, previousLog := common.MainDatabaseType(), common.LogDatabaseType()
	previousRedis := common.RedisEnabled
	previousBatch := common.BatchUpdateEnabled
	previousSecret := common.SessionSecret
	previousMaster, previousSQLite := common.IsMasterNode, common.SQLitePath

	db, isolatedDSN := newSCTestDatabase(t, kind, dsn)
	if kind == "sqlite" {
		common.SQLitePath = isolatedDSN
		t.Setenv("SQL_DSN", "local")
	} else {
		t.Setenv("SQL_DSN", isolatedDSN)
	}
	t.Setenv("LOG_SQL_DSN", "")
	model.DB, model.LOG_DB = db, db
	common.SetDatabaseTypes(adSlotsDialectType(kind), adSlotsDialectType(kind))
	common.RedisEnabled = false
	common.BatchUpdateEnabled = false
	common.SessionSecret = "application-test-secret"
	common.IsMasterNode = true
	require.NoError(t, i18n.Init())
	require.NoError(t, db.AutoMigrate(
		&model.User{},
		&model.UserSession{},
		&model.UserAccessToken{},
		&model.AuditLog{},
		&model.Option{},
		&model.Application{},
		&marketplace.Listing{},
	))

	common.OptionMapRWMutex.Lock()
	previousOptionMap := common.OptionMap
	common.OptionMap = map[string]string{}
	common.OptionMapRWMutex.Unlock()
	t.Cleanup(func() {
		common.OptionMapRWMutex.Lock()
		common.OptionMap = previousOptionMap
		common.OptionMapRWMutex.Unlock()
		if current, err := model.DB.DB(); err == nil {
			_ = current.Close()
		}
		model.DB, model.LOG_DB = previousDB, previousLogDB
		common.SetDatabaseTypes(previousMain, previousLog)
		common.RedisEnabled = previousRedis
		common.BatchUpdateEnabled = previousBatch
		common.SessionSecret = previousSecret
		common.IsMasterNode, common.SQLitePath = previousMaster, previousSQLite
	})

	env := &applicationTestEnv{router: newApplicationTestRouter()}
	root, rootToken := createSidebarAdsSessionUser(t, "app-root", common.RoleRootUser)
	_, adminToken := createSidebarAdsSessionUser(t, "app-admin", common.RoleAdminUser)
	buyer, buyerToken := createSidebarAdsSessionUser(t, "app-buyer", common.RoleCommonUser)
	other, otherToken := createSidebarAdsSessionUser(t, "app-other", common.RoleCommonUser)
	env.rootID, env.rootToken = int64(root.Id), rootToken
	env.adminToken = adminToken
	env.buyerID, env.buyerToken = int64(buyer.Id), buyerToken
	env.otherID, env.otherToken = int64(other.Id), otherToken
	return env
}

var applicationListingSeq atomic.Int64

// applicationSeedListing inserts one marketplace listing row directly so the
// ownership predicates run against the real mp_listings table shape on every
// dialect.
func applicationSeedListing(t *testing.T, sellerID int64, status string, deleted bool) int64 {
	t.Helper()
	listing := marketplace.Listing{
		SellerID:         sellerID,
		Vendor:           "openai",
		Models:           []string{"gpt-4o"},
		MultiplierMilli:  1000,
		ConcurrencyLimit: 10,
		Status:           status,
		KeyFingerprint:   fmt.Sprintf("application-listing-%d-%d", sellerID, applicationListingSeq.Add(1)),
		Version:          1,
	}
	if deleted {
		now := time.Now()
		listing.DeletedAt = &now
	}
	require.NoError(t, model.DB.Create(&listing).Error)
	return listing.ID
}

func applicationSubmit(t *testing.T, env *applicationTestEnv, token string, payload map[string]any) *httptest.ResponseRecorder {
	t.Helper()
	return adSlotsRequest(env.router, http.MethodPost, applicationSellerPath, token, scBody(t, payload))
}

func applicationCreate(t *testing.T, env *applicationTestEnv, token string, payload map[string]any) model.ApplicationUserView {
	t.Helper()
	return adSlotsDecodeSuccess[model.ApplicationUserView](t, applicationSubmit(t, env, token, payload))
}

func applicationReload(t *testing.T, id int64) model.Application {
	t.Helper()
	var application model.Application
	require.NoError(t, model.DB.First(&application, id).Error)
	return application
}

func applicationCount(t *testing.T, where string, args ...any) int64 {
	t.Helper()
	var count int64
	query := model.DB.Model(&model.Application{})
	if where != "" {
		query = query.Where(where, args...)
	}
	require.NoError(t, query.Count(&count).Error)
	return count
}

func applicationAudits(t *testing.T, action string) []model.AuditLog {
	t.Helper()
	var audits []model.AuditLog
	require.NoError(t, model.DB.Where("action = ?", action).Order("id ASC").Find(&audits).Error)
	return audits
}

func applicationAuditedIDs(t *testing.T, action string) []int64 {
	t.Helper()
	audits := applicationAudits(t, action)
	ids := make([]int64, 0, len(audits))
	for i := range audits {
		require.NotNil(t, audits[i].Other.Op, action)
		ids = append(ids, applicationAuditID(t, audits[i]))
	}
	return ids
}

func applicationAuditID(t *testing.T, audit model.AuditLog) int64 {
	t.Helper()
	raw := adSlotsAuditParam(t, audit.Other.Op.Params, "application_id")
	var id int64
	_, err := fmt.Sscan(raw, &id)
	require.NoError(t, err, raw)
	return id
}

func applicationUserIDs(items []model.ApplicationUserView) []int64 {
	ids := make([]int64, 0, len(items))
	for i := range items {
		ids = append(ids, items[i].Id)
	}
	return ids
}

func applicationAdminIDs(items []model.ApplicationAdminView) []int64 {
	ids := make([]int64, 0, len(items))
	for i := range items {
		ids = append(ids, items[i].Id)
	}
	return ids
}

// ---------------------------------------------------------------------------
// End-to-end API flow on every dialect.
// ---------------------------------------------------------------------------

func TestApplicationFlow(t *testing.T) {
	for _, dialect := range adSlotsTestDialects() {
		t.Run(dialect.name, func(t *testing.T) {
			dsn := os.Getenv(dialect.env)
			if dialect.env != "" && dsn == "" {
				t.Skip("set " + dialect.env + " to run the " + dialect.name + " application flow")
			}
			runApplicationFlow(t, dialect, dsn)
		})
	}
}

func runApplicationFlow(t *testing.T, dialect adSlotsTestDialect, dsn string) {
	env := setupApplicationTestEnv(t, dialect.name, dsn)
	root, buyer, other := env.rootToken, env.buyerToken, env.otherToken
	listingA := applicationSeedListing(t, env.buyerID, marketplace.ListingLive, false)
	listingB := applicationSeedListing(t, env.buyerID, marketplace.ListingDraft, false)
	otherListing := applicationSeedListing(t, env.otherID, marketplace.ListingLive, false)

	// A certification request targets one owned listing; surrounding message
	// whitespace is trimmed and the applicant view never carries reviewed_by.
	certRec := applicationSubmit(t, env, buyer, map[string]any{
		"type": "certification", "listing_id": listingA, "message": "  Please certify  ",
	})
	require.NotContains(t, certRec.Body.String(), `"reviewed_by"`, "user create response must not expose the reviewer id")
	cert := adSlotsDecodeSuccess[model.ApplicationUserView](t, certRec)
	assert.Equal(t, model.ApplicationTypeCertification, cert.Type)
	assert.Equal(t, listingA, cert.ListingId)
	assert.Equal(t, "", cert.Model)
	assert.Equal(t, "Please certify", cert.Message)
	assert.Equal(t, model.ApplicationStatusPending, cert.Status)
	assert.Equal(t, "", cert.ReviewNote)
	assert.Zero(t, cert.ReviewedAt)

	// The same user + type + target cannot hold a second pending row.
	adSlotsExpectError(t, applicationSubmit(t, env, buyer, map[string]any{
		"type": "certification", "listing_id": listingA, "message": "again",
	}), http.StatusConflict, "You already have a pending application for this target")

	// A different type on the same listing is a different target; non-deleted
	// listing state (draft here) is allowed.
	unban := applicationCreate(t, env, buyer, map[string]any{
		"type": "unban", "listing_id": listingB, "message": "Lift the pause",
	})
	assert.Equal(t, model.ApplicationTypeUnban, unban.Type)
	assert.Equal(t, listingB, unban.ListingId)
	assert.Equal(t, model.ApplicationStatusPending, unban.Status)
	adSlotsExpectError(t, applicationSubmit(t, env, buyer, map[string]any{
		"type": "unban", "listing_id": listingB, "message": "again",
	}), http.StatusConflict, "You already have a pending application for this target")

	// new_model canonicalizes the target to lower case and trims whitespace;
	// duplicate detection compares the canonical target.
	newModel := applicationCreate(t, env, buyer, map[string]any{
		"type": "new_model", "model": "  GPT-4o-Mini  ", "message": "Add mini",
	})
	assert.Equal(t, model.ApplicationTypeNewModel, newModel.Type)
	assert.Equal(t, int64(0), newModel.ListingId)
	assert.Equal(t, "gpt-4o-mini", newModel.Model)
	adSlotsExpectError(t, applicationSubmit(t, env, buyer, map[string]any{
		"type": "new_model", "model": "GPT-4O-MINI", "message": "again",
	}), http.StatusConflict, "You already have a pending application for this target")

	// Approve the certification: the decision records note/reviewer/time and
	// leaves the listing row untouched (no automatic status change).
	approveRec := adSlotsRequest(env.router, http.MethodPost, applicationReviewPath(cert.Id, "approve"), root,
		scBody(t, map[string]any{"note": "  verified docs  "}))
	approvedCert := adSlotsDecodeSuccess[model.Application](t, approveRec)
	assert.Equal(t, model.ApplicationStatusApproved, approvedCert.Status)
	assert.Equal(t, "verified docs", approvedCert.ReviewNote)
	assert.Equal(t, env.rootID, approvedCert.ReviewedBy)
	assert.Positive(t, approvedCert.ReviewedAt)
	reloaded := applicationReload(t, cert.Id)
	assert.Equal(t, approvedCert, reloaded)
	var listingRow marketplace.Listing
	require.NoError(t, model.DB.First(&listingRow, listingA).Error)
	assert.Equal(t, marketplace.ListingLive, listingRow.Status, "approval must not change the listing status")
	assert.Nil(t, listingRow.DeletedAt)

	// A decided application cannot be decided again.
	adSlotsExpectError(t, adSlotsRequest(env.router, http.MethodPost, applicationReviewPath(cert.Id, "approve"), root, ""),
		http.StatusConflict, "Only pending applications can be approved")
	adSlotsExpectError(t, adSlotsRequest(env.router, http.MethodPost, applicationReviewPath(cert.Id, "reject"), root, ""),
		http.StatusConflict, "Only pending applications can be rejected")

	// Once approved, the same target may be applied for again (a new round).
	cert2 := applicationCreate(t, env, buyer, map[string]any{
		"type": "certification", "listing_id": listingA, "message": "certify again",
	})
	assert.NotEqual(t, cert.Id, cert2.Id)
	assert.Equal(t, model.ApplicationStatusPending, cert2.Status)
	adSlotsExpectError(t, applicationSubmit(t, env, buyer, map[string]any{
		"type": "certification", "listing_id": listingA, "message": "third",
	}), http.StatusConflict, "You already have a pending application for this target")

	// Reject with an omitted body: the optional note defaults to empty.
	rejectRec := adSlotsRequest(env.router, http.MethodPost, applicationReviewPath(unban.Id, "reject"), root, "")
	rejectedUnban := adSlotsDecodeSuccess[model.Application](t, rejectRec)
	assert.Equal(t, model.ApplicationStatusRejected, rejectedUnban.Status)
	assert.Equal(t, "", rejectedUnban.ReviewNote)
	assert.Equal(t, env.rootID, rejectedUnban.ReviewedBy)
	assert.Positive(t, rejectedUnban.ReviewedAt)
	adSlotsExpectError(t, adSlotsRequest(env.router, http.MethodPost, applicationReviewPath(unban.Id, "reject"), root, ""),
		http.StatusConflict, "Only pending applications can be rejected")
	unban2 := applicationCreate(t, env, buyer, map[string]any{
		"type": "unban", "listing_id": listingB, "message": "Lift the pause again",
	})
	assert.Equal(t, model.ApplicationStatusPending, unban2.Status)

	// Reject the first new_model application with a trimmed note, then re-apply
	// and approve with an empty note body.
	rejectedNM := adSlotsDecodeSuccess[model.Application](t,
		adSlotsRequest(env.router, http.MethodPost, applicationReviewPath(newModel.Id, "reject"), root,
			scBody(t, map[string]any{"note": "  not ready  "})))
	assert.Equal(t, model.ApplicationStatusRejected, rejectedNM.Status)
	assert.Equal(t, "not ready", rejectedNM.ReviewNote)
	newModel2 := applicationCreate(t, env, buyer, map[string]any{
		"type": "new_model", "model": "gpt-4o-mini", "message": "Add mini again",
	})
	approvedNM := adSlotsDecodeSuccess[model.Application](t,
		adSlotsRequest(env.router, http.MethodPost, applicationReviewPath(newModel2.Id, "approve"), root, "{}"))
	assert.Equal(t, model.ApplicationStatusApproved, approvedNM.Status)
	assert.Equal(t, "", approvedNM.ReviewNote)
	assert.Equal(t, env.rootID, approvedNM.ReviewedBy)

	// Another user's application stays invisible to the buyer; both users can
	// apply for the same new_model target independently.
	otherApp := adSlotsDecodeSuccess[model.ApplicationUserView](t,
		applicationSubmit(t, env, other, map[string]any{
			"type": "certification", "listing_id": otherListing, "message": "other seller",
		}))
	assert.Equal(t, model.ApplicationStatusPending, otherApp.Status)
	sharedModel := adSlotsDecodeSuccess[model.ApplicationUserView](t,
		applicationSubmit(t, env, other, map[string]any{
			"type": "new_model", "model": "gpt-4o-mini", "message": "same model other user",
		}))
	assert.Equal(t, model.ApplicationStatusPending, sharedModel.Status)

	// User list: own rows only, newest first (id DESC breaks same-second ties),
	// without reviewed_by or user_id. Creation order: cert, unban, newModel,
	// cert2, unban2, newModel2.
	buyerListRec := adSlotsRequest(env.router, http.MethodGet, applicationSellerPath+"?page_size=100", buyer, "")
	require.NotContains(t, buyerListRec.Body.String(), `"reviewed_by"`, "user list must not expose the reviewer id")
	buyerList := adSlotsDecodeSuccess[adSlotsTestPage[model.ApplicationUserView]](t, buyerListRec)
	assert.Equal(t, 6, buyerList.Total)
	assert.Equal(t, []int64{newModel2.Id, unban2.Id, cert2.Id, newModel.Id, unban.Id, cert.Id}, applicationUserIDs(buyerList.Items))
	for i := range buyerList.Items {
		assert.NotZero(t, buyerList.Items[i].Id)
	}

	// User list filters.
	assert.Equal(t, []int64{newModel2.Id, newModel.Id}, applicationUserIDs(adSlotsDecodeSuccess[adSlotsTestPage[model.ApplicationUserView]](
		t, adSlotsRequest(env.router, http.MethodGet, applicationSellerPath+"?type=new_model", buyer, "")).Items))
	assert.Equal(t, []int64{unban2.Id, unban.Id}, applicationUserIDs(adSlotsDecodeSuccess[adSlotsTestPage[model.ApplicationUserView]](
		t, adSlotsRequest(env.router, http.MethodGet, applicationSellerPath+"?type=unban", buyer, "")).Items))
	assert.Equal(t, []int64{newModel2.Id, cert.Id}, applicationUserIDs(adSlotsDecodeSuccess[adSlotsTestPage[model.ApplicationUserView]](
		t, adSlotsRequest(env.router, http.MethodGet, applicationSellerPath+"?status=approved", buyer, "")).Items))
	assert.Equal(t, []int64{unban2.Id, cert2.Id}, applicationUserIDs(adSlotsDecodeSuccess[adSlotsTestPage[model.ApplicationUserView]](
		t, adSlotsRequest(env.router, http.MethodGet, applicationSellerPath+"?status=pending", buyer, "")).Items))
	assert.Equal(t, []int64{cert2.Id}, applicationUserIDs(adSlotsDecodeSuccess[adSlotsTestPage[model.ApplicationUserView]](
		t, adSlotsRequest(env.router, http.MethodGet, applicationSellerPath+"?type=certification&status=pending", buyer, "")).Items))

	// User detail: own row is visible without reviewed_by; another user's row
	// answers the same 404 as a missing one.
	detailRec := adSlotsRequest(env.router, http.MethodGet, applicationDetailPath(cert.Id), buyer, "")
	require.NotContains(t, detailRec.Body.String(), `"reviewed_by"`)
	detail := adSlotsDecodeSuccess[model.ApplicationUserView](t, detailRec)
	assert.Equal(t, cert.Id, detail.Id)
	assert.Equal(t, model.ApplicationStatusApproved, detail.Status)
	assert.Equal(t, "verified docs", detail.ReviewNote)
	assert.Positive(t, detail.ReviewedAt)
	adSlotsExpectError(t, adSlotsRequest(env.router, http.MethodGet, applicationDetailPath(cert.Id), other, ""),
		http.StatusNotFound, "Application not found")
	adSlotsExpectError(t, adSlotsRequest(env.router, http.MethodGet, applicationDetailPath(otherApp.Id), buyer, ""),
		http.StatusNotFound, "Application not found")
	ownOther := adSlotsDecodeSuccess[model.ApplicationUserView](t,
		adSlotsRequest(env.router, http.MethodGet, applicationDetailPath(otherApp.Id), other, ""))
	assert.Equal(t, otherApp.Id, ownOther.Id)

	// Admin list: every application with username and reviewed_by, newest first.
	adminList := adSlotsDecodeSuccess[adSlotsTestPage[model.ApplicationAdminView]](
		t, adSlotsRequest(env.router, http.MethodGet, applicationAdminPath+"?page_size=100", root, ""))
	assert.Equal(t, 8, adminList.Total)
	assert.Equal(t, []int64{sharedModel.Id, otherApp.Id, newModel2.Id, unban2.Id, cert2.Id, newModel.Id, unban.Id, cert.Id},
		applicationAdminIDs(adminList.Items))
	for i := range adminList.Items {
		if adminList.Items[i].UserId == env.otherID {
			assert.Equal(t, "app-other", adminList.Items[i].Username)
		} else {
			assert.Equal(t, env.buyerID, adminList.Items[i].UserId)
			assert.Equal(t, "app-buyer", adminList.Items[i].Username)
		}
	}
	adminByID := make(map[int64]model.ApplicationAdminView, len(adminList.Items))
	for i := range adminList.Items {
		adminByID[adminList.Items[i].Id] = adminList.Items[i]
	}
	assert.Equal(t, model.ApplicationStatusApproved, adminByID[cert.Id].Status)
	assert.Equal(t, env.rootID, adminByID[cert.Id].ReviewedBy)
	assert.Equal(t, "verified docs", adminByID[cert.Id].ReviewNote)
	assert.Equal(t, env.buyerID, adminByID[cert.Id].UserId)
	assert.Equal(t, int64(0), adminByID[cert2.Id].ReviewedBy)
	assert.Zero(t, adminByID[cert2.Id].ReviewedAt)
	assert.Equal(t, model.ApplicationStatusRejected, adminByID[newModel.Id].Status)
	assert.Equal(t, "not ready", adminByID[newModel.Id].ReviewNote)
	assert.Equal(t, "gpt-4o-mini", adminByID[newModel.Id].Model)
	assert.Equal(t, "gpt-4o-mini", adminByID[newModel2.Id].Model)
	assert.Equal(t, int64(0), adminByID[newModel2.Id].ListingId)

	// Admin filters.
	assert.Equal(t, []int64{newModel2.Id, cert.Id}, applicationAdminIDs(adSlotsDecodeSuccess[adSlotsTestPage[model.ApplicationAdminView]](
		t, adSlotsRequest(env.router, http.MethodGet, applicationAdminPath+"?status=approved", root, "")).Items))
	assert.Equal(t, []int64{sharedModel.Id, otherApp.Id, unban2.Id, cert2.Id}, applicationAdminIDs(adSlotsDecodeSuccess[adSlotsTestPage[model.ApplicationAdminView]](
		t, adSlotsRequest(env.router, http.MethodGet, applicationAdminPath+"?status=pending", root, "")).Items))
	assert.Equal(t, []int64{sharedModel.Id, newModel2.Id, newModel.Id}, applicationAdminIDs(adSlotsDecodeSuccess[adSlotsTestPage[model.ApplicationAdminView]](
		t, adSlotsRequest(env.router, http.MethodGet, applicationAdminPath+"?type=new_model", root, "")).Items))
	assert.Equal(t, []int64{unban2.Id, unban.Id}, applicationAdminIDs(adSlotsDecodeSuccess[adSlotsTestPage[model.ApplicationAdminView]](
		t, adSlotsRequest(env.router, http.MethodGet, applicationAdminPath+"?type=unban", root, "")).Items))

	// Audit: one approve and one reject per decision, carrying ids/type/target
	// only; the applicant message and operator note never enter audit params.
	assert.Equal(t, []int64{cert.Id, newModel2.Id}, applicationAuditedIDs(t, "application.approve"))
	assert.Equal(t, []int64{unban.Id, newModel.Id}, applicationAuditedIDs(t, "application.reject"))

	approveAudits := applicationAudits(t, "application.approve")
	require.Len(t, approveAudits, 2)
	for i := range approveAudits {
		assert.Equal(t, int(env.rootID), approveAudits[i].UserId)
		assert.Equal(t, common.RoleRootUser, approveAudits[i].ActorRole)
		assert.Equal(t, model.AuditCategoryOperation, approveAudits[i].Category)
		assert.True(t, approveAudits[i].Success)
		assert.Equal(t, 200, approveAudits[i].Status)
		require.NotNil(t, approveAudits[i].Other.Op)
		assert.Equal(t, "application.approve", approveAudits[i].Other.Op.Action)
	}
	assert.Equal(t, "certification", adSlotsAuditParam(t, approveAudits[0].Other.Op.Params, "type"))
	assert.Equal(t, fmt.Sprint(env.buyerID), adSlotsAuditParam(t, approveAudits[0].Other.Op.Params, "target_user_id"))
	assert.Equal(t, fmt.Sprint(listingA), adSlotsAuditParam(t, approveAudits[0].Other.Op.Params, "listing_id"))
	assert.Equal(t, "", adSlotsAuditParam(t, approveAudits[0].Other.Op.Params, "model"))
	assert.Equal(t, "new_model", adSlotsAuditParam(t, approveAudits[1].Other.Op.Params, "type"))
	assert.Equal(t, "0", adSlotsAuditParam(t, approveAudits[1].Other.Op.Params, "listing_id"))
	assert.Equal(t, "gpt-4o-mini", adSlotsAuditParam(t, approveAudits[1].Other.Op.Params, "model"))
	for _, audit := range approveAudits {
		encoded, err := common.Marshal(audit.Other)
		require.NoError(t, err)
		for _, secret := range []string{"Please certify", "verified docs", "Add mini again"} {
			assert.NotContains(t, string(encoded), secret)
		}
	}

	rejectAudits := applicationAudits(t, "application.reject")
	require.Len(t, rejectAudits, 2)
	for i := range rejectAudits {
		assert.Equal(t, int(env.rootID), rejectAudits[i].UserId)
		assert.Equal(t, common.RoleRootUser, rejectAudits[i].ActorRole)
		assert.True(t, rejectAudits[i].Success)
		require.NotNil(t, rejectAudits[i].Other.Op)
		assert.Equal(t, "application.reject", rejectAudits[i].Other.Op.Action)
	}
	assert.Equal(t, "unban", adSlotsAuditParam(t, rejectAudits[0].Other.Op.Params, "type"))
	assert.Equal(t, fmt.Sprint(listingB), adSlotsAuditParam(t, rejectAudits[0].Other.Op.Params, "listing_id"))
	assert.Equal(t, "new_model", adSlotsAuditParam(t, rejectAudits[1].Other.Op.Params, "type"))
	assert.Equal(t, "gpt-4o-mini", adSlotsAuditParam(t, rejectAudits[1].Other.Op.Params, "model"))
	for _, audit := range rejectAudits {
		encoded, err := common.Marshal(audit.Other)
		require.NoError(t, err)
		for _, secret := range []string{"Lift the pause", "Add mini", "not ready"} {
			assert.NotContains(t, string(encoded), secret)
		}
	}

	// No listing status or tombstone changed over the whole review workflow.
	var listingBRow marketplace.Listing
	require.NoError(t, model.DB.Where("id = ?", listingB).First(&listingBRow).Error)
	assert.Equal(t, marketplace.ListingDraft, listingBRow.Status)
	assert.Nil(t, listingBRow.DeletedAt)
}

// ---------------------------------------------------------------------------
// Concurrency on every dialect: same-target pending dedupe, different targets,
// cross-user targets and the approve/reject race.
// ---------------------------------------------------------------------------

func TestApplicationConcurrency(t *testing.T) {
	for _, dialect := range adSlotsTestDialects() {
		t.Run(dialect.name, func(t *testing.T) {
			dsn := os.Getenv(dialect.env)
			if dialect.env != "" && dsn == "" {
				t.Skip("set " + dialect.env + " to run the " + dialect.name + " application concurrency checks")
			}
			runApplicationConcurrency(t, dialect, dsn)
		})
	}
}

func runApplicationConcurrency(t *testing.T, dialect adSlotsTestDialect, dsn string) {
	env := setupApplicationTestEnv(t, dialect.name, dsn)
	root, buyer, other := env.rootToken, env.buyerToken, env.otherToken
	listingA := applicationSeedListing(t, env.buyerID, marketplace.ListingLive, false)
	listingB := applicationSeedListing(t, env.buyerID, marketplace.ListingLive, false)
	listingC := applicationSeedListing(t, env.buyerID, marketplace.ListingLive, false)

	// A) One user races for the same certification target: exactly one pending
	// row is created and every loser answers the 409 conflict.
	const racers = 6
	certBodies := make([]string, racers)
	for i := range certBodies {
		certBodies[i] = scBody(t, map[string]any{
			"type": "certification", "listing_id": listingA, "message": fmt.Sprintf("race %d", i),
		})
	}
	recorders := make([]*httptest.ResponseRecorder, racers)
	var wg sync.WaitGroup
	for i := range recorders {
		wg.Go(func() {
			recorders[i] = adSlotsRequest(env.router, http.MethodPost, applicationSellerPath, buyer, certBodies[i])
		})
	}
	wg.Wait()
	winners := make([]int, 0, 1)
	for i, recorder := range recorders {
		if recorder.Code == http.StatusOK {
			winners = append(winners, i)
			continue
		}
		adSlotsExpectError(t, recorder, http.StatusConflict, "You already have a pending application for this target")
	}
	require.Len(t, winners, 1, "exactly one concurrent same-target application may win")
	winner := adSlotsDecodeSuccess[model.ApplicationUserView](t, recorders[winners[0]])
	assert.Equal(t, env.buyerID, int64(applicationReload(t, winner.Id).UserId))
	assert.Equal(t, int64(1), applicationCount(t, "user_id = ? AND type = ? AND listing_id = ? AND status = ?",
		env.buyerID, model.ApplicationTypeCertification, listingA, model.ApplicationStatusPending))

	// B) Same user races for one new_model target written with different
	// casing/whitespace: canonicalization makes them one target, one winner.
	modelBodies := []string{"Model-Race", "model-race", " MODEL-RACE ", "model-Race "}
	modelRequests := make([]string, len(modelBodies))
	for i := range modelRequests {
		modelRequests[i] = scBody(t, map[string]any{
			"type": "new_model", "model": modelBodies[i], "message": "race model",
		})
	}
	recorders = make([]*httptest.ResponseRecorder, len(modelBodies))
	for i := range recorders {
		wg.Go(func() {
			recorders[i] = adSlotsRequest(env.router, http.MethodPost, applicationSellerPath, buyer, modelRequests[i])
		})
	}
	wg.Wait()
	winners = winners[:0]
	for i, recorder := range recorders {
		if recorder.Code == http.StatusOK {
			winners = append(winners, i)
			continue
		}
		adSlotsExpectError(t, recorder, http.StatusConflict, "You already have a pending application for this target")
	}
	require.Len(t, winners, 1, "exactly one concurrent same-model application may win")
	modelWinner := adSlotsDecodeSuccess[model.ApplicationUserView](t, recorders[winners[0]])
	assert.Equal(t, "model-race", modelWinner.Model)
	assert.Equal(t, int64(1), applicationCount(t, "user_id = ? AND type = ? AND model = ? AND status = ?",
		env.buyerID, model.ApplicationTypeNewModel, "model-race", model.ApplicationStatusPending))

	// C) One user races for two different targets: the user-row lock serializes
	// them but must not reject the second distinct target.
	targetBodies := []string{
		scBody(t, map[string]any{"type": "certification", "listing_id": listingB, "message": "target b"}),
		scBody(t, map[string]any{"type": "certification", "listing_id": listingC, "message": "target c"}),
	}
	recorders = make([]*httptest.ResponseRecorder, 2)
	wg.Go(func() {
		recorders[0] = adSlotsRequest(env.router, http.MethodPost, applicationSellerPath, buyer, targetBodies[0])
	})
	wg.Go(func() {
		recorders[1] = adSlotsRequest(env.router, http.MethodPost, applicationSellerPath, buyer, targetBodies[1])
	})
	wg.Wait()
	adSlotsDecodeSuccess[model.ApplicationUserView](t, recorders[0])
	adSlotsDecodeSuccess[model.ApplicationUserView](t, recorders[1])
	assert.Equal(t, int64(2), applicationCount(t, "user_id = ? AND type = ? AND listing_id IN ? AND status = ?",
		env.buyerID, model.ApplicationTypeCertification, []int64{listingB, listingC}, model.ApplicationStatusPending))

	// D) Two users race for the same new_model target: pending dedupe is per
	// user, so both rounds are accepted.
	sharedBodies := []string{
		scBody(t, map[string]any{"type": "new_model", "model": "Shared-Model", "message": "buyer shared"}),
		scBody(t, map[string]any{"type": "new_model", "model": "shared-model", "message": "other shared"}),
	}
	recorders = make([]*httptest.ResponseRecorder, 2)
	wg.Go(func() {
		recorders[0] = adSlotsRequest(env.router, http.MethodPost, applicationSellerPath, buyer, sharedBodies[0])
	})
	wg.Go(func() {
		recorders[1] = adSlotsRequest(env.router, http.MethodPost, applicationSellerPath, other, sharedBodies[1])
	})
	wg.Wait()
	adSlotsDecodeSuccess[model.ApplicationUserView](t, recorders[0])
	adSlotsDecodeSuccess[model.ApplicationUserView](t, recorders[1])
	assert.Equal(t, int64(2), applicationCount(t, "type = ? AND model = ? AND status = ?",
		model.ApplicationTypeNewModel, "shared-model", model.ApplicationStatusPending))

	// E) Approve vs reject race on one pending application: exactly one decision
	// wins, the loser is the matching 409, and exactly one audit is written.
	raceApp := applicationCreate(t, env, other, map[string]any{
		"type": "certification", "listing_id": applicationSeedListing(t, env.otherID, marketplace.ListingLive, false), "message": "review race",
	})
	raceApproveBody := scBody(t, map[string]any{"note": "approve-race"})
	raceRejectBody := scBody(t, map[string]any{"note": "reject-race"})
	recorders = make([]*httptest.ResponseRecorder, 2)
	wg.Go(func() {
		recorders[0] = adSlotsRequest(env.router, http.MethodPost, applicationReviewPath(raceApp.Id, "approve"), root, raceApproveBody)
	})
	wg.Go(func() {
		recorders[1] = adSlotsRequest(env.router, http.MethodPost, applicationReviewPath(raceApp.Id, "reject"), root, raceRejectBody)
	})
	wg.Wait()
	approvalWon := recorders[0].Code == http.StatusOK
	require.NotEqual(t, approvalWon, recorders[1].Code == http.StatusOK, "approval and rejection are mutually exclusive")
	if approvalWon {
		adSlotsDecodeSuccess[model.Application](t, recorders[0])
		adSlotsExpectError(t, recorders[1], http.StatusConflict, "Only pending applications can be rejected")
	} else {
		adSlotsExpectError(t, recorders[0], http.StatusConflict, "Only pending applications can be approved")
		adSlotsDecodeSuccess[model.Application](t, recorders[1])
	}
	reviewed := applicationReload(t, raceApp.Id)
	assert.Equal(t, env.rootID, reviewed.ReviewedBy)
	assert.Positive(t, reviewed.ReviewedAt)
	approveAudits := applicationAudits(t, "application.approve")
	rejectAudits := applicationAudits(t, "application.reject")
	decisions := 0
	for i := range approveAudits {
		if applicationAuditID(t, approveAudits[i]) == raceApp.Id {
			decisions++
		}
	}
	for i := range rejectAudits {
		if applicationAuditID(t, rejectAudits[i]) == raceApp.Id {
			decisions++
		}
	}
	assert.Equal(t, 1, decisions, "exactly one review audit may be written for the raced application")
	if approvalWon {
		assert.Equal(t, model.ApplicationStatusApproved, reviewed.Status)
		assert.Equal(t, "approve-race", reviewed.ReviewNote)
		assert.Equal(t, []int64{raceApp.Id}, applicationAuditedIDs(t, "application.approve"))
		assert.Empty(t, applicationAuditedIDs(t, "application.reject"))
	} else {
		assert.Equal(t, model.ApplicationStatusRejected, reviewed.Status)
		assert.Equal(t, "reject-race", reviewed.ReviewNote)
		assert.Equal(t, []int64{raceApp.Id}, applicationAuditedIDs(t, "application.reject"))
		assert.Empty(t, applicationAuditedIDs(t, "application.approve"))
	}

	// F) Concurrent double-approve on the same pending row: one winner, one
	// conflict, one audit.
	doubleApp := applicationCreate(t, env, other, map[string]any{
		"type": "new_model", "model": "double-approve", "message": "double approve",
	})
	doubleApproveBody := scBody(t, map[string]any{"note": "first"})
	recorders = make([]*httptest.ResponseRecorder, 2)
	for i := range recorders {
		wg.Go(func() {
			recorders[i] = adSlotsRequest(env.router, http.MethodPost, applicationReviewPath(doubleApp.Id, "approve"), root, doubleApproveBody)
		})
	}
	wg.Wait()
	okCount := 0
	for _, recorder := range recorders {
		if recorder.Code == http.StatusOK {
			okCount++
			continue
		}
		adSlotsExpectError(t, recorder, http.StatusConflict, "Only pending applications can be approved")
	}
	assert.Equal(t, 1, okCount, "concurrent approvals admit exactly one decision")
	approveAudits = applicationAudits(t, "application.approve")
	doubleAudits := 0
	for i := range approveAudits {
		if applicationAuditID(t, approveAudits[i]) == doubleApp.Id {
			doubleAudits++
		}
	}
	assert.Equal(t, 1, doubleAudits, "exactly one approval audit may be written for the double-approve race")
}

// ---------------------------------------------------------------------------
// Validation, ownership, review transitions, audit, pagination, isolation and
// authorization on SQLite.
// ---------------------------------------------------------------------------

func TestApplicationValidationAndPermissions(t *testing.T) {
	env := setupApplicationTestEnv(t, "sqlite", "")
	root, admin, buyer, other := env.rootToken, env.adminToken, env.buyerToken, env.otherToken
	listingA := applicationSeedListing(t, env.buyerID, marketplace.ListingLive, false)
	listingB := applicationSeedListing(t, env.buyerID, marketplace.ListingDraft, false)
	listingC := applicationSeedListing(t, env.buyerID, marketplace.ListingDeleted, true)
	otherListing := applicationSeedListing(t, env.otherID, marketplace.ListingLive, false)

	// A) Rejected submissions: payload shape, type/message bounds, type-specific
	// targets, model rules and the unified 404 for missing/foreign/deleted
	// listings. None of them may persist a row.
	invalid := []struct {
		name    string
		body    string
		status  int
		message string
	}{
		{"empty body", "", http.StatusBadRequest, "Invalid application payload"},
		{"malformed json", `{"type":`, http.StatusBadRequest, "Invalid application payload"},
		{"null payload", `null`, http.StatusBadRequest, "Invalid application payload"},
		{"wrong listing id type", `{"type":"certification","listing_id":"abc","message":"m"}`, http.StatusBadRequest, "Invalid application payload"},
		{"unknown type", scBody(t, map[string]any{"type": "other", "listing_id": listingA, "message": "m"}), http.StatusBadRequest, "type must be one of certification, new_model, unban"},
		{"empty type", scBody(t, map[string]any{"type": "  ", "listing_id": listingA, "message": "m"}), http.StatusBadRequest, "type must be one of certification, new_model, unban"},
		{"blank message", scBody(t, map[string]any{"type": "certification", "listing_id": listingA, "message": "   "}), http.StatusBadRequest, "message is required"},
		{"missing message", scBody(t, map[string]any{"type": "certification", "listing_id": listingA}), http.StatusBadRequest, "message is required"},
		{"message too long", scBody(t, map[string]any{"type": "certification", "listing_id": listingA, "message": strings.Repeat("a", model.ApplicationMaxMessageRunes+1)}), http.StatusBadRequest, "message must not exceed 1000 characters"},
		{"certification with model", scBody(t, map[string]any{"type": "certification", "listing_id": listingA, "model": "gpt-4o", "message": "m"}), http.StatusBadRequest, "model must be empty for this application type"},
		{"unban with model", scBody(t, map[string]any{"type": "unban", "listing_id": listingA, "model": "gpt-4o", "message": "m"}), http.StatusBadRequest, "model must be empty for this application type"},
		{"certification missing listing", scBody(t, map[string]any{"type": "certification", "message": "m"}), http.StatusBadRequest, "listing_id is required"},
		{"unban missing listing", scBody(t, map[string]any{"type": "unban", "message": "m"}), http.StatusBadRequest, "listing_id is required"},
		{"certification negative listing", scBody(t, map[string]any{"type": "certification", "listing_id": -3, "message": "m"}), http.StatusBadRequest, "listing_id is required"},
		{"new_model with listing", scBody(t, map[string]any{"type": "new_model", "listing_id": listingA, "model": "m", "message": "m"}), http.StatusBadRequest, "listing_id must be omitted for new_model applications"},
		{"new_model blank model", scBody(t, map[string]any{"type": "new_model", "model": "   ", "message": "m"}), http.StatusBadRequest, "model is required for new_model applications"},
		{"new_model missing model", scBody(t, map[string]any{"type": "new_model", "message": "m"}), http.StatusBadRequest, "model is required for new_model applications"},
		{"new_model model too long", scBody(t, map[string]any{"type": "new_model", "model": strings.Repeat("m", model.ApplicationMaxModelRunes+1), "message": "m"}), http.StatusBadRequest, "model must not exceed 100 characters"},
		{"new_model newline model", scBody(t, map[string]any{"type": "new_model", "model": "gpt\n4o", "message": "m"}), http.StatusBadRequest, "model must not contain control characters"},
		{"new_model delete model", scBody(t, map[string]any{"type": "new_model", "model": "gpt\x7f4o", "message": "m"}), http.StatusBadRequest, "model must not contain control characters"},
		{"certification missing listing row", scBody(t, map[string]any{"type": "certification", "listing_id": 999999, "message": "m"}), http.StatusNotFound, "Listing not found"},
		{"certification foreign listing", scBody(t, map[string]any{"type": "certification", "listing_id": otherListing, "message": "m"}), http.StatusNotFound, "Listing not found"},
		{"certification deleted listing", scBody(t, map[string]any{"type": "certification", "listing_id": listingC, "message": "m"}), http.StatusNotFound, "Listing not found"},
		{"unban foreign listing", scBody(t, map[string]any{"type": "unban", "listing_id": otherListing, "message": "m"}), http.StatusNotFound, "Listing not found"},
		{"unban deleted listing", scBody(t, map[string]any{"type": "unban", "listing_id": listingC, "message": "m"}), http.StatusNotFound, "Listing not found"},
	}
	for _, tc := range invalid {
		t.Run("invalid "+tc.name, func(t *testing.T) {
			adSlotsExpectError(t, adSlotsRequest(env.router, http.MethodPost, applicationSellerPath, buyer, tc.body), tc.status, tc.message)
		})
	}
	require.Zero(t, applicationCount(t, ""), "rejected submissions must not persist rows")

	// B) Boundary-valid submissions: 1000-rune message, canonicalized models,
	// and a 100-rune model name are accepted; duplicates conflict.
	certMessage := strings.Repeat("a", model.ApplicationMaxMessageRunes)
	cert := applicationCreate(t, env, buyer, map[string]any{
		"type": "certification", "listing_id": listingA, "message": certMessage,
	})
	assert.Equal(t, certMessage, cert.Message)
	assert.Equal(t, model.ApplicationStatusPending, cert.Status)

	mixed := applicationCreate(t, env, buyer, map[string]any{
		"type": "new_model", "model": "  MiXeD-Model  ", "message": "mixed",
	})
	assert.Equal(t, "mixed-model", mixed.Model)
	adSlotsExpectError(t, applicationSubmit(t, env, buyer, map[string]any{
		"type": "new_model", "model": "MIXED-MODEL", "message": "dup",
	}), http.StatusConflict, "You already have a pending application for this target")

	longModelName := strings.Repeat("m", model.ApplicationMaxModelRunes)
	longModel := applicationCreate(t, env, buyer, map[string]any{
		"type": "new_model", "model": longModelName, "message": "long model",
	})
	assert.Equal(t, longModelName, longModel.Model)
	adSlotsExpectError(t, applicationSubmit(t, env, buyer, map[string]any{
		"type": "new_model", "model": longModelName, "message": "dup",
	}), http.StatusConflict, "You already have a pending application for this target")
	require.Equal(t, int64(3), applicationCount(t, ""))

	// A second seller can request certification for their own listing; the
	// listing state (draft) does not block a request.
	otherApp := applicationCreate(t, env, other, map[string]any{
		"type": "certification", "listing_id": otherListing, "message": "other sold",
	})
	unbanDraft := applicationCreate(t, env, buyer, map[string]any{
		"type": "unban", "listing_id": listingB, "message": "draft unban",
	})

	// C) Authorization matrix: user routes answer 401 anonymously; root-only
	// review routes answer 401 anonymously and 403 for common and admin roles.
	userRoutes := []struct{ method, path, body string }{
		{http.MethodGet, applicationSellerPath, ""},
		{http.MethodGet, applicationDetailPath(cert.Id), ""},
		{http.MethodPost, applicationSellerPath, scBody(t, map[string]any{"type": "new_model", "model": "auth-check", "message": "m"})},
	}
	for _, route := range userRoutes {
		t.Run("login required "+route.method+" "+route.path, func(t *testing.T) {
			adSlotsExpectStatus(t, adSlotsRequest(env.router, route.method, route.path, "", route.body), http.StatusUnauthorized)
		})
	}
	adminRoutes := []struct{ method, path, body string }{
		{http.MethodGet, applicationAdminPath, ""},
		{http.MethodPost, applicationReviewPath(cert.Id, "approve"), scBody(t, map[string]any{"note": "denied"})},
		{http.MethodPost, applicationReviewPath(cert.Id, "reject"), scBody(t, map[string]any{"note": "denied"})},
	}
	for _, route := range adminRoutes {
		t.Run("root only "+route.method+" "+route.path, func(t *testing.T) {
			adSlotsExpectStatus(t, adSlotsRequest(env.router, route.method, route.path, "", route.body), http.StatusUnauthorized)
			for _, token := range []string{buyer, admin} {
				envelope := adSlotsExpectStatus(t, adSlotsRequest(env.router, route.method, route.path, token, route.body), http.StatusForbidden)
				assert.Equal(t, "Unauthorized, insufficient privileges", envelope.Message)
			}
		})
	}
	assert.Equal(t, model.ApplicationStatusPending, applicationReload(t, cert.Id).Status, "denied review calls must not transition the row")
	assert.Zero(t, applicationCount(t, "model = ?", "auth-check"), "denied submissions must not persist rows")

	// Every authenticated role may use the applicant list for its own rows;
	// details remain owner-only, and the admin list is visible to root only.
	for _, token := range []string{buyer, admin, root} {
		adSlotsDecodeSuccess[adSlotsTestPage[model.ApplicationUserView]](t,
			adSlotsRequest(env.router, http.MethodGet, applicationSellerPath, token, ""))
	}
	adSlotsDecodeSuccess[model.ApplicationUserView](t,
		adSlotsRequest(env.router, http.MethodGet, applicationDetailPath(cert.Id), buyer, ""))
	adSlotsDecodeSuccess[adSlotsTestPage[model.ApplicationAdminView]](
		t, adSlotsRequest(env.router, http.MethodGet, applicationAdminPath, root, ""))
	adSlotsExpectStatus(t, adSlotsRequest(env.router, http.MethodGet, applicationAdminPath, admin, ""), http.StatusForbidden)

	// D) Query filters validate exact enum values; :id path parameters must be
	// positive integers.
	for _, path := range []string{
		applicationSellerPath + "?type=bogus",
		applicationSellerPath + "?status=bogus",
		applicationAdminPath + "?type=bogus",
		applicationAdminPath + "?status=bogus",
	} {
		token := buyer
		message := "Invalid application type"
		if strings.Contains(path, "status=") {
			message = "Invalid application status"
		}
		if strings.HasPrefix(path, applicationAdminPath) {
			token = root
		}
		t.Run("invalid filter "+path, func(t *testing.T) {
			adSlotsExpectError(t, adSlotsRequest(env.router, http.MethodGet, path, token, ""), http.StatusBadRequest, message)
		})
	}
	adSlotsDecodeSuccess[adSlotsTestPage[model.ApplicationUserView]](t,
		adSlotsRequest(env.router, http.MethodGet, applicationSellerPath+"?type=&status=", buyer, ""))
	for _, path := range []string{
		applicationSellerPath + "/abc",
		applicationSellerPath + "/0",
		applicationSellerPath + "/-1",
	} {
		t.Run("invalid user detail id "+path, func(t *testing.T) {
			adSlotsExpectError(t, adSlotsRequest(env.router, http.MethodGet, path, buyer, ""), http.StatusBadRequest, "Invalid application ID")
		})
	}
	adSlotsExpectError(t, adSlotsRequest(env.router, http.MethodGet, applicationSellerPath+"/999999", buyer, ""),
		http.StatusNotFound, "Application not found")
	adSlotsExpectError(t, adSlotsRequest(env.router, http.MethodGet, applicationDetailPath(cert.Id), other, ""),
		http.StatusNotFound, "Application not found")
	adSlotsExpectError(t, adSlotsRequest(env.router, http.MethodGet, applicationDetailPath(otherApp.Id), buyer, ""),
		http.StatusNotFound, "Application not found")

	// E) Review payload validation: malformed bodies, invalid ids, note bounds
	// and missing rows leave the pending rows untouched.
	for _, action := range []string{"approve", "reject"} {
		badPayload := "Invalid application approval payload"
		if action == "reject" {
			badPayload = "Invalid application rejection payload"
		}
		path := applicationReviewPath(cert.Id, action)
		adSlotsExpectError(t, adSlotsRequest(env.router, http.MethodPost, applicationReviewPath(0, action), root, ""),
			http.StatusBadRequest, "Invalid application ID")
		adSlotsExpectError(t, adSlotsRequest(env.router, http.MethodPost, applicationReviewPath(999999, action), root, ""),
			http.StatusNotFound, "Application not found")
		adSlotsExpectError(t, adSlotsRequest(env.router, http.MethodPost, path, root, `{bad`),
			http.StatusBadRequest, badPayload)
		adSlotsExpectError(t, adSlotsRequest(env.router, http.MethodPost, path, root, `{"note": 5}`),
			http.StatusBadRequest, badPayload)
		adSlotsExpectError(t, adSlotsRequest(env.router, http.MethodPost, path, root,
			scBody(t, map[string]any{"note": strings.Repeat("n", model.ApplicationMaxNoteRunes+1)})),
			http.StatusBadRequest, "note must not exceed 500 characters")
	}
	stillPending := applicationReload(t, cert.Id)
	assert.Equal(t, model.ApplicationStatusPending, stillPending.Status)
	assert.Zero(t, stillPending.ReviewedBy)
	assert.Zero(t, stillPending.ReviewedAt)
	assert.Equal(t, "", stillPending.ReviewNote)
	require.Zero(t, len(applicationAudits(t, "application.approve")), "rejected review payloads must not audit")
	require.Zero(t, len(applicationAudits(t, "application.reject")), "rejected review payloads must not audit")

	// F) Note boundaries and transitions: 500-rune notes are accepted on both
	// decisions; repeating a decision conflicts with the transition-specific
	// message and audits once.
	approveNote := strings.Repeat("n", model.ApplicationMaxNoteRunes)
	approved := adSlotsDecodeSuccess[model.Application](t,
		adSlotsRequest(env.router, http.MethodPost, applicationReviewPath(cert.Id, "approve"), root,
			scBody(t, map[string]any{"note": "  " + approveNote + "  "})))
	assert.Equal(t, model.ApplicationStatusApproved, approved.Status)
	assert.Equal(t, approveNote, approved.ReviewNote)
	assert.Equal(t, env.rootID, approved.ReviewedBy)
	assert.Positive(t, approved.ReviewedAt)
	adSlotsExpectError(t, adSlotsRequest(env.router, http.MethodPost, applicationReviewPath(cert.Id, "approve"), root, ""),
		http.StatusConflict, "Only pending applications can be approved")
	adSlotsExpectError(t, adSlotsRequest(env.router, http.MethodPost, applicationReviewPath(cert.Id, "reject"), root, ""),
		http.StatusConflict, "Only pending applications can be rejected")

	rejectNote := strings.Repeat("r", model.ApplicationMaxNoteRunes)
	rejected := adSlotsDecodeSuccess[model.Application](t,
		adSlotsRequest(env.router, http.MethodPost, applicationReviewPath(longModel.Id, "reject"), root,
			scBody(t, map[string]any{"note": rejectNote})))
	assert.Equal(t, model.ApplicationStatusRejected, rejected.Status)
	assert.Equal(t, rejectNote, rejected.ReviewNote)
	assert.Equal(t, env.rootID, rejected.ReviewedBy)
	adSlotsExpectError(t, adSlotsRequest(env.router, http.MethodPost, applicationReviewPath(longModel.Id, "reject"), root, ""),
		http.StatusConflict, "Only pending applications can be rejected")
	adSlotsExpectError(t, adSlotsRequest(env.router, http.MethodPost, applicationReviewPath(longModel.Id, "approve"), root, ""),
		http.StatusConflict, "Only pending applications can be approved")

	// A pending row is the only state a decision may touch; unknown ids 404
	// even for the root reviewer.
	adSlotsExpectError(t, adSlotsRequest(env.router, http.MethodPost, applicationReviewPath(999999, "approve"), root, ""),
		http.StatusNotFound, "Application not found")
	adSlotsExpectError(t, adSlotsRequest(env.router, http.MethodPost, applicationReviewPath(999999, "reject"), root, ""),
		http.StatusNotFound, "Application not found")

	// Approve the other seller's application and reject the draft unban with an
	// empty body, covering the optional-body path for both decisions.
	approvedOther := adSlotsDecodeSuccess[model.Application](t,
		adSlotsRequest(env.router, http.MethodPost, applicationReviewPath(otherApp.Id, "approve"), root,
			scBody(t, map[string]any{"note": "ok"})))
	assert.Equal(t, model.ApplicationStatusApproved, approvedOther.Status)
	rejectedDraft := adSlotsDecodeSuccess[model.Application](t,
		adSlotsRequest(env.router, http.MethodPost, applicationReviewPath(unbanDraft.Id, "reject"), root, ""))
	assert.Equal(t, model.ApplicationStatusRejected, rejectedDraft.Status)
	assert.Equal(t, "", rejectedDraft.ReviewNote)
	assert.Equal(t, env.rootID, rejectedDraft.ReviewedBy)

	// Audit carries ids/type/target only; message and both notes never enter it.
	rejectAuditIDs := applicationAuditedIDs(t, "application.reject")
	approveAuditIDs := applicationAuditedIDs(t, "application.approve")
	assert.Equal(t, []int64{cert.Id, otherApp.Id}, approveAuditIDs)
	assert.Equal(t, []int64{longModel.Id, unbanDraft.Id}, rejectAuditIDs)
	for _, audit := range append(applicationAudits(t, "application.approve"), applicationAudits(t, "application.reject")...) {
		require.NotNil(t, audit.Other.Op)
		assert.Equal(t, int(env.rootID), audit.UserId)
		encoded, err := common.Marshal(audit.Other)
		require.NoError(t, err)
		text := string(encoded)
		assert.NotContains(t, text, certMessage[:64], "applicant message must not enter audit")
		assert.NotContains(t, text, approveNote[:64], "approve note must not enter audit")
		assert.NotContains(t, text, rejectNote[:64], "reject note must not enter audit")
		assert.Contains(t, text, `"application_id"`)
	}
	// The long approve note and reject note are still stored on the rows.
	assert.Equal(t, approveNote, applicationReload(t, cert.Id).ReviewNote)
	assert.Equal(t, rejectNote, applicationReload(t, longModel.Id).ReviewNote)

	// G) User isolation: the buyer sees only the buyer's rows and never the
	// other seller's; the admin list exposes user_id and username for both.
	require.Equal(t, int64(4), applicationCount(t, "user_id = ?", env.buyerID))
	require.Equal(t, int64(1), applicationCount(t, "user_id = ?", env.otherID))
	buyerRec := adSlotsRequest(env.router, http.MethodGet, applicationSellerPath+"?page_size=100", buyer, "")
	require.NotContains(t, buyerRec.Body.String(), `"reviewed_by"`)
	buyerList := adSlotsDecodeSuccess[adSlotsTestPage[model.ApplicationUserView]](t, buyerRec)
	assert.Equal(t, 4, buyerList.Total)
	assert.NotContains(t, applicationUserIDs(buyerList.Items), otherApp.Id)
	otherList := adSlotsDecodeSuccess[adSlotsTestPage[model.ApplicationUserView]](
		t, adSlotsRequest(env.router, http.MethodGet, applicationSellerPath, other, ""))
	assert.Equal(t, []int64{otherApp.Id}, applicationUserIDs(otherList.Items))

	adminRec := adSlotsRequest(env.router, http.MethodGet, applicationAdminPath+"?page_size=100", root, "")
	require.Contains(t, adminRec.Body.String(), `"reviewed_by"`)
	require.Contains(t, adminRec.Body.String(), `"username"`)
	adminList := adSlotsDecodeSuccess[adSlotsTestPage[model.ApplicationAdminView]](t, adminRec)
	assert.Equal(t, 5, adminList.Total)
	usernames := map[int64]string{}
	for i := range adminList.Items {
		usernames[adminList.Items[i].Id] = adminList.Items[i].Username
	}
	assert.Equal(t, "app-buyer", usernames[cert.Id])
	assert.Equal(t, "app-buyer", usernames[unbanDraft.Id])
	assert.Equal(t, "app-other", usernames[otherApp.Id])
}

func TestApplicationListPagination(t *testing.T) {
	env := setupApplicationTestEnv(t, "sqlite", "")
	root, buyer, other := env.rootToken, env.buyerToken, env.otherToken
	listing := applicationSeedListing(t, env.buyerID, marketplace.ListingLive, false)
	otherListing := applicationSeedListing(t, env.otherID, marketplace.ListingLive, false)

	a1 := applicationCreate(t, env, buyer, map[string]any{"type": "new_model", "model": "list-a", "message": "a"})
	a2 := applicationCreate(t, env, buyer, map[string]any{"type": "new_model", "model": "list-b", "message": "b"})
	adSlotsDecodeSuccess[model.Application](t, adSlotsRequest(env.router, http.MethodPost, applicationReviewPath(a2.Id, "approve"), root, ""))
	a3 := applicationCreate(t, env, buyer, map[string]any{"type": "certification", "listing_id": listing, "message": "c"})
	a4 := applicationCreate(t, env, buyer, map[string]any{"type": "new_model", "model": "list-c", "message": "d"})
	adSlotsDecodeSuccess[model.Application](t, adSlotsRequest(env.router, http.MethodPost, applicationReviewPath(a4.Id, "reject"), root, ""))
	a5 := applicationCreate(t, env, buyer, map[string]any{"type": "new_model", "model": "list-d", "message": "e"})
	a6 := applicationCreate(t, env, other, map[string]any{"type": "certification", "listing_id": otherListing, "message": "f"})

	// Distinct created_at values make the created_at DESC, id DESC order
	// explicit instead of relying on same-second ids alone.
	for id, ts := range map[int64]int64{a1.Id: 100, a3.Id: 200, a5.Id: 250, a2.Id: 300, a4.Id: 400, a6.Id: 500} {
		require.NoError(t, model.DB.Model(&model.Application{}).Where("id = ?", id).Update("created_at", ts).Error)
	}

	// Buyer list: 5 rows, expected order a4 (400), a2 (300), a5 (250), a3 (200),
	// a1 (100); defaults are page 1 / page_size 10.
	page := adSlotsDecodeSuccess[adSlotsTestPage[model.ApplicationUserView]](
		t, adSlotsRequest(env.router, http.MethodGet, applicationSellerPath, buyer, ""))
	assert.Equal(t, 1, page.Page)
	assert.Equal(t, 10, page.PageSize)
	assert.Equal(t, 5, page.Total)
	assert.Equal(t, []int64{a4.Id, a2.Id, a5.Id, a3.Id, a1.Id}, applicationUserIDs(page.Items))

	// page and p are both accepted with page_size; p wins when both are sent.
	page = adSlotsDecodeSuccess[adSlotsTestPage[model.ApplicationUserView]](
		t, adSlotsRequest(env.router, http.MethodGet, applicationSellerPath+"?page=2&page_size=2", buyer, ""))
	assert.Equal(t, 2, page.Page)
	assert.Equal(t, 2, page.PageSize)
	assert.Equal(t, 5, page.Total)
	assert.Equal(t, []int64{a5.Id, a3.Id}, applicationUserIDs(page.Items))

	page = adSlotsDecodeSuccess[adSlotsTestPage[model.ApplicationUserView]](
		t, adSlotsRequest(env.router, http.MethodGet, applicationSellerPath+"?p=2&page_size=2", buyer, ""))
	assert.Equal(t, 2, page.Page)
	assert.Equal(t, []int64{a5.Id, a3.Id}, applicationUserIDs(page.Items))

	page = adSlotsDecodeSuccess[adSlotsTestPage[model.ApplicationUserView]](
		t, adSlotsRequest(env.router, http.MethodGet, applicationSellerPath+"?p=1&page=3&page_size=2", buyer, ""))
	assert.Equal(t, 1, page.Page)
	assert.Equal(t, []int64{a4.Id, a2.Id}, applicationUserIDs(page.Items))

	// page_size is capped at 100; an out-of-range page returns an empty items
	// array while keeping the total.
	page = adSlotsDecodeSuccess[adSlotsTestPage[model.ApplicationUserView]](
		t, adSlotsRequest(env.router, http.MethodGet, applicationSellerPath+"?page_size=1000", buyer, ""))
	assert.Equal(t, 100, page.PageSize)
	assert.Equal(t, 5, page.Total)

	emptyRec := adSlotsRequest(env.router, http.MethodGet, applicationSellerPath+"?page=99&page_size=2", buyer, "")
	emptyPage := adSlotsDecodeSuccess[adSlotsTestPage[model.ApplicationUserView]](t, emptyRec)
	assert.Equal(t, 5, emptyPage.Total)
	assert.Empty(t, emptyPage.Items)
	assert.Contains(t, emptyRec.Body.String(), `"items":[]`)

	// Filters combine with pagination and keep the same ordering.
	page = adSlotsDecodeSuccess[adSlotsTestPage[model.ApplicationUserView]](
		t, adSlotsRequest(env.router, http.MethodGet, applicationSellerPath+"?type=new_model", buyer, ""))
	assert.Equal(t, []int64{a4.Id, a2.Id, a5.Id, a1.Id}, applicationUserIDs(page.Items))
	page = adSlotsDecodeSuccess[adSlotsTestPage[model.ApplicationUserView]](
		t, adSlotsRequest(env.router, http.MethodGet, applicationSellerPath+"?status=pending", buyer, ""))
	assert.Equal(t, []int64{a5.Id, a3.Id, a1.Id}, applicationUserIDs(page.Items))
	page = adSlotsDecodeSuccess[adSlotsTestPage[model.ApplicationUserView]](
		t, adSlotsRequest(env.router, http.MethodGet, applicationSellerPath+"?type=certification&status=pending", buyer, ""))
	assert.Equal(t, []int64{a3.Id}, applicationUserIDs(page.Items))
	page = adSlotsDecodeSuccess[adSlotsTestPage[model.ApplicationUserView]](
		t, adSlotsRequest(env.router, http.MethodGet, applicationSellerPath+"?status=approved", buyer, ""))
	assert.Equal(t, []int64{a2.Id}, applicationUserIDs(page.Items))

	// Other seller sees only its own row.
	otherPage := adSlotsDecodeSuccess[adSlotsTestPage[model.ApplicationUserView]](
		t, adSlotsRequest(env.router, http.MethodGet, applicationSellerPath, other, ""))
	assert.Equal(t, 1, otherPage.Total)
	assert.Equal(t, []int64{a6.Id}, applicationUserIDs(otherPage.Items))

	// Admin list: all 6 rows newest first, with username and reviewer metadata.
	adminPage := adSlotsDecodeSuccess[adSlotsTestPage[model.ApplicationAdminView]](
		t, adSlotsRequest(env.router, http.MethodGet, applicationAdminPath, root, ""))
	assert.Equal(t, 1, adminPage.Page)
	assert.Equal(t, 10, adminPage.PageSize)
	assert.Equal(t, 6, adminPage.Total)
	assert.Equal(t, []int64{a6.Id, a4.Id, a2.Id, a5.Id, a3.Id, a1.Id}, applicationAdminIDs(adminPage.Items))
	for i := range adminPage.Items {
		if adminPage.Items[i].Id == a6.Id {
			assert.Equal(t, "app-other", adminPage.Items[i].Username)
			assert.Equal(t, env.otherID, adminPage.Items[i].UserId)
			continue
		}
		assert.Equal(t, "app-buyer", adminPage.Items[i].Username)
		assert.Equal(t, env.buyerID, adminPage.Items[i].UserId)
	}
	adminByID := map[int64]model.ApplicationAdminView{}
	for i := range adminPage.Items {
		adminByID[adminPage.Items[i].Id] = adminPage.Items[i]
	}
	assert.Equal(t, model.ApplicationStatusApproved, adminByID[a2.Id].Status)
	assert.Equal(t, env.rootID, adminByID[a2.Id].ReviewedBy)
	assert.Equal(t, model.ApplicationStatusRejected, adminByID[a4.Id].Status)
	assert.Equal(t, env.rootID, adminByID[a4.Id].ReviewedBy)
	assert.Zero(t, adminByID[a1.Id].ReviewedBy)
	assert.Zero(t, adminByID[a1.Id].ReviewedAt)

	adminPage = adSlotsDecodeSuccess[adSlotsTestPage[model.ApplicationAdminView]](
		t, adSlotsRequest(env.router, http.MethodGet, applicationAdminPath+"?page_size=2&page=1", root, ""))
	assert.Equal(t, 6, adminPage.Total)
	assert.Equal(t, []int64{a6.Id, a4.Id}, applicationAdminIDs(adminPage.Items))
	adminPage = adSlotsDecodeSuccess[adSlotsTestPage[model.ApplicationAdminView]](
		t, adSlotsRequest(env.router, http.MethodGet, applicationAdminPath+"?type=new_model&status=pending", root, ""))
	assert.Equal(t, []int64{a5.Id, a1.Id}, applicationAdminIDs(adminPage.Items))
	adminPage = adSlotsDecodeSuccess[adSlotsTestPage[model.ApplicationAdminView]](
		t, adSlotsRequest(env.router, http.MethodGet, applicationAdminPath+"?status=rejected", root, ""))
	assert.Equal(t, []int64{a4.Id}, applicationAdminIDs(adminPage.Items))
	adminPage = adSlotsDecodeSuccess[adSlotsTestPage[model.ApplicationAdminView]](
		t, adSlotsRequest(env.router, http.MethodGet, applicationAdminPath+"?page_size=500", root, ""))
	assert.Equal(t, 100, adminPage.PageSize)
}

// ---------------------------------------------------------------------------
// PAT scope enforcement for the new applicant and operator routes.
// ---------------------------------------------------------------------------

func TestApplicationPATScopes(t *testing.T) {
	env := setupApplicationTestEnv(t, "sqlite", "")
	buyer, root := env.buyerToken, env.rootToken
	listingA := applicationSeedListing(t, env.buyerID, marketplace.ListingLive, false)
	listingB := applicationSeedListing(t, env.buyerID, marketplace.ListingLive, false)

	buyerRead, _ := createScopedAccessToken(t, int(env.buyerID), 0, "profile:read")
	buyerWrite, _ := createScopedAccessToken(t, int(env.buyerID), 0, "profile:write")
	buyerWallet, _ := createScopedAccessToken(t, int(env.buyerID), 0, "wallet:read")
	rootRead, _ := createScopedAccessToken(t, int(env.rootID), 0, "option:read")
	rootWrite, _ := createScopedAccessToken(t, int(env.rootID), 0, "option:write")

	expectScopeDenied := func(t *testing.T, recorder *httptest.ResponseRecorder) {
		t.Helper()
		adSlotsExpectStatus(t, recorder, http.StatusForbidden)
		assert.Contains(t, recorder.Body.String(), `"code":"ACCESS_TOKEN_SCOPE_DENIED"`)
	}

	// Applicant reads need profile:read; writes need profile:write.
	adSlotsDecodeSuccess[adSlotsTestPage[model.ApplicationUserView]](
		t, adSlotsRequest(env.router, http.MethodGet, applicationSellerPath, buyerRead, ""))
	for _, token := range []string{buyerWrite, buyerWallet} {
		expectScopeDenied(t, adSlotsRequest(env.router, http.MethodGet, applicationSellerPath, token, ""))
	}
	submitBody := scBody(t, map[string]any{"type": "certification", "listing_id": listingA, "message": "pat submit"})
	expectScopeDenied(t, adSlotsRequest(env.router, http.MethodPost, applicationSellerPath, buyerRead, submitBody))
	adSlotsExpectError(t, adSlotsRequest(env.router, http.MethodPost, applicationSellerPath, buyerWallet, submitBody),
		http.StatusForbidden, "The access token lacks the required permission: profile:write")
	created := adSlotsDecodeSuccess[model.ApplicationUserView](t,
		adSlotsRequest(env.router, http.MethodPost, applicationSellerPath, buyerWrite, submitBody))

	// Applicant detail read follows the same read scope.
	adSlotsDecodeSuccess[model.ApplicationUserView](t,
		adSlotsRequest(env.router, http.MethodGet, applicationDetailPath(created.Id), buyerRead, ""))
	expectScopeDenied(t, adSlotsRequest(env.router, http.MethodGet, applicationDetailPath(created.Id), buyerWrite, ""))

	// Operator reads need option:read; writes need option:write.
	adSlotsDecodeSuccess[adSlotsTestPage[model.ApplicationAdminView]](
		t, adSlotsRequest(env.router, http.MethodGet, applicationAdminPath, rootRead, ""))
	expectScopeDenied(t, adSlotsRequest(env.router, http.MethodGet, applicationAdminPath, rootWrite, ""))

	approveTarget := adSlotsDecodeSuccess[model.ApplicationUserView](t,
		adSlotsRequest(env.router, http.MethodPost, applicationSellerPath, buyerWrite,
			scBody(t, map[string]any{"type": "certification", "listing_id": listingB, "message": "pat approve"})))
	expectScopeDenied(t, adSlotsRequest(env.router, http.MethodPost, applicationReviewPath(approveTarget.Id, "approve"), rootRead, ""))
	adSlotsDecodeSuccess[model.Application](t,
		adSlotsRequest(env.router, http.MethodPost, applicationReviewPath(approveTarget.Id, "approve"), rootWrite, ""))

	rejectTarget := adSlotsDecodeSuccess[model.ApplicationUserView](t,
		adSlotsRequest(env.router, http.MethodPost, applicationSellerPath, buyerWrite,
			scBody(t, map[string]any{"type": "new_model", "model": "pat-reject", "message": "pat reject"})))
	expectScopeDenied(t, adSlotsRequest(env.router, http.MethodPost, applicationReviewPath(rejectTarget.Id, "reject"), rootRead, ""))
	adSlotsDecodeSuccess[model.Application](t,
		adSlotsRequest(env.router, http.MethodPost, applicationReviewPath(rejectTarget.Id, "reject"), rootWrite, ""))

	// Browser sessions still work alongside PATs.
	adSlotsDecodeSuccess[adSlotsTestPage[model.ApplicationUserView]](
		t, adSlotsRequest(env.router, http.MethodGet, applicationSellerPath, buyer, ""))
	adSlotsDecodeSuccess[adSlotsTestPage[model.ApplicationAdminView]](
		t, adSlotsRequest(env.router, http.MethodGet, applicationAdminPath, root, ""))
}

// ---------------------------------------------------------------------------
// Migration matrix: real InitDB twice on fresh and upgraded databases, schema,
// indexes, no database defaults, retained data and post-restart operations.
// ---------------------------------------------------------------------------

func verifyApplicationSchema(t *testing.T, db *gorm.DB, dialect string) {
	t.Helper()
	require.True(t, db.Migrator().HasTable(&model.Application{}), dialect+": mp_applications table missing")
	for _, index := range []struct {
		model any
		name  string
	}{
		{&model.Application{}, "idx_mp_app_user_status"},
		{&model.Application{}, "idx_mp_app_status_created"},
		{&model.Application{}, "idx_mp_app_type_status"},
	} {
		require.True(t, db.Migrator().HasIndex(index.model, index.name), dialect+": index "+index.name+" missing")
	}
	verifySCTableColumns(t, db, dialect, "mp_applications", &model.Application{},
		[]string{"id", "user_id", "type", "listing_id", "model", "message", "status", "review_note", "reviewed_by", "reviewed_at", "created_at", "updated_at"},
		[]string{"user_id", "listing_id", "reviewed_by", "reviewed_at", "created_at", "updated_at"},
		[]string{"type", "model", "message", "status", "review_note"}, "")
}

func TestApplicationMigrationMatrix(t *testing.T) {
	for _, dialect := range adSlotsTestDialects() {
		for _, upgrade := range []bool{false, true} {
			t.Run(fmt.Sprintf("%s/upgrade=%v", dialect.name, upgrade), func(t *testing.T) {
				dsn := os.Getenv(dialect.env)
				if dialect.env != "" && dsn == "" {
					t.Skip("set " + dialect.env + " to run the " + dialect.name + " application migration matrix")
				}
				previousDB, previousLogDB := model.DB, model.LOG_DB
				previousMain, previousLog := common.MainDatabaseType(), common.LogDatabaseType()
				previousRedis := common.RedisEnabled
				previousBatch := common.BatchUpdateEnabled
				previousSecret := common.SessionSecret
				previousMaster, previousSQLite := common.IsMasterNode, common.SQLitePath
				db, isolatedDSN := newAdSlotsTestDatabase(t, dialect.name, dsn)
				if dialect.name == "sqlite" {
					common.SQLitePath = isolatedDSN
					t.Setenv("SQL_DSN", "local")
				} else {
					t.Setenv("SQL_DSN", isolatedDSN)
				}
				t.Setenv("LOG_SQL_DSN", "")
				model.DB, model.LOG_DB = db, db
				common.SetDatabaseTypes(dialect.typ, dialect.typ)
				common.RedisEnabled = false
				common.BatchUpdateEnabled = false
				common.SessionSecret = "application-migration-secret"
				common.IsMasterNode = true
				require.NoError(t, i18n.Init())
				common.OptionMapRWMutex.Lock()
				previousOptionMap := common.OptionMap
				common.OptionMap = map[string]string{}
				common.OptionMapRWMutex.Unlock()
				t.Cleanup(func() {
					common.OptionMapRWMutex.Lock()
					common.OptionMap = previousOptionMap
					common.OptionMapRWMutex.Unlock()
					if current, err := model.DB.DB(); err == nil {
						_ = current.Close()
					}
					model.DB, model.LOG_DB = previousDB, previousLogDB
					common.SetDatabaseTypes(previousMain, previousLog)
					common.RedisEnabled = previousRedis
					common.BatchUpdateEnabled = previousBatch
					common.SessionSecret = previousSecret
					common.IsMasterNode, common.SQLitePath = previousMaster, previousSQLite
				})

				versionQuery := "SELECT version()"
				if dialect.name == "sqlite" {
					versionQuery = "SELECT sqlite_version()"
				}
				var version string
				require.NoError(t, db.Raw(versionQuery).Scan(&version).Error)
				t.Logf("%s version: %s", dialect.name, version)

				releasedUserID := 0
				if upgrade {
					// Representative pre-upgrade database: the released users table
					// with a row and an existing marketplace listing row, both of
					// which must survive the application migration.
					require.NoError(t, db.AutoMigrate(&releasedAuditUser{}))
					releasedUser := &releasedAuditUser{
						Username: "application-released", Password: "placeholder", AffCode: "application-released-aff",
						Quota: 4321, AuthVersion: 1,
					}
					require.NoError(t, db.Create(releasedUser).Error)
					releasedUserID = releasedUser.Id
				}
				require.NoError(t, db.AutoMigrate(&marketplace.Listing{}))
				releasedListing := marketplace.Listing{
					SellerID: 7, Vendor: "openai", Models: []string{"gpt-4o"}, MultiplierMilli: 1000,
					ConcurrencyLimit: 10, Status: marketplace.ListingLive,
					KeyFingerprint: fmt.Sprintf("application-migration-%s-%v", dialect.name, upgrade), Version: 1,
				}
				require.NoError(t, db.Create(&releasedListing).Error)
				require.False(t, db.Migrator().HasTable(&model.Application{}), "mp_applications must not pre-exist before migration")

				// First startup creates mp_applications, its indexes and leaves the
				// released rows untouched.
				require.NoError(t, model.InitDB())
				if initial, err := db.DB(); err == nil {
					require.NoError(t, initial.Close())
				}
				verifyApplicationSchema(t, model.DB, dialect.name)
				if upgrade {
					var releasedUser model.User
					require.NoError(t, model.DB.First(&releasedUser, releasedUserID).Error)
					assert.Equal(t, "application-released", releasedUser.Username)
					assert.Equal(t, 4321, releasedUser.Quota)
				}
				var releasedListingRow marketplace.Listing
				require.NoError(t, model.DB.First(&releasedListingRow, releasedListing.ID).Error)
				assert.Equal(t, int64(7), releasedListingRow.SellerID)
				assert.Equal(t, []string{"gpt-4o"}, releasedListingRow.Models)
				assert.Equal(t, marketplace.ListingLive, releasedListingRow.Status)

				buyer := &model.User{
					Username: "app-mig-buyer", Password: "placeholder", Role: common.RoleCommonUser,
					Status: common.UserStatusEnabled, Group: "default", AffCode: "app-mig-buyer-aff", AuthVersion: 1,
				}
				require.NoError(t, model.DB.Create(buyer).Error)
				operator := &model.User{
					Username: "app-mig-root", Password: "placeholder", Role: common.RoleRootUser,
					Status: common.UserStatusEnabled, Group: "default", AffCode: "app-mig-root-aff", AuthVersion: 1,
				}
				require.NoError(t, model.DB.Create(operator).Error)
				buyerID, operatorID := int64(buyer.Id), int64(operator.Id)

				buyerListing := applicationSeedListing(t, buyerID, marketplace.ListingLive, false)

				// End-to-end model calls on the migrated schema.
				cert, err := model.RequestApplication(buyerID, "certification", buyerListing, "", "migration certify")
				require.NoError(t, err)
				assert.Equal(t, model.ApplicationStatusPending, cert.Status)
				assert.Equal(t, buyerListing, cert.ListingId)
				assert.Equal(t, "", cert.Model)
				_, err = model.RequestApplication(buyerID, "certification", buyerListing, "", "duplicate")
				require.ErrorIs(t, err, model.ErrApplicationPendingExists)
				_, err = model.RequestApplication(buyerID, "certification", 999999, "", "missing")
				require.ErrorIs(t, err, model.ErrApplicationListingNotFound)

				newModel, err := model.RequestApplication(buyerID, "new_model", 0, "GPT-Mig", "add model")
				require.NoError(t, err)
				assert.Equal(t, "gpt-mig", newModel.Model)
				assert.Equal(t, int64(0), newModel.ListingId)
				approved, err := model.ApproveApplication(newModel.Id, operatorID, "ok")
				require.NoError(t, err)
				assert.Equal(t, model.ApplicationStatusApproved, approved.Status)
				assert.Equal(t, "ok", approved.ReviewNote)
				assert.Equal(t, operatorID, approved.ReviewedBy)
				assert.Positive(t, approved.ReviewedAt)
				_, err = model.ApproveApplication(newModel.Id, operatorID, "again")
				require.ErrorIs(t, err, model.ErrApplicationNotPending)

				// Second startup: migration is idempotent and keeps data, indexes
				// and the released rows intact.
				firstSQL, err := model.DB.DB()
				require.NoError(t, err)
				require.NoError(t, firstSQL.Close())
				require.NoError(t, model.InitDB())
				verifyApplicationSchema(t, model.DB, dialect.name)
				if upgrade {
					var releasedUser model.User
					require.NoError(t, model.DB.First(&releasedUser, releasedUserID).Error)
					assert.Equal(t, "application-released", releasedUser.Username)
					assert.Equal(t, 4321, releasedUser.Quota)
				}
				require.NoError(t, model.DB.First(&releasedListingRow, releasedListing.ID).Error)
				assert.Equal(t, int64(7), releasedListingRow.SellerID)

				reloadedCert := applicationReload(t, cert.Id)
				assert.Equal(t, model.ApplicationStatusPending, reloadedCert.Status)
				assert.Equal(t, buyerID, reloadedCert.UserId)
				reloadedNew := applicationReload(t, newModel.Id)
				assert.Equal(t, model.ApplicationStatusApproved, reloadedNew.Status)
				assert.Equal(t, operatorID, reloadedNew.ReviewedBy)
				assert.Equal(t, "ok", reloadedNew.ReviewNote)

				// Post-restart: an approved target can be applied for again, a
				// pending one still conflicts, and a decision persists.
				again, err := model.RequestApplication(buyerID, "new_model", 0, "gpt-mig", "new round")
				require.NoError(t, err)
				assert.Equal(t, model.ApplicationStatusPending, again.Status)
				_, err = model.RequestApplication(buyerID, "new_model", 0, "gpt-mig", "still pending")
				require.ErrorIs(t, err, model.ErrApplicationPendingExists)
				rejected, err := model.RejectApplication(again.Id, operatorID, "nope")
				require.NoError(t, err)
				assert.Equal(t, model.ApplicationStatusRejected, rejected.Status)
				assert.Equal(t, "nope", rejected.ReviewNote)
				assert.Equal(t, model.ApplicationStatusPending, applicationReload(t, cert.Id).Status)
				assert.Equal(t, int64(3), applicationCount(t, "user_id = ?", buyerID))
			})
		}
	}
}
