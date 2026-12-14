import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { ToastProvider } from '@/ui'

const apiMocks = vi.hoisted(() => ({
  transferAffQuota: vi.fn(),
}))

vi.mock('@/features/console/referrals-api', async (importOriginal) => {
  const original = await importOriginal<typeof import('@/features/console/referrals-api')>()
  return {
    ...original,
    transferAffQuota: apiMocks.transferAffQuota,
  }
})

const selfMock = vi.hoisted(() => ({ get: vi.fn() }))

vi.mock('@/lib/api', async (importOriginal) => {
  const original = await importOriginal<typeof import('@/lib/api')>()
  return {
    ...original,
    api: {
      ...original.api,
      get: selfMock.get,
    },
  }
})

import { Route } from './referrals'

const ReferralsPage = Route.options.component as React.ComponentType

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={client}>
      <ToastProvider>
        <ReferralsPage />
      </ToastProvider>
    </QueryClientProvider>,
  )
}

function mockApiResponses() {
  selfMock.get.mockImplementation((path: string) => {
    if (path === '/user/self') {
      return Promise.resolve({ aff_count: 3, aff_quota: 5_000_000, aff_history_quota: 8_000_000 })
    }
    if (path === '/user/aff') return Promise.resolve('xy12')
    return Promise.reject(new Error(`unexpected GET ${path}`))
  })
}

describe('referrals page', () => {
  afterEach(() => {
    cleanup()
    vi.clearAllMocks()
  })

  it('shows the invite link and affiliate stats', async () => {
    mockApiResponses()
    renderPage()

    const linkInput = await screen.findByDisplayValue(/\/register\?aff=xy12/)
    expect(linkInput).toBeDefined()
    expect(await screen.findByText('3')).toBeDefined()
    expect(screen.getAllByText(/5\.00|5元|¥5/).length).toBeGreaterThan(0)
  })

  it('transfers the full pending reward into the wallet', async () => {
    mockApiResponses()
    apiMocks.transferAffQuota.mockResolvedValue(undefined)
    renderPage()

    const allButton = await screen.findByRole('button', { name: '全部' })
    fireEvent.click(allButton)
    const input = screen.getByLabelText('划转金额（元）') as HTMLInputElement
    expect(input.value).toBe('5')

    fireEvent.click(screen.getByRole('button', { name: '划转' }))
    await waitFor(() => expect(apiMocks.transferAffQuota).toHaveBeenCalledWith(5_000_000))
  })

  it('rejects amounts beyond the pending reward', async () => {
    mockApiResponses()
    renderPage()

    const input = (await screen.findByLabelText('划转金额（元）')) as HTMLInputElement
    fireEvent.change(input, { target: { value: '99' } })
    fireEvent.click(screen.getByRole('button', { name: '划转' }))

    await waitFor(() => expect(screen.getByText('不能超过待划转奖励')).toBeDefined())
    expect(apiMocks.transferAffQuota).not.toHaveBeenCalled()
  })
})
