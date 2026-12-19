package controller

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"unicode/utf8"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/middleware"
	"github.com/QuantumNous/new-api/model"
	"github.com/QuantumNous/new-api/service"

	"github.com/gin-gonic/gin"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"gorm.io/gorm"
)

type siteLedgerTestPage struct {
	Page     int                         `json:"page"`
	PageSize int                         `json:"page_size"`
	Total    int                         `json:"total"`
	Items    []model.SiteLedgerEntryView `json:"items"`
}

type siteLedgerTestID struct {
	Id int `json:"id"`
}

type siteLedgerTestError struct {
	Success bool   `json:"success"`
	Message string `json:"message"`
}

// newSiteLedgerTestRouter wires the production handlers behind RootAuth exactly
// like router/api-router.go; the full route table is covered by the router
// access-token scope test.
func newSiteLedgerTestRouter() *gin.Engine {
	gin.SetMode(gin.TestMode)
	router := gin.New()
	api := router.Group("/api")
	ledger := api.Group("/site-ledger", middleware.RootAuth())
	ledger.GET("/categories", GetSiteLedgerCategories)
	ledger.POST("/categories", CreateSiteLedgerCategory)
	ledger.PUT("/categories/:id", UpdateSiteLedgerCategory)
	ledger.DELETE("/categories/:id", DeleteSiteLedgerCategory)
	ledger.GET("/entries", GetSiteLedgerEntries)
	ledger.POST("/entries", CreateSiteLedgerEntry)
	ledger.PUT("/entries/:id", UpdateSiteLedgerEntry)
	ledger.DELETE("/entries/:id", DeleteSiteLedgerEntry)
	ledger.GET("/summary", GetSiteLedgerSummary)
	return router
}

// setupSiteLedgerDialectTest builds the ledger routes on an isolated database of
// the requested dialect (SQLite, MySQL or PostgreSQL). The full startup
// migration is exercised separately by TestSiteLedgerMigrationMatrix.
func setupSiteLedgerDialectTest(t *testing.T, name, dsn string) *gin.Engine {
	t.Helper()
	previousDB, previousLogDB := model.DB, model.LOG_DB
	previousMain, previousLog := common.MainDatabaseType(), common.LogDatabaseType()
	previousRedis := common.RedisEnabled
	previousSecret := common.SessionSecret
	previousMaster, previousSQLite := common.IsMasterNode, common.SQLitePath
	db, isolatedDSN := newAuditTestDatabase(t, name, dsn)
	dbType := common.DatabaseTypeSQLite
	switch name {
	case "mysql":
		dbType = common.DatabaseTypeMySQL
	case "postgres":
		dbType = common.DatabaseTypePostgreSQL
	}
	t.Setenv("LOG_SQL_DSN", "")
	if name == "sqlite" {
		common.SQLitePath = isolatedDSN
		t.Setenv("SQL_DSN", "local")
	} else {
		t.Setenv("SQL_DSN", isolatedDSN)
	}
	model.DB, model.LOG_DB = db, db
	common.SetDatabaseTypes(dbType, dbType)
	common.RedisEnabled = false
	common.SessionSecret = "site-ledger-test-secret"
	common.IsMasterNode = true
	require.NoError(t, db.AutoMigrate(
		&model.User{},
		&model.UserSession{},
		&model.AuditLog{},
		&model.SiteLedgerCategory{},
		&model.SiteLedgerEntry{},
	))
	t.Cleanup(func() {
		model.DB, model.LOG_DB = previousDB, previousLogDB
		common.SetDatabaseTypes(previousMain, previousLog)
		common.RedisEnabled = previousRedis
		common.SessionSecret = previousSecret
		common.IsMasterNode, common.SQLitePath = previousMaster, previousSQLite
		sqlDB, err := db.DB()
		if err == nil {
			_ = sqlDB.Close()
		}
	})
	return newSiteLedgerTestRouter()
}

func setupSiteLedgerRouterTest(t *testing.T) *gin.Engine {
	t.Helper()
	return setupSiteLedgerDialectTest(t, "sqlite", "")
}

func createSiteLedgerSessionUser(t *testing.T, username string, role int) (*model.User, string) {
	t.Helper()
	user := &model.User{
		Username:    username,
		Password:    "unused-password-hash",
		Role:        role,
		Status:      common.UserStatusEnabled,
		Group:       "default",
		AffCode:     username + "-aff",
		AuthVersion: 1,
	}
	require.NoError(t, model.DB.Create(user).Error)
	bundle, err := service.CreateLoginSession(user.Id, "password", "127.0.0.1", "site-ledger-test")
	require.NoError(t, err)
	return user, bundle.AccessToken
}

func siteLedgerRequest(router http.Handler, method, path, token, body string) *httptest.ResponseRecorder {
	request := httptest.NewRequest(method, path, strings.NewReader(body))
	if body != "" {
		request.Header.Set("Content-Type", "application/json")
	}
	if token != "" {
		request.Header.Set("Authorization", "Bearer "+token)
	}
	recorder := httptest.NewRecorder()
	router.ServeHTTP(recorder, request)
	return recorder
}

func decodeSiteLedgerData[T any](t *testing.T, recorder *httptest.ResponseRecorder) T {
	t.Helper()
	require.Equal(t, http.StatusOK, recorder.Code, recorder.Body.String())
	var envelope struct {
		Success bool   `json:"success"`
		Message string `json:"message"`
		Data    T      `json:"data"`
	}
	require.NoError(t, common.Unmarshal(recorder.Body.Bytes(), &envelope), recorder.Body.String())
	require.True(t, envelope.Success, envelope.Message)
	return envelope.Data
}

func assertSiteLedgerError(t *testing.T, recorder *httptest.ResponseRecorder, wantStatus int, wantMessage string) {
	t.Helper()
	assert.Equal(t, wantStatus, recorder.Code, recorder.Body.String())
	var response siteLedgerTestError
	require.NoError(t, common.Unmarshal(recorder.Body.Bytes(), &response), recorder.Body.String())
	assert.False(t, response.Success)
	assert.Equal(t, wantMessage, response.Message)
}

func createSiteLedgerCategoryForTest(t *testing.T, router http.Handler, token, body string) model.SiteLedgerCategory {
	t.Helper()
	return decodeSiteLedgerData[model.SiteLedgerCategory](t, siteLedgerRequest(router, http.MethodPost, "/api/site-ledger/categories", token, body))
}

func createSiteLedgerEntryForTest(t *testing.T, router http.Handler, token, body string) model.SiteLedgerEntryView {
	t.Helper()
	return decodeSiteLedgerData[model.SiteLedgerEntryView](t, siteLedgerRequest(router, http.MethodPost, "/api/site-ledger/entries", token, body))
}

func getSiteLedgerEntriesForTest(t *testing.T, router http.Handler, token, query string) siteLedgerTestPage {
	t.Helper()
	path := "/api/site-ledger/entries"
	if query != "" {
		path += "?" + query
	}
	return decodeSiteLedgerData[siteLedgerTestPage](t, siteLedgerRequest(router, http.MethodGet, path, token, ""))
}

func getSiteLedgerSummaryForTest(t *testing.T, router http.Handler, token, query string) model.SiteLedgerSummary {
	t.Helper()
	path := "/api/site-ledger/summary"
	if query != "" {
		path += "?" + query
	}
	return decodeSiteLedgerData[model.SiteLedgerSummary](t, siteLedgerRequest(router, http.MethodGet, path, token, ""))
}

func siteLedgerEntryIDs(page siteLedgerTestPage) []int {
	ids := make([]int, 0, len(page.Items))
	for i := range page.Items {
		ids = append(ids, page.Items[i].Id)
	}
	return ids
}

func TestSiteLedgerAuthorization(t *testing.T) {
	router := setupSiteLedgerRouterTest(t)
	_, commonToken := createSiteLedgerSessionUser(t, "ledger-common", common.RoleCommonUser)
	_, adminToken := createSiteLedgerSessionUser(t, "ledger-admin", common.RoleAdminUser)
	_, rootToken := createSiteLedgerSessionUser(t, "ledger-root", common.RoleRootUser)

	routes := []struct{ method, path, body string }{
		{http.MethodGet, "/api/site-ledger/categories", ""},
		{http.MethodPost, "/api/site-ledger/categories", `{"name":"anon"}`},
		{http.MethodPut, "/api/site-ledger/categories/1", `{"name":"anon"}`},
		{http.MethodDelete, "/api/site-ledger/categories/1", ""},
		{http.MethodGet, "/api/site-ledger/entries", ""},
		{http.MethodPost, "/api/site-ledger/entries", `{"category_id":1,"amount_cents":1,"occurred_at":1}`},
		{http.MethodPut, "/api/site-ledger/entries/1", `{"category_id":1,"amount_cents":1,"occurred_at":1}`},
		{http.MethodDelete, "/api/site-ledger/entries/1", ""},
		{http.MethodGet, "/api/site-ledger/summary", ""},
	}
	for _, route := range routes {
		t.Run(fmt.Sprintf("anonymous %s %s", route.method, route.path), func(t *testing.T) {
			recorder := siteLedgerRequest(router, route.method, route.path, "", route.body)
			assert.Equal(t, http.StatusUnauthorized, recorder.Code, recorder.Body.String())
		})
		t.Run(fmt.Sprintf("common user %s %s", route.method, route.path), func(t *testing.T) {
			recorder := siteLedgerRequest(router, route.method, route.path, commonToken, route.body)
			assert.Equal(t, http.StatusForbidden, recorder.Code, recorder.Body.String())
		})
		t.Run(fmt.Sprintf("admin role %s %s", route.method, route.path), func(t *testing.T) {
			recorder := siteLedgerRequest(router, route.method, route.path, adminToken, route.body)
			assert.Equal(t, http.StatusForbidden, recorder.Code, recorder.Body.String())
		})
	}

	// Rejected writes must not have created anything: the root sees an empty
	// category list and can create a category itself.
	categories := decodeSiteLedgerData[[]model.SiteLedgerCategory](t, siteLedgerRequest(router, http.MethodGet, "/api/site-ledger/categories", rootToken, ""))
	assert.Empty(t, categories)
	created := createSiteLedgerCategoryForTest(t, router, rootToken, `{"name":"Root Category","sort_order":1}`)
	assert.Equal(t, "Root Category", created.Name)
	assert.Equal(t, 1, created.SortOrder)
}

func TestSiteLedgerCategories(t *testing.T) {
	router := setupSiteLedgerRouterTest(t)
	_, rootToken := createSiteLedgerSessionUser(t, "ledger-root", common.RoleRootUser)
	root := func(method, path, body string) *httptest.ResponseRecorder {
		return siteLedgerRequest(router, method, path, rootToken, body)
	}

	categories := decodeSiteLedgerData[[]model.SiteLedgerCategory](t, root(http.MethodGet, "/api/site-ledger/categories", ""))
	assert.Empty(t, categories, "a fresh ledger has no categories")

	sales := createSiteLedgerCategoryForTest(t, router, rootToken, `{"name":"  Sales  ","sort_order":2}`)
	assert.Equal(t, "Sales", sales.Name)
	assert.Equal(t, 2, sales.SortOrder)
	assert.Greater(t, sales.CreatedAt, int64(0))
	assert.Equal(t, sales.CreatedAt, sales.UpdatedAt)

	costs := createSiteLedgerCategoryForTest(t, router, rootToken, `{"name":"Costs"}`)
	assert.Equal(t, 0, costs.SortOrder, "an omitted sort_order defaults to 0")

	other := createSiteLedgerCategoryForTest(t, router, rootToken, `{"name":"Other","sort_order":2}`)

	// Ordered by sort_order then id: Costs(0), Sales(2, lower id), Other(2).
	categories = decodeSiteLedgerData[[]model.SiteLedgerCategory](t, root(http.MethodGet, "/api/site-ledger/categories", ""))
	require.Len(t, categories, 3)
	assert.Equal(t, []int{costs.Id, sales.Id, other.Id}, []int{categories[0].Id, categories[1].Id, categories[2].Id})

	// Name validation and case-insensitive uniqueness across all dialects.
	assertSiteLedgerError(t, root(http.MethodPost, "/api/site-ledger/categories", `{"name":"   "}`), http.StatusBadRequest, "Category name is required")
	assertSiteLedgerError(t, root(http.MethodPost, "/api/site-ledger/categories", `{}`), http.StatusBadRequest, "Category name is required")
	assertSiteLedgerError(t, root(http.MethodPost, "/api/site-ledger/categories", `{"name":"`+strings.Repeat("a", model.SiteLedgerCategoryNameMaxLength+1)+`"}`), http.StatusBadRequest, "Category name must not exceed 100 characters")
	assertSiteLedgerError(t, root(http.MethodPost, "/api/site-ledger/categories", `{"name":`), http.StatusBadRequest, "Invalid request body")
	assertSiteLedgerError(t, root(http.MethodPost, "/api/site-ledger/categories", `{"name":"X","sort_order":"first"}`), http.StatusBadRequest, "Invalid request body")
	assertSiteLedgerError(t, root(http.MethodPost, "/api/site-ledger/categories", `{"name":"Sales"}`), http.StatusConflict, "Category name already exists")
	assertSiteLedgerError(t, root(http.MethodPost, "/api/site-ledger/categories", `{"name":"  sAlEs  "}`), http.StatusConflict, "Category name already exists")

	// The limit counts Unicode code points: 100 CJK characters fit varchar(100)
	// on MySQL and PostgreSQL and are accepted.
	longName := strings.Repeat("类", model.SiteLedgerCategoryNameMaxLength)
	wide := createSiteLedgerCategoryForTest(t, router, rootToken, `{"name":"`+longName+`","sort_order":3}`)
	assert.Equal(t, model.SiteLedgerCategoryNameMaxLength, utf8.RuneCountInString(wide.Name))
	assertSiteLedgerError(t, root(http.MethodPost, "/api/site-ledger/categories", `{"name":"`+longName+`类"}`), http.StatusBadRequest, "Category name must not exceed 100 characters")

	// PUT applies only the supplied fields and keeps updated_at stable on a no-op.
	updated := decodeSiteLedgerData[model.SiteLedgerCategory](t, root(http.MethodPut, fmt.Sprintf("/api/site-ledger/categories/%d", costs.Id), `{"name":"  Expenses  "}`))
	assert.Equal(t, "Expenses", updated.Name)
	assert.Equal(t, 0, updated.SortOrder, "an omitted sort_order keeps the stored value")
	assert.GreaterOrEqual(t, updated.UpdatedAt, costs.UpdatedAt)

	resorted := decodeSiteLedgerData[model.SiteLedgerCategory](t, root(http.MethodPut, fmt.Sprintf("/api/site-ledger/categories/%d", costs.Id), `{"sort_order":9}`))
	assert.Equal(t, "Expenses", resorted.Name, "an omitted name keeps the stored value")
	assert.Equal(t, 9, resorted.SortOrder)
	assert.GreaterOrEqual(t, resorted.UpdatedAt, updated.UpdatedAt)

	noop := decodeSiteLedgerData[model.SiteLedgerCategory](t, root(http.MethodPut, fmt.Sprintf("/api/site-ledger/categories/%d", costs.Id), `{}`))
	assert.Equal(t, "Expenses", noop.Name)
	assert.Equal(t, 9, noop.SortOrder)
	assert.Equal(t, resorted.UpdatedAt, noop.UpdatedAt, "an empty update must not bump updated_at")

	// Order after sort_order update: Sales(2, lower id), Other(2), wide(3), Expenses(9).
	categories = decodeSiteLedgerData[[]model.SiteLedgerCategory](t, root(http.MethodGet, "/api/site-ledger/categories", ""))
	require.Len(t, categories, 4)
	assert.Equal(t, []int{sales.Id, other.Id, wide.Id, costs.Id}, []int{categories[0].Id, categories[1].Id, categories[2].Id, categories[3].Id})

	// Update validation.
	assertSiteLedgerError(t, root(http.MethodPut, "/api/site-ledger/categories/abc", `{"name":"x"}`), http.StatusBadRequest, "Invalid category ID")
	assertSiteLedgerError(t, root(http.MethodPut, "/api/site-ledger/categories/0", `{"name":"x"}`), http.StatusBadRequest, "Invalid category ID")
	assertSiteLedgerError(t, root(http.MethodPut, "/api/site-ledger/categories/999999", `{"name":"x"}`), http.StatusNotFound, "Category not found")
	assertSiteLedgerError(t, root(http.MethodPut, fmt.Sprintf("/api/site-ledger/categories/%d", costs.Id), `{"name":"`), http.StatusBadRequest, "Invalid request body")
	assertSiteLedgerError(t, root(http.MethodPut, fmt.Sprintf("/api/site-ledger/categories/%d", costs.Id), `{"name":"   "}`), http.StatusBadRequest, "Category name is required")
	assertSiteLedgerError(t, root(http.MethodPut, fmt.Sprintf("/api/site-ledger/categories/%d", costs.Id), `{"name":"sales"}`), http.StatusConflict, "Category name already exists")

	// Delete: invalid/missing ids fail cleanly; an unreferenced row is removed.
	assertSiteLedgerError(t, root(http.MethodDelete, "/api/site-ledger/categories/abc", ""), http.StatusBadRequest, "Invalid category ID")
	assertSiteLedgerError(t, root(http.MethodDelete, "/api/site-ledger/categories/0", ""), http.StatusBadRequest, "Invalid category ID")
	assertSiteLedgerError(t, root(http.MethodDelete, "/api/site-ledger/categories/999999", ""), http.StatusNotFound, "Category not found")

	deleted := decodeSiteLedgerData[siteLedgerTestID](t, root(http.MethodDelete, fmt.Sprintf("/api/site-ledger/categories/%d", wide.Id), ""))
	assert.Equal(t, wide.Id, deleted.Id)
	assertSiteLedgerError(t, root(http.MethodDelete, fmt.Sprintf("/api/site-ledger/categories/%d", wide.Id), ""), http.StatusNotFound, "Category not found")
	categories = decodeSiteLedgerData[[]model.SiteLedgerCategory](t, root(http.MethodGet, "/api/site-ledger/categories", ""))
	assert.Len(t, categories, 3)
}

func TestSiteLedgerEntriesAndSummary(t *testing.T) {
	router := setupSiteLedgerRouterTest(t)
	operator, rootToken := createSiteLedgerSessionUser(t, "ledger-root", common.RoleRootUser)
	root := func(method, path, body string) *httptest.ResponseRecorder {
		return siteLedgerRequest(router, method, path, rootToken, body)
	}

	costs := createSiteLedgerCategoryForTest(t, router, rootToken, `{"name":"Costs"}`)
	refunds := createSiteLedgerCategoryForTest(t, router, rootToken, `{"name":"Refunds","sort_order":1}`)
	sales := createSiteLedgerCategoryForTest(t, router, rootToken, `{"name":"Sales","sort_order":2}`)
	other := createSiteLedgerCategoryForTest(t, router, rootToken, `{"name":"Other","sort_order":2}`)

	// Input validation before the main fixtures are inserted.
	assertSiteLedgerError(t, root(http.MethodPost, "/api/site-ledger/entries", `{"category_id":`+fmt.Sprint(sales.Id)+`,"amount_cents":0,"occurred_at":1700000000}`), http.StatusBadRequest, "Amount must not be zero")
	assertSiteLedgerError(t, root(http.MethodPost, "/api/site-ledger/entries", `{"category_id":`+fmt.Sprint(sales.Id)+`,"occurred_at":1700000000}`), http.StatusBadRequest, "Amount must not be zero")
	assertSiteLedgerError(t, root(http.MethodPost, "/api/site-ledger/entries", `{"category_id":`+fmt.Sprint(sales.Id)+`,"amount_cents":1000000000001,"occurred_at":1700000000}`), http.StatusBadRequest, "Amount must be between -1000000000000 and 1000000000000 cents")
	assertSiteLedgerError(t, root(http.MethodPost, "/api/site-ledger/entries", `{"category_id":`+fmt.Sprint(sales.Id)+`,"amount_cents":-1000000000001,"occurred_at":1700000000}`), http.StatusBadRequest, "Amount must be between -1000000000000 and 1000000000000 cents")
	assertSiteLedgerError(t, root(http.MethodPost, "/api/site-ledger/entries", `{"category_id":`+fmt.Sprint(sales.Id)+`,"amount_cents":100}`), http.StatusBadRequest, "occurred_at must be a positive Unix timestamp in seconds")
	assertSiteLedgerError(t, root(http.MethodPost, "/api/site-ledger/entries", `{"category_id":`+fmt.Sprint(sales.Id)+`,"amount_cents":100,"occurred_at":0}`), http.StatusBadRequest, "occurred_at must be a positive Unix timestamp in seconds")
	assertSiteLedgerError(t, root(http.MethodPost, "/api/site-ledger/entries", `{"category_id":`+fmt.Sprint(sales.Id)+`,"amount_cents":100,"occurred_at":-5}`), http.StatusBadRequest, "occurred_at must be a positive Unix timestamp in seconds")
	assertSiteLedgerError(t, root(http.MethodPost, "/api/site-ledger/entries", `{"category_id":0,"amount_cents":100,"occurred_at":1700000000}`), http.StatusBadRequest, "Invalid category ID")
	assertSiteLedgerError(t, root(http.MethodPost, "/api/site-ledger/entries", `{"amount_cents":100,"occurred_at":1700000000}`), http.StatusBadRequest, "Invalid category ID")
	assertSiteLedgerError(t, root(http.MethodPost, "/api/site-ledger/entries", `{"category_id":999999,"amount_cents":100,"occurred_at":1700000000}`), http.StatusNotFound, "Category not found")
	assertSiteLedgerError(t, root(http.MethodPost, "/api/site-ledger/entries", `{"category_id":`+fmt.Sprint(sales.Id)+`,"amount_cents":100,"occurred_at":1700000000,"note":"`+strings.Repeat("注", model.SiteLedgerNoteMaxLength+1)+`"}`), http.StatusBadRequest, "Note must not exceed 500 characters")
	assertSiteLedgerError(t, root(http.MethodPost, "/api/site-ledger/entries", `{"category_id":`+fmt.Sprint(sales.Id)+`,"amount_cents":"100"`), http.StatusBadRequest, "Invalid request body")
	assertSiteLedgerError(t, root(http.MethodPost, "/api/site-ledger/entries", `{`), http.StatusBadRequest, "Invalid request body")

	// Boundary amounts are accepted exactly (no float rounding) and a 500-rune
	// note is accepted; the temporary rows are removed before summary checks.
	boundaryNote := strings.Repeat("账", model.SiteLedgerNoteMaxLength)
	positiveBoundary := createSiteLedgerEntryForTest(t, router, rootToken, fmt.Sprintf(`{"category_id":%d,"amount_cents":%d,"occurred_at":1700000001,"note":"%s"}`, other.Id, model.SiteLedgerMaxAbsAmountCents, boundaryNote))
	assert.Equal(t, model.SiteLedgerMaxAbsAmountCents, positiveBoundary.AmountCents)
	assert.Equal(t, boundaryNote, positiveBoundary.Note)
	negativeBoundary := createSiteLedgerEntryForTest(t, router, rootToken, fmt.Sprintf(`{"category_id":%d,"amount_cents":%d,"occurred_at":1700000002}`, other.Id, -model.SiteLedgerMaxAbsAmountCents))
	assert.Equal(t, -model.SiteLedgerMaxAbsAmountCents, negativeBoundary.AmountCents)
	assert.Equal(t, "", negativeBoundary.Note)
	for _, entryID := range []int{positiveBoundary.Id, negativeBoundary.Id} {
		deleted := decodeSiteLedgerData[siteLedgerTestID](t, root(http.MethodDelete, fmt.Sprintf("/api/site-ledger/entries/%d", entryID), ""))
		assert.Equal(t, entryID, deleted.Id)
	}

	// Main fixtures. The note of e1 has surrounding spaces; created_by is
	// always taken from the authenticated operator.
	e1 := createSiteLedgerEntryForTest(t, router, rootToken, fmt.Sprintf(`{"category_id":%d,"amount_cents":999999999999,"occurred_at":1700000100,"note":"  Q4 sales  ","created_by":999999}`, sales.Id))
	assert.Equal(t, "Q4 sales", e1.Note)
	assert.Equal(t, "Sales", e1.CategoryName)
	assert.Equal(t, operator.Id, e1.CreatedBy, "created_by must come from the session, not the body")
	assert.Greater(t, e1.CreatedAt, int64(0))
	assert.Equal(t, e1.CreatedAt, e1.UpdatedAt)

	e2 := createSiteLedgerEntryForTest(t, router, rootToken, fmt.Sprintf(`{"category_id":%d,"amount_cents":-123456789012,"occurred_at":1700000200,"note":"100%% refund"}`, costs.Id))
	e3 := createSiteLedgerEntryForTest(t, router, rootToken, fmt.Sprintf(`{"category_id":%d,"amount_cents":1,"occurred_at":1700000200,"note":"100x sales"}`, sales.Id))
	e4 := createSiteLedgerEntryForTest(t, router, rootToken, fmt.Sprintf(`{"category_id":%d,"amount_cents":-5000,"occurred_at":1700000300,"note":"hosting"}`, costs.Id))
	e5 := createSiteLedgerEntryForTest(t, router, rootToken, fmt.Sprintf(`{"category_id":%d,"amount_cents":200,"occurred_at":1700000050,"note":"misc"}`, sales.Id))
	e6 := createSiteLedgerEntryForTest(t, router, rootToken, fmt.Sprintf(`{"category_id":%d,"amount_cents":-100,"occurred_at":1700000005,"note":"line_item wow!"}`, refunds.Id))

	// Ordering is occurred_at DESC, id DESC (e3 has the same occurred_at as e2
	// but a higher id, so it comes first).
	all := getSiteLedgerEntriesForTest(t, router, rootToken, "")
	assert.Equal(t, 1, all.Page)
	assert.Equal(t, common.ItemsPerPage, all.PageSize)
	assert.Equal(t, 6, all.Total)
	assert.Equal(t, []int{e4.Id, e3.Id, e2.Id, e1.Id, e5.Id, e6.Id}, siteLedgerEntryIDs(all))
	assert.Equal(t, "Costs", all.Items[0].CategoryName)
	assert.Equal(t, int64(-5000), all.Items[0].AmountCents)

	// Pagination: p and page are both accepted; page_size is capped at 100.
	page1 := getSiteLedgerEntriesForTest(t, router, rootToken, "p=1&page_size=2")
	assert.Equal(t, 1, page1.Page)
	assert.Equal(t, 2, page1.PageSize)
	assert.Equal(t, 6, page1.Total)
	assert.Equal(t, []int{e4.Id, e3.Id}, siteLedgerEntryIDs(page1))

	page2 := getSiteLedgerEntriesForTest(t, router, rootToken, "page=2&page_size=2")
	assert.Equal(t, 2, page2.Page)
	assert.Equal(t, 6, page2.Total)
	assert.Equal(t, []int{e2.Id, e1.Id}, siteLedgerEntryIDs(page2))

	page3 := getSiteLedgerEntriesForTest(t, router, rootToken, "p=3&page_size=2")
	assert.Equal(t, []int{e5.Id, e6.Id}, siteLedgerEntryIDs(page3))
	page4 := getSiteLedgerEntriesForTest(t, router, rootToken, "p=4&page_size=2")
	assert.Equal(t, 6, page4.Total)
	assert.Empty(t, page4.Items)

	capped := getSiteLedgerEntriesForTest(t, router, rootToken, "page_size=1000")
	assert.Equal(t, 100, capped.PageSize, "page_size is capped at 100")
	assert.Equal(t, 6, capped.Total)

	// Negative page/page_size values fall back to the first page and the
	// default page size instead of reaching the query with a negative offset.
	negative := getSiteLedgerEntriesForTest(t, router, rootToken, "p=-5&page_size=-1")
	assert.Equal(t, 1, negative.Page)
	assert.Equal(t, common.ItemsPerPage, negative.PageSize)
	assert.Equal(t, 6, negative.Total)
	assert.Equal(t, []int{e4.Id, e3.Id, e2.Id, e1.Id, e5.Id, e6.Id}, siteLedgerEntryIDs(negative))

	// Keyword matches note or category name, case-insensitively. e5 is only
	// matched through its category name "Sales".
	salesKeyword := getSiteLedgerEntriesForTest(t, router, rootToken, "keyword=sales")
	assert.Equal(t, 3, salesKeyword.Total)
	assert.Equal(t, []int{e3.Id, e1.Id, e5.Id}, siteLedgerEntryIDs(salesKeyword))

	// LIKE metacharacters and the ESCAPE character are treated literally.
	percentKeyword := getSiteLedgerEntriesForTest(t, router, rootToken, "keyword=100%25")
	assert.Equal(t, []int{e2.Id}, siteLedgerEntryIDs(percentKeyword))
	underscoreKeyword := getSiteLedgerEntriesForTest(t, router, rootToken, "keyword=_")
	assert.Equal(t, []int{e6.Id}, siteLedgerEntryIDs(underscoreKeyword))
	bangKeyword := getSiteLedgerEntriesForTest(t, router, rootToken, "keyword=!")
	assert.Equal(t, []int{e6.Id}, siteLedgerEntryIDs(bangKeyword))
	caseKeyword := getSiteLedgerEntriesForTest(t, router, rootToken, "keyword=WOW!")
	assert.Equal(t, []int{e6.Id}, siteLedgerEntryIDs(caseKeyword))
	emptyKeyword := getSiteLedgerEntriesForTest(t, router, rootToken, "keyword=nothing-matches")
	assert.Zero(t, emptyKeyword.Total)
	assert.Empty(t, emptyKeyword.Items)

	// from/to are inclusive Unix-second bounds.
	sameSecond := getSiteLedgerEntriesForTest(t, router, rootToken, "from=1700000200&to=1700000200")
	assert.Equal(t, 2, sameSecond.Total)
	assert.Equal(t, []int{e3.Id, e2.Id}, siteLedgerEntryIDs(sameSecond))
	fromOnly := getSiteLedgerEntriesForTest(t, router, rootToken, "from=1700000200")
	assert.Equal(t, []int{e4.Id, e3.Id, e2.Id}, siteLedgerEntryIDs(fromOnly))
	toOnly := getSiteLedgerEntriesForTest(t, router, rootToken, "to=1700000050")
	assert.Equal(t, []int{e5.Id, e6.Id}, siteLedgerEntryIDs(toOnly))
	combined := getSiteLedgerEntriesForTest(t, router, rootToken, fmt.Sprintf("category_id=%d&keyword=100%%25&from=1700000200&to=1700000200", costs.Id))
	assert.Equal(t, []int{e2.Id}, siteLedgerEntryIDs(combined))

	// Invalid filter values fail with explicit messages.
	assertSiteLedgerError(t, root(http.MethodGet, "/api/site-ledger/entries?category_id=0", ""), http.StatusBadRequest, "Invalid category ID")
	assertSiteLedgerError(t, root(http.MethodGet, "/api/site-ledger/entries?category_id=abc", ""), http.StatusBadRequest, "Invalid category ID")
	assertSiteLedgerError(t, root(http.MethodGet, "/api/site-ledger/entries?from=abc", ""), http.StatusBadRequest, "Invalid from timestamp")
	assertSiteLedgerError(t, root(http.MethodGet, "/api/site-ledger/entries?from=-1", ""), http.StatusBadRequest, "Invalid from timestamp")
	assertSiteLedgerError(t, root(http.MethodGet, "/api/site-ledger/entries?to=abc", ""), http.StatusBadRequest, "Invalid to timestamp")
	assertSiteLedgerError(t, root(http.MethodGet, "/api/site-ledger/entries?to=-1", ""), http.StatusBadRequest, "Invalid to timestamp")
	assertSiteLedgerError(t, root(http.MethodGet, "/api/site-ledger/entries?from=1700000300&to=1700000200", ""), http.StatusBadRequest, "Invalid time range")

	// Summary over all entries: income and expense are non-negative magnitudes.
	overall := getSiteLedgerSummaryForTest(t, router, rootToken, "")
	assert.Equal(t, model.SiteLedgerSummary{
		TotalCount:        6,
		TotalIncomeCents:  1_000_000_000_200,
		TotalExpenseCents: 123_456_794_112,
		NetCents:          876_543_206_088,
	}, overall)
	assert.Equal(t, overall.TotalIncomeCents-overall.TotalExpenseCents, overall.NetCents)

	// Summary respects the same filters as the list.
	assert.Equal(t, model.SiteLedgerSummary{
		TotalCount:       3,
		TotalIncomeCents: 1_000_000_000_200,
		NetCents:         1_000_000_000_200,
	}, getSiteLedgerSummaryForTest(t, router, rootToken, fmt.Sprintf("category_id=%d", sales.Id)))
	assert.Equal(t, model.SiteLedgerSummary{
		TotalCount:        2,
		TotalIncomeCents:  1,
		TotalExpenseCents: 123_456_789_012,
		NetCents:          -123_456_789_011,
	}, getSiteLedgerSummaryForTest(t, router, rootToken, "from=1700000200&to=1700000200"))
	assert.Equal(t, model.SiteLedgerSummary{
		TotalCount:        1,
		TotalExpenseCents: 100,
		NetCents:          -100,
	}, getSiteLedgerSummaryForTest(t, router, rootToken, "keyword=line_item"))
	assert.Equal(t, model.SiteLedgerSummary{
		TotalCount:        1,
		TotalExpenseCents: 123_456_789_012,
		NetCents:          -123_456_789_012,
	}, getSiteLedgerSummaryForTest(t, router, rootToken, fmt.Sprintf("category_id=%d&keyword=100%%25&from=1700000200&to=1700000200", costs.Id)))
	assert.Equal(t, model.SiteLedgerSummary{}, getSiteLedgerSummaryForTest(t, router, rootToken, "from=1800000000"))
	assertSiteLedgerError(t, root(http.MethodGet, "/api/site-ledger/summary?from=abc", ""), http.StatusBadRequest, "Invalid from timestamp")

	// PUT replaces every editable field. An omitted note clears the stored one
	// and created_by is preserved.
	assertSiteLedgerError(t, root(http.MethodPut, "/api/site-ledger/entries/abc", `{}`), http.StatusBadRequest, "Invalid entry ID")
	assertSiteLedgerError(t, root(http.MethodPut, "/api/site-ledger/entries/0", `{}`), http.StatusBadRequest, "Invalid entry ID")
	assertSiteLedgerError(t, root(http.MethodPut, fmt.Sprintf("/api/site-ledger/entries/%d", e5.Id), `{`), http.StatusBadRequest, "Invalid request body")
	assertSiteLedgerError(t, root(http.MethodPut, fmt.Sprintf("/api/site-ledger/entries/%d", e5.Id), fmt.Sprintf(`{"category_id":%d,"amount_cents":0,"occurred_at":1700000400}`, costs.Id)), http.StatusBadRequest, "Amount must not be zero")
	assertSiteLedgerError(t, root(http.MethodPut, fmt.Sprintf("/api/site-ledger/entries/%d", e5.Id), `{"category_id":0,"amount_cents":-200,"occurred_at":1700000400}`), http.StatusBadRequest, "Invalid category ID")
	assertSiteLedgerError(t, root(http.MethodPut, fmt.Sprintf("/api/site-ledger/entries/%d", e5.Id), fmt.Sprintf(`{"category_id":%d,"amount_cents":-200}`, costs.Id)), http.StatusBadRequest, "occurred_at must be a positive Unix timestamp in seconds")
	assertSiteLedgerError(t, root(http.MethodPut, fmt.Sprintf("/api/site-ledger/entries/%d", e5.Id), `{"category_id":999999,"amount_cents":-200,"occurred_at":1700000400}`), http.StatusNotFound, "Category not found")
	assertSiteLedgerError(t, root(http.MethodPut, "/api/site-ledger/entries/999999", fmt.Sprintf(`{"category_id":%d,"amount_cents":-200,"occurred_at":1700000400}`, costs.Id)), http.StatusNotFound, "Entry not found")
	assertSiteLedgerError(t, root(http.MethodPut, fmt.Sprintf("/api/site-ledger/entries/%d", e5.Id), fmt.Sprintf(`{"category_id":%d,"amount_cents":-200,"occurred_at":1700000400,"note":"%s"}`, costs.Id, strings.Repeat("注", model.SiteLedgerNoteMaxLength+1))), http.StatusBadRequest, "Note must not exceed 500 characters")

	updated := decodeSiteLedgerData[model.SiteLedgerEntryView](t, root(http.MethodPut, fmt.Sprintf("/api/site-ledger/entries/%d", e5.Id), fmt.Sprintf(`{"category_id":%d,"amount_cents":-200,"occurred_at":1700000400}`, costs.Id)))
	assert.Equal(t, e5.Id, updated.Id)
	assert.Equal(t, costs.Id, updated.CategoryId)
	assert.Equal(t, "Costs", updated.CategoryName)
	assert.Equal(t, int64(-200), updated.AmountCents)
	assert.Equal(t, int64(1700000400), updated.OccurredAt)
	assert.Equal(t, "", updated.Note)
	assert.Equal(t, operator.Id, updated.CreatedBy)
	assert.Equal(t, e5.CreatedAt, updated.CreatedAt)
	assert.GreaterOrEqual(t, updated.UpdatedAt, e5.UpdatedAt)
	assert.Equal(t, e5.Id, getSiteLedgerEntriesForTest(t, router, rootToken, "").Items[0].Id, "the updated entry now sorts first")

	// Delete entry, then confirm it is gone and a second delete is 404.
	assertSiteLedgerError(t, root(http.MethodDelete, "/api/site-ledger/entries/abc", ""), http.StatusBadRequest, "Invalid entry ID")
	assertSiteLedgerError(t, root(http.MethodDelete, "/api/site-ledger/entries/0", ""), http.StatusBadRequest, "Invalid entry ID")
	assertSiteLedgerError(t, root(http.MethodDelete, "/api/site-ledger/entries/999999", ""), http.StatusNotFound, "Entry not found")
	deleted := decodeSiteLedgerData[siteLedgerTestID](t, root(http.MethodDelete, fmt.Sprintf("/api/site-ledger/entries/%d", e5.Id), ""))
	assert.Equal(t, e5.Id, deleted.Id)
	assertSiteLedgerError(t, root(http.MethodDelete, fmt.Sprintf("/api/site-ledger/entries/%d", e5.Id), ""), http.StatusNotFound, "Entry not found")
	assertSiteLedgerError(t, root(http.MethodPut, fmt.Sprintf("/api/site-ledger/entries/%d", e5.Id), fmt.Sprintf(`{"category_id":%d,"amount_cents":-200,"occurred_at":1700000400}`, costs.Id)), http.StatusNotFound, "Entry not found")
	assert.Equal(t, 5, getSiteLedgerEntriesForTest(t, router, rootToken, "").Total)

	// A category with entries cannot be deleted; after its last entry moves
	// away it can be removed.
	assertSiteLedgerError(t, root(http.MethodDelete, fmt.Sprintf("/api/site-ledger/categories/%d", sales.Id), ""), http.StatusConflict, "Category is in use by ledger entries")
	for _, entry := range []struct {
		id       int
		amount   int64
		occurred int64
		note     string
	}{
		{e1.Id, 999999999999, 1700000100, "Q4 sales"},
		{e3.Id, 1, 1700000200, "100x sales"},
	} {
		moved := decodeSiteLedgerData[model.SiteLedgerEntryView](t, root(http.MethodPut, fmt.Sprintf("/api/site-ledger/entries/%d", entry.id), fmt.Sprintf(`{"category_id":%d,"amount_cents":%d,"occurred_at":%d,"note":%q}`, costs.Id, entry.amount, entry.occurred, entry.note)))
		assert.Equal(t, costs.Id, moved.CategoryId)
		assert.Equal(t, "Costs", moved.CategoryName)
		assert.Equal(t, entry.note, moved.Note)
	}
	deletedCategory := decodeSiteLedgerData[siteLedgerTestID](t, root(http.MethodDelete, fmt.Sprintf("/api/site-ledger/categories/%d", sales.Id), ""))
	assert.Equal(t, sales.Id, deletedCategory.Id)
	assertSiteLedgerError(t, root(http.MethodDelete, fmt.Sprintf("/api/site-ledger/categories/%d", sales.Id), ""), http.StatusNotFound, "Category not found")

	// The remaining entries are untouched in the final ordering, and the
	// summary reflects both the delete and the category moves.
	finalPage := getSiteLedgerEntriesForTest(t, router, rootToken, "")
	assert.Equal(t, []int{e4.Id, e3.Id, e2.Id, e1.Id, e6.Id}, siteLedgerEntryIDs(finalPage))
	assert.Equal(t, model.SiteLedgerSummary{
		TotalCount:        5,
		TotalIncomeCents:  1_000_000_000_000,
		TotalExpenseCents: 123_456_794_112,
		NetCents:          876_543_205_888,
	}, getSiteLedgerSummaryForTest(t, router, rootToken, ""))
}

type siteLedgerTestDialect struct {
	name, env string
	typ       common.DatabaseType
}

func siteLedgerTestDialects() []siteLedgerTestDialect {
	return []siteLedgerTestDialect{
		{"sqlite", "", common.DatabaseTypeSQLite},
		{"mysql", "TEST_MYSQL_DSN", common.DatabaseTypeMySQL},
		{"postgres", "TEST_POSTGRES_DSN", common.DatabaseTypePostgreSQL},
	}
}

func verifySiteLedgerSchema(t *testing.T, db *gorm.DB, dialect string) {
	t.Helper()
	require.True(t, db.Migrator().HasTable(&model.SiteLedgerCategory{}), dialect+": site_ledger_categories table missing")
	require.True(t, db.Migrator().HasTable(&model.SiteLedgerEntry{}), dialect+": site_ledger_entries table missing")
	require.True(t, db.Migrator().HasIndex(&model.SiteLedgerCategory{}, "idx_site_ledger_categories_name"), dialect+": unique category name index missing")
	require.True(t, db.Migrator().HasIndex(&model.SiteLedgerEntry{}, "idx_site_ledger_entries_category_id"), dialect+": category_id index missing")
	require.True(t, db.Migrator().HasIndex(&model.SiteLedgerEntry{}, "idx_site_ledger_entries_occurred_at"), dialect+": occurred_at index missing")

	categoryColumns, err := db.Migrator().ColumnTypes(&model.SiteLedgerCategory{})
	require.NoError(t, err)
	categorySeen := map[string]bool{}
	for _, column := range categoryColumns {
		name := strings.ToLower(column.Name())
		switch name {
		case "name":
			categorySeen[name] = true
			nullable, ok := column.Nullable()
			require.True(t, ok, dialect+": cannot inspect site_ledger_categories.name nullability")
			assert.False(t, nullable, dialect+": site_ledger_categories.name must be NOT NULL")
			_, hasDefault := column.DefaultValue()
			assert.False(t, hasDefault, dialect+": name must not carry a database default")
			assert.Contains(t, strings.ToLower(column.DatabaseTypeName()), "varchar", dialect)
		case "sort_order":
			categorySeen[name] = true
			nullable, ok := column.Nullable()
			require.True(t, ok, dialect+": cannot inspect site_ledger_categories.sort_order nullability")
			assert.False(t, nullable, dialect+": sort_order must be NOT NULL")
			df, hasDefault := column.DefaultValue()
			assert.True(t, hasDefault, dialect+": sort_order must carry an explicit default")
			if hasDefault {
				assert.Equal(t, "0", strings.TrimSpace(df), dialect+": sort_order default must be 0")
			}
		case "created_at", "updated_at":
			categorySeen[name] = true
			nullable, ok := column.Nullable()
			require.True(t, ok, dialect+": cannot inspect site_ledger_categories."+name+" nullability")
			assert.False(t, nullable, dialect+": site_ledger_categories."+name+" must be NOT NULL")
		}
	}
	for _, name := range []string{"name", "sort_order", "created_at", "updated_at"} {
		assert.True(t, categorySeen[name], dialect+": missing site_ledger_categories."+name)
	}

	entryColumns, err := db.Migrator().ColumnTypes(&model.SiteLedgerEntry{})
	require.NoError(t, err)
	entrySeen := map[string]bool{}
	for _, column := range entryColumns {
		name := strings.ToLower(column.Name())
		switch name {
		case "category_id", "amount_cents", "occurred_at", "note", "created_by", "created_at", "updated_at":
			entrySeen[name] = true
			nullable, ok := column.Nullable()
			require.True(t, ok, dialect+": cannot inspect site_ledger_entries."+name+" nullability")
			assert.False(t, nullable, dialect+": site_ledger_entries."+name+" must be NOT NULL")
			_, hasDefault := column.DefaultValue()
			assert.False(t, hasDefault, dialect+": site_ledger_entries."+name+" must not carry a database default")
		}
	}
	for _, name := range []string{"category_id", "amount_cents", "occurred_at", "note", "created_by", "created_at", "updated_at"} {
		assert.True(t, entrySeen[name], dialect+": missing site_ledger_entries."+name)
	}
	for _, column := range entryColumns {
		switch strings.ToLower(column.Name()) {
		case "amount_cents", "occurred_at":
			typeName := strings.ToLower(column.DatabaseTypeName())
			if dialect == "sqlite" {
				// SQLite's 64-bit integer affinity is reported as INTEGER;
				// there is no separate BIGINT type name.
				assert.True(t, typeName == "integer" || strings.Contains(typeName, "bigint"), dialect+": "+column.Name()+" must be a 64-bit integer, got "+typeName)
			} else if dialect == "postgres" {
				// PostgreSQL reports BIGINT as its internal name int8.
				assert.True(t, typeName == "bigint" || typeName == "int8", dialect+": "+column.Name()+" must be a 64-bit integer, got "+typeName)
			} else {
				assert.Contains(t, typeName, "bigint", dialect+": "+column.Name()+" must be a 64-bit integer")
			}
		case "note":
			typeName := strings.ToLower(column.DatabaseTypeName())
			assert.True(t, strings.Contains(typeName, "varchar") || strings.Contains(typeName, "text"), dialect+": note must be a string column, got "+typeName)
		}
	}
}

// TestSiteLedgerMigrationMatrix runs the real startup migration (InitDB)
// against SQLite, MySQL and PostgreSQL, both on a fresh database and on a
// representative released schema with existing data. Set TEST_MYSQL_DSN /
// TEST_POSTGRES_DSN to run the external dialects.
func TestSiteLedgerMigrationMatrix(t *testing.T) {
	previousDB, previousLogDB := model.DB, model.LOG_DB
	previousMain, previousLog := common.MainDatabaseType(), common.LogDatabaseType()
	previousRedis := common.RedisEnabled
	previousMaster, previousSQLite := common.IsMasterNode, common.SQLitePath
	common.IsMasterNode = true
	common.RedisEnabled = false
	t.Cleanup(func() {
		common.IsMasterNode, common.SQLitePath = previousMaster, previousSQLite
		model.DB, model.LOG_DB = previousDB, previousLogDB
		common.SetDatabaseTypes(previousMain, previousLog)
		common.RedisEnabled = previousRedis
	})

	for _, dialect := range siteLedgerTestDialects() {
		t.Run(dialect.name, func(t *testing.T) {
			dsn := os.Getenv(dialect.env)
			if dialect.env != "" && dsn == "" {
				t.Skip("set " + dialect.env + " to run the " + dialect.name + " migration matrix")
			}
			for _, upgrade := range []bool{false, true} {
				t.Run(fmt.Sprintf("upgrade=%v", upgrade), func(t *testing.T) {
					db, isolatedDSN := newAuditTestDatabase(t, dialect.name, dsn)
					t.Setenv("LOG_SQL_DSN", "")
					if dialect.name == "sqlite" {
						common.SQLitePath = isolatedDSN
						t.Setenv("SQL_DSN", "local")
					} else {
						t.Setenv("SQL_DSN", isolatedDSN)
					}
					model.DB, model.LOG_DB = db, db
					common.SetDatabaseTypes(dialect.typ, dialect.typ)

					versionQuery := "SELECT version()"
					if dialect.name == "sqlite" {
						versionQuery = "SELECT sqlite_version()"
					}
					var version string
					require.NoError(t, db.Raw(versionQuery).Scan(&version).Error)
					t.Logf("%s version: %s", dialect.name, version)

					userQuota := 1234
					operatorID := 1
					if upgrade {
						// Representative pre-upgrade database: the released users
						// table with a row that must survive the new migration.
						require.NoError(t, db.AutoMigrate(&releasedAuditUser{}))
						released := &releasedAuditUser{
							Username: "released-owner", Password: "placeholder", AffCode: "released-aff", Quota: userQuota, AuthVersion: 1,
						}
						require.NoError(t, db.Create(released).Error)
						operatorID = released.Id
					}

					// First startup: fresh install or upgrade creates the ledger
					// tables and indexes.
					require.NoError(t, model.InitDB())
					verifySiteLedgerSchema(t, model.DB, dialect.name)

					if !upgrade {
						operator := &model.User{
							Username: "ledger-operator", Password: "placeholder", Role: common.RoleRootUser,
							Status: common.UserStatusEnabled, Group: "default", AffCode: "ledger-operator-aff", AuthVersion: 1,
						}
						require.NoError(t, model.DB.Create(operator).Error)
						operatorID = operator.Id
					}

					category, err := model.CreateSiteLedgerCategory("Migration Revenue", 2)
					require.NoError(t, err)
					_, err = model.CreateSiteLedgerCategory("Migration Costs", 0)
					require.NoError(t, err)
					_, err = model.CreateSiteLedgerCategory("Migration Revenue", 0)
					require.ErrorIs(t, err, model.ErrSiteLedgerCategoryNameExists)
					_, err = model.CreateSiteLedgerCategory("migration revenue", 0)
					require.ErrorIs(t, err, model.ErrSiteLedgerCategoryNameExists, "case-insensitive uniqueness must hold on every dialect")

					first, err := model.CreateSiteLedgerEntry(category.Id, 999999999999, 1700000100, "100% seed", operatorID)
					require.NoError(t, err)
					assert.Equal(t, "Migration Revenue", first.CategoryName)
					assert.Equal(t, operatorID, first.CreatedBy)
					_, err = model.CreateSiteLedgerEntry(category.Id, 5, 1700000200, "plain seed", operatorID)
					require.NoError(t, err)

					// Second startup: migration must be idempotent and keep data,
					// indexes and the unique constraint intact.
					firstDB := model.DB
					firstSQL, err := firstDB.DB()
					require.NoError(t, err)
					require.NoError(t, firstSQL.Close())
					require.NoError(t, model.InitDB())
					verifySiteLedgerSchema(t, model.DB, dialect.name)

					categories, err := model.ListSiteLedgerCategories()
					require.NoError(t, err)
					require.Len(t, categories, 2)
					assert.Equal(t, []string{"Migration Costs", "Migration Revenue"}, []string{categories[0].Name, categories[1].Name})

					var storedCategory model.SiteLedgerCategory
					require.NoError(t, model.DB.First(&storedCategory, category.Id).Error)
					assert.Equal(t, "Migration Revenue", storedCategory.Name)
					assert.Equal(t, 2, storedCategory.SortOrder)

					// The unique index still rejects a direct duplicate insert
					// after re-migration.
					duplicate := &model.SiteLedgerCategory{Name: "Migration Revenue", SortOrder: 0, CreatedAt: 1, UpdatedAt: 1}
					require.Error(t, model.DB.Create(duplicate).Error, "unique category name must survive re-migration")

					entries, total, err := model.ListSiteLedgerEntries(model.SiteLedgerEntryFilter{}, &common.PageInfo{Page: 1, PageSize: 10})
					require.NoError(t, err)
					assert.EqualValues(t, 2, total)
					require.Len(t, entries, 2)
					assert.Equal(t, first.Id, entries[1].Id)
					assert.Equal(t, int64(999999999999), entries[1].AmountCents)
					assert.Equal(t, "Migration Revenue", entries[1].CategoryName)
					assert.Equal(t, "plain seed", entries[0].Note)

					// Prepared statements on MySQL/PostgreSQL still run the shared
					// keyword filter (LIKE ... ESCAPE '!') after migration.
					rows, total, err := model.ListSiteLedgerEntries(model.SiteLedgerEntryFilter{Keyword: "100%"}, &common.PageInfo{Page: 1, PageSize: 10})
					require.NoError(t, err)
					assert.EqualValues(t, 1, total)
					require.Len(t, rows, 1)
					assert.Equal(t, first.Id, rows[0].Id)

					summary, err := model.GetSiteLedgerSummary(model.SiteLedgerEntryFilter{})
					require.NoError(t, err)
					assert.Equal(t, model.SiteLedgerSummary{
						TotalCount:       2,
						TotalIncomeCents: 1_000_000_000_004,
						NetCents:         1_000_000_000_004,
					}, *summary)

					// Editing and deleting after the restart still work, and a
					// referenced category cannot be removed.
					updated, err := model.UpdateSiteLedgerEntry(first.Id, category.Id, -7, 1700000300, "moved")
					require.NoError(t, err)
					assert.Equal(t, int64(-7), updated.AmountCents)
					assert.Equal(t, "moved", updated.Note)
					assert.Equal(t, operatorID, updated.CreatedBy)
					require.ErrorIs(t, model.DeleteSiteLedgerCategory(category.Id), model.ErrSiteLedgerCategoryInUse)
					require.NoError(t, model.DeleteSiteLedgerEntry(first.Id))
					require.ErrorIs(t, model.DeleteSiteLedgerEntry(first.Id), model.ErrSiteLedgerEntryNotFound)
					require.ErrorIs(t, model.DeleteSiteLedgerCategory(999999), model.ErrSiteLedgerCategoryNotFound)

					if upgrade {
						var released model.User
						require.NoError(t, model.DB.Where("username = ?", "released-owner").First(&released).Error)
						assert.Equal(t, userQuota, released.Quota, "existing data must survive both migrations")
					}

					sqlDB, err := model.DB.DB()
					require.NoError(t, err)
					require.NoError(t, sqlDB.Close())
				})
			}
		})
	}
}

// TestSiteLedgerAPIDatabaseMatrix drives the HTTP handlers on every dialect so
// the joins, keyword escaping, ordering, pagination, aggregation and category
// reference protection are verified against real engines, not only SQLite.
func TestSiteLedgerAPIDatabaseMatrix(t *testing.T) {
	for _, dialect := range siteLedgerTestDialects() {
		t.Run(dialect.name, func(t *testing.T) {
			dsn := os.Getenv(dialect.env)
			if dialect.env != "" && dsn == "" {
				t.Skip("set " + dialect.env + " to run the " + dialect.name + " API matrix")
			}
			router := setupSiteLedgerDialectTest(t, dialect.name, dsn)
			_, operatorToken := createSiteLedgerSessionUser(t, "ledger-matrix-operator", common.RoleRootUser)
			_, commonToken := createSiteLedgerSessionUser(t, "ledger-matrix-common", common.RoleCommonUser)
			root := func(method, path, body string) *httptest.ResponseRecorder {
				return siteLedgerRequest(router, method, path, operatorToken, body)
			}

			versionQuery := "SELECT version()"
			if dialect.name == "sqlite" {
				versionQuery = "SELECT sqlite_version()"
			}
			var version string
			require.NoError(t, model.DB.Raw(versionQuery).Scan(&version).Error)
			t.Logf("%s version: %s", dialect.name, version)

			// RootAuth: a common user cannot write; root can.
			assert.Equal(t, http.StatusForbidden, siteLedgerRequest(router, http.MethodPost, "/api/site-ledger/categories", commonToken, `{"name":"Denied"}`).Code)

			sales := createSiteLedgerCategoryForTest(t, router, operatorToken, `{"name":"Sales","sort_order":2}`)
			costs := createSiteLedgerCategoryForTest(t, router, operatorToken, `{"name":"Costs"}`)
			assertSiteLedgerError(t, root(http.MethodPost, "/api/site-ledger/categories", `{"name":"  SALES  "}`), http.StatusConflict, "Category name already exists")
			listed := decodeSiteLedgerData[[]model.SiteLedgerCategory](t, root(http.MethodGet, "/api/site-ledger/categories", ""))
			require.Len(t, listed, 2)
			assert.Equal(t, []int{costs.Id, sales.Id}, []int{listed[0].Id, listed[1].Id})

			e1 := createSiteLedgerEntryForTest(t, router, operatorToken, fmt.Sprintf(`{"category_id":%d,"amount_cents":999999999999,"occurred_at":1700000100,"note":"100%% sale!"}`, sales.Id))
			e2 := createSiteLedgerEntryForTest(t, router, operatorToken, fmt.Sprintf(`{"category_id":%d,"amount_cents":-123456789012,"occurred_at":1700000200,"note":"line_item"}`, costs.Id))
			e3 := createSiteLedgerEntryForTest(t, router, operatorToken, fmt.Sprintf(`{"category_id":%d,"amount_cents":1,"occurred_at":1700000200,"note":"100x sale"}`, sales.Id))
			assert.Equal(t, "Sales", e1.CategoryName)
			assert.Equal(t, "Costs", e2.CategoryName)
			assert.NotZero(t, e1.CreatedBy)

			page := getSiteLedgerEntriesForTest(t, router, operatorToken, "")
			assert.Equal(t, 3, page.Total)
			assert.Equal(t, []int{e3.Id, e2.Id, e1.Id}, siteLedgerEntryIDs(page))
			assert.Equal(t, []string{"Sales", "Costs", "Sales"}, []string{page.Items[0].CategoryName, page.Items[1].CategoryName, page.Items[2].CategoryName})

			paged := getSiteLedgerEntriesForTest(t, router, operatorToken, "page=2&page_size=1")
			assert.Equal(t, 2, paged.Page)
			assert.Equal(t, 3, paged.Total)
			assert.Equal(t, []int{e2.Id}, siteLedgerEntryIDs(paged))

			assert.Equal(t, []int{e1.Id}, siteLedgerEntryIDs(getSiteLedgerEntriesForTest(t, router, operatorToken, "keyword=100%25")))
			assert.Equal(t, []int{e2.Id}, siteLedgerEntryIDs(getSiteLedgerEntriesForTest(t, router, operatorToken, "keyword=_")))
			assert.Equal(t, []int{e1.Id}, siteLedgerEntryIDs(getSiteLedgerEntriesForTest(t, router, operatorToken, "keyword=!")))
			assert.Equal(t, []int{e3.Id, e1.Id}, siteLedgerEntryIDs(getSiteLedgerEntriesForTest(t, router, operatorToken, "keyword=sales")))
			assert.Equal(t, []int{e3.Id, e2.Id}, siteLedgerEntryIDs(getSiteLedgerEntriesForTest(t, router, operatorToken, "from=1700000200&to=1700000200")))
			assert.Equal(t, []int{e3.Id}, siteLedgerEntryIDs(getSiteLedgerEntriesForTest(t, router, operatorToken, fmt.Sprintf("category_id=%d&keyword=100x", sales.Id))))
			assert.Empty(t, getSiteLedgerEntriesForTest(t, router, operatorToken, fmt.Sprintf("category_id=%d&keyword=nomatch", sales.Id)).Items)

			overall := getSiteLedgerSummaryForTest(t, router, operatorToken, "")
			assert.Equal(t, model.SiteLedgerSummary{
				TotalCount:        3,
				TotalIncomeCents:  1_000_000_000_000,
				TotalExpenseCents: 123_456_789_012,
				NetCents:          876_543_210_988,
			}, overall)
			assert.Equal(t, model.SiteLedgerSummary{
				TotalCount:       2,
				TotalIncomeCents: 1_000_000_000_000,
				NetCents:         1_000_000_000_000,
			}, getSiteLedgerSummaryForTest(t, router, operatorToken, fmt.Sprintf("category_id=%d", sales.Id)))
			assert.Equal(t, model.SiteLedgerSummary{
				TotalCount:        2,
				TotalIncomeCents:  1,
				TotalExpenseCents: 123_456_789_012,
				NetCents:          -123_456_789_011,
			}, getSiteLedgerSummaryForTest(t, router, operatorToken, "from=1700000200&to=1700000200"))
			assert.Equal(t, model.SiteLedgerSummary{
				TotalCount:       1,
				TotalIncomeCents: 999999999999,
				NetCents:         999999999999,
			}, getSiteLedgerSummaryForTest(t, router, operatorToken, "keyword=100%25"))

			// Update, delete-protection and delete run inside transactions with
			// row locking on MySQL/PostgreSQL.
			updated := decodeSiteLedgerData[model.SiteLedgerEntryView](t, root(http.MethodPut, fmt.Sprintf("/api/site-ledger/entries/%d", e1.Id), fmt.Sprintf(`{"category_id":%d,"amount_cents":-5,"occurred_at":1700000300,"note":"moved"}`, costs.Id)))
			assert.Equal(t, costs.Id, updated.CategoryId)
			assert.Equal(t, "Costs", updated.CategoryName)
			assert.Equal(t, int64(-5), updated.AmountCents)
			assert.Equal(t, e1.CreatedBy, updated.CreatedBy)
			assert.Equal(t, e1.Id, getSiteLedgerEntriesForTest(t, router, operatorToken, "").Items[0].Id)

			assertSiteLedgerError(t, root(http.MethodDelete, fmt.Sprintf("/api/site-ledger/categories/%d", costs.Id), ""), http.StatusConflict, "Category is in use by ledger entries")
			for _, entryID := range []int{e1.Id, e2.Id} {
				deleted := decodeSiteLedgerData[siteLedgerTestID](t, root(http.MethodDelete, fmt.Sprintf("/api/site-ledger/entries/%d", entryID), ""))
				assert.Equal(t, entryID, deleted.Id)
			}
			deletedCategory := decodeSiteLedgerData[siteLedgerTestID](t, root(http.MethodDelete, fmt.Sprintf("/api/site-ledger/categories/%d", costs.Id), ""))
			assert.Equal(t, costs.Id, deletedCategory.Id)
			assertSiteLedgerError(t, root(http.MethodDelete, fmt.Sprintf("/api/site-ledger/categories/%d", costs.Id), ""), http.StatusNotFound, "Category not found")
			remaining := getSiteLedgerEntriesForTest(t, router, operatorToken, "")
			require.Len(t, remaining.Items, 1)
			assert.Equal(t, e3.Id, remaining.Items[0].Id)
			assert.Equal(t, model.SiteLedgerSummary{TotalCount: 1, TotalIncomeCents: 1, NetCents: 1}, getSiteLedgerSummaryForTest(t, router, operatorToken, ""))

			// The varchar(100) name and varchar(500) note limits are counted in
			// characters, so multi-byte CJK text at the boundary fits MySQL and
			// PostgreSQL as well as SQLite.
			wideName := strings.Repeat("类", model.SiteLedgerCategoryNameMaxLength)
			wide := createSiteLedgerCategoryForTest(t, router, operatorToken, fmt.Sprintf(`{"name":"%s","sort_order":9}`, wideName))
			assert.Equal(t, wideName, wide.Name)
			// Category updates run in a locked transaction on MySQL/PostgreSQL,
			// and the case-insensitive duplicate check still applies to them.
			assertSiteLedgerError(t, root(http.MethodPut, fmt.Sprintf("/api/site-ledger/categories/%d", wide.Id), `{"name":"sales"}`), http.StatusConflict, "Category name already exists")
			updatedWide := decodeSiteLedgerData[model.SiteLedgerCategory](t, root(http.MethodPut, fmt.Sprintf("/api/site-ledger/categories/%d", wide.Id), `{"name":"Wide Category","sort_order":1}`))
			assert.Equal(t, "Wide Category", updatedWide.Name)
			assert.Equal(t, 1, updatedWide.SortOrder)
			longNote := strings.Repeat("账", model.SiteLedgerNoteMaxLength)
			wideEntry := createSiteLedgerEntryForTest(t, router, operatorToken, fmt.Sprintf(`{"category_id":%d,"amount_cents":7,"occurred_at":1700000400,"note":"%s"}`, wide.Id, longNote))
			assert.Equal(t, longNote, wideEntry.Note)
			assert.Equal(t, "Wide Category", wideEntry.CategoryName)
			assert.Equal(t, wideEntry.Id, decodeSiteLedgerData[siteLedgerTestID](t, root(http.MethodDelete, fmt.Sprintf("/api/site-ledger/entries/%d", wideEntry.Id), "")).Id)
			assert.Equal(t, wide.Id, decodeSiteLedgerData[siteLedgerTestID](t, root(http.MethodDelete, fmt.Sprintf("/api/site-ledger/categories/%d", wide.Id), "")).Id)

			// Invalid filter names/values map to 400 messages on every dialect.
			assertSiteLedgerError(t, root(http.MethodGet, "/api/site-ledger/entries?from=1700000200&to=1700000100", ""), http.StatusBadRequest, "Invalid time range")
			assertSiteLedgerError(t, root(http.MethodGet, "/api/site-ledger/summary?from=abc", ""), http.StatusBadRequest, "Invalid from timestamp")
			assertSiteLedgerError(t, root(http.MethodPut, "/api/site-ledger/entries/abc", `{}`), http.StatusBadRequest, "Invalid entry ID")
		})
	}
}
