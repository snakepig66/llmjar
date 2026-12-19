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

import { ApplicationPage } from '../ApplicationPage'
import {
  applicationStatusMeta,
  applicationTypeLabel,
} from '../labels'
import type { ApplicationStatus, ApplicationType } from '../types'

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

const page = copy.pages.consoleApplications
const formCopy = page.form
const records = page.records
const validation = page.validation
const errors = page.errors
const shared = copy.pages.applicationCommon
const consoleShared = copy.pages.consoleShared

interface RawListing {
  id: number
  vendor: string
  label?: string
}

interface RawApplication {
  id: number
  type: ApplicationType
  listing_id: number
  model: string
  message: string
  status: ApplicationStatus
  review_note: string
  reviewed_at: number
  created_at: number
  updated_at: number
}

const defaultListings: RawListing[] = [
  { id: 11, vendor: 'acme', label: '主渠道' },
  { id: 12, vendor: 'beta' },
]

function makeApplication(overrides: Partial<RawApplication> = {}): RawApplication {
  return {
    id: 30,
    type: 'certification',
    listing_id: 11,
    model: '',
    message: '申请认证渠道',
    status: 'pending',
    review_note: '',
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

let listings: RawListing[] = []
let listingsError = false
let listingsGate: Promise<void> | null = null
let releaseListingsGate: (() => void) | null = null
let applications: RawApplication[] = []
let applicationsError = false
let applicationsGate: Promise<void> | null = null
let releaseApplicationsGate: (() => void) | null = null
let createError: string | null = null
let createStatus = 400
let recorded: RecordedRequest[] = []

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

  if (method === 'GET' && parsed.pathname === '/api/marketplace/seller/listings') {
    if (listingsGate) await listingsGate
    if (listingsError) {
      return jsonResponse({ success: false, message: 'Failed to load seller listings' }, 500)
    }
    return jsonResponse({ success: true, data: listings })
  }

  if (method === 'GET' && parsed.pathname === '/api/marketplace/seller/applications') {
    if (applicationsGate) await applicationsGate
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

  if (method === 'POST' && parsed.pathname === '/api/marketplace/seller/applications') {
    if (createError) return jsonResponse({ success: false, message: createError }, createStatus)
    const created = makeApplication({
      id: 100 + applications.length,
      type: (body?.type as ApplicationType) ?? 'certification',
      listing_id: Number(body?.listing_id ?? 0),
      model: String(body?.model ?? ''),
      message: String(body?.message ?? ''),
      status: 'pending',
      review_note: '',
      reviewed_at: 0,
      created_at: 1760000100,
      updated_at: 1760000100,
    })
    applications = [created, ...applications]
    return jsonResponse({ success: true, data: created })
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
        <ApplicationPage />
      </ToastProvider>
    </QueryClientProvider>,
  )
}

function formSection(): HTMLElement {
  const heading = screen.getByRole('heading', { name: formCopy.title })
  const section = heading.closest('section')
  if (!section) throw new Error('form section missing')
  return section
}

function listSection(): HTMLElement {
  const heading = screen.getByRole('heading', { name: records.title })
  const section = heading.closest('section')
  if (!section) throw new Error('list section missing')
  return section
}

function typeSelect(): HTMLSelectElement {
  return screen.getByLabelText(formCopy.type) as HTMLSelectElement
}

function listingSelect(): HTMLSelectElement {
  return screen.getByLabelText(formCopy.listing) as HTMLSelectElement
}

function messageInput(): HTMLTextAreaElement {
  return screen.getByLabelText(formCopy.message) as HTMLTextAreaElement
}

function modelInput(): HTMLInputElement {
  return screen.getByLabelText(formCopy.model) as HTMLInputElement
}

function submitButton(): HTMLButtonElement {
  return within(formSection()).getByRole('button', {
    name: formCopy.submit,
  }) as HTMLButtonElement
}

function typeRadio(name: string): HTMLElement {
  return within(
    screen.getByRole('radiogroup', { name: records.typeFilterAria }),
  ).getByRole('radio', { name })
}

function statusRadio(name: string): HTMLElement {
  return within(
    screen.getByRole('radiogroup', { name: records.statusFilterAria }),
  ).getByRole('radio', { name })
}

function listCalls(): RecordedRequest[] {
  return recorded.filter(
    (call) => call.method === 'GET' && call.pathname === '/api/marketplace/seller/applications',
  )
}

function listingsCalls(): RecordedRequest[] {
  return recorded.filter(
    (call) => call.method === 'GET' && call.pathname === '/api/marketplace/seller/listings',
  )
}

function postCalls(): RecordedRequest[] {
  return recorded.filter(
    (call) => call.method === 'POST' && call.pathname === '/api/marketplace/seller/applications',
  )
}

async function waitForListings() {
  await screen.findByRole('heading', { name: formCopy.title })
  const select = listingSelect()
  await waitFor(() => {
    expect(select.options.length).toBe(3)
    expect(select.options[1]?.textContent).toBe(formCopy.listingOption(11, '主渠道'))
    expect(select.options[2]?.textContent).toBe(formCopy.listingOption(12, 'beta'))
  })
}

async function waitForEmptyList() {
  await screen.findByRole('heading', { name: records.title })
  await screen.findByText(records.emptyTitle)
}

beforeEach(() => {
  listings = defaultListings
  listingsError = false
  listingsGate = null
  releaseListingsGate = null
  applications = []
  applicationsError = false
  applicationsGate = null
  releaseApplicationsGate = null
  createError = null
  createStatus = 400
  recorded = []
  fetchMock.mockClear()
  vi.stubGlobal('fetch', fetchMock)
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('application center page', () => {
  it('renders the workflow notice, form with seller listings and the empty list', async () => {
    renderPage()
    await waitForListings()

    expect(screen.getByRole('heading', { name: page.title })).toBeTruthy()
    expect(screen.getByText(page.workflowTitle)).toBeTruthy()
    expect(screen.getByText(page.workflowNotice)).toBeTruthy()

    const select = typeSelect()
    expect(select.value).toBe('certification')
    expect(select.options[0]?.textContent).toBe(applicationTypeLabel('certification'))
    expect(select.options[1]?.textContent).toBe(applicationTypeLabel('new_model'))
    expect(select.options[2]?.textContent).toBe(applicationTypeLabel('unban'))

    expect(listingSelect().value).toBe('')
    expect(listingSelect().options[0]?.textContent).toBe(formCopy.listingNoneOption)
    expect(submitButton().disabled).toBe(false)
    expect(screen.getByText(/0\/1000/)).toBeTruthy()

    await waitForEmptyList()
    expect(screen.getByText(records.emptyReason)).toBeTruthy()
    expect(screen.getByText(records.emptyNext)).toBeTruthy()
  })

  it('shows the list loading state until the first application page arrives', async () => {
    applicationsGate = new Promise<void>((resolve) => {
      releaseApplicationsGate = resolve
    })
    renderPage()
    await waitForListings()

    expect(screen.queryByText(records.emptyTitle)).toBeNull()
    expect(screen.queryByText(records.count(0))).toBeNull()

    releaseApplicationsGate?.()
    expect(await screen.findByText(records.emptyTitle)).toBeTruthy()
  })

  it('switches the target field between listing and model when the type changes', async () => {
    renderPage()
    await waitForListings()

    fireEvent.change(typeSelect(), { target: { value: 'unban' } })
    expect(listingSelect()).toBeTruthy()
    expect(screen.queryByLabelText(formCopy.model)).toBeNull()

    fireEvent.change(typeSelect(), { target: { value: 'new_model' } })
    expect(modelInput()).toBeTruthy()
    expect(screen.queryByLabelText(formCopy.listing)).toBeNull()
    expect(modelInput().value).toBe('')

    fireEvent.change(typeSelect(), { target: { value: 'certification' } })
    expect(listingSelect()).toBeTruthy()
    expect(screen.queryByLabelText(formCopy.model)).toBeNull()
  })

  it('validates the new-model name and message before sending', async () => {
    renderPage()
    await waitForListings()
    fireEvent.change(typeSelect(), { target: { value: 'new_model' } })

    fireEvent.click(submitButton())
    expect(await screen.findByText(validation.modelRequired)).toBeTruthy()
    expect(screen.getByText(validation.messageRequired)).toBeTruthy()
    expect(postCalls()).toHaveLength(0)

    fireEvent.change(modelInput(), { target: { value: 'gpt-4o\u0001mini' } })
    fireEvent.change(messageInput(), { target: { value: '希望上架新模型' } })
    fireEvent.click(submitButton())
    expect(await screen.findByText(validation.modelInvalid)).toBeTruthy()
    expect(postCalls()).toHaveLength(0)

    fireEvent.change(modelInput(), { target: { value: 'm'.repeat(101) } })
    fireEvent.click(submitButton())
    expect(await screen.findByText(validation.modelTooLong)).toBeTruthy()
    expect(postCalls()).toHaveLength(0)

    fireEvent.change(modelInput(), { target: { value: 'gpt-4o-mini' } })
    fireEvent.change(messageInput(), { target: { value: '😀'.repeat(1001) } })
    fireEvent.click(submitButton())
    expect(await screen.findByText(validation.messageTooLong)).toBeTruthy()
    expect(postCalls()).toHaveLength(0)
  })

  it('requires a listing and a message for certification requests', async () => {
    renderPage()
    await waitForListings()

    fireEvent.click(submitButton())
    expect(await screen.findByText(validation.listingRequired)).toBeTruthy()
    expect(screen.getByText(validation.messageRequired)).toBeTruthy()
    expect(postCalls()).toHaveLength(0)

    fireEvent.change(listingSelect(), { target: { value: '11' } })
    fireEvent.change(messageInput(), { target: { value: '   ' } })
    fireEvent.click(submitButton())
    expect(await screen.findByText(validation.messageRequired)).toBeTruthy()
    expect(postCalls()).toHaveLength(0)
  })

  it('submits a certification request, resets the form and filters, and refreshes the list', async () => {
    applications = [
      makeApplication({
        id: 20,
        type: 'unban',
        listing_id: 12,
        message: '旧申请',
        status: 'approved',
        review_note: '已解封',
        reviewed_at: 1760000200,
      }),
      makeApplication({ id: 21, type: 'certification', message: '别的申请' }),
    ]
    renderPage()
    await waitForListings()
    await screen.findByText(records.count(2))

    // Narrow the list to a type/status combination that is currently empty.
    fireEvent.click(typeRadio(applicationTypeLabel('unban')))
    fireEvent.click(statusRadio(applicationStatusMeta('pending').label))
    expect(await screen.findByText(records.filteredTitle)).toBeTruthy()

    fireEvent.change(listingSelect(), { target: { value: '11' } })
    fireEvent.change(messageInput(), { target: { value: '  申请认证渠道  ' } })
    fireEvent.click(submitButton())

    await waitFor(() => expect(postCalls()).toHaveLength(1))
    expect(postCalls()[0]?.body).toEqual({
      type: 'certification',
      listing_id: 11,
      message: '申请认证渠道',
    })
    expect(postCalls()[0]?.body && 'model' in (postCalls()[0]?.body ?? {})).toBe(false)

    expect(await screen.findByText(formCopy.success)).toBeTruthy()
    expect(await screen.findByText(records.count(3))).toBeTruthy()
    expect(await screen.findByText('申请认证渠道')).toBeTruthy()

    // The list returns to all types / all statuses and page 1.
    expect(typeRadio(shared.allTypes).getAttribute('aria-checked')).toBe('true')
    expect(statusRadio(shared.allStatuses).getAttribute('aria-checked')).toBe('true')
    await waitFor(() => {
      const last = listCalls().at(-1)?.query ?? {}
      expect(last.type).toBeUndefined()
      expect(last.status).toBeUndefined()
      expect(last.page).toBe('1')
    })

    // The form is reset.
    expect(typeSelect().value).toBe('certification')
    expect(listingSelect().value).toBe('')
    expect(messageInput().value).toBe('')
    expect(screen.getByText(/0\/1000/)).toBeTruthy()
  })

  it('submits a new-model request with a trimmed, lower-cased name and no listing id', async () => {
    renderPage()
    await waitForListings()
    fireEvent.change(typeSelect(), { target: { value: 'new_model' } })
    fireEvent.change(modelInput(), { target: { value: '  GPT-4o-Mini  ' } })
    fireEvent.change(messageInput(), { target: { value: ' 希望上架新模型 ' } })
    fireEvent.click(submitButton())

    await waitFor(() => expect(postCalls()).toHaveLength(1))
    expect(postCalls()[0]?.body).toEqual({
      type: 'new_model',
      model: 'gpt-4o-mini',
      message: '希望上架新模型',
    })
    expect(postCalls()[0]?.body && 'listing_id' in (postCalls()[0]?.body ?? {})).toBe(false)

    expect(await screen.findByText(formCopy.success)).toBeTruthy()
    await waitFor(() => expect(screen.getByText(records.count(1))).toBeTruthy())
    const row = (await screen.findByText('希望上架新模型')).closest('tr')
    expect(row).not.toBeNull()
    const created = within(row as HTMLElement)
    expect(created.getByText(applicationTypeLabel('new_model'))).toBeTruthy()
    expect(created.getByText('gpt-4o-mini')).toBeTruthy()
    expect(created.getByText(applicationStatusMeta('pending').label)).toBeTruthy()
  })

  it('maps a duplicate pending conflict to a Chinese toast, keeps the form and refreshes the list', async () => {
    createError = 'You already have a pending application for this target'
    createStatus = 409
    renderPage()
    await waitForListings()
    await waitForEmptyList()

    fireEvent.change(listingSelect(), { target: { value: '11' } })
    fireEvent.change(messageInput(), { target: { value: '再次申请认证' } })
    fireEvent.click(submitButton())

    expect(await screen.findByText(errors.pendingExists)).toBeTruthy()
    expect(postCalls()).toHaveLength(1)
    expect(messageInput().value).toBe('再次申请认证')
    await waitFor(() => expect(listCalls().length).toBeGreaterThanOrEqual(2))
  })

  it('maps a missing listing to a Chinese toast and refreshes the seller listings', async () => {
    createError = 'Listing not found'
    createStatus = 404
    renderPage()
    await waitForListings()
    await waitForEmptyList()

    fireEvent.change(listingSelect(), { target: { value: '11' } })
    fireEvent.change(messageInput(), { target: { value: '申请解封渠道' } })
    fireEvent.click(submitButton())

    expect(await screen.findByText(errors.listingNotFound)).toBeTruthy()
    expect(postCalls()).toHaveLength(1)
    expect(messageInput().value).toBe('申请解封渠道')
    await waitFor(() => expect(listCalls().length).toBeGreaterThanOrEqual(2))
    await waitFor(() => expect(listingsCalls().length).toBeGreaterThanOrEqual(2))
  })

  it('maps a backend payload rejection to a Chinese toast without refreshing the list', async () => {
    createError = 'Invalid application payload'
    createStatus = 400
    renderPage()
    await waitForListings()
    await waitForEmptyList()

    fireEvent.change(listingSelect(), { target: { value: '11' } })
    fireEvent.change(messageInput(), { target: { value: '申请认证' } })
    fireEvent.click(submitButton())

    expect(await screen.findByText(errors.invalidPayload)).toBeTruthy()
    expect(postCalls()).toHaveLength(1)
    expect(listCalls()).toHaveLength(1)
    expect(messageInput().value).toBe('申请认证')
  })

  it('filters by type and status and paginates through the server', async () => {
    applications = Array.from({ length: 12 }, (_, index) => {
      const odd = index % 2 === 1
      const approved = index % 4 === 1
      return makeApplication({
        id: 60 + index,
        type: odd ? 'new_model' : 'certification',
        listing_id: odd ? 0 : 11 + index,
        model: odd ? `model-${index}` : '',
        message: `留言 ${index + 1}`,
        status: approved ? 'approved' : 'pending',
        review_note: approved ? '已核实通过' : '',
        reviewed_at: approved ? 1760000500 : 0,
        created_at: 1760000000 + index,
      })
    })
    renderPage()
    await waitForListings()
    await screen.findByText(records.count(12))
    expect(screen.getByText('留言 1')).toBeTruthy()
    expect(screen.queryByText('留言 11')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: '第 2 页' }))
    expect(await screen.findByText('留言 11')).toBeTruthy()
    await waitFor(() => {
      expect(listCalls().at(-1)?.query).toMatchObject({ page: '2', page_size: '10' })
    })

    fireEvent.click(typeRadio(applicationTypeLabel('new_model')))
    expect(await screen.findByText(records.count(6))).toBeTruthy()
    await waitFor(() => {
      expect(listCalls().at(-1)?.query).toMatchObject({
        type: 'new_model',
        page: '1',
        page_size: '10',
      })
    })
    expect(screen.getByText('留言 2')).toBeTruthy()
    expect(screen.queryByText('留言 1')).toBeNull()

    const row = screen.getByText('留言 2').closest('tr')
    expect(row).not.toBeNull()
    const second = within(row as HTMLElement)
    expect(second.getByText('#61')).toBeTruthy()
    expect(second.getByText(applicationTypeLabel('new_model'))).toBeTruthy()
    expect(second.getByText('model-1')).toBeTruthy()
    expect(second.getByText(applicationStatusMeta('approved').label)).toBeTruthy()
    expect(second.getByText('已核实通过')).toBeTruthy()
    expect(second.getByText(formatDateTime(1760000001))).toBeTruthy()
    expect(second.getByText(formatDateTime(1760000500))).toBeTruthy()

    fireEvent.click(statusRadio(applicationStatusMeta('approved').label))
    expect(await screen.findByText(records.count(3))).toBeTruthy()
    await waitFor(() => {
      expect(listCalls().at(-1)?.query).toMatchObject({
        type: 'new_model',
        status: 'approved',
        page: '1',
        page_size: '10',
      })
    })
    expect(screen.getByText('留言 2')).toBeTruthy()
    expect(screen.queryByText('留言 4')).toBeNull()
  })

  it('shows distinct empty states for no applications and filtered results', async () => {
    renderPage()
    await waitForListings()
    await waitForEmptyList()
    expect(screen.getByText(records.emptyReason)).toBeTruthy()
    expect(screen.getByText(records.emptyNext)).toBeTruthy()

    fireEvent.click(typeRadio(applicationTypeLabel('unban')))
    expect(await screen.findByText(records.filteredTitle)).toBeTruthy()
    expect(screen.getByText(records.filteredReason)).toBeTruthy()
    expect(screen.getByText(records.filteredNext)).toBeTruthy()
    expect(screen.queryByText(records.emptyTitle)).toBeNull()
  })

  it('shows a list load error and retries into the empty list', async () => {
    applicationsError = true
    renderPage()
    await waitForListings()

    expect(await screen.findByText(errors.loadApplications)).toBeTruthy()
    expect(screen.getByText(consoleShared.errorTitle)).toBeTruthy()

    applicationsError = false
    fireEvent.click(within(listSection()).getByRole('button', { name: consoleShared.retry }))
    expect(await screen.findByText(records.emptyTitle)).toBeTruthy()
  })

  it('prompts to create a channel when the seller has no listings and still allows a new-model request', async () => {
    listings = []
    renderPage()
    await screen.findByRole('heading', { name: formCopy.title })

    expect(await screen.findByText(formCopy.listingEmptyTitle)).toBeTruthy()
    expect(screen.getByText(formCopy.listingEmptyReason)).toBeTruthy()
    const link = screen.getByRole('link', { name: formCopy.listingEmptyAction })
    expect(link.getAttribute('href')).toBe('/console/listings')
    expect(listingSelect().disabled).toBe(true)
    expect(submitButton().disabled).toBe(true)

    fireEvent.change(typeSelect(), { target: { value: 'new_model' } })
    expect(screen.queryByText(formCopy.listingEmptyTitle)).toBeNull()
    expect(submitButton().disabled).toBe(false)
    expect(modelInput()).toBeTruthy()
  })

  it('shows a listings load error, disables listing submission and retries', async () => {
    listingsError = true
    renderPage()
    await screen.findByRole('heading', { name: formCopy.title })

    expect(await screen.findByText(formCopy.listingLoadError)).toBeTruthy()
    expect(listingSelect().disabled).toBe(true)
    expect(submitButton().disabled).toBe(true)

    listingsError = false
    fireEvent.click(
      within(formSection()).getByRole('button', { name: formCopy.listingRetry }),
    )
    await waitFor(() => {
      expect(listingSelect().options.length).toBe(3)
      expect(listingSelect().disabled).toBe(false)
      expect(submitButton().disabled).toBe(false)
    })
  })

  it('disables listing submission while seller listings are still loading', async () => {
    listingsGate = new Promise<void>((resolve) => {
      releaseListingsGate = resolve
    })
    renderPage()
    await screen.findByRole('heading', { name: formCopy.title })

    const select = listingSelect()
    expect(select.disabled).toBe(true)
    expect(select.options[0]?.textContent).toBe(formCopy.listingLoading)
    expect(submitButton().disabled).toBe(true)

    releaseListingsGate?.()
    await waitFor(() => {
      expect(select.options.length).toBe(3)
      expect(select.disabled).toBe(false)
      expect(submitButton().disabled).toBe(false)
    })
  })
})
