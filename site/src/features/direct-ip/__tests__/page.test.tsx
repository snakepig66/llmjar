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
import { ToastProvider } from '@/ui'

import { DirectIPPage } from '../DirectIPPage'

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
  useRouterState: () => '/console/direct-ip',
}))

const page = copy.pages.consoleDirectIp
const overviewCopy = page.overview
const formCopy = page.form
const recordsCopy = page.records
const validation = page.validation
const errors = page.errors
const shared = copy.pages.directIpCommon
const consoleShared = copy.pages.consoleShared

interface RawApplication {
  id: number
  user_id: number
  kind: 'ipv4' | 'ipv6' | 'domain'
  address: string
  node: string
  note: string
  status: 'pending' | 'approved' | 'rejected' | 'cancelled'
  reject_reason: string
  reviewed_by: number
  reviewed_at: number
  created_at: number
  updated_at: number
}

interface RawStatus {
  config: { enabled: boolean; min_topup_cents: number; node_options: string[] }
  eligible: boolean
  cumulative_topup_cents: number
  pending: RawApplication | null
  approved: RawApplication | null
}

function makeApplication(overrides: Partial<RawApplication> = {}): RawApplication {
  return {
    id: 12,
    user_id: 3,
    kind: 'ipv4',
    address: '203.0.113.10',
    node: '东京-01',
    note: 'primary node',
    status: 'pending',
    reject_reason: '',
    reviewed_by: 0,
    reviewed_at: 0,
    created_at: 1760000000,
    updated_at: 1760000000,
    ...overrides,
  }
}

function makeStatus(overrides: Partial<RawStatus> = {}): RawStatus {
  return {
    config: { enabled: true, min_topup_cents: 5000, node_options: ['东京-01', '香港-02'] },
    eligible: true,
    cumulative_topup_cents: 5058,
    pending: null,
    approved: null,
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

let status: RawStatus = makeStatus()
let applications: RawApplication[] = []
let recorded: RecordedRequest[] = []
let statusError = false
let applicationsError = false
let createError: string | null = null
let createStatus = 400
let cancelError: string | null = null
let cancelStatus = 400
let statusGate: Promise<void> | null = null
let releaseStatusGate: (() => void) | null = null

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

  if (method === 'GET' && parsed.pathname === '/api/user/direct-ip') {
    if (statusGate) await statusGate
    if (statusError) {
      return jsonResponse({ success: false, message: 'Failed to load IP direct connection status' }, 500)
    }
    return jsonResponse({ success: true, data: status })
  }

  if (method === 'GET' && parsed.pathname === '/api/user/direct-ip/applications') {
    if (applicationsError) {
      return jsonResponse(
        { success: false, message: 'Failed to load IP direct connection applications' },
        500,
      )
    }
    const statusFilter = parsed.searchParams.get('status')
    const pageNo = Number(parsed.searchParams.get('page') ?? 1)
    const pageSize = Number(parsed.searchParams.get('page_size') ?? 10)
    const filtered = statusFilter
      ? applications.filter((application) => application.status === statusFilter)
      : applications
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

  if (method === 'POST' && parsed.pathname === '/api/user/direct-ip/applications') {
    if (createError) return jsonResponse({ success: false, message: createError }, createStatus)
    const created = makeApplication({
      id: 100 + applications.length,
      user_id: 3,
      kind: (body?.kind as RawApplication['kind']) ?? 'ipv4',
      address: String(body?.address ?? ''),
      node: String(body?.node ?? ''),
      note: String(body?.note ?? ''),
      status: 'pending',
      created_at: 1760000100,
      updated_at: 1760000100,
    })
    applications = [created, ...applications]
    status = { ...status, pending: created }
    return jsonResponse({ success: true, data: created })
  }

  const cancelMatch = parsed.pathname.match(/^\/api\/user\/direct-ip\/applications\/(\d+)\/cancel$/)
  if (method === 'POST' && cancelMatch) {
    if (cancelError) return jsonResponse({ success: false, message: cancelError }, cancelStatus)
    const id = Number(cancelMatch[1])
    let cancelled: RawApplication | null = null
    applications = applications.map((application) => {
      if (application.id !== id) return application
      cancelled = { ...application, status: 'cancelled', updated_at: 1760000200 }
      return cancelled
    })
    if (!cancelled) {
      return jsonResponse({ success: false, message: 'Direct IP application not found' }, 404)
    }
    if (status.pending?.id === id) {
      status = { ...status, pending: null }
    }
    return jsonResponse({ success: true, data: cancelled })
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
        <DirectIPPage />
      </ToastProvider>
    </QueryClientProvider>,
  )
}

async function waitForOverview() {
  await screen.findByText(overviewCopy.title)
}

function submitButton(): HTMLButtonElement {
  return screen.getByRole('button', { name: formCopy.submit }) as HTMLButtonElement
}

function recordedPosts(pathname: string): RecordedRequest[] {
  return recorded.filter((call) => call.method === 'POST' && call.pathname === pathname)
}

beforeEach(() => {
  status = makeStatus()
  applications = []
  recorded = []
  statusError = false
  applicationsError = false
  createError = null
  createStatus = 400
  cancelError = null
  cancelStatus = 400
  statusGate = null
  releaseStatusGate = null
  fetchMock.mockClear()
  vi.stubGlobal('fetch', fetchMock)
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('buyer IP direct connection page', () => {
  it('shows the loading skeleton first, then the overview and a wallet link when below the threshold', async () => {
    status = makeStatus({
      config: { enabled: true, min_topup_cents: 5000, node_options: ['东京-01'] },
      eligible: false,
      cumulative_topup_cents: 2058,
    })
    statusGate = new Promise<void>((resolve) => {
      releaseStatusGate = resolve
    })
    renderPage()

    expect(await screen.findByLabelText(consoleShared.loading)).toBeTruthy()
    releaseStatusGate?.()

    await waitForOverview()
    expect(screen.getByText('¥20.58')).toBeTruthy()
    expect(screen.getByText('¥50.00')).toBeTruthy()
    expect(screen.getByText(overviewCopy.eligibleNo)).toBeTruthy()
    expect(screen.getByText(overviewCopy.ineligibleTitle)).toBeTruthy()
    expect(
      screen.getByText(overviewCopy.ineligibleReason('¥20.58', '¥50.00')),
    ).toBeTruthy()
    const walletLink = screen.getByRole('link', { name: overviewCopy.walletAction })
    expect(walletLink.getAttribute('href')).toBe('/console/wallet')
    expect(submitButton().disabled).toBe(true)
    expect((screen.getByLabelText(formCopy.address) as HTMLInputElement).disabled).toBe(true)
  })

  it('disables the form and explains when the feature is not enabled and no node options exist', async () => {
    status = makeStatus({
      config: { enabled: false, min_topup_cents: 0, node_options: [] },
      eligible: false,
      cumulative_topup_cents: 9000,
    })
    renderPage()
    await waitForOverview()

    expect(screen.getByText(overviewCopy.eligibleDisabled)).toBeTruthy()
    expect(screen.getByText(overviewCopy.notEnabledTitle)).toBeTruthy()
    expect(screen.getByText(overviewCopy.thresholdNone)).toBeTruthy()
    expect(screen.queryByRole('link', { name: overviewCopy.walletAction })).toBeNull()
    expect(submitButton().disabled).toBe(true)
    const nodeInput = screen.getByLabelText(formCopy.node) as HTMLInputElement
    expect(nodeInput.disabled).toBe(true)
    expect(nodeInput.tagName).toBe('INPUT')
  })

  it('shows current pending and approved applications and blocks a second submission while pending', async () => {
    const pending = makeApplication({ id: 31, address: '203.0.113.31' })
    const approved = makeApplication({
      id: 30,
      address: '198.51.100.7',
      status: 'approved',
      node: '香港-02',
      reviewed_by: 1,
      reviewed_at: 1760000050,
    })
    status = makeStatus({ pending, approved })
    applications = [pending, approved]
    renderPage()
    await waitForOverview()

    expect(screen.getByText(overviewCopy.applicationLabel(31))).toBeTruthy()
    expect(screen.getByText('203.0.113.31')).toBeTruthy()
    expect(screen.getByText(overviewCopy.applicationLabel(30))).toBeTruthy()
    expect(screen.getByText('198.51.100.7')).toBeTruthy()
    expect(screen.getByText(formCopy.pendingBlocked)).toBeTruthy()
    expect(submitButton().disabled).toBe(true)
  })

  it('validates the address locally and then submits a valid application with a selected node', async () => {
    renderPage()
    await waitForOverview()

    fireEvent.change(screen.getByLabelText(formCopy.kind), { target: { value: 'domain' } })
    fireEvent.change(screen.getByLabelText(formCopy.address), {
      target: { value: 'http://example.com' },
    })
    fireEvent.click(submitButton())

    expect(await screen.findByText(validation.domainInvalid)).toBeTruthy()
    expect(recordedPosts('/api/user/direct-ip/applications')).toHaveLength(0)

    fireEvent.change(screen.getByLabelText(formCopy.address), {
      target: { value: 'Example.COM' },
    })
    expect(screen.queryByText(validation.domainInvalid)).toBeNull()
    fireEvent.change(screen.getByLabelText(formCopy.node), { target: { value: '香港-02' } })
    fireEvent.change(screen.getByLabelText(formCopy.note), { target: { value: '  hello  ' } })
    fireEvent.click(submitButton())

    await waitFor(() =>
      expect(recordedPosts('/api/user/direct-ip/applications')).toHaveLength(1),
    )
    expect(recordedPosts('/api/user/direct-ip/applications')[0]?.body).toEqual({
      kind: 'domain',
      address: 'Example.COM',
      node: '香港-02',
      note: 'hello',
    })
    expect(await screen.findByText(formCopy.success)).toBeTruthy()

    // 状态刷新后进入待审核：表单禁用、待审核卡片与记录列表出现新地址。
    await waitFor(() => expect(submitButton().disabled).toBe(true))
    expect(screen.getByText(formCopy.pendingBlocked)).toBeTruthy()
    expect((await screen.findAllByText('Example.COM')).length).toBeGreaterThanOrEqual(1)
    const statusCalls = recorded.filter(
      (call) => call.method === 'GET' && call.pathname === '/api/user/direct-ip',
    )
    expect(statusCalls.length).toBeGreaterThanOrEqual(2)
  })

  it('maps an occupied-address conflict to a Chinese toast and refetches the current state', async () => {
    createError = 'That address is already in use'
    createStatus = 409
    renderPage()
    await waitForOverview()

    fireEvent.change(screen.getByLabelText(formCopy.address), {
      target: { value: '203.0.113.77' },
    })
    fireEvent.click(submitButton())

    expect(await screen.findByText(errors.addressInUse)).toBeTruthy()
    expect(recordedPosts('/api/user/direct-ip/applications')).toHaveLength(1)
    await waitFor(() => {
      const statusCalls = recorded.filter(
        (call) => call.method === 'GET' && call.pathname === '/api/user/direct-ip',
      )
      expect(statusCalls.length).toBeGreaterThanOrEqual(2)
    })
  })

  it('filters records by status and paginates through the server', async () => {
    applications = Array.from({ length: 12 }, (_, index) =>
      makeApplication({
        id: 40 + index,
        address: `203.0.113.${index + 1}`,
        status: index % 2 === 0 ? 'pending' : 'approved',
        node: '',
      }),
    )
    renderPage()
    await waitForOverview()
    expect(await screen.findByText(recordsCopy.count(12))).toBeTruthy()
    expect(screen.getByText('203.0.113.1')).toBeTruthy()
    expect(screen.queryByText('203.0.113.11')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: '第 2 页' }))
    expect(await screen.findByText('203.0.113.11')).toBeTruthy()
    await waitFor(() => {
      const listCalls = recorded.filter(
        (call) => call.method === 'GET' && call.pathname === '/api/user/direct-ip/applications',
      )
      expect(listCalls.at(-1)?.query).toMatchObject({ page: '2', page_size: '10' })
    })

    fireEvent.click(screen.getByRole('radio', { name: shared.statuses.pending }))
    expect(await screen.findByText(recordsCopy.count(6))).toBeTruthy()
    await waitFor(() => {
      const listCalls = recorded.filter(
        (call) => call.method === 'GET' && call.pathname === '/api/user/direct-ip/applications',
      )
      expect(listCalls.at(-1)?.query).toMatchObject({
        status: 'pending',
        page: '1',
        page_size: '10',
      })
    })
    expect(screen.getByText('203.0.113.1')).toBeTruthy()
    expect(screen.queryByText('203.0.113.2')).toBeNull()
  })

  it('cancels a pending application after confirmation and refreshes status and records', async () => {
    const pending = makeApplication({ id: 21, address: '203.0.113.21' })
    status = makeStatus({ pending })
    applications = [pending]
    renderPage()
    await waitForOverview()

    fireEvent.click(await screen.findByRole('button', { name: recordsCopy.cancelLabel(21) }))
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByText(recordsCopy.cancelDialog.title(21))).toBeTruthy()
    expect(
      within(dialog).getByText(recordsCopy.cancelDialog.description('203.0.113.21')),
    ).toBeTruthy()
    fireEvent.click(within(dialog).getByRole('button', { name: recordsCopy.cancelDialog.confirm }))

    await waitFor(() => expect(recordedPosts('/api/user/direct-ip/applications/21/cancel')).toHaveLength(1))
    expect(await screen.findByText(recordsCopy.cancelDialog.toast)).toBeTruthy()
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull()
      expect(screen.queryByRole('button', { name: recordsCopy.cancelLabel(21) })).toBeNull()
    })
    expect(await screen.findByText(overviewCopy.noPending)).toBeTruthy()
    const cancelledRow = screen
      .getAllByText('203.0.113.21')
      .map((element) => element.closest('tr'))
      .find((row): row is HTMLTableRowElement => row !== null)
    expect(cancelledRow).toBeTruthy()
    expect(within(cancelledRow as HTMLTableRowElement).getByText(shared.statuses.cancelled)).toBeTruthy()
  })

  it('maps a cancel conflict to a Chinese toast and closes the dialog', async () => {
    cancelError = 'Only pending IP direct connection applications can be cancelled'
    cancelStatus = 409
    const pending = makeApplication({ id: 22, address: '203.0.113.22' })
    status = makeStatus({ pending })
    applications = [pending]
    renderPage()
    await waitForOverview()

    fireEvent.click(await screen.findByRole('button', { name: recordsCopy.cancelLabel(22) }))
    const dialog = await screen.findByRole('dialog')
    fireEvent.click(within(dialog).getByRole('button', { name: recordsCopy.cancelDialog.confirm }))

    expect(await screen.findByText(errors.notPendingCancel)).toBeTruthy()
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })

  it('shows the empty state and a record load error with retry', async () => {
    applicationsError = true
    renderPage()
    await waitForOverview()

    expect(await screen.findByText(errors.loadApplications)).toBeTruthy()
    expect(screen.getByText(consoleShared.errorTitle)).toBeTruthy()

    applicationsError = false
    fireEvent.click(screen.getByRole('button', { name: consoleShared.retry }))

    expect(await screen.findByText(recordsCopy.emptyTitle)).toBeTruthy()
    expect(screen.getByText(recordsCopy.emptyReason)).toBeTruthy()
  })

  it('shows a status load error and retries into the overview', async () => {
    statusError = true
    renderPage()

    expect(await screen.findByText(errors.loadStatus)).toBeTruthy()
    expect(screen.getByText(consoleShared.errorTitle)).toBeTruthy()

    statusError = false
    fireEvent.click(screen.getByRole('button', { name: consoleShared.retry }))

    await waitForOverview()
    expect(screen.getByText(overviewCopy.eligibleYes)).toBeTruthy()
  })
})
