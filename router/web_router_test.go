package router

import (
	"embed"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// The fixture tree mirrors the real layout: site/dist holds the SPA shell plus
// the plain-text AI-facing documents that must reach clients verbatim.
//
//go:embed site
var testWebFS embed.FS

func setupSiteRouter(t *testing.T) *gin.Engine {
	t.Helper()
	gin.SetMode(gin.TestMode)
	engine := gin.New()
	index, err := testWebFS.ReadFile("site/dist/index.html")
	require.NoError(t, err)
	SetSiteWebRouter(engine, WebAssets{
		SiteBuildFS:   testWebFS,
		SiteIndexPage: index,
	}, func(c *gin.Context) { c.Next() })
	return engine
}

func TestSiteStaticTextFilesBypassSpaFallback(t *testing.T) {
	engine := setupSiteRouter(t)

	cases := []struct {
		path        string
		wantBody    string
		wantTypeSub string
	}{
		{"/llms.txt", "# LLM Jar llms fixture", "text/plain"},
		{"/docs.md", "# docs fixture markdown", "text/markdown"},
		{"/docs/text.md", "# text chapter fixture", "text/markdown"},
	}
	for _, tc := range cases {
		recorder := httptest.NewRecorder()
		req := httptest.NewRequest(http.MethodGet, tc.path, nil)
		engine.ServeHTTP(recorder, req)

		assert.Equal(t, http.StatusOK, recorder.Code, "%s must not fall through to the SPA shell", tc.path)
		assert.Contains(t, recorder.Body.String(), tc.wantBody, "%s body", tc.path)
		assert.NotContains(t, recorder.Body.String(), "spa-index-fixture", "%s swallowed by SPA fallback", tc.path)
		assert.Contains(t, recorder.Header().Get("Content-Type"), tc.wantTypeSub, "%s content type", tc.path)
	}
}

func TestSiteSpaFallbackStillServesIndex(t *testing.T) {
	engine := setupSiteRouter(t)

	recorder := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodGet, "/console/ops/channels", nil)
	engine.ServeHTTP(recorder, req)

	assert.Equal(t, http.StatusOK, recorder.Code)
	assert.Contains(t, recorder.Body.String(), "spa-index-fixture")
}

func TestSiteApiPathsNeverReturnIndex(t *testing.T) {
	engine := setupSiteRouter(t)

	recorder := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodGet, "/api/definitely-not-a-route", nil)
	engine.ServeHTTP(recorder, req)

	assert.NotEqual(t, http.StatusOK, recorder.Code, "API misses must stay 404, not the SPA shell")
	assert.NotContains(t, recorder.Body.String(), "spa-index-fixture")
}
