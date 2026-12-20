package router

import (
	"net/http"

	"github.com/QuantumNous/new-api/controller"
	"github.com/QuantumNous/new-api/marketplace"
	"github.com/QuantumNous/new-api/middleware"
	"github.com/QuantumNous/new-api/service/authz"

	// Import oauth package to register providers via init()
	_ "github.com/QuantumNous/new-api/oauth"

	"github.com/gin-contrib/gzip"
	"github.com/gin-gonic/gin"
)

func SetApiRouter(router *gin.Engine) {
	apiRouter := router.Group("/api")
	apiRouter.Use(middleware.RouteTag("api"))
	apiRouter.Use(gzip.Gzip(gzip.DefaultCompression))
	apiRouter.Use(middleware.AccessTokenAudit())
	apiRouter.Use(middleware.BodyStorageCleanup()) // 清理请求体存储
	apiRouter.Use(middleware.GlobalAPIRateLimit())
	anonymousRequestBodyLimit := middleware.AnonymousRequestBodyLimit()
	{
		apiRouter.GET("/setup", controller.GetSetup)
		apiRouter.POST("/setup", anonymousRequestBodyLimit, controller.PostSetup)
		apiRouter.GET("/status", controller.GetStatus)
		// MP-HOOK: marketplace console/status API (§4.4 H). Public: status +
		// model square; logged-in: buyer-key prefs, usage/share records, the
		// seller console and wallet; admin: price books, holidays, listing
		// review, payout approval, reversal and code de-anonymization.
		if marketplace.Enabled() {
			marketplace.RegisterRoutes(apiRouter)
			mpUser := apiRouter.Group("/marketplace", middleware.UserAuth())
			marketplace.RegisterKeyRoutes(mpUser)
			marketplace.RegisterRecordRoutes(mpUser)
			marketplace.RegisterSellerRoutes(mpUser)
			marketplace.RegisterSellerOnboardingRoutes(mpUser)
			marketplace.RegisterWalletRoutes(mpUser)
			marketplace.RegisterStatsRoutes(mpUser)
			marketplace.RegisterNotificationRoutes(mpUser)
			marketplace.RegisterReviewRoutes(mpUser)
			// 卖家申请中心 (ShareLLM Applications): certification/new_model/unban
			// requests under UserAuth.
			mpUser.GET("/seller/applications", controller.GetSellerApplications)
			mpUser.POST("/seller/applications", controller.CreateSellerApplication)
			mpUser.GET("/seller/applications/:id", controller.GetSellerApplication)
			mpAdmin := apiRouter.Group("/marketplace", middleware.RootAuth())
			marketplace.RegisterAdminRootRoutes(mpAdmin)
			// Operator review of seller applications. Approving or rejecting
			// only records the workflow decision; no listing status, pool model
			// or ban is changed automatically.
			mpAdmin.GET("/admin/applications", controller.AdminGetApplications)
			mpAdmin.POST("/admin/applications/:id/approve", controller.AdminApproveApplication)
			mpAdmin.POST("/admin/applications/:id/reject", controller.AdminRejectApplication)
			// 评价审核 (ShareLLM 渠道评价) is operator moderation: AdminAuth
			// admits admin and root, and the handlers re-check the role.
			mpReviewAdmin := apiRouter.Group("/marketplace", middleware.AdminAuth())
			marketplace.RegisterReviewAdminRoutes(mpReviewAdmin)
			// 认证池运营 (P5-C): AdminAuth establishes the dashboard session,
			// then each route requires its trust_pool action. A non-root
			// operator with a per-user grant can manage the pool without
			// gaining the root-only marketplace admin endpoints; root is a
			// superuser and still passes every action.
			mpTrustPool := apiRouter.Group("/marketplace", middleware.AdminAuth())
			for _, route := range marketplace.TrustPoolRoutes() {
				permission := authz.Permission{Resource: authz.ResourceTrustPool, Action: route.Action}
				middleware.DeclareAccessTokenPermissionRoute(route.Method, joinPaths(mpTrustPool.BasePath(), route.Path), permission)
				mpTrustPool.Handle(route.Method, route.Path, middleware.RequirePermission(permission), route.Handler)
			}
		}
		apiRouter.GET("/uptime/status", controller.GetUptimeKumaStatus)
		apiRouter.GET("/models", middleware.UserAuth(), controller.DashboardListModels)
		apiRouter.GET("/status/test", middleware.AdminAuth(), controller.TestStatus)
		apiRouter.GET("/notice", controller.GetNotice)
		apiRouter.GET("/notices", controller.GetSystemNotices)
		apiRouter.GET("/notices/unread-pinned", middleware.UserAuth(), controller.GetUnreadPinnedSystemNotices)
		apiRouter.POST("/notices/:id/pinned-read", middleware.UserAuth(), controller.MarkSystemNoticePinnedRead)
		apiRouter.GET("/sidebar-ads", middleware.DisableCache(), controller.GetSidebarAds)
		apiRouter.PUT("/sidebar-ads", middleware.RootAuth(), controller.UpdateSidebarAds)
		apiRouter.GET("/user-agreement", controller.GetUserAgreement)
		apiRouter.GET("/privacy-policy", controller.GetPrivacyPolicy)
		apiRouter.GET("/about", controller.GetAbout)
		//apiRouter.GET("/midjourney", controller.GetMidjourney)
		apiRouter.GET("/home_page_content", controller.GetHomePageContent)
		apiRouter.GET("/pricing", middleware.HeaderNavModuleAuth("pricing"), controller.GetPricing)
		perfMetricsRoute := apiRouter.Group("/perf-metrics")
		perfMetricsRoute.Use(middleware.HeaderNavModulePublicOrUserAuth("pricing"))
		{
			perfMetricsRoute.GET("/summary", controller.GetPerfMetricsSummary)
			perfMetricsRoute.GET("", controller.GetPerfMetrics)
		}
		apiRouter.GET("/rankings", middleware.HeaderNavModuleAuth("rankings"), controller.GetRankings)
		apiRouter.GET("/verification", middleware.EmailVerificationRateLimit(), middleware.TurnstileCheck(), controller.SendEmailVerification)
		apiRouter.GET("/reset_password", middleware.CriticalRateLimit(), middleware.TurnstileCheck(), controller.SendPasswordResetEmail)
		apiRouter.POST("/user/reset", middleware.CriticalRateLimit(), anonymousRequestBodyLimit, controller.ResetPassword)
		// OAuth routes - specific routes must come before :provider wildcard
		apiRouter.POST("/oauth/state", middleware.CriticalRateLimit(), middleware.DisableCache(), middleware.TryUserAuth(), anonymousRequestBodyLimit, controller.GenerateOAuthCode)
		apiRouter.POST("/oauth/email/bind/start", middleware.UserAuth(), middleware.CriticalRateLimit(), middleware.UserCriticalRateLimit("account-security"), middleware.EmailVerificationRateLimit(), middleware.DisableCache(), controller.EmailBindStart)
		apiRouter.POST("/oauth/email/bind/resend", middleware.UserAuth(), middleware.CriticalRateLimit(), middleware.UserCriticalRateLimit("account-security"), middleware.EmailVerificationRateLimit(), middleware.DisableCache(), controller.EmailBindResend)
		apiRouter.POST("/oauth/email/bind", middleware.UserAuth(), middleware.CriticalRateLimit(), middleware.UserCriticalRateLimit("account-security"), middleware.DisableCache(), controller.EmailBind)
		// WeChat uses its existing authorization-code service.
		apiRouter.GET("/oauth/wechat", middleware.CriticalRateLimit(), middleware.DisableCache(), controller.WeChatAuth)
		apiRouter.POST("/oauth/wechat/bind", middleware.UserAuth(), middleware.CriticalRateLimit(), controller.WeChatBind)
		apiRouter.GET("/oauth/telegram/login", middleware.CriticalRateLimit(), middleware.DisableCache(), controller.TelegramLegacyAuth)
		apiRouter.POST("/oauth/telegram/bind/start", middleware.UserAuth(), middleware.CriticalRateLimit(), middleware.DisableCache(), controller.TelegramLegacyAuth)
		apiRouter.GET("/oauth/telegram/bind/:flow_token", middleware.CriticalRateLimit(), middleware.DisableCache(), controller.TelegramLegacyAuth)
		// Standard OAuth providers (GitHub, Discord, OIDC, LinuxDO, Telegram) - unified route
		apiRouter.GET("/oauth/:provider", middleware.CriticalRateLimit(), middleware.DisableCache(), middleware.TryUserAuth(), controller.HandleOAuth)
		apiRouter.GET("/ratio_config", middleware.CriticalRateLimit(), controller.GetRatioConfig)

		apiRouter.POST("/stripe/webhook", anonymousRequestBodyLimit, controller.StripeWebhook)
		apiRouter.POST("/creem/webhook", anonymousRequestBodyLimit, controller.CreemWebhook)
		apiRouter.POST("/waffo/webhook", anonymousRequestBodyLimit, controller.WaffoWebhook)
		// :env separates test vs prod URLs so the operator can register each
		// in Pancake's matching webhook slot; handler enforces env match.
		apiRouter.POST("/waffo-pancake/webhook/:env", anonymousRequestBodyLimit, controller.WaffoPancakeWebhook)
		apiRouter.POST("/alipay/notify", anonymousRequestBodyLimit, controller.AlipayNotify)

		// Universal secure verification routes
		apiRouter.GET("/verify/methods", middleware.UserAuth(), middleware.DisableCache(), controller.GetVerificationMethods)
		apiRouter.POST("/verify", middleware.UserAuth(), middleware.CriticalRateLimit(), middleware.UserCriticalRateLimit("security-verification"), middleware.DisableCache(), controller.UniversalVerify)

		userRoute := apiRouter.Group("/user")
		{
			userRoute.POST("/auth/refresh", middleware.SessionCookieOriginGuard(), middleware.CriticalRateLimit(), middleware.DisableCache(), controller.RefreshAuth)
			userRoute.POST("/auth/logout", middleware.SessionCookieOriginGuard(), middleware.CriticalRateLimit(), middleware.DisableCache(), controller.AuthLogout)
			userRoute.POST("/register", middleware.CriticalRateLimit(), anonymousRequestBodyLimit, middleware.TurnstileCheck(), controller.Register)
			userRoute.GET("/login/encryption-key", middleware.DisableCache(), controller.GetPasswordEncryptionKey)
			userRoute.POST("/login", middleware.CriticalRateLimit(), middleware.DisableCache(), anonymousRequestBodyLimit, middleware.TurnstileCheck(), controller.Login)
			userRoute.POST("/login/2fa", middleware.CriticalRateLimit(), middleware.DisableCache(), anonymousRequestBodyLimit, controller.Verify2FALogin)
			userRoute.POST("/login/verify", middleware.CriticalRateLimit(), middleware.DisableCache(), anonymousRequestBodyLimit, controller.VerifyLogin)
			userRoute.POST("/login/passkey/begin", middleware.CriticalRateLimit(), middleware.DisableCache(), anonymousRequestBodyLimit, controller.LoginPasskeyBegin)
			userRoute.POST("/login/passkey/finish", middleware.CriticalRateLimit(), middleware.DisableCache(), anonymousRequestBodyLimit, controller.LoginPasskeyFinish)
			userRoute.POST("/passkey/login/begin", middleware.CriticalRateLimit(), middleware.DisableCache(), anonymousRequestBodyLimit, controller.PasskeyLoginBegin)
			userRoute.POST("/passkey/login/finish", middleware.CriticalRateLimit(), middleware.DisableCache(), anonymousRequestBodyLimit, controller.PasskeyLoginFinish)
			//userRoute.POST("/tokenlog", middleware.CriticalRateLimit(), controller.TokenLog)
			userRoute.POST("/epay/notify", anonymousRequestBodyLimit, controller.EpayNotify)
			userRoute.GET("/epay/notify", controller.EpayNotify)
			userRoute.GET("/groups", controller.GetUserGroups)

			selfRoute := userRoute.Group("/")
			selfRoute.Use(middleware.DisableCache(), middleware.UserAuth())
			{
				selfRoute.GET("/sessions", middleware.DisableCache(), controller.GetLoginSessions)
				selfRoute.DELETE("/sessions/:sid", middleware.DisableCache(), controller.DeleteLoginSession)
				selfRoute.POST("/sessions/revoke-others", middleware.DisableCache(), controller.RevokeOtherLoginSessions)
				selfRoute.GET("/self/groups", controller.GetUserGroups)
				selfRoute.GET("/self", controller.GetSelf)
				selfRoute.GET("/ip", controller.GetClientIP)
				selfRoute.GET("/models", controller.GetUserModels)
				selfRoute.PUT("/self", middleware.CriticalRateLimit(), middleware.DisableCache(), controller.UpdateSelf)
				selfRoute.DELETE("/self", middleware.DisableCache(), controller.DeleteSelf)
				accessTokenRoute := selfRoute.Group("/access_tokens")
				accessTokenRoute.Use(middleware.DisableCache())
				{
					accessTokenRoute.GET("", controller.ListAccessTokens)
					accessTokenRoute.GET("/catalog", controller.GetAccessTokenCatalog)
					accessTokenRoute.GET("/scopes", controller.GetAccessTokenScopes)
					accessTokenRoute.POST("", middleware.CriticalRateLimit(), middleware.UserCriticalRateLimit("access-token"), controller.CreateAccessToken)
					accessTokenRoute.PATCH("/:id", middleware.CriticalRateLimit(), middleware.UserCriticalRateLimit("access-token"), controller.UpdateAccessToken)
					accessTokenRoute.DELETE("/:id", middleware.CriticalRateLimit(), middleware.UserCriticalRateLimit("access-token"), controller.DeleteAccessToken)
					accessTokenRoute.DELETE("/legacy", middleware.CriticalRateLimit(), middleware.UserCriticalRateLimit("access-token"), controller.RevokeLegacyAccessToken)
				}
				selfRoute.GET("/passkey", controller.PasskeyStatus)
				selfRoute.POST("/passkey/register/begin", middleware.UserCriticalRateLimit("security-verification"), middleware.DisableCache(), controller.PasskeyRegisterBegin)
				selfRoute.POST("/passkey/register/finish", middleware.UserCriticalRateLimit("security-verification"), middleware.DisableCache(), controller.PasskeyRegisterFinish)
				selfRoute.POST("/passkey/verify/begin", middleware.UserCriticalRateLimit("security-verification"), middleware.DisableCache(), controller.PasskeyVerifyBegin)
				selfRoute.POST("/passkey/verify/finish", middleware.UserCriticalRateLimit("security-verification"), middleware.DisableCache(), controller.PasskeyVerifyFinish)
				selfRoute.DELETE("/passkey", middleware.DisableCache(), controller.PasskeyDelete)
				selfRoute.GET("/aff", controller.GetAffCode)
				selfRoute.GET("/aff/invitees", controller.GetAffInvitees)
				selfRoute.GET("/aff/bonus", controller.GetAffBonus)
				selfRoute.GET("/topup/info", controller.GetTopUpInfo)
				selfRoute.GET("/topup/self", controller.GetUserTopUps)
				selfRoute.POST("/topup", middleware.CriticalRateLimit(), controller.TopUp)
				selfRoute.POST("/pay", middleware.CriticalRateLimit(), controller.RequestEpay)
				selfRoute.POST("/amount", controller.RequestAmount)
				selfRoute.POST("/stripe/pay", middleware.CriticalRateLimit(), controller.RequestStripePay)
				selfRoute.POST("/stripe/amount", controller.RequestStripeAmount)
				selfRoute.POST("/creem/pay", middleware.CriticalRateLimit(), controller.RequestCreemPay)
				selfRoute.POST("/waffo/amount", controller.RequestWaffoAmount)
				selfRoute.POST("/waffo/pay", middleware.CriticalRateLimit(), controller.RequestWaffoPay)
				selfRoute.POST("/waffo-pancake/amount", controller.RequestWaffoPancakeAmount)
				selfRoute.POST("/waffo-pancake/pay", middleware.CriticalRateLimit(), controller.RequestWaffoPancakePay)
				selfRoute.POST("/alipay/pay", middleware.CriticalRateLimit(), controller.RequestAlipay)
				selfRoute.GET("/alipay/status", controller.GetAlipayTradeStatus)
				selfRoute.POST("/aff_transfer", middleware.UserCriticalRateLimit("aff-transfer"), controller.TransferAffQuota)
				selfRoute.PUT("/setting", controller.UpdateUserSetting)

				// 2FA routes
				selfRoute.GET("/2fa/status", controller.Get2FAStatus)
				selfRoute.POST("/2fa/setup", middleware.UserCriticalRateLimit("security-verification"), middleware.DisableCache(), controller.Setup2FA)
				selfRoute.POST("/2fa/enable", middleware.UserCriticalRateLimit("security-verification"), middleware.DisableCache(), controller.Enable2FA)
				selfRoute.POST("/2fa/disable", middleware.DisableCache(), controller.Disable2FA)
				selfRoute.POST("/2fa/backup_codes", middleware.DisableCache(), controller.RegenerateBackupCodes)

				// Password change via email
				selfRoute.POST("/password/email/code", middleware.CriticalRateLimit(), middleware.UserCriticalRateLimit("account-security"), middleware.EmailVerificationRateLimit(), controller.SendPasswordChangeEmailCode)
				selfRoute.POST("/password/email/reset", middleware.CriticalRateLimit(), middleware.UserCriticalRateLimit("account-security"), controller.ChangePasswordByEmail)

				// Check-in routes
				selfRoute.GET("/checkin", controller.GetCheckinStatus)
				selfRoute.POST("/checkin", middleware.TurnstileCheck(), controller.DoCheckin)

				// Sidebar ad slot rental: buyer orders and metrics.
				selfRoute.GET("/ad-slots", controller.GetAdSlots)
				selfRoute.GET("/ad-slots/value", controller.GetAdSlotValue)
				selfRoute.GET("/ad-slots/orders", controller.GetAdOrders)
				selfRoute.POST("/ad-slots/orders", controller.CreateAdOrder)
				selfRoute.PUT("/ad-slots/orders/:id/materials", controller.UpdateAdOrderMaterials)
				selfRoute.POST("/ad-slots/orders/:id/cancel", controller.CancelAdOrder)
				selfRoute.POST("/ad-slots/metrics", controller.ReportAdOrderMetrics)

				// SC credits and SC shop: user endpoints.
				selfRoute.GET("/sc", controller.GetSCAccount)
				selfRoute.GET("/sc/ledger", controller.GetSCLedger)
				selfRoute.GET("/sc-shop", controller.GetSCShop)
				selfRoute.POST("/sc-shop/purchase", controller.PurchaseSCShopItem)
				selfRoute.GET("/sc-shop/orders", controller.GetSCOrders)

				// IP direct connection: user applications.
				selfRoute.GET("/direct-ip", controller.GetDirectIP)
				selfRoute.GET("/direct-ip/applications", controller.GetDirectIPApplications)
				selfRoute.POST("/direct-ip/applications", controller.RequestDirectIPApplication)
				selfRoute.POST("/direct-ip/applications/:id/cancel", controller.CancelDirectIPApplication)

				// Invoices: user summary, requests and withdrawal.
				selfRoute.GET("/invoices", controller.GetUserInvoices)
				selfRoute.GET("/invoices/requests", controller.GetUserInvoiceRequests)
				selfRoute.POST("/invoices/requests", controller.CreateUserInvoiceRequest)
				selfRoute.POST("/invoices/requests/:id/cancel", controller.CancelUserInvoiceRequest)

				// Growth & benefits: growth value from successful top-ups and
				// operator adjustments, tier progress and the caller's own
				// top-up and adjustment history.
				selfRoute.GET("/growth", controller.GetUserGrowth)
				selfRoute.GET("/growth/history", controller.GetUserGrowthHistory)
				selfRoute.GET("/growth/adjustments", controller.GetUserGrowthAdjustments)
				// Weekly free-model window: the caller reads their own state and
				// opens the window; the operator configuration is under /growth.
				selfRoute.GET("/free-window", controller.GetFreeWindow)
				selfRoute.POST("/free-window/start", controller.StartFreeWindow)
				selfRoute.POST("/free-window/renew", controller.RenewFreeWindow)
				// Vanity numbers (渠道靓号): quote, buy for one of the caller's
				// channels, list the caller's own numbers and the public showcase.
				selfRoute.GET("/vanity/quote", controller.GetVanityQuote)
				selfRoute.GET("/vanity", controller.GetVanityNumbers)
				selfRoute.POST("/vanity/purchase", controller.PurchaseVanity)
				selfRoute.GET("/vanity/showcase", controller.GetVanityShowcase)

				// Custom OAuth bindings
				selfRoute.GET("/oauth/bindings", controller.GetUserOAuthBindings)
				selfRoute.DELETE("/oauth/bindings/:provider_id", controller.UnbindCustomOAuth)
			}

			adminRoute := userRoute.Group("/")
			adminRoute.Use(middleware.AdminAuth())
			{
				adminRoute.GET("/", controller.GetAllUsers)
				adminRoute.GET("/topup", controller.GetAllTopUps)
				adminRoute.POST("/topup/complete", controller.AdminCompleteTopUp)
				adminRoute.GET("/search", controller.SearchUsers)
				adminRoute.GET("/:id/oauth/bindings", controller.GetUserOAuthBindingsByAdmin)
				adminRoute.DELETE("/:id/oauth/bindings/:provider_id", controller.UnbindCustomOAuthByAdmin)
				adminRoute.DELETE("/:id/bindings/:binding_type", controller.AdminClearUserBinding)
				adminRoute.GET("/:id", controller.GetUser)
				adminRoute.POST("/", controller.CreateUser)
				adminRoute.POST("/manage", controller.ManageUser)
				adminRoute.PUT("/", controller.UpdateUser)
				adminRoute.DELETE("/:id", controller.DeleteUser)
				adminRoute.DELETE("/:id/reset_passkey", controller.AdminResetPasskey)

				// Admin 2FA routes
				adminRoute.GET("/2fa/stats", controller.Admin2FAStats)
				adminRoute.DELETE("/:id/2fa", controller.AdminDisable2FA)
			}
		}

		// Subscription billing (plans, purchase, admin management)
		subscriptionRoute := apiRouter.Group("/subscription")
		subscriptionRoute.Use(middleware.UserAuth())
		{
			subscriptionRoute.GET("/plans", controller.GetSubscriptionPlans)
			subscriptionRoute.GET("/self", controller.GetSubscriptionSelf)
			subscriptionRoute.PUT("/self/preference", controller.UpdateSubscriptionPreference)
			subscriptionRoute.POST("/balance/pay", middleware.CriticalRateLimit(), controller.SubscriptionRequestBalancePay)
			subscriptionRoute.POST("/epay/pay", middleware.CriticalRateLimit(), controller.SubscriptionRequestEpay)
			subscriptionRoute.POST("/stripe/pay", middleware.CriticalRateLimit(), controller.SubscriptionRequestStripePay)
			subscriptionRoute.POST("/creem/pay", middleware.CriticalRateLimit(), controller.SubscriptionRequestCreemPay)
			subscriptionRoute.POST("/waffo-pancake/pay", middleware.CriticalRateLimit(), controller.SubscriptionRequestWaffoPancakePay)
		}
		subscriptionAdminRoute := apiRouter.Group("/subscription/admin")
		subscriptionAdminRoute.Use(middleware.AdminAuth())
		{
			subscriptionAdminRoute.GET("/plans", controller.AdminListSubscriptionPlans)
			subscriptionAdminRoute.POST("/plans", controller.AdminCreateSubscriptionPlan)
			subscriptionAdminRoute.PUT("/plans/:id", controller.AdminUpdateSubscriptionPlan)
			subscriptionAdminRoute.PATCH("/plans/:id", controller.AdminUpdateSubscriptionPlanStatus)
			subscriptionAdminRoute.POST("/bind", controller.AdminBindSubscription)
			subscriptionAdminRoute.POST("/plans/:id/subscriptions/reset", controller.AdminResetPlanSubscriptions)

			// User subscription management (admin)
			subscriptionAdminRoute.GET("/users/:id/subscriptions", controller.AdminListUserSubscriptions)
			subscriptionAdminRoute.POST("/users/:id/subscriptions", controller.AdminCreateUserSubscription)
			subscriptionAdminRoute.POST("/users/:id/subscriptions/reset", controller.AdminResetUserSubscriptionsByPlan)
			subscriptionAdminRoute.POST("/user_subscriptions/:id/invalidate", controller.AdminInvalidateUserSubscription)
			subscriptionAdminRoute.DELETE("/user_subscriptions/:id", controller.AdminDeleteUserSubscription)
		}

		// Subscription payment callbacks (no auth)
		apiRouter.POST("/subscription/epay/notify", anonymousRequestBodyLimit, controller.SubscriptionEpayNotify)
		apiRouter.GET("/subscription/epay/notify", controller.SubscriptionEpayNotify)
		apiRouter.GET("/subscription/epay/return", controller.SubscriptionEpayReturn)
		apiRouter.POST("/subscription/epay/return", anonymousRequestBodyLimit, controller.SubscriptionEpayReturn)
		optionRoute := apiRouter.Group("/option")
		optionRoute.Use(middleware.RootAuth())
		{
			optionRoute.GET("/", controller.GetOptions)
			optionRoute.GET("/request_policy", controller.GetRequestPolicy)
			optionRoute.PATCH("/request_policy", controller.UpdateRequestPolicy)
			optionRoute.PUT("/", controller.UpdateOption)
			optionRoute.PUT("/passkey/domains", controller.UpdatePasskeyDomains)
			optionRoute.GET("/model_pricing", controller.GetModelPricingConfig)
			optionRoute.PATCH("/model_pricing", controller.UpdateModelPricingConfig)
			optionRoute.POST("/model_pricing/convert", controller.PreviewModelPricingConversion)
			optionRoute.POST("/model_pricing/preview", controller.PreviewModelPricing)
			optionRoute.POST("/payment_compliance", controller.ConfirmPaymentCompliance)
			optionRoute.GET("/channel_affinity_cache", controller.GetChannelAffinityCacheStats)
			optionRoute.GET("/cache_shave/stats", controller.GetCacheShaveStats)
			optionRoute.GET("/channel_token_stats", controller.GetChannelTokenStats)
			optionRoute.GET("/system-notices", controller.AdminGetSystemNotices)
			optionRoute.POST("/system-notices", controller.AdminCreateSystemNotice)
			optionRoute.PUT("/system-notices/:id", controller.AdminUpdateSystemNotice)
			optionRoute.PATCH("/system-notices/:id/pinned", controller.AdminUpdateSystemNoticePinned)
			optionRoute.DELETE("/system-notices/:id", controller.AdminDeleteSystemNotice)
			optionRoute.DELETE("/channel_affinity_cache", controller.ClearChannelAffinityCache)
			optionRoute.POST("/rest_model_ratio", controller.ResetModelRatio)
			optionRoute.GET("/waffo-pancake/catalog", controller.ListWaffoPancakeCatalog)
			optionRoute.POST("/waffo-pancake/pair", controller.CreateWaffoPancakePair)
			optionRoute.POST("/waffo-pancake/save", controller.SaveWaffoPancake)
			optionRoute.POST("/waffo-pancake/subscription-product", controller.CreateWaffoPancakeSubscriptionProduct)
			optionRoute.GET("/waffo-pancake/subscription-product-options", controller.ListWaffoPancakeSubscriptionProductOptions)
		}

		// Built-in Devin gateway console (operator session required); the page
		// proxies to the loopback panel that holds the upstream credentials.
		devinGatewayRoute := apiRouter.Group("/devin-gateway")
		devinGatewayRoute.Use(middleware.AdminAuth())
		{
			devinGatewayRoute.GET("/status", controller.GetDevinGatewayStatus)
			devinGatewayRoute.POST("/switch", controller.SwitchDevinGatewayModel)
		}

		// Custom OAuth provider management (root only)
		customOAuthRoute := apiRouter.Group("/custom-oauth-provider")
		customOAuthRoute.Use(middleware.RootAuth())
		{
			customOAuthRoute.POST("/discovery", controller.FetchCustomOAuthDiscovery)
			customOAuthRoute.GET("/", controller.GetCustomOAuthProviders)
			customOAuthRoute.GET("/:id", controller.GetCustomOAuthProvider)
			customOAuthRoute.POST("/", controller.CreateCustomOAuthProvider)
			customOAuthRoute.PUT("/:id", controller.UpdateCustomOAuthProvider)
			customOAuthRoute.DELETE("/:id", controller.DeleteCustomOAuthProvider)
		}
		// Site ledger: operator income/expense accounting, root only.
		siteLedgerRoute := apiRouter.Group("/site-ledger")
		siteLedgerRoute.Use(middleware.RootAuth())
		{
			siteLedgerRoute.GET("/categories", controller.GetSiteLedgerCategories)
			siteLedgerRoute.POST("/categories", controller.CreateSiteLedgerCategory)
			siteLedgerRoute.PUT("/categories/:id", controller.UpdateSiteLedgerCategory)
			siteLedgerRoute.DELETE("/categories/:id", controller.DeleteSiteLedgerCategory)
			siteLedgerRoute.GET("/entries", controller.GetSiteLedgerEntries)
			siteLedgerRoute.POST("/entries", controller.CreateSiteLedgerEntry)
			siteLedgerRoute.PUT("/entries/:id", controller.UpdateSiteLedgerEntry)
			siteLedgerRoute.DELETE("/entries/:id", controller.DeleteSiteLedgerEntry)
			siteLedgerRoute.GET("/summary", controller.GetSiteLedgerSummary)
		}
		// Sidebar ad slot rental operations: configuration, review and status.
		adSlotsAdminRoute := apiRouter.Group("/admin/ad-slots")
		adSlotsAdminRoute.Use(middleware.RootAuth())
		{
			adSlotsAdminRoute.GET("/status", controller.AdminGetAdSlotStatus)
			adSlotsAdminRoute.PUT("/config", controller.AdminUpdateAdSlotConfig)
			adSlotsAdminRoute.GET("/orders", controller.AdminGetAdOrders)
			adSlotsAdminRoute.POST("/orders/:id/approve", controller.AdminApproveAdOrder)
			adSlotsAdminRoute.POST("/orders/:id/reject", controller.AdminRejectAdOrder)
		}
		// SC credits and SC shop: operator management, root only.
		scShopAdminRoute := apiRouter.Group("/admin/sc-shop")
		scShopAdminRoute.Use(middleware.RootAuth())
		{
			scShopAdminRoute.GET("/items", controller.AdminListSCShopItems)
			scShopAdminRoute.POST("/items", controller.AdminCreateSCShopItem)
			scShopAdminRoute.PUT("/items/:id", controller.AdminUpdateSCShopItem)
			scShopAdminRoute.DELETE("/items/:id", controller.AdminDeleteSCShopItem)
			scShopAdminRoute.GET("/orders", controller.AdminGetSCOrders)
			scShopAdminRoute.POST("/orders/:id/fulfill", controller.AdminFulfillSCOrder)
			scShopAdminRoute.POST("/orders/:id/cancel", controller.AdminCancelSCOrder)
		}
		scAdminRoute := apiRouter.Group("/admin/sc")
		scAdminRoute.Use(middleware.RootAuth())
		{
			scAdminRoute.POST("/adjust", controller.AdminAdjustSC)
		}
		// IP direct connection: operator configuration and review, root only.
		directIPAdminRoute := apiRouter.Group("/admin/direct-ip")
		directIPAdminRoute.Use(middleware.RootAuth())
		{
			directIPAdminRoute.GET("/config", controller.AdminGetDirectIPConfig)
			directIPAdminRoute.PUT("/config", controller.AdminUpdateDirectIPConfig)
			directIPAdminRoute.GET("/applications", controller.AdminGetDirectIPApplications)
			directIPAdminRoute.POST("/applications/:id/approve", controller.AdminApproveDirectIPApplication)
			directIPAdminRoute.POST("/applications/:id/reject", controller.AdminRejectDirectIPApplication)
		}
		// Invoices: operator configuration, review and issuance, root only.
		invoiceAdminRoute := apiRouter.Group("/admin/invoices")
		invoiceAdminRoute.Use(middleware.RootAuth())
		{
			invoiceAdminRoute.GET("/config", controller.AdminGetInvoiceConfig)
			invoiceAdminRoute.PUT("/config", controller.AdminUpdateInvoiceConfig)
			invoiceAdminRoute.GET("/requests", controller.AdminGetInvoiceRequests)
			invoiceAdminRoute.POST("/requests/:id/issue", controller.AdminIssueInvoiceRequest)
			invoiceAdminRoute.POST("/requests/:id/reject", controller.AdminRejectInvoiceRequest)
		}
		// Local WAF IP ban ledger: operator configuration and ban management,
		// root only. Interception is enforced by middleware/waf.go; no external
		// firewall is called.
		wafAdminRoute := apiRouter.Group("/admin/waf")
		wafAdminRoute.Use(middleware.RootAuth())
		{
			wafAdminRoute.GET("/config", controller.AdminGetWAFConfig)
			wafAdminRoute.PUT("/config", controller.AdminUpdateWAFConfig)
			wafAdminRoute.GET("/bans", controller.AdminGetWAFBans)
			wafAdminRoute.POST("/bans", controller.AdminCreateWAFBan)
			wafAdminRoute.POST("/bans/:id/lift", controller.AdminLiftWAFBan)
		}
		growthRoute := apiRouter.Group("/growth")
		growthRoute.Use(middleware.RootAuth())
		{
			growthRoute.GET("/review-config", controller.GetReviewRewardConfig)
			growthRoute.PUT("/review-config", controller.UpdateReviewRewardConfig)
			// Growth tier configuration and manual growth adjustments are
			// operator-managed; the signed-in tier read is registered below
			// under UserAuth.
			growthRoute.PUT("/tiers", controller.UpdateGrowthTiers)
			growthRoute.POST("/adjust", controller.AdminAdjustGrowth)
			// Medals are display-only badges derived from the growth value; the
			// operator page reads the full list (disabled included) and saves it
			// as a whole, the caller reads them inside /api/user/growth.
			growthRoute.GET("/medals", controller.GetGrowthMedals)
			growthRoute.PUT("/medals", controller.UpdateGrowthMedals)
			// Free-model window configuration and the support reset. The caller
			// endpoints are registered under /api/user above.
			growthRoute.GET("/free-window", controller.GetFreeWindowConfig)
			growthRoute.PUT("/free-window", controller.UpdateFreeWindowConfig)
			growthRoute.POST("/free-window/reset", controller.ResetFreeWindow)
			growthRoute.GET("/vanity-config", controller.GetVanityConfig)
			growthRoute.PUT("/vanity-config", controller.UpdateVanityConfig)
		}
		apiRouter.GET("/growth/tiers", middleware.UserAuth(), controller.GetGrowthTiers)
		// Channel review removal: operator config (root only), the signed-in
		// removal settings read and the seller endpoint that hides a bad review
		// in exchange for SC.
		channelReviewConfigRoute := apiRouter.Group("/channel-review")
		channelReviewConfigRoute.Use(middleware.RootAuth())
		{
			channelReviewConfigRoute.GET("/config", controller.GetChannelReviewConfig)
			channelReviewConfigRoute.PUT("/config", controller.UpdateChannelReviewConfig)
		}
		channelReviewUserRoute := apiRouter.Group("/channel-review")
		channelReviewUserRoute.Use(middleware.UserAuth())
		{
			channelReviewUserRoute.GET("/removal-config", controller.GetChannelReviewRemovalConfig)
			channelReviewUserRoute.POST("/reviews/:id/remove-sc", controller.RemoveChannelReviewWithSC)
		}
		performanceRoute := apiRouter.Group("/performance")
		performanceRoute.Use(middleware.RootAuth())
		{
			performanceRoute.GET("/stats", controller.GetPerformanceStats)
			performanceRoute.DELETE("/disk_cache", controller.ClearDiskCache)
			performanceRoute.POST("/reset_stats", controller.ResetPerformanceStats)
			performanceRoute.POST("/gc", controller.ForceGC)
			performanceRoute.GET("/logs", controller.GetLogFiles)
			performanceRoute.DELETE("/logs", controller.CleanupLogFiles)
		}
		ratioSyncRoute := apiRouter.Group("/ratio_sync")
		ratioSyncRoute.Use(middleware.RootAuth())
		{
			ratioSyncRoute.GET("/channels", controller.GetSyncableChannels)
			ratioSyncRoute.POST("/fetch", controller.FetchUpstreamRatios)
		}
		taskPluginRoute := apiRouter.Group("/plugin/task")
		taskPluginRoute.Use(middleware.RootAuth())
		{
			taskPluginRoute.GET("", controller.ListTaskPlugins)
			taskPluginRoute.POST("", controller.UploadTaskPlugin)
			taskPluginRoute.PUT("", controller.UploadTaskPlugin)
			taskPluginRoute.GET("/runtime/status", controller.GetTaskPluginRuntime)
			taskPluginRoute.GET("/marketplace/sources", controller.GetTaskPluginMarketplaceSources)
			taskPluginRoute.PUT("/marketplace/sources", controller.UpdateTaskPluginMarketplaceSources)
			taskPluginRoute.GET("/:key", controller.GetTaskPlugin)
			taskPluginRoute.GET("/:key/icon", controller.GetTaskPluginIcon)
			taskPluginRoute.GET("/:key/versions", controller.GetTaskPluginVersions)
			taskPluginRoute.POST("/:key/activate", controller.ActivateTaskPlugin)
			taskPluginRoute.POST("/:key/status", controller.SetTaskPluginStatus)
			taskPluginRoute.POST("/:key/dryrun", controller.DryRunTaskPlugin)
			taskPluginRoute.DELETE("/:key/versions/:version", controller.DeleteTaskPluginVersion)
		}
		handlePermissionRoute(apiRouter.Group("", middleware.AdminAuth()), http.MethodGet, "/task_plugin_options", authz.TaskPluginBind, controller.GetTaskPluginOptions)
		registerChannelRoutes(apiRouter)
		registerAuthzRoutes(apiRouter)
		tokenRoute := apiRouter.Group("/token")
		tokenRoute.Use(middleware.UserAuth())
		tokenRoute.Use(middleware.TokenOperationAudit())
		{
			tokenRoute.GET("/", controller.GetAllTokens)
			tokenRoute.GET("/search", middleware.SearchRateLimit(), controller.SearchTokens)
			tokenRoute.GET("/auto-groups", controller.GetTokenAutoGroups)
			tokenRoute.GET("/:id", controller.GetToken)
			tokenRoute.POST("/:id/key", middleware.CriticalRateLimit(), middleware.DisableCache(), controller.GetTokenKey)
			tokenRoute.POST("/", controller.AddToken)
			tokenRoute.PUT("/", controller.UpdateToken)
			tokenRoute.DELETE("/:id", controller.DeleteToken)
			tokenRoute.POST("/batch", controller.DeleteTokenBatch)
			tokenRoute.POST("/batch/keys", middleware.CriticalRateLimit(), middleware.DisableCache(), controller.GetTokenKeysBatch)
		}

		usageRoute := apiRouter.Group("/usage")
		usageRoute.Use(middleware.CORS(), middleware.CriticalRateLimit())
		{
			tokenUsageRoute := usageRoute.Group("/token")
			tokenUsageRoute.Use(middleware.TokenAuthReadOnly())
			{
				tokenUsageRoute.GET("/", controller.GetTokenUsage)
			}
		}

		redemptionRoute := apiRouter.Group("/redemption")
		redemptionRoute.Use(middleware.AdminAuth())
		{
			redemptionRoute.GET("/", controller.GetAllRedemptions)
			redemptionRoute.GET("/search", controller.SearchRedemptions)
			redemptionRoute.GET("/:id", controller.GetRedemption)
			redemptionRoute.POST("/", controller.AddRedemption)
			redemptionRoute.POST("/batch", controller.DeleteRedemptionBatch)
			redemptionRoute.PUT("/", controller.UpdateRedemption)
			redemptionRoute.DELETE("/invalid", controller.DeleteInvalidRedemption)
			redemptionRoute.DELETE("/:id", controller.DeleteRedemption)
		}
		handlePermissionRoute(apiRouter.Group("", middleware.DisableCache(), middleware.AdminAuth()), http.MethodGet, "/audit", authz.AuditRead, controller.GetAuditLogs)
		apiRouter.GET("/audit/self", middleware.DisableCache(), middleware.UserAuth(), controller.GetAuditLogs)
		logRoute := apiRouter.Group("/log")
		logRoute.GET("/", middleware.AdminAuth(), controller.GetAllLogs)
		logRoute.GET("/payload", middleware.AdminAuth(), controller.GetPayloadLog)
		logRoute.GET("/payload/list", middleware.AdminAuth(), controller.ListPayloadLogs)
		logRoute.GET("/stat", middleware.AdminAuth(), controller.GetLogsStat)
		logRoute.GET("/self/stat", middleware.UserAuth(), controller.GetLogsSelfStat)
		logRoute.GET("/self/analytics", middleware.UserAuth(), controller.GetLogAnalytics)
		logRoute.GET("/channel_affinity_usage_cache", middleware.AdminAuth(), controller.GetChannelAffinityUsageCacheStats)
		logRoute.GET("/search", middleware.AdminAuth(), controller.SearchAllLogs)
		logRoute.GET("/self", middleware.UserAuth(), controller.GetUserLogs)
		logRoute.GET("/export", middleware.AdminAuth(), controller.ExportAllLogs)
		logRoute.GET("/self/export", middleware.UserAuth(), controller.ExportUserLogs)
		logRoute.GET("/self/search", middleware.UserAuth(), middleware.SearchRateLimit(), controller.SearchUserLogs)

		systemTaskRoute := apiRouter.Group("/system-task")
		systemTaskRoute.Use(middleware.RootAuth())
		{
			systemTaskRoute.POST("/log-cleanup", controller.CreateLogCleanupSystemTask)
			systemTaskRoute.GET("/list", controller.ListSystemTasks)
			systemTaskRoute.DELETE("/history", controller.DeleteSystemTaskHistory)
			systemTaskRoute.GET("/current", controller.GetCurrentSystemTask)
			systemTaskRoute.GET("/:task_id", controller.GetSystemTask)
		}
		systemInfoRoute := apiRouter.Group("/system-info")
		systemInfoRoute.Use(middleware.RootAuth())
		{
			systemInfoRoute.GET("/instances", controller.ListSystemInstances)
			systemInfoRoute.DELETE("/stale-instances", controller.DeleteStaleSystemInstances)
			systemInfoRoute.DELETE("/instances/:node_name", controller.DeleteStaleSystemInstance)
		}

		dataRoute := apiRouter.Group("/data")
		dataRoute.GET("/", middleware.AdminAuth(), controller.GetAllQuotaDates)
		dataRoute.GET("/users", middleware.AdminAuth(), controller.GetQuotaDatesByUser)
		dataRoute.GET("/self", middleware.UserAuth(), controller.GetUserQuotaDates)
		dataRoute.GET("/flow", middleware.AdminAuth(), controller.GetAllFlowQuotaDates)
		dataRoute.GET("/flow/self", middleware.UserAuth(), controller.GetUserFlowQuotaDates)

		logRoute.Use(middleware.CORS(), middleware.CriticalRateLimit())
		{
			logRoute.GET("/token", middleware.TokenAuthReadOnly(), controller.GetLogByKey)
		}
		groupRoute := apiRouter.Group("/group")
		groupRoute.Use(middleware.AdminAuth())
		{
			groupRoute.GET("/", controller.GetGroups)
		}

		prefillGroupRoute := apiRouter.Group("/prefill_group")
		prefillGroupRoute.Use(middleware.AdminAuth())
		{
			prefillGroupRoute.GET("/", controller.GetPrefillGroups)
			prefillGroupRoute.POST("/", controller.CreatePrefillGroup)
			prefillGroupRoute.PUT("/", controller.UpdatePrefillGroup)
			prefillGroupRoute.DELETE("/:id", controller.DeletePrefillGroup)
		}

		mjRoute := apiRouter.Group("/mj")
		mjRoute.GET("/self", middleware.UserAuth(), controller.GetUserMidjourney)
		mjRoute.GET("/", middleware.AdminAuth(), controller.GetAllMidjourney)

		taskRoute := apiRouter.Group("/task")
		{
			taskRoute.GET("/self", middleware.UserAuth(), controller.GetUserTask)
			taskRoute.GET("", middleware.AdminAuth(), controller.GetAllTask)
			taskRoute.GET("/:task_id/artifacts", middleware.UserAuth(), controller.GetDashboardTaskArtifacts)
		}

		vendorRoute := apiRouter.Group("/vendors")
		vendorRoute.Use(middleware.AdminAuth())
		{
			vendorRoute.POST("/operations/preview", controller.PreviewVendorOperation)
			vendorRoute.POST("/operations", controller.ApplyVendorOperation)
			vendorRoute.GET("/", controller.GetAllVendors)
			vendorRoute.GET("/search", controller.SearchVendors)
			vendorRoute.GET("/:id", controller.GetVendorMeta)
			vendorRoute.POST("/", controller.CreateVendorMeta)
			vendorRoute.PUT("/", controller.UpdateVendorMeta)
			vendorRoute.DELETE("/:id", controller.DeleteVendorMeta)
		}

		modelsRoute := apiRouter.Group("/models")
		modelsRoute.Use(middleware.AdminAuth())
		{
			modelsRoute.GET("/sync_upstream/preview", controller.SyncUpstreamPreview)
			modelsRoute.POST("/sync_upstream", controller.SyncUpstreamModels)
			modelsRoute.POST("/delete", controller.BatchDeleteModelMeta)
			modelsRoute.GET("/missing", controller.GetMissingModels)
			modelsRoute.GET("/", controller.GetAllModelsMeta)
			modelsRoute.GET("/search", controller.SearchModelsMeta)
			modelsRoute.GET("/:id", controller.GetModelMeta)
			modelsRoute.POST("/", controller.CreateModelMeta)
			modelsRoute.PUT("/", controller.UpdateModelMeta)
			modelsRoute.DELETE("/:id", controller.DeleteModelMeta)
		}

		// Deployments (model deployment management)
		deploymentsRoute := apiRouter.Group("/deployments")
		deploymentsRoute.Use(middleware.AdminAuth())
		{
			deploymentsRoute.GET("/settings", controller.GetModelDeploymentSettings)
			deploymentsRoute.POST("/settings/test-connection", controller.TestIoNetConnection)
			deploymentsRoute.GET("/", controller.GetAllDeployments)
			deploymentsRoute.GET("/search", controller.SearchDeployments)
			deploymentsRoute.POST("/test-connection", controller.TestIoNetConnection)
			deploymentsRoute.GET("/hardware-types", controller.GetHardwareTypes)
			deploymentsRoute.GET("/locations", controller.GetLocations)
			deploymentsRoute.GET("/available-replicas", controller.GetAvailableReplicas)
			deploymentsRoute.POST("/price-estimation", controller.GetPriceEstimation)
			deploymentsRoute.GET("/check-name", controller.CheckClusterNameAvailability)
			deploymentsRoute.POST("/", controller.CreateDeployment)

			deploymentsRoute.GET("/:id", controller.GetDeployment)
			deploymentsRoute.GET("/:id/logs", controller.GetDeploymentLogs)
			deploymentsRoute.GET("/:id/containers", controller.ListDeploymentContainers)
			deploymentsRoute.GET("/:id/containers/:container_id", controller.GetContainerDetails)
			deploymentsRoute.PUT("/:id", controller.UpdateDeployment)
			deploymentsRoute.PUT("/:id/name", controller.UpdateDeploymentName)
			deploymentsRoute.POST("/:id/extend", controller.ExtendDeployment)
			deploymentsRoute.DELETE("/:id", controller.DeleteDeployment)
		}
	}
}
