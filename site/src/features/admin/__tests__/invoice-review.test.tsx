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

import { InvoiceReviewSection } from '../InvoiceReviewSection'

const review = copy.pages.adminInvoices.review
const issueDialog = review.issueDialog
const rejectDialog = review.rejectDialog
const shared = copy.pages.invoiceCommon
const adminErrors = copy.pages.adminInvoices.errors
const adminCommon = copy.pages.adminCommon

interface RawAdminRequest {
  id: number
  user_id: number
  username: string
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

function makeRequest(overrides: Partial<RawAdminRequest> = {}): RawAdminRequest {
  return {
    id: 51,
    user_id: 7,
    username: 'alice',
    kind: 'vat_normal',
    kind_name: '增值税普通发票',
    tax_rate_bps: 600,
    amount_cents: 10000,
    tax_cents: 600,
    face_amount_cents: 10600,
    title: '杭州某某科技有限公司',
    tax_no: '91330100MA2XXXXXXX',
    email: 'bill@example.com',
    note: '请尽快开票',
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

let requests: RawAdminRequest[] = []
let recorded: RecordedRequest[] = []
let requestsError = false
let issueError: string | null = null
let issueStatus = 400
let rejectError: string | null = null
let rejectStatus = 400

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

  if (method === 'GET' && parsed.pathname === '/api/admin/invoices/requests') {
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

  const issueMatch = parsed.pathname.match(/^\/api\/admin\/invoices\/requests\/(\d+)\/issue$/)
  if (method === 'POST' && issueMatch) {
    if (issueError) return jsonResponse({ success: false, message: issueError }, issueStatus)
    const id = Number(issueMatch[1])
    const target = requests.find((request) => request.id === id)
    if (!target) {
      return jsonResponse({ success: false, message: 'Invoice request not found' }, 404)
    }
    if (target.status !== 'pending') {
      return jsonResponse(
        { success: false, message: 'Only pending invoice requests can be issued' },
        409,
      )
    }
    const invoiceNo = String(body?.invoice_no ?? '').trim()
    if (requests.some((request) => request.id !== id && request.invoice_no === invoiceNo)) {
      return jsonResponse({ success: false, message: 'Invoice number already exists' }, 409)
    }
    const note = String(body?.note ?? '').trim()
    const updated: RawAdminRequest = {
      ...target,
      status: 'issued',
      invoice_no: invoiceNo,
      note: note !== '' ? note : target.note,
      reviewed_by: 1,
      reviewed_at: 1760000300,
      updated_at: 1760000300,
    }
    requests = requests.map((request) => (request.id === id ? updated : request))
    return jsonResponse({ success: true, data: updated })
  }

  const rejectMatch = parsed.pathname.match(/^\/api\/admin\/invoices\/requests\/(\d+)\/reject$/)
  if (method === 'POST' && rejectMatch) {
    if (rejectError) return jsonResponse({ success: false, message: rejectError }, rejectStatus)
    const id = Number(rejectMatch[1])
    const target = requests.find((request) => request.id === id)
    if (!target) {
      return jsonResponse({ success: false, message: 'Invoice request not found' }, 404)
    }
    if (target.status !== 'pending') {
      return jsonResponse(
        { success: false, message: 'Only pending invoice requests can be rejected' },
        409,
      )
    }
    const updated: RawAdminRequest = {
      ...target,
      status: 'rejected',
      reject_reason: String(body?.note ?? '').trim(),
      reviewed_by: 1,
      reviewed_at: 1760000400,
      updated_at: 1760000400,
    }
    requests = requests.map((request) => (request.id === id ? updated : request))
    return jsonResponse({ success: true, data: updated })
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
        <InvoiceReviewSection />
      </ToastProvider>
    </QueryClientProvider>,
  )
}

async function waitForTable() {
  await screen.findByRole('heading', { name: review.section })
  await screen.findByText(review.columns.applicant)
}

function listCalls(): RecordedRequest[] {
  return recorded.filter(
    (call) => call.method === 'GET' && call.pathname === '/api/admin/invoices/requests',
  )
}

function postCalls(pathname: string): RecordedRequest[] {
  return recorded.filter((call) => call.method === 'POST' && call.pathname === pathname)
}

async function openIssueDialog(id: number) {
  fireEvent.click(await screen.findByRole('button', { name: review.issueLabel(id) }))
  return screen.findByRole('dialog')
}

async function openRejectDialog(id: number) {
  fireEvent.click(await screen.findByRole('button', { name: review.rejectLabel(id) }))
  return screen.findByRole('dialog')
}

beforeEach(() => {
  requests = [makeRequest()]
  recorded = []
  requestsError = false
  issueError = null
  issueStatus = 400
  rejectError = null
  rejectStatus = 400
  fetchMock.mockClear()
  vi.stubGlobal('fetch', fetchMock)
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('ops invoice review section', () => {
  it('lists applications with applicant, kind, amounts and invoice info and only offers actions on pending rows', async () => {
    requests = [
      makeRequest({ id: 51, username: 'alice', user_id: 7 }),
      makeRequest({
        id: 50,
        username: '',
        user_id: 8,
        kind: 'vat_special',
        kind_name: '增值税专用发票',
        tax_rate_bps: 1300,
        amount_cents: 20000,
        tax_cents: 2600,
        face_amount_cents: 22600,
        title: '已开具公司',
        tax_no: '',
        email: 'issued@example.com',
        note: '',
        status: 'issued',
        invoice_no: 'FP-2026-0001',
        reviewed_by: 1,
        reviewed_at: 1760000500,
      }),
      makeRequest({
        id: 49,
        username: 'bob',
        user_id: 9,
        title: '被拒公司',
        tax_no: 'TAX-9',
        email: '',
        note: '申请备注',
        status: 'rejected',
        reject_reason: '开票信息不完整',
        reviewed_by: 1,
        reviewed_at: 1760000400,
      }),
    ]
    renderSection()
    await waitForTable()

    expect(screen.getByText(review.noticeTitle)).toBeTruthy()
    expect(screen.getByText(review.notice)).toBeTruthy()
    expect(screen.getByText(review.count(3))).toBeTruthy()

    const pendingRow = screen.getByText('alice').closest('tr')
    expect(pendingRow).not.toBeNull()
    const pending = within(pendingRow as HTMLElement)
    expect(pending.getByText('#7')).toBeTruthy()
    expect(pending.getByText('增值税普通发票')).toBeTruthy()
    expect(pending.getByText(review.kindMeta('vat_normal', '6%'))).toBeTruthy()
    expect(pending.getByText('¥100.00')).toBeTruthy()
    expect(pending.getByText('¥6.00')).toBeTruthy()
    expect(pending.getByText('¥106.00')).toBeTruthy()
    expect(pending.getByText('杭州某某科技有限公司')).toBeTruthy()
    expect(pending.getByText(review.taxNoValue('91330100MA2XXXXXXX'))).toBeTruthy()
    expect(pending.getByText(review.emailValue('bill@example.com'))).toBeTruthy()
    expect(pending.getByText('请尽快开票')).toBeTruthy()
    expect(pending.getByText(shared.statuses.pending)).toBeTruthy()
    expect(
      pending.getByRole('button', { name: review.issueLabel(51) }),
    ).toBeTruthy()
    expect(
      pending.getByRole('button', { name: review.rejectLabel(51) }),
    ).toBeTruthy()

    const issuedRow = screen.getByText('FP-2026-0001').closest('tr')
    expect(issuedRow).not.toBeNull()
    const issued = within(issuedRow as HTMLElement)
    expect(issued.getByText(shared.applicantFallback(8))).toBeTruthy()
    expect(issued.getByText('增值税专用发票')).toBeTruthy()
    expect(issued.getByText(review.kindMeta('vat_special', '13%'))).toBeTruthy()
    expect(issued.getByText('¥200.00')).toBeTruthy()
    expect(issued.getByText('¥26.00')).toBeTruthy()
    expect(issued.getByText('¥226.00')).toBeTruthy()
    expect(issued.getByText('已开具公司')).toBeTruthy()
    expect(issued.getByText(review.taxNoValue('—'))).toBeTruthy()
    expect(issued.getByText(review.emailValue('issued@example.com'))).toBeTruthy()
    expect(issued.getByText(shared.statuses.issued)).toBeTruthy()
    expect(issued.getByText(/审核人 #1/)).toBeTruthy()
    expect(issued.queryByRole('button')).toBeNull()

    const rejectedRow = screen.getByText('bob').closest('tr')
    expect(rejectedRow).not.toBeNull()
    const rejected = within(rejectedRow as HTMLElement)
    expect(rejected.getByText('#9')).toBeTruthy()
    expect(rejected.getByText('被拒公司')).toBeTruthy()
    expect(rejected.getByText(review.taxNoValue('TAX-9'))).toBeTruthy()
    expect(rejected.getByText(review.emailValue('—'))).toBeTruthy()
    expect(rejected.getByText('申请备注')).toBeTruthy()
    expect(rejected.getByText(shared.statuses.rejected)).toBeTruthy()
    expect(rejected.getByText('开票信息不完整')).toBeTruthy()
    expect(rejected.getByText(/审核人 #1/)).toBeTruthy()
    expect(rejected.queryByRole('button')).toBeNull()
  })

  it('filters the review list by status and paginates through the server', async () => {
    requests = Array.from({ length: 12 }, (_, index) =>
      makeRequest({
        id: 60 + index,
        user_id: 20 + index,
        username: `user-${index + 1}`,
        title: `抬头 ${index + 1}`,
        tax_no: '',
        email: '',
        note: '',
        status: index % 2 === 0 ? 'pending' : 'issued',
        invoice_no: index % 2 === 0 ? '' : `FP-${index + 1}`,
      }),
    )
    renderSection()
    await waitForTable()
    expect(screen.getByText(review.count(12))).toBeTruthy()
    expect(screen.getByText('抬头 1')).toBeTruthy()
    expect(screen.queryByText('抬头 11')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: '第 2 页' }))
    expect(await screen.findByText('抬头 11')).toBeTruthy()
    await waitFor(() => {
      expect(listCalls().at(-1)?.query).toMatchObject({ page: '2', page_size: '10' })
    })

    fireEvent.click(screen.getByRole('tab', { name: shared.statuses.pending }))
    expect(await screen.findByText(review.count(6))).toBeTruthy()
    await waitFor(() => {
      expect(listCalls().at(-1)?.query).toMatchObject({
        status: 'pending',
        page: '1',
        page_size: '10',
      })
    })
    expect(screen.getByText('抬头 1')).toBeTruthy()
    expect(screen.queryByText('抬头 2')).toBeNull()
  })

  it('issues with an invoice number and an overriding note, toasts and refreshes the list', async () => {
    renderSection()
    await waitForTable()

    const dialog = await openIssueDialog(51)
    expect(within(dialog).getByText(issueDialog.title(51))).toBeTruthy()
    expect(within(dialog).getByText(issueDialog.description)).toBeTruthy()
    expect(within(dialog).getByText('alice')).toBeTruthy()
    expect(within(dialog).getByText('#7')).toBeTruthy()
    expect(within(dialog).getByText('杭州某某科技有限公司')).toBeTruthy()
    expect(within(dialog).getByText('91330100MA2XXXXXXX')).toBeTruthy()
    expect(within(dialog).getByText('bill@example.com')).toBeTruthy()
    fireEvent.change(within(dialog).getByLabelText(issueDialog.invoiceNo), {
      target: { value: ' FP-2026-0100 ' },
    })
    fireEvent.change(within(dialog).getByLabelText(issueDialog.note), {
      target: { value: ' 已线下交付 ' },
    })
    fireEvent.click(within(dialog).getByRole('button', { name: issueDialog.confirm }))

    await waitFor(() =>
      expect(postCalls('/api/admin/invoices/requests/51/issue')).toHaveLength(1),
    )
    expect(postCalls('/api/admin/invoices/requests/51/issue')[0]?.body).toEqual({
      invoice_no: 'FP-2026-0100',
      note: '已线下交付',
    })
    expect(await screen.findByText(issueDialog.toast)).toBeTruthy()
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    await waitFor(() => expect(listCalls().length).toBeGreaterThanOrEqual(2))

    const row = (await screen.findByText('FP-2026-0100')).closest('tr')
    expect(row).not.toBeNull()
    const issued = within(row as HTMLElement)
    expect(issued.getByText(shared.statuses.issued)).toBeTruthy()
    expect(issued.getByText('已线下交付')).toBeTruthy()
    expect(issued.getByText(/审核人 #1/)).toBeTruthy()
    expect(issued.queryByRole('button')).toBeNull()
  })

  it('keeps the applicant note when the administrator leaves the note empty', async () => {
    renderSection()
    await waitForTable()

    const dialog = await openIssueDialog(51)
    fireEvent.change(within(dialog).getByLabelText(issueDialog.invoiceNo), {
      target: { value: 'FP-2026-0101' },
    })
    fireEvent.click(within(dialog).getByRole('button', { name: issueDialog.confirm }))

    await waitFor(() =>
      expect(postCalls('/api/admin/invoices/requests/51/issue')).toHaveLength(1),
    )
    expect(postCalls('/api/admin/invoices/requests/51/issue')[0]?.body).toEqual({
      invoice_no: 'FP-2026-0101',
      note: '',
    })
    expect(await screen.findByText(issueDialog.toast)).toBeTruthy()
    const row = (await screen.findByText('FP-2026-0101')).closest('tr')
    expect(row).not.toBeNull()
    expect(within(row as HTMLElement).getByText('请尽快开票')).toBeTruthy()
  })

  it('validates the invoice number and note before issuing', async () => {
    renderSection()
    await waitForTable()

    const dialog = await openIssueDialog(51)
    const confirm = within(dialog).getByRole('button', { name: issueDialog.confirm })
    fireEvent.click(confirm)
    expect(await within(dialog).findByText(issueDialog.invoiceNoRequired)).toBeTruthy()
    expect(postCalls('/api/admin/invoices/requests/51/issue')).toHaveLength(0)

    const invoiceInput = within(dialog).getByLabelText(issueDialog.invoiceNo)
    fireEvent.change(invoiceInput, { target: { value: 'F'.repeat(101) } })
    fireEvent.click(confirm)
    expect(await within(dialog).findByText(issueDialog.invoiceNoTooLong)).toBeTruthy()
    expect(postCalls('/api/admin/invoices/requests/51/issue')).toHaveLength(0)

    fireEvent.change(invoiceInput, { target: { value: 'FP-1' } })
    fireEvent.change(within(dialog).getByLabelText(issueDialog.note), {
      target: { value: '备'.repeat(501) },
    })
    fireEvent.click(confirm)
    expect(await within(dialog).findByText(issueDialog.noteTooLong)).toBeTruthy()
    expect(postCalls('/api/admin/invoices/requests/51/issue')).toHaveLength(0)
  })

  it('shows a backend issue validation error inline and keeps the dialog open', async () => {
    issueError = 'invoice_no must not exceed 100 characters'
    issueStatus = 400
    renderSection()
    await waitForTable()

    const dialog = await openIssueDialog(51)
    fireEvent.change(within(dialog).getByLabelText(issueDialog.invoiceNo), {
      target: { value: 'FP-1' },
    })
    fireEvent.click(within(dialog).getByRole('button', { name: issueDialog.confirm }))

    expect(await within(dialog).findByText(adminErrors.invoiceNoTooLong)).toBeTruthy()
    expect(screen.getByRole('dialog')).toBeTruthy()
    expect(screen.queryByText(issueDialog.toast)).toBeNull()
  })

  it('maps issue conflicts and duplicate invoice numbers to toasts and closes the dialog', async () => {
    issueError = 'Only pending invoice requests can be issued'
    issueStatus = 409
    renderSection()
    await waitForTable()

    const firstDialog = await openIssueDialog(51)
    fireEvent.change(within(firstDialog).getByLabelText(issueDialog.invoiceNo), {
      target: { value: 'FP-1' },
    })
    fireEvent.click(
      within(firstDialog).getByRole('button', { name: issueDialog.confirm }),
    )
    expect(await screen.findByText(adminErrors.notPendingIssue)).toBeTruthy()
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    await waitFor(() => expect(listCalls().length).toBeGreaterThanOrEqual(2))

    issueError = 'Invoice number already exists'
    issueStatus = 409
    const secondDialog = await openIssueDialog(51)
    fireEvent.change(within(secondDialog).getByLabelText(issueDialog.invoiceNo), {
      target: { value: 'FP-1' },
    })
    fireEvent.click(
      within(secondDialog).getByRole('button', { name: issueDialog.confirm }),
    )
    expect(await screen.findByText(adminErrors.invoiceNoExists)).toBeTruthy()
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })

  it('rejects with a reason, toasts and refreshes the list', async () => {
    renderSection()
    await waitForTable()

    const dialog = await openRejectDialog(51)
    expect(within(dialog).getByText(rejectDialog.title(51))).toBeTruthy()
    expect(within(dialog).getByText(rejectDialog.description)).toBeTruthy()
    fireEvent.change(within(dialog).getByLabelText(rejectDialog.note), {
      target: { value: ' 开票信息不完整 ' },
    })
    fireEvent.click(within(dialog).getByRole('button', { name: rejectDialog.confirm }))

    await waitFor(() =>
      expect(postCalls('/api/admin/invoices/requests/51/reject')).toHaveLength(1),
    )
    expect(postCalls('/api/admin/invoices/requests/51/reject')[0]?.body).toEqual({
      note: '开票信息不完整',
    })
    expect(await screen.findByText(rejectDialog.toast)).toBeTruthy()
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    await waitFor(() => expect(listCalls().length).toBeGreaterThanOrEqual(2))

    const row = (await screen.findByText('开票信息不完整')).closest('tr')
    expect(row).not.toBeNull()
    const rejected = within(row as HTMLElement)
    expect(rejected.getByText(shared.statuses.rejected)).toBeTruthy()
    expect(rejected.getByText(/审核人 #1/)).toBeTruthy()
    expect(rejected.queryByRole('button')).toBeNull()
  })

  it('validates the reject reason length and allows rejecting without a reason', async () => {
    renderSection()
    await waitForTable()

    const dialog = await openRejectDialog(51)
    const noteInput = within(dialog).getByLabelText(rejectDialog.note)
    fireEvent.change(noteInput, { target: { value: '因'.repeat(501) } })
    fireEvent.click(within(dialog).getByRole('button', { name: rejectDialog.confirm }))
    expect(await within(dialog).findByText(rejectDialog.noteTooLong)).toBeTruthy()
    expect(postCalls('/api/admin/invoices/requests/51/reject')).toHaveLength(0)

    fireEvent.change(noteInput, { target: { value: '   ' } })
    fireEvent.click(within(dialog).getByRole('button', { name: rejectDialog.confirm }))
    await waitFor(() =>
      expect(postCalls('/api/admin/invoices/requests/51/reject')).toHaveLength(1),
    )
    expect(postCalls('/api/admin/invoices/requests/51/reject')[0]?.body).toEqual({
      note: '',
    })
    expect(await screen.findByText(rejectDialog.toast)).toBeTruthy()
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())

    await waitFor(() => {
      const row = screen.getByText('alice').closest('tr')
      expect(row).not.toBeNull()
      expect(within(row as HTMLElement).getByText(shared.statuses.rejected)).toBeTruthy()
      expect(within(row as HTMLElement).getByText(/审核人 #1/)).toBeTruthy()
    })
  })

  it('shows a reject validation error inline and keeps the dialog open', async () => {
    rejectError = 'Invalid invoice rejection payload'
    rejectStatus = 400
    renderSection()
    await waitForTable()

    const dialog = await openRejectDialog(51)
    fireEvent.click(within(dialog).getByRole('button', { name: rejectDialog.confirm }))
    expect(await within(dialog).findByText(adminErrors.invalidBody)).toBeTruthy()
    expect(screen.getByRole('dialog')).toBeTruthy()
    expect(screen.queryByText(rejectDialog.toast)).toBeNull()
  })

  it('maps reject conflicts and missing requests to toasts and closes the dialog', async () => {
    rejectError = 'Only pending invoice requests can be rejected'
    rejectStatus = 409
    renderSection()
    await waitForTable()

    const firstDialog = await openRejectDialog(51)
    fireEvent.click(
      within(firstDialog).getByRole('button', { name: rejectDialog.confirm }),
    )
    expect(await screen.findByText(adminErrors.notPendingReject)).toBeTruthy()
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    await waitFor(() => expect(listCalls().length).toBeGreaterThanOrEqual(2))

    rejectError = 'Invoice request not found'
    rejectStatus = 404
    const secondDialog = await openRejectDialog(51)
    fireEvent.click(
      within(secondDialog).getByRole('button', { name: rejectDialog.confirm }),
    )
    expect(await screen.findByText(adminErrors.notFound)).toBeTruthy()
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })

  it('shows the empty state and the filtered empty state', async () => {
    requests = []
    renderSection()

    expect(await screen.findByText(review.emptyTitle)).toBeTruthy()
    expect(screen.getByText(review.emptyReason)).toBeTruthy()
    expect(screen.getByText(review.emptyNext)).toBeTruthy()

    fireEvent.click(screen.getByRole('tab', { name: shared.statuses.pending }))
    expect(await screen.findByText(review.filteredTitle)).toBeTruthy()
    expect(screen.getByText(review.filteredReason)).toBeTruthy()
    expect(screen.getByText(review.filteredNext)).toBeTruthy()
  })

  it('shows a load error and retries into the list', async () => {
    requestsError = true
    renderSection()

    expect(await screen.findByText(adminErrors.loadRequests)).toBeTruthy()
    expect(screen.getByText(adminCommon.loadError)).toBeTruthy()

    requestsError = false
    fireEvent.click(screen.getByRole('button', { name: adminCommon.retry }))
    expect(await screen.findByText('alice')).toBeTruthy()
  })
})
