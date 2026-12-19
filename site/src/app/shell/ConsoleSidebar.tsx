import { Link, useRouterState } from '@tanstack/react-router'
import { useEffect, useState, type ReactNode } from 'react'

import { copy } from '@/copy'
import { SidebarAds } from '@/features/ads/SidebarAds'
import { cn } from '@/lib/cn'
import { Icon } from '@/ui'

import { ThemeToggle } from './ThemeToggle'

export interface ConsoleNavItem {
  to: string
  search?: Record<string, unknown>
  label: string
  exact?: boolean
  icon?: ReactNode
  /** Icon lookup key when several items share the same route. */
  iconKey?: string
  external?: boolean
  /** Small trailing hint, e.g. unfinished onboarding. */
  badge?: string
}

export interface ConsoleNavGroup {
  /** Sections without a label render as a bare list (e.g. 概览). */
  label?: string
  collapsible?: boolean
  items: ConsoleNavItem[]
}

export function isConsoleNavItemActive(
  pathname: string,
  search: Record<string, unknown>,
  item: ConsoleNavItem,
): boolean {
  if (item.search?.view) {
    if (search.view !== item.search.view) return false
  } else if (item.to === '/console/records' && search.view === 'sales') {
    return false
  }
  if (item.exact) return pathname === item.to || pathname === `${item.to}/`
  return pathname === item.to || pathname.startsWith(`${item.to}/`)
}

export function getConsoleNavIcon(to: string): ReactNode {
  const norm = to.replace(/\/+$/, '')

  switch (norm) {
    case '/console':
      // 概览: 4-grid dashboard layout
      return (
        <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
          <rect x="3" y="3" width="5.5" height="5.5" rx="1.5" />
          <rect x="11.5" y="3" width="5.5" height="5.5" rx="1.5" />
          <rect x="3" y="11.5" width="5.5" height="5.5" rx="1.5" />
          <rect x="11.5" y="11.5" width="5.5" height="5.5" rx="1.5" />
        </svg>
      )

    case '/console/keys':
      // 令牌: Key
      return (
        <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
          <circle cx="7" cy="13" r="3.5" />
          <path d="M9.5 10.5 16 4" />
          <path d="m13.5 6.5 1.5 1.5" />
          <path d="m11.5 8.5 1.5 1.5" />
        </svg>
      )

    case '/console/records':
      // 调用日志: Document log lines
      return (
        <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
          <path d="M12.5 2.5H5.5a1.5 1.5 0 0 0-1.5 1.5v12a1.5 1.5 0 0 0 1.5 1.5h9a1.5 1.5 0 0 0 1.5-1.5V6.5L12.5 2.5Z" />
          <polyline points="12.5 2.5 12.5 6.5 16 6.5" />
          <line x1="7" y1="10.5" x2="13" y2="10.5" />
          <line x1="7" y1="13.5" x2="11" y2="13.5" />
        </svg>
      )

    case '/console/reviews':
      // 我的评价: A five-point star
      return (
        <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
          <path d="m10 2.8 2.2 4.5 4.9.7-3.5 3.5.8 4.9L10 14.1l-4.4 2.3.8-4.9L2.9 8l4.9-.7L10 2.8Z" />
        </svg>
      )

    case '/console/ads':
      // 我的广告: megaphone announcing a promotion
      return (
        <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
          <path d="M3 8.2v3.6l3 .6V7.6l-3 .6Z" />
          <path d="M6 7.6 15.5 4v12L6 12.4" />
          <path d="M8 12.7v3.1a1.2 1.2 0 0 0 2.3.4l1-2.5" />
          <path d="M17.5 8.5v3" />
        </svg>
      )

    case '/console/sc-shop':
      // SC 商店: a coin marked with an S
      return (
        <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
          <circle cx="10" cy="10" r="7" />
          <path d="M12.4 7.4H8.7a1.8 1.8 0 0 0 0 3.6h2.6a1.8 1.8 0 0 1 0 3.6H7.6" />
        </svg>
      )

    case '/console/records#sales':
      // 被调用记录: inbound calls (arrow into tray) — deliberately distinct
      // from the outbound 使用记录 document icon.
      return (
        <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
          <path d="M3 11.5v3A1.5 1.5 0 0 0 4.5 16h11a1.5 1.5 0 0 0 1.5-1.5v-3" />
          <path d="M10 3v7.5" />
          <polyline points="7 7.5 10 10.5 13 7.5" />
        </svg>
      )

    case '/playground':
      // Playground: speech bubble with a spark line
      return (
        <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
          <path d="M3 4.5h14A1.5 1.5 0 0 1 18.5 6v7a1.5 1.5 0 0 1-1.5 1.5H8.5L4 18v-3.5H3A1.5 1.5 0 0 1 1.5 13V6A1.5 1.5 0 0 1 3 4.5Z" />
          <path d="m6.5 9.5 2-2 2 2 2-2 2 2" />
        </svg>
      )

    case '/console/wallet':
      // 钱包与额度: Wallet / Card
      return (
        <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
          <rect x="2.5" y="4.5" width="15" height="11" rx="2" />
          <line x1="2.5" y1="8.5" x2="17.5" y2="8.5" />
          <circle cx="5.5" cy="12" r="0.75" fill="currentColor" />
        </svg>
      )

    case '/console/growth':
      // 成长与权益: a badge with an upward growth arrow
      return (
        <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
          <circle cx="10" cy="10" r="7.5" />
          <path d="M6.5 12.5 9 10l2 2 2.5-3" />
          <path d="M11.2 9h2.3v2.3" />
        </svg>
      )

    case '/console/onboarding':
      // 开通分享: flag / milestone
      return (
        <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
          <path d="M5 17.5V3" />
          <path d="M5 4h9.5l-2.2 3.2L14.5 10H5" />
        </svg>
      )

    case '/console/share':
    case '/console/listings':
      // 分享: Layers / Stack
      return (
        <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
          <polygon points="10 2.5 17 6.5 10 10.5 3 6.5 10 2.5" />
          <polyline points="3 10 10 14 17 10" />
          <polyline points="3 13.5 10 17.5 17 13.5" />
        </svg>
      )

    case '/console/earnings':
      // 收益与提现: Trending growth arrow
      return (
        <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
          <polyline points="17 5.5 11 11.5 7.5 8 2.5 13" />
          <polyline points="12.5 5.5 17 5.5 17 10" />
        </svg>
      )

    case '/console/referrals':
      // 邀请返利: share / referral nodes
      return (
        <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
          <circle cx="5.5" cy="10" r="2.5" />
          <circle cx="14.5" cy="4.5" r="2.5" />
          <circle cx="14.5" cy="15.5" r="2.5" />
          <path d="m7.7 8.8 4.1-3M7.7 11.2l4.1 3" />
        </svg>
      )

    case '/console/account':
      // 账户设置: User avatar
      return (
        <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
          <circle cx="10" cy="6.5" r="3.5" />
          <path d="M3.5 16.5a6.5 6.5 0 0 1 13 0" />
        </svg>
      )

    case '/console/analytics':
      // 用量分析: axes with a rising usage line
      return (
        <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
          <path d="M3.5 3.5v13h13" />
          <path d="m6 13 3-3.5 2.5 2L15 6.5" />
          <circle cx="12.7" cy="8.1" r="0.6" fill="currentColor" />
        </svg>
      )

    case '/console/ops/logs':
      // 运营调用记录: terminal prompt, distinct from the buyer-facing 使用记录 document
      return (
        <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
          <rect x="2.5" y="4" width="15" height="12" rx="2" />
          <polyline points="6 8 8.5 10.5 6 13" />
          <line x1="10.5" y1="13" x2="14" y2="13" />
        </svg>
      )

    case '/console/ops/payload-logs':
      // 明文日志: document with visible text lines
      return (
        <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
          <path d="M5 2.5h7l3 3v12H5z" />
          <polyline points="12 2.5 12 5.5 15 5.5" />
          <line x1="7.5" y1="9" x2="12.5" y2="9" />
          <line x1="7.5" y1="12" x2="12.5" y2="12" />
          <line x1="7.5" y1="15" x2="11" y2="15" />
        </svg>
      )

    case '/console/ops/channels':
      // 广场渠道: Sliders / Server rack
      return (
        <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
          <rect x="2.5" y="4" width="15" height="4.5" rx="1.5" />
          <rect x="2.5" y="11.5" width="15" height="4.5" rx="1.5" />
          <circle cx="6" cy="6.25" r="0.75" fill="currentColor" />
          <circle cx="6" cy="13.75" r="0.75" fill="currentColor" />
        </svg>
      )

    case '/console/ops/users':
      // 用户与充值: User avatar
      return (
        <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
          <circle cx="10" cy="6.5" r="3.5" />
          <path d="M3.5 16.5a6.5 6.5 0 0 1 13 0" />
        </svg>
      )

    case '/console/ops/settings':
      // 系统设置: Gear
      return (
        <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
          <circle cx="10" cy="10" r="2.5" />
          <path d="M10 2.5v2" />
          <path d="M10 15.5v2" />
          <path d="M2.5 10h2" />
          <path d="M15.5 10h2" />
          <path d="m4.7 4.7 1.4 1.4" />
          <path d="m13.9 13.9 1.4 1.4" />
          <path d="m15.3 4.7-1.4 1.4" />
          <path d="m6.1 13.9-1.4 1.4" />
        </svg>
      )

    case '/console/ops/models':
      // 模型目录: Database / Storage catalog
      return (
        <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
          <ellipse cx="10" cy="5" rx="6.5" ry="2.5" />
          <path d="M3.5 5v5c0 1.38 2.91 2.5 6.5 2.5s6.5-1.12 6.5-2.5V5" />
          <path d="M3.5 10v5c0 1.38 2.91 2.5 6.5 2.5s6.5-1.12 6.5-2.5V10" />
        </svg>
      )

    case '/console/ops/plaza':
      // 广场上架: Storefront / shelf
      return (
        <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
          <path d="M3 8V4.5A1.5 1.5 0 0 1 4.5 3h11A1.5 1.5 0 0 1 17 4.5V8" />
          <path d="M2.5 8h15l-1 2.5a2.5 2.5 0 0 1-4.5.4 2.5 2.5 0 0 1-4.4 0 2.5 2.5 0 0 1-4.6-.4L2.5 8Z" />
          <path d="M4.5 11.5v5A1.5 1.5 0 0 0 6 18h8a1.5 1.5 0 0 0 1.5-1.5v-5" />
          <path d="M8.5 18v-3.5h3V18" />
        </svg>
      )

    case '/console/ops/review':
      // 发布审核: Review check
      return (
        <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
          <rect x="3.5" y="3" width="13" height="14" rx="2" />
          <path d="m7 10 2 2 4-4" />
        </svg>
      )

    case '/console/ops/reviews':
      // 评价审核: Review card with a star
      return (
        <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
          <rect x="3.5" y="3" width="13" height="14" rx="2" />
          <path d="m10 6.8.9 1.9 2.1.3-1.5 1.4.4 2.1-1.9-1-1.9 1 .4-2.1-1.5-1.4 2.1-.3.9-1.9Z" />
        </svg>
      )

    case '/console/ops/metrics':
      // 平台大盘: Bar chart
      return (
        <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
          <line x1="4.5" y1="16.5" x2="4.5" y2="10" />
          <line x1="10" y1="16.5" x2="10" y2="4.5" />
          <line x1="15.5" y1="16.5" x2="15.5" y2="8" />
        </svg>
      )

    case '/console/ops/tools':
      // 工具与配置: Sliders
      return (
        <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
          <line x1="3" y1="6.5" x2="17" y2="6.5" />
          <line x1="3" y1="13.5" x2="17" y2="13.5" />
          <circle cx="7" cy="6.5" r="2" fill="currentColor" />
          <circle cx="13" cy="13.5" r="2" fill="currentColor" />
        </svg>
      )

    case '/console/ops/pricing':
      // 定价管理: Tag
      return (
        <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
          <path d="M10.5 2.5H4a1.5 1.5 0 0 0-1.5 1.5v6.5a1.5 1.5 0 0 0 .44 1.06l6.5 6.5a1.5 1.5 0 0 0 2.12 0l5.5-5.5a1.5 1.5 0 0 0 0-2.12l-6.5-6.5A1.5 1.5 0 0 0 10.5 2.5Z" />
          <circle cx="6.5" cy="6.5" r="1" fill="currentColor" />
        </svg>
      )

    case '/console/ops/risk':
      // 风控: Shield alert
      return (
        <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
          <path d="M10 2.5 3.5 5.5v5c0 4.25 2.75 8.25 6.5 9.5 3.75-1.25 6.5-5.25 6.5-9.5v-5L10 2.5Z" />
          <line x1="10" y1="7.5" x2="10" y2="11" />
          <circle cx="10" cy="13.5" r="0.75" fill="currentColor" />
        </svg>
      )

    case '/console/ops/trace':
      // 链路跟踪: Trace pulse
      return (
        <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
          <polyline points="2.5 10 6 10 8.5 4.5 11.5 15.5 14 10 17.5 10" />
        </svg>
      )

    case '/models':
      return (
        <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
          <ellipse cx="10" cy="5" rx="6.5" ry="2.5" />
          <path d="M3.5 5v5c0 1.38 2.91 2.5 6.5 2.5s6.5-1.12 6.5-2.5V5" />
          <path d="M3.5 10v5c0 1.38 2.91 2.5 6.5 2.5s6.5-1.12 6.5-2.5V10" />
        </svg>
      )

    case '/docs':
    case '/help':
      return (
        <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
          <circle cx="10" cy="10" r="7.5" />
          <path d="M7.5 7.5a2.5 2.5 0 0 1 4.5 1.25c0 1.5-2 2-2 3" />
          <circle cx="10" cy="14.5" r="0.75" fill="currentColor" />
        </svg>
      )

    case '/console/ops/trust-pool':
      // 信任池: Shield check
      return (
        <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
          <path d="M10 2.5 3.5 5.5v5c0 4.25 2.75 8.25 6.5 9.5 3.75-1.25 6.5-5.25 6.5-9.5v-5L10 2.5Z" />
          <path d="m7.5 10.5 2 2 3.5-3.5" />
        </svg>
      )

    case '/console/ops/gateway':
      // 内置网关: hub with two outbound links
      return (
        <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
          <rect x="3" y="3" width="5" height="5" rx="1.2" />
          <rect x="12" y="12" width="5" height="5" rx="1.2" />
          <path d="M8 5.5h4.5A2 2 0 0 1 14.5 7.5V12" />
          <path d="M5.5 8v4.5A2 2 0 0 0 7.5 14.5H12" />
        </svg>
      )

    case '/console/ops/oauth-providers':
      // OAuth 登录配置: key
      return (
        <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
          <circle cx="6.5" cy="13.5" r="3" />
          <path d="M8.7 11.3 16.5 3.5" />
          <path d="m13.5 6.5 2 2" />
          <path d="m11 9 1.6 1.6" />
        </svg>
      )

    case '/console/ops/notices':
      // 系统公告: megaphone
      return (
        <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
          <path d="M3 8.2v3.6l3 .6V7.6l-3 .6Z" />
          <path d="M6 7.6 15.5 4v12L6 12.4" />
          <path d="M8 12.7v3.1a1.2 1.2 0 0 0 2.3.4l1-2.5" />
          <path d="M17.5 8.5v3" />
        </svg>
      )

    case '/console/ops/sidebar-ads':
      // 侧栏广告: banner card with an image and two text lines
      return (
        <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
          <rect x="3" y="3.5" width="14" height="13" rx="2" />
          <rect x="5.5" y="6" width="9" height="4" rx="1" />
          <line x1="5.5" y1="12.2" x2="12.5" y2="12.2" />
          <line x1="5.5" y1="14.2" x2="10" y2="14.2" />
        </svg>
      )

    case '/console/ops/ad-slots':
      // 广告租位: megaphone with a rental clock
      return (
        <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
          <path d="M2.5 8v3.2l2.2.5V7.5l-2.2.5Z" />
          <path d="M4.7 7.5 11 4.5v10L4.7 11.5" />
          <path d="M6.5 12v2.4a1 1 0 0 0 2 .3l.7-1.9" />
          <circle cx="15.5" cy="12.5" r="3" />
          <path d="M15.5 11v1.8l1.2.8" />
        </svg>
      )

    case '/console/ops/sc-shop':
      // SC 商店运营: a shopping bag with a coin badge
      return (
        <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
          <path d="M4 7.5h12l-1 9H5l-1-9Z" />
          <path d="M7.2 7.5a2.8 2.8 0 0 1 5.6 0" />
          <circle cx="10" cy="12" r="2.2" />
          <path d="M10.8 10.9h-1.3a.7.7 0 0 0 0 1.4h1a.7.7 0 0 1 0 1.4H9.2" />
        </svg>
      )

    case '/console/direct-ip':
      // IP 直连: a globe with a direct connection arrow
      return (
        <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
          <circle cx="10" cy="10" r="6.5" />
          <path d="M3.5 10h13" />
          <path d="M10 3.5c1.8 1.8 2.7 4 2.7 6.5s-.9 4.7-2.7 6.5c-1.8-1.8-2.7-4-2.7-6.5S8.2 5.3 10 3.5Z" />
        </svg>
      )

    case '/console/ops/direct-ip':
      // IP 直连运营: two linked network nodes
      return (
        <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
          <circle cx="5" cy="5.5" r="2" />
          <circle cx="15" cy="14.5" r="2" />
          <path d="M6.7 6.4 9 8.7v3.3a2 2 0 0 0 2 2h1.8" />
          <path d="m11.2 11.8 2.2-.1-.1-2.2" />
        </svg>
      )

    case '/console/ops/waf':
      // WAF 封禁: shield with a blocked mark
      return (
        <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
          <path d="M10 2.5 3.5 5.5v5c0 4.25 2.75 8.25 6.5 9.5 3.75-1.25 6.5-5.25 6.5-9.5v-5L10 2.5Z" />
          <path d="m7.8 8 4.4 4.4M12.2 8l-4.4 4.4" />
        </svg>
      )

    case '/console/invoices':
      // 我的发票: receipt with a currency mark
      return (
        <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
          <path d="M4.5 3h11v14.5l-1.8-1.1-1.8 1.1-1.8-1.1-1.8 1.1-1.8-1.1-1.8 1.1V3Z" />
          <path d="M8.2 6 10 8l1.8-2" />
          <path d="M10 8v4.2" />
          <path d="M8 9.4h4M8 11.1h4" />
        </svg>
      )

    case '/console/applications':
      // 申请中心: document with a checkbox list
      return (
        <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
          <path d="M5.5 3h7l2.5 2.5V17H5.5A1.5 1.5 0 0 1 4 15.5V4.5A1.5 1.5 0 0 1 5.5 3Z" />
          <polyline points="12.5 3 12.5 5.5 15 5.5" />
          <path d="m7 9 1 1 1.8-2" />
          <line x1="11" y1="9.5" x2="13.2" y2="9.5" />
          <path d="m7 12.5 1 1 1.8-2" />
          <line x1="11" y1="13" x2="13.2" y2="13" />
        </svg>
      )

    case '/console/ops/invoices':
      // 发票审核: invoice document with a review stamp
      return (
        <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
          <path d="M5 2.5h7l3.5 3.5v11.5H5a1.5 1.5 0 0 1-1.5-1.5V4A1.5 1.5 0 0 1 5 2.5Z" />
          <polyline points="12 2.5 12 6 15.5 6" />
          <line x1="7" y1="8" x2="11" y2="8" />
          <line x1="7" y1="10.5" x2="9.5" y2="10.5" />
          <circle cx="13.8" cy="13.8" r="2.7" />
          <path d="m12.6 13.8 1 1 1.5-1.8" />
        </svg>
      )

    case '/console/ops/applications':
      // 申请审核: inbox tray with a review check
      return (
        <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
          <path d="M3.5 11.5 5.2 4.5h9.6l1.7 7" />
          <path d="M3.5 11.5v3A1.5 1.5 0 0 0 5 16h10a1.5 1.5 0 0 0 1.5-1.5v-3h-3.3a2.2 2.2 0 0 1-4.4 0H3.5Z" />
          <path d="m8 7.6 1.2 1.2 2-2" />
        </svg>
      )

    case '/console/ops/orders':
      // 支付订单: receipt with amount lines
      return (
        <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
          <path d="M5 2.5h10v15l-2-1.2-2 1.2-2-1.2-2 1.2-2-1.2V2.5Z" />
          <line x1="8" y1="6.5" x2="12" y2="6.5" />
          <line x1="8" y1="9.5" x2="12" y2="9.5" />
          <line x1="8" y1="12.5" x2="10.5" y2="12.5" />
        </svg>
      )

    case '/console/ops/site-ledger':
      // 站点账本: ledger book with written lines
      return (
        <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
          <path d="M4 3.5h9.5A2.5 2.5 0 0 1 16 6v10.5H6.5A2.5 2.5 0 0 1 4 14V3.5Z" />
          <path d="M4 14a2.5 2.5 0 0 1 2.5-2.5H16" />
          <line x1="7.5" y1="7" x2="12" y2="7" />
          <line x1="7.5" y1="9.5" x2="11" y2="9.5" />
        </svg>
      )

    case '/console/ops/redemptions':
      // 兑换码管理: ticket / voucher with a perforated stub
      return (
        <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
          <path d="M3 7.5A1.5 1.5 0 0 1 4.5 6h11A1.5 1.5 0 0 1 17 7.5v1a2 2 0 0 0 0 4v1A1.5 1.5 0 0 1 15.5 15h-11A1.5 1.5 0 0 1 3 13.5v-1a2 2 0 0 0 0-4v-1Z" />
          <path d="M9 7v.8M9 9.7v1M9 12.2v.8" />
          <path d="M11.5 9.5h2.5M11.5 11.5h2.5" />
        </svg>
      )

    case '/console/ops/growth-tiers':
      // 成长等级: ascending tier steps
      return (
        <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
          <path d="M2.5 16.5h3.5V13h3.5V9.5h3.5V6h3.5V2.5" />
          <path d="M2.5 16.5H17.5" />
        </svg>
      )

    case '/console/ops/audit':
      // 审计日志: clipboard with a clock badge
      return (
        <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
          <rect x="4" y="3.5" width="12" height="13" rx="1.5" />
          <path d="M7.5 7.5h5M7.5 10.2h3.2" />
          <circle cx="13" cy="13.2" r="2.7" />
          <path d="M13 12v1.3l.9.6" />
        </svg>
      )

    default:
      return null
  }
}

export function getNavItemIcon(item: ConsoleNavItem): ReactNode {
  return item.icon ?? getConsoleNavIcon(item.iconKey ?? item.to)
}

function SidebarNavLink({
  item,
  active,
  icon,
  onNavigate,
}: {
  item: ConsoleNavItem
  active: boolean
  icon: ReactNode
  onNavigate?: () => void
}) {
  const className = cn(
    'group flex h-9 items-center gap-2.5 rounded-[10px] px-3 text-body transition-[color,background-color,box-shadow]',
    active
      ? 'bg-surface font-medium text-brand-ink shadow-[0_1px_3px_rgba(15,23,42,0.07)] ring-1 ring-line/90'
      : 'text-ink-2 hover:bg-surface/75 hover:text-ink',
  )

  const content = (
    <>
      {icon ? (
        <span
          className={cn(
            'grid h-4 w-4 place-items-center shrink-0 transition-colors',
            active ? 'text-brand' : 'text-ink-3 group-hover:text-ink',
          )}
          aria-hidden="true"
        >
          {icon}
        </span>
      ) : null}
      <span className="truncate">{item.label}</span>
      {item.badge ? (
        <span className="ml-auto shrink-0 rounded-full bg-brand-soft px-1.5 py-0.5 text-caption font-medium text-brand-ink">
          {item.badge}
        </span>
      ) : null}
    </>
  )

  if (item.external) {
    return (
      <a href={item.to} onClick={onNavigate} className={className}>
        {content}
      </a>
    )
  }

  return (
    <Link
      to={item.to}
      search={item.search}
      onClick={onNavigate}
      aria-current={active ? 'page' : undefined}
      className={className}
    >
      {content}
    </Link>
  )
}

function CollapsibleNavGroup({
  group,
  pathname,
  search,
  onNavigate,
}: {
  group: ConsoleNavGroup
  pathname: string
  search: Record<string, unknown>
  onNavigate?: () => void
}) {
  const isCurrentGroupActive = group.items.some((item) =>
    isConsoleNavItemActive(pathname, search, item),
  )
  const [isOpen, setIsOpen] = useState(isCurrentGroupActive)

  useEffect(() => {
    if (isCurrentGroupActive) {
      setIsOpen(true)
    }
  }, [isCurrentGroupActive])

  return (
    <details
      className="group/details border-t border-line/60 pt-3"
      open={isOpen}
      onToggle={(e) => setIsOpen(e.currentTarget.open)}
    >
      <summary className="flex cursor-pointer select-none items-center justify-between px-3 text-caption font-medium uppercase tracking-[0.12em] text-ink-3 hover:text-ink">
        <span>{group.label}</span>
        <Icon
          name="chevron"
          size={14}
          className="text-ink-3 transition-transform group-open/details:rotate-180"
        />
      </summary>
      <div className="mt-2 flex flex-col gap-0.5">
        {group.items.map((item) => (
          <SidebarNavLink
            key={item.label + item.to}
            item={item}
            active={isConsoleNavItemActive(pathname, search, item)}
            icon={getNavItemIcon(item)}
            onNavigate={onNavigate}
          />
        ))}
      </div>
    </details>
  )
}

/**
 * One grouped navigation for buyer, seller and operator views. The layout
 * decides which groups exist (seller/admin gating); this component only
 * renders them, so desktop and the mobile drawer stay identical.
 */
export function ConsoleSidebar({
  groups,
  onNavigate,
}: {
  groups: ConsoleNavGroup[]
  onNavigate?: () => void
}) {
  const routerState = useRouterState({
    select: (state) => ({
      pathname: state.location.pathname,
      search: (state.location.search as Record<string, unknown>) ?? {},
    }),
  })
  const pathname = typeof routerState === 'string' ? routerState : (routerState?.pathname ?? '')
  const search =
    typeof routerState === 'object' && routerState && 'search' in routerState
      ? (routerState.search as Record<string, unknown>)
      : {}

  return (
    <div className="flex flex-col gap-6">
      <nav className="flex flex-col gap-6" aria-label="控制台导航">
        {groups.map((group) => {
          if (group.collapsible) {
            return (
              <CollapsibleNavGroup
                key={group.label ?? group.items[0]?.to}
                group={group}
                pathname={pathname}
                search={search}
                onNavigate={onNavigate}
              />
            )
          }

          return (
            <section key={group.label ?? group.items[0]?.to}>
              {group.label ? (
                <p className="px-3 text-caption font-medium uppercase tracking-[0.12em] text-ink-3">
                  {group.label}
                </p>
              ) : null}
              <div className={cn('flex flex-col gap-0.5', group.label && 'mt-1.5')}>
                {group.items.map((item) => (
                  <SidebarNavLink
                    key={item.label + item.to}
                    item={item}
                    active={isConsoleNavItemActive(pathname, search, item)}
                    icon={getNavItemIcon(item)}
                    onNavigate={onNavigate}
                  />
                ))}
              </div>
            </section>
          )
        })}
        <div className="flex items-center justify-between border-t border-line/60 px-3 pt-3">
          <span className="text-caption font-medium uppercase tracking-[0.12em] text-ink-3">
            {copy.nav.themeLabel}
          </span>
          <ThemeToggle />
        </div>
      </nav>
      <SidebarAds />
    </div>
  )
}
