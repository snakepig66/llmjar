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

import { CallerBlocksPanel } from '../CallerBlocksPanel'

const page = copy.pages.sellerListingEdit.blocks

interface BlockFixture {
  id: number
  listing_id: number
  buyer_code: string
  note: string
  created_at: string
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

let blocks: BlockFixture[] = []
let recorded: RecordedRequest[] = []
let loadFails = false
let postError: string | null = null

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

  if (url === '/api/marketplace/seller/listings/7/caller-blocks' && method === 'GET') {
    if (loadFails) return jsonResponse({ success: false, message: 'load failed' }, 500)
    return jsonResponse({ success: true, data: { blocks } })
  }
  if (url === '/api/marketplace/seller/listings/7/caller-blocks' && method === 'POST') {
    if (postError) return jsonResponse({ success: false, message: postError }, 400)
    const created: BlockFixture = {
      id: 99,
      listing_id: 7,
      buyer_code: String(body?.buyer_code ?? ''),
      note: String(body?.note ?? ''),
      created_at: '2026-10-25T02:00:00Z',
    }
    blocks = [created, ...blocks]
    return jsonResponse({ success: true, data: created })
  }
  if (
    url.startsWith('/api/marketplace/seller/listings/7/caller-blocks/') &&
    method === 'DELETE'
  ) {
    const code = url.split('/').at(-1) ?? ''
    blocks = blocks.filter((block) => block.buyer_code !== code)
    return jsonResponse({ success: true, data: { removed: true, buyer_code: code } })
  }
  return jsonResponse({ success: false, message: 'not found' }, 404)
})

function requestsTo(method: string): RecordedRequest[] {
  return recorded.filter((request) => request.method === method)
}

function renderPanel() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: 0 } },
  })
  return render(
    <QueryClientProvider client={queryClient}>
      <ToastProvider>
        <CallerBlocksPanel listingId={7} />
      </ToastProvider>
    </QueryClientProvider>,
  )
}

beforeEach(() => {
  blocks = []
  recorded = []
  loadFails = false
  postError = null
  fetchMock.mockClear()
  vi.stubGlobal('fetch', fetchMock)
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('CallerBlocksPanel', () => {
  it('renders the existing blocks with buyer code, note and blocked time', async () => {
    blocks = [
      {
        id: 1,
        listing_id: 7,
        buyer_code: '7f3a9c21',
        note: '恶意重试',
        created_at: '2026-10-24T02:00:00Z',
      },
    ]
    renderPanel()

    expect(await screen.findByText('7f3a9c21')).toBeTruthy()
    expect(screen.getByText('恶意重试')).toBeTruthy()
    expect(screen.getByText('2026-10-24 10:00:00')).toBeTruthy()
  })

  it('shows the empty state when the listing has no blocked buyers', async () => {
    renderPanel()

    expect(await screen.findByText(page.list.emptyTitle)).toBeTruthy()
    expect(screen.getByText(page.list.emptyReason)).toBeTruthy()
  })

  it('reports a load failure and recovers on retry', async () => {
    loadFails = true
    renderPanel()

    expect(await screen.findByText(page.list.loadError)).toBeTruthy()
    loadFails = false
    fireEvent.click(screen.getByRole('button', { name: page.list.retry }))

    expect(await screen.findByText(page.list.emptyTitle)).toBeTruthy()
  })

  it('rejects a malformed buyer code and an oversized note without posting', async () => {
    renderPanel()
    await screen.findByText(page.list.emptyTitle)

    fireEvent.change(screen.getByLabelText(page.form.code), { target: { value: 'xyz' } })
    fireEvent.change(screen.getByLabelText(page.form.note), {
      target: { value: 'a'.repeat(256) },
    })
    fireEvent.click(screen.getByRole('button', { name: page.form.submit }))

    expect(await screen.findByText(page.form.codeInvalid)).toBeTruthy()
    expect(screen.getByText(page.form.noteTooLong)).toBeTruthy()
    expect(requestsTo('POST')).toHaveLength(0)
  })

  it('posts the trimmed lower-case code and note, then clears the form and refreshes', async () => {
    renderPanel()
    await screen.findByText(page.list.emptyTitle)

    const codeInput = screen.getByLabelText(page.form.code) as HTMLInputElement
    const noteInput = screen.getByLabelText(page.form.note) as HTMLInputElement
    fireEvent.change(codeInput, { target: { value: '  7F3A9C21  ' } })
    fireEvent.change(noteInput, { target: { value: '  恶意重试  ' } })
    fireEvent.click(screen.getByRole('button', { name: page.form.submit }))

    await waitFor(() =>
      expect(requestsTo('POST')[0]?.body).toEqual({
        buyer_code: '7f3a9c21',
        note: '恶意重试',
      }),
    )
    await waitFor(() => expect(screen.getByText('7f3a9c21')).toBeTruthy())
    expect(codeInput.value).toBe('')
    expect(noteInput.value).toBe('')
    expect(screen.getByText(page.form.success)).toBeTruthy()
  })

  it('shows a translated error and keeps the form when adding fails', async () => {
    postError = 'note is too long'
    renderPanel()
    await screen.findByText(page.list.emptyTitle)

    fireEvent.change(screen.getByLabelText(page.form.code), { target: { value: '7f3a9c21' } })
    fireEvent.click(screen.getByRole('button', { name: page.form.submit }))

    expect(await screen.findByText(copy.pages.sellerCommon.errors.callerBlockNoteTooLong)).toBeTruthy()
    expect((screen.getByLabelText(page.form.code) as HTMLInputElement).value).toBe('7f3a9c21')
  })

  it('asks for confirmation before removing a block and deletes only after confirm', async () => {
    blocks = [
      {
        id: 1,
        listing_id: 7,
        buyer_code: '7f3a9c21',
        note: '',
        created_at: '2026-10-24T02:00:00Z',
      },
    ]
    renderPanel()

    const removeButton = await screen.findByRole('button', {
      name: page.list.removeLabel('7f3a9c21'),
    })
    fireEvent.click(removeButton)

    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByText(page.confirm.title('7f3a9c21'))).toBeTruthy()
    expect(requestsTo('DELETE')).toHaveLength(0)

    fireEvent.click(within(dialog).getByRole('button', { name: page.confirm.confirm }))

    await waitFor(() =>
      expect(requestsTo('DELETE')[0]?.url).toBe(
        '/api/marketplace/seller/listings/7/caller-blocks/7f3a9c21',
      ),
    )
    expect(await screen.findByText(page.list.emptyTitle)).toBeTruthy()
  })
})
