package router

import (
	"fmt"
	"net/http"
	"os"
	"strings"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/middleware"

	"github.com/gin-gonic/gin"
)

func SetRouter(router *gin.Engine, assets WebAssets) {
	// Local IP ban ledger enforcement. Registered before any route so it runs
	// ahead of authentication and business handlers; the middleware itself
	// limits interception to API and relay paths, and is a no-op when
	// waf.config is disabled.
	router.Use(middleware.WAF())
	SetApiRouter(router)
	SetDashboardRouter(router)
	SetRelayRouter(router)
	SetTaskPluginProtocolRouter(router)
	SetVideoRouter(router)
	SetTaskRouter(router)
	pluginDispatcher := SetPluginRouter(router)
	frontendBaseUrl := os.Getenv("FRONTEND_BASE_URL")
	if common.IsMasterNode && frontendBaseUrl != "" {
		frontendBaseUrl = ""
		common.SysLog(common.LogText("FRONTEND_BASE_URL is ignored on master node"))
	}
	if frontendBaseUrl == "" {
		// MP-HOOK: MP_FRONTEND=site switches the embedded frontend from the
		// upstream web/dist to the standalone site/dist. Unset/legacy keeps the
		// previous behaviour untouched.
		if strings.EqualFold(strings.TrimSpace(os.Getenv("MP_FRONTEND")), "site") {
			SetSiteWebRouter(router, assets, pluginDispatcher)
			SetOpsLegacyRouter(router, assets)
		} else {
			SetWebRouter(router, assets, pluginDispatcher)
		}
	} else {
		frontendBaseUrl = strings.TrimSuffix(frontendBaseUrl, "/")
		router.NoRoute(
			pluginDispatcher,
			middleware.RouteTag("web"),
			middleware.AccessTokenAudit(),
			func(c *gin.Context) {
				c.Redirect(http.StatusMovedPermanently, fmt.Sprintf("%s%s", frontendBaseUrl, c.Request.RequestURI))
			},
		)
	}
}
