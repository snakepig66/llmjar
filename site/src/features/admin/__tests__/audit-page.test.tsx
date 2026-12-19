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
import { writeClipboard } from '@/lib/clipboard'
import { ToastProvider } from '@/ui'

import { OpsAuditPage } from '../OpsAuditPage'

vi.mock('@/lib/clipboard', () => ({ writeClipboard: vi.fn(async () => true) }))

const mockedWrite = vi.mocked(writeClipboard)
const page = copy.pages.adminAudit
const filterCopy = page.filters
const common = copy.pages.adminCommon

const TOKEN_REF_1 = 'abcdef0123456789'.repeat(4)
const TOKEN_REF_2 = '0123456789abcdef'.repeat(4)

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

interface RecordedCall {
  method: string
  url: string
}

type AuditFixture = Record<string, unknown>

function makeOperationAudit(overrides: AuditFixture = {}): AuditFixture {
  return {
    id: 1,
    event_id: 'evt-1',
    user_id: 7,
    username: 'alice',
    actor_role: 100,
    created_at: 1_700_000_000,
    category: 'operation',
    action: 'redemption.create',
    token_ref: TOKEN_REF_1,
    auth_method: 'session',
    ip: '203.0.113.5',
    user_agent: 'Mozilla/5.0 Test',
    method: 'POST',
    route: '/api/redemption/',
    status: 200,
    success: true,
    request_id: 'req-0001',
    content: 'POST /api/redemption/',
    other: {
      op: { action: 'redemption.create', params: { name: '十月活动', count: 2 } },
      admin_info: { admin_id: 7, admin_username: 'alice', admin_role: 100, auth_method: 'session' },
      audit_info: {
        method: 'POST',
        route: '/api/redemption/',
        path: '/api/redemption/',
        status: 200,
        success: true,
      },
    },
    ...overrides,
  }
}

function makeFailedTokenAudit(overrides: AuditFixture = {}): AuditFixture {
  return {
    id: 2,
    event_id: 'evt-2',
    user_id: 8,
    username: 'bob',
    actor_role: 1,
    created_at: 1_700_000_100,
    category: 'access_token',
    action: '',
    token_ref: TOKEN_REF_2,
    auth_method: 'access_token',
    ip: '198.51.100.9',
    user_agent: 'curl/8.1.2',
    method: 'POST',
    route: '/api/token/',
    status: 403,
    success: false,
    request_id: 'req-0002',
    content: '<img src=x onerror=alert(1)>',
    other: {
      op: {
        action: 'token.key_view',
        params: { failure_reason: 'scope_denied', required_scope: 'token:write' },
      },
      audit_info: {
        method: 'POST',
        route: '/api/token/',
        path: '/api/token/',
        status: 403,
        success: false,
      },
    },
    ...overrides,
  }
}

function makeLoginAudit(overrides: AuditFixture = {}): AuditFixture {
  return {
    id: 3,
    event_id: 'evt-3',
    user_id: 0,
    username: '',
    actor_role: 0,
    created_at: 1_700_000_200,
    category: 'login',
    action: 'generic',
    token_ref: '',
    auth_method: 'session',
    ip: '',
    user_agent: '',
    method: '',
    route: '',
    status: 0,
    success: true,
    request_id: 'req-0003',
    content: '用户登录成功',
    other: {},
    ...overrides,
  }
}

let auditLogs: AuditFixture[] = []
let calls: RecordedCall[] = []
let loadError: string | null = null

const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = String(input)
  const method = (init?.method ?? 'GET').toUpperCase()
  const parsed = new URL(url, 'http://localhost')
  calls.push({ method, url })

  if (method === 'GET' && parsed.pathname === '/api/audit') {
    if (loadError) return jsonResponse({ success: false, message: loadError }, 500)
    const pageNo = Number(parsed.searchParams.get('p') ?? '1')
    const pageSize = Number(parsed.searchParams.get('page_size') ?? '20')
    let rows = [...auditLogs].sort(
      (a, b) =>
        Number(b.created_at ?? 0) - Number(a.created_at ?? 0) ||
        String(b.event_id ?? '').localeCompare(String(a.event_id ?? '')),
    )
    const username = parsed.searchParams.get('username') ?? ''
    const category = parsed.searchParams.get('category') ?? ''
    const requestId = parsed.searchParams.get('request_id') ?? ''
    const tokenRef = parsed.searchParams.get('token_ref') ?? ''
    const excludeTokenRef = parsed.searchParams.get('exclude_token_ref') ?? ''
    const start = Number(parsed.searchParams.get('start_timestamp') ?? '0')
    const end = Number(parsed.searchParams.get('end_timestamp') ?? '0')
    const success = parsed.searchParams.get('success') ?? ''
    if (username) rows = rows.filter((row) => row.username === username)
    if (category) rows = rows.filter((row) => row.category === category)
    if (requestId) rows = rows.filter((row) => row.request_id === requestId)
    if (tokenRef) rows = rows.filter((row) => row.token_ref === tokenRef)
    if (excludeTokenRef) rows = rows.filter((row) => row.token_ref !== excludeTokenRef)
    if (start > 0) rows = rows.filter((row) => Number(row.created_at ?? 0) >= start)
    if (end > 0) rows = rows.filter((row) => Number(row.created_at ?? 0) <= end)
    if (success === 'true') rows = rows.filter((row) => row.success === true)
    if (success === 'false') rows = rows.filter((row) => row.success === false)
    return jsonResponse({
      success: true,
      data: {
        page: pageNo,
        page_size: pageSize,
        total: rows.length,
        items: rows.slice((pageNo - 1) * pageSize, pageNo * pageSize),
      },
    })
  }

  return jsonResponse({ success: false, message: 'not found' }, 404)
})

beforeEach(() => {
  auditLogs = []
  calls = []
  loadError = null
  fetchMock.mockClear()
  mockedWrite.mockClear()
  vi.stubGlobal('fetch', fetchMock)
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

function renderPage() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: 0 } },
  })
  return render(
    <QueryClientProvider client={queryClient}>
      <ToastProvider>
        <OpsAuditPage />
      </ToastProvider>
    </QueryClientProvider>,
  )
}

function rowOf(target: string | HTMLElement): HTMLTableRowElement {
  const element = typeof target === 'string' ? screen.getByText(target) : target
  const row = element.closest('tr')
  expect(row).not.toBeNull()
  return row as HTMLTableRowElement
}

function lastAuditGetCall(): RecordedCall | undefined {
  return [...calls].reverse().find((call) => call.method === 'GET' && call.url.startsWith('/api/audit'))
}

describe('ops audit page', () => {
  it('renders time, user, category, action, route, method/status, result, request id, masked fingerprint, ip and summary', async () => {
    auditLogs = [makeOperationAudit(), makeFailedTokenAudit(), makeLoginAudit()]
    renderPage()

    const row1 = rowOf(await screen.findByText('req-0001'))
    expect(within(row1).getByText('2023-11-15 06:13:20')).toBeTruthy()
    expect(within(row1).getByText('alice')).toBeTruthy()
    expect(within(row1).getByText('#7 · 超级管理员')).toBeTruthy()
    expect(within(row1).getByText('运营操作')).toBeTruthy()
    expect(within(row1).getByText('redemption.create')).toBeTruthy()
    expect(within(row1).getByText('/api/redemption/')).toBeTruthy()
    expect(within(row1).getByText('POST')).toBeTruthy()
    expect(within(row1).getByText('200')).toBeTruthy()
    expect(within(row1).getByText('成功')).toBeTruthy()
    expect(within(row1).getByText('abcdef01…6789')).toBeTruthy()
    expect(within(row1).getByText('203.0.113.5')).toBeTruthy()
    expect(within(row1).getByText('POST /api/redemption/')).toBeTruthy()
    expect(
      within(row1).getByRole('button', { name: page.detailLabel('req-0001') }),
    ).toBeTruthy()

    const row2 = rowOf('req-0002')
    expect(within(row2).getByText('bob')).toBeTruthy()
    expect(within(row2).getByText('#8 · 普通用户')).toBeTruthy()
    expect(within(row2).getByText('访问令牌')).toBeTruthy()
    expect(within(row2).getByText('token.key_view')).toBeTruthy()
    expect(within(row2).getByText('/api/token/')).toBeTruthy()
    expect(within(row2).getByText('403')).toBeTruthy()
    expect(within(row2).getByText('失败')).toBeTruthy()
    expect(within(row2).getByText('访问令牌缺少所需权限')).toBeTruthy()
    expect(within(row2).getByText('01234567…cdef')).toBeTruthy()
    expect(within(row2).getByText('198.51.100.9')).toBeTruthy()

    const row3 = rowOf('req-0003')
    expect(within(row3).getByText('未知角色')).toBeTruthy()
    expect(within(row3).getByText('登录')).toBeTruthy()
    expect(within(row3).getByText('通用操作')).toBeTruthy()
    expect(within(row3).getByText('成功')).toBeTruthy()
    expect(within(row3).getByText('用户登录成功')).toBeTruthy()

    // Full fingerprints and the fact that the content contains HTML never leak into the list.
    expect(screen.queryByText(TOKEN_REF_1)).toBeNull()
    expect(screen.queryByText(TOKEN_REF_2)).toBeNull()
    expect(screen.getByText('共 3 条审计记录')).toBeTruthy()
  })

  it('applies server-side filters, normalizes fingerprints, and resets to all records', async () => {
    auditLogs = [makeOperationAudit(), makeFailedTokenAudit(), makeLoginAudit()]
    renderPage()
    await screen.findByText('req-0001')

    fireEvent.change(screen.getByLabelText(filterCopy.username), { target: { value: 'alice' } })
    fireEvent.change(screen.getByLabelText(filterCopy.category), { target: { value: 'operation' } })
    fireEvent.click(screen.getByRole('radio', { name: filterCopy.resultSuccess }))
    fireEvent.change(screen.getByLabelText(filterCopy.requestId), {
      target: { value: ' req-0001 ' },
    })
    fireEvent.change(screen.getByLabelText(filterCopy.tokenRef), {
      target: { value: ` ${TOKEN_REF_1.toUpperCase()} ` },
    })
    fireEvent.change(screen.getByLabelText(filterCopy.excludeTokenRef), {
      target: { value: TOKEN_REF_2.toUpperCase() },
    })
    fireEvent.click(screen.getByRole('button', { name: filterCopy.apply }))

    await waitFor(() =>
      expect(lastAuditGetCall()?.url).toContain('username=alice'),
    )
    const last = lastAuditGetCall()
    expect(last?.url).toContain('p=1')
    expect(last?.url).toContain('category=operation')
    expect(last?.url).toContain('request_id=req-0001')
    expect(last?.url).toContain(`token_ref=${TOKEN_REF_1}`)
    expect(last?.url).toContain(`exclude_token_ref=${TOKEN_REF_2}`)
    expect(last?.url).toContain('success=true')
    expect(last?.url).not.toContain(TOKEN_REF_1.toUpperCase())

    expect(await screen.findByText('req-0001')).toBeTruthy()
    await waitFor(() => expect(screen.queryByText('req-0002')).toBeNull())
    expect(screen.queryByText('req-0003')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: filterCopy.reset }))
    expect(await screen.findByText('req-0002')).toBeTruthy()
    expect(screen.getByText('req-0003')).toBeTruthy()
    expect((screen.getByLabelText(filterCopy.username) as HTMLInputElement).value).toBe('')
    expect((screen.getByLabelText(filterCopy.tokenRef) as HTMLInputElement).value).toBe('')
  })

  it('rejects invalid fingerprints and reversed date ranges before querying, then applies a valid range', async () => {
    auditLogs = [makeOperationAudit(), makeFailedTokenAudit(), makeLoginAudit()]
    renderPage()
    await screen.findByText('req-0001')
    const auditGets = () =>
      calls.filter((call) => call.method === 'GET' && call.url.startsWith('/api/audit')).length
    const initialGets = auditGets()

    fireEvent.change(screen.getByLabelText(filterCopy.tokenRef), { target: { value: 'xyz' } })
    fireEvent.change(screen.getByLabelText(filterCopy.excludeTokenRef), {
      target: { value: 'abc' },
    })
    fireEvent.click(screen.getByRole('button', { name: filterCopy.apply }))
    expect(await screen.findByText(page.filterErrors.tokenRefInvalid)).toBeTruthy()
    expect(screen.getByText(page.filterErrors.excludeTokenRefInvalid)).toBeTruthy()
    expect(auditGets()).toBe(initialGets)

    fireEvent.change(screen.getByLabelText(filterCopy.tokenRef), { target: { value: '' } })
    fireEvent.change(screen.getByLabelText(filterCopy.excludeTokenRef), { target: { value: '' } })
    fireEvent.change(screen.getByLabelText(filterCopy.startDate), {
      target: { value: '2023-11-16' },
    })
    fireEvent.change(screen.getByLabelText(filterCopy.endDate), {
      target: { value: '2023-11-15' },
    })
    fireEvent.click(screen.getByRole('button', { name: filterCopy.apply }))
    expect(await screen.findByText(page.filterErrors.timeRangeInvalid)).toBeTruthy()
    expect(auditGets()).toBe(initialGets)

    fireEvent.change(screen.getByLabelText(filterCopy.startDate), {
      target: { value: '2023-11-15' },
    })
    fireEvent.click(screen.getByRole('button', { name: filterCopy.apply }))
    await waitFor(() =>
      expect(lastAuditGetCall()?.url).toContain('start_timestamp=1699977600'),
    )
    const last = lastAuditGetCall()
    expect(last?.url).toContain('end_timestamp=1700063999')
    expect(last?.url).not.toContain('token_ref=')
    expect(await screen.findByText('req-0003')).toBeTruthy()
  })

  it('requests and renders the next page', async () => {
    auditLogs = Array.from({ length: 25 }, (_, index) =>
      makeOperationAudit({
        id: index + 1,
        event_id: `evt-${index + 1}`,
        request_id: `req-${String(index + 1).padStart(4, '0')}`,
        created_at: 1_700_000_000 + index,
        username: `user-${index + 1}`,
      }),
    )
    renderPage()
    await screen.findByText('req-0025')

    fireEvent.click(screen.getByRole('button', { name: '下一页' }))
    expect(await screen.findByText('req-0005')).toBeTruthy()
    expect(screen.getByText('第 2 / 2 页 · 共 25 条')).toBeTruthy()
    expect(
      calls.some(
        (call) =>
          call.method === 'GET' &&
          call.url.startsWith('/api/audit') &&
          call.url.includes('p=2'),
      ),
    ).toBe(true)
  })

  it('opens a safe detail view with fields and JSON metadata, and copies ids', async () => {
    auditLogs = [makeFailedTokenAudit()]
    renderPage()
    await screen.findByText('req-0002')

    fireEvent.click(screen.getByRole('button', { name: page.detailLabel('req-0002') }))
    const drawer = await screen.findByRole('dialog')
    expect(within(drawer).getByText(page.drawer.title)).toBeTruthy()
    expect(within(drawer).getByText(page.drawer.basic)).toBeTruthy()
    expect(within(drawer).getByText('token.key_view')).toBeTruthy()
    expect(within(drawer).getByText('/api/token/')).toBeTruthy()
    expect(within(drawer).getByText('403')).toBeTruthy()
    expect(within(drawer).getByText('访问令牌缺少所需权限')).toBeTruthy()
    expect(within(drawer).getByText('01234567…cdef')).toBeTruthy()
    // HTML-looking content is shown as literal text, never injected as markup.
    expect(within(drawer).getByText('<img src=x onerror=alert(1)>')).toBeTruthy()
    expect(drawer.querySelector('img')).toBeNull()

    expect(within(drawer).getByText(page.drawer.metadata)).toBeTruthy()
    const metadata = drawer.querySelector('pre')?.textContent ?? ''
    expect(metadata).toContain('"required_scope": "token:write"')
    expect(metadata).toContain('"failure_reason": "scope_denied"')
    expect(screen.queryByText(TOKEN_REF_2)).toBeNull()

    fireEvent.click(within(drawer).getByRole('button', { name: page.drawer.copyRequestId }))
    await waitFor(() => expect(mockedWrite).toHaveBeenCalledWith('req-0002'))

    fireEvent.click(within(drawer).getByRole('button', { name: copy.actions.close }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })

  it('shows the load error, recovers on retry, and distinguishes base and filtered empty states', async () => {
    loadError = 'load failed'
    renderPage()
    expect(await screen.findByText(common.loadError)).toBeTruthy()
    expect(screen.getByText(common.errors.generic)).toBeTruthy()

    loadError = null
    auditLogs = [makeOperationAudit()]
    fireEvent.click(screen.getByRole('button', { name: common.retry }))
    expect(await screen.findByText('req-0001')).toBeTruthy()

    cleanup()
    auditLogs = []
    renderPage()
    expect(await screen.findByText(page.empty.title)).toBeTruthy()
    expect(screen.getByText(page.empty.reason)).toBeTruthy()

    cleanup()
    auditLogs = [makeOperationAudit()]
    renderPage()
    await screen.findByText('req-0001')
    fireEvent.change(screen.getByLabelText(filterCopy.username), {
      target: { value: 'nobody' },
    })
    fireEvent.click(screen.getByRole('button', { name: filterCopy.apply }))
    expect(await screen.findByText(page.empty.filteredTitle)).toBeTruthy()
    expect(screen.getByText(page.empty.filteredReason)).toBeTruthy()

    fireEvent.click(screen.getAllByRole('button', { name: filterCopy.reset })[0])
    expect(await screen.findByText('req-0001')).toBeTruthy()
  })

  it('renders Chinese labels for new operation actions in the row and drawer while keeping unknown actions raw', async () => {
    auditLogs = [
      makeOperationAudit({
        id: 10,
        event_id: 'evt-10',
        request_id: 'req-0010',
        action: 'invoice.issue',
        content: 'Issued invoice request #3',
        other: { op: { action: 'invoice.issue', params: { request_id: 3 } } },
      }),
      makeOperationAudit({
        id: 11,
        event_id: 'evt-11',
        request_id: 'req-0011',
        action: 'custom.unknown',
        content: 'Custom action',
        other: { op: { action: 'custom.unknown', params: {} } },
      }),
    ]
    renderPage()

    const mappedRow = rowOf(await screen.findByText('req-0010'))
    expect(within(mappedRow).getByText(page.actions['invoice.issue'])).toBeTruthy()
    expect(within(mappedRow).queryByText('invoice.issue')).toBeNull()

    const unknownRow = rowOf('req-0011')
    expect(within(unknownRow).getByText('custom.unknown')).toBeTruthy()

    fireEvent.click(
      within(mappedRow).getByRole('button', { name: page.detailLabel('req-0010') }),
    )
    const drawer = await screen.findByRole('dialog')
    expect(within(drawer).getByText(page.actions['invoice.issue'])).toBeTruthy()
    expect(within(drawer).queryByText('invoice.issue')).toBeNull()
  })
})
