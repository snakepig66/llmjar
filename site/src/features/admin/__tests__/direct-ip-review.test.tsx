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

import { DirectIPReviewSection } from '../DirectIPReviewSection'

const review = copy.pages.adminDirectIp.review
const shared = copy.pages.directIpCommon
const adminErrors = copy.pages.adminDirectIp.errors
const adminCommon = copy.pages.adminCommon

interface RawAdminApplication {
  id: number
  user_id: number
  username: string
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

function makeApplication(
  overrides: Partial<RawAdminApplication> = {},
): RawAdminApplication {
  return {
    id: 51,
    user_id: 7,
    username: 'alice',
    kind: 'ipv4',
    address: '203.0.113.51',
    node: '东京-01',
    note: '主用接入',
    status: 'pending',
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

let applications: RawAdminApplication[] = []
let recorded: RecordedRequest[] = []
let applicationsError = false
let approveError: string | null = null
let approveStatus = 400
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

  if (method === 'GET' && parsed.pathname === '/api/admin/direct-ip/config') {
    return jsonResponse({
      success: true,
      data: {
        enabled: true,
        min_topup_cents: 5000,
        node_options: ['东京-01', '香港-02'],
      },
    })
  }

  if (method === 'GET' && parsed.pathname === '/api/admin/direct-ip/applications') {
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

  const approveMatch = parsed.pathname.match(
    /^\/api\/admin\/direct-ip\/applications\/(\d+)\/approve$/,
  )
  if (method === 'POST' && approveMatch) {
    if (approveError) return jsonResponse({ success: false, message: approveError }, approveStatus)
    const id = Number(approveMatch[1])
    let updated: RawAdminApplication | null = null
    applications = applications.map((application) => {
      if (application.id !== id) return application
      updated = {
        ...application,
        status: 'approved',
        node: body?.node ? String(body.node) : application.node,
        reviewed_by: 1,
        reviewed_at: 1760000300,
        updated_at: 1760000300,
      }
      return updated
    })
    if (!updated) {
      return jsonResponse({ success: false, message: 'Direct IP application not found' }, 404)
    }
    return jsonResponse({ success: true, data: updated })
  }

  const rejectMatch = parsed.pathname.match(
    /^\/api\/admin\/direct-ip\/applications\/(\d+)\/reject$/,
  )
  if (method === 'POST' && rejectMatch) {
    if (rejectError) return jsonResponse({ success: false, message: rejectError }, rejectStatus)
    const id = Number(rejectMatch[1])
    let updated: RawAdminApplication | null = null
    applications = applications.map((application) => {
      if (application.id !== id) return application
      updated = {
        ...application,
        status: 'rejected',
        reject_reason: String(body?.note ?? ''),
        reviewed_by: 1,
        reviewed_at: 1760000400,
        updated_at: 1760000400,
      }
      return updated
    })
    if (!updated) {
      return jsonResponse({ success: false, message: 'Direct IP application not found' }, 404)
    }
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
        <DirectIPReviewSection />
      </ToastProvider>
    </QueryClientProvider>,
  )
}

async function waitForTable() {
  await screen.findByRole('heading', { name: review.section })
  await screen.findByText(review.columns.applicant)
}

function rejectButton(id: number): HTMLButtonElement {
  return screen.getByRole('button', { name: review.rejectLabel(id) }) as HTMLButtonElement
}

async function openApproveDialog(id: number) {
  const button = await screen.findByRole('button', { name: review.approveLabel(id) })
  await waitFor(() => expect((button as HTMLButtonElement).disabled).toBe(false))
  fireEvent.click(button)
  return screen.findByRole('dialog')
}

async function openRejectDialog(id: number) {
  fireEvent.click(rejectButton(id))
  return screen.findByRole('dialog')
}

function postCalls(pathname: string): RecordedRequest[] {
  return recorded.filter((call) => call.method === 'POST' && call.pathname === pathname)
}

beforeEach(() => {
  applications = [
    makeApplication({ id: 51, username: 'alice', address: '203.0.113.51', note: '主用接入' }),
  ]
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

describe('ops IP direct connection review section', () => {
  it('lists applications with applicant, status and review info and only offers actions on pending rows', async () => {
    applications = [
      makeApplication({ id: 51, username: 'alice', address: '203.0.113.51' }),
      makeApplication({
        id: 50,
        username: '',
        user_id: 8,
        kind: 'domain',
        address: 'keep.example.com',
        node: '香港-02',
        status: 'approved',
        reviewed_by: 1,
        reviewed_at: 1760000100,
      }),
      makeApplication({
        id: 49,
        username: 'bob',
        user_id: 9,
        kind: 'ipv6',
        address: '2001:db8::49',
        node: '',
        note: '',
        status: 'rejected',
        reject_reason: '地址不符合接入要求',
        reviewed_by: 1,
        reviewed_at: 1760000200,
      }),
    ]
    renderSection()
    await waitForTable()

    expect(screen.getByText(review.firewallNoticeTitle)).toBeTruthy()
    expect(screen.getByText(review.firewallNotice)).toBeTruthy()
    expect(screen.getByText(review.count(3))).toBeTruthy()

    const pendingRow = screen.getByText('alice').closest('tr')
    expect(pendingRow).not.toBeNull()
    expect(within(pendingRow as HTMLElement).getByText('203.0.113.51')).toBeTruthy()
    expect(within(pendingRow as HTMLElement).getByText('IPv4')).toBeTruthy()
    expect(within(pendingRow as HTMLElement).getByText('东京-01')).toBeTruthy()
    expect(within(pendingRow as HTMLElement).getByText('主用接入')).toBeTruthy()
    expect(
      within(pendingRow as HTMLElement).getByRole('button', { name: review.approveLabel(51) }),
    ).toBeTruthy()
    expect(
      within(pendingRow as HTMLElement).getByRole('button', { name: review.rejectLabel(51) }),
    ).toBeTruthy()

    const approvedRow = screen.getByText('keep.example.com').closest('tr')
    expect(approvedRow).not.toBeNull()
    expect(within(approvedRow as HTMLElement).getByText(shared.statuses.approved)).toBeTruthy()
    expect(
      within(approvedRow as HTMLElement).getByText(shared.applicantFallback(8)),
    ).toBeTruthy()
    expect(within(approvedRow as HTMLElement).getByText(/审核人 #1/)).toBeTruthy()
    expect(within(approvedRow as HTMLElement).queryByRole('button')).toBeNull()

    const rejectedRow = screen.getByText('bob').closest('tr')
    expect(rejectedRow).not.toBeNull()
    expect(within(rejectedRow as HTMLElement).getByText(shared.statuses.rejected)).toBeTruthy()
    expect(within(rejectedRow as HTMLElement).getByText('地址不符合接入要求')).toBeTruthy()
    expect(within(rejectedRow as HTMLElement).getByText('IPv6')).toBeTruthy()
    expect(within(rejectedRow as HTMLElement).queryByRole('button')).toBeNull()
  })

  it('filters the review list by status and paginates through the server', async () => {
    applications = Array.from({ length: 12 }, (_, index) =>
      makeApplication({
        id: 60 + index,
        user_id: 20 + index,
        username: `user-${index + 1}`,
        address: `203.0.113.${index + 1}`,
        node: '',
        status: index % 2 === 0 ? 'pending' : 'approved',
      }),
    )
    renderSection()
    await waitForTable()
    expect(screen.getByText(review.count(12))).toBeTruthy()
    expect(screen.getByText('203.0.113.1')).toBeTruthy()
    expect(screen.queryByText('203.0.113.11')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: '第 2 页' }))
    expect(await screen.findByText('203.0.113.11')).toBeTruthy()
    await waitFor(() => {
      const listCalls = recorded.filter(
        (call) => call.method === 'GET' && call.pathname === '/api/admin/direct-ip/applications',
      )
      expect(listCalls.at(-1)?.query).toMatchObject({ page: '2', page_size: '10' })
    })

    fireEvent.click(screen.getByRole('tab', { name: shared.statuses.pending }))
    expect(await screen.findByText(review.count(6))).toBeTruthy()
    await waitFor(() => {
      const listCalls = recorded.filter(
        (call) => call.method === 'GET' && call.pathname === '/api/admin/direct-ip/applications',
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

  it('approves with an overridden node, toasts and refreshes the list', async () => {
    renderSection()
    await waitForTable()

    const dialog = await openApproveDialog(51)
    expect(within(dialog).getByText(review.approveDialog.title(51))).toBeTruthy()
    const select = within(dialog).getByLabelText(review.approveDialog.nodeLabel) as HTMLSelectElement
    expect(select.value).toBe('')
    expect(select.options[0]?.textContent).toBe(review.approveDialog.keepNode('东京-01'))
    fireEvent.change(select, { target: { value: '香港-02' } })
    fireEvent.click(within(dialog).getByRole('button', { name: review.approveDialog.confirm }))

    await waitFor(() =>
      expect(postCalls('/api/admin/direct-ip/applications/51/approve')).toHaveLength(1),
    )
    expect(postCalls('/api/admin/direct-ip/applications/51/approve')[0]?.body).toEqual({
      node: '香港-02',
    })
    expect(await screen.findByText(review.approveDialog.toast)).toBeTruthy()
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())

    const row = (await screen.findByText('203.0.113.51')).closest('tr')
    expect(row).not.toBeNull()
    expect(within(row as HTMLElement).getByText(shared.statuses.approved)).toBeTruthy()
    expect(within(row as HTMLElement).getByText('香港-02')).toBeTruthy()
    expect(within(row as HTMLElement).queryByRole('button')).toBeNull()
  })

  it('approves while keeping the requested node when it is still configured', async () => {
    renderSection()
    await waitForTable()

    const dialog = await openApproveDialog(51)
    fireEvent.click(within(dialog).getByRole('button', { name: review.approveDialog.confirm }))

    await waitFor(() =>
      expect(postCalls('/api/admin/direct-ip/applications/51/approve')).toHaveLength(1),
    )
    expect(postCalls('/api/admin/direct-ip/applications/51/approve')[0]?.body).toEqual({
      node: '',
    })
    expect(await screen.findByText(review.approveDialog.toast)).toBeTruthy()
    const row = (await screen.findByText('203.0.113.51')).closest('tr')
    expect(row).not.toBeNull()
    expect(within(row as HTMLElement).getByText('东京-01')).toBeTruthy()
  })

  it('blocks keeping a requested node that is no longer configured and accepts a selected override', async () => {
    applications = [makeApplication({ id: 52, node: '旧节点', address: '203.0.113.52' })]
    renderSection()
    await waitForTable()

    const dialog = await openApproveDialog(52)
    fireEvent.click(within(dialog).getByRole('button', { name: review.approveDialog.confirm }))

    expect(
      await within(dialog).findByText(review.approveDialog.keepNodeInvalid('旧节点')),
    ).toBeTruthy()
    expect(postCalls('/api/admin/direct-ip/applications/52/approve')).toHaveLength(0)

    fireEvent.change(within(dialog).getByLabelText(review.approveDialog.nodeLabel), {
      target: { value: '东京-01' },
    })
    fireEvent.click(within(dialog).getByRole('button', { name: review.approveDialog.confirm }))

    await waitFor(() =>
      expect(postCalls('/api/admin/direct-ip/applications/52/approve')).toHaveLength(1),
    )
    expect(postCalls('/api/admin/direct-ip/applications/52/approve')[0]?.body).toEqual({
      node: '东京-01',
    })
  })

  it('shows a backend approval validation error inline and keeps the dialog open', async () => {
    approveError = 'node must be one of the configured node options'
    approveStatus = 400
    renderSection()
    await waitForTable()

    const dialog = await openApproveDialog(51)
    fireEvent.click(within(dialog).getByRole('button', { name: review.approveDialog.confirm }))

    expect(await within(dialog).findByText(adminErrors.nodeNotOption)).toBeTruthy()
    expect(screen.getByRole('dialog')).toBeTruthy()
    expect(screen.queryByText(review.approveDialog.toast)).toBeNull()
  })

  it('rejects with a note, toasts and refreshes the list', async () => {
    renderSection()
    await waitForTable()

    const dialog = await openRejectDialog(51)
    expect(within(dialog).getByText(review.rejectDialog.title(51))).toBeTruthy()
    fireEvent.change(within(dialog).getByLabelText(review.rejectDialog.note), {
      target: { value: '  地址不符合接入要求  ' },
    })
    fireEvent.click(within(dialog).getByRole('button', { name: review.rejectDialog.confirm }))

    await waitFor(() =>
      expect(postCalls('/api/admin/direct-ip/applications/51/reject')).toHaveLength(1),
    )
    expect(postCalls('/api/admin/direct-ip/applications/51/reject')[0]?.body).toEqual({
      note: '地址不符合接入要求',
    })
    expect(await screen.findByText(review.rejectDialog.toast)).toBeTruthy()
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())

    const row = (await screen.findByText('203.0.113.51')).closest('tr')
    expect(row).not.toBeNull()
    expect(within(row as HTMLElement).getByText(shared.statuses.rejected)).toBeTruthy()
    expect(within(row as HTMLElement).getByText('地址不符合接入要求')).toBeTruthy()
    expect(within(row as HTMLElement).queryByRole('button')).toBeNull()
  })

  it('validates the reject note length before sending', async () => {
    renderSection()
    await waitForTable()

    const dialog = await openRejectDialog(51)
    fireEvent.change(within(dialog).getByLabelText(review.rejectDialog.note), {
      target: { value: '理'.repeat(501) },
    })
    fireEvent.click(within(dialog).getByRole('button', { name: review.rejectDialog.confirm }))

    expect(await within(dialog).findByText(review.rejectDialog.noteTooLong)).toBeTruthy()
    expect(postCalls('/api/admin/direct-ip/applications/51/reject')).toHaveLength(0)
  })

  it('maps approval conflicts and rejection not-found to Chinese toasts and closes the dialogs', async () => {
    approveError = 'Only pending IP direct connection applications can be approved'
    approveStatus = 409
    rejectError = 'Direct IP application not found'
    rejectStatus = 404
    renderSection()
    await waitForTable()

    const approveDialog = await openApproveDialog(51)
    fireEvent.click(
      within(approveDialog).getByRole('button', { name: review.approveDialog.confirm }),
    )
    expect(await screen.findByText(adminErrors.notPendingApprove)).toBeTruthy()
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())

    const rejectDialog = await openRejectDialog(51)
    fireEvent.click(
      within(rejectDialog).getByRole('button', { name: review.rejectDialog.confirm }),
    )
    expect(await screen.findByText(adminErrors.notFound)).toBeTruthy()
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })

  it('shows the empty state and the filtered empty state', async () => {
    applications = []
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
    applicationsError = true
    applications = [makeApplication()]
    renderSection()

    expect(await screen.findByText(adminErrors.loadApplications)).toBeTruthy()
    expect(screen.getByText(adminCommon.loadError)).toBeTruthy()

    applicationsError = false
    fireEvent.click(screen.getByRole('button', { name: adminCommon.retry }))
    expect(await screen.findByText('alice')).toBeTruthy()
  })
})
