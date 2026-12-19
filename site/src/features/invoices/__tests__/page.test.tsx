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

import { InvoicePage } from '../InvoicePage'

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

const page = copy.pages.consoleInvoices
const overview = page.overview
const formCopy = page.form
const previewCopy = formCopy.preview
const records = page.records
const validation = page.validation
const errors = page.errors
const shared = copy.pages.invoiceCommon
const consoleShared = copy.pages.consoleShared

interface RawKind {
  code: string
  name: string
  tax_rate_bps: number
}

interface RawConfig {
  enabled: boolean
  min_amount_cents: number
  email_required: boolean
  kinds: RawKind[]
}

interface RawRequest {
  id: number
  user_id: number
  kind: string
  kind_name: string
  tax_rate_bps: number
  amount_cents: number
  tax_cents: number
  face_amount_cents: number
  title: string
  tax_no: string
  email: string
  note: string
  status: 'pending' | 'issued' | 'rejected' | 'cancelled'
  invoice_no: string
  reject_reason: string
  reviewed_by: number
  reviewed_at: number
  created_at: number
  updated_at: number
}

const defaultConfig: RawConfig = {
  enabled: true,
  min_amount_cents: 10000,
  email_required: false,
  kinds: [
    { code: 'vat_normal', name: '增值税普通发票', tax_rate_bps: 600 },
    { code: 'vat_special', name: '增值税专用发票', tax_rate_bps: 1300 },
  ],
}

function makeRequest(overrides: Partial<RawRequest> = {}): RawRequest {
  return {
    id: 12,
    user_id: 3,
    kind: 'vat_normal',
    kind_name: '增值税普通发票',
    tax_rate_bps: 600,
    amount_cents: 10000,
    tax_cents: 600,
    face_amount_cents: 10600,
    title: '测试抬头',
    tax_no: '',
    email: '',
    note: '',
    status: 'pending',
    invoice_no: '',
    reject_reason: '',
    reviewed_by: 0,
    reviewed_at: 0,
    created_at: 1760000000,
    updated_at: 1760000000,
    ...overrides,
  }
}

function issuedRequest(overrides: Partial<RawRequest> = {}): RawRequest {
  return makeRequest({
    id: 30,
    title: '已开具的抬头',
    status: 'issued',
    invoice_no: 'FP-2026-0001',
    reviewed_by: 1,
    reviewed_at: 1760000050,
    ...overrides,
  })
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

let config: RawConfig = defaultConfig
let totalTopUpCents = 50000
let requests: RawRequest[] = []
let recorded: RecordedRequest[] = []
let summaryError = false
let requestsError = false
let createError: string | null = null
let createStatus = 400
let cancelError: string | null = null
let cancelStatus = 400
let summaryGate: Promise<void> | null = null
let releaseSummaryGate: (() => void) | null = null

function currentSummary() {
  const used = requests
    .filter((request) => request.status === 'pending' || request.status === 'issued')
    .reduce((sum, request) => sum + request.amount_cents, 0)
  return {
    config,
    total_topup_cents: totalTopUpCents,
    used_cents: used,
    available_cents: Math.max(totalTopUpCents - used, 0),
  }
}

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

  if (method === 'GET' && parsed.pathname === '/api/user/invoices') {
    if (summaryGate) await summaryGate
    if (summaryError) {
      return jsonResponse({ success: false, message: 'Failed to load invoice summary' }, 500)
    }
    return jsonResponse({ success: true, data: currentSummary() })
  }

  if (method === 'GET' && parsed.pathname === '/api/user/invoices/requests') {
    if (requestsError) {
      return jsonResponse({ success: false, message: 'Failed to load invoice requests' }, 500)
    }
    const statusFilter = parsed.searchParams.get('status')
    const pageNo = Number(parsed.searchParams.get('page') ?? 1)
    const pageSize = Number(parsed.searchParams.get('page_size') ?? 10)
    const filtered = statusFilter
      ? requests.filter((request) => request.status === statusFilter)
      : requests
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

  if (method === 'POST' && parsed.pathname === '/api/user/invoices/requests') {
    if (createError) return jsonResponse({ success: false, message: createError }, createStatus)
    const kind = config.kinds.find((item) => item.code === String(body?.kind ?? ''))
    const amount = Number(body?.amount_cents ?? 0)
    const bps = kind?.tax_rate_bps ?? 0
    const tax = Math.round((amount * bps) / 10000)
    const created = makeRequest({
      id: 100 + requests.length,
      kind: kind?.code ?? String(body?.kind ?? ''),
      kind_name: kind?.name ?? '',
      tax_rate_bps: bps,
      amount_cents: amount,
      tax_cents: tax,
      face_amount_cents: amount + tax,
      title: String(body?.title ?? ''),
      tax_no: String(body?.tax_no ?? ''),
      email: String(body?.email ?? ''),
      note: String(body?.note ?? ''),
      status: 'pending',
      created_at: 1760000100,
      updated_at: 1760000100,
    })
    requests = [created, ...requests]
    return jsonResponse({ success: true, data: created })
  }

  const cancelMatch = parsed.pathname.match(/^\/api\/user\/invoices\/requests\/(\d+)\/cancel$/)
  if (method === 'POST' && cancelMatch) {
    if (cancelError) return jsonResponse({ success: false, message: cancelError }, cancelStatus)
    const id = Number(cancelMatch[1])
    let cancelled: RawRequest | null = null
    requests = requests.map((request) => {
      if (request.id !== id) return request
      cancelled = {
        ...request,
        status: 'cancelled',
        updated_at: 1760000200,
      }
      return cancelled
    })
    if (!cancelled) {
      return jsonResponse({ success: false, message: 'Invoice request not found' }, 404)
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
        <InvoicePage />
      </ToastProvider>
    </QueryClientProvider>,
  )
}

async function waitForOverview() {
  await screen.findByRole('heading', { name: overview.title })
}

function overviewSection(): HTMLElement {
  const heading = screen.getByRole('heading', { name: overview.title })
  const section = heading.closest('section')
  if (!section) throw new Error('overview section missing')
  return section
}

function submitButton(): HTMLButtonElement {
  return screen.getByRole('button', { name: formCopy.submit }) as HTMLButtonElement
}

function recordedPosts(pathname: string): RecordedRequest[] {
  return recorded.filter((call) => call.method === 'POST' && call.pathname === pathname)
}

function listCalls(): RecordedRequest[] {
  return recorded.filter(
    (call) => call.method === 'GET' && call.pathname === '/api/user/invoices/requests',
  )
}

function summaryCalls(): RecordedRequest[] {
  return recorded.filter(
    (call) => call.method === 'GET' && call.pathname === '/api/user/invoices',
  )
}

beforeEach(() => {
  config = defaultConfig
  totalTopUpCents = 50000
  requests = []
  recorded = []
  summaryError = false
  requestsError = false
  createError = null
  createStatus = 400
  cancelError = null
  cancelStatus = 400
  summaryGate = null
  releaseSummaryGate = null
  fetchMock.mockClear()
  vi.stubGlobal('fetch', fetchMock)
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('buyer invoices page', () => {
  it('shows the loading skeleton first, then the overview, kinds, enabled form and empty list', async () => {
    summaryGate = new Promise<void>((resolve) => {
      releaseSummaryGate = resolve
    })
    renderPage()

    expect(await screen.findByLabelText(consoleShared.loading)).toBeTruthy()
    releaseSummaryGate?.()
    await waitForOverview()

    const overviewRegion = overviewSection()
    expect(within(overviewRegion).getAllByText('¥500.00')).toHaveLength(2)
    expect(within(overviewRegion).getByText('¥0')).toBeTruthy()
    expect(within(overviewRegion).getByText('¥100.00')).toBeTruthy()
    expect(
      within(overviewRegion).getByText(
        overview.kindMeta('增值税普通发票', '6%'),
      ),
    ).toBeTruthy()
    expect(
      within(overviewRegion).getByText(
        overview.kindMeta('增值税专用发票', '13%'),
      ),
    ).toBeTruthy()
    expect(within(overviewRegion).getByText(overview.processNotice)).toBeTruthy()

    const kindSelect = screen.getByLabelText(formCopy.kind) as HTMLSelectElement
    expect(kindSelect.value).toBe('vat_normal')
    expect(kindSelect.options[0]?.textContent).toBe(
      formCopy.kindOption('增值税普通发票', '6%'),
    )
    expect(kindSelect.options[1]?.textContent).toBe(
      formCopy.kindOption('增值税专用发票', '13%'),
    )
    expect(submitButton().disabled).toBe(false)
    const preview = screen.getByRole('region', { name: previewCopy.title })
    expect(within(preview).getByText(previewCopy.pending)).toBeTruthy()
    expect(within(preview).getByText('6%')).toBeTruthy()
    expect(within(preview).getAllByText(copy.common.none)).toHaveLength(2)

    expect(await screen.findByText(records.emptyTitle)).toBeTruthy()
    expect(screen.getByText(records.emptyReason)).toBeTruthy()
    expect(screen.getByText(records.emptyNext)).toBeTruthy()
  })

  it('disables the form and explains when invoices are not enabled', async () => {
    config = { ...defaultConfig, enabled: false }
    renderPage()
    await waitForOverview()

    const overviewRegion = overviewSection()
    expect(within(overviewRegion).getByText(overview.notEnabledTitle)).toBeTruthy()
    expect(within(overviewRegion).getByText(overview.notEnabledReason)).toBeTruthy()
    expect(within(overviewRegion).queryByRole('link', { name: overview.walletAction })).toBeNull()
    expect(submitButton().disabled).toBe(true)
    expect((screen.getByLabelText(formCopy.kind) as HTMLSelectElement).disabled).toBe(true)
    expect((screen.getByLabelText(formCopy.amount) as HTMLInputElement).disabled).toBe(true)
    expect(
      (screen.getByRole('button', { name: formCopy.useAll }) as HTMLButtonElement).disabled,
    ).toBe(true)
    expect(await screen.findByText(records.emptyTitle)).toBeTruthy()
  })

  it('explains when no invoice kind is configured', async () => {
    config = { ...defaultConfig, kinds: [] }
    renderPage()
    await waitForOverview()

    const overviewRegion = overviewSection()
    expect(within(overviewRegion).getByText(overview.noKindsTitle)).toBeTruthy()
    expect(within(overviewRegion).getByText(overview.noKindsReason)).toBeTruthy()
    expect(within(overviewRegion).getByText(overview.kindsEmpty)).toBeTruthy()
    expect(submitButton().disabled).toBe(true)
    expect((screen.getByLabelText(formCopy.kind) as HTMLSelectElement).options).toHaveLength(0)
  })

  it('blocks applying below the minimum and links to the wallet for top-ups', async () => {
    totalTopUpCents = 5000
    renderPage()
    await waitForOverview()

    const overviewRegion = overviewSection()
    expect(within(overviewRegion).getByText(overview.belowMinTitle)).toBeTruthy()
    expect(
      within(overviewRegion).getByText(overview.belowMinReason('¥50.00', '¥100.00')),
    ).toBeTruthy()
    const walletLink = screen.getByRole('link', { name: overview.walletAction })
    expect(walletLink.getAttribute('href')).toBe('/console/wallet')
    expect(walletLink.closest('a')).toBeTruthy()
    expect(submitButton().disabled).toBe(true)
    expect((screen.getByLabelText(formCopy.titleLabel) as HTMLInputElement).disabled).toBe(
      true,
    )
    expect(await screen.findByText(records.emptyTitle)).toBeTruthy()
  })

  it('shows a no-quota warning when there is no invoiceable amount', async () => {
    totalTopUpCents = 0
    renderPage()
    await waitForOverview()

    const overviewRegion = overviewSection()
    expect(within(overviewRegion).getByText(overview.noQuotaTitle)).toBeTruthy()
    expect(within(overviewRegion).getByText(overview.noQuotaReason)).toBeTruthy()
    expect(overviewRegion.querySelector('a[href="/console/wallet"]')).toBeTruthy()
    expect(submitButton().disabled).toBe(true)
  })

  it('previews tax and face amount for the selected kind and fills the available quota', async () => {
    totalTopUpCents = 50000
    requests = [issuedRequest({ amount_cents: 10000, tax_cents: 600, face_amount_cents: 10600 })]
    renderPage()
    await waitForOverview()

    const preview = screen.getByRole('region', { name: previewCopy.title })
    fireEvent.change(screen.getByLabelText(formCopy.amount), { target: { value: '123.45' } })
    expect(within(preview).getByText('6%')).toBeTruthy()
    expect(within(preview).getByText('¥7.41')).toBeTruthy()
    expect(within(preview).getByText('¥130.86')).toBeTruthy()
    expect(within(preview).queryByText(previewCopy.pending)).toBeNull()

    fireEvent.change(screen.getByLabelText(formCopy.kind), {
      target: { value: 'vat_special' },
    })
    expect(within(preview).getByText('13%')).toBeTruthy()
    expect(within(preview).getByText('¥16.05')).toBeTruthy()
    expect(within(preview).getByText('¥139.50')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: formCopy.useAll }))
    expect((screen.getByLabelText(formCopy.amount) as HTMLInputElement).value).toBe('400')
    expect(within(preview).getByText('¥52.00')).toBeTruthy()
    expect(within(preview).getByText('¥452.00')).toBeTruthy()
  })

  it('submits a valid request, toasts, refreshes the summary and list and resets the form', async () => {
    requests = [issuedRequest({ amount_cents: 10000, tax_cents: 600, face_amount_cents: 10600 })]
    renderPage()
    await waitForOverview()

    fireEvent.change(screen.getByLabelText(formCopy.kind), {
      target: { value: 'vat_special' },
    })
    fireEvent.change(screen.getByLabelText(formCopy.amount), {
      target: { value: '100' },
    })
    fireEvent.change(screen.getByLabelText(formCopy.titleLabel), {
      target: { value: ' 杭州某某科技有限公司 ' },
    })
    fireEvent.change(screen.getByLabelText(formCopy.taxNo), {
      target: { value: ' 91330100MA2XXXXXXX ' },
    })
    fireEvent.change(screen.getByLabelText(formCopy.emailOptional), {
      target: { value: ' bill@example.com ' },
    })
    fireEvent.change(screen.getByLabelText(formCopy.note), {
      target: { value: ' 请尽快开票 ' },
    })
    fireEvent.click(submitButton())

    await waitFor(() =>
      expect(recordedPosts('/api/user/invoices/requests')).toHaveLength(1),
    )
    expect(recordedPosts('/api/user/invoices/requests')[0]?.body).toEqual({
      kind: 'vat_special',
      amount_cents: 10000,
      title: '杭州某某科技有限公司',
      tax_no: '91330100MA2XXXXXXX',
      email: 'bill@example.com',
      note: '请尽快开票',
    })
    expect(await screen.findByText(formCopy.success)).toBeTruthy()

    await waitFor(() =>
      expect(within(overviewSection()).getByText('¥300.00')).toBeTruthy(),
    )
    expect(within(overviewSection()).getByText('¥200.00')).toBeTruthy()
    expect(summaryCalls().length).toBeGreaterThanOrEqual(2)
    expect(listCalls().length).toBeGreaterThanOrEqual(2)

    const row = (await screen.findByText('杭州某某科技有限公司')).closest('tr')
    expect(row).not.toBeNull()
    expect(within(row as HTMLElement).getByText('增值税专用发票')).toBeTruthy()
    expect(within(row as HTMLElement).getByText('¥100.00')).toBeTruthy()
    expect(within(row as HTMLElement).getByText('¥13.00')).toBeTruthy()
    expect(within(row as HTMLElement).getByText('¥113.00')).toBeTruthy()
    expect(within(row as HTMLElement).getByText(shared.statuses.pending)).toBeTruthy()

    expect((screen.getByLabelText(formCopy.kind) as HTMLSelectElement).value).toBe('vat_normal')
    expect((screen.getByLabelText(formCopy.amount) as HTMLInputElement).value).toBe('')
    expect((screen.getByLabelText(formCopy.titleLabel) as HTMLInputElement).value).toBe('')
    expect((screen.getByLabelText(formCopy.taxNo) as HTMLInputElement).value).toBe('')
    expect((screen.getByLabelText(formCopy.emailOptional) as HTMLInputElement).value).toBe('')
    expect((screen.getByLabelText(formCopy.note) as HTMLTextAreaElement).value).toBe('')
  })

  it('validates the form locally before sending anything', async () => {
    config = { ...defaultConfig, email_required: true }
    totalTopUpCents = 50000
    renderPage()
    await waitForOverview()

    fireEvent.change(screen.getByLabelText(formCopy.amount), {
      target: { value: '50' },
    })
    fireEvent.click(submitButton())

    expect(
      await screen.findByText(validation.amountBelowMin('¥100.00')),
    ).toBeTruthy()
    expect(screen.getByText(validation.titleRequired)).toBeTruthy()
    expect(screen.getByText(validation.emailRequired)).toBeTruthy()
    expect(recordedPosts('/api/user/invoices/requests')).toHaveLength(0)

    fireEvent.change(screen.getByLabelText(formCopy.amount), {
      target: { value: '600' },
    })
    fireEvent.change(screen.getByLabelText(formCopy.titleLabel), {
      target: { value: '杭州某某科技有限公司' },
    })
    fireEvent.change(screen.getByLabelText(formCopy.emailRequired), {
      target: { value: 'bad@' },
    })
    fireEvent.click(submitButton())

    expect(
      await screen.findByText(validation.amountExceedsAvailable('¥500.00')),
    ).toBeTruthy()
    expect(screen.getByText(validation.emailInvalid)).toBeTruthy()
    expect(screen.queryByText(validation.titleRequired)).toBeNull()
    expect(recordedPosts('/api/user/invoices/requests')).toHaveLength(0)
  })

  it('maps an insufficient-amount server error to a Chinese toast and refreshes the summary', async () => {
    createError = 'Invoice amount exceeds your invoiceable top-up amount'
    createStatus = 400
    totalTopUpCents = 50000
    renderPage()
    await waitForOverview()

    fireEvent.change(screen.getByLabelText(formCopy.amount), {
      target: { value: '100' },
    })
    fireEvent.change(screen.getByLabelText(formCopy.titleLabel), {
      target: { value: '杭州某某科技有限公司' },
    })
    fireEvent.click(submitButton())

    expect(await screen.findByText(errors.insufficient)).toBeTruthy()
    expect(recordedPosts('/api/user/invoices/requests')).toHaveLength(1)
    await waitFor(() => expect(summaryCalls().length).toBeGreaterThanOrEqual(2))
  })

  it('filters requests by status and paginates through the server', async () => {
    totalTopUpCents = 500000
    requests = Array.from({ length: 12 }, (_, index) =>
      makeRequest({
        id: 60 + index,
        title: `标题 ${index + 1}`,
        status: index % 2 === 0 ? 'pending' : 'issued',
        invoice_no: index % 2 === 0 ? '' : `FP-${index + 1}`,
        created_at: 1760000000 - index,
      }),
    )
    renderPage()
    await waitForOverview()
    expect(await screen.findByText(records.count(12))).toBeTruthy()
    expect(screen.getByText('标题 1')).toBeTruthy()
    expect(screen.queryByText('标题 11')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: '第 2 页' }))
    expect(await screen.findByText('标题 11')).toBeTruthy()
    await waitFor(() => {
      expect(listCalls().at(-1)?.query).toMatchObject({ page: '2', page_size: '10' })
    })

    fireEvent.click(screen.getByRole('radio', { name: shared.statuses.pending }))
    expect(await screen.findByText(records.count(6))).toBeTruthy()
    await waitFor(() => {
      expect(listCalls().at(-1)?.query).toMatchObject({
        status: 'pending',
        page: '1',
        page_size: '10',
      })
    })
    expect(screen.getByText('标题 1')).toBeTruthy()
    expect(screen.queryByText('标题 2')).toBeNull()
  })

  it('cancels a pending request after confirmation and releases the quota', async () => {
    totalTopUpCents = 50000
    const pending = makeRequest({
      id: 21,
      title: '待取消的申请',
      amount_cents: 20000,
      tax_cents: 1200,
      face_amount_cents: 21200,
    })
    requests = [
      issuedRequest({ amount_cents: 10000, tax_cents: 600, face_amount_cents: 10600 }),
      pending,
    ]
    renderPage()
    await waitForOverview()
    expect(within(overviewSection()).getByText('¥200.00')).toBeTruthy()

    fireEvent.click(
      await screen.findByRole('button', { name: records.cancelLabel(21) }),
    )
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByText(records.cancelDialog.title(21))).toBeTruthy()
    expect(
      within(dialog).getByText(records.cancelDialog.description('¥200.00')),
    ).toBeTruthy()
    fireEvent.click(
      within(dialog).getByRole('button', { name: records.cancelDialog.confirm }),
    )

    await waitFor(() =>
      expect(recordedPosts('/api/user/invoices/requests/21/cancel')).toHaveLength(1),
    )
    expect(await screen.findByText(records.cancelDialog.toast)).toBeTruthy()
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull()
      expect(screen.queryByRole('button', { name: records.cancelLabel(21) })).toBeNull()
    })
    const row = screen.getByText('待取消的申请').closest('tr')
    expect(row).not.toBeNull()
    expect(within(row as HTMLElement).getByText(shared.statuses.cancelled)).toBeTruthy()
    await waitFor(() =>
      expect(within(overviewSection()).getByText('¥400.00')).toBeTruthy(),
    )
  })

  it('maps a cancel conflict to a Chinese toast and closes the dialog', async () => {
    cancelError = 'This invoice request can no longer be withdrawn.'
    cancelStatus = 409
    requests = [makeRequest({ id: 22, title: '冲突的申请', amount_cents: 10000 })]
    renderPage()
    await waitForOverview()

    fireEvent.click(
      await screen.findByRole('button', { name: records.cancelLabel(22) }),
    )
    const dialog = await screen.findByRole('dialog')
    fireEvent.click(
      within(dialog).getByRole('button', { name: records.cancelDialog.confirm }),
    )

    expect(await screen.findByText(errors.notPendingCancel)).toBeTruthy()
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    await waitFor(() => expect(listCalls().length).toBeGreaterThanOrEqual(2))
  })

  it('shows the filtered empty state when no requests match the selected status', async () => {
    requests = [issuedRequest({ amount_cents: 10000 })]
    renderPage()
    await waitForOverview()
    expect(await screen.findByText('已开具的抬头')).toBeTruthy()

    fireEvent.click(screen.getByRole('radio', { name: shared.statuses.pending }))
    expect(await screen.findByText(records.filteredTitle)).toBeTruthy()
    expect(screen.getByText(records.filteredReason)).toBeTruthy()
    expect(screen.getByText(records.filteredNext)).toBeTruthy()
  })

  it('shows a request load error with retry that recovers into the empty state', async () => {
    requestsError = true
    renderPage()
    await waitForOverview()

    expect(await screen.findByText(errors.loadRequests)).toBeTruthy()
    expect(screen.getByText(consoleShared.errorTitle)).toBeTruthy()

    requestsError = false
    fireEvent.click(screen.getByRole('button', { name: consoleShared.retry }))
    expect(await screen.findByText(records.emptyTitle)).toBeTruthy()
    expect(screen.getByText(records.emptyReason)).toBeTruthy()
  })

  it('shows a summary load error and retries into the overview', async () => {
    summaryError = true
    renderPage()

    expect(await screen.findByText(errors.loadSummary)).toBeTruthy()
    expect(screen.getByText(consoleShared.errorTitle)).toBeTruthy()

    summaryError = false
    fireEvent.click(screen.getByRole('button', { name: consoleShared.retry }))
    await waitForOverview()
    expect(within(overviewSection()).getByText(overview.availableHint)).toBeTruthy()
  })
})
