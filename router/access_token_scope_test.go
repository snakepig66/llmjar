package router

import (
	"go/ast"
	"go/parser"
	"go/token"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"testing"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/middleware"
	"github.com/QuantumNous/new-api/service"
	"github.com/QuantumNous/new-api/service/authz"
	"github.com/gin-gonic/gin"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// accessTokenExemptRoutes are /api routes that never reach dashboard
// authentication, so a personal access token has no rule to satisfy there.
var accessTokenExemptRoutes = []string{
	// Anonymous pages and setup.
	"GET /api/setup",
	"POST /api/setup",
	"GET /api/status",
	"GET /api/uptime/status",
	"GET /api/notice",
	"GET /api/notices",
	"GET /api/sidebar-ads",
	"GET /api/user-agreement",
	"GET /api/privacy-policy",
	"GET /api/about",
	"GET /api/home_page_content",
	"GET /api/ratio_config",
	"GET /api/user/groups",

	// Anonymous account entry points.
	"GET /api/verification",
	"GET /api/reset_password",
	"POST /api/user/reset",
	"POST /api/user/register",
	"GET /api/user/login/encryption-key",
	"POST /api/user/login",
	"POST /api/user/login/2fa",
	"POST /api/user/login/verify",
	"POST /api/user/login/passkey/begin",
	"POST /api/user/login/passkey/finish",
	"POST /api/user/passkey/login/begin",
	"POST /api/user/passkey/login/finish",
	"GET /api/oauth/wechat",
	"GET /api/oauth/telegram/login",
	"GET /api/oauth/telegram/bind/:flow_token",

	// Browser session cookie endpoints.
	"POST /api/user/auth/refresh",
	"POST /api/user/auth/logout",

	// Payment callbacks.
	"POST /api/stripe/webhook",
	"POST /api/creem/webhook",
	"POST /api/waffo/webhook",
	"POST /api/waffo-pancake/webhook/:env",
	"POST /api/alipay/notify",
	"GET /api/user/epay/notify",
	"POST /api/user/epay/notify",
	"GET /api/subscription/epay/notify",
	"POST /api/subscription/epay/notify",
	"GET /api/subscription/epay/return",
	"POST /api/subscription/epay/return",

	// API key authentication (TokenAuthReadOnly).
	"GET /api/usage/token/",
	"GET /api/log/token",
}

// accessTokenHelperRoutes are declared through handlePermissionRoute outside
// channelPermissionRoutes.
var accessTokenHelperRoutes = map[string]authz.Permission{
	"GET /api/task_plugin_options": authz.TaskPluginBind,
	"GET /api/audit":               authz.AuditRead,
}

// accessTokenConditionalRoutes are declared token rules for routes that only
// exist when the marketplace module is enabled (MP_ENABLED=true). The test
// engine registers the API router without marketplace.Init, so these routes are
// absent there; TestApplicationAccessTokenScopes asserts the rules themselves.
var accessTokenConditionalRoutes = []string{
	"GET /api/marketplace/seller/applications",
	"POST /api/marketplace/seller/applications",
	"GET /api/marketplace/seller/applications/:id",
	"GET /api/marketplace/admin/applications",
	"POST /api/marketplace/admin/applications/:id/approve",
	"POST /api/marketplace/admin/applications/:id/reject",
}

func newAccessTokenScopeTestEngine(t *testing.T) *gin.Engine {
	t.Helper()
	gin.SetMode(gin.TestMode)
	engine := gin.New()
	// A permission route that is also in the static table panics here.
	require.NotPanics(t, func() {
		SetApiRouter(engine)
		SetDashboardRouter(engine)
		SetRelayRouter(engine)
		SetTaskPluginProtocolRouter(engine)
		SetVideoRouter(engine)
		SetTaskRouter(engine)
	})
	return engine
}

func TestAccessTokenRouteRulesCoverEveryDashboardRoute(t *testing.T) {
	engine := newAccessTokenScopeTestEngine(t)
	exempt := map[string]bool{}
	for _, key := range accessTokenExemptRoutes {
		exempt[key] = true
	}
	registered := map[string]bool{}
	panel := map[string]bool{}
	for _, route := range engine.Routes() {
		if !strings.HasPrefix(route.Path, "/api/") && !strings.HasPrefix(route.Path, "/pg/") {
			continue
		}
		key := route.Method + " " + route.Path
		registered[key] = true
		if !exempt[key] {
			panel[key] = true
		}
	}
	for _, key := range accessTokenExemptRoutes {
		assert.True(t, registered[key], "exempt route %s is no longer registered", key)
	}

	declared := map[string]int{}
	for _, key := range middleware.AccessTokenRouteRuleKeys() {
		declared[key]++
	}
	for key := range panel {
		assert.Equal(t, 1, declared[key], "panel route %s must be declared exactly once", key)
	}
	conditional := map[string]bool{}
	for _, key := range accessTokenConditionalRoutes {
		conditional[key] = true
	}
	for key := range declared {
		assert.True(t, panel[key] || conditional[key], "declared route %s is not a registered panel route", key)
	}

	permissionRoutes := map[string]authz.Permission{}
	for _, route := range channelPermissionRoutes {
		permissionRoutes[route.method+" "+joinPaths("/api/channel", route.path)] = route.permission
	}
	for key, permission := range accessTokenHelperRoutes {
		permissionRoutes[key] = permission
	}
	for key, permission := range permissionRoutes {
		rule, ok := middleware.AccessTokenRouteRule(key)
		require.True(t, ok, key)
		assert.Equal(t, "scope", rule.Kind(), key)
		assert.Equal(t, service.AccessTokenScopeOf(permission), rule.Scope(), key)
	}
}

func TestAccessTokenCatalogCoversEveryPermission(t *testing.T) {
	catalog := service.AccessTokenCatalog(1, common.RoleRootUser)
	scopes := map[string]bool{}
	resources := map[string]int{}
	for _, group := range catalog {
		for _, resource := range group.Resources {
			resources[resource.Resource]++
			for _, action := range resource.Actions {
				scopes[resource.Resource+":"+action.Action] = true
			}
		}
	}
	for _, permission := range authz.AllPermissions() {
		assert.True(t, scopes[service.AccessTokenScopeOf(permission)], "root catalog lacks %s", service.AccessTokenScopeOf(permission))
	}
	for resource, count := range resources {
		assert.Equal(t, 1, count, "resource %s appears in more than one catalog entry", resource)
	}
}

func TestSiteLedgerAccessTokenScopes(t *testing.T) {
	expected := map[string]string{
		"GET /api/site-ledger/categories":        "option:read",
		"POST /api/site-ledger/categories":       "option:write",
		"PUT /api/site-ledger/categories/:id":    "option:write",
		"DELETE /api/site-ledger/categories/:id": "option:write",
		"GET /api/site-ledger/entries":           "option:read",
		"POST /api/site-ledger/entries":          "option:write",
		"PUT /api/site-ledger/entries/:id":       "option:write",
		"DELETE /api/site-ledger/entries/:id":    "option:write",
		"GET /api/site-ledger/summary":           "option:read",
	}
	for key, scope := range expected {
		rule, ok := middleware.AccessTokenRouteRule(key)
		require.True(t, ok, "site ledger route %s has no access token rule", key)
		assert.Equal(t, "scope", rule.Kind(), key)
		assert.Equal(t, scope, rule.Scope(), key)
	}
}

func TestSidebarAdsAccessTokenScopes(t *testing.T) {
	assert.True(t, slices.Contains(accessTokenExemptRoutes, "GET /api/sidebar-ads"), "sidebar ads public read must be anonymous")
	_, declared := middleware.AccessTokenRouteRule("GET /api/sidebar-ads")
	assert.False(t, declared, "anonymous sidebar ads read must not carry a token rule")

	rule, ok := middleware.AccessTokenRouteRule("PUT /api/sidebar-ads")
	require.True(t, ok, "sidebar ads update route has no access token rule")
	assert.Equal(t, "scope", rule.Kind())
	assert.Equal(t, "option:write", rule.Scope())
}

func TestAdSlotsAccessTokenScopes(t *testing.T) {
	expected := map[string]string{
		"GET /api/user/ad-slots":                      "wallet:read",
		"GET /api/user/ad-slots/value":                "wallet:read",
		"GET /api/user/ad-slots/orders":               "wallet:read",
		"POST /api/user/ad-slots/orders":              "wallet:write",
		"PUT /api/user/ad-slots/orders/:id/materials": "wallet:write",
		"POST /api/user/ad-slots/orders/:id/cancel":   "wallet:write",
		"POST /api/user/ad-slots/metrics":             "wallet:write",
		"GET /api/admin/ad-slots/status":              "option:read",
		"PUT /api/admin/ad-slots/config":              "option:write",
		"GET /api/admin/ad-slots/orders":              "option:read",
		"POST /api/admin/ad-slots/orders/:id/approve": "option:write",
		"POST /api/admin/ad-slots/orders/:id/reject":  "option:write",
	}
	for key, scope := range expected {
		rule, ok := middleware.AccessTokenRouteRule(key)
		require.True(t, ok, "ad slots route %s has no access token rule", key)
		assert.Equal(t, "scope", rule.Kind(), key)
		assert.Equal(t, scope, rule.Scope(), key)
	}
}

func TestSCAccessTokenScopes(t *testing.T) {
	expected := map[string]string{
		"GET /api/user/sc":                           "wallet:read",
		"GET /api/user/sc/ledger":                    "wallet:read",
		"GET /api/user/sc-shop":                      "wallet:read",
		"POST /api/user/sc-shop/purchase":            "wallet:write",
		"GET /api/user/sc-shop/orders":               "wallet:read",
		"GET /api/admin/sc-shop/items":               "option:read",
		"POST /api/admin/sc-shop/items":              "option:write",
		"PUT /api/admin/sc-shop/items/:id":           "option:write",
		"DELETE /api/admin/sc-shop/items/:id":        "option:write",
		"GET /api/admin/sc-shop/orders":              "option:read",
		"POST /api/admin/sc-shop/orders/:id/fulfill": "option:write",
		"POST /api/admin/sc-shop/orders/:id/cancel":  "option:write",
		"POST /api/admin/sc/adjust":                  "option:write",
		"GET /api/growth/review-config":              "option:read",
		"PUT /api/growth/review-config":              "option:write",
	}
	for key, scope := range expected {
		rule, ok := middleware.AccessTokenRouteRule(key)
		require.True(t, ok, "SC route %s has no access token rule", key)
		assert.Equal(t, "scope", rule.Kind(), key)
		assert.Equal(t, scope, rule.Scope(), key)
	}
}

func TestDirectIPAccessTokenScopes(t *testing.T) {
	expected := map[string]string{
		"GET /api/user/direct-ip":                            "wallet:read",
		"GET /api/user/direct-ip/applications":               "wallet:read",
		"POST /api/user/direct-ip/applications":              "wallet:write",
		"POST /api/user/direct-ip/applications/:id/cancel":   "wallet:write",
		"GET /api/admin/direct-ip/config":                    "option:read",
		"PUT /api/admin/direct-ip/config":                    "option:write",
		"GET /api/admin/direct-ip/applications":              "option:read",
		"POST /api/admin/direct-ip/applications/:id/approve": "option:write",
		"POST /api/admin/direct-ip/applications/:id/reject":  "option:write",
	}
	for key, scope := range expected {
		rule, ok := middleware.AccessTokenRouteRule(key)
		require.True(t, ok, "direct IP route %s has no access token rule", key)
		assert.Equal(t, "scope", rule.Kind(), key)
		assert.Equal(t, scope, rule.Scope(), key)
	}
}

func TestInvoiceAccessTokenScopes(t *testing.T) {
	expected := map[string]string{
		"GET /api/user/invoices":                       "wallet:read",
		"GET /api/user/invoices/requests":              "wallet:read",
		"POST /api/user/invoices/requests":             "wallet:write",
		"POST /api/user/invoices/requests/:id/cancel":  "wallet:write",
		"GET /api/admin/invoices/config":               "option:read",
		"PUT /api/admin/invoices/config":               "option:write",
		"GET /api/admin/invoices/requests":             "option:read",
		"POST /api/admin/invoices/requests/:id/issue":  "option:write",
		"POST /api/admin/invoices/requests/:id/reject": "option:write",
	}
	for key, scope := range expected {
		rule, ok := middleware.AccessTokenRouteRule(key)
		require.True(t, ok, "invoice route %s has no access token rule", key)
		assert.Equal(t, "scope", rule.Kind(), key)
		assert.Equal(t, scope, rule.Scope(), key)
	}
}

func TestWAFAccessTokenScopes(t *testing.T) {
	expected := map[string]string{
		"GET /api/admin/waf/config":         "option:read",
		"PUT /api/admin/waf/config":         "option:write",
		"GET /api/admin/waf/bans":           "option:read",
		"POST /api/admin/waf/bans":          "option:write",
		"POST /api/admin/waf/bans/:id/lift": "option:write",
	}
	for key, scope := range expected {
		rule, ok := middleware.AccessTokenRouteRule(key)
		require.True(t, ok, "waf route %s has no access token rule", key)
		assert.Equal(t, "scope", rule.Kind(), key)
		assert.Equal(t, scope, rule.Scope(), key)
	}
}

func TestChannelReviewAccessTokenScopes(t *testing.T) {
	expected := map[string]string{
		"GET /api/channel-review/config":                 "option:read",
		"PUT /api/channel-review/config":                 "option:write",
		"GET /api/channel-review/removal-config":         "wallet:read",
		"POST /api/channel-review/reviews/:id/remove-sc": "wallet:write",
	}
	for key, scope := range expected {
		rule, ok := middleware.AccessTokenRouteRule(key)
		require.True(t, ok, "channel review route %s has no access token rule", key)
		assert.Equal(t, "scope", rule.Kind(), key)
		assert.Equal(t, scope, rule.Scope(), key)
	}
}

func TestApplicationAccessTokenScopes(t *testing.T) {
	expected := map[string]string{
		"GET /api/marketplace/seller/applications":             "profile:read",
		"POST /api/marketplace/seller/applications":            "profile:write",
		"GET /api/marketplace/seller/applications/:id":         "profile:read",
		"GET /api/marketplace/admin/applications":              "option:read",
		"POST /api/marketplace/admin/applications/:id/approve": "option:write",
		"POST /api/marketplace/admin/applications/:id/reject":  "option:write",
	}
	for key, scope := range expected {
		rule, ok := middleware.AccessTokenRouteRule(key)
		require.True(t, ok, "application route %s has no access token rule", key)
		assert.Equal(t, "scope", rule.Kind(), key)
		assert.Equal(t, scope, rule.Scope(), key)
	}
}

func TestGrowthAccessTokenScopes(t *testing.T) {
	expected := map[string]string{
		"GET /api/growth/tiers":              "wallet:read",
		"PUT /api/growth/tiers":              "option:write",
		"GET /api/user/growth":               "wallet:read",
		"GET /api/user/growth/history":       "wallet:read",
		"GET /api/user/growth/adjustments":   "wallet:read",
		"GET /api/growth/review-config":      "option:read",
		"PUT /api/growth/review-config":      "option:write",
		"POST /api/growth/adjust":            "option:write",
		"GET /api/growth/medals":             "option:read",
		"PUT /api/growth/medals":             "option:write",
		"GET /api/user/free-window":          "wallet:read",
		"POST /api/user/free-window/start":   "wallet:write",
		"GET /api/growth/free-window":        "option:read",
		"PUT /api/growth/free-window":        "option:write",
		"POST /api/growth/free-window/reset": "option:write",
		"GET /api/user/vanity":               "wallet:read",
		"GET /api/user/vanity/quote":         "wallet:read",
		"GET /api/user/vanity/showcase":      "wallet:read",
		"POST /api/user/vanity/purchase":     "wallet:write",
		"GET /api/growth/vanity-config":      "option:read",
		"PUT /api/growth/vanity-config":      "option:write",
	}
	for key, scope := range expected {
		rule, ok := middleware.AccessTokenRouteRule(key)
		require.True(t, ok, "growth route %s has no access token rule", key)
		assert.Equal(t, "scope", rule.Kind(), key)
		assert.Equal(t, scope, rule.Scope(), key)
	}
}

func TestLogAnalyticsAccessTokenScopes(t *testing.T) {
	expected := map[string]string{
		"GET /api/log/self/analytics": "usage:read",
		"GET /api/log/self/stat":      "usage:read",
		"GET /api/log/self":           "usage:read",
		"GET /api/log/self/export":    "usage:read",
	}
	for key, scope := range expected {
		rule, ok := middleware.AccessTokenRouteRule(key)
		require.True(t, ok, "log route %s has no access token rule", key)
		assert.Equal(t, "scope", rule.Kind(), key)
		assert.Equal(t, scope, rule.Scope(), key)
	}
}

func TestAccessTokenVerificationScopesAreAllListed(t *testing.T) {
	files, err := filepath.Glob("../service/*.go")
	require.NoError(t, err)
	fileSet := token.NewFileSet()
	var scopes []string
	for _, file := range files {
		if strings.HasSuffix(file, "_test.go") {
			continue
		}
		parsed, err := parser.ParseFile(fileSet, file, nil, 0)
		require.NoError(t, err)
		for _, declaration := range parsed.Decls {
			general, ok := declaration.(*ast.GenDecl)
			if !ok || general.Tok != token.CONST {
				continue
			}
			for _, spec := range general.Specs {
				value := spec.(*ast.ValueSpec)
				for i, name := range value.Names {
					if !strings.HasPrefix(name.Name, "VerificationScope") || i >= len(value.Values) {
						continue
					}
					literal, ok := value.Values[i].(*ast.BasicLit)
					require.True(t, ok, name.Name)
					scope, err := strconv.Unquote(literal.Value)
					require.NoError(t, err)
					scopes = append(scopes, scope)
				}
			}
		}
	}
	require.NotEmpty(t, scopes)
	for _, scope := range scopes {
		_, listed := service.AccessTokenVerificationScope(scope)
		assert.True(t, listed, "verification scope %s has no access token rule", scope)
	}
}
