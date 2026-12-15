import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { ToastProvider } from '@/ui'

import { SellerRouteActions } from './SellerRouteActions'

interface PrefState {
  token_id: number
  strategy: 'balanced'
  model_scope: 'all'
  price_cap_milli: number
  prefer_seller_ids: number[]
  block_seller_ids: number[]
  only_seller_id: number
  allow_fallback: boolean
  rpm: number
  official_only: boolean
  models: never[]
}

function prefFixture(overrides: Partial<PrefState> = {}): PrefState {
  return {
    token_id: 10,
    strategy: 'balanced',
    model_scope: 'all',
    price_cap_milli: 0,
    prefer_seller_ids: [],
    block_seller_ids: [],
    only_seller_id: 0,
    allow_fallback: false,
    rpm: 0,
    official_only: false,
    models: [],
    ...overrides,
  }
}

let prefResponse: PrefState | null = prefFixture()
let savedBody: Record<string, unknown> | null = null

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  })
}

const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = String(input)
  const method = init?.method || 'GET'

  if (url.startsWith('/api/token/10') && method === 'GET') {
    return jsonResponse({ success: true, data: { id: 10, name: 'my-key' } })
  }
  if (url.startsWith('/api/marketplace/key/pref') && method === 'GET') {
    if (prefResponse === null) {
      return new Response(JSON.stringify({ success: false, message: 'not found' }), {
        status: 404,
        headers: { 'content-type': 'application/json' },
      })
    }
    return jsonResponse({ success: true, data: prefResponse })
  }
  if (url.startsWith('/api/marketplace/key/models')) {
    return jsonResponse({ success: true, data: { models: [] } })
  }
  if (url === '/api/marketplace/key/pref' && method === 'PUT') {
    savedBody = init?.body ? JSON.parse(String(init.body)) : null
    return jsonResponse({ success: true, data: prefResponse })
  }
  return jsonResponse({ success: true, data: null })
})

beforeEach(() => {
  prefResponse = prefFixture()
  savedBody = null
  fetchMock.mockClear()
  vi.stubGlobal('fetch', fetchMock)
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

function renderActions(tokenId = 10, sellerId = 42) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: 0 } },
  })
  return render(
    <QueryClientProvider client={queryClient}>
      <ToastProvider>
        <SellerRouteActions tokenId={tokenId} sellerId={sellerId} />
      </ToastProvider>
    </QueryClientProvider>,
  )
}

describe('SellerRouteActions', () => {
  it('blocks the seller, writing the full pref with mutual exclusion', async () => {
    prefResponse = prefFixture({ prefer_seller_ids: [42, 7] })
    renderActions()

    fireEvent.click(await screen.findByRole('button', { name: '拉黑此分享者' }))

    await waitFor(() => expect(savedBody).not.toBeNull())
    expect(savedBody?.token_id).toBe(10)
    expect(savedBody?.block_seller_ids).toEqual([42])
    // Mutual exclusion: the seller drops out of the prefer list, others stay.
    expect(savedBody?.prefer_seller_ids).toEqual([7])
  })

  it('prefers the seller and drops it from the block list', async () => {
    prefResponse = prefFixture({ block_seller_ids: [42, 9] })
    renderActions()

    fireEvent.click(await screen.findByRole('button', { name: '优选此分享者' }))

    await waitFor(() => expect(savedBody).not.toBeNull())
    expect(savedBody?.prefer_seller_ids).toEqual([42])
    expect(savedBody?.block_seller_ids).toEqual([9])
  })

  it('undoes an existing prefer with the toggle button', async () => {
    prefResponse = prefFixture({ prefer_seller_ids: [7, 42] })
    renderActions()

    expect(await screen.findByText('已优选')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '取消优选' }))

    await waitFor(() => expect(savedBody).not.toBeNull())
    expect(savedBody?.prefer_seller_ids).toEqual([7])
  })

  it('falls back to default routing values when the key never saved a pref', async () => {
    prefResponse = null
    renderActions()

    fireEvent.click(await screen.findByRole('button', { name: '拉黑此分享者' }))

    await waitFor(() => expect(savedBody).not.toBeNull())
    expect(savedBody?.block_seller_ids).toEqual([42])
    expect(savedBody?.strategy).toBe('balanced')
    expect(savedBody?.model_scope).toBe('all')
  })

  it('disables the controls with an explanation when the key uses 只用某一家', async () => {
    prefResponse = prefFixture({ only_seller_id: 42 })
    renderActions()

    expect(await screen.findByText(/只用某一家/)).toBeTruthy()
    expect(screen.queryByRole('button', { name: '拉黑此分享者' })).toBeNull()
    expect(screen.queryByRole('button', { name: '优选此分享者' })).toBeNull()
  })
})
