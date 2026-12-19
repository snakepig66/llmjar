package controller

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/middleware"
	"github.com/QuantumNous/new-api/model"
	"github.com/QuantumNous/new-api/service"

	"github.com/gin-gonic/gin"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

type sidebarAdsTestEnvelope struct {
	Success    bool       `json:"success"`
	Message    string     `json:"message"`
	MessageKey string     `json:"message_key"`
	Data       SidebarAds `json:"data"`
}

// newSidebarAdsTestRouter mirrors the production route wiring in
// router/api-router.go: public read, RootAuth write.
func newSidebarAdsTestRouter() *gin.Engine {
	gin.SetMode(gin.TestMode)
	router := gin.New()
	api := router.Group("/api")
	api.GET("/sidebar-ads", GetSidebarAds)
	api.PUT("/sidebar-ads", middleware.RootAuth(), UpdateSidebarAds)
	return router
}

// setupSidebarAdsTest builds the sidebar ads routes on an isolated SQLite
// database and an isolated OptionMap; every global touched is restored.
func setupSidebarAdsTest(t *testing.T) *gin.Engine {
	t.Helper()
	previousDB, previousLogDB := model.DB, model.LOG_DB
	previousMain, previousLog := common.MainDatabaseType(), common.LogDatabaseType()
	previousRedis := common.RedisEnabled
	previousSecret := common.SessionSecret
	previousMaster, previousSQLite := common.IsMasterNode, common.SQLitePath
	db, isolatedDSN := newAuditTestDatabase(t, "sqlite", "")
	t.Setenv("LOG_SQL_DSN", "")
	common.SQLitePath = isolatedDSN
	t.Setenv("SQL_DSN", "local")
	model.DB, model.LOG_DB = db, db
	common.SetDatabaseTypes(common.DatabaseTypeSQLite, common.DatabaseTypeSQLite)
	common.RedisEnabled = false
	common.SessionSecret = "sidebar-ads-test-secret"
	common.IsMasterNode = true
	require.NoError(t, db.AutoMigrate(
		&model.User{},
		&model.UserSession{},
		&model.AuditLog{},
		&model.Option{},
	))
	common.OptionMapRWMutex.Lock()
	previousOptionMap := common.OptionMap
	common.OptionMap = map[string]string{}
	common.OptionMapRWMutex.Unlock()
	t.Cleanup(func() {
		common.OptionMapRWMutex.Lock()
		common.OptionMap = previousOptionMap
		common.OptionMapRWMutex.Unlock()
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
	return newSidebarAdsTestRouter()
}

func createSidebarAdsSessionUser(t *testing.T, username string, role int) (*model.User, string) {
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
	bundle, err := service.CreateLoginSession(user.Id, "password", "127.0.0.1", "sidebar-ads-test")
	require.NoError(t, err)
	return user, bundle.AccessToken
}

func sidebarAdsRequest(router http.Handler, method, token, body string) *httptest.ResponseRecorder {
	request := httptest.NewRequest(method, "/api/sidebar-ads", strings.NewReader(body))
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

func setStoredSidebarAdsOption(raw string) {
	common.OptionMapRWMutex.Lock()
	common.OptionMap[sidebarAdsOptionKey] = raw
	common.OptionMapRWMutex.Unlock()
}

func decodeSidebarAdsSuccess(t *testing.T, recorder *httptest.ResponseRecorder) SidebarAds {
	t.Helper()
	require.Equal(t, http.StatusOK, recorder.Code, recorder.Body.String())
	var envelope sidebarAdsTestEnvelope
	require.NoError(t, common.Unmarshal(recorder.Body.Bytes(), &envelope), recorder.Body.String())
	require.True(t, envelope.Success, envelope.Message)
	return envelope.Data
}

func TestSidebarAdsNormalization(t *testing.T) {
	now := time.Unix(1_700_000_000, 0)
	nowUnix := now.Unix()

	t.Run("empty input pads three empty slots", func(t *testing.T) {
		normalized := normalizeSidebarAds(SidebarAds{}, now)
		assert.Equal(t, make([]SidebarAdsImage, 3), normalized.Images)
		assert.Equal(t, make([]SidebarAdsText, 3), normalized.Texts)
		require.NotNil(t, normalized.ManualExpires)
		assert.Empty(t, normalized.ManualExpires)
		require.NotNil(t, normalized.Rentable)
		assert.Empty(t, normalized.Rentable)
	})

	t.Run("extra slots, unsafe URLs, text rune limit, expiry and rentable", func(t *testing.T) {
		exactText := strings.Repeat("广", sidebarAdsMaxTextRunes)
		overText := strings.Repeat("广", sidebarAdsMaxTextRunes+1)
		raw := SidebarAds{
			Images: []SidebarAdsImage{
				{Image: " /img/1.png ", URL: " /target "},
				{Image: "javascript:alert(1)", URL: "https://example.com"},
				{Image: "https://cdn.example.com/3.png", URL: "//evil.example.com"},
				{Image: "https://cdn.example.com/4.png", URL: "https://example.com/4"},
			},
			Texts: []SidebarAdsText{
				{Text: exactText, URL: "/ok"},
				{Text: overText, URL: "/ok"},
				{Text: "click", URL: "data:text/html,<script>alert(1)</script>"},
				{Text: "extra", URL: "/x"},
			},
			ManualExpires: map[string]int64{
				"image_1": nowUnix + 60,
				"image_2": nowUnix, // expires exactly now: dropped
				"text_1":  nowUnix + 1,
				"text_3":  nowUnix - 1,
				"bogus":   nowUnix + 100,
				"image_9": nowUnix + 100,
			},
			Rentable: []string{"image_1", "text_3", "image_1", "bogus", "text_1"},
		}
		normalized := normalizeSidebarAds(raw, now)

		require.Len(t, normalized.Images, 3)
		assert.Equal(t, SidebarAdsImage{Image: "/img/1.png", URL: "/target"}, normalized.Images[0])
		assert.Equal(t, SidebarAdsImage{}, normalized.Images[1], "javascript image drops the whole slot")
		assert.Equal(t, SidebarAdsImage{}, normalized.Images[2], "protocol-relative URL drops the whole slot")
		require.Len(t, normalized.Texts, 3)
		assert.Equal(t, SidebarAdsText{Text: exactText, URL: "/ok"}, normalized.Texts[0], "60 runes are allowed")
		assert.Equal(t, SidebarAdsText{}, normalized.Texts[1], "61 runes drop the text slot")
		assert.Equal(t, SidebarAdsText{}, normalized.Texts[2], "data URL drops the text slot")
		assert.Equal(t, map[string]int64{
			"image_1": nowUnix + 60,
			"text_1":  nowUnix + 1,
		}, normalized.ManualExpires)
		assert.Equal(t, []string{"image_1", "text_3", "text_1"}, normalized.Rentable)
	})

	t.Run("URL scheme rules", func(t *testing.T) {
		cases := []struct {
			name, image, link string
			keep              bool
		}{
			{name: "site-relative", image: "/img/a.png", link: "/go?x=1#top", keep: true},
			{name: "https", image: "https://cdn.example.com/a.png", link: "https://example.com/p", keep: true},
			{name: "http image without link", image: "http://example.com/a.png", link: "", keep: true},
			{name: "protocol-relative image", image: "//evil.example.com/a.png", link: "", keep: false},
			{name: "protocol-relative link", image: "/img/a.png", link: "//evil.example.com", keep: false},
			{name: "javascript image", image: "javascript:alert(1)", link: "", keep: false},
			{name: "javascript link", image: "/img/a.png", link: "JAVASCRIPT:alert(1)", keep: false},
			{name: "data image", image: "data:image/png;base64,AAAA", link: "", keep: false},
			{name: "ftp image", image: "ftp://example.com/a.png", link: "", keep: false},
			{name: "hostless http", image: "http:///a.png", link: "", keep: false},
			{name: "backslash image", image: `/img\a.png`, link: "", keep: false},
			{name: "embedded space", image: "https://example.com/a b.png", link: "", keep: false},
		}
		for _, tc := range cases {
			t.Run(tc.name, func(t *testing.T) {
				normalized := normalizeSidebarAds(SidebarAds{
					Images: []SidebarAdsImage{{Image: tc.image, URL: tc.link}},
				}, now)
				if tc.keep {
					assert.Equal(t, SidebarAdsImage{Image: tc.image, URL: tc.link}, normalized.Images[0])
					return
				}
				assert.Equal(t, SidebarAdsImage{}, normalized.Images[0])
			})
		}
	})
}

func TestSidebarAdsPublicRead(t *testing.T) {
	router := setupSidebarAdsTest(t)

	t.Run("missing option returns padded empty defaults", func(t *testing.T) {
		recorder := sidebarAdsRequest(router, http.MethodGet, "", "")
		require.Equal(t, http.StatusOK, recorder.Code, recorder.Body.String())

		var body map[string]any
		require.NoError(t, common.Unmarshal(recorder.Body.Bytes(), &body), recorder.Body.String())
		assert.Equal(t, true, body["success"])
		data, ok := body["data"].(map[string]any)
		require.True(t, ok)
		images, ok := data["images"].([]any)
		require.True(t, ok, "images must be an array")
		require.Len(t, images, 3)
		for i := range images {
			slot, ok := images[i].(map[string]any)
			require.True(t, ok)
			assert.Equal(t, "", slot["image"])
			assert.Equal(t, "", slot["url"])
		}
		texts, ok := data["texts"].([]any)
		require.True(t, ok, "texts must be an array")
		require.Len(t, texts, 3)
		for i := range texts {
			slot, ok := texts[i].(map[string]any)
			require.True(t, ok)
			assert.Equal(t, "", slot["text"])
			assert.Equal(t, "", slot["url"])
		}
		manualExpires, ok := data["manual_expires"].(map[string]any)
		require.True(t, ok, "manual_expires must be an object")
		assert.Empty(t, manualExpires)
		rentable, ok := data["rentable"].([]any)
		require.True(t, ok, "rentable must be an array, not null")
		assert.Empty(t, rentable)
	})

	t.Run("malformed option returns empty defaults and leaks nothing", func(t *testing.T) {
		common.OptionMapRWMutex.Lock()
		common.OptionMap[sidebarAdsOptionKey] = "{not-json"
		common.OptionMap["SMTPToken"] = "super-secret-token"
		common.OptionMap["Notice"] = "unrelated option body"
		common.OptionMapRWMutex.Unlock()
		t.Cleanup(func() {
			common.OptionMapRWMutex.Lock()
			delete(common.OptionMap, "SMTPToken")
			delete(common.OptionMap, "Notice")
			common.OptionMapRWMutex.Unlock()
		})

		recorder := sidebarAdsRequest(router, http.MethodGet, "", "")
		require.Equal(t, http.StatusOK, recorder.Code, recorder.Body.String())
		for _, leaked := range []string{"super-secret-token", "unrelated option body", "{not-json"} {
			assert.NotContains(t, recorder.Body.String(), leaked)
		}
		data := decodeSidebarAdsSuccess(t, recorder)
		assert.Equal(t, make([]SidebarAdsImage, 3), data.Images)
		assert.Equal(t, make([]SidebarAdsText, 3), data.Texts)
		assert.Empty(t, data.ManualExpires)
		assert.Empty(t, data.Rentable)
	})

	t.Run("normalizes stored data and filters expired entries", func(t *testing.T) {
		nowUnix := time.Now().Unix()
		pastUnix := nowUnix - 3600
		futureUnix := nowUnix + 3600
		stored := fmt.Sprintf(`{
			"images":[
				{"image":"javascript:alert(1)","url":"/x"},
				{"image":"/img/a.png","url":"/go"}
			],
			"texts":[
				{"text":"hello","url":"https://example.com"},
				{"text":"%s","url":"/too-long"}
			],
			"manual_expires":{
				"image_1":%d,
				"image_2":%d,
				"bogus":%d,
				"text_1":%d
			},
			"rentable":["image_1","image_1","bogus","text_1"]
		}`, strings.Repeat("广", sidebarAdsMaxTextRunes+1), futureUnix, pastUnix, futureUnix, futureUnix)
		setStoredSidebarAdsOption(stored)

		data := decodeSidebarAdsSuccess(t, sidebarAdsRequest(router, http.MethodGet, "", ""))
		require.Len(t, data.Images, 3)
		assert.Equal(t, SidebarAdsImage{}, data.Images[0])
		// image_2 carried a past manual expiry, so its content is taken offline
		// together with the dropped timestamp.
		assert.Equal(t, SidebarAdsImage{}, data.Images[1])
		assert.Equal(t, SidebarAdsImage{}, data.Images[2])
		require.Len(t, data.Texts, 3)
		assert.Equal(t, SidebarAdsText{Text: "hello", URL: "https://example.com"}, data.Texts[0])
		assert.Equal(t, SidebarAdsText{}, data.Texts[1])
		assert.Equal(t, SidebarAdsText{}, data.Texts[2])
		assert.Equal(t, map[string]int64{
			"image_1": futureUnix,
			"text_1":  futureUnix,
		}, data.ManualExpires)
		assert.Equal(t, []string{"image_1", "text_1"}, data.Rentable)
	})
}

func TestSidebarAdsUpdateValidation(t *testing.T) {
	router := setupSidebarAdsTest(t)
	_, rootToken := createSidebarAdsSessionUser(t, "sidebar-ads-root", common.RoleRootUser)
	future := time.Now().Unix() + 3600
	overText := strings.Repeat("广", sidebarAdsMaxTextRunes+1)
	overEmoji := strings.Repeat("😀", sidebarAdsMaxTextRunes+1)

	cases := []struct {
		name    string
		body    string
		message string
	}{
		{name: "malformed json", body: `{"images":[`, message: "Invalid sidebar ads payload"},
		{name: "null payload", body: `null`, message: "Invalid sidebar ads payload"},
		{name: "array payload", body: `[]`, message: "Invalid sidebar ads payload"},
		{name: "images wrong type", body: `{"images":"bad"}`, message: "Invalid sidebar ads payload"},
		{name: "image field wrong type", body: `{"images":[{"image":123}]}`, message: "Invalid sidebar ads payload"},
		{name: "manual expires wrong type", body: `{"manual_expires":{"image_1":"soon"}}`, message: "Invalid sidebar ads payload"},
		{name: "rentable wrong type", body: `{"rentable":[1]}`, message: "Invalid sidebar ads payload"},
		{name: "too many image slots", body: `{"images":[{},{},{},{}]}`, message: "Sidebar ads support at most 3 image slots"},
		{name: "too many text slots", body: `{"texts":[{},{},{},{}]}`, message: "Sidebar ads support at most 3 text slots"},
		{name: "unsafe image url", body: `{"images":[{"image":"javascript:alert(1)"}]}`, message: "Sidebar ads image slot #1 has an invalid or unsafe image URL"},
		{name: "unsafe image link", body: `{"images":[{"image":"/img/a.png","url":"data:text/html,hi"}]}`, message: "Sidebar ads image slot #1 has an invalid or unsafe URL"},
		{name: "image link without image", body: `{"images":[{"url":"/go"}]}`, message: "Sidebar ads image slot #1 has a URL but no image"},
		{name: "unsafe third image slot", body: `{"images":[{},{},{"image":"//evil.example.com/a.png"}]}`, message: "Sidebar ads image slot #3 has an invalid or unsafe image URL"},
		{name: "text too long", body: fmt.Sprintf(`{"texts":[{"text":"%s"}]}`, overText), message: "Sidebar ads text slot #1 cannot exceed 60 characters"},
		{name: "emoji text counted by runes", body: fmt.Sprintf(`{"texts":[{"text":"%s"}]}`, overEmoji), message: "Sidebar ads text slot #1 cannot exceed 60 characters"},
		{name: "unsafe text link", body: `{"texts":[{"text":"hi","url":"javascript:alert(1)"}]}`, message: "Sidebar ads text slot #1 has an invalid or unsafe URL"},
		{name: "text link without text", body: `{"texts":[{"url":"/go"}]}`, message: "Sidebar ads text slot #1 has a URL but no text"},
		{name: "invalid manual expiry slot", body: fmt.Sprintf(`{"manual_expires":{"image_4":%d}}`, future), message: "Sidebar ads manual_expires contains an invalid slot: image_4"},
		{name: "past manual expiry", body: `{"manual_expires":{"image_1":100}}`, message: "Sidebar ads manual_expires for slot image_1 must be a future Unix timestamp"},
		{name: "zero manual expiry", body: `{"manual_expires":{"image_1":0}}`, message: "Sidebar ads manual_expires for slot image_1 must be a future Unix timestamp"},
		{name: "invalid rentable slot", body: `{"rentable":["image_4"]}`, message: "Sidebar ads rentable contains an invalid slot: image_4"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			recorder := sidebarAdsRequest(router, http.MethodPut, rootToken, tc.body)
			assert.Equal(t, http.StatusBadRequest, recorder.Code, recorder.Body.String())
			var envelope sidebarAdsTestEnvelope
			require.NoError(t, common.Unmarshal(recorder.Body.Bytes(), &envelope), recorder.Body.String())
			assert.False(t, envelope.Success)
			assert.Equal(t, tc.message, envelope.Message)
			assert.NotEmpty(t, envelope.MessageKey)
		})
	}

	// Rejected writes must not persist anything.
	var optionCount int64
	require.NoError(t, model.DB.Model(&model.Option{}).Where("key = ?", sidebarAdsOptionKey).Count(&optionCount).Error)
	assert.Zero(t, optionCount, "rejected payloads must not be persisted")
	common.OptionMapRWMutex.RLock()
	_, present := common.OptionMap[sidebarAdsOptionKey]
	common.OptionMapRWMutex.RUnlock()
	assert.False(t, present, "rejected payloads must not touch OptionMap")
}

func TestSidebarAdsUpdatePersistence(t *testing.T) {
	router := setupSidebarAdsTest(t)
	_, rootToken := createSidebarAdsSessionUser(t, "sidebar-ads-root", common.RoleRootUser)

	future := time.Now().Unix() + 3600
	exactText := strings.Repeat("广", sidebarAdsMaxTextRunes)
	body := fmt.Sprintf(`{
		"images":[
			{"image":" /img/a.png ","url":" /go "},
			{"image":"https://cdn.example.com/b.png","url":"http://example.com/b"}
		],
		"texts":[{"text":" %s ","url":"https://example.com/landing"}],
		"manual_expires":{"image_1":%d,"text_1":%d},
		"rentable":["text_1","image_1","image_1"],
		"unknown_future_field":{"ignored":true}
	}`, exactText, future, future)

	want := SidebarAds{
		Images: []SidebarAdsImage{
			{Image: "/img/a.png", URL: "/go"},
			{Image: "https://cdn.example.com/b.png", URL: "http://example.com/b"},
			{},
		},
		Texts: []SidebarAdsText{
			{Text: exactText, URL: "https://example.com/landing"},
			{},
			{},
		},
		ManualExpires: map[string]int64{"image_1": future, "text_1": future},
		Rentable:      []string{"text_1", "image_1"},
	}

	recorder := sidebarAdsRequest(router, http.MethodPut, rootToken, body)
	got := decodeSidebarAdsSuccess(t, recorder)
	assert.Equal(t, want, got)

	// Persisted in the options table under the expected key.
	var stored model.Option
	require.NoError(t, model.DB.Where("key = ?", sidebarAdsOptionKey).First(&stored).Error)
	var storedAds SidebarAds
	require.NoError(t, common.UnmarshalJsonStr(stored.Value, &storedAds))
	assert.Equal(t, want, storedAds)
	assert.NotContains(t, stored.Value, "unknown_future_field")

	// In-memory map was updated through the shared option path.
	common.OptionMapRWMutex.RLock()
	inMemory := common.OptionMap[sidebarAdsOptionKey]
	common.OptionMapRWMutex.RUnlock()
	assert.Equal(t, stored.Value, inMemory)

	// Public read returns the same normalized payload.
	read := decodeSidebarAdsSuccess(t, sidebarAdsRequest(router, http.MethodGet, "", ""))
	assert.Equal(t, want, read)

	// The audit trail records the option key but never the ad content.
	var audit model.AuditLog
	require.NoError(t, model.LOG_DB.Where("action = ?", "option.update").Order("id desc").First(&audit).Error)
	assert.Contains(t, audit.Content, sidebarAdsOptionKey)
	assert.NotContains(t, audit.Content, "/img/a.png")
	assert.NotContains(t, audit.Content, exactText)
	auditJSON, err := common.Marshal(audit.Other)
	require.NoError(t, err)
	assert.Contains(t, string(auditJSON), sidebarAdsOptionKey)
	assert.NotContains(t, string(auditJSON), "/img/a.png")
	assert.NotContains(t, string(auditJSON), exactText)

	// A second, empty payload clears the configuration and keeps the 3-slot shape.
	cleared := decodeSidebarAdsSuccess(t, sidebarAdsRequest(router, http.MethodPut, rootToken, `{}`))
	assert.Equal(t, make([]SidebarAdsImage, 3), cleared.Images)
	assert.Equal(t, make([]SidebarAdsText, 3), cleared.Texts)
	assert.Empty(t, cleared.ManualExpires)
	assert.Empty(t, cleared.Rentable)
	read = decodeSidebarAdsSuccess(t, sidebarAdsRequest(router, http.MethodGet, "", ""))
	assert.Equal(t, cleared, read)
}

func TestSidebarAdsAuthorization(t *testing.T) {
	router := setupSidebarAdsTest(t)
	_, commonToken := createSidebarAdsSessionUser(t, "sidebar-ads-common", common.RoleCommonUser)
	_, adminToken := createSidebarAdsSessionUser(t, "sidebar-ads-admin", common.RoleAdminUser)
	_, rootToken := createSidebarAdsSessionUser(t, "sidebar-ads-root", common.RoleRootUser)
	validBody := `{"images":[{"image":"/img/a.png","url":"/go"}],"texts":[{"text":"hello","url":"/go"}],"manual_expires":{},"rentable":["image_1"]}`

	// Public read requires no authentication at all.
	for _, token := range []string{"", commonToken, adminToken, rootToken} {
		assert.Equal(t, http.StatusOK, sidebarAdsRequest(router, http.MethodGet, token, "").Code)
	}

	for _, tc := range []struct {
		name   string
		token  string
		status int
	}{
		{name: "anonymous", token: "", status: http.StatusUnauthorized},
		{name: "common user", token: commonToken, status: http.StatusForbidden},
		{name: "admin role below root", token: adminToken, status: http.StatusForbidden},
	} {
		t.Run(tc.name, func(t *testing.T) {
			recorder := sidebarAdsRequest(router, http.MethodPut, tc.token, validBody)
			assert.Equal(t, tc.status, recorder.Code, recorder.Body.String())
		})
	}

	// Denied writes left no stored option and no in-memory value.
	var optionCount int64
	require.NoError(t, model.DB.Model(&model.Option{}).Where("key = ?", sidebarAdsOptionKey).Count(&optionCount).Error)
	assert.Zero(t, optionCount)
	common.OptionMapRWMutex.RLock()
	_, present := common.OptionMap[sidebarAdsOptionKey]
	common.OptionMapRWMutex.RUnlock()
	assert.False(t, present)

	// Root can write, and a root write with invalid content still gets 400.
	recorder := sidebarAdsRequest(router, http.MethodPut, rootToken, validBody)
	require.Equal(t, http.StatusOK, recorder.Code, recorder.Body.String())
	data := decodeSidebarAdsSuccess(t, recorder)
	assert.Equal(t, SidebarAdsImage{Image: "/img/a.png", URL: "/go"}, data.Images[0])
	assert.Equal(t, SidebarAdsText{Text: "hello", URL: "/go"}, data.Texts[0])
	assert.Equal(t, []string{"image_1"}, data.Rentable)

	assert.Equal(t, http.StatusBadRequest, sidebarAdsRequest(router, http.MethodPut, rootToken, `{"rentable":["bogus"]}`).Code)
}
