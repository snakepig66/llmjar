import { copy } from '@/copy'

import type { ConsoleNavGroup } from './ConsoleSidebar'

/**
 * One grouped navigation for every console role, grouped by what the entry
 * does rather than by buyer/seller identity:
 * 0. 概览置顶，不带分组标题
 * 1. 使用: 密钥、调用记录与 Playground
 * 2. 分享: 未开通时是开通页，开通后是渠道列表，同一个入口
 * 3. 资金: 钱包与收益放在同一处，不再按身份切开
 * 4. 账号设置置底，同样不带分组标题
 * 管理员额外看到运营组。
 */
export function consoleGroups({
  sellerActive,
  isAdmin,
  isRoot = false,
  onboardingPending = false,
}: {
  sellerActive: boolean
  isAdmin: boolean
  isRoot?: boolean
  onboardingPending?: boolean
}): ConsoleNavGroup[] {
  const nav = copy.pages.console.nav
  const sellerNav = copy.pages.sellerCommon.nav

  return [
    {
      // 概览单独置顶，不需要分组标题。
      items: [{ to: '/console', label: nav.overview, exact: true }],
    },
    {
      label: '使用',
      items: [
        { to: '/console/keys', label: nav.keys },
        { to: '/console/records', label: nav.records },
        { to: '/console/analytics', label: nav.analytics },
        { to: '/console/reviews', label: nav.reviews },
        { to: '/console/ads', label: nav.ads },
        { to: '/console/sc-shop', label: nav.scShop },
        { to: '/console/direct-ip', label: nav.directIp },
        { to: '/playground', label: copy.nav.playground },
      ],
    },
    {
      label: '分享',
      items: [
        {
          to: '/console/listings',
          label: sellerNav.listings,
          iconKey: '/console/share',
          ...(onboardingPending && sellerActive ? { badge: sellerNav.onboardingBadge } : {}),
        },
        { to: '/console/applications', label: nav.applications },
      ],
    },
    {
      label: '资金',
      items: [
        { to: '/console/wallet', label: nav.wallet },
        { to: '/console/growth', label: nav.growth },
        { to: '/console/invoices', label: nav.invoices },
        { to: '/console/referrals', label: nav.referrals },
        { to: '/console/earnings', label: sellerNav.payouts },
      ],
    },
    ...(isAdmin
      ? [
          {
            label: '运营',
            collapsible: true,
            items: [
              // Live metrics, log lookup, user/top-up management and
              // redemption-code management are open to every administrator.
              { to: '/console/ops/live', label: '实时面板' },
              { to: '/console/ops/metrics', label: '运营看板' },
              { to: '/console/ops/logs', label: '日志排查' },
              { to: '/console/ops/users', label: '用户与充值' },
              {
                to: '/console/ops/redemptions',
                label: copy.pages.adminCommon.nav.redemptions,
              },
              { to: '/console/ops/gateway', label: '内置网关' },
              // Audit logs (authz AuditRead), supply, pricing, review, tools,
              // settings and task plugins are root-only on the API side;
              // showing them to a plain admin only leads to a 403 page, so
              // they are listed for root alone.
              ...(isRoot
                ? [
                    { to: '/console/ops/audit', label: copy.pages.adminCommon.nav.audit },
                    { to: '/console/ops/channels', label: '广场渠道' },
                    { to: '/console/ops/models', label: '供给与定价' },
                    { to: '/console/ops/plaza', label: '广场上架' },
                    { to: '/console/ops/review', label: '审核与风控' },
                    { to: '/console/ops/reviews', label: copy.pages.adminCommon.nav.reviews },
                    {
                      to: '/console/ops/growth-tiers',
                      label: copy.pages.adminCommon.nav.growthTiers,
                    },
                    { to: '/console/ops/notices', label: copy.pages.adminCommon.nav.notices },
                    {
                      to: '/console/ops/sidebar-ads',
                      label: copy.pages.adminCommon.nav.sidebarAds,
                    },
                    {
                      to: '/console/ops/ad-slots',
                      label: copy.pages.adminCommon.nav.adSlots,
                    },
                    {
                      to: '/console/ops/sc-shop',
                      label: copy.pages.adminCommon.nav.scShop,
                    },
                    {
                      to: '/console/ops/direct-ip',
                      label: copy.pages.adminCommon.nav.directIp,
                    },
                    {
                      to: '/console/ops/waf',
                      label: copy.pages.adminCommon.nav.waf,
                    },
                    { to: '/console/ops/tools', label: '团体工具' },
                    { to: '/console/ops/settings', label: '系统设置' },
                    { to: '/console/ops/task-plugins', label: '任务插件' },
                    {
                      to: '/console/ops/subscriptions',
                      label: copy.pages.adminCommon.nav.subscriptions,
                    },
                    {
                      to: '/console/ops/oauth-providers',
                      label: copy.pages.adminCommon.nav.oauthProviders,
                    },
                    { to: '/console/ops/orders', label: copy.pages.adminCommon.nav.orders },
                    {
                      to: '/console/ops/invoices',
                      label: copy.pages.adminCommon.nav.invoices,
                    },
                    {
                      to: '/console/ops/applications',
                      label: copy.pages.adminCommon.nav.applications,
                    },
                    {
                      to: '/console/ops/site-ledger',
                      label: copy.pages.adminCommon.nav.siteLedger,
                    },
                  ]
                : []),
            ],
          },
        ]
      : []),
    {
      // 账号设置单独置底；文档/模型市场已在全站顶栏，不在控制台重复。
      items: [{ to: '/console/account', label: nav.account }],
    },
  ]
}
