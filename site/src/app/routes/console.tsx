import * as DialogPrimitive from '@radix-ui/react-dialog'
import { useQuery } from '@tanstack/react-query'
import { Link, Outlet, createFileRoute, useNavigate, redirect, useRouterState } from '@tanstack/react-router'
import { useEffect, useMemo, useRef, useState } from 'react'

import { ConsoleSidebar, getNavItemIcon, isConsoleNavItemActive, type ConsoleNavGroup } from '@/app/shell/ConsoleSidebar'
import { consoleGroups } from '@/app/shell/console-nav'
import { copy } from '@/copy'
import { walletQuery } from '@/features/console/api'
import { copyText } from '@/features/market/clipboard'
import { currentBaseUrl } from '@/features/market/url'
import { NotificationBell } from '@/features/notifications/NotificationBell'
import { meQuery } from '@/features/seller/api'
import { isSellerActive } from '@/features/seller/status'
import { ensureAuth, logout, useAuth } from '@/lib/auth'
import { formatYuan } from '@/lib/money'
import { Button, Logo, Segmented } from '@/ui'

export const Route = createFileRoute('/console')({
  beforeLoad: async ({ location }) => {
    const authenticated = await ensureAuth()
    if (!authenticated) {
      throw redirect({
        to: '/login',
        search: { redirect: location.href },
        replace: true,
      })
    }
  },
  component: ConsoleLayout,
})

const shell = copy.consoleShell

type RoleScope = 'buyer' | 'seller' | 'ops'

function inferRoleScope(pathname: string): RoleScope {
  if (pathname.startsWith('/console/ops')) return 'ops'
  if (
    pathname.startsWith('/console/listings') ||
    pathname.startsWith('/console/earnings') ||
    pathname.startsWith('/console/onboarding') ||
    pathname.startsWith('/console/applications')
  ) {
    return 'seller'
  }
  return 'buyer'
}

export function scopeGroups(
  allGroups: ConsoleNavGroup[],
  scope: RoleScope,
): ConsoleNavGroup[] {
  const overview = allGroups.find((g) => !g.label && g.items.some((i) => i.to === '/console'))
  const usage = allGroups.find((g) => g.label === '使用')
  const share = allGroups.find((g) => g.label === '分享')
  const funds = allGroups.find((g) => g.label === '资金')
  const ops = allGroups.find((g) => g.label === '运营')
  const account = allGroups.find((g) => !g.label && g.items.some((i) => i.to === '/console/account'))

  if (scope === 'ops' && ops) {
    return [
      { label: '运营', collapsible: false, items: ops.items },
      ...(account ? [account] : []),
    ]
  }

  if (scope === 'seller') {
    const sellerFunds = funds
      ? {
          ...funds,
          items: funds.items.filter(
            (i) =>
              i.to === '/console/earnings' ||
              i.to === '/console/wallet' ||
              i.to === '/console/growth' ||
              i.to === '/console/invoices',
          ),
        }
      : undefined
    return [
      ...(share ? [share] : []),
      ...(sellerFunds ? [sellerFunds] : []),
      ...(account ? [account] : []),
    ]
  }

  // Buyer scope: 概览 + 使用 (密钥/记录) + 钱包 + 账号设置
  const buyerFunds = funds
    ? {
        ...funds,
        items: funds.items.filter(
          (i) =>
            i.to === '/console/wallet' ||
            i.to === '/console/growth' ||
            i.to === '/console/invoices',
        ),
      }
    : undefined
  return [
    ...(overview ? [overview] : []),
    ...(usage ? [usage] : []),
    ...(buyerFunds ? [buyerFunds] : []),
    ...(account ? [account] : []),
  ]
}

function SidebarChrome({
  roleScope,
  onRoleChange,
  isAdmin,
  groups,
  onNavigate,
  userLabel,
  balanceLabel,
  onLogout,
  loggingOut,
}: {
  roleScope: RoleScope
  onRoleChange: (next: RoleScope) => void
  isAdmin: boolean
  groups: ConsoleNavGroup[]
  onNavigate?: () => void
  userLabel: string
  balanceLabel: string | null
  onLogout: () => void
  loggingOut: boolean
}) {
  const [copiedUrl, setCopiedUrl] = useState(false)
  const baseUrl = `${currentBaseUrl()}/v1`
  const shortHost = baseUrl.replace(/^https?:\/\//, '')

  async function copyEndpoint() {
    const ok = await copyText(baseUrl)
    if (!ok) return
    setCopiedUrl(true)
    window.setTimeout(() => setCopiedUrl(false), 1400)
  }

  const roleOptions = useMemo(
    () => [
      { value: 'buyer', label: shell.buyer },
      { value: 'seller', label: shell.seller },
      ...(isAdmin ? [{ value: 'ops', label: shell.groups.ops }] : []),
    ],
    [isAdmin],
  )

  return (
    <div className="flex h-full flex-col gap-5">
      {/* Brand + return to market */}
      <div className="flex items-center justify-between gap-2 px-1">
        <Link to="/" onClick={onNavigate} aria-label={copy.brand.name}>
          <Logo markSize={22} />
        </Link>
        <Link
          to="/models"
          onClick={onNavigate}
          className="inline-flex h-7 shrink-0 items-center rounded-full border border-line bg-surface px-2.5 text-caption font-medium text-ink-2 shadow-[0_1px_2px_rgba(15,23,42,0.04)] transition-colors hover:border-line-strong hover:text-ink"
        >
          ← 市场
        </Link>
      </div>

      {/* 3-Segment Role Switcher */}
      <Segmented
        size="sm"
        ariaLabel={shell.identityTitle}
        value={roleScope}
        onChange={(value) => onRoleChange(value as RoleScope)}
        options={roleOptions}
        className="grid w-full grid-flow-col auto-cols-fr"
      />

      {/* Scoped navigation groups */}
      <div className="min-h-0 flex-1 overflow-y-auto pr-0.5">
        <ConsoleSidebar groups={groups} onNavigate={onNavigate} />
      </div>

      {/* Pinned API Base URL & Account Summary */}
      <div className="mt-auto space-y-2.5 pt-2">
        <button
          type="button"
          onClick={() => void copyEndpoint()}
          title={`点击复制接口地址：${baseUrl}`}
          className="flex w-full items-center justify-between gap-2 rounded-[10px] border border-line bg-surface/85 px-3 py-2 text-left transition-colors hover:border-line-strong hover:bg-surface"
        >
          <span className="truncate font-mono text-[12px] text-ink-2">{shortHost}</span>
          <span className="shrink-0 text-caption font-medium text-brand-ink">
            {copiedUrl ? copy.common.copied : '复制'}
          </span>
        </button>

        <div className="rounded-xl border border-line bg-surface/90 p-3 shadow-[0_1px_3px_rgba(15,23,42,0.04)]">
          <div className="flex items-center gap-2.5">
            <span
              aria-hidden="true"
              className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-brand-soft text-meta font-semibold text-brand-ink"
            >
              {userLabel.slice(0, 1).toUpperCase()}
            </span>
            <div className="min-w-0 flex-1">
              <div className="truncate text-meta font-medium text-ink">{userLabel}</div>
              {balanceLabel ? (
                <div className="text-caption tabular-nums text-ink-3">{balanceLabel}</div>
              ) : null}
            </div>
            <Link
              to="/console/wallet"
              onClick={onNavigate}
              className="shrink-0 rounded-full bg-brand-soft px-2.5 py-1 text-caption font-medium text-brand-ink transition-colors hover:bg-brand hover:text-white"
            >
              充值
            </Link>
          </div>
          <div className="mt-2.5 flex items-center justify-between border-t border-line pt-2 text-caption">
            <Link
              to="/console/account"
              onClick={onNavigate}
              className="text-ink-3 transition-colors hover:text-ink"
            >
              {copy.pages.console.nav.account}
            </Link>
            <button
              type="button"
              disabled={loggingOut}
              onClick={onLogout}
              className="text-ink-3 transition-colors hover:text-danger disabled:opacity-50"
            >
              {copy.nav.logout}
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}

function ConsoleLayout() {
  const { user, isAdmin, isRoot, isLoggedIn } = useAuth()
  const navigate = useNavigate()
  const pathname = useRouterState({ select: (state) => state.location.pathname })
  const search = useRouterState({
    select: (state) => (state.location.search as Record<string, unknown>) ?? {},
  })
  const seller = useQuery({ ...meQuery(), enabled: isLoggedIn })
  const wallet = useQuery({ ...walletQuery(), enabled: isLoggedIn })
  const [menuOpen, setMenuOpen] = useState(false)
  const [loggingOut, setLoggingOut] = useState(false)
  const [roleScope, setRoleScope] = useState<RoleScope>(() => inferRoleScope(pathname))
  const mainRef = useRef<HTMLElement>(null)

  useEffect(() => {
    setMenuOpen(false)
    if (pathname !== '/console/account') {
      setRoleScope(inferRoleScope(pathname))
    }
  }, [pathname])

  useEffect(() => {
    mainRef.current?.scrollTo({ top: 0 })
  }, [pathname])

  const sellerActive = seller.data?.seller ? isSellerActive(seller.data.seller) : false
  const onboardingPending = seller.data?.seller?.progress
    ? !(
        seller.data.seller.progress.agreement_signed &&
        seller.data.seller.progress.payout_account_bound
      )
    : false

  const allGroups = useMemo(
    () => consoleGroups({ sellerActive, isAdmin, isRoot, onboardingPending }),
    [sellerActive, isAdmin, isRoot, onboardingPending],
  )
  const visibleGroups = useMemo(() => scopeGroups(allGroups, roleScope), [allGroups, roleScope])

  const activeGroup = allGroups.find((group) =>
    group.items.some((item) => isConsoleNavItemActive(pathname, search, item)),
  )
  const activeItem = activeGroup?.items.find((item) =>
    isConsoleNavItemActive(pathname, search, item),
  )
  const pageTitle = activeItem?.label ?? copy.pages.console.nav.overview
  const pageIcon = getNavItemIcon(activeItem ?? { to: pathname, label: '' })
  const userLabel = user?.display_name || user?.username || '开发者'
  const balanceLabel = wallet.data ? formatYuan(wallet.data.balance_micro, 2) : null

  function handleRoleChange(next: RoleScope) {
    setRoleScope(next)
    if (
      next === 'buyer' &&
      (pathname.startsWith('/console/listings') ||
        pathname.startsWith('/console/earnings') ||
        pathname.startsWith('/console/applications') ||
        pathname.startsWith('/console/ops'))
    ) {
      void navigate({ to: '/console' })
    } else if (
      next === 'seller' &&
      !pathname.startsWith('/console/listings') &&
      !pathname.startsWith('/console/earnings') &&
      !pathname.startsWith('/console/applications')
    ) {
      void navigate({ to: '/console/listings' })
    } else if (next === 'ops' && !pathname.startsWith('/console/ops')) {
      void navigate({ to: '/console/ops/live' })
    }
  }

  async function handleLogout() {
    setLoggingOut(true)
    try {
      await logout()
      await navigate({ to: '/' })
    } finally {
      setLoggingOut(false)
    }
  }

  function openCommandPalette() {
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', metaKey: true, bubbles: true }))
  }

  return (
    <div className="min-h-dvh bg-bg-subtle lg:h-dvh lg:overflow-hidden">
      <div className="mx-auto flex h-full w-full max-w-[1520px] flex-col lg:flex-row lg:gap-3 lg:p-3">
        {/* Left recessed platinum navigation rail */}
        <aside className="hidden w-[252px] shrink-0 flex-col px-2 py-2 lg:flex lg:h-full">
          <SidebarChrome
            roleScope={roleScope}
            onRoleChange={handleRoleChange}
            isAdmin={isAdmin}
            groups={visibleGroups}
            userLabel={userLabel}
            balanceLabel={balanceLabel}
            onLogout={() => void handleLogout()}
            loggingOut={loggingOut}
          />
        </aside>

        {/* Mobile navigation drawer */}
        <DialogPrimitive.Root open={menuOpen} onOpenChange={setMenuOpen}>
          <DialogPrimitive.Portal>
            <DialogPrimitive.Overlay className="dialog-overlay fixed inset-0 z-40 bg-ink/30 backdrop-blur-[3px] lg:hidden" />
            <DialogPrimitive.Content className="fixed inset-y-0 left-0 z-50 w-[290px] overflow-y-auto border-r border-line bg-bg-subtle p-5 shadow-2xl lg:hidden">
              <DialogPrimitive.Title className="sr-only">{shell.menuTitle}</DialogPrimitive.Title>
              <DialogPrimitive.Description className="sr-only">
                {shell.menuTitle}
              </DialogPrimitive.Description>
              <SidebarChrome
                roleScope={roleScope}
                onRoleChange={handleRoleChange}
                isAdmin={isAdmin}
                groups={visibleGroups}
                onNavigate={() => setMenuOpen(false)}
                userLabel={userLabel}
                balanceLabel={balanceLabel}
                onLogout={() => void handleLogout()}
                loggingOut={loggingOut}
              />
            </DialogPrimitive.Content>
          </DialogPrimitive.Portal>
        </DialogPrimitive.Root>

        {/* Right elevated white workspace stage */}
        <div className="console-stage flex min-w-0 flex-1 flex-col overflow-hidden lg:h-full lg:rounded-[20px]">
          <header className="sticky top-0 z-20 flex h-14 shrink-0 items-center justify-between gap-3 border-b border-line bg-surface/95 px-4 backdrop-blur-md sm:px-6 lg:px-8">
            <div className="flex min-w-0 items-center gap-2.5">
              <Button
                variant="secondary"
                size="sm"
                className="lg:hidden"
                onClick={() => setMenuOpen(true)}
              >
                {shell.menu}
              </Button>
              <div className="flex min-w-0 items-center gap-2 text-meta">
                <span className="hidden text-ink-3 sm:inline">控制台</span>
                {activeGroup?.label ? (
                  <>
                    <span className="hidden text-ink-3/60 sm:inline">/</span>
                    <span className="hidden text-ink-3 sm:inline">{activeGroup.label}</span>
                  </>
                ) : null}
                <span className="hidden text-ink-3/60 sm:inline">/</span>
                {pageIcon ? (
                  <span className="grid h-4 w-4 shrink-0 place-items-center text-brand" aria-hidden="true">
                    {pageIcon}
                  </span>
                ) : null}
                <span className="truncate font-medium text-ink">{pageTitle}</span>
              </div>
            </div>

            <div className="flex shrink-0 items-center gap-2">
              <button
                type="button"
                onClick={openCommandPalette}
                aria-label="打开全局搜索 (⌘K)"
                className="inline-flex h-8 items-center gap-2 rounded-full border border-line bg-bg-soft px-3 text-meta text-ink-3 transition-colors hover:border-line-strong hover:bg-surface hover:text-ink"
              >
                <svg width="14" height="14" viewBox="0 0 20 20" fill="none" aria-hidden="true">
                  <circle cx="9" cy="9" r="6" stroke="currentColor" strokeWidth="1.6" />
                  <path d="m13.5 13.5 3.5 3.5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
                </svg>
                <span className="hidden sm:inline">快速跳转</span>
                <kbd className="rounded bg-surface px-1.5 py-0.5 font-sans text-[11px] font-medium leading-none text-ink-3 ring-1 ring-line">
                  ⌘K
                </kbd>
              </button>

              <NotificationBell />
            </div>
          </header>

          <main
            ref={mainRef}
            className="min-w-0 flex-1 px-5 py-7 sm:px-8 lg:overflow-y-auto lg:overscroll-contain [scrollbar-gutter:stable] lg:px-10 lg:py-8"
          >
            <div className="mx-auto w-full max-w-[1080px]">
              <Outlet />
            </div>
          </main>
        </div>
      </div>
    </div>
  )
}
