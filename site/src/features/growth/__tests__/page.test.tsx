import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { copy } from '@/copy'
import { formatDateTime } from '@/lib/time'
import { ToastProvider } from '@/ui'

import { GrowthPage } from '../GrowthPage'
import type { GrowthStatus } from '../types'

vi.mock('@tanstack/react-router', () => ({
  Link: ({
    to,
    children,
    className,
  }: {
    to: string
    children: React.ReactNode
    className?: string
  }) => (
    <a href={to} className={className}>
      {children}
    </a>
  ),
}))

const page = copy.pages.consoleGrowth
const overview = page.overview
const records = page.records
const adjustmentsCopy = page.adjustments
const medalsCopy = page.medals
const windowCopy = page.freeWindow
const errors = page.errors
const consoleShared = copy.pages.consoleShared

interface RawTier {
  level: number
  name: string
  min_growth: number
  benefits: string
}

interface RawAdjustmentItem {
  id: number
  delta: number
  reason: string
  created_at: number
}

interface RawHistoryItem {
  id: number
  trade_no: string
  money_cents: number
  growth: number
  created_at: number
}

const defaultTiers: RawTier[] = [
  { level: 1, name: 'Lv.1', min_growth: 0, benefits: '' },
  { level: 2, name: 'Lv.2', min_growth: 100, benefits: '专属客服' },
  { level: 3, name: 'Lv.3', min_growth: 500, benefits: '' },
]

const defaultMedals: GrowthStatus['medals'] = [
  { code: 'starter', name: '启程', description: '完成首笔充值', icon: '🌱', min_growth: 0, sort: 10, earned: true, purchased: false },
  { code: 'riser', name: 'Rising', description: '累计 100 成长值', icon: '📈', min_growth: 100, sort: 20, earned: true, purchased: false },
  { code: 'veteran', name: '老将', description: '', icon: '🏅', min_growth: 500, sort: 30, earned: false, purchased: false },
]

function makeStatus(overrides: Partial<GrowthStatus> = {}): GrowthStatus {
  return {
    growth: 150,
    tier: { level: 2, name: 'Lv.2', min_growth: 100, benefits: '专属客服' },
    next_tier: { level: 3, name: 'Lv.3', min_growth: 500, benefits: '' },
    progress: { current: 50, span: 400, remaining: 350, to_next: 350, percent: 12 },
    medals: defaultMedals,
    earned_medals: 2,
    ...overrides,
  }
}

const defaultHistory: RawHistoryItem[] = [
  { id: 2, trade_no: 'T202612190002', money_cents: 15000, growth: 150, created_at: 1766000000 },
  { id: 1, trade_no: 'T202612180001', money_cents: 99, growth: 0, created_at: 1765900000 },
]

const defaultAdjustments: RawAdjustmentItem[] = [
  { id: 2, delta: -50, reason: '误发回收', created_at: 1766100000 },
  { id: 1, delta: 300, reason: '活动补发', created_at: 1766050000 },
]

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

interface RecordedRequest {
  method: string
  pathname: string
  query: Record<string, string>
}

let tiers: RawTier[] = []
let tiersError = false
let status: GrowthStatus = makeStatus()
let statusError = false
let statusGate: Promise<void> | null = null
let releaseStatusGate: (() => void) | null = null
let history: RawHistoryItem[] = []
let historyError = false
let adjustments: RawAdjustmentItem[] = []
let adjustmentsError = false
let recorded: RecordedRequest[] = []

interface RawFreeWindowState {
  enabled: boolean
  hours: number
  min_tier_level: number
  models: string[]
  eligible: boolean
  active: boolean
  can_start: boolean
  week_key: string
  starts_at: number
  expires_at: number
  remaining_seconds: number
  renew_price_sc_per_hour: number
  renew_max_hours: number
  can_renew: boolean
}

function makeFreeWindow(
  overrides: Partial<RawFreeWindowState> = {},
): RawFreeWindowState {
  return {
    enabled: true,
    hours: 5,
    min_tier_level: 0,
    models: ['gpt-4o-mini', 'deepseek-chat'],
    eligible: true,
    active: false,
    can_start: true,
    week_key: '2026-W51',
    starts_at: 0,
    expires_at: 0,
    remaining_seconds: 0,
    renew_price_sc_per_hour: 0,
    renew_max_hours: 24,
    can_renew: false,
    ...overrides,
  }
}

let freeWindow: RawFreeWindowState = makeFreeWindow()
let freeWindowError = false
let freeWindowStarts = 0

const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
  const url = String(input)
  const parsed = new URL(url, 'http://localhost')
  recorded.push({
    method: 'GET',
    pathname: parsed.pathname,
    query: Object.fromEntries(parsed.searchParams.entries()),
  })

  if (parsed.pathname === '/api/user/free-window') {
    if (freeWindowError) {
      return jsonResponse({ success: false, message: 'Failed to load free window' }, 500)
    }
    return jsonResponse({ success: true, data: freeWindow })
  }

  if (parsed.pathname === '/api/user/free-window/renew') {
    freeWindow = {
      ...freeWindow,
      expires_at: freeWindow.expires_at + 3600,
      remaining_seconds: freeWindow.remaining_seconds + 3600,
    }
    return jsonResponse({ success: true, data: { state: freeWindow, balance: 50 } })
  }

  if (parsed.pathname === '/api/user/free-window/start') {
    freeWindowStarts += 1
    freeWindow = makeFreeWindow({
      active: true,
      can_start: false,
      starts_at: 1766200000,
      expires_at: 1766200000 + freeWindow.hours * 3600,
      remaining_seconds: freeWindow.hours * 3600,
    })
    return jsonResponse({ success: true, data: freeWindow })
  }

  if (parsed.pathname === '/api/growth/tiers') {
    if (tiersError) {
      return jsonResponse({ success: false, message: 'Failed to load growth tiers' }, 500)
    }
    return jsonResponse({ success: true, data: { tiers } })
  }

  if (parsed.pathname === '/api/user/growth') {
    if (statusGate) await statusGate
    if (statusError) {
      return jsonResponse({ success: false, message: 'Failed to load growth' }, 500)
    }
    return jsonResponse({ success: true, data: status })
  }

  if (parsed.pathname === '/api/user/growth/history') {
    if (historyError) {
      return jsonResponse({ success: false, message: 'Failed to load growth history' }, 500)
    }
    const pageNo = Number(parsed.searchParams.get('page') ?? 1)
    const pageSize = Number(parsed.searchParams.get('page_size') ?? 10)
    return jsonResponse({
      success: true,
      data: {
        page: pageNo,
        page_size: pageSize,
        total: history.length,
        items: history.slice((pageNo - 1) * pageSize, pageNo * pageSize),
      },
    })
  }

  if (parsed.pathname === '/api/user/growth/adjustments') {
    if (adjustmentsError) {
      return jsonResponse(
        { success: false, message: 'Failed to load growth adjustments' },
        500,
      )
    }
    const pageNo = Number(parsed.searchParams.get('page') ?? 1)
    const pageSize = Number(parsed.searchParams.get('page_size') ?? 10)
    return jsonResponse({
      success: true,
      data: {
        page: pageNo,
        page_size: pageSize,
        total: adjustments.length,
        items: adjustments.slice((pageNo - 1) * pageSize, pageNo * pageSize),
      },
    })
  }

  return jsonResponse({ success: false, message: 'not found' }, 404)
})

function renderPage() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: 0 } },
  })
  return render(
    <QueryClientProvider client={queryClient}>
      <ToastProvider>
        <GrowthPage />
      </ToastProvider>
    </QueryClientProvider>,
  )
}

function sectionOf(title: string): HTMLElement {
  const heading = screen.getByRole('heading', { name: title })
  const section = heading.closest('section')
  if (!section) throw new Error(`section missing: ${title}`)
  return section
}

function adjustmentCalls(): RecordedRequest[] {
  return recorded.filter(
    (call) => call.pathname === '/api/user/growth/adjustments',
  )
}

function historyCalls(): RecordedRequest[] {
  return recorded.filter((call) => call.pathname === '/api/user/growth/history')
}

async function waitForOverview() {
  await screen.findByRole('heading', { name: overview.section })
  await screen.findByText(overview.growth)
}

beforeEach(() => {
  tiers = defaultTiers
  tiersError = false
  status = makeStatus()
  statusError = false
  statusGate = null
  releaseStatusGate = null
  history = defaultHistory
  historyError = false
  adjustments = defaultAdjustments
  adjustmentsError = false
  freeWindow = makeFreeWindow()
  freeWindowError = false
  freeWindowStarts = 0
  recorded = []
  fetchMock.mockClear()
  vi.stubGlobal('fetch', fetchMock)
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('growth & benefits page', () => {
  it('renders current growth, tier progress, tier ladder and growth history', async () => {
    renderPage()
    await waitForOverview()

    expect(screen.getByRole('heading', { name: page.title })).toBeTruthy()
    expect(screen.getByText(page.lead)).toBeTruthy()

    // 当前成长值与等级、下一档：来自 /api/user/growth 的 growth / tier / next_tier。
    expect(screen.getByText(overview.growth)).toBeTruthy()
    expect(screen.getByText('150')).toBeTruthy()
    expect(screen.getAllByText('Lv.2').length).toBeGreaterThan(0)
    expect(
      screen.getAllByText(overview.nextHint('Lv.3', '350')).length,
    ).toBeGreaterThan(0)

    // 进度条与文案按后端 progress 字段：50 / 400 · 12%。
    const progressbar = screen.getByRole('progressbar', {
      name: overview.progressAria('Lv.2'),
    })
    expect(progressbar.getAttribute('aria-valuenow')).toBe('12')
    expect(progressbar.getAttribute('aria-valuemin')).toBe('0')
    expect(progressbar.getAttribute('aria-valuemax')).toBe('100')
    expect(
      screen.getByText(
        `${overview.progressCurrent('50', '400')} · ${overview.progressPercent(12)}`,
      ),
    ).toBeTruthy()

    // 说明文案与钱包充值入口。
    expect(screen.getByText(overview.sourceTitle)).toBeTruthy()
    expect(screen.getByText(overview.sourceNotice)).toBeTruthy()
    expect(screen.getByText(overview.scopeTitle)).toBeTruthy()
    expect(screen.getByText(overview.scopeNotice)).toBeTruthy()
    const walletLink = screen.getByText(overview.walletAction).closest('a')
    expect(walletLink?.getAttribute('href')).toBe('/console/wallet')

    // 等级阶梯：全部档位、当前档高亮、权益说明（空时给出占位说明）。
    const ladder = sectionOf(overview.ladder)
    await within(ladder).findAllByText('Lv.1')
    const ladderItems = within(ladder).getAllByRole('listitem')
    expect(ladderItems).toHaveLength(3)
    expect(within(ladderItems[0] as HTMLElement).getByText(overview.benefitsEmpty)).toBeTruthy()
    expect(within(ladderItems[1] as HTMLElement).getByText('专属客服')).toBeTruthy()
    expect(within(ladderItems[1] as HTMLElement).getByText(overview.currentBadge)).toBeTruthy()
    expect(within(ladderItems[2] as HTMLElement).getByText(overview.nextBadge)).toBeTruthy()
    expect(within(ladder).getAllByText(overview.benefitsEmpty)).toHaveLength(2)
    expect(within(ladder).getByText(overview.minLabel('100'))).toBeTruthy()
    expect(within(ladder).getByText(overview.minLabel('0'))).toBeTruthy()

    // 成长记录：分页表展示充值单号、金额、成长值、时间。
    const historySection = sectionOf(records.title)
    await within(historySection).findByText('T202612190002')
    expect(within(historySection).getByText(records.count(2))).toBeTruthy()
    expect(within(historySection).getByText('T202612180001')).toBeTruthy()
    expect(within(historySection).getByText('¥150.00')).toBeTruthy()
    expect(within(historySection).getByText('¥0.99')).toBeTruthy()
    expect(within(historySection).getByText(records.growthPlus(150))).toBeTruthy()
    expect(within(historySection).getByText(records.growthPlus(0))).toBeTruthy()
    expect(
      within(historySection).getAllByText(formatDateTime(1766000000)).length,
    ).toBeGreaterThan(0)
    expect(historyCalls()[0]?.query).toMatchObject({ page: '1', page_size: '10' })

    // 荣誉勋章：随 /api/user/growth 下发，按 earned 标注点亮状态。
    const medalSection = sectionOf(medalsCopy.title)
    await within(medalSection).findByText('启程')
    expect(
      within(medalSection).getByText(medalsCopy.earnedCount(2, 3)),
    ).toBeTruthy()
    expect(within(medalSection).getByText('Rising')).toBeTruthy()
    expect(within(medalSection).getByText('老将')).toBeTruthy()
    expect(within(medalSection).getAllByText(medalsCopy.earnedBadge)).toHaveLength(2)
    expect(within(medalSection).getAllByText(medalsCopy.lockedBadge)).toHaveLength(1)
    expect(within(medalSection).getByText(medalsCopy.required('500'))).toBeTruthy()

    // 调整记录：运营手工调整的增量（正负）、原因与时间。
    const adjustmentSection = sectionOf(adjustmentsCopy.title)
    await within(adjustmentSection).findByText('活动补发')
    expect(within(adjustmentSection).getByText(adjustmentsCopy.count(2))).toBeTruthy()
    expect(
      within(adjustmentSection).getByText(adjustmentsCopy.deltaPlus(300)),
    ).toBeTruthy()
    expect(
      within(adjustmentSection).getByText(adjustmentsCopy.deltaMinus(-50)),
    ).toBeTruthy()
    expect(within(adjustmentSection).getByText('误发回收')).toBeTruthy()
    expect(
      within(adjustmentSection).getAllByText(formatDateTime(1766100000)).length,
    ).toBeGreaterThan(0)
    expect(adjustmentCalls()[0]?.query).toMatchObject({
      page: '1',
      page_size: '10',
    })
  })

  it('shows the not-yet-ranked state with progress toward the first tier when tier is null', async () => {
    status = makeStatus({
      growth: 30,
      tier: null,
      next_tier: { level: 1, name: 'Lv.1', min_growth: 100, benefits: '' },
      progress: { current: 30, span: 100, remaining: 70, to_next: 70, percent: 30 },
    })
    renderPage()
    await waitForOverview()

    expect(screen.getAllByText(overview.noTier).length).toBeGreaterThan(0)
    expect(screen.getAllByText(overview.nextHint('Lv.1', '70')).length).toBeGreaterThan(0)
    expect(screen.getByText(overview.noTierProgressHint)).toBeTruthy()
    const progressbar = screen.getByRole('progressbar', {
      name: overview.progressAria(overview.noTier),
    })
    expect(progressbar.getAttribute('aria-valuenow')).toBe('30')
  })

  it('shows the highest-tier state without a next-tier progress bar when next_tier is null', async () => {
    status = makeStatus({
      growth: 12000,
      tier: { level: 3, name: 'Lv.3', min_growth: 500, benefits: '' },
      next_tier: null,
      progress: { current: 11500, span: 0, remaining: 0, to_next: 0, percent: 100 },
    })
    renderPage()
    await waitForOverview()

    expect(screen.getAllByText(overview.highest).length).toBeGreaterThan(0)
    expect(screen.getByText(overview.highestHint)).toBeTruthy()
    expect(screen.queryByRole('progressbar')).toBeNull()
    expect(screen.getByText('12,000')).toBeTruthy()
  })

  it('shows empty ladder and no-tier hints when no tiers are configured', async () => {
    tiers = []
    status = makeStatus({
      growth: 0,
      tier: null,
      next_tier: null,
      progress: { current: 0, span: 0, remaining: 0, to_next: 0, percent: 0 },
    })
    renderPage()
    await waitForOverview()

    const ladder = sectionOf(overview.ladder)
    expect(await within(ladder).findByText(overview.emptyLadderTitle)).toBeTruthy()
    expect(within(ladder).getByText(overview.emptyLadderReason)).toBeTruthy()
    expect(within(ladder).getByText(overview.emptyLadderNext)).toBeTruthy()
    expect(screen.queryByRole('progressbar')).toBeNull()
    expect(screen.getAllByText(overview.noTierHint).length).toBeGreaterThan(0)
  })

  it('shows the history empty state when the user has no successful top-ups', async () => {
    history = []
    renderPage()
    await waitForOverview()

    const historySection = sectionOf(records.title)
    expect(await within(historySection).findByText(records.emptyTitle)).toBeTruthy()
    expect(within(historySection).getByText(records.emptyReason)).toBeTruthy()
    expect(within(historySection).getByText(records.emptyNext)).toBeTruthy()
    expect(within(historySection).queryByText(records.count(0))).toBeNull()
  })

  it('shows the adjustment empty state when an operator never touched the growth value', async () => {
    adjustments = []
    renderPage()
    await waitForOverview()

    const adjustmentSection = sectionOf(adjustmentsCopy.title)
    expect(
      await within(adjustmentSection).findByText(adjustmentsCopy.emptyTitle),
    ).toBeTruthy()
    expect(within(adjustmentSection).getByText(adjustmentsCopy.emptyReason)).toBeTruthy()
    expect(within(adjustmentSection).getByText(adjustmentsCopy.emptyNext)).toBeTruthy()
  })

  it('shows the medal empty state when the operator configured none', async () => {
    status = makeStatus({ medals: [], earned_medals: 0 })
    renderPage()
    await waitForOverview()

    const medalSection = sectionOf(medalsCopy.title)
    expect(await within(medalSection).findByText(medalsCopy.emptyTitle)).toBeTruthy()
    expect(within(medalSection).getByText(medalsCopy.emptyReason)).toBeTruthy()
  })

  it('keeps the overview loading until the growth request resolves', async () => {
    statusGate = new Promise<void>((resolve) => {
      releaseStatusGate = resolve
    })
    renderPage()
    await screen.findByRole('heading', { name: overview.section })

    expect(screen.queryByText(overview.growth)).toBeNull()

    releaseStatusGate?.()
    expect(await screen.findByText(overview.growth)).toBeTruthy()
    expect(screen.getByText('150')).toBeTruthy()
  })

  it('shows error states with retry for overview, ladder, history and adjustments', async () => {
    statusError = true
    tiersError = true
    historyError = true
    adjustmentsError = true
    renderPage()
    await screen.findByRole('heading', { name: overview.section })

    const overviewSection = sectionOf(overview.section)
    const ladderSection = sectionOf(overview.ladder)
    const historySection = sectionOf(records.title)
    const adjustmentSection = sectionOf(adjustmentsCopy.title)

    expect(await within(overviewSection).findByText(errors.loadStatus)).toBeTruthy()
    expect(await within(ladderSection).findByText(errors.loadTiers)).toBeTruthy()
    expect(await within(historySection).findByText(errors.loadHistory)).toBeTruthy()
    expect(
      await within(adjustmentSection).findByText(errors.loadAdjustments),
    ).toBeTruthy()

    statusError = false
    tiersError = false
    historyError = false
    adjustmentsError = false

    fireEvent.click(
      within(overviewSection).getByRole('button', { name: consoleShared.retry }),
    )
    fireEvent.click(
      within(ladderSection).getByRole('button', { name: consoleShared.retry }),
    )
    fireEvent.click(
      within(historySection).getByRole('button', { name: consoleShared.retry }),
    )
    fireEvent.click(
      within(adjustmentSection).getByRole('button', {
        name: consoleShared.retry,
      }),
    )

    await within(overviewSection).findByText(overview.growth)
    await within(ladderSection).findAllByText('Lv.1')
    await within(historySection).findByText('T202612190002')
    await within(adjustmentSection).findByText('活动补发')
  })

  it('marks a medal bought in the SC shop as purchased', async () => {
    status = makeStatus({
      medals: [
        { code: 'starter', name: '启程', description: '完成首笔充值', icon: '🌱', min_growth: 0, sort: 10, earned: true, purchased: false },
        { code: 'patron', name: '赞助者', description: '支持站点', icon: '💎', min_growth: 900, sort: 20, earned: true, purchased: true },
      ],
      earned_medals: 2,
    })
    renderPage()
    await waitForOverview()

    const medalsSection = sectionOf(medalsCopy.title)
    await within(medalsSection).findByText('赞助者')
    expect(within(medalsSection).getByText(medalsCopy.purchasedBadge)).toBeTruthy()
    expect(within(medalsSection).getByText(medalsCopy.purchasedHint)).toBeTruthy()
    expect(within(medalsSection).getAllByText(medalsCopy.earnedBadge)).toHaveLength(2)
    expect(within(medalsSection).queryByText(medalsCopy.required('900'))).toBeNull()
  })

  it('shows the weekly free-model window and starts it', async () => {
    renderPage()
    await waitForOverview()

    const windowSection = sectionOf(windowCopy.title)
    await within(windowSection).findByText(windowCopy.idleTitle)
    expect(
      within(windowSection).getByText(windowCopy.idleReason(5, 2)),
    ).toBeTruthy()
    expect(within(windowSection).getByText('gpt-4o-mini')).toBeTruthy()
    expect(within(windowSection).getByText('deepseek-chat')).toBeTruthy()
    expect(within(windowSection).getByText(windowCopy.modelsHint)).toBeTruthy()
    expect(within(windowSection).getByText(windowCopy.notice)).toBeTruthy()

    fireEvent.click(
      within(windowSection).getByRole('button', { name: windowCopy.start }),
    )

    await within(windowSection).findByText(windowCopy.activeTitle)
    expect(freeWindowStarts).toBe(1)
    expect(
      within(windowSection).getByText(
        windowCopy.activeReason(windowCopy.durationHours(5)),
      ),
    ).toBeTruthy()
    expect(within(windowSection).getByText(windowCopy.activeNext)).toBeTruthy()
    expect(
      within(windowSection).getByText(
        windowCopy.startedAt(formatDateTime(1766200000)),
      ),
    ).toBeTruthy()
    expect(
      within(windowSection).queryByRole('button', { name: windowCopy.start }),
    ).toBeNull()
  })

  it('renews an open window with SC when the operator priced it', async () => {
    freeWindow = makeFreeWindow({
      active: true,
      can_start: false,
      can_renew: true,
      renew_price_sc_per_hour: 10,
      renew_max_hours: 6,
      starts_at: 1766200000,
      expires_at: 1766200000 + 3600,
      remaining_seconds: 3600,
    })
    renderPage()
    await waitForOverview()

    const windowSection = sectionOf(windowCopy.title)
    await within(windowSection).findByText(windowCopy.activeTitle)
    expect(
      within(windowSection).getByText(windowCopy.renewHint('10 SC', 6)),
    ).toBeTruthy()

    fireEvent.change(within(windowSection).getByLabelText(windowCopy.renewHours), {
      target: { value: '2' },
    })
    fireEvent.click(within(windowSection).getByRole('button', { name: windowCopy.renew }))

    await screen.findByText(windowCopy.renewed)
    await waitFor(() => {
      expect(
        recorded.some((call) => call.pathname === '/api/user/free-window/renew'),
      ).toBe(true)
    })
    expect(
      await within(windowSection).findByText(
        windowCopy.activeReason(windowCopy.durationHours(2)),
      ),
    ).toBeTruthy()
  })

  it('explains why the window cannot be opened', async () => {
    freeWindow = makeFreeWindow({ enabled: false })
    renderPage()
    await waitForOverview()

    let windowSection = sectionOf(windowCopy.title)
    await within(windowSection).findByText(windowCopy.disabledTitle)
    expect(within(windowSection).getByText(windowCopy.disabledReason)).toBeTruthy()

    cleanup()
    freeWindow = makeFreeWindow({ eligible: false, can_start: false, min_tier_level: 2 })
    freeWindowError = false
    renderPage()
    await waitForOverview()

    windowSection = sectionOf(windowCopy.title)
    await within(windowSection).findByText(windowCopy.lockedTitle)
    expect(within(windowSection).getByText(windowCopy.lockedReason(2))).toBeTruthy()
    expect(
      within(windowSection).queryByRole('button', { name: windowCopy.start }),
    ).toBeNull()

    cleanup()
    freeWindow = makeFreeWindow({ can_start: false })
    renderPage()
    await waitForOverview()

    windowSection = sectionOf(windowCopy.title)
    await within(windowSection).findByText(windowCopy.usedTitle)
    expect(within(windowSection).getByText(windowCopy.usedReason)).toBeTruthy()
    expect(
      within(windowSection).queryByRole('button', { name: windowCopy.start }),
    ).toBeNull()
  })

  it('falls back to a translated error when the window fails to load', async () => {
    freeWindowError = true
    renderPage()
    await waitForOverview()

    const windowSection = sectionOf(windowCopy.title)
    await within(windowSection).findByText(errors.loadFreeWindow)
    expect(
      within(windowSection).getByRole('button', {
        name: consoleShared.retry,
      }),
    ).toBeTruthy()
  })

  it('requests the next history page and renders the records returned for it', async () => {
    history = Array.from({ length: 12 }, (_, index) => ({
      id: index + 1,
      trade_no: `T2026121900${String(index + 1).padStart(2, '0')}`,
      money_cents: 1000 + index,
      growth: 10,
      created_at: 1766000000 - index * 60,
    }))
    renderPage()
    await waitForOverview()

    const historySection = sectionOf(records.title)
    await within(historySection).findByText(records.count(12))
    expect(within(historySection).getByText('T202612190001')).toBeTruthy()

    const pagination = within(historySection).getByRole('navigation', {
      name: records.paginationAria,
    })
    fireEvent.click(within(pagination).getByRole('button', { name: '下一页' }))

    await waitFor(() => {
      expect(historyCalls().some((call) => call.query.page === '2')).toBe(true)
    })
    expect(await within(historySection).findByText('T202612190011')).toBeTruthy()
    expect(within(historySection).getByText('T202612190012')).toBeTruthy()
    expect(within(historySection).queryByText('T202612190001')).toBeNull()
    expect(screen.getByText('第 2 / 2 页 · 共 12 条')).toBeTruthy()
  })
})
