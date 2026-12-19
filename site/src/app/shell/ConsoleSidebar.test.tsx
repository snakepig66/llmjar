import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { copy } from '@/copy'

import { ConsoleSidebar, getConsoleNavIcon } from './ConsoleSidebar'

// Mock TanStack Router
vi.mock('@tanstack/react-router', () => ({
  Link: ({
    to,
    children,
    className,
    onClick,
    'aria-current': ariaCurrent,
  }: {
    to: string
    children: React.ReactNode
    className?: string
    onClick?: () => void
    'aria-current'?: React.AriaAttributes['aria-current']
  }) => (
    <a href={to} className={className} onClick={onClick} aria-current={ariaCurrent}>
      {children}
    </a>
  ),
  useRouterState: () => '/console/keys',
}))

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

let sidebarAdsBody: unknown = { images: [], texts: [], manual_expires: {}, rentable: [] }

const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
  if (String(input) === '/api/sidebar-ads') {
    return jsonResponse({ success: true, data: sidebarAdsBody })
  }
  return jsonResponse({ success: false, message: 'not found' }, 404)
})

function renderSidebar(groups: Parameters<typeof ConsoleSidebar>[0]['groups']) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: 0 } },
  })
  return render(
    <QueryClientProvider client={queryClient}>
      <ConsoleSidebar groups={groups} />
    </QueryClientProvider>,
  )
}

describe('ConsoleSidebar', () => {
  beforeEach(() => {
    localStorage.clear()
    sidebarAdsBody = { images: [], texts: [], manual_expires: {}, rentable: [] }
    fetchMock.mockClear()
    vi.stubGlobal('fetch', fetchMock)
  })

  afterEach(() => {
    cleanup()
    vi.unstubAllGlobals()
    localStorage.clear()
  })

  const mockGroups = [
    {
      label: '用量',
      items: [
        { to: '/console', label: '概览', exact: true },
        { to: '/console/keys', label: '令牌' },
        { to: '/console/records', label: '调用日志' },
      ],
    },
    {
      label: '资金',
      items: [{ to: '/console/wallet', label: '钱包与额度' }],
    },
  ]

  it('renders groups and all nav items with labels', () => {
    renderSidebar(mockGroups)

    expect(screen.getByText('用量')).toBeDefined()
    expect(screen.getByText('资金')).toBeDefined()
    expect(screen.getByText('概览')).toBeDefined()
    expect(screen.getByText('令牌')).toBeDefined()
    expect(screen.getByText('调用日志')).toBeDefined()
    expect(screen.getByText('钱包与额度')).toBeDefined()
  })

  it('marks active item correctly based on pathname', () => {
    renderSidebar(mockGroups)

    const keysLink = screen.getByText('令牌').closest('a')
    expect(keysLink).not.toBeNull()
    expect(keysLink?.getAttribute('aria-current')).toBe('page')
    expect(keysLink?.className).toContain('text-brand-ink')

    const overviewLink = screen.getByText('概览').closest('a')
    expect(overviewLink?.getAttribute('aria-current')).toBeNull()
  })

  it('renders icons for each known route', () => {
    const routes = [
      '/console',
      '/playground',
      '/console/keys',
      '/console/records',
      '/console/analytics',
      '/console/reviews',
      '/console/ads',
      '/console/sc-shop',
      '/console/direct-ip',
      '/console/invoices',
      '/console/growth',
      '/console/applications',
      '/console/wallet',
      '/console/listings',
      '/console/earnings',
      '/console/account',
      '/console/ops/models',
      '/console/ops/plaza',
      '/console/ops/review',
      '/console/ops/reviews',
      '/console/ops/metrics',
      '/console/ops/tools',
      '/console/ops/pricing',
      '/console/ops/risk',
      '/console/ops/trace',
      '/console/ops/trust-pool',
      '/console/ops/oauth-providers',
      '/console/ops/notices',
      '/console/ops/sidebar-ads',
      '/console/ops/ad-slots',
      '/console/ops/sc-shop',
      '/console/ops/direct-ip',
      '/console/ops/waf',
      '/console/ops/invoices',
      '/console/ops/applications',
      '/console/ops/growth-tiers',
      '/console/ops/orders',
      '/console/ops/site-ledger',
      '/console/ops/redemptions',
      '/console/ops/audit',
    ]

    for (const route of routes) {
      const icon = getConsoleNavIcon(route)
      expect(icon).not.toBeNull()
    }
  })

  it('renders collapsible groups as default collapsed unless an item is active', () => {
    const groups = [
      {
        label: '常用',
        items: [{ to: '/console', label: '概览', exact: true }],
      },
      {
        label: '更多',
        collapsible: true,
        items: [{ to: '/docs', label: '帮助中心' }],
      },
    ]

    const { container } = renderSidebar(groups)
    const details = container.querySelector('details')
    expect(details).not.toBeNull()
    expect(details?.open).toBe(false)
  })

  it('renders the configured sidebar ads rail below the navigation', async () => {
    sidebarAdsBody = {
      images: [
        { image: '/ads/a.png', url: '/models' },
        { image: '', url: '' },
        { image: '', url: '' },
      ],
      texts: [
        { text: '推广文案', url: '' },
        { text: '', url: '' },
        { text: '', url: '' },
      ],
      manual_expires: {},
      rentable: [],
    }
    renderSidebar(mockGroups)

    const region = await screen.findByRole('region', { name: copy.ads.region })
    expect(within(region).getByText('推广文案')).toBeTruthy()
    const image = within(region).getByRole('img', { name: copy.ads.imageAlt(1) })
    expect(image.getAttribute('src')).toBe('/ads/a.png')
    expect(within(region).getByRole('link').getAttribute('href')).toBe('/models')
  })
})
