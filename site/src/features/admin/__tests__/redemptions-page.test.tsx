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

import { RedemptionsPage } from '../RedemptionsPage'
import type { Redemption } from '../redemptions-api'

vi.mock('@/lib/clipboard', () => ({ writeClipboard: vi.fn(async () => true) }))

const mockedWrite = vi.mocked(writeClipboard)
const page = copy.pages.adminRedemptions
const form = page.form
const common = copy.pages.adminCommon

const KEY_1 = 'ABCDEF1234567890abcdef1234567890'
const KEY_2 = 'ZZZZZZ1234567890abcdef1234567890'
const KEY_3 = 'EXPIRE1234567890abcdef1234567890'
const KEY_4 = 'DISABLE1234567890abcdef1234567890'

function makeRedemption(overrides: Partial<Redemption> = {}): Redemption {
  return {
    id: 1,
    user_id: 0,
    key: KEY_1,
    status: 1,
    name: '十月活动',
    quota: 10_000_000,
    created_time: 1_700_000_000,
    redeemed_time: 0,
    expired_time: 0,
    used_user_id: 0,
    ...overrides,
  }
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

interface RecordedCall {
  method: string
  url: string
  body: Record<string, unknown> | null
}

type CreateFailure =
  | { mode: 'partial'; keys: string[] }
  | { mode: 'error'; message: string }

let redemptions: Redemption[] = []
let calls: RecordedCall[] = []
let loadError: string | null = null
let toggleError: string | null = null
let createFailure: CreateFailure | null = null
let nextId = 100
let nextKey = 1

function isExpired(row: Redemption, now: number): boolean {
  return row.status === 1 && row.expired_time !== 0 && row.expired_time < now
}

const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = String(input)
  const method = (init?.method ?? 'GET').toUpperCase()
  const parsed = new URL(url, 'http://localhost')
  let body: Record<string, unknown> | null = null
  if (typeof init?.body === 'string') {
    try {
      body = JSON.parse(init.body) as Record<string, unknown>
    } catch {
      body = null
    }
  }
  calls.push({ method, url, body })

  if (method === 'GET' && parsed.pathname === '/api/status') {
    return jsonResponse({ success: true, data: { quota_per_unit: 1_000_000 } })
  }

  if (method === 'GET' && parsed.pathname === '/api/redemption/search') {
    if (loadError) return jsonResponse({ success: false, message: loadError }, 500)
    const keyword = parsed.searchParams.get('keyword') ?? ''
    const status = parsed.searchParams.get('status') ?? ''
    const pageNo = Number(parsed.searchParams.get('p') ?? '1')
    const pageSize = Number(parsed.searchParams.get('page_size') ?? '20')
    const now = Math.floor(Date.now() / 1000)
    let rows = [...redemptions].sort((a, b) => b.id - a.id)
    if (keyword) {
      const id = /^\d+$/.test(keyword) ? Number(keyword) : null
      rows = rows.filter(
        (row) => (id !== null && row.id === id) || row.name.startsWith(keyword),
      )
    }
    if (status === 'expired') rows = rows.filter((row) => isExpired(row, now))
    else if (status === '1') {
      rows = rows.filter(
        (row) => row.status === 1 && (row.expired_time === 0 || row.expired_time >= now),
      )
    } else if (status === '2') rows = rows.filter((row) => row.status === 2)
    else if (status === '3') rows = rows.filter((row) => row.status === 3)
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

  if (method === 'POST' && parsed.pathname === '/api/redemption/') {
    if (createFailure?.mode === 'error') {
      return jsonResponse({ success: false, message: createFailure.message }, 400)
    }
    const name = String(body?.name ?? '')
    const quota = Number(body?.quota ?? 0)
    const count = Number(body?.count ?? 1)
    const expiredTime = Number(body?.expired_time ?? 0)
    const keys =
      createFailure?.mode === 'partial'
        ? createFailure.keys
        : Array.from({ length: count }, () => `NEWKEY${String(nextKey++).padStart(2, '0')}`)
    for (const key of keys) {
      redemptions = [
        ...redemptions,
        makeRedemption({
          id: nextId++,
          name,
          key,
          quota,
          expired_time: expiredTime,
          created_time: 1_700_000_500,
        }),
      ]
    }
    if (createFailure?.mode === 'partial') {
      return jsonResponse(
        {
          success: false,
          message: 'Failed to create redemption code, please try again later',
          data: keys,
        },
        200,
      )
    }
    return jsonResponse({ success: true, data: keys })
  }

  if (method === 'PUT' && parsed.pathname === '/api/redemption/') {
    const id = Number(body?.id ?? 0)
    if (parsed.searchParams.get('status_only') === 'true') {
      if (toggleError) return jsonResponse({ success: false, message: toggleError }, 400)
      redemptions = redemptions.map((row) =>
        row.id === id ? { ...row, status: Number(body?.status ?? row.status) } : row,
      )
    } else {
      redemptions = redemptions.map((row) =>
        row.id === id
          ? {
              ...row,
              name: String(body?.name ?? row.name),
              quota: Number(body?.quota ?? row.quota),
              expired_time: Number(body?.expired_time ?? 0),
            }
          : row,
      )
    }
    return jsonResponse({ success: true, data: redemptions.find((row) => row.id === id) })
  }

  if (method === 'POST' && parsed.pathname === '/api/redemption/batch') {
    const ids = Array.isArray(body?.ids) ? (body.ids as number[]) : []
    const before = redemptions.length
    redemptions = redemptions.filter((row) => !ids.includes(row.id))
    return jsonResponse({ success: true, data: before - redemptions.length })
  }

  if (method === 'DELETE' && parsed.pathname === '/api/redemption/invalid') {
    const now = Math.floor(Date.now() / 1000)
    const before = redemptions.length
    redemptions = redemptions.filter(
      (row) => !(row.status === 2 || row.status === 3 || isExpired(row, now)),
    )
    return jsonResponse({ success: true, data: before - redemptions.length })
  }

  if (method === 'DELETE' && /^\/api\/redemption\/\d+$/.test(parsed.pathname)) {
    const id = Number(parsed.pathname.split('/').pop())
    redemptions = redemptions.filter((row) => row.id !== id)
    return jsonResponse({ success: true, data: null })
  }

  return jsonResponse({ success: false, message: 'not found' }, 404)
})

beforeEach(() => {
  redemptions = []
  calls = []
  loadError = null
  toggleError = null
  createFailure = null
  nextId = 100
  nextKey = 1
  fetchMock.mockClear()
  mockedWrite.mockClear()
  window.localStorage.clear()
  window.sessionStorage.clear()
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
        <RedemptionsPage />
      </ToastProvider>
    </QueryClientProvider>,
  )
}

function openCreateDrawer() {
  // The header always has 「生成兑换码」; the base empty state also offers it.
  fireEvent.click(screen.getAllByRole('button', { name: page.create })[0])
  return screen.findByRole('dialog')
}

function rowOf(target: string | HTMLElement): HTMLTableRowElement {
  const element = typeof target === 'string' ? screen.getByText(target) : target
  const row = element.closest('tr')
  expect(row).not.toBeNull()
  return row as HTMLTableRowElement
}

describe('ops redemptions page', () => {
  it('renders masked codes, quota in yuan, derived expiry, redemption info and actions', async () => {
    redemptions = [
      makeRedemption({ id: 1, name: '十月活动', key: KEY_1 }),
      makeRedemption({
        id: 2,
        name: '已兑换券',
        key: KEY_2,
        status: 3,
        quota: 5_000_000,
        used_user_id: 9,
        redeemed_time: 1_700_000_200,
        created_time: 1_700_000_100,
      }),
      makeRedemption({
        id: 3,
        name: '过期券',
        key: KEY_3,
        expired_time: 1_600_000_000,
      }),
      makeRedemption({ id: 4, name: '停用券', key: KEY_4, status: 2 }),
    ]
    renderPage()

    const row1 = rowOf(await screen.findByText('十月活动'))
    expect(within(row1).getByText('ABCDEF••••••••567890')).toBeTruthy()
    expect(within(row1).getByText('¥10.00')).toBeTruthy()
    expect(within(row1).getByText('未使用')).toBeTruthy()
    expect(within(row1).getByText('2023-11-15 06:13:20')).toBeTruthy()
    expect(within(row1).getByText('永不过期')).toBeTruthy()
    expect(within(row1).getByText('—')).toBeTruthy()
    expect(
      within(row1).getByRole('switch', { name: '启停兑换码：十月活动' }).getAttribute('aria-checked'),
    ).toBe('true')
    expect(within(row1).getByRole('button', { name: '编辑兑换码：十月活动' })).toBeTruthy()
    expect(within(row1).getByRole('button', { name: '删除兑换码：十月活动' })).toBeTruthy()

    // Full keys never appear as list text; the copy control still copies the real key.
    for (const key of [KEY_1, KEY_2, KEY_3, KEY_4]) {
      expect(screen.queryByText(key)).toBeNull()
    }
    fireEvent.click(within(row1).getByRole('button', { name: '复制兑换码：十月活动' }))
    await waitFor(() => expect(mockedWrite).toHaveBeenCalledWith(KEY_1))

    const row2 = rowOf('已兑换券')
    expect(within(row2).getByText('已使用')).toBeTruthy()
    expect(within(row2).getByText('¥5.00')).toBeTruthy()
    expect(within(row2).getByText('用户 #9')).toBeTruthy()
    expect(within(row2).getByText('2023-11-15 06:16:40')).toBeTruthy()
    expect(within(row2).queryByRole('switch')).toBeNull()
    expect(
      (within(row2).getByRole('button', { name: '编辑兑换码：已兑换券' }) as HTMLButtonElement)
        .disabled,
    ).toBe(true)

    const row3 = rowOf('过期券')
    expect(within(row3).getByText('已过期')).toBeTruthy()
    expect(
      within(row3).getByRole('switch', { name: '启停兑换码：过期券' }).getAttribute('aria-checked'),
    ).toBe('true')

    const row4 = rowOf('停用券')
    expect(within(row4).getByText('已禁用')).toBeTruthy()
    expect(
      within(row4).getByRole('switch', { name: '启停兑换码：停用券' }).getAttribute('aria-checked'),
    ).toBe('false')

    expect(screen.getByText('共 4 个兑换码')).toBeTruthy()
  })

  it('searches by keyword and status through the backend query and resets filters', async () => {
    redemptions = [
      makeRedemption({ id: 1, name: '活动甲' }),
      makeRedemption({ id: 2, name: '活动乙', status: 3, used_user_id: 8 }),
    ]
    renderPage()
    await screen.findByText('活动甲')

    fireEvent.change(screen.getByLabelText(page.search.aria), { target: { value: '活动乙' } })
    fireEvent.click(screen.getByRole('button', { name: page.search.submit }))
    expect(await screen.findByText('活动乙')).toBeTruthy()
    await waitFor(() => expect(screen.queryByText('活动甲')).toBeNull())

    fireEvent.click(screen.getByRole('radio', { name: page.filters.disabled }))
    expect(await screen.findByText(page.empty.filteredTitle)).toBeTruthy()
    expect(screen.getByText(page.empty.filteredReason)).toBeTruthy()
    const lastSearch = [...calls]
      .reverse()
      .find((call) => call.method === 'GET' && call.url.startsWith('/api/redemption/search'))
    expect(lastSearch?.url).toContain('keyword=')
    expect(lastSearch?.url).toContain('status=2')
    expect(lastSearch?.url).toContain('p=1')

    fireEvent.click(screen.getByRole('button', { name: page.filters.reset }))
    expect(await screen.findByText('活动甲')).toBeTruthy()
    expect(screen.getByText('活动乙')).toBeTruthy()
  })

  it('requests the next page and renders its rows', async () => {
    redemptions = Array.from({ length: 25 }, (_, index) =>
      makeRedemption({ id: index + 1, name: `兑换码 ${index + 1}`, key: `key-${index + 1}` }),
    )
    renderPage()
    await screen.findByText('兑换码 25')

    fireEvent.click(screen.getByRole('button', { name: '下一页' }))
    expect(await screen.findByText('兑换码 5')).toBeTruthy()
    expect(screen.getByText('第 2 / 2 页 · 共 25 条')).toBeTruthy()
    expect(
      calls.some(
        (call) =>
          call.method === 'GET' &&
          call.url.startsWith('/api/redemption/search') &&
          call.url.includes('p=2'),
      ),
    ).toBe(true)
  })

  it('generates codes, shows them only in the dialog, copies them and discards on close', async () => {
    const hrefBefore = window.location.href
    renderPage()
    await screen.findByText(page.empty.title)

    const drawer = await openCreateDrawer()
    fireEvent.change(within(drawer).getByLabelText(form.name), {
      target: { value: '双十一 10 元券' },
    })
    fireEvent.change(within(drawer).getByLabelText(form.quota), { target: { value: '10' } })
    fireEvent.change(within(drawer).getByLabelText(form.count), { target: { value: '2' } })
    fireEvent.change(within(drawer).getByLabelText(form.expiredAt), {
      target: { value: '2030-01-01T08:00:00' },
    })
    fireEvent.click(within(drawer).getByRole('button', { name: form.submit }))

    const createCall = await waitFor(() => {
      const found = calls.find(
        (call) => call.method === 'POST' && call.url === '/api/redemption/',
      )
      expect(found).toBeTruthy()
      return found
    })
    expect(createCall?.body).toEqual({
      name: '双十一 10 元券',
      quota: 10_000_000,
      count: 2,
      expired_time: 1_893_456_000,
    })

    expect(await screen.findByText('NEWKEY01')).toBeTruthy()
    const keysDialog = screen.getByRole('dialog')
    expect(within(keysDialog).getByText(page.generated.title(2))).toBeTruthy()
    expect(within(keysDialog).getByText(page.generated.hint)).toBeTruthy()
    expect(within(keysDialog).getByText('NEWKEY02')).toBeTruthy()
    expect(
      within(keysDialog).getByText(
        page.generated.meta('双十一 10 元券', '¥10.00'),
      ),
    ).toBeTruthy()
    expect(within(keysDialog).queryByLabelText(form.name)).toBeNull()

    fireEvent.click(
      within(keysDialog).getByRole('button', { name: page.generated.copyOneLabel(1) }),
    )
    await waitFor(() => expect(mockedWrite).toHaveBeenCalledWith('NEWKEY01'))
    mockedWrite.mockClear()
    fireEvent.click(within(keysDialog).getByRole('button', { name: page.generated.copyAll }))
    await waitFor(() => expect(mockedWrite).toHaveBeenCalledWith('NEWKEY01\nNEWKEY02'))

    // Keys stay in component state only: nothing in web storage or the URL.
    expect(window.localStorage.length).toBe(0)
    expect(window.sessionStorage.length).toBe(0)
    expect(window.location.href).toBe(hrefBefore)

    fireEvent.click(within(keysDialog).getByRole('button', { name: page.generated.close }))
    await waitFor(() => expect(screen.queryByText('NEWKEY01')).toBeNull())
    expect(screen.queryByRole('dialog')).toBeNull()
    await waitFor(() => expect(screen.getAllByText('双十一 10 元券').length).toBe(2))
  })

  it('keeps partially created keys when generation fails mid-way', async () => {
    createFailure = { mode: 'partial', keys: ['PARTIALKEY01', 'PARTIALKEY02'] }
    renderPage()
    await screen.findByText(page.empty.title)

    const drawer = await openCreateDrawer()
    fireEvent.change(within(drawer).getByLabelText(form.name), {
      target: { value: '部分失败券' },
    })
    fireEvent.change(within(drawer).getByLabelText(form.quota), { target: { value: '5' } })
    fireEvent.change(within(drawer).getByLabelText(form.count), { target: { value: '3' } })
    fireEvent.click(within(drawer).getByRole('button', { name: form.submit }))

    expect(await screen.findByText('PARTIALKEY01')).toBeTruthy()
    const keysDialog = screen.getByRole('dialog')
    expect(within(keysDialog).getByText(page.generated.partialTitle(2))).toBeTruthy()
    expect(within(keysDialog).getByText(page.generated.partialNotice)).toBeTruthy()
    expect(within(keysDialog).getByText(page.generated.partialHint)).toBeTruthy()
    expect(within(keysDialog).queryByLabelText(form.name)).toBeNull()
    expect(await screen.findByText(page.errors.createFailed)).toBeTruthy()
    expect(screen.queryByText('PARTIALKEY03')).toBeNull()
  })

  it('shows the compliance-confirmation failure in Chinese and keeps the form open', async () => {
    createFailure = {
      mode: 'error',
      message:
        'Payment, redemption, subscription, and invitation reward features are disabled. The administrator must confirm compliance terms before enabling them.',
    }
    renderPage()
    await screen.findByText(page.empty.title)

    const drawer = await openCreateDrawer()
    fireEvent.change(within(drawer).getByLabelText(form.name), {
      target: { value: '合规测试券' },
    })
    fireEvent.change(within(drawer).getByLabelText(form.quota), { target: { value: '10' } })
    fireEvent.click(within(drawer).getByRole('button', { name: form.submit }))

    expect(await screen.findByText(common.errors.complianceDisabled)).toBeTruthy()
    expect(screen.queryByText(/NEWKEY/)).toBeNull()
    const openDialog = screen.getByRole('dialog')
    expect(within(openDialog).getByLabelText(form.name)).toBeTruthy()
    expect(redemptions).toHaveLength(0)
  })

  it('validates name, quota, count and expiry before submitting', async () => {
    renderPage()
    await screen.findByText(page.empty.title)
    const drawer = await openCreateDrawer()

    fireEvent.click(within(drawer).getByRole('button', { name: form.submit }))
    expect(await within(drawer).findByText(page.validation.nameRequired)).toBeTruthy()
    expect(within(drawer).getByText(page.validation.quotaFormat)).toBeTruthy()
    expect(calls.some((call) => call.method === 'POST')).toBe(false)

    fireEvent.change(within(drawer).getByLabelText(form.name), {
      target: { value: '123456789012345678901' },
    })
    fireEvent.change(within(drawer).getByLabelText(form.quota), { target: { value: '0' } })
    fireEvent.change(within(drawer).getByLabelText(form.count), { target: { value: '101' } })
    fireEvent.change(within(drawer).getByLabelText(form.expiredAt), {
      target: { value: '2020-01-01T00:00:00' },
    })
    fireEvent.click(within(drawer).getByRole('button', { name: form.submit }))

    expect(await within(drawer).findByText(page.validation.nameLength)).toBeTruthy()
    expect(within(drawer).getByText(page.validation.quotaPositive)).toBeTruthy()
    expect(within(drawer).getByText(page.validation.countInvalid)).toBeTruthy()
    expect(within(drawer).getByText(page.validation.expiredPast)).toBeTruthy()
    expect(calls.some((call) => call.method === 'POST')).toBe(false)
  })

  it('edits name, quota and expiry through a full update and refreshes the row', async () => {
    redemptions = [makeRedemption({ id: 1, name: '十月活动', quota: 10_000_000 })]
    renderPage()
    await screen.findByText('十月活动')

    fireEvent.click(screen.getByRole('button', { name: '编辑兑换码：十月活动' }))
    const drawer = await screen.findByRole('dialog')
    expect((within(drawer).getByLabelText(form.name) as HTMLInputElement).value).toBe('十月活动')
    expect((within(drawer).getByLabelText(form.quota) as HTMLInputElement).value).toBe('10')
    expect((within(drawer).getByLabelText(form.expiredAt) as HTMLInputElement).value).toBe('')
    expect(within(drawer).getByText(form.editHint)).toBeTruthy()

    fireEvent.change(within(drawer).getByLabelText(form.name), {
      target: { value: '十一月活动' },
    })
    fireEvent.change(within(drawer).getByLabelText(form.quota), { target: { value: '20.5' } })
    fireEvent.change(within(drawer).getByLabelText(form.expiredAt), {
      target: { value: '2030-01-01T08:00:00' },
    })
    fireEvent.click(within(drawer).getByRole('button', { name: form.save }))

    const updateCall = await waitFor(() => {
      const found = calls.find(
        (call) => call.method === 'PUT' && call.url === '/api/redemption/',
      )
      expect(found).toBeTruthy()
      return found
    })
    expect(updateCall?.body).toEqual({
      id: 1,
      name: '十一月活动',
      quota: 20_500_000,
      expired_time: 1_893_456_000,
    })
    expect(await screen.findByText(page.toast.updated)).toBeTruthy()
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    const row = rowOf(await screen.findByText('十一月活动'))
    expect(within(row).getByText('¥20.50')).toBeTruthy()
    expect(within(row).getByText('2030-01-01 08:00:00')).toBeTruthy()
  })

  it('toggles status through status_only and surfaces the mapped failure without flipping the row', async () => {
    redemptions = [makeRedemption({ id: 1, name: '十月活动', status: 1 })]
    renderPage()
    await screen.findByText('十月活动')

    const toggleName = '启停兑换码：十月活动'
    fireEvent.click(screen.getByRole('switch', { name: toggleName }))
    const toggleCall = await waitFor(() => {
      const found = calls.find(
        (call) => call.method === 'PUT' && call.url.includes('status_only=true'),
      )
      expect(found).toBeTruthy()
      return found
    })
    expect(toggleCall?.url).toBe('/api/redemption/?status_only=true')
    expect(toggleCall?.body).toEqual({ id: 1, status: 2 })
    expect(await screen.findByText(page.toggle.disabled)).toBeTruthy()
    await waitFor(() =>
      expect(screen.getByRole('switch', { name: toggleName }).getAttribute('aria-checked')).toBe(
        'false',
      ),
    )

    toggleError = 'Used redemption code cannot be modified or re-enabled'
    fireEvent.click(screen.getByRole('switch', { name: toggleName }))
    expect(await screen.findByText(page.errors.usedImmutable)).toBeTruthy()
    expect(screen.getByRole('switch', { name: toggleName }).getAttribute('aria-checked')).toBe(
      'false',
    )
  })

  it('deletes a single code from the confirm dialog and removes it from the list', async () => {
    redemptions = [
      makeRedemption({ id: 1, name: '十月活动' }),
      makeRedemption({ id: 2, name: '保留券', key: KEY_2 }),
    ]
    renderPage()
    await screen.findByText('十月活动')

    fireEvent.click(screen.getByRole('button', { name: '删除兑换码：十月活动' }))
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByText(page.deleteDialog.title('十月活动'))).toBeTruthy()
    fireEvent.click(within(dialog).getByRole('button', { name: page.deleteDialog.confirm }))

    await waitFor(() =>
      expect(
        calls.some((call) => call.method === 'DELETE' && call.url === '/api/redemption/1'),
      ).toBe(true),
    )
    expect(await screen.findByText(page.toast.deleted)).toBeTruthy()
    await waitFor(() => expect(screen.queryByText('十月活动')).toBeNull())
    expect(screen.getByText('保留券')).toBeTruthy()
  })

  it('batch deletes selected codes and clears the selection', async () => {
    redemptions = [
      makeRedemption({ id: 1, name: '券 A', key: KEY_1 }),
      makeRedemption({ id: 2, name: '券 B', key: KEY_2 }),
      makeRedemption({ id: 3, name: '券 C', key: KEY_3 }),
    ]
    renderPage()
    await screen.findByText('券 A')

    fireEvent.click(screen.getByRole('checkbox', { name: '选择兑换码：券 A' }))
    fireEvent.click(screen.getByRole('checkbox', { name: '选择兑换码：券 B' }))
    expect(screen.getByText(page.batch.selected(2))).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: page.batch.deleteSelected }))
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByText(page.batch.deleteTitle(2))).toBeTruthy()
    fireEvent.click(within(dialog).getByRole('button', { name: page.batch.deleteConfirm }))

    const batchCall = await waitFor(() => {
      const found = calls.find(
        (call) => call.method === 'POST' && call.url === '/api/redemption/batch',
      )
      expect(found).toBeTruthy()
      return found
    })
    expect((batchCall?.body?.ids as number[]).slice().sort()).toEqual([1, 2])
    expect(await screen.findByText(page.batch.deleted(2))).toBeTruthy()
    await waitFor(() => expect(screen.queryByText('券 A')).toBeNull())
    expect(screen.queryByText('券 B')).toBeNull()
    expect(screen.getByText('券 C')).toBeTruthy()
    expect(screen.getByText(page.batch.hint)).toBeTruthy()
  })

  it('cleans invalid codes from the header action and reports the removed count', async () => {
    redemptions = [
      makeRedemption({ id: 1, name: '未使用券', key: KEY_1 }),
      makeRedemption({ id: 2, name: '已禁用券', key: KEY_2, status: 2 }),
      makeRedemption({ id: 3, name: '已使用券', key: KEY_3, status: 3, used_user_id: 8 }),
      makeRedemption({ id: 4, name: '过期券', key: KEY_4, expired_time: 1_600_000_000 }),
    ]
    renderPage()
    await screen.findByText('未使用券')

    fireEvent.click(screen.getByRole('button', { name: page.cleanup }))
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByText(page.cleanupDialog.title)).toBeTruthy()
    fireEvent.click(within(dialog).getByRole('button', { name: page.cleanupDialog.confirm }))

    await waitFor(() =>
      expect(
        calls.some(
          (call) => call.method === 'DELETE' && call.url === '/api/redemption/invalid',
        ),
      ).toBe(true),
    )
    expect(await screen.findByText(page.toast.cleaned(3))).toBeTruthy()
    await waitFor(() => expect(screen.queryByText('已禁用券')).toBeNull())
    expect(screen.queryByText('已使用券')).toBeNull()
    expect(screen.queryByText('过期券')).toBeNull()
    expect(screen.getByText('未使用券')).toBeTruthy()
  })

  it('shows the load error, retries, and distinguishes base and filtered empty states', async () => {
    loadError = 'load failed'
    renderPage()
    expect(await screen.findByText(common.loadError)).toBeTruthy()
    expect(screen.getByText(common.errors.generic)).toBeTruthy()

    loadError = null
    redemptions = [makeRedemption({ id: 1, name: '恢复券' })]
    fireEvent.click(screen.getByRole('button', { name: common.retry }))
    expect(await screen.findByText('恢复券')).toBeTruthy()

    cleanup()
    redemptions = []
    renderPage()
    expect(await screen.findByText(page.empty.title)).toBeTruthy()
    expect(screen.getByText(page.empty.reason)).toBeTruthy()

    cleanup()
    redemptions = [makeRedemption({ id: 1, name: '券' })]
    renderPage()
    await screen.findByText('券')
    fireEvent.click(screen.getByRole('radio', { name: page.filters.used }))
    expect(await screen.findByText(page.empty.filteredTitle)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: page.filters.reset }))
    expect(await screen.findByText('券')).toBeTruthy()
  })
})
