package controller

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/middleware"
	"github.com/QuantumNous/new-api/model"
	"github.com/QuantumNous/new-api/service"

	"github.com/gin-gonic/gin"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"gorm.io/gorm"
)

type systemNoticeTestPayload struct {
	Id        int    `json:"id"`
	Content   string `json:"content"`
	IsPinned  bool   `json:"is_pinned"`
	CreatedAt int64  `json:"created_at"`
	UpdatedAt int64  `json:"updated_at"`
}

type systemNoticeTestListResponse struct {
	Success bool                      `json:"success"`
	Message string                    `json:"message"`
	Data    []systemNoticeTestPayload `json:"data"`
}

type systemNoticeTestSingleResponse struct {
	Success bool                    `json:"success"`
	Message string                  `json:"message"`
	Data    systemNoticeTestPayload `json:"data"`
}

type systemNoticeTestErrorResponse struct {
	Success bool   `json:"success"`
	Message string `json:"message"`
}

type systemNoticeTestReadResponse struct {
	Success bool `json:"success"`
	Data    struct {
		NoticeId      int   `json:"notice_id"`
		ReadUpdatedAt int64 `json:"read_updated_at"`
	} `json:"data"`
}

func newSystemNoticeTestRouter() *gin.Engine {
	gin.SetMode(gin.TestMode)
	router := gin.New()
	api := router.Group("/api")
	api.GET("/notices", GetSystemNotices)
	api.GET("/notices/unread-pinned", middleware.UserAuth(), GetUnreadPinnedSystemNotices)
	api.POST("/notices/:id/pinned-read", middleware.UserAuth(), MarkSystemNoticePinnedRead)
	option := api.Group("/option", middleware.RootAuth())
	option.GET("/system-notices", AdminGetSystemNotices)
	option.POST("/system-notices", AdminCreateSystemNotice)
	option.PUT("/system-notices/:id", AdminUpdateSystemNotice)
	option.PATCH("/system-notices/:id/pinned", AdminUpdateSystemNoticePinned)
	option.DELETE("/system-notices/:id", AdminDeleteSystemNotice)
	return router
}

// setupSystemNoticeDialectTest builds the notice routes on an isolated database
// of the requested dialect (SQLite, MySQL or PostgreSQL).
func setupSystemNoticeDialectTest(t *testing.T, name, dsn string) *gin.Engine {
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
	common.SessionSecret = "system-notice-test-secret"
	common.IsMasterNode = true
	require.NoError(t, db.AutoMigrate(
		&model.User{},
		&model.UserSession{},
		&model.AuditLog{},
		&model.SystemNotice{},
		&model.SystemNoticeRead{},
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
	return newSystemNoticeTestRouter()
}

func setupSystemNoticeRouterTest(t *testing.T) *gin.Engine {
	t.Helper()
	return setupSystemNoticeDialectTest(t, "sqlite", "")
}

func createSystemNoticeSessionUser(t *testing.T, username string, role int) (*model.User, string) {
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
	bundle, err := service.CreateLoginSession(user.Id, "password", "127.0.0.1", "system-notice-test")
	require.NoError(t, err)
	return user, bundle.AccessToken
}

func systemNoticeRequest(router http.Handler, method, path, token, body string) *httptest.ResponseRecorder {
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

func decodeSystemNoticeList(t *testing.T, recorder *httptest.ResponseRecorder) []systemNoticeTestPayload {
	t.Helper()
	require.Equal(t, http.StatusOK, recorder.Code, recorder.Body.String())
	var response systemNoticeTestListResponse
	require.NoError(t, common.Unmarshal(recorder.Body.Bytes(), &response), recorder.Body.String())
	require.True(t, response.Success, response.Message)
	return response.Data
}

func decodeSystemNoticeSingle(t *testing.T, recorder *httptest.ResponseRecorder) systemNoticeTestPayload {
	t.Helper()
	require.Equal(t, http.StatusOK, recorder.Code, recorder.Body.String())
	var response systemNoticeTestSingleResponse
	require.NoError(t, common.Unmarshal(recorder.Body.Bytes(), &response), recorder.Body.String())
	require.True(t, response.Success, response.Message)
	return response.Data
}

func systemNoticeIDs(notices []systemNoticeTestPayload) []int {
	ids := make([]int, 0, len(notices))
	for i := range notices {
		ids = append(ids, notices[i].Id)
	}
	return ids
}

func seedSystemNotice(t *testing.T, content string, isPinned bool, createdAt, updatedAt int64) *model.SystemNotice {
	t.Helper()
	notice := &model.SystemNotice{
		Content:   content,
		IsPinned:  isPinned,
		CreatedAt: createdAt,
		UpdatedAt: updatedAt,
	}
	require.NoError(t, model.DB.Create(notice).Error)
	return notice
}

func TestSystemNoticePublicListAndUnreadState(t *testing.T) {
	router := setupSystemNoticeRouterTest(t)
	_, userToken := createSystemNoticeSessionUser(t, "notice-reader", common.RoleCommonUser)
	_, otherToken := createSystemNoticeSessionUser(t, "notice-other", common.RoleCommonUser)

	olderUnpinned := seedSystemNotice(t, "older unpinned", false, 100, 100)
	pinnedOld := seedSystemNotice(t, "pinned old", true, 200, 200)
	pinnedNew := seedSystemNotice(t, "pinned new", true, 300, 300)
	newerUnpinned := seedSystemNotice(t, "newer unpinned", false, 400, 400)

	// Public list: pinned first (newest pinned first), then unpinned newest first.
	publicNotices := decodeSystemNoticeList(t, systemNoticeRequest(router, http.MethodGet, "/api/notices", "", ""))
	assert.Equal(t, []int{pinnedNew.Id, pinnedOld.Id, newerUnpinned.Id, olderUnpinned.Id}, systemNoticeIDs(publicNotices))
	assert.Equal(t, "pinned new", publicNotices[0].Content)
	assert.True(t, publicNotices[0].IsPinned)
	assert.Equal(t, int64(300), publicNotices[0].UpdatedAt)
	assert.Zero(t, publicNotices[0].CreatedAt, "public payload must not expose created_at")

	// Each user sees the same unread pinned set; read state is per user.
	unreadForUser := decodeSystemNoticeList(t, systemNoticeRequest(router, http.MethodGet, "/api/notices/unread-pinned", userToken, ""))
	assert.Equal(t, []int{pinnedNew.Id, pinnedOld.Id}, systemNoticeIDs(unreadForUser))
	unreadForOther := decodeSystemNoticeList(t, systemNoticeRequest(router, http.MethodGet, "/api/notices/unread-pinned", otherToken, ""))
	assert.Equal(t, []int{pinnedNew.Id, pinnedOld.Id}, systemNoticeIDs(unreadForOther))

	// The server records the notice's current updated_at, never the client's
	// value: a forged future timestamp cannot mark a later edit read, and a
	// stale timestamp still marks the current version read.
	readResponse := systemNoticeRequest(router, http.MethodPost, fmt.Sprintf("/api/notices/%d/pinned-read", pinnedNew.Id), userToken, `{"updated_at":9999999999}`)
	require.Equal(t, http.StatusOK, readResponse.Code, readResponse.Body.String())
	var readResult systemNoticeTestReadResponse
	require.NoError(t, common.Unmarshal(readResponse.Body.Bytes(), &readResult))
	assert.True(t, readResult.Success)
	assert.Equal(t, pinnedNew.Id, readResult.Data.NoticeId)
	assert.Equal(t, int64(300), readResult.Data.ReadUpdatedAt)

	unreadForUser = decodeSystemNoticeList(t, systemNoticeRequest(router, http.MethodGet, "/api/notices/unread-pinned", userToken, ""))
	assert.Equal(t, []int{pinnedOld.Id}, systemNoticeIDs(unreadForUser))
	unreadForOther = decodeSystemNoticeList(t, systemNoticeRequest(router, http.MethodGet, "/api/notices/unread-pinned", otherToken, ""))
	assert.Equal(t, []int{pinnedNew.Id, pinnedOld.Id}, systemNoticeIDs(unreadForOther))

	// Idempotent replay with an old value keeps one row and the higher version.
	oldReadResponse := systemNoticeRequest(router, http.MethodPost, fmt.Sprintf("/api/notices/%d/pinned-read", pinnedNew.Id), userToken, `{"updated_at":1}`)
	require.Equal(t, http.StatusOK, oldReadResponse.Code, oldReadResponse.Body.String())
	var storedReads []model.SystemNoticeRead
	require.NoError(t, model.DB.Where("notice_id = ?", pinnedNew.Id).Find(&storedReads).Error)
	require.Len(t, storedReads, 1)
	assert.Equal(t, int64(300), storedReads[0].ReadUpdatedAt)

	// Editing the notice bumps its version, so the reader sees it unread again.
	updateResponse := systemNoticeRequest(router, http.MethodPut, fmt.Sprintf("/api/option/system-notices/%d", pinnedNew.Id), userToken, "")
	assert.Equal(t, http.StatusForbidden, updateResponse.Code, "a reader cannot edit notices")
	_, rootToken := createSystemNoticeSessionUser(t, "notice-root", common.RoleRootUser)
	updateResponse = systemNoticeRequest(router, http.MethodPut, fmt.Sprintf("/api/option/system-notices/%d", pinnedNew.Id), rootToken, `{"content":"pinned new v2","is_pinned":true}`)
	updated := decodeSystemNoticeSingle(t, updateResponse)
	assert.Equal(t, "pinned new v2", updated.Content)
	assert.Greater(t, updated.UpdatedAt, int64(300))

	unreadForUser = decodeSystemNoticeList(t, systemNoticeRequest(router, http.MethodGet, "/api/notices/unread-pinned", userToken, ""))
	assert.Equal(t, []int{pinnedNew.Id, pinnedOld.Id}, systemNoticeIDs(unreadForUser))

	require.Equal(t, http.StatusOK, systemNoticeRequest(router, http.MethodPost, fmt.Sprintf("/api/notices/%d/pinned-read", pinnedNew.Id), userToken, "").Code)
	// Unpinning removes a notice from the unread pinned list without touching
	// the read rows; pinning it again bumps the version and notifies again.
	require.Equal(t, http.StatusOK, systemNoticeRequest(router, http.MethodPatch, fmt.Sprintf("/api/option/system-notices/%d/pinned", pinnedNew.Id), rootToken, `{"is_pinned":false}`).Code)
	unreadForUser = decodeSystemNoticeList(t, systemNoticeRequest(router, http.MethodGet, "/api/notices/unread-pinned", userToken, ""))
	assert.Equal(t, []int{pinnedOld.Id}, systemNoticeIDs(unreadForUser))

	repinned := decodeSystemNoticeSingle(t, systemNoticeRequest(router, http.MethodPatch, fmt.Sprintf("/api/option/system-notices/%d/pinned", pinnedNew.Id), rootToken, `{"is_pinned":true}`))
	assert.True(t, repinned.IsPinned)
	unreadForUser = decodeSystemNoticeList(t, systemNoticeRequest(router, http.MethodGet, "/api/notices/unread-pinned", userToken, ""))
	assert.Equal(t, []int{pinnedNew.Id, pinnedOld.Id}, systemNoticeIDs(unreadForUser))

	require.Equal(t, http.StatusOK, systemNoticeRequest(router, http.MethodPost, fmt.Sprintf("/api/notices/%d/pinned-read", pinnedOld.Id), userToken, "").Code)
	unreadForUser = decodeSystemNoticeList(t, systemNoticeRequest(router, http.MethodGet, "/api/notices/unread-pinned", userToken, ""))
	assert.Equal(t, []int{pinnedNew.Id}, systemNoticeIDs(unreadForUser))

	// Missing and malformed notice ids fail cleanly.
	require.Equal(t, http.StatusNotFound, systemNoticeRequest(router, http.MethodPost, "/api/notices/999999/pinned-read", userToken, "").Code)
	require.Equal(t, http.StatusBadRequest, systemNoticeRequest(router, http.MethodPost, "/api/notices/not-a-number/pinned-read", userToken, "").Code)
	require.Equal(t, http.StatusBadRequest, systemNoticeRequest(router, http.MethodPost, fmt.Sprintf("/api/notices/%d/pinned-read", pinnedOld.Id), userToken, `{"updated_at":`).Code)
}

func TestSystemNoticeAdminAuthorization(t *testing.T) {
	router := setupSystemNoticeRouterTest(t)
	_, commonToken := createSystemNoticeSessionUser(t, "notice-common", common.RoleCommonUser)
	_, adminToken := createSystemNoticeSessionUser(t, "notice-admin", common.RoleAdminUser)
	_, rootToken := createSystemNoticeSessionUser(t, "notice-root", common.RoleRootUser)
	notice := seedSystemNotice(t, "seeded notice", true, 100, 100)

	adminRoutes := []struct{ method, path, body string }{
		{http.MethodGet, "/api/option/system-notices", ""},
		{http.MethodPost, "/api/option/system-notices", `{"content":"created by root"}`},
		{http.MethodPut, fmt.Sprintf("/api/option/system-notices/%d", notice.Id), `{"content":"updated"}`},
		{http.MethodPatch, fmt.Sprintf("/api/option/system-notices/%d/pinned", notice.Id), `{"is_pinned":true}`},
		{http.MethodDelete, fmt.Sprintf("/api/option/system-notices/%d", notice.Id), ""},
	}
	for _, route := range adminRoutes {
		t.Run(fmt.Sprintf("anonymous %s %s", route.method, route.path), func(t *testing.T) {
			recorder := systemNoticeRequest(router, route.method, route.path, "", route.body)
			assert.Equal(t, http.StatusUnauthorized, recorder.Code, recorder.Body.String())
		})
	}
	for _, route := range adminRoutes {
		t.Run(fmt.Sprintf("common user %s %s", route.method, route.path), func(t *testing.T) {
			recorder := systemNoticeRequest(router, route.method, route.path, commonToken, route.body)
			assert.Equal(t, http.StatusForbidden, recorder.Code, recorder.Body.String())
		})
	}
	for _, route := range adminRoutes {
		t.Run(fmt.Sprintf("admin role %s %s", route.method, route.path), func(t *testing.T) {
			recorder := systemNoticeRequest(router, route.method, route.path, adminToken, route.body)
			assert.Equal(t, http.StatusForbidden, recorder.Code, recorder.Body.String())
		})
	}

	// Authentication is required for the per-user read endpoints; any signed-in
	// role may read and mark its own state.
	for _, token := range []string{"", commonToken, adminToken, rootToken} {
		wantUnread := http.StatusOK
		wantRead := http.StatusOK
		if token == "" {
			wantUnread = http.StatusUnauthorized
			wantRead = http.StatusUnauthorized
		}
		assert.Equal(t, wantUnread, systemNoticeRequest(router, http.MethodGet, "/api/notices/unread-pinned", token, "").Code)
		assert.Equal(t, wantRead, systemNoticeRequest(router, http.MethodPost, fmt.Sprintf("/api/notices/%d/pinned-read", notice.Id), token, "").Code)
	}
	assert.Equal(t, http.StatusOK, systemNoticeRequest(router, http.MethodGet, "/api/notices", "", "").Code)

	// Root passes every admin route; the tail asserts the seeded notice is
	// still there because the rejected common/admin DELETE calls did not run.
	created := decodeSystemNoticeSingle(t, systemNoticeRequest(router, http.MethodPost, "/api/option/system-notices", rootToken, `{"content":"created by root"}`))
	assert.Equal(t, "created by root", created.Content)
	assert.False(t, created.IsPinned)
	assert.Greater(t, created.CreatedAt, int64(0))
	assert.Greater(t, created.UpdatedAt, int64(0))
	assert.Equal(t, created.UpdatedAt, created.CreatedAt)

	listed := decodeSystemNoticeList(t, systemNoticeRequest(router, http.MethodGet, "/api/option/system-notices", rootToken, ""))
	require.Len(t, listed, 2)
	assert.Equal(t, []int{notice.Id, created.Id}, systemNoticeIDs(listed), "pinned notice stays first in the admin list")

	updated := decodeSystemNoticeSingle(t, systemNoticeRequest(router, http.MethodPut, fmt.Sprintf("/api/option/system-notices/%d", notice.Id), rootToken, `{"content":"updated"}`))
	assert.Equal(t, "updated", updated.Content)
	assert.True(t, updated.IsPinned, "omitted is_pinned preserves the stored pin state")
	assert.Greater(t, updated.UpdatedAt, int64(100))

	unpinned := decodeSystemNoticeSingle(t, systemNoticeRequest(router, http.MethodPut, fmt.Sprintf("/api/option/system-notices/%d", notice.Id), rootToken, `{"content":"updated again","is_pinned":false}`))
	assert.False(t, unpinned.IsPinned)
	assert.Greater(t, unpinned.UpdatedAt, updated.UpdatedAt)

	deleteResponse := systemNoticeRequest(router, http.MethodDelete, fmt.Sprintf("/api/option/system-notices/%d", notice.Id), rootToken, "")
	require.Equal(t, http.StatusOK, deleteResponse.Code, deleteResponse.Body.String())
	var deleteResult struct {
		Success bool `json:"success"`
		Data    struct {
			Id int `json:"id"`
		} `json:"data"`
	}
	require.NoError(t, common.Unmarshal(deleteResponse.Body.Bytes(), &deleteResult))
	assert.True(t, deleteResult.Success)
	assert.Equal(t, notice.Id, deleteResult.Data.Id)

	listed = decodeSystemNoticeList(t, systemNoticeRequest(router, http.MethodGet, "/api/option/system-notices", rootToken, ""))
	assert.Equal(t, []int{created.Id}, systemNoticeIDs(listed))
	assert.Equal(t, http.StatusNotFound, systemNoticeRequest(router, http.MethodDelete, fmt.Sprintf("/api/option/system-notices/%d", notice.Id), rootToken, "").Code)
}

func TestSystemNoticeCRUDValidationAndReadCleanup(t *testing.T) {
	router := setupSystemNoticeRouterTest(t)
	_, commonToken := createSystemNoticeSessionUser(t, "notice-reader", common.RoleCommonUser)
	_, rootToken := createSystemNoticeSessionUser(t, "notice-root", common.RoleRootUser)

	post := func(path, body string) *httptest.ResponseRecorder {
		return systemNoticeRequest(router, http.MethodPost, path, rootToken, body)
	}
	assertNoticeError := func(t *testing.T, recorder *httptest.ResponseRecorder, status int, message string) {
		t.Helper()
		assert.Equal(t, status, recorder.Code, recorder.Body.String())
		var response systemNoticeTestErrorResponse
		require.NoError(t, common.Unmarshal(recorder.Body.Bytes(), &response), recorder.Body.String())
		assert.False(t, response.Success)
		assert.Equal(t, message, response.Message)
	}

	t.Run("content validation", func(t *testing.T) {
		assertNoticeError(t, post("/api/option/system-notices", `{"content":"   "}`), http.StatusBadRequest, "Notice content is required")
		assertNoticeError(t, post("/api/option/system-notices", `{"content":""}`), http.StatusBadRequest, "Notice content is required")
		assertNoticeError(t, post("/api/option/system-notices", `{"content":`), http.StatusBadRequest, "Invalid request body")
		assertNoticeError(t, post("/api/option/system-notices", `{"content":"x","is_pinned":"yes"}`), http.StatusBadRequest, "Invalid request body")
		assertNoticeError(t, post("/api/option/system-notices", `{"content":"`+strings.Repeat("a", model.SystemNoticeMaxContentLength+1)+`"}`), http.StatusBadRequest, "Notice content must not exceed 5000 characters")

		// The limit counts Unicode code points, not bytes: 5000 CJK characters
		// are 15,000 bytes and still fit MySQL TEXT.
		exact := strings.Repeat("公", model.SystemNoticeMaxContentLength)
		created := decodeSystemNoticeSingle(t, post("/api/option/system-notices", `{"content":"  `+exact+`  "}`))
		assert.Equal(t, exact, created.Content, "surrounding whitespace is trimmed")
		assert.False(t, created.IsPinned)
	})

	t.Run("create update pin and delete", func(t *testing.T) {
		created := decodeSystemNoticeSingle(t, post("/api/option/system-notices", `{"content":"  hello notice  ","is_pinned":true}`))
		assert.Equal(t, "hello notice", created.Content)
		assert.True(t, created.IsPinned)

		var stored model.SystemNotice
		require.NoError(t, model.DB.First(&stored, created.Id).Error)
		assert.Equal(t, "hello notice", stored.Content)
		assert.True(t, stored.IsPinned)

		// Invalid ids and missing notices.
		assertNoticeError(t, systemNoticeRequest(router, http.MethodPut, "/api/option/system-notices/abc", rootToken, `{"content":"x"}`), http.StatusBadRequest, "Invalid notice ID")
		assertNoticeError(t, systemNoticeRequest(router, http.MethodPut, "/api/option/system-notices/0", rootToken, `{"content":"x"}`), http.StatusBadRequest, "Invalid notice ID")
		assertNoticeError(t, systemNoticeRequest(router, http.MethodPut, "/api/option/system-notices/999999", rootToken, `{"content":"x"}`), http.StatusNotFound, "Notice not found")
		assertNoticeError(t, systemNoticeRequest(router, http.MethodPut, fmt.Sprintf("/api/option/system-notices/%d", created.Id), rootToken, `{"content":"`), http.StatusBadRequest, "Invalid request body")
		assertNoticeError(t, systemNoticeRequest(router, http.MethodPut, fmt.Sprintf("/api/option/system-notices/%d", created.Id), rootToken, `{"content":"   "}`), http.StatusBadRequest, "Notice content is required")
		assertNoticeError(t, systemNoticeRequest(router, http.MethodPatch, fmt.Sprintf("/api/option/system-notices/%d/pinned", created.Id), rootToken, `{}`), http.StatusBadRequest, "is_pinned is required")
		assertNoticeError(t, systemNoticeRequest(router, http.MethodPatch, fmt.Sprintf("/api/option/system-notices/%d/pinned", created.Id), rootToken, `{"is_pinned":null}`), http.StatusBadRequest, "is_pinned is required")
		assertNoticeError(t, systemNoticeRequest(router, http.MethodPatch, "/api/option/system-notices/999999/pinned", rootToken, `{"is_pinned":true}`), http.StatusNotFound, "Notice not found")
		assertNoticeError(t, systemNoticeRequest(router, http.MethodDelete, "/api/option/system-notices/abc", rootToken, ""), http.StatusBadRequest, "Invalid notice ID")
		assertNoticeError(t, systemNoticeRequest(router, http.MethodDelete, "/api/option/system-notices/999999", rootToken, ""), http.StatusNotFound, "Notice not found")

		// PATCH pinned toggles state and bumps the version only on a real change.
		patched := decodeSystemNoticeSingle(t, systemNoticeRequest(router, http.MethodPatch, fmt.Sprintf("/api/option/system-notices/%d/pinned", created.Id), rootToken, `{"is_pinned":false}`))
		assert.False(t, patched.IsPinned)
		assert.Greater(t, patched.UpdatedAt, created.UpdatedAt)
		repeated := decodeSystemNoticeSingle(t, systemNoticeRequest(router, http.MethodPatch, fmt.Sprintf("/api/option/system-notices/%d/pinned", created.Id), rootToken, `{"is_pinned":false}`))
		assert.Equal(t, patched.UpdatedAt, repeated.UpdatedAt, "an unchanged pin state must not bump the version")

		// Pin it, mark it read for the common user, then delete: read rows go too.
		repinned := decodeSystemNoticeSingle(t, systemNoticeRequest(router, http.MethodPatch, fmt.Sprintf("/api/option/system-notices/%d/pinned", created.Id), rootToken, `{"is_pinned":true}`))
		assert.True(t, repinned.IsPinned)
		require.Equal(t, http.StatusOK, systemNoticeRequest(router, http.MethodPost, fmt.Sprintf("/api/notices/%d/pinned-read", created.Id), commonToken, "").Code)
		var readCount int64
		require.NoError(t, model.DB.Model(&model.SystemNoticeRead{}).Where("notice_id = ?", created.Id).Count(&readCount).Error)
		assert.EqualValues(t, 1, readCount)

		deleteResponse := systemNoticeRequest(router, http.MethodDelete, fmt.Sprintf("/api/option/system-notices/%d", created.Id), rootToken, "")
		require.Equal(t, http.StatusOK, deleteResponse.Code, deleteResponse.Body.String())
		require.NoError(t, model.DB.Model(&model.SystemNoticeRead{}).Where("notice_id = ?", created.Id).Count(&readCount).Error)
		assert.Zero(t, readCount, "deleting a notice must remove its read records")
		require.ErrorIs(t, model.DB.First(&model.SystemNotice{}, created.Id).Error, gorm.ErrRecordNotFound)
	})
}

func verifySystemNoticeSchema(t *testing.T, db *gorm.DB, dialect string) {
	t.Helper()
	require.True(t, db.Migrator().HasTable(&model.SystemNotice{}), dialect+": system_notices table missing")
	require.True(t, db.Migrator().HasTable(&model.SystemNoticeRead{}), dialect+": system_notice_reads table missing")
	require.True(t, db.Migrator().HasIndex(&model.SystemNoticeRead{}, "idx_system_notice_reads_user_notice"), dialect+": unique (user_id, notice_id) index missing")

	columns, err := db.Migrator().ColumnTypes(&model.SystemNotice{})
	require.NoError(t, err)
	seen := map[string]bool{}
	for _, column := range columns {
		name := strings.ToLower(column.Name())
		switch name {
		case "content":
			seen[name] = true
			assert.Contains(t, strings.ToLower(column.DatabaseTypeName()), "text", dialect)
			nullable, ok := column.Nullable()
			require.True(t, ok, dialect+": cannot inspect system_notices.content nullability")
			assert.False(t, nullable, dialect+": system_notices.content must be NOT NULL")
			_, hasDefault := column.DefaultValue()
			assert.False(t, hasDefault, dialect+": text content must not carry a database default")
		case "is_pinned":
			seen[name] = true
			nullable, ok := column.Nullable()
			require.True(t, ok, dialect+": cannot inspect system_notices.is_pinned nullability")
			assert.False(t, nullable, dialect+": system_notices.is_pinned must be NOT NULL")
			_, hasDefault := column.DefaultValue()
			assert.False(t, hasDefault, dialect+": is_pinned must not carry a database default")
		case "created_at", "updated_at":
			seen[name] = true
			nullable, ok := column.Nullable()
			require.True(t, ok, dialect+": cannot inspect system_notices."+name+" nullability")
			assert.False(t, nullable, dialect+": system_notices."+name+" must be NOT NULL")
		}
	}
	for _, name := range []string{"content", "is_pinned", "created_at", "updated_at"} {
		assert.True(t, seen[name], dialect+": missing system_notices."+name)
	}

	readColumns, err := db.Migrator().ColumnTypes(&model.SystemNoticeRead{})
	require.NoError(t, err)
	readSeen := map[string]bool{}
	for _, column := range readColumns {
		name := strings.ToLower(column.Name())
		if name == "user_id" || name == "notice_id" || name == "read_updated_at" {
			readSeen[name] = true
			nullable, ok := column.Nullable()
			require.True(t, ok, dialect+": cannot inspect system_notice_reads."+name+" nullability")
			assert.False(t, nullable, dialect+": system_notice_reads."+name+" must be NOT NULL")
		}
	}
	for _, name := range []string{"user_id", "notice_id", "read_updated_at"} {
		assert.True(t, readSeen[name], dialect+": missing system_notice_reads."+name)
	}
}

// TestSystemNoticeMigrationMatrix runs the real startup migration (InitDB)
// against SQLite, MySQL and PostgreSQL. Set TEST_MYSQL_DSN / TEST_POSTGRES_DSN
// to run the external dialects; each subtest creates its own isolated database
// on a loopback-only disposable instance.
func TestSystemNoticeMigrationMatrix(t *testing.T) {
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

	dialects := []struct {
		name, env string
		typ       common.DatabaseType
	}{
		{"sqlite", "", common.DatabaseTypeSQLite},
		{"mysql", "TEST_MYSQL_DSN", common.DatabaseTypeMySQL},
		{"postgres", "TEST_POSTGRES_DSN", common.DatabaseTypePostgreSQL},
	}
	for _, dialect := range dialects {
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

					if upgrade {
						// Representative pre-upgrade database: the released users
						// table and a row that must survive the new migration.
						require.NoError(t, db.AutoMigrate(&releasedAuditUser{}))
						require.NoError(t, db.Create(&releasedAuditUser{
							Username: "released-owner", Password: "placeholder", AffCode: "released-aff", Quota: 1234, AuthVersion: 1,
						}).Error)
					}

					// First startup: fresh install or upgrade creates the notice
					// tables and indexes.
					require.NoError(t, model.InitDB())
					verifySystemNoticeSchema(t, model.DB, dialect.name)

					if upgrade {
						var released model.User
						require.NoError(t, model.DB.Where("username = ?", "released-owner").First(&released).Error)
						assert.Equal(t, 1234, released.Quota, "existing user data must survive the migration")
					}

					userID := 1
					if !upgrade {
						user := &model.User{
							Username: "matrix-owner", Password: "placeholder", Role: common.RoleCommonUser,
							Status: common.UserStatusEnabled, Group: "default", AffCode: "matrix-owner-aff", AuthVersion: 1,
						}
						require.NoError(t, model.DB.Create(user).Error)
						userID = user.Id
					}
					notice, err := model.CreateSystemNotice("matrix notice", true)
					require.NoError(t, err)
					_, err = model.MarkSystemNoticePinnedRead(userID, notice.Id)
					require.NoError(t, err)

					// Second startup: migration must be idempotent and keep data,
					// indexes and the unique constraint intact.
					firstDB := model.DB
					firstSQL, err := firstDB.DB()
					require.NoError(t, err)
					require.NoError(t, firstSQL.Close())
					require.NoError(t, model.InitDB())
					verifySystemNoticeSchema(t, model.DB, dialect.name)

					var stored model.SystemNotice
					require.NoError(t, model.DB.First(&stored, notice.Id).Error)
					assert.Equal(t, "matrix notice", stored.Content)
					assert.True(t, stored.IsPinned)
					assert.Equal(t, notice.UpdatedAt, stored.UpdatedAt)

					var reads []model.SystemNoticeRead
					require.NoError(t, model.DB.Where("user_id = ? AND notice_id = ?", userID, notice.Id).Find(&reads).Error)
					require.Len(t, reads, 1, "read state must survive a restart")
					assert.Equal(t, notice.UpdatedAt, reads[0].ReadUpdatedAt)

					duplicate := &model.SystemNoticeRead{UserId: userID, NoticeId: notice.Id, ReadUpdatedAt: 1}
					require.Error(t, model.DB.Create(duplicate).Error, "unique (user_id, notice_id) must survive re-migration")
					unread, err := model.GetUnreadPinnedSystemNotices(userID)
					require.NoError(t, err)
					assert.Empty(t, unread)

					if upgrade {
						var released model.User
						require.NoError(t, model.DB.Where("username = ?", "released-owner").First(&released).Error)
						assert.Equal(t, 1234, released.Quota, "existing data must survive the second migration")
					}

					// Editing after the restart still bumps the version and makes
					// the notice unread again, and the read endpoint remains
					// idempotent.
					updated, err := model.UpdateSystemNotice(notice.Id, "matrix notice v2", true)
					require.NoError(t, err)
					assert.Greater(t, updated.UpdatedAt, notice.UpdatedAt)
					unread, err = model.GetUnreadPinnedSystemNotices(userID)
					require.NoError(t, err)
					require.Len(t, unread, 1)
					assert.Equal(t, notice.Id, unread[0].Id)

					_, err = model.MarkSystemNoticePinnedRead(userID, notice.Id)
					require.NoError(t, err)
					unread, err = model.GetUnreadPinnedSystemNotices(userID)
					require.NoError(t, err)
					assert.Empty(t, unread)

					sqlDB, err := model.DB.DB()
					require.NoError(t, err)
					require.NoError(t, sqlDB.Close())
				})
			}
		})
	}
}

// TestSystemNoticeAPIDatabaseMatrix drives the HTTP handlers on every dialect
// so the ordering, upsert and read-state SQL is verified against real engines,
// not only through model calls.
func TestSystemNoticeAPIDatabaseMatrix(t *testing.T) {
	dialects := []struct{ name, env string }{
		{"sqlite", ""},
		{"mysql", "TEST_MYSQL_DSN"},
		{"postgres", "TEST_POSTGRES_DSN"},
	}
	for _, dialect := range dialects {
		t.Run(dialect.name, func(t *testing.T) {
			dsn := os.Getenv(dialect.env)
			if dialect.env != "" && dsn == "" {
				t.Skip("set " + dialect.env + " to run the " + dialect.name + " API matrix")
			}
			router := setupSystemNoticeDialectTest(t, dialect.name, dsn)
			_, readerToken := createSystemNoticeSessionUser(t, "api-reader", common.RoleCommonUser)
			_, rootToken := createSystemNoticeSessionUser(t, "api-root", common.RoleRootUser)

			// RootAuth's audit path runs against this dialect too.
			forbidden := systemNoticeRequest(router, http.MethodPost, "/api/option/system-notices", readerToken, `{"content":"nope"}`)
			assert.Equal(t, http.StatusForbidden, forbidden.Code, forbidden.Body.String())

			created := decodeSystemNoticeSingle(t, systemNoticeRequest(router, http.MethodPost, "/api/option/system-notices", rootToken, `{"content":"dialect notice","is_pinned":true}`))
			public := decodeSystemNoticeList(t, systemNoticeRequest(router, http.MethodGet, "/api/notices", "", ""))
			require.Len(t, public, 1)
			assert.Equal(t, created.Id, public[0].Id)
			assert.True(t, public[0].IsPinned)

			unread := decodeSystemNoticeList(t, systemNoticeRequest(router, http.MethodGet, "/api/notices/unread-pinned", readerToken, ""))
			require.Len(t, unread, 1)
			assert.Equal(t, created.Id, unread[0].Id)

			read := systemNoticeRequest(router, http.MethodPost, fmt.Sprintf("/api/notices/%d/pinned-read", created.Id), readerToken, `{"updated_at":1}`)
			require.Equal(t, http.StatusOK, read.Code, read.Body.String())
			unread = decodeSystemNoticeList(t, systemNoticeRequest(router, http.MethodGet, "/api/notices/unread-pinned", readerToken, ""))
			assert.Empty(t, unread, "the server-side read version must win on every dialect")

			updated := decodeSystemNoticeSingle(t, systemNoticeRequest(router, http.MethodPut, fmt.Sprintf("/api/option/system-notices/%d", created.Id), rootToken, `{"content":"dialect notice v2","is_pinned":true}`))
			assert.Greater(t, updated.UpdatedAt, created.UpdatedAt)
			unread = decodeSystemNoticeList(t, systemNoticeRequest(router, http.MethodGet, "/api/notices/unread-pinned", readerToken, ""))
			require.Len(t, unread, 1, "an edit must make the notice unread again on every dialect")
			assert.Equal(t, "dialect notice v2", unread[0].Content)

			require.Equal(t, http.StatusOK, systemNoticeRequest(router, http.MethodPost, fmt.Sprintf("/api/notices/%d/pinned-read", created.Id), readerToken, "").Code)
			require.Equal(t, http.StatusOK, systemNoticeRequest(router, http.MethodPatch, fmt.Sprintf("/api/option/system-notices/%d/pinned", created.Id), rootToken, `{"is_pinned":false}`).Code)
			unread = decodeSystemNoticeList(t, systemNoticeRequest(router, http.MethodGet, "/api/notices/unread-pinned", readerToken, ""))
			assert.Empty(t, unread)

			deleteResponse := systemNoticeRequest(router, http.MethodDelete, fmt.Sprintf("/api/option/system-notices/%d", created.Id), rootToken, "")
			require.Equal(t, http.StatusOK, deleteResponse.Code, deleteResponse.Body.String())
			public = decodeSystemNoticeList(t, systemNoticeRequest(router, http.MethodGet, "/api/notices", "", ""))
			assert.Empty(t, public)
			var readRows int64
			require.NoError(t, model.DB.Model(&model.SystemNoticeRead{}).Where("notice_id = ?", created.Id).Count(&readRows).Error)
			assert.Zero(t, readRows, "deleting a notice must clean read rows on every dialect")
		})
	}
}
