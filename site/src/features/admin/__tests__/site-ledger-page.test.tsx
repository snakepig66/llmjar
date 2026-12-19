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

import { SiteLedgerPage } from '../SiteLedgerPage'

const page = copy.pages.adminSiteLedger
const filters = page.filters
const entryForm = page.entryForm
const categoryForm = page.categoryForm

interface CategoryFixture {
  id: number
  name: string
  sort_order: number
}

interface EntryFixture {
  id: number
  category_id: number
  amount_cents: number
  occurred_at: number
  note: string
  created_by: number
  created_at: number
  updated_at: number
}

interface RecordedRequest {
  method: string
  url: string
  body: Record<string, unknown> | null
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

let categories: CategoryFixture[] = []
let entries: EntryFixture[] = []
let recorded: RecordedRequest[] = []
let nextCategoryId = 100
let nextEntryId = 100
let loadEntriesError: string | null = null
let loadSummaryError: string | null = null
let saveEntryError: string | null = null
let saveCategoryError: string | null = null

function categoryNameOf(id: number): string {
  return categories.find((category) => category.id === id)?.name ?? ''
}

function entryView(entry: EntryFixture) {
  return { ...entry, category_name: categoryNameOf(entry.category_id) }
}

function filteredEntries(params: URLSearchParams): EntryFixture[] {
  const categoryId = params.get('category_id')
  const keyword = (params.get('keyword') ?? '').trim().toLowerCase()
  const from = params.get('from')
  const to = params.get('to')
  return entries
    .filter((entry) => {
      if (categoryId && entry.category_id !== Number(categoryId)) return false
      if (from && entry.occurred_at < Number(from)) return false
      if (to && entry.occurred_at > Number(to)) return false
      if (keyword) {
        const haystack = `${entry.note} ${categoryNameOf(entry.category_id)}`.toLowerCase()
        if (!haystack.includes(keyword)) return false
      }
      return true
    })
    .sort((a, b) => b.occurred_at - a.occurred_at || b.id - a.id)
}

const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
  const rawUrl = String(input)
  const url = new URL(rawUrl, 'http://localhost')
  const method = (init?.method ?? 'GET').toUpperCase()
  let body: Record<string, unknown> | null = null
  if (init?.body) {
    try {
      body = JSON.parse(String(init.body)) as Record<string, unknown>
    } catch {
      body = null
    }
  }
  recorded.push({ method, url: rawUrl, body })

  // ----- categories -----
  if (url.pathname === '/api/site-ledger/categories' && method === 'GET') {
    const sorted = [...categories].sort(
      (a, b) => a.sort_order - b.sort_order || a.id - b.id,
    )
    return jsonResponse({ success: true, data: sorted })
  }
  if (url.pathname === '/api/site-ledger/categories' && method === 'POST') {
    if (saveCategoryError) {
      return jsonResponse({ success: false, message: saveCategoryError }, 400)
    }
    const name = String(body?.name ?? '').trim()
    if (!name) {
      return jsonResponse({ success: false, message: 'Category name is required' }, 400)
    }
    if (categories.some((category) => category.name.toLowerCase() === name.toLowerCase())) {
      return jsonResponse({ success: false, message: 'Category name already exists' }, 409)
    }
    const created: CategoryFixture = {
      id: nextCategoryId++,
      name,
      sort_order: Number(body?.sort_order ?? 0),
    }
    categories.push(created)
    return jsonResponse({ success: true, data: created })
  }
  if (url.pathname.startsWith('/api/site-ledger/categories/')) {
    const id = Number(url.pathname.split('/').at(-1))
    const existing = categories.find((category) => category.id === id)
    if (!existing) {
      return jsonResponse({ success: false, message: 'Category not found' }, 404)
    }
    if (method === 'PUT') {
      if (saveCategoryError) {
        return jsonResponse({ success: false, message: saveCategoryError }, 400)
      }
      if (typeof body?.name === 'string') {
        const name = body.name.trim()
        if (
          categories.some(
            (category) =>
              category.id !== id && category.name.toLowerCase() === name.toLowerCase(),
          )
        ) {
          return jsonResponse({ success: false, message: 'Category name already exists' }, 409)
        }
        existing.name = name
      }
      if (typeof body?.sort_order === 'number') existing.sort_order = body.sort_order
      return jsonResponse({ success: true, data: existing })
    }
    if (method === 'DELETE') {
      if (entries.some((entry) => entry.category_id === id)) {
        return jsonResponse(
          { success: false, message: 'Category is in use by ledger entries' },
          409,
        )
      }
      categories = categories.filter((category) => category.id !== id)
      return jsonResponse({ success: true, data: { id } })
    }
  }

  // ----- entries -----
  if (url.pathname === '/api/site-ledger/entries' && method === 'GET') {
    if (loadEntriesError) {
      return jsonResponse({ success: false, message: loadEntriesError }, 500)
    }
    const filtered = filteredEntries(url.searchParams)
    const pageNo = Number(url.searchParams.get('p') ?? '1')
    const pageSize = Number(url.searchParams.get('page_size') ?? '20')
    const items = filtered
      .slice((pageNo - 1) * pageSize, pageNo * pageSize)
      .map(entryView)
    return jsonResponse({
      success: true,
      data: { page: pageNo, page_size: pageSize, total: filtered.length, items },
    })
  }
  if (url.pathname === '/api/site-ledger/entries' && method === 'POST') {
    if (saveEntryError) {
      return jsonResponse({ success: false, message: saveEntryError }, 404)
    }
    const categoryId = Number(body?.category_id ?? 0)
    const category = categories.find((item) => item.id === categoryId)
    if (!category) {
      return jsonResponse({ success: false, message: 'Category not found' }, 404)
    }
    const now = 1_700_000_500
    const created: EntryFixture = {
      id: nextEntryId++,
      category_id: categoryId,
      amount_cents: Number(body?.amount_cents ?? 0),
      occurred_at: Number(body?.occurred_at ?? 0),
      note: String(body?.note ?? ''),
      created_by: 1,
      created_at: now,
      updated_at: now,
    }
    entries.push(created)
    return jsonResponse({ success: true, data: entryView(created) })
  }
  if (url.pathname.startsWith('/api/site-ledger/entries/')) {
    const id = Number(url.pathname.split('/').at(-1))
    if (method === 'PUT') {
      if (saveEntryError) {
        return jsonResponse({ success: false, message: saveEntryError }, 400)
      }
      const existing = entries.find((entry) => entry.id === id)
      if (!existing) {
        return jsonResponse({ success: false, message: 'Entry not found' }, 404)
      }
      const categoryId = Number(body?.category_id ?? 0)
      if (!categories.some((category) => category.id === categoryId)) {
        return jsonResponse({ success: false, message: 'Category not found' }, 404)
      }
      existing.category_id = categoryId
      existing.amount_cents = Number(body?.amount_cents ?? 0)
      existing.occurred_at = Number(body?.occurred_at ?? 0)
      existing.note = String(body?.note ?? '')
      existing.updated_at = 1_700_000_600
      return jsonResponse({ success: true, data: entryView(existing) })
    }
    if (method === 'DELETE') {
      if (saveEntryError) {
        return jsonResponse({ success: false, message: saveEntryError }, 400)
      }
      const existing = entries.find((entry) => entry.id === id)
      if (!existing) {
        return jsonResponse({ success: false, message: 'Entry not found' }, 404)
      }
      entries = entries.filter((entry) => entry.id !== id)
      return jsonResponse({ success: true, data: { id } })
    }
  }

  // ----- summary -----
  if (url.pathname === '/api/site-ledger/summary' && method === 'GET') {
    if (loadSummaryError) {
      return jsonResponse({ success: false, message: loadSummaryError }, 500)
    }
    const filtered = filteredEntries(url.searchParams)
    let income = 0
    let expense = 0
    for (const entry of filtered) {
      if (entry.amount_cents > 0) income += entry.amount_cents
      else expense += -entry.amount_cents
    }
    return jsonResponse({
      success: true,
      data: {
        total_count: filtered.length,
        total_income_cents: income,
        total_expense_cents: expense,
        net_cents: income - expense,
      },
    })
  }

  return jsonResponse({ success: false, message: 'not found' }, 404)
})

beforeEach(() => {
  categories = []
  entries = []
  recorded = []
  nextCategoryId = 100
  nextEntryId = 100
  loadEntriesError = null
  loadSummaryError = null
  saveEntryError = null
  saveCategoryError = null
  fetchMock.mockClear()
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
        <SiteLedgerPage />
      </ToastProvider>
    </QueryClientProvider>,
  )
}

function statSection(label: string): HTMLElement {
  const node = screen.getByText(label).closest('section')
  if (!node) throw new Error(`stat section not found for ${label}`)
  return node as HTMLElement
}

function lastEntriesRequest(): RecordedRequest | undefined {
  return [...recorded]
    .reverse()
    .find(
      (request) =>
        request.method === 'GET' && request.url.startsWith('/api/site-ledger/entries'),
    )
}

function lastSummaryRequest(): RecordedRequest | undefined {
  return [...recorded]
    .reverse()
    .find(
      (request) =>
        request.method === 'GET' && request.url.startsWith('/api/site-ledger/summary'),
    )
}

/** Seed the default two-category / two-entry ledger used by most tests. */
function seedLedger() {
  categories = [
    { id: 1, name: '订阅收入', sort_order: 0 },
    { id: 2, name: '服务器成本', sort_order: 1 },
  ]
  entries = [
    {
      id: 1,
      category_id: 1,
      amount_cents: 12000,
      occurred_at: 1_700_000_000,
      note: '月度订阅',
      created_by: 1,
      created_at: 1_700_000_010,
      updated_at: 1_700_000_010,
    },
    {
      id: 2,
      category_id: 2,
      amount_cents: -4550,
      occurred_at: 1_700_000_100,
      note: '',
      created_by: 1,
      created_at: 1_700_000_110,
      updated_at: 1_700_000_110,
    },
  ]
}

describe('ops site ledger page', () => {
  it('renders filtered summary cards and entry rows with signed yuan amounts', async () => {
    seedLedger()
    renderPage()

    const incomeRow = (await screen.findByText('月度订阅')).closest('tr')
    expect(incomeRow).not.toBeNull()
    expect(within(incomeRow!).getByText('订阅收入')).toBeTruthy()
    expect(within(incomeRow!).getByText('+¥120.00')).toBeTruthy()
    expect(within(incomeRow!).getByText('2023-11-15 06:13:20')).toBeTruthy()

    const expenseRow = screen.getByText('-¥45.50').closest('tr')
    expect(expenseRow).not.toBeNull()
    expect(within(expenseRow!).getByText('服务器成本')).toBeTruthy()
    expect(within(expenseRow!).getByText(page.noNote)).toBeTruthy()
    expect(within(expenseRow!).getByText('2023-11-15 06:15:00')).toBeTruthy()

    await waitFor(() =>
      expect(within(statSection(page.summary.income)).getByText('¥120.00')).toBeTruthy(),
    )
    expect(within(statSection(page.summary.expense)).getByText('¥45.50')).toBeTruthy()
    expect(within(statSection(page.summary.net)).getByText('+¥74.50')).toBeTruthy()
    expect(within(statSection(page.summary.count)).getByText('2')).toBeTruthy()
  })

  it('filters by category and keyword and refreshes both list and summary', async () => {
    seedLedger()
    renderPage()
    await screen.findByText('月度订阅')

    fireEvent.change(screen.getByLabelText(filters.category), { target: { value: '2' } })
    await waitFor(() => {
      const request = lastEntriesRequest()
      expect(request).toBeTruthy()
      expect(new URL(request!.url, 'http://localhost').searchParams.get('category_id')).toBe('2')
    })
    await waitFor(() => expect(screen.queryByText('月度订阅')).toBeNull())
    const expenseRow = screen.getByText('2023-11-15 06:15:00').closest('tr')
    expect(expenseRow).not.toBeNull()
    expect(within(expenseRow!).getByText('服务器成本')).toBeTruthy()
    await waitFor(() =>
      expect(within(statSection(page.summary.net)).getByText('-¥45.50')).toBeTruthy(),
    )
    expect(within(statSection(page.summary.income)).getByText('¥0')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: filters.reset }))
    expect(await screen.findByText('月度订阅')).toBeTruthy()

    fireEvent.change(screen.getByLabelText(filters.keyword), {
      target: { value: '订阅' },
    })
    fireEvent.click(screen.getByRole('button', { name: filters.search }))
    await waitFor(() => {
      const request = lastEntriesRequest()
      expect(
        new URL(request!.url, 'http://localhost').searchParams.get('keyword'),
      ).toBe('订阅')
    })
    await waitFor(() => expect(screen.queryByText('2023-11-15 06:15:00')).toBeNull())
    expect(screen.getByText('2023-11-15 06:13:20')).toBeTruthy()
    await waitFor(() =>
      expect(within(statSection(page.summary.count)).getByText('1')).toBeTruthy(),
    )
  })

  it('maps date inputs to inclusive Asia/Shanghai Unix-second bounds', async () => {
    categories = [{ id: 1, name: '订阅收入', sort_order: 0 }]
    const entry = (id: number, occurredAt: number, note: string): EntryFixture => ({
      id,
      category_id: 1,
      amount_cents: 1000,
      occurred_at: occurredAt,
      note,
      created_by: 1,
      created_at: occurredAt,
      updated_at: occurredAt,
    })
    entries = [
      entry(1, 1_699_977_599, '前一天'),
      entry(2, 1_700_000_000, '当天'),
      entry(3, 1_700_064_000, '后一天'),
    ]
    renderPage()
    await screen.findByText('当天')

    fireEvent.change(screen.getByLabelText(filters.from), { target: { value: '2023-11-15' } })
    fireEvent.change(screen.getByLabelText(filters.to), { target: { value: '2023-11-15' } })

    await waitFor(() => {
      const request = lastEntriesRequest()
      const params = new URL(request!.url, 'http://localhost').searchParams
      expect(params.get('from')).toBe('1699977600')
      expect(params.get('to')).toBe('1700063999')
    })
    await waitFor(() => expect(screen.queryByText('前一天')).toBeNull())
    expect(screen.getByText('当天')).toBeTruthy()
    expect(screen.queryByText('后一天')).toBeNull()
    await waitFor(() =>
      expect(within(statSection(page.summary.count)).getByText('1')).toBeTruthy(),
    )
    const summaryRequest = lastSummaryRequest()
    const params = new URL(summaryRequest!.url, 'http://localhost').searchParams
    expect(params.get('from')).toBe('1699977600')
    expect(params.get('to')).toBe('1700063999')
  })

  it('creates an entry from the drawer with exact BigInt cents and refreshes list and summary', async () => {
    categories = [
      { id: 1, name: '订阅收入', sort_order: 0 },
      { id: 2, name: '服务器成本', sort_order: 1 },
    ]
    renderPage()
    await screen.findByText(page.empty.title)

    fireEvent.click(screen.getAllByRole('button', { name: page.newEntry })[0])
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByText(entryForm.createTitle)).toBeTruthy()
    expect(
      (within(dialog).getByLabelText(entryForm.category) as HTMLSelectElement).value,
    ).toBe('1')
    expect(
      (within(dialog).getByLabelText(entryForm.occurredAt) as HTMLInputElement).value,
    ).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/)

    fireEvent.change(within(dialog).getByLabelText(entryForm.category), {
      target: { value: '2' },
    })
    fireEvent.change(within(dialog).getByLabelText(entryForm.amount), {
      target: { value: '-45.50' },
    })
    fireEvent.change(within(dialog).getByLabelText(entryForm.note), {
      target: { value: '机房月租' },
    })
    fireEvent.click(within(dialog).getByRole('button', { name: entryForm.submit }))

    await waitFor(() =>
      expect(recorded.some((request) => request.method === 'POST')).toBe(true),
    )
    const post = recorded.find(
      (request) =>
        request.method === 'POST' && request.url === '/api/site-ledger/entries',
    )
    expect(post?.body).toMatchObject({
      category_id: 2,
      amount_cents: -4550,
      note: '机房月租',
    })
    expect(typeof post?.body?.occurred_at).toBe('number')
    expect(Number(post?.body?.occurred_at)).toBeGreaterThan(0)

    expect(await screen.findByText(page.toast.entryCreated)).toBeTruthy()
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    const createdRow = (await screen.findByText('机房月租')).closest('tr')
    expect(createdRow).not.toBeNull()
    expect(within(createdRow!).getByText('-¥45.50')).toBeTruthy()
    await waitFor(() =>
      expect(within(statSection(page.summary.expense)).getByText('¥45.50')).toBeTruthy(),
    )
    expect(within(statSection(page.summary.net)).getByText('-¥45.50')).toBeTruthy()
  })

  it('validates entry amount and note before posting', async () => {
    categories = [{ id: 1, name: '订阅收入', sort_order: 0 }]
    renderPage()
    await screen.findByText(page.empty.title)
    fireEvent.click(screen.getAllByRole('button', { name: page.newEntry })[0])
    const dialog = await screen.findByRole('dialog')
    const amountInput = within(dialog).getByLabelText(entryForm.amount)
    const noteInput = within(dialog).getByLabelText(entryForm.note)
    const saveButton = within(dialog).getByRole('button', { name: entryForm.submit })

    fireEvent.click(saveButton)
    expect(await within(dialog).findByText(page.entryValidation.amountFormat)).toBeTruthy()

    fireEvent.change(amountInput, { target: { value: '12.345' } })
    fireEvent.click(saveButton)
    expect(await within(dialog).findByText(page.entryValidation.amountFormat)).toBeTruthy()

    fireEvent.change(amountInput, { target: { value: '0' } })
    fireEvent.click(saveButton)
    expect(await within(dialog).findByText(page.entryValidation.amountZero)).toBeTruthy()

    fireEvent.change(amountInput, { target: { value: '10000000000.01' } })
    fireEvent.click(saveButton)
    expect(await within(dialog).findByText(page.entryValidation.amountRange)).toBeTruthy()

    fireEvent.change(amountInput, { target: { value: '10' } })
    fireEvent.change(noteInput, { target: { value: 'a'.repeat(501) } })
    fireEvent.click(saveButton)
    expect(await within(dialog).findByText(page.entryValidation.noteTooLong)).toBeTruthy()
    expect(recorded.some((request) => request.method === 'POST')).toBe(false)

    fireEvent.change(noteInput, { target: { value: '' } })
    fireEvent.click(saveButton)
    await waitFor(() =>
      expect(recorded.find((request) => request.method === 'POST')?.body).toMatchObject({
        category_id: 1,
        amount_cents: 1000,
        note: '',
      }),
    )
  })

  it('edits an entry by sending a full replacement payload with the cleared note', async () => {
    seedLedger()
    renderPage()
    await screen.findByText('月度订阅')

    fireEvent.click(
      screen.getByRole('button', { name: page.editLabel('订阅收入', '¥120.00') }),
    )
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByText(entryForm.editTitle)).toBeTruthy()
    expect((within(dialog).getByLabelText(entryForm.amount) as HTMLInputElement).value).toBe(
      '120',
    )
    expect((within(dialog).getByLabelText(entryForm.note) as HTMLTextAreaElement).value).toBe(
      '月度订阅',
    )
    expect(
      (within(dialog).getByLabelText(entryForm.occurredAt) as HTMLInputElement).value,
    ).toBe('2023-11-15T06:13:20')

    fireEvent.change(within(dialog).getByLabelText(entryForm.amount), {
      target: { value: '-20.5' },
    })
    fireEvent.change(within(dialog).getByLabelText(entryForm.note), {
      target: { value: '' },
    })
    fireEvent.click(within(dialog).getByRole('button', { name: entryForm.submit }))

    await waitFor(() =>
      expect(recorded.find((request) => request.method === 'PUT')).toMatchObject({
        url: '/api/site-ledger/entries/1',
        body: {
          category_id: 1,
          amount_cents: -2050,
          occurred_at: 1_700_000_000,
          note: '',
        },
      }),
    )
    expect(await screen.findByText(page.toast.entryUpdated)).toBeTruthy()
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    await waitFor(() => {
      const editedRow = screen.getByText('2023-11-15 06:13:20').closest('tr')
      expect(editedRow).not.toBeNull()
      expect(within(editedRow!).getByText('-¥20.50')).toBeTruthy()
    })
    expect(screen.queryByText('月度订阅')).toBeNull()
    await waitFor(() =>
      expect(within(statSection(page.summary.net)).getByText('-¥66.00')).toBeTruthy(),
    )
    expect(within(statSection(page.summary.expense)).getByText('¥66.00')).toBeTruthy()
    expect(within(statSection(page.summary.income)).getByText('¥0')).toBeTruthy()
  })

  it('keeps the entry drawer open and maps the backend error when saving fails', async () => {
    categories = [{ id: 1, name: '订阅收入', sort_order: 0 }]
    saveEntryError = 'Category not found'
    renderPage()
    await screen.findByText(page.empty.title)

    fireEvent.click(screen.getAllByRole('button', { name: page.newEntry })[0])
    const dialog = await screen.findByRole('dialog')
    fireEvent.change(within(dialog).getByLabelText(entryForm.amount), {
      target: { value: '10' },
    })
    fireEvent.click(within(dialog).getByRole('button', { name: entryForm.submit }))

    expect(await screen.findByText(page.errors.categoryNotFound)).toBeTruthy()
    expect(screen.getByRole('dialog')).toBeTruthy()
    expect((within(dialog).getByLabelText(entryForm.amount) as HTMLInputElement).value).toBe(
      '10',
    )

    saveEntryError = null
    fireEvent.click(within(dialog).getByRole('button', { name: entryForm.submit }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(await screen.findByText('+¥10.00', { selector: 'td' })).toBeTruthy()
  })

  it('deletes an entry after confirmation and maps a not-found failure', async () => {
    seedLedger()
    renderPage()
    await screen.findByText('月度订阅')

    fireEvent.click(
      screen.getByRole('button', { name: page.deleteLabel('订阅收入', '¥120.00') }),
    )
    expect(await screen.findByText('删除账目：订阅收入 · ¥120.00？')).toBeTruthy()

    saveEntryError = 'Entry not found'
    fireEvent.click(screen.getByRole('button', { name: page.deleteDialog.confirm }))
    expect(await screen.findByText(page.errors.entryNotFound)).toBeTruthy()
    expect(screen.getByRole('button', { name: page.deleteDialog.confirm })).toBeTruthy()

    saveEntryError = null
    fireEvent.click(screen.getByRole('button', { name: page.deleteDialog.confirm }))
    await waitFor(() =>
      expect(recorded.find((request) => request.method === 'DELETE')).toMatchObject({
        url: '/api/site-ledger/entries/1',
      }),
    )
    expect(await screen.findByText(page.toast.entryDeleted)).toBeTruthy()
    await waitFor(() => expect(screen.queryByText('月度订阅')).toBeNull())
    const remainingRow = screen.getByText('2023-11-15 06:15:00').closest('tr')
    expect(remainingRow).not.toBeNull()
    expect(within(remainingRow!).getByText('-¥45.50')).toBeTruthy()
    await waitFor(() =>
      expect(within(statSection(page.summary.net)).getByText('-¥45.50')).toBeTruthy(),
    )
  })

  it('manages categories: add, edit, duplicate rejection, in-use rejection and delete', async () => {
    categories = [
      { id: 1, name: '订阅收入', sort_order: 0 },
      { id: 2, name: '服务器成本', sort_order: 1 },
      { id: 3, name: '临时分类', sort_order: 2 },
    ]
    entries = [
      {
        id: 1,
        category_id: 1,
        amount_cents: 12000,
        occurred_at: 1_700_000_000,
        note: '月度订阅',
        created_by: 1,
        created_at: 1_700_000_010,
        updated_at: 1_700_000_010,
      },
    ]
    renderPage()
    await screen.findByText('月度订阅')

    fireEvent.click(screen.getByRole('button', { name: page.manageCategories }))
    const drawer = await screen.findByRole('dialog')
    expect(within(drawer).getByText(categoryForm.title)).toBeTruthy()

    // Add a new category with sort order.
    fireEvent.change(within(drawer).getByLabelText(categoryForm.name), {
      target: { value: '渠道结算' },
    })
    fireEvent.change(within(drawer).getByLabelText(categoryForm.sortOrder), {
      target: { value: '5' },
    })
    fireEvent.click(within(drawer).getByRole('button', { name: categoryForm.add }))
    await waitFor(() =>
      expect(
        recorded.find(
          (request) =>
            request.method === 'POST' && request.url === '/api/site-ledger/categories',
        )?.body,
      ).toEqual({ name: '渠道结算', sort_order: 5 }),
    )
    expect(await screen.findByText(page.toast.categoryCreated)).toBeTruthy()
    expect(await within(drawer).findByText('渠道结算')).toBeTruthy()

    // Duplicate name is rejected and the mapped toast is shown.
    fireEvent.change(within(drawer).getByLabelText(categoryForm.name), {
      target: { value: '订阅收入' },
    })
    fireEvent.click(within(drawer).getByRole('button', { name: categoryForm.add }))
    expect(await screen.findByText(page.errors.nameTaken)).toBeTruthy()

    // Edit an existing category: PUT sends both name and sort order.
    fireEvent.click(within(drawer).getByRole('button', { name: categoryForm.editLabel('临时分类') }))
    expect(
      (within(drawer).getByLabelText(categoryForm.name) as HTMLInputElement).value,
    ).toBe('临时分类')
    fireEvent.change(within(drawer).getByLabelText(categoryForm.name), {
      target: { value: '临时科目' },
    })
    fireEvent.change(within(drawer).getByLabelText(categoryForm.sortOrder), {
      target: { value: '7' },
    })
    fireEvent.click(within(drawer).getByRole('button', { name: categoryForm.saveEdit }))
    await waitFor(() =>
      expect(recorded.find((request) => request.method === 'PUT')).toMatchObject({
        url: '/api/site-ledger/categories/3',
        body: { name: '临时科目', sort_order: 7 },
      }),
    )
    expect(await screen.findByText(page.toast.categoryUpdated)).toBeTruthy()
    expect(await within(drawer).findByText('临时科目')).toBeTruthy()

    // Deleting a category that entries reference is refused.
    fireEvent.click(
      within(drawer).getByRole('button', { name: categoryForm.deleteLabel('订阅收入') }),
    )
    expect(await screen.findByText('删除分类：订阅收入')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: page.categoryDeleteDialog.confirm }))
    expect(await screen.findByText(page.errors.categoryInUse)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: copy.common.cancel }))

    // Deleting an unreferenced category removes it from the list.
    fireEvent.click(
      within(drawer).getByRole('button', { name: categoryForm.deleteLabel('临时科目') }),
    )
    fireEvent.click(screen.getByRole('button', { name: page.categoryDeleteDialog.confirm }))
    await waitFor(() =>
      expect(
        recorded.find(
          (request) =>
            request.method === 'DELETE' &&
            request.url === '/api/site-ledger/categories/3',
        ),
      ).toMatchObject({
        url: '/api/site-ledger/categories/3',
      }),
    )
    expect(await screen.findByText(page.toast.categoryDeleted)).toBeTruthy()
    await waitFor(() => expect(within(drawer).queryByText('临时科目')).toBeNull())
    expect(within(drawer).getByText('订阅收入')).toBeTruthy()
  })

  it('shows the no-category guide with a disabled new-entry button and filtered empty state', async () => {
    renderPage()
    expect(await screen.findByText(page.noCategories.title)).toBeTruthy()
    for (const button of screen.getAllByRole('button', { name: page.newEntry })) {
      expect((button as HTMLButtonElement).disabled).toBe(true)
    }
    fireEvent.click(
      screen.getAllByRole('button', { name: page.noCategories.action })[0],
    )
    const drawer = await screen.findByRole('dialog')
    expect(within(drawer).getByText(categoryForm.title)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: copy.actions.close }))

    cleanup()
    seedLedger()
    renderPage()
    await screen.findByText('月度订阅')
    fireEvent.change(screen.getByLabelText(filters.keyword), {
      target: { value: '不存在' },
    })
    fireEvent.click(screen.getByRole('button', { name: filters.search }))
    expect(await screen.findByText(page.empty.filteredTitle)).toBeTruthy()
    fireEvent.click(screen.getAllByRole('button', { name: filters.reset })[0])
    expect(await screen.findByText('月度订阅')).toBeTruthy()
  })

  it('recovers from entry and summary load failures after retrying', async () => {
    seedLedger()
    loadEntriesError = 'Failed to load entries'
    renderPage()

    expect(await screen.findByText(copy.pages.adminCommon.loadError)).toBeTruthy()
    expect(screen.getByText(page.errors.loadFailed)).toBeTruthy()
    loadEntriesError = null
    fireEvent.click(screen.getByRole('button', { name: copy.pages.adminCommon.retry }))
    expect(await screen.findByText('月度订阅')).toBeTruthy()

    cleanup()
    recorded = []
    loadSummaryError = 'Failed to load summary'
    renderPage()
    await screen.findByText('月度订阅')
    expect(await screen.findByText(page.errors.loadFailed)).toBeTruthy()
    loadSummaryError = null
    fireEvent.click(screen.getByRole('button', { name: copy.pages.adminCommon.retry }))
    await waitFor(() =>
      expect(within(statSection(page.summary.income)).getByText('¥120.00')).toBeTruthy(),
    )
  })

  it('pages through entries while keeping the filtered summary total', async () => {
    categories = [{ id: 1, name: '订阅收入', sort_order: 0 }]
    entries = Array.from({ length: 25 }, (_, index) => ({
      id: index + 1,
      category_id: 1,
      amount_cents: 1000,
      occurred_at: 1_700_000_000 + index,
      note: `条目-${index + 1}`,
      created_by: 1,
      created_at: 1_700_000_000,
      updated_at: 1_700_000_000,
    }))
    renderPage()
    await screen.findByText('条目-25')

    fireEvent.click(screen.getByRole('button', { name: '下一页' }))
    expect(await screen.findByText('条目-1')).toBeTruthy()
    expect(screen.getByText('条目-5')).toBeTruthy()
    const request = lastEntriesRequest()
    expect(new URL(request!.url, 'http://localhost').searchParams.get('p')).toBe('2')
    expect(screen.getByText('第 2 / 2 页 · 共 25 条')).toBeTruthy()
    await waitFor(() =>
      expect(within(statSection(page.summary.count)).getByText('25')).toBeTruthy(),
    )
  })
})
