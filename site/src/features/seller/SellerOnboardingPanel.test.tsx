import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import {
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
} from '@tanstack/react-router'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { ToastProvider } from '@/ui'

import { SellerOnboardingPanel } from './SellerOnboardingPanel'

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  })
}

function sellerMe(progress: Record<string, unknown>, status = 'active') {
  return {
    user_id: 1,
    seller: {
      exists: true,
      status,
      progress: {
        agreement_signed: false,
        real_name_verified: false,
        payout_account_bound: false,
        next_step: 'agreement',
        agreement_version: 'v1',
        ...progress,
      },
    },
  }
}

let meBody = sellerMe({})

const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
  const url = String(input)
  if (url === '/api/marketplace/me') {
    return jsonResponse({ success: true, data: meBody })
  }
  return jsonResponse({ success: false, message: 'not found' })
})

beforeEach(() => {
  fetchMock.mockClear()
  vi.stubGlobal('fetch', fetchMock)
  meBody = sellerMe({})
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

function renderPanel() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: 0 } },
  })
  const rootRoute = createRootRoute()
  const panelRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/console/listings',
    component: SellerOnboardingPanel,
  })
  const dummy = ['/agreement', '/privacy'].map((path) =>
    createRoute({ getParentRoute: () => rootRoute, path, component: () => null }),
  )
  const router = createRouter({
    routeTree: rootRoute.addChildren([panelRoute, ...dummy]),
    history: createMemoryHistory({ initialEntries: ['/console/listings'] }),
  })
  return render(
    <QueryClientProvider client={queryClient}>
      <ToastProvider>
        <RouterProvider router={router} />
      </ToastProvider>
    </QueryClientProvider>,
  )
}

describe('share onboarding panel', () => {
  it('shows the agreement while the account has not signed it', async () => {
    renderPanel()
    await screen.findByText('分享者协议')
    expect(screen.getByText('签署协议并开通')).toBeTruthy()
  })

  it('renders nothing once the agreement is signed, leaving the channel list to the page', async () => {
    meBody = sellerMe({ agreement_signed: true, next_step: 'payout_account' })
    const { container } = renderPanel()
    await waitFor(() => expect(fetchMock).toHaveBeenCalled())

    expect(screen.queryByText('分享者协议')).toBeNull()
    expect(container.querySelector('section')).toBeNull()
  })

  it('explains a suspended seller instead of offering the agreement', async () => {
    meBody = sellerMe({ agreement_signed: true }, 'banned')
    renderPanel()
    await screen.findByText('分享者账号已被停用')
    expect(screen.queryByText('分享者协议')).toBeNull()
  })
})
