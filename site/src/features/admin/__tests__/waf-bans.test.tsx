import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { copy } from '@/copy'
import { formatDateTime } from '@/lib/time'
import { ToastProvider } from '@/ui'

import { WafBansSection } from '../WafBansSection'

const bansCopy = copy.pages.adminWaf.bans
const adminErrors = copy.pages.adminWaf.errors
const adminCommon = copy.pages.adminCommon

interface RawBan {
  id: number
  ip: string
  reason: string
  minutes: number
  expires_at: number
  created_by: number
  created_at: number
  lifted_at: number
  lifted_by: number
  status: 'active' | 'lifted' | 'expired'
}

function makeBan(overrides: Partial<RawBan> = {}): RawBan {
  return {
    id: 71,
    ip: '203.0.113.10',
    reason: '异常高频请求',
    minutes: 120,
    expires_at: 1_760_007_200,
    created_by: 1,
    created_at: 1_760_000_000,
    lifted_at: 0,
    lifted_by: 0,
    status: 'active',
    ...overrides,
  }
}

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
  body: Record<string, unknown> | null
}

let bans: RawBan[] = []
let recorded: RecordedRequest[] = []
let bansError = false
let liftError: string | null = null
let liftStatus = 500

const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = String(input)
  const method = init?.method ?? 'GET'
  const parsed = new URL(url, 'http://localhost')
  let body: Record<string, unknown> | null = null
  if (init?.body) {
    try {
      body = JSON.parse(String(init.body)) as Record<string, unknown>
    } catch {
      body = null
    }
  }
  recorded.push({
    method,
    pathname: parsed.pathname,
    query: Object.fromEntries(parsed.searchParams.entries()),
    body,
  })

  if (method === 'GET' && parsed.pathname === '/api/admin/waf/config') {
    return jsonResponse({ success: true, data: { enabled: true, default_ban_minutes: 90 } })
  }

  if (method === 'GET' && parsed.pathname === '/api/admin/waf/bans') {
    if (bansError) {
      return jsonResponse({ success: false, message: 'Failed to load IP bans' }, 500)
    }
    const statusFilter = parsed.searchParams.get('status')
    const keyword = (parsed.searchParams.get('keyword') ?? '').trim().toLowerCase()
    const pageNo = Number(parsed.searchParams.get('page') ?? 1)
    const pageSize = Number(parsed.searchParams.get('page_size') ?? 10)
    const filtered = bans.filter((ban) => {
      if (statusFilter && ban.status !== statusFilter) return false
      if (
        keyword &&
        !ban.ip.toLowerCase().includes(keyword) &&
        !ban.reason.toLowerCase().includes(keyword)
      ) {
        return false
      }
      return true
    })
    return jsonResponse({
      success: true,
      data: {
        page: pageNo,
        page_size: pageSize,
        total: filtered.length,
        items: filtered.slice((pageNo - 1) * pageSize, pageNo * pageSize),
      },
    })
  }

  if (method === 'POST' && parsed.pathname === '/api/admin/waf/bans') {
    const ip = String(body?.ip ?? '')
    if (bans.some((ban) => ban.ip === ip && ban.status === 'active')) {
      return jsonResponse({ success: false, message: 'IP is already banned' }, 409)
    }
    const created = makeBan({
      id: 80,
      ip,
      reason: String(body?.reason ?? ''),
      minutes: Number(body?.minutes ?? 90),
      created_at: 1_760_010_000,
      expires_at: 1_760_010_000 + Number(body?.minutes ?? 90) * 60,
      status: 'active',
    })
    bans = [created, ...bans]
    return jsonResponse({ success: true, data: created })
  }

  const liftMatch = parsed.pathname.match(/^\/api\/admin\/waf\/bans\/(\d+)\/lift$/)
  if (method === 'POST' && liftMatch) {
    if (liftError) return jsonResponse({ success: false, message: liftError }, liftStatus)
    const id = Number(liftMatch[1])
    const target = bans.find((ban) => ban.id === id)
    if (!target) return jsonResponse({ success: false, message: 'IP ban not found' }, 404)
    if (target.status !== 'active') {
      return jsonResponse({ success: false, message: 'IP ban is not active' }, 409)
    }
    const lifted: RawBan = {
      ...target,
      status: 'lifted',
      lifted_at: 1_760_020_000,
      lifted_by: 1,
    }
    bans = bans.map((ban) => (ban.id === id ? lifted : ban))
    return jsonResponse({ success: true, data: lifted })
  }

  return jsonResponse({ success: false, message: 'not found' }, 404)
})

function renderSection() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: 0 } },
  })
  return render(
    <QueryClientProvider client={queryClient}>
      <ToastProvider>
        <WafBansSection />
      </ToastProvider>
    </QueryClientProvider>,
  )
}

async function waitForTable() {
  await screen.findByRole('heading', { name: bansCopy.section })
  await screen.findByText(bansCopy.columns.createdAt)
}

function listCalls(): RecordedRequest[] {
  return recorded.filter(
    (call) => call.method === 'GET' && call.pathname === '/api/admin/waf/bans',
  )
}

function lastListQuery(): Record<string, string> | undefined {
  return listCalls().at(-1)?.query
}

function liftButton(id: number, ip: string): HTMLButtonElement {
  return screen.getByRole('button', {
    name: bansCopy.liftLabel(id, ip),
  }) as HTMLButtonElement
}

beforeEach(() => {
  bans = [
    makeBan({ id: 71, ip: '203.0.113.10', reason: '异常高频请求', minutes: 120 }),
    makeBan({
      id: 70,
      ip: '2001:db8::70',
      reason: '扫描端口',
      minutes: 60,
      status: 'lifted',
      lifted_at: 1_760_005_000,
      lifted_by: 1,
    }),
    makeBan({
      id: 69,
      ip: '198.51.100.69',
      reason: '恶意注册',
      minutes: 30,
      expires_at: 1_760_001_800,
      status: 'expired',
    }),
  ]
  recorded = []
  bansError = false
  liftError = null
  liftStatus = 500
  fetchMock.mockClear()
  vi.stubGlobal('fetch', fetchMock)
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('ops WAF ban ledger section', () => {
  it('lists bans with IP, reason, duration, times and status, and offers lift only on active rows', async () => {
    renderSection()
    await waitForTable()

    expect(screen.getByText(bansCopy.count(3))).toBeTruthy()
    expect(screen.getByText(bansCopy.hint)).toBeTruthy()

    const activeRow = screen.getByText('203.0.113.10').closest('tr')
    expect(activeRow).not.toBeNull()
    const active = activeRow as HTMLElement
    expect(within(active).getByText('异常高频请求')).toBeTruthy()
    expect(within(active).getByText(bansCopy.minutesValue(120))).toBeTruthy()
    expect(within(active).getByText(formatDateTime(1_760_000_000))).toBeTruthy()
    expect(within(active).getByText(formatDateTime(1_760_007_200))).toBeTruthy()
    expect(within(active).getByText(bansCopy.statuses.active)).toBeTruthy()
    expect(
      within(active).getByRole('button', { name: bansCopy.liftLabel(71, '203.0.113.10') }),
    ).toBeTruthy()

    const liftedRow = screen.getByText('2001:db8::70').closest('tr')
    expect(liftedRow).not.toBeNull()
    const lifted = liftedRow as HTMLElement
    expect(within(lifted).getByText(bansCopy.statuses.lifted)).toBeTruthy()
    expect(within(lifted).getByText(formatDateTime(1_760_005_000))).toBeTruthy()
    expect(within(lifted).getByText(bansCopy.liftedBy(1))).toBeTruthy()
    expect(within(lifted).queryByRole('button')).toBeNull()

    const expiredRow = screen.getByText('198.51.100.69').closest('tr')
    expect(expiredRow).not.toBeNull()
    const expired = expiredRow as HTMLElement
    expect(within(expired).getByText(bansCopy.statuses.expired)).toBeTruthy()
    expect(within(expired).getByText('恶意注册')).toBeTruthy()
    expect(within(expired).queryByRole('button')).toBeNull()
  })

  it('filters by status and paginates through the server', async () => {
    bans = Array.from({ length: 12 }, (_, index) =>
      makeBan({
        id: 60 + index,
        ip: `203.0.113.${index + 1}`,
        reason: `原因 ${index + 1}`,
        status: index % 2 === 0 ? 'active' : 'lifted',
        lifted_at: index % 2 === 0 ? 0 : 1_760_005_000,
        lifted_by: index % 2 === 0 ? 0 : 1,
      }),
    )
    renderSection()
    await waitForTable()
    expect(screen.getByText(bansCopy.count(12))).toBeTruthy()
    expect(screen.getByText('203.0.113.1')).toBeTruthy()
    expect(screen.queryByText('203.0.113.11')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: '第 2 页' }))
    expect(await screen.findByText('203.0.113.11')).toBeTruthy()
    await waitFor(() => {
      expect(lastListQuery()).toMatchObject({ page: '2', page_size: '10' })
      expect(lastListQuery()?.status).toBeUndefined()
    })

    fireEvent.click(screen.getByRole('tab', { name: bansCopy.statuses.active }))
    expect(await screen.findByText(bansCopy.count(6))).toBeTruthy()
    await waitFor(() => {
      expect(lastListQuery()).toMatchObject({
        status: 'active',
        page: '1',
        page_size: '10',
      })
    })
    expect(screen.getByText('203.0.113.1')).toBeTruthy()
    expect(screen.queryByText('203.0.113.2')).toBeNull()
  })

  it('searches by keyword, keeps it in the request and clears it', async () => {
    bans = [
      makeBan({ id: 71, ip: '203.0.113.10', reason: '异常高频请求' }),
      makeBan({ id: 72, ip: '203.0.113.11', reason: '扫描端口' }),
      makeBan({ id: 73, ip: '2001:db8::70', reason: '测试', status: 'lifted', lifted_at: 1_760_005_000 }),
    ]
    renderSection()
    await waitForTable()
    expect(screen.getByText(bansCopy.count(3))).toBeTruthy()

    const search = screen.getByLabelText(bansCopy.searchLabel) as HTMLInputElement
    expect(screen.queryByRole('button', { name: bansCopy.clearSearch })).toBeNull()

    fireEvent.change(search, { target: { value: '  扫描  ' } })
    fireEvent.click(screen.getByRole('button', { name: bansCopy.search }))
    await waitFor(() => {
      expect(lastListQuery()).toMatchObject({ keyword: '扫描', page: '1' })
    })
    expect(await screen.findByText(bansCopy.count(1))).toBeTruthy()
    expect(screen.getByText('扫描端口')).toBeTruthy()
    expect(screen.queryByText('异常高频请求')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: bansCopy.clearSearch }))
    expect(await screen.findByText(bansCopy.count(3))).toBeTruthy()
    expect(search.value).toBe('')
    expect(screen.queryByRole('button', { name: bansCopy.clearSearch })).toBeNull()
    // 关键词已清空后再次搜索应发出不带 keyword 的请求（回到全部记录）。
    fireEvent.click(screen.getByRole('button', { name: bansCopy.search }))
    await waitFor(() => {
      expect(lastListQuery()?.keyword).toBeUndefined()
      expect(lastListQuery()).toMatchObject({ page: '1', page_size: '10' })
    })
  })

  it('shows the empty state and the filtered empty state', async () => {
    bans = []
    renderSection()

    expect(await screen.findByText(bansCopy.emptyTitle)).toBeTruthy()
    expect(screen.getByText(bansCopy.emptyReason)).toBeTruthy()
    expect(screen.getByText(bansCopy.emptyNext)).toBeTruthy()

    fireEvent.click(screen.getByRole('tab', { name: bansCopy.statuses.expired }))
    expect(await screen.findByText(bansCopy.filteredTitle)).toBeTruthy()
    expect(screen.getByText(bansCopy.filteredReason)).toBeTruthy()
    expect(screen.getByText(bansCopy.filteredNext)).toBeTruthy()
  })

  it('shows a Chinese load error and retries into the list', async () => {
    bansError = true
    renderSection()

    expect(await screen.findByText(adminErrors.loadBans)).toBeTruthy()
    expect(screen.getByText(adminCommon.loadError)).toBeTruthy()

    bansError = false
    fireEvent.click(screen.getByRole('button', { name: adminCommon.retry }))
    expect(await screen.findByText('203.0.113.10')).toBeTruthy()
  })

  it('opens the create ban dialog from the list toolbar', async () => {
    renderSection()
    await waitForTable()

    fireEvent.click(screen.getByRole('button', { name: bansCopy.add }))
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByText(bansCopy.createDialog.title)).toBeTruthy()
    fireEvent.click(within(dialog).getByRole('button', { name: copy.common.cancel }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })

  it('lifts an active ban after confirmation, toasts and refreshes the list', async () => {
    renderSection()
    await waitForTable()

    fireEvent.click(liftButton(71, '203.0.113.10'))
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByText(bansCopy.liftDialog.title(71))).toBeTruthy()
    expect(within(dialog).getByText(bansCopy.liftDialog.description)).toBeTruthy()
    expect(within(dialog).getByText('203.0.113.10')).toBeTruthy()
    expect(within(dialog).getByText('异常高频请求')).toBeTruthy()

    fireEvent.click(within(dialog).getByRole('button', { name: bansCopy.liftDialog.confirm }))
    await waitFor(() => {
      const liftCalls = recorded.filter(
        (call) => call.method === 'POST' && call.pathname === '/api/admin/waf/bans/71/lift',
      )
      expect(liftCalls).toHaveLength(1)
      expect(liftCalls[0]?.body).toBeNull()
    })
    expect(await screen.findByText(bansCopy.liftDialog.toast)).toBeTruthy()
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())

    const row = (await screen.findByText('203.0.113.10')).closest('tr')
    expect(row).not.toBeNull()
    expect(within(row as HTMLElement).getByText(bansCopy.statuses.lifted)).toBeTruthy()
    expect(within(row as HTMLElement).getByText(bansCopy.liftedBy(1))).toBeTruthy()
    expect(within(row as HTMLElement).queryByRole('button')).toBeNull()
  })

  it('returns to the first page when lifting the last row empties the current filtered page', async () => {
    bans = Array.from({ length: 11 }, (_, index) =>
      makeBan({
        id: 80 - index,
        ip: `203.0.113.${index + 1}`,
        reason: `原因 ${index + 1}`,
        status: 'active',
      }),
    )
    renderSection()
    await waitForTable()

    fireEvent.click(screen.getByRole('tab', { name: bansCopy.statuses.active }))
    expect(await screen.findByText(bansCopy.count(11))).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '第 2 页' }))
    expect(await screen.findByText('203.0.113.11')).toBeTruthy()

    fireEvent.click(liftButton(70, '203.0.113.11'))
    const dialog = await screen.findByRole('dialog')
    fireEvent.click(within(dialog).getByRole('button', { name: bansCopy.liftDialog.confirm }))

    // 第 2 页在 active 筛选下变空，页面应自动回到第 1 页并展示剩余 10 条。
    expect(await screen.findByText('203.0.113.1')).toBeTruthy()
    expect(await screen.findByText(bansCopy.count(10))).toBeTruthy()
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })

  it('maps lift conflicts and missing records to Chinese toasts and closes the dialog', async () => {
    liftError = 'IP ban is not active'
    liftStatus = 409
    renderSection()
    await waitForTable()

    fireEvent.click(liftButton(71, '203.0.113.10'))
    let dialog = await screen.findByRole('dialog')
    fireEvent.click(within(dialog).getByRole('button', { name: bansCopy.liftDialog.confirm }))
    expect(await screen.findByText(adminErrors.notActive)).toBeTruthy()
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())

    liftError = 'IP ban not found'
    liftStatus = 404
    fireEvent.click(liftButton(71, '203.0.113.10'))
    dialog = await screen.findByRole('dialog')
    fireEvent.click(within(dialog).getByRole('button', { name: bansCopy.liftDialog.confirm }))
    expect(await screen.findByText(adminErrors.notFound)).toBeTruthy()
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })

  it('shows a backend lift failure inline and keeps the dialog open', async () => {
    liftError = 'Failed to lift IP ban'
    liftStatus = 500
    renderSection()
    await waitForTable()

    fireEvent.click(liftButton(71, '203.0.113.10'))
    const dialog = await screen.findByRole('dialog')
    fireEvent.click(within(dialog).getByRole('button', { name: bansCopy.liftDialog.confirm }))

    expect(await within(dialog).findByText(adminErrors.actionFailed)).toBeTruthy()
    expect(screen.getByRole('dialog')).toBeTruthy()
    expect(screen.queryByText(bansCopy.liftDialog.toast)).toBeNull()
  })
})
