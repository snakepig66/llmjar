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

import { ApplicationsReviewSection } from '../ApplicationsReviewSection'
import {
  applicationStatusMeta,
  applicationTargetLabel,
  applicationTypeLabel,
} from '@/features/applications/labels'
import type { ApplicationStatus, ApplicationType } from '@/features/applications/types'

const review = copy.pages.adminApplications.review
const approveDialog = review.approveDialog
const rejectDialog = review.rejectDialog
const shared = copy.pages.applicationCommon
const adminErrors = copy.pages.adminApplications.errors
const adminCommon = copy.pages.adminCommon
const consoleShared = copy.pages.consoleShared

interface RawAdminApplication {
  id: number
  user_id: number
  username: string
  type: ApplicationType
  listing_id: number
  model: string
  message: string
  status: ApplicationStatus
  review_note: string
  reviewed_by: number
  reviewed_at: number
  created_at: number
  updated_at: number
}

function makeApplication(
  overrides: Partial<RawAdminApplication> = {},
): RawAdminApplication {
  return {
    id: 51,
    user_id: 7,
    username: 'alice',
    type: 'certification',
    listing_id: 11,
    model: '',
    message: '申请认证渠道',
    status: 'pending',
    review_note: '',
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

let applications: RawAdminApplication[] = []
let recorded: RecordedRequest[] = []
let applicationsError = false
let approveError: string | null = null
let approveStatus = 400
let rejectError: string | null = null
let rejectStatus = 400

function updateApplication(
  id: number,
  next: Partial<RawAdminApplication>,
): RawAdminApplication | null {
  let updated: RawAdminApplication | null = null
  applications = applications.map((application) => {
    if (application.id !== id) return application
    updated = { ...application, ...next }
    return updated
  })
  return updated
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

  if (method === 'GET' && parsed.pathname === '/api/marketplace/admin/applications') {
    if (applicationsError) {
      return jsonResponse({ success: false, message: 'Failed to load applications' }, 500)
    }
    const typeFilter = parsed.searchParams.get('type')
    const statusFilter = parsed.searchParams.get('status')
    const pageNo = Number(parsed.searchParams.get('page') ?? 1)
    const pageSize = Number(parsed.searchParams.get('page_size') ?? 10)
    const filtered = applications.filter((application) => {
      if (typeFilter && application.type !== typeFilter) return false
      if (statusFilter && application.status !== statusFilter) return false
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

  const approveMatch = parsed.pathname.match(
    /^\/api\/marketplace\/admin\/applications\/(\d+)\/approve$/,
  )
  if (method === 'POST' && approveMatch) {
    if (approveError) {
      return jsonResponse({ success: false, message: approveError }, approveStatus)
    }
    const id = Number(approveMatch[1])
    const target = applications.find((application) => application.id === id)
    if (!target) {
      return jsonResponse({ success: false, message: 'Application not found' }, 404)
    }
    if (target.status !== 'pending') {
      return jsonResponse(
        { success: false, message: 'Only pending applications can be approved' },
        409,
      )
    }
    const updated = updateApplication(id, {
      status: 'approved',
      review_note: String(body?.note ?? '').trim(),
      reviewed_by: 1,
      reviewed_at: 1760000300,
      updated_at: 1760000300,
    })
    return jsonResponse({ success: true, data: updated })
  }

  const rejectMatch = parsed.pathname.match(
    /^\/api\/marketplace\/admin\/applications\/(\d+)\/reject$/,
  )
  if (method === 'POST' && rejectMatch) {
    if (rejectError) {
      return jsonResponse({ success: false, message: rejectError }, rejectStatus)
    }
    const id = Number(rejectMatch[1])
    const target = applications.find((application) => application.id === id)
    if (!target) {
      return jsonResponse({ success: false, message: 'Application not found' }, 404)
    }
    if (target.status !== 'pending') {
      return jsonResponse(
        { success: false, message: 'Only pending applications can be rejected' },
        409,
      )
    }
    const updated = updateApplication(id, {
      status: 'rejected',
      review_note: String(body?.note ?? '').trim(),
      reviewed_by: 1,
      reviewed_at: 1760000400,
      updated_at: 1760000400,
    })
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
        <ApplicationsReviewSection />
      </ToastProvider>
    </QueryClientProvider>,
  )
}

async function waitForTable() {
  await screen.findByRole('heading', { name: review.section })
  await screen.findByText(review.columns.applicant)
}

function section(): HTMLElement {
  const heading = screen.getByRole('heading', { name: review.section })
  const element = heading.closest('section')
  if (!element) throw new Error('review section missing')
  return element
}

function listCalls(): RecordedRequest[] {
  return recorded.filter(
    (call) => call.method === 'GET' && call.pathname === '/api/marketplace/admin/applications',
  )
}

function postCalls(pathname: string): RecordedRequest[] {
  return recorded.filter((call) => call.method === 'POST' && call.pathname === pathname)
}

function typeTablist(): HTMLElement {
  return screen.getByRole('tablist', { name: review.typeFilterAria })
}

function statusTablist(): HTMLElement {
  return screen.getByRole('tablist', { name: review.statusFilterAria })
}

async function openApproveDialog(id: number) {
  fireEvent.click(await screen.findByRole('button', { name: review.approveLabel(id) }))
  return screen.findByRole('dialog')
}

async function openRejectDialog(id: number) {
  fireEvent.click(await screen.findByRole('button', { name: review.rejectLabel(id) }))
  return screen.findByRole('dialog')
}

beforeEach(() => {
  applications = [makeApplication()]
  recorded = []
  applicationsError = false
  approveError = null
  approveStatus = 400
  rejectError = null
  rejectStatus = 400
  fetchMock.mockClear()
  vi.stubGlobal('fetch', fetchMock)
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('ops application review section', () => {
  it('lists applications with applicant, target, message, status and review info and only offers actions on pending rows', async () => {
    applications = [
      makeApplication({ id: 52, user_id: 7, username: 'alice' }),
      makeApplication({
        id: 51,
        user_id: 8,
        username: '',
        type: 'new_model',
        listing_id: 0,
        model: 'gpt-4o-mini',
        message: '希望上架新模型',
        status: 'approved',
        review_note: '已核实通过',
        reviewed_by: 1,
        reviewed_at: 1760000100,
      }),
      makeApplication({
        id: 50,
        user_id: 9,
        username: 'bob',
        type: 'unban',
        listing_id: 12,
        message: '渠道已整改，申请解封',
        status: 'rejected',
        review_note: '渠道仍不可用',
        reviewed_by: 2,
        reviewed_at: 1760000200,
      }),
    ]
    renderSection()
    await waitForTable()

    expect(screen.getByText(review.workflowNoticeTitle)).toBeTruthy()
    expect(screen.getByText(review.workflowNotice)).toBeTruthy()
    expect(screen.getByText(review.count(3))).toBeTruthy()

    const pendingRow = screen.getByText('alice').closest('tr')
    expect(pendingRow).not.toBeNull()
    const pending = within(pendingRow as HTMLElement)
    expect(pending.getByText('#52')).toBeTruthy()
    expect(pending.getByText('#7')).toBeTruthy()
    expect(pending.getByText(applicationTypeLabel('certification'))).toBeTruthy()
    expect(pending.getByText(applicationTargetLabel(makeApplication()))).toBeTruthy()
    expect(pending.getByText('申请认证渠道')).toBeTruthy()
    expect(pending.getByText(applicationStatusMeta('pending').label)).toBeTruthy()
    expect(pending.getAllByText(adminCommon.none).length).toBeGreaterThanOrEqual(2)
    expect(pending.getByRole('button', { name: review.approveLabel(52) })).toBeTruthy()
    expect(pending.getByRole('button', { name: review.rejectLabel(52) })).toBeTruthy()

    const approvedRow = screen.getByText('gpt-4o-mini').closest('tr')
    expect(approvedRow).not.toBeNull()
    const approved = within(approvedRow as HTMLElement)
    expect(approved.getByText('#51')).toBeTruthy()
    expect(approved.getByText(shared.applicantFallback(8))).toBeTruthy()
    expect(approved.getByText(applicationTypeLabel('new_model'))).toBeTruthy()
    expect(approved.getByText('希望上架新模型')).toBeTruthy()
    expect(approved.getByText(applicationStatusMeta('approved').label)).toBeTruthy()
    expect(approved.getByText('已核实通过')).toBeTruthy()
    expect(approved.getByText(formatDateTime(1760000100))).toBeTruthy()
    expect(approved.getByText(/审核人 #1/)).toBeTruthy()
    expect(approved.queryByRole('button')).toBeNull()

    const rejectedRow = screen.getByText('bob').closest('tr')
    expect(rejectedRow).not.toBeNull()
    const rejected = within(rejectedRow as HTMLElement)
    expect(rejected.getByText('#50')).toBeTruthy()
    expect(rejected.getByText('#9')).toBeTruthy()
    expect(rejected.getByText(applicationTypeLabel('unban'))).toBeTruthy()
    expect(rejected.getByText(shared.targetListing(12))).toBeTruthy()
    expect(rejected.getByText('渠道已整改，申请解封')).toBeTruthy()
    expect(rejected.getByText(applicationStatusMeta('rejected').label)).toBeTruthy()
    expect(rejected.getByText('渠道仍不可用')).toBeTruthy()
    expect(rejected.getByText(formatDateTime(1760000200))).toBeTruthy()
    expect(rejected.getByText(/审核人 #2/)).toBeTruthy()
    expect(rejected.queryByRole('button')).toBeNull()
  })

  it('filters by type and status and paginates through the server', async () => {
    applications = Array.from({ length: 12 }, (_, index) => {
      const odd = index % 2 === 1
      const pending = index % 4 === 1
      const approved = index % 4 === 3
      let status: ApplicationStatus = 'rejected'
      if (pending) status = 'pending'
      else if (approved) status = 'approved'
      return makeApplication({
        id: 60 + index,
        user_id: 20 + index,
        username: `user-${index + 1}`,
        type: odd ? 'new_model' : 'certification',
        listing_id: odd ? 0 : 11 + index,
        model: odd ? `model-${index}` : '',
        message: `留言 ${index + 1}`,
        status,
        review_note: pending ? '' : `审核结果 ${index + 1}`,
        reviewed_by: pending ? 0 : 1,
        reviewed_at: pending ? 0 : 1760000100,
        created_at: 1760000000 + index,
        updated_at: 1760000000 + index,
      })
    })
    renderSection()
    await waitForTable()
    expect(screen.getByText(review.count(12))).toBeTruthy()
    expect(screen.getByText('留言 1')).toBeTruthy()
    expect(screen.queryByText('留言 11')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: '第 2 页' }))
    expect(await screen.findByText('留言 11')).toBeTruthy()
    await waitFor(() => {
      expect(listCalls().at(-1)?.query).toMatchObject({ page: '2', page_size: '10' })
    })

    fireEvent.click(
      within(typeTablist()).getByRole('tab', {
        name: applicationTypeLabel('new_model'),
      }),
    )
    expect(await screen.findByText(review.count(6))).toBeTruthy()
    await waitFor(() => {
      expect(listCalls().at(-1)?.query).toMatchObject({
        type: 'new_model',
        page: '1',
        page_size: '10',
      })
    })
    expect(screen.getByText('留言 2')).toBeTruthy()
    expect(screen.queryByText('留言 1')).toBeNull()

    const pendingRow = screen.getByText('留言 2').closest('tr')
    expect(pendingRow).not.toBeNull()
    const pending = within(pendingRow as HTMLElement)
    expect(pending.getByText('user-2')).toBeTruthy()
    expect(pending.getByText('#21')).toBeTruthy()
    expect(pending.getByText('model-1')).toBeTruthy()
    expect(pending.getByText(applicationStatusMeta('pending').label)).toBeTruthy()
    expect(pending.getByRole('button', { name: review.approveLabel(61) })).toBeTruthy()

    fireEvent.click(
      within(statusTablist()).getByRole('tab', {
        name: applicationStatusMeta('pending').label,
      }),
    )
    expect(await screen.findByText(review.count(3))).toBeTruthy()
    await waitFor(() => {
      expect(listCalls().at(-1)?.query).toMatchObject({
        type: 'new_model',
        status: 'pending',
        page: '1',
        page_size: '10',
      })
    })
    expect(screen.getByText('留言 2')).toBeTruthy()
    expect(screen.queryByText('留言 4')).toBeNull()
  })

  it('approves with a review note, toasts and refreshes the list', async () => {
    renderSection()
    await waitForTable()

    const dialog = await openApproveDialog(51)
    expect(within(dialog).getByText(approveDialog.title(51))).toBeTruthy()
    expect(within(dialog).getByText(approveDialog.description)).toBeTruthy()
    expect(within(dialog).getByText('alice')).toBeTruthy()
    expect(within(dialog).getByText('#7')).toBeTruthy()
    expect(within(dialog).getByText(applicationTypeLabel('certification'))).toBeTruthy()
    expect(within(dialog).getByText(shared.targetListing(11))).toBeTruthy()
    expect(within(dialog).getByText('申请认证渠道')).toBeTruthy()
    fireEvent.change(within(dialog).getByLabelText(approveDialog.note), {
      target: { value: ' 已核实渠道信息 ' },
    })
    fireEvent.click(within(dialog).getByRole('button', { name: approveDialog.confirm }))

    await waitFor(() =>
      expect(postCalls('/api/marketplace/admin/applications/51/approve')).toHaveLength(1),
    )
    expect(postCalls('/api/marketplace/admin/applications/51/approve')[0]?.body).toEqual({
      note: '已核实渠道信息',
    })
    expect(await screen.findByText(approveDialog.toast)).toBeTruthy()
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    await waitFor(() => expect(listCalls().length).toBeGreaterThanOrEqual(2))

    const row = (await screen.findByText('已核实渠道信息')).closest('tr')
    expect(row).not.toBeNull()
    const approved = within(row as HTMLElement)
    expect(approved.getByText(applicationStatusMeta('approved').label)).toBeTruthy()
    expect(approved.getByText(/审核人 #1/)).toBeTruthy()
    expect(approved.queryByRole('button')).toBeNull()
  })

  it('approves with an empty note, toasts and refreshes the list', async () => {
    renderSection()
    await waitForTable()

    const dialog = await openApproveDialog(51)
    fireEvent.click(within(dialog).getByRole('button', { name: approveDialog.confirm }))

    await waitFor(() =>
      expect(postCalls('/api/marketplace/admin/applications/51/approve')).toHaveLength(1),
    )
    expect(postCalls('/api/marketplace/admin/applications/51/approve')[0]?.body).toEqual({
      note: '',
    })
    expect(await screen.findByText(approveDialog.toast)).toBeTruthy()
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())

    const row = (await screen.findByText('alice')).closest('tr')
    expect(row).not.toBeNull()
    const approved = within(row as HTMLElement)
    expect(approved.getByText(applicationStatusMeta('approved').label)).toBeTruthy()
    expect(approved.getByText(/审核人 #1/)).toBeTruthy()
    expect(approved.queryByRole('button')).toBeNull()
  })

  it('validates the approval note length before sending', async () => {
    renderSection()
    await waitForTable()

    const dialog = await openApproveDialog(51)
    fireEvent.change(within(dialog).getByLabelText(approveDialog.note), {
      target: { value: '备'.repeat(501) },
    })
    fireEvent.click(within(dialog).getByRole('button', { name: approveDialog.confirm }))

    expect(await within(dialog).findByText(approveDialog.noteTooLong)).toBeTruthy()
    expect(postCalls('/api/marketplace/admin/applications/51/approve')).toHaveLength(0)
    expect(screen.getByRole('dialog')).toBeTruthy()
  })

  it('shows a backend approval validation error inline and keeps the dialog open', async () => {
    approveError = 'Invalid application approval payload'
    approveStatus = 400
    renderSection()
    await waitForTable()

    const dialog = await openApproveDialog(51)
    fireEvent.click(within(dialog).getByRole('button', { name: approveDialog.confirm }))

    expect(await within(dialog).findByText(adminErrors.invalidPayload)).toBeTruthy()
    expect(screen.getByRole('dialog')).toBeTruthy()
    expect(screen.queryByText(approveDialog.toast)).toBeNull()
  })

  it('maps approval conflicts and rejection not-found to Chinese toasts and closes the dialogs', async () => {
    approveError = 'Only pending applications can be approved'
    approveStatus = 409
    rejectError = 'Application not found'
    rejectStatus = 404
    renderSection()
    await waitForTable()

    const approve = await openApproveDialog(51)
    fireEvent.click(within(approve).getByRole('button', { name: approveDialog.confirm }))
    expect(await screen.findByText(adminErrors.notPendingApprove)).toBeTruthy()
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    await waitFor(() => expect(listCalls().length).toBeGreaterThanOrEqual(2))

    const reject = await openRejectDialog(51)
    fireEvent.click(within(reject).getByRole('button', { name: rejectDialog.confirm }))
    expect(await screen.findByText(adminErrors.notFound)).toBeTruthy()
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })

  it('rejects with a reason, toasts and refreshes the list', async () => {
    renderSection()
    await waitForTable()

    const dialog = await openRejectDialog(51)
    expect(within(dialog).getByText(rejectDialog.title(51))).toBeTruthy()
    expect(within(dialog).getByText(rejectDialog.description)).toBeTruthy()
    expect(within(dialog).getByText('申请认证渠道')).toBeTruthy()
    fireEvent.change(within(dialog).getByLabelText(rejectDialog.note), {
      target: { value: '  申请说明不完整，请补充后重新提交  ' },
    })
    fireEvent.click(within(dialog).getByRole('button', { name: rejectDialog.confirm }))

    await waitFor(() =>
      expect(postCalls('/api/marketplace/admin/applications/51/reject')).toHaveLength(1),
    )
    expect(postCalls('/api/marketplace/admin/applications/51/reject')[0]?.body).toEqual({
      note: '申请说明不完整，请补充后重新提交',
    })
    expect(await screen.findByText(rejectDialog.toast)).toBeTruthy()
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    await waitFor(() => expect(listCalls().length).toBeGreaterThanOrEqual(2))

    const row = (await screen.findByText('申请说明不完整，请补充后重新提交')).closest('tr')
    expect(row).not.toBeNull()
    const rejected = within(row as HTMLElement)
    expect(rejected.getByText(applicationStatusMeta('rejected').label)).toBeTruthy()
    expect(rejected.getByText(/审核人 #1/)).toBeTruthy()
    expect(rejected.queryByRole('button')).toBeNull()
  })

  it('allows rejecting without a reason and validates a too-long reason', async () => {
    renderSection()
    await waitForTable()

    const dialog = await openRejectDialog(51)
    const noteInput = within(dialog).getByLabelText(rejectDialog.note)
    fireEvent.change(noteInput, { target: { value: '因'.repeat(501) } })
    fireEvent.click(within(dialog).getByRole('button', { name: rejectDialog.confirm }))
    expect(await within(dialog).findByText(rejectDialog.noteTooLong)).toBeTruthy()
    expect(postCalls('/api/marketplace/admin/applications/51/reject')).toHaveLength(0)

    fireEvent.change(noteInput, { target: { value: '   ' } })
    fireEvent.click(within(dialog).getByRole('button', { name: rejectDialog.confirm }))
    await waitFor(() =>
      expect(postCalls('/api/marketplace/admin/applications/51/reject')).toHaveLength(1),
    )
    expect(postCalls('/api/marketplace/admin/applications/51/reject')[0]?.body).toEqual({
      note: '',
    })
    expect(await screen.findByText(rejectDialog.toast)).toBeTruthy()
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    await waitFor(() => {
      const row = screen.getByText('alice').closest('tr')
      expect(row).not.toBeNull()
      expect(
        within(row as HTMLElement).getByText(applicationStatusMeta('rejected').label),
      ).toBeTruthy()
      expect(within(row as HTMLElement).getByText(/审核人 #1/)).toBeTruthy()
    })
  })

  it('shows a reject validation error inline and keeps the dialog open', async () => {
    rejectError = 'Invalid application rejection payload'
    rejectStatus = 400
    renderSection()
    await waitForTable()

    const dialog = await openRejectDialog(51)
    fireEvent.click(within(dialog).getByRole('button', { name: rejectDialog.confirm }))
    expect(await within(dialog).findByText(adminErrors.invalidPayload)).toBeTruthy()
    expect(screen.getByRole('dialog')).toBeTruthy()
    expect(screen.queryByText(rejectDialog.toast)).toBeNull()
  })

  it('maps a rejection conflict to a Chinese toast and closes the dialog', async () => {
    rejectError = 'Only pending applications can be rejected'
    rejectStatus = 409
    renderSection()
    await waitForTable()

    const dialog = await openRejectDialog(51)
    fireEvent.click(within(dialog).getByRole('button', { name: rejectDialog.confirm }))
    expect(await screen.findByText(adminErrors.notPendingReject)).toBeTruthy()
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    await waitFor(() => expect(listCalls().length).toBeGreaterThanOrEqual(2))
  })

  it('shows the empty state and the filtered empty state', async () => {
    applications = []
    renderSection()

    expect(await screen.findByText(review.emptyTitle)).toBeTruthy()
    expect(screen.getByText(review.emptyReason)).toBeTruthy()
    expect(screen.getByText(review.emptyNext)).toBeTruthy()

    fireEvent.click(
      within(typeTablist()).getByRole('tab', {
        name: applicationTypeLabel('unban'),
      }),
    )
    expect(await screen.findByText(review.filteredTitle)).toBeTruthy()
    expect(screen.getByText(review.filteredReason)).toBeTruthy()
    expect(screen.getByText(review.filteredNext)).toBeTruthy()
  })

  it('shows a load error and retries into the list', async () => {
    applicationsError = true
    applications = [makeApplication()]
    renderSection()

    expect(await screen.findByText(adminErrors.loadApplications)).toBeTruthy()
    expect(screen.getByText(adminCommon.loadError)).toBeTruthy()

    applicationsError = false
    fireEvent.click(within(section()).getByRole('button', { name: consoleShared.retry }))
    expect(await screen.findByText('alice')).toBeTruthy()
  })
})
