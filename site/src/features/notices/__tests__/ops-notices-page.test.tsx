import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { copy } from '@/copy'
import { formatDateTime } from '@/lib/time'
import { ToastProvider } from '@/ui'

import { OpsNoticesPage } from '../OpsNoticesPage'

const page = copy.pages.adminNotices
const form = page.form
const at = (iso: string) => Math.floor(Date.parse(iso) / 1000)

interface NoticeFixture {
  id: number
  content: string
  is_pinned: boolean
  updated_at: number
}

function makeNotice(overrides: Partial<NoticeFixture> = {}): NoticeFixture {
  return {
    id: 1,
    content: '既有公告',
    is_pinned: false,
    updated_at: at('2026-12-10T08:00:00Z'),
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
  url: string
  body: Record<string, unknown> | null
}

let notices: NoticeFixture[] = []
let recorded: RecordedRequest[] = []
let failLoad = false
let failSave: string | null = null
let failPin = false
let failDelete = false
let nextId = 100

const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = String(input)
  const method = init?.method ?? 'GET'
  let body: Record<string, unknown> | null = null
  if (init?.body) {
    try {
      body = JSON.parse(String(init.body)) as Record<string, unknown>
    } catch {
      body = null
    }
  }
  recorded.push({ method, url, body })

  if (url === '/api/option/system-notices' && method === 'GET') {
    if (failLoad) return jsonResponse({ success: false, message: 'load failed' }, 500)
    return jsonResponse({ success: true, data: notices })
  }

  if (url === '/api/option/system-notices' && method === 'POST') {
    if (failSave) return jsonResponse({ success: false, message: failSave }, 400)
    const created: NoticeFixture = {
      ...makeNotice(),
      id: nextId++,
      content: String(body?.content ?? ''),
      is_pinned: Boolean(body?.is_pinned),
      updated_at: at('2026-12-19T08:00:00Z'),
    }
    notices = [created, ...notices]
    return jsonResponse({ success: true, data: created })
  }

  const pinnedMatch = url.match(/^\/api\/option\/system-notices\/(\d+)\/pinned$/)
  if (pinnedMatch && method === 'PATCH') {
    if (failPin) return jsonResponse({ success: false, message: 'pin failed' }, 500)
    const id = Number(pinnedMatch[1])
    const existing = notices.find((notice) => notice.id === id)
    if (!existing) return jsonResponse({ success: false, message: 'Notice not found' }, 404)
    notices = notices.map((notice) =>
      notice.id === id ? { ...notice, is_pinned: Boolean(body?.is_pinned) } : notice,
    )
    return jsonResponse({ success: true, data: null })
  }

  const idMatch = url.match(/^\/api\/option\/system-notices\/(\d+)$/)
  if (idMatch && method === 'DELETE') {
    if (failDelete) return jsonResponse({ success: false, message: 'Notice not found' }, 404)
    const id = Number(idMatch[1])
    notices = notices.filter((notice) => notice.id !== id)
    return jsonResponse({ success: true, data: null })
  }
  if (idMatch && method === 'PUT') {
    if (failSave) return jsonResponse({ success: false, message: failSave }, 400)
    const id = Number(idMatch[1])
    const existing = notices.find((notice) => notice.id === id)
    if (!existing) return jsonResponse({ success: false, message: 'System notice not found' }, 404)
    const updated: NoticeFixture = {
      ...existing,
      content: String(body?.content ?? ''),
      is_pinned: Boolean(body?.is_pinned),
      updated_at: at('2026-12-19T09:00:00Z'),
    }
    notices = notices.map((notice) => (notice.id === id ? updated : notice))
    return jsonResponse({ success: true, data: updated })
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
        <OpsNoticesPage />
      </ToastProvider>
    </QueryClientProvider>,
  )
}

async function openCreateDrawer() {
  const buttons = await screen.findAllByRole('button', { name: page.newNotice })
  fireEvent.click(buttons[0])
  return screen.findByRole('dialog')
}

async function openEditDrawer(summary: string) {
  fireEvent.click(await screen.findByRole('button', { name: page.editLabel(summary) }))
  return screen.findByRole('dialog')
}

function changeContent(dialog: HTMLElement, value: string) {
  fireEvent.change(within(dialog).getByLabelText(form.content), { target: { value } })
}

function bodyRows(): HTMLElement[] {
  return screen.getAllByRole('row').slice(1)
}

beforeEach(() => {
  notices = []
  recorded = []
  failLoad = false
  failSave = null
  failPin = false
  failDelete = false
  nextId = 100
  fetchMock.mockClear()
  vi.stubGlobal('fetch', fetchMock)
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('ops system notices page', () => {
  it('lists pinned notices first and shows pinned tag, update time and pin switch state', async () => {
    notices = [
      makeNotice({
        id: 1,
        content: '普通公告',
        is_pinned: false,
        updated_at: at('2026-12-01T00:00:00Z'),
      }),
      makeNotice({
        id: 2,
        content: '置顶公告',
        is_pinned: true,
        updated_at: at('2026-11-01T00:00:00Z'),
      }),
    ]
    renderPage()

    expect(await screen.findByText('置顶公告')).toBeTruthy()
    const rows = bodyRows()
    expect(rows).toHaveLength(2)
    expect(rows[0].textContent).toContain('置顶公告')
    expect(rows[0].textContent).toContain(page.pinnedTag)
    expect(rows[1].textContent).toContain('普通公告')
    expect(rows[1].textContent).not.toContain(page.pinnedTag)
    expect(
      within(rows[0]).getByText(formatDateTime(at('2026-11-01T00:00:00Z'))),
    ).toBeTruthy()
    expect(
      within(rows[0])
        .getByRole('switch', { name: page.pinToggleLabel('置顶公告') })
        .getAttribute('aria-checked'),
    ).toBe('true')
    expect(
      within(rows[1])
        .getByRole('switch', { name: page.pinToggleLabel('普通公告') })
        .getAttribute('aria-checked'),
    ).toBe('false')
    expect(screen.getByText(page.count(2))).toBeTruthy()
  })

  it('shows the empty state with a create shortcut when no notice exists', async () => {
    renderPage()

    expect(await screen.findByText(page.emptyTitle)).toBeTruthy()
    expect(screen.getByText(page.emptyReason)).toBeTruthy()
    expect(screen.getAllByRole('button', { name: page.newNotice }).length).toBeGreaterThan(0)
  })

  it('shows a load error and recovers after retrying', async () => {
    failLoad = true
    notices = [makeNotice()]
    renderPage()

    expect(await screen.findByText(copy.pages.adminCommon.loadError)).toBeTruthy()
    failLoad = false
    fireEvent.click(screen.getByRole('button', { name: copy.pages.adminCommon.retry }))

    expect(await screen.findByText('既有公告')).toBeTruthy()
  })

  it('toggles pin with PATCH { is_pinned } and refreshes the list', async () => {
    notices = [makeNotice({ id: 1, content: '可置顶公告', is_pinned: false })]
    renderPage()

    const toggle = await screen.findByRole('switch', {
      name: page.pinToggleLabel('可置顶公告'),
    })
    fireEvent.click(toggle)

    await waitFor(() =>
      expect(recorded.find((request) => request.method === 'PATCH')).toMatchObject({
        url: '/api/option/system-notices/1/pinned',
        body: { is_pinned: true },
      }),
    )
    await waitFor(() => expect(screen.getByText(page.toast.pinned)).toBeTruthy())
    await waitFor(() => {
      const row = bodyRows().find((item) => item.textContent?.includes('可置顶公告'))
      expect(row).toBeTruthy()
      expect(within(row as HTMLElement).getByText(page.pinnedTag)).toBeTruthy()
    })
    expect(
      screen
        .getByRole('switch', { name: page.pinToggleLabel('可置顶公告') })
        .getAttribute('aria-checked'),
    ).toBe('true')
  })

  it('keeps the pin switch unchanged and toasts a translated failure when toggling fails', async () => {
    failPin = true
    notices = [makeNotice({ id: 1, content: '失败置顶' })]
    renderPage()

    fireEvent.click(
      await screen.findByRole('switch', { name: page.pinToggleLabel('失败置顶') }),
    )

    await waitFor(() =>
      expect(screen.getByText(copy.pages.adminCommon.errors.generic)).toBeTruthy(),
    )
    expect(
      screen
        .getByRole('switch', { name: page.pinToggleLabel('失败置顶') })
        .getAttribute('aria-checked'),
    ).toBe('false')
  })

  it('validates required and too-long content before posting a trimmed new notice', async () => {
    renderPage()
    const dialog = await openCreateDrawer()
    expect(within(dialog).getByText(form.createTitle)).toBeTruthy()

    fireEvent.click(within(dialog).getByRole('button', { name: form.submit }))
    expect(await within(dialog).findByText(page.validation.contentRequired)).toBeTruthy()
    expect(recorded.filter((request) => request.method === 'POST')).toHaveLength(0)

    changeContent(dialog, 'x'.repeat(5001))
    fireEvent.click(within(dialog).getByRole('button', { name: form.submit }))
    expect(await within(dialog).findByText(page.validation.contentTooLong)).toBeTruthy()
    expect(recorded.filter((request) => request.method === 'POST')).toHaveLength(0)

    changeContent(dialog, '  新公告内容  ')
    fireEvent.click(within(dialog).getByRole('switch', { name: form.pinned }))
    fireEvent.click(within(dialog).getByRole('button', { name: form.submit }))

    await waitFor(() =>
      expect(recorded.find((request) => request.method === 'POST')?.body).toEqual({
        content: '新公告内容',
        is_pinned: true,
      }),
    )
    await waitFor(() => expect(screen.getByText(page.toast.created)).toBeTruthy())
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(await screen.findByText('新公告内容')).toBeTruthy()
  })

  it('keeps the drawer open and toasts the translated reason when saving fails', async () => {
    failSave = 'Notice content must not exceed 5000 characters'
    renderPage()
    const dialog = await openCreateDrawer()

    changeContent(dialog, '保存失败的公告')
    fireEvent.click(within(dialog).getByRole('button', { name: form.submit }))

    expect(await screen.findByText(page.errors.contentTooLong)).toBeTruthy()
    expect(screen.getByRole('dialog')).toBeTruthy()
    expect(screen.queryByText(page.toast.created)).toBeNull()
  })

  it('prefills the edit drawer, saves only when dirty and PUTs content with pin state', async () => {
    notices = [makeNotice({ id: 1, content: '待编辑公告', is_pinned: true })]
    renderPage()
    const dialog = await openEditDrawer('待编辑公告')
    expect(within(dialog).getByText(form.editTitle('待编辑公告'))).toBeTruthy()

    const content = within(dialog).getByLabelText(form.content) as HTMLTextAreaElement
    expect(content.value).toBe('待编辑公告')
    expect(
      within(dialog).getByRole('switch', { name: form.pinned }).getAttribute('aria-checked'),
    ).toBe('true')

    const saveButton = within(dialog).getByRole('button', {
      name: form.submit,
    }) as HTMLButtonElement
    expect(saveButton.disabled).toBe(true)

    changeContent(dialog, '更新后的公告')
    fireEvent.click(within(dialog).getByRole('switch', { name: form.pinned }))
    await waitFor(() => expect(saveButton.disabled).toBe(false))
    fireEvent.click(saveButton)

    await waitFor(() =>
      expect(recorded.find((request) => request.method === 'PUT')).toMatchObject({
        url: '/api/option/system-notices/1',
        body: { content: '更新后的公告', is_pinned: false },
      }),
    )
    await waitFor(() => expect(screen.getByText(page.toast.updated)).toBeTruthy())
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(await screen.findByText('更新后的公告')).toBeTruthy()
  })

  it('deletes a notice after confirming and refreshes the list', async () => {
    notices = [makeNotice({ id: 7, content: '删除我' })]
    renderPage()

    fireEvent.click(
      await screen.findByRole('button', { name: page.deleteLabel('删除我') }),
    )
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByText(page.deleteDialog.title('删除我'))).toBeTruthy()
    fireEvent.click(within(dialog).getByRole('button', { name: page.deleteDialog.confirm }))

    await waitFor(() =>
      expect(recorded.find((request) => request.method === 'DELETE')).toMatchObject({
        url: '/api/option/system-notices/7',
      }),
    )
    await waitFor(() => expect(screen.getByText(page.toast.deleted)).toBeTruthy())
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(await screen.findByText(page.emptyTitle)).toBeTruthy()
  })

  it('keeps the delete dialog open and toasts the translated reason when deletion fails', async () => {
    failDelete = true
    notices = [makeNotice({ id: 7, content: '删不掉' })]
    renderPage()

    fireEvent.click(
      await screen.findByRole('button', { name: page.deleteLabel('删不掉') }),
    )
    const dialog = await screen.findByRole('dialog')
    fireEvent.click(within(dialog).getByRole('button', { name: page.deleteDialog.confirm }))

    expect(await screen.findByText(page.errors.notFound)).toBeTruthy()
    expect(screen.getByRole('dialog')).toBeTruthy()
    expect(screen.getByText('删不掉')).toBeTruthy()
  })
})
