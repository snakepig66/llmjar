import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { copy } from '@/copy'
import { ToastProvider } from '@/ui'

import type { AffBonusPage, AffInviteePage } from '@/features/console/referrals-api'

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

const apiGet = vi.hoisted(() => vi.fn())

vi.mock('@/lib/api', async (importOriginal) => {
  const original = await importOriginal<typeof import('@/lib/api')>()
  return {
    ...original,
    api: {
      ...original.api,
      get: apiGet,
    },
  }
})

import { Route } from './referrals'

const ReferralsPage = Route.options.component as React.ComponentType

const SUMMARY = {
  invitee_count: 2,
  total_topup_quota: 100_000_000,
  total_topup_amount: 100,
  total_rebate_quota: 3_000_000,
  total_rebate_amount: 3,
  pending_quota: 5_000_000,
  history_quota: 8_000_000,
  rebate_percent: 3,
  rebate_enabled: true,
  quota_per_unit: 1_000_000,
}

const INVITEES: AffInviteePage = {
  page: 1,
  page_size: 10,
  total: 2,
  quota_per_unit: 1_000_000,
  items: [
    {
      alias: 'a***z',
      registered_at: 1_700_000_000,
      status: 'enabled',
      topup_status: 'topped_up',
      topup_count: 2,
      total_topup_quota: 50_000_000,
      total_topup_amount: 50,
    },
    {
      alias: 'b***y',
      registered_at: 1_700_100_000,
      status: 'disabled',
      topup_status: 'no_topup',
      topup_count: 0,
      total_topup_quota: 0,
      total_topup_amount: 0,
    },
  ],
}

const BONUS: AffBonusPage = {
  summary: SUMMARY,
  page: 1,
  page_size: 10,
  total: 1,
  items: [
    {
      id: 11,
      invitee_alias: 'a***z',
      base_quota: 50_000_000,
      base_amount: 50,
      rebate_quota: 1_500_000,
      rebate_amount: 1.5,
      percent: 3,
      created_at: 1_700_200_000,
    },
  ],
}

interface GetInit {
  query?: { p?: number; page_size?: number }
}

function mockApi(overrides: {
  affCode?: () => Promise<string>
  invitees?: (page: number) => Promise<AffInviteePage>
  bonus?: (page: number) => Promise<AffBonusPage>
} = {}) {
  apiGet.mockImplementation((path: string, init?: GetInit) => {
    if (path === '/user/aff') return (overrides.affCode ?? (() => Promise.resolve('xy12')))()
    if (path === '/user/aff/invitees') {
      return (overrides.invitees ?? (() => Promise.resolve(INVITEES)))(init?.query?.p ?? 1)
    }
    if (path === '/user/aff/bonus') {
      return (overrides.bonus ?? (() => Promise.resolve(BONUS)))(init?.query?.p ?? 1)
    }
    return Promise.reject(new Error(`unexpected GET ${path}`))
  })
}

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

describe('referrals page', () => {
  beforeEach(() => {
    apiGet.mockReset()
    apiMocks.transferAffQuota.mockReset()
  })

  afterEach(() => {
    cleanup()
    vi.clearAllMocks()
  })

  it('shows the invite link, rebate summary, invitees and rebate records', async () => {
    mockApi()
    renderPage()

    const linkInput = await screen.findByDisplayValue(/\/register\?aff=xy12/)
    expect(linkInput).toBeDefined()
    expect(apiGet).toHaveBeenCalledWith('/user/aff/invitees', {
      query: { p: 1, page_size: 10 },
    })
    expect(apiGet).toHaveBeenCalledWith('/user/aff/bonus', {
      query: { p: 1, page_size: 10 },
    })

    // Summary: rate, pending, lifetime rebate, invitee top-up and count.
    expect(await screen.findByText('被邀请人每笔充值到账额的 3%')).toBeDefined()
    expect(screen.getByText('¥5.00')).toBeDefined()
    expect(screen.getAllByText('¥3.00').length).toBeGreaterThan(0)
    expect(screen.getByText('¥100.00')).toBeDefined()
    expect(screen.getAllByText('3%').length).toBeGreaterThan(0)

    // Masked invitees with status and cumulative top-up.
    expect(screen.getAllByText('a***z').length).toBeGreaterThanOrEqual(2)
    expect(screen.getByText('b***y')).toBeDefined()
    expect(screen.getByText('正常')).toBeDefined()
    expect(screen.getByText('已停用')).toBeDefined()
    expect(screen.getByText('已充值 · 2 笔')).toBeDefined()
    expect(screen.getByText('未充值')).toBeDefined()
    expect(screen.getByText('2023-11-15 06:13:20')).toBeDefined()

    // Rebate record row.
    expect(screen.getByText('¥1.50')).toBeDefined()
    expect(screen.getAllByText('¥50.00').length).toBeGreaterThanOrEqual(2)
  })

  it('shows empty states and a disabled rate when there are no invitees or rebates', async () => {
    mockApi({
      bonus: () =>
        Promise.resolve({
          summary: {
            ...SUMMARY,
            invitee_count: 0,
            total_topup_quota: 0,
            total_rebate_quota: 0,
            pending_quota: 0,
            rebate_percent: 0,
            rebate_enabled: false,
          },
          page: 1,
          page_size: 10,
          total: 0,
          items: [],
        }),
      invitees: () => Promise.resolve({ ...INVITEES, total: 0, items: [] }),
    })
    renderPage()

    expect(await screen.findByText('还没有邀请记录')).toBeDefined()
    expect(screen.getByText('还没有返利记录')).toBeDefined()
    expect(screen.getByText('未开启')).toBeDefined()
    expect(screen.getByText('暂时没有可划转的返利')).toBeDefined()
  })

  it('fetches the next invitee and rebate pages from their pagination controls', async () => {
    mockApi({
      invitees: (page) =>
        Promise.resolve(
          page === 1
            ? { ...INVITEES, total: 25 }
            : {
                ...INVITEES,
                page: 2,
                total: 25,
                items: [{ ...INVITEES.items[0], alias: 'p***2' }],
              },
        ),
      bonus: (page) =>
        Promise.resolve(
          page === 1
            ? { ...BONUS, total: 25 }
            : {
                ...BONUS,
                page: 2,
                total: 25,
                items: [{ ...BONUS.items[0], id: 99, invitee_alias: 'r***2' }],
              },
        ),
    })
    renderPage()

    const inviteeNav = await screen.findByRole('navigation', {
      name: copy.pages.consoleReferrals.invitees.paginationAria,
    })
    fireEvent.click(within(inviteeNav).getByRole('button', { name: '第 2 页' }))
    expect(await screen.findByText('p***2')).toBeDefined()
    expect(apiGet).toHaveBeenCalledWith('/user/aff/invitees', {
      query: { p: 2, page_size: 10 },
    })

    const rebateNav = screen.getByRole('navigation', { name: copy.pages.consoleReferrals.records.paginationAria })
    fireEvent.click(within(rebateNav).getByRole('button', { name: '第 2 页' }))
    expect(await screen.findByText('r***2')).toBeDefined()
    expect(apiGet).toHaveBeenCalledWith('/user/aff/bonus', {
      query: { p: 2, page_size: 10 },
    })
  })

  it('transfers the full pending reward into the wallet', async () => {
    mockApi()
    apiMocks.transferAffQuota.mockResolvedValue(undefined)
    renderPage()

    const allButton = await screen.findByRole('button', { name: '全部' })
    fireEvent.click(allButton)
    const input = screen.getByLabelText('划转金额（元）') as HTMLInputElement
    expect(input.value).toBe('5')

    fireEvent.click(screen.getByRole('button', { name: '划转' }))
    await waitFor(() => expect(apiMocks.transferAffQuota).toHaveBeenCalledWith(5_000_000))
  })

  it('converts the typed yuan amount to quota units using the reported quota_per_unit', async () => {
    mockApi({
      bonus: () =>
        Promise.resolve({
          ...BONUS,
          summary: {
            ...SUMMARY,
            quota_per_unit: 500_000,
            pending_quota: 10_000_000,
          },
        }),
    })
    apiMocks.transferAffQuota.mockResolvedValue(undefined)
    renderPage()

    // 10,000,000 quota at 500,000 per unit is ¥20.
    expect(await screen.findByText('¥20.00')).toBeDefined()
    fireEvent.click(screen.getByRole('button', { name: '全部' }))
    const input = screen.getByLabelText('划转金额（元）') as HTMLInputElement
    expect(input.value).toBe('20')

    fireEvent.click(screen.getByRole('button', { name: '划转' }))
    await waitFor(() => expect(apiMocks.transferAffQuota).toHaveBeenCalledWith(10_000_000))
  })

  it('rejects amounts beyond the pending reward', async () => {
    mockApi()
    renderPage()

    const input = (await screen.findByLabelText('划转金额（元）')) as HTMLInputElement
    fireEvent.change(input, { target: { value: '99' } })
    fireEvent.click(screen.getByRole('button', { name: '划转' }))

    await waitFor(() => expect(screen.getByText('不能超过待领取返利')).toBeDefined())
    expect(apiMocks.transferAffQuota).not.toHaveBeenCalled()
  })

  it('rejects transfers below the minimum one yuan', async () => {
    mockApi()
    renderPage()

    const input = (await screen.findByLabelText('划转金额（元）')) as HTMLInputElement
    fireEvent.change(input, { target: { value: '0.5' } })
    fireEvent.click(screen.getByRole('button', { name: '划转' }))

    await waitFor(() => expect(screen.getByText('最低划转 ¥1.00')).toBeDefined())
    expect(apiMocks.transferAffQuota).not.toHaveBeenCalled()
  })

  it('keeps the invitee list error visible and retries on demand', async () => {
    let attempts = 0
    mockApi({
      invitees: () => {
        attempts += 1
        if (attempts === 1) return Promise.reject(new Error('invitees unavailable'))
        return Promise.resolve(INVITEES)
      },
    })
    renderPage()

    const errorTitle = await screen.findByText(copy.pages.consoleShared.errorTitle)
    expect(errorTitle).toBeDefined()
    // a***z is still in the successful rebate-record table; b***y only appears
    // in the invitee list, which failed to load.
    expect(screen.queryByText('b***y')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: copy.pages.consoleShared.retry }))
    expect(await screen.findByText('b***y')).toBeDefined()
    expect(attempts).toBe(2)
  })
})
