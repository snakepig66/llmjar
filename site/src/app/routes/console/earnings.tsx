import { Link, Outlet, createFileRoute, useRouterState } from '@tanstack/react-router'

import { copy } from '@/copy'
import { SellerOnly } from '@/features/seller/SellerOnly'

export const Route = createFileRoute('/console/earnings')({
  component: EarningsLayout,
})

const page = copy.pages.consoleEarnings

const tabs = [
  { to: '/console/earnings', label: page.tabs.overview, exact: true },
  { to: '/console/earnings/payouts', label: page.tabs.payouts, exact: false },
] as const

function EarningsLayout() {
  const pathname = useRouterState({ select: (state) => state.location.pathname })

  return (
    <SellerOnly>
      <nav aria-label={page.title} className="tab-strip mb-6">
        {tabs.map((tab) => {
          const active = tab.exact
            ? pathname === tab.to || pathname === `${tab.to}/`
            : pathname === tab.to || pathname.startsWith(`${tab.to}/`)
          return (
            <Link
              key={tab.to}
              to={tab.to}
              aria-current={active ? 'page' : undefined}
              className="tab-item"
            >
              {tab.label}
            </Link>
          )
        })}
      </nav>
      <Outlet />
    </SellerOnly>
  )
}
