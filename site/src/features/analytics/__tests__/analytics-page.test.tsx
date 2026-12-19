import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { copy } from '@/copy'
import { ApiError } from '@/lib/api'

import type { AnalyticsCounters, AnalyticsReport } from '../api'

const page = copy.pages.consoleAnalytics

const apiGet = vi.hoisted(() => vi.fn())

vi.mock('@/lib/api', async (importOriginal) => {
  const original = await importOriginal<typeof import('@/lib/api')>()
  return {
    ...original,
    api: {
      ...original.api,
      get: apiGet,
    },
  }
})

// jsdom has no canvas context; ECharts would paint against a null 2d context.
// Returning null from init makes the shared UsageChart take its own
// "canvas unavailable" fallback, while the host box and aria label still render.
vi.mock('echarts/core', () => ({
  init: () => null,
  use: () => {},
}))

// The page only links to /console/records; keep tests free of a router tree.
vi.mock('@tanstack/react-router', () => ({
  Link: ({
    to,
    search,
    className,
    children,
  }: {
    to: string
    search?: Record<string, unknown>
    className?: string
    children?: React.ReactNode
  }) => {
    const params = new URLSearchParams()
    for (const [key, value] of Object.entries(search ?? {})) {
      if (value !== undefined && value !== null) params.set(key, String(value))
    }
    const query = params.toString()
    return (
      <a href={`${to}${query ? `?${query}` : ''}`} className={className}>
        {children}
      </a>
    )
  },
}))

import { AnalyticsPage } from '../components/AnalyticsPage'

const ZERO: AnalyticsCounters = {
  requests: 0,
  quota: 0,
  prompt_tokens: 0,
  completion_tokens: 0,
  total_tokens: 0,
}

const RANGE_7: AnalyticsReport = {
  range: { days: 7, from: '2026-12-13', to: '2026-12-19' },
  totals: {
    requests: 12,
    quota: 5_500_000,
    prompt_tokens: 3000,
    completion_tokens: 1200,
    total_tokens: 4200,
  },
  daily: [
    {
      date: '2026-12-18',
      requests: 2,
      quota: 500_000,
      prompt_tokens: 500,
      completion_tokens: 200,
      total_tokens: 700,
    },
    {
      date: '2026-12-19',
      requests: 10,
      quota: 5_000_000,
      prompt_tokens: 2500,
      completion_tokens: 1000,
      total_tokens: 3500,
    },
  ],
  models: [
    {
      model: 'model-alpha',
      requests: 3,
      quota: 4_500_000,
      prompt_tokens: 2000,
      completion_tokens: 700,
      total_tokens: 2700,
    },
    {
      model: 'model-beta',
      requests: 9,
      quota: 1_000_000,
      prompt_tokens: 1000,
      completion_tokens: 500,
      total_tokens: 1500,
    },
  ],
  models_other: ZERO,
  generated_at: '2026-12-19T15:00:00+08:00',
  truncated: false,
}

const RANGE_30: AnalyticsReport = {
  range: { days: 30, from: '2026-11-20', to: '2026-12-19' },
  totals: {
    requests: 40,
    quota: 12_000_000,
    prompt_tokens: 9000,
    completion_tokens: 3000,
    total_tokens: 12_000,
  },
  daily: [
    {
      date: '2026-12-19',
      requests: 40,
      quota: 12_000_000,
      prompt_tokens: 9000,
      completion_tokens: 3000,
      total_tokens: 12_000,
    },
  ],
  models: [
    {
      model: 'model-gamma',
      requests: 20,
      quota: 10_000_000,
      prompt_tokens: 7500,
      completion_tokens: 2500,
      total_tokens: 10_000,
    },
    {
      model: 'model-delta',
      requests: 20,
      quota: 2_000_000,
      prompt_tokens: 1500,
      completion_tokens: 500,
      total_tokens: 2000,
    },
  ],
  models_other: ZERO,
  generated_at: '2026-12-19T15:30:00+08:00',
  truncated: false,
}

const RANGE_90: AnalyticsReport = {
  range: { days: 90, from: '2026-09-21', to: '2026-12-19' },
  totals: {
    requests: 100,
    quota: 20_000_000,
    prompt_tokens: 30_000,
    completion_tokens: 10_000,
    total_tokens: 40_000,
  },
  daily: [
    {
      date: '2026-12-19',
      requests: 100,
      quota: 20_000_000,
      prompt_tokens: 30_000,
      completion_tokens: 10_000,
      total_tokens: 40_000,
    },
  ],
  models: [
    {
      model: 'model-epsilon',
      requests: 80,
      quota: 18_000_000,
      prompt_tokens: 27_000,
      completion_tokens: 9000,
      total_tokens: 36_000,
    },
  ],
  models_other: ZERO,
  generated_at: '2026-12-19T16:00:00+08:00',
  truncated: false,
}

const EMPTY_REPORT: AnalyticsReport = {
  range: { days: 7, from: '2026-12-13', to: '2026-12-19' },
  totals: ZERO,
  daily: [
    { ...ZERO, date: '2026-12-13' },
    { ...ZERO, date: '2026-12-14' },
  ],
  models: [],
  models_other: ZERO,
  generated_at: '2026-12-19T15:00:00+08:00',
  truncated: false,
}

let quotaPerUnit = 1_000_000
let reports: Record<number, AnalyticsReport | ApiError> = {}

function installApi() {
  apiGet.mockImplementation((path: string, init?: { query?: { days?: number } }) => {
    if (path === '/status') return Promise.resolve({ quota_per_unit: quotaPerUnit })
    if (path === '/log/self/analytics') {
      const response = reports[init?.query?.days ?? 7]
      if (response instanceof ApiError) return Promise.reject(response)
      if (response) return Promise.resolve(response)
      return Promise.reject(new Error(`unexpected analytics range ${init?.query?.days}`))
    }
    return Promise.reject(new Error(`unexpected GET ${path}`))
  })
}

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={client}>
      <AnalyticsPage />
    </QueryClientProvider>,
  )
}

function analyticsCalls() {
  return apiGet.mock.calls.filter((call) => call[0] === '/log/self/analytics')
}

function modelListItems() {
  const list = screen.getByRole('list', { name: page.models.listAria })
  return within(list).getAllByRole('listitem')
}

beforeEach(() => {
  apiGet.mockReset()
  quotaPerUnit = 1_000_000
  reports = { 7: RANGE_7, 30: RANGE_30, 90: RANGE_90 }
  installApi()
})

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('analytics page', () => {
  it('renders the window totals, daily chart, model list, range hint and records link', async () => {
    renderPage()

    expect(await screen.findByText('¥5.50')).toBeTruthy()
    expect(screen.getByText('12')).toBeTruthy()
    expect(screen.getByText('3,000')).toBeTruthy()
    expect(screen.getByText('1,200')).toBeTruthy()
    expect(screen.getByText('4,200')).toBeTruthy()

    expect(screen.getByText(page.range.hint('2026-12-13', '2026-12-19'))).toBeTruthy()
    expect(screen.getByText(page.updatedAt('2026-12-19 15:00:00'))).toBeTruthy()
    expect(screen.getByRole('img', { name: '每日请求数趋势图' })).toBeTruthy()

    const items = modelListItems()
    expect(items).toHaveLength(2)
    expect(within(items[0]!).getByText('model-alpha')).toBeTruthy()
    expect(within(items[0]!).getByText('¥4.50')).toBeTruthy()
    expect(within(items[1]!).getByText('model-beta')).toBeTruthy()
    expect(within(items[1]!).getByText('¥1.00')).toBeTruthy()

    const recordsLink = screen.getByRole('link', { name: page.viewRecords })
    expect(recordsLink.getAttribute('href')).toBe(
      '/console/records?view=usage&preset=7d&page=1&page_size=20',
    )

    expect(analyticsCalls()).toHaveLength(1)
    expect(analyticsCalls()[0]?.[1]).toMatchObject({ query: { days: 7 } })
  })

  it('refetches for the new range and updates totals, hint and the records link', async () => {
    renderPage()
    await screen.findByText('¥5.50')

    const rangeGroup = screen.getByRole('radiogroup', { name: page.range.aria })
    const thirty = within(rangeGroup).getByRole('radio', { name: '30 天' })
    fireEvent.click(thirty)

    expect(await screen.findByText('¥12.00')).toBeTruthy()
    expect(screen.getByText('40')).toBeTruthy()
    expect(screen.getByText(page.range.hint('2026-11-20', '2026-12-19'))).toBeTruthy()
    expect(thirty.getAttribute('aria-checked')).toBe('true')
    expect(
      within(rangeGroup).getByRole('radio', { name: '7 天' }).getAttribute('aria-checked'),
    ).toBe('false')
    expect(analyticsCalls().at(-1)?.[1]).toMatchObject({ query: { days: 30 } })
    expect(screen.getByRole('link', { name: page.viewRecords }).getAttribute('href')).toBe(
      '/console/records?view=usage&preset=30d&page=1&page_size=20',
    )
  })

  it('links the 90-day window to the matching custom records range', async () => {
    renderPage()
    await screen.findByText('¥5.50')

    fireEvent.click(screen.getByRole('radio', { name: '90 天' }))
    await screen.findByText('¥20.00')

    const start = Math.floor(Date.parse('2026-09-21T00:00:00+08:00') / 1000)
    const end = Math.floor(Date.parse('2026-12-19T23:59:59+08:00') / 1000)
    expect(screen.getByRole('link', { name: page.viewRecords }).getAttribute('href')).toBe(
      `/console/records?view=usage&preset=custom&start=${start}&end=${end}&page=1&page_size=20`,
    )
  })

  it('switches the trend metric and updates the chart accessible name', async () => {
    renderPage()
    await screen.findByText('¥5.50')

    const metricGroup = screen.getByRole('radiogroup', { name: page.chart.metricAria })
    expect(screen.getByRole('img', { name: '每日请求数趋势图' })).toBeTruthy()

    fireEvent.click(within(metricGroup).getByRole('radio', { name: page.chart.spend }))
    expect(await screen.findByRole('img', { name: '每日实付趋势图' })).toBeTruthy()

    fireEvent.click(within(metricGroup).getByRole('radio', { name: page.chart.tokens }))
    expect(await screen.findByRole('img', { name: '每日tokens趋势图' })).toBeTruthy()
  })

  it('reorders the model list when sorting by requests', async () => {
    renderPage()
    await screen.findByText('¥5.50')

    expect(modelListItems().map((item) => item.textContent)).toEqual([
      expect.stringContaining('model-alpha'),
      expect.stringContaining('model-beta'),
    ])

    const sortGroup = screen.getByRole('radiogroup', { name: page.models.sortAria })
    fireEvent.click(within(sortGroup).getByRole('radio', { name: page.models.sortRequests }))

    await waitFor(() => {
      expect(modelListItems()[0]?.textContent).toContain('model-beta')
    })
    const items = modelListItems()
    expect(items[1]?.textContent).toContain('model-alpha')
    expect(within(items[0]!).getByText('9')).toBeTruthy()
    expect(within(items[0]!).getByText('实付：¥1.00')).toBeTruthy()
  })

  it('shows chart and model empty states with no chart when the window has no usage', async () => {
    reports[7] = EMPTY_REPORT
    renderPage()

    expect(await screen.findByText(page.chart.emptyTitle)).toBeTruthy()
    expect(screen.getByText(page.chart.emptyReason)).toBeTruthy()
    expect(screen.getByText(page.models.emptyTitle)).toBeTruthy()
    expect(screen.queryByRole('img')).toBeNull()
    expect(screen.queryByRole('list', { name: page.models.listAria })).toBeNull()

    const createKey = screen.getByRole('link', { name: copy.pages.consoleKeys.create })
    expect(createKey.getAttribute('href')).toBe('/console/keys?create=1')
  })

  it('shows the mapped server error and recovers after retrying', async () => {
    reports[7] = new ApiError(500, 'analytics_query_failed', 'Failed to query analytics')
    renderPage()

    const alert = await screen.findByRole('alert')
    expect(
      within(alert).getByText(copy.errors.analytics_query_failed as string),
    ).toBeTruthy()

    reports[7] = RANGE_7
    fireEvent.click(within(alert).getByRole('button', { name: copy.pages.consoleShared.retry }))

    expect(await screen.findByText('¥5.50')).toBeTruthy()
    expect(screen.queryByRole('alert')).toBeNull()
    expect(analyticsCalls()).toHaveLength(2)
  })

  it('shows a busy loading state until the report resolves', async () => {
    let resolveReport: ((value: AnalyticsReport) => void) | undefined
    apiGet.mockImplementation((path: string) => {
      if (path === '/status') return Promise.resolve({ quota_per_unit: 1_000_000 })
      if (path === '/log/self/analytics') {
        return new Promise<AnalyticsReport>((resolve) => {
          resolveReport = resolve
        })
      }
      return Promise.reject(new Error(`unexpected GET ${path}`))
    })
    renderPage()

    expect(document.querySelector('[aria-busy="true"]')).toBeTruthy()
    expect(screen.queryByText('¥5.50')).toBeNull()

    await act(async () => {
      resolveReport?.(RANGE_7)
    })

    expect(await screen.findByText('¥5.50')).toBeTruthy()
    expect(document.querySelector('[aria-busy="true"]')).toBeNull()
  })

  it('shows the 其他模型 tail row and its truncation note when models were truncated', async () => {
    reports[7] = {
      ...RANGE_7,
      totals: {
        requests: 17,
        quota: 6_000_000,
        prompt_tokens: 3100,
        completion_tokens: 1300,
        total_tokens: 4400,
      },
      models_other: {
        requests: 5,
        quota: 500_000,
        prompt_tokens: 100,
        completion_tokens: 100,
        total_tokens: 200,
      },
      truncated: true,
    }
    renderPage()

    expect(await screen.findByText('¥6.00')).toBeTruthy()
    const items = modelListItems()
    expect(items).toHaveLength(3)
    expect(within(items[2]!).getByText(page.models.other)).toBeTruthy()
    expect(within(items[2]!).getByText('¥0.50')).toBeTruthy()
    expect(screen.getByText(page.models.truncated(2))).toBeTruthy()
  })

  it('falls back to the production quota ratio when /status cannot be read', async () => {
    apiGet.mockImplementation((path: string) => {
      if (path === '/status') return Promise.reject(new Error('status unavailable'))
      if (path === '/log/self/analytics') return Promise.resolve(RANGE_7)
      return Promise.reject(new Error(`unexpected GET ${path}`))
    })
    renderPage()

    expect(await screen.findByText('¥5.50')).toBeTruthy()
  })

  it('converts quota to yuan with the site quota_per_unit instead of assuming 1:1', async () => {
    quotaPerUnit = 500_000
    renderPage()

    // 5,500,000 quota at 500,000 quota per yuan = 11 yuan.
    expect(await screen.findByText('¥11.00')).toBeTruthy()
    const items = modelListItems()
    expect(within(items[0]!).getByText('¥9.00')).toBeTruthy()
    expect(within(items[1]!).getByText('¥2.00')).toBeTruthy()
  })
})
