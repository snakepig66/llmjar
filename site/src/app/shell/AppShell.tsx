import { useQuery } from '@tanstack/react-query'
import { Link, useNavigate, useRouterState } from '@tanstack/react-router'
import { useEffect, useState, type ReactNode } from 'react'

import { copy } from '@/copy'
import { PublicSidebarAds } from '@/features/ads/SidebarAds'
import { publicLiveStatsQuery } from '@/features/market/api'
import { UnreadPinnedBanner } from '@/features/notices/UnreadPinnedBanner'
import { AnnouncementBanner } from '@/features/notifications/AnnouncementBanner'
import { NotificationBell } from '@/features/notifications/NotificationBell'
import { logout, useAuth } from '@/lib/auth'
import { cn } from '@/lib/cn'
import { Button, Logo, buttonClasses } from '@/ui'

import { CommandPalette, useCommandPaletteShortcut } from './CommandPalette'
import { ThemeToggle } from './ThemeToggle'

type NavTo =
  | '/'
  | '/models'
  | '/playground'
  | '/docs'
  | '/leaderboard'
  | '/notices'
  | '/share'
  | '/console'

interface NavItemDef {
  to: NavTo
  label: string
  exact?: boolean
  search?: Record<string, unknown>
  /** On /models, distinguishes the official plaza view (true) from the market view (false). */
  official?: boolean
}

const navItems: NavItemDef[] = [
  { to: '/models', label: copy.nav.plaza, search: { official: true }, official: true },
  { to: '/models', label: copy.nav.models, official: false },
  { to: '/playground', label: copy.nav.playground },
  { to: '/leaderboard', label: copy.nav.leaderboard },
  { to: '/notices', label: copy.nav.notices },
  { to: '/docs', label: copy.nav.docs },
  { to: '/share', label: copy.nav.seller },
]

function useIsActive(item: NavItemDef): boolean {
  const pathname = useRouterState({ select: (state) => state.location.pathname })
  const search = useRouterState(
    { select: (state) => (state.location.search as Record<string, unknown>) ?? {} },
  )
  const { to, exact = false, official } = item
  const matched = exact ? pathname === to : pathname === to || pathname.startsWith(`${to}/`)
  if (!matched) return false
  if (official === undefined) return true
  const onOfficial = pathname === '/plaza' || search.official === true
  return official ? onOfficial : !onOfficial
}

/** Desktop nav item inside the floating capsule: elevated white pill when active. */
function NavItem({ item }: { item: NavItemDef }) {
  const active = useIsActive(item)

  return (
    <Link
      to={item.to}
      search={item.search}
      activeOptions={{ exact: true }}
      aria-current={active ? 'page' : undefined}
      className={cn(
        'inline-flex h-8 shrink-0 items-center whitespace-nowrap rounded-full px-3.5 text-meta font-medium transition-[color,background-color,box-shadow]',
        active
          ? 'bg-surface text-ink shadow-[0_1px_3px_rgba(15,23,42,0.08)] ring-1 ring-line/90'
          : 'text-ink-2 hover:text-ink',
      )}
    >
      {item.label}
    </Link>
  )
}

/** Mobile menu row: 44px tap target, soft pill when active. */
function MobileNavItem({
  item,
  onNavigate,
}: {
  item: NavItemDef
  onNavigate: () => void
}) {
  const active = useIsActive(item)

  return (
    <Link
      to={item.to}
      search={item.search}
      activeOptions={{ exact: true }}
      aria-current={active ? 'page' : undefined}
      onClick={onNavigate}
      className={cn(
        'flex h-11 items-center rounded-full px-4 text-body font-medium transition-colors',
        active ? 'bg-brand-soft text-brand-ink' : 'text-ink-2 hover:bg-bg-soft hover:text-ink',
      )}
    >
      {item.label}
    </Link>
  )
}

/**
 * Footers must not carry placeholder copy (§0). A company/ICP line only
 * renders when copy.ts holds a real value; the current 待定/待填 strings are
 * treated as empty until the operator fills them in.
 */
function realFooterValue(value: string | undefined): value is string {
  if (!value) return false
  const trimmed = value.trim()
  return trimmed.length > 0 && !/待定|待填/.test(trimmed)
}

function SearchTrigger({
  onClick,
  compact = false,
}: {
  onClick: () => void
  compact?: boolean
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label="打开全局搜索 (⌘K)"
      className={cn(
        'inline-flex items-center gap-2 rounded-full border border-line bg-bg-soft/80 text-meta text-ink-3 transition-colors hover:border-line-strong hover:bg-surface hover:text-ink',
        compact ? 'h-9 px-3' : 'h-8 px-3',
      )}
    >
      <svg width="14" height="14" viewBox="0 0 20 20" fill="none" aria-hidden="true">
        <circle cx="9" cy="9" r="6" stroke="currentColor" strokeWidth="1.6" />
        <path d="m13.5 13.5 3.5 3.5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
      </svg>
      <span className="hidden xl:inline whitespace-nowrap">快速搜索</span>
      <kbd className="rounded bg-surface px-1.5 py-0.5 font-sans text-[11px] font-medium leading-none text-ink-3 ring-1 ring-line">
        ⌘K
      </kbd>
    </button>
  )
}

export function AppShell({ children }: { children: ReactNode }) {
  const { user, isLoggedIn } = useAuth()
  const navigate = useNavigate()
  const pathname = useRouterState({ select: (state) => state.location.pathname })
  const [signingOut, setSigningOut] = useState(false)
  const [menuOpen, setMenuOpen] = useState(false)
  const palette = useCommandPaletteShortcut()

  // The console is a full-height floating inset workspace with its own
  // recessed navigation rail and stage header; dropping the public topbar
  // prevents double-chrome headers on desktop and mobile.
  const isAppArea = pathname === '/console' || pathname.startsWith('/console/')

  const liveStats = useQuery({
    ...publicLiveStatsQuery(),
    enabled: !isAppArea,
    staleTime: 30_000,
  })
  const slaPercent =
    liveStats.data && liveStats.data.success_rate_milli >= 0
      ? `${(liveStats.data.success_rate_milli / 10).toFixed(2).replace(/\.00$/, '')}% SLA`
      : null

  useEffect(() => {
    setMenuOpen(false)
  }, [pathname])

  async function handleLogout() {
    setSigningOut(true)
    try {
      await logout()
      await navigate({ to: '/' })
    } finally {
      setSigningOut(false)
    }
  }

  const company = realFooterValue(copy.footer.company)
  const icp = realFooterValue(copy.footer.icp)

  if (isAppArea) {
    return (
      <div className="min-h-dvh bg-bg-subtle">
        <CommandPalette open={palette.open} onOpenChange={palette.setOpen} />
        <AnnouncementBanner />
        <UnreadPinnedBanner />
        {children}
      </div>
    )
  }

  return (
    <div className="flex min-h-dvh flex-col">
      <CommandPalette open={palette.open} onOpenChange={palette.setOpen} />

      <header className="sticky top-0 z-30 pt-3 sm:pt-4">
        <div className="mx-auto flex max-w-[1240px] items-center justify-between gap-4 px-4 sm:px-6">
          <Link
            to="/"
            aria-label={copy.brand.name}
            className="shrink-0 rounded-full px-1 py-1 transition-opacity hover:opacity-90"
          >
            <Logo />
          </Link>

          {/* Desktop unified floating frosted capsule */}
          <div className="pill-nav-shell hidden items-center gap-1.5 rounded-full p-1.5 lg:flex">
            <nav className="flex items-center gap-0.5" aria-label={copy.nav.ariaMain}>
              {navItems.map((item) => (
                <NavItem key={item.label} item={item} />
              ))}
            </nav>

            <span className="mx-1 h-4 w-px bg-line" aria-hidden="true" />

            {slaPercent ? (
              <span
                className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-full bg-bg-soft px-2.5 text-caption font-medium tabular-nums text-ink-2 ring-1 ring-line/70"
                title="平台实时请求可用率"
              >
                <span className="h-1.5 w-1.5 rounded-full bg-[var(--color-ok)]" aria-hidden="true" />
                {slaPercent}
              </span>
            ) : null}

            <SearchTrigger onClick={() => palette.setOpen(true)} />
            <ThemeToggle />

            {isLoggedIn ? (
              <div className="flex items-center gap-1 pl-0.5">
                <NotificationBell />
                <Link
                  to="/console"
                  className={buttonClasses('primary', 'sm', 'rounded-full px-4')}
                >
                  进入{copy.nav.console} →
                </Link>
                <Button
                  variant="ghost"
                  size="sm"
                  className="rounded-full px-2.5 text-ink-3"
                  loading={signingOut}
                  onClick={() => void handleLogout()}
                  title={user?.display_name || user?.username}
                >
                  {copy.nav.logout}
                </Button>
              </div>
            ) : (
              <div className="flex items-center gap-1 pl-0.5">
                <Link
                  to="/login"
                  className="inline-flex h-8 items-center rounded-full px-3 text-meta font-medium text-ink-2 transition-colors hover:bg-bg-soft hover:text-ink"
                >
                  {copy.nav.login}
                </Link>
                <Link
                  to="/register"
                  className={buttonClasses('primary', 'sm', 'rounded-full px-4')}
                >
                  {copy.nav.register} →
                </Link>
              </div>
            )}
          </div>

          {/* Mobile / Tablet compact bar */}
          <div className="pill-nav-shell flex items-center gap-1.5 rounded-full p-1 lg:hidden">
            <SearchTrigger compact onClick={() => palette.setOpen(true)} />
            <ThemeToggle />
            {isLoggedIn ? <NotificationBell /> : null}
            <button
              type="button"
              aria-label={copy.nav.ariaMobile}
              aria-expanded={menuOpen}
              aria-controls="mobile-nav"
              onClick={() => setMenuOpen((open) => !open)}
              className="grid h-9 w-9 place-items-center rounded-full text-ink-2 transition-colors hover:bg-bg-soft hover:text-ink"
            >
              <svg width="18" height="18" viewBox="0 0 20 20" fill="none" aria-hidden="true">
                {menuOpen ? (
                  <path d="M4 4l12 12M16 4L4 16" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
                ) : (
                  <path d="M3 6h14M3 10h14M3 14h14" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
                )}
              </svg>
            </button>
          </div>
        </div>

        {menuOpen ? (
          <div id="mobile-nav" className="mx-auto mt-2 max-w-[1240px] px-4 sm:px-6 lg:hidden">
            <nav
              className="glass-strong flex flex-col gap-1 rounded-2xl p-3"
              aria-label={copy.nav.ariaMobile}
            >
              {navItems.map((item) => (
                <MobileNavItem key={item.label} item={item} onNavigate={() => setMenuOpen(false)} />
              ))}
              {isLoggedIn ? (
                <MobileNavItem
                  item={{ to: '/console', label: copy.nav.console }}
                  onNavigate={() => setMenuOpen(false)}
                />
              ) : null}

              <div className="mt-2 flex items-center gap-2 border-t border-line px-2 pt-3">
                {isLoggedIn ? (
                  <>
                    <span className="min-w-0 flex-1 truncate text-meta text-ink-3">
                      {user?.display_name || user?.username}
                    </span>
                    <Button
                      variant="secondary"
                      size="sm"
                      loading={signingOut}
                      onClick={() => void handleLogout()}
                    >
                      {copy.nav.logout}
                    </Button>
                  </>
                ) : (
                  <>
                    <Link
                      to="/login"
                      onClick={() => setMenuOpen(false)}
                      className="inline-flex h-9 flex-1 items-center justify-center rounded-full border border-line bg-surface px-3 text-body font-medium text-ink-2 transition-colors hover:text-ink"
                    >
                      {copy.nav.login}
                    </Link>
                    <Link
                      to="/register"
                      onClick={() => setMenuOpen(false)}
                      className={buttonClasses('primary', 'sm', 'flex-1 rounded-full')}
                    >
                      {copy.nav.register}
                    </Link>
                  </>
                )}
              </div>
            </nav>
          </div>
        ) : null}
      </header>

      <AnnouncementBanner />
      <UnreadPinnedBanner />

      <main className="flex-1 overflow-x-clip">{children}</main>

      <PublicSidebarAds />

      <footer className="border-t border-line bg-surface/70">
        <div className="mx-auto flex max-w-[1240px] flex-col gap-3 px-5 py-8 text-meta text-ink-3 sm:flex-row sm:items-center sm:justify-between sm:px-6">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
            <span>{copy.footer.copyright}</span>
            {company ? <span>{copy.footer.company}</span> : null}
            {icp ? <span>{copy.footer.icp}</span> : null}
          </div>
          <div className="flex items-center gap-5">
            <Link to="/notices" className="text-ink-2 transition-colors hover:text-ink">
              {copy.footer.notices}
            </Link>
            <Link to="/about" className="text-ink-2 transition-colors hover:text-ink">
              {copy.footer.trust}
            </Link>
            <Link to="/agreement" className="text-ink-2 transition-colors hover:text-ink">
              {copy.footer.terms}
            </Link>
            <Link to="/privacy" className="text-ink-2 transition-colors hover:text-ink">
              {copy.footer.privacy}
            </Link>
          </div>
        </div>
      </footer>
    </div>
  )
}
