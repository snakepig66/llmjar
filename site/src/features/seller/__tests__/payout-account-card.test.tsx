import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { ToastProvider } from '@/ui'

import type { SellerIdentity } from '../api'

const apiMocks = vi.hoisted(() => ({
  postOnboarding: vi.fn(),
}))

vi.mock('@/features/seller/api', async (importOriginal) => {
  const original = await importOriginal<typeof import('@/features/seller/api')>()
  return {
    ...original,
    postOnboarding: apiMocks.postOnboarding,
  }
})

import { PayoutAccountCard } from '../PayoutAccountCard'

const TRC20 = 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t'
const ERC20_MIXED = '0xAbCdEf0123456789aBcDeF0123456789AbCdEf01'
const ERC20_LOWER = '0xabcdef0123456789abcdef0123456789abcdef01'

function sellerWith(progress: Partial<SellerIdentity['progress']>): SellerIdentity {
  return {
    exists: true,
    status: 'active',
    progress: {
      agreement_signed: true,
      real_name_verified: true,
      payout_account_bound: false,
      next_step: 'done',
      agreement_version: 'v1',
      ...progress,
    },
  }
}

function renderCard(seller: SellerIdentity) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={client}>
      <ToastProvider>
        <PayoutAccountCard seller={seller} />
      </ToastProvider>
    </QueryClientProvider>,
  )
}

describe('PayoutAccountCard', () => {
  afterEach(() => {
    cleanup()
    apiMocks.postOnboarding.mockReset()
  })

  it('shows the bound USDT network and masked address without the full address', () => {
    renderCard(
      sellerWith({
        payout_account_bound: true,
        payout_channel: 'usdt',
        payout_network: 'trc20',
        payout_name: '张三',
        payout_account_masked: 'T***xyz',
      }),
    )

    expect(screen.getByText('USDT')).toBeDefined()
    expect(screen.getByText('网络：TRC20')).toBeDefined()
    expect(screen.getByText('地址：T***xyz')).toBeDefined()
    expect(screen.queryByText(TRC20)).toBeNull()
  })

  it('blocks an invalid USDT address before calling the API', async () => {
    renderCard(sellerWith({}))
    fireEvent.click(screen.getByRole('button', { name: 'USDT' }))

    fireEvent.change(screen.getByLabelText('真实姓名'), { target: { value: '张三' } })
    fireEvent.change(screen.getByLabelText('USDT 地址'), {
      target: { value: 'not-a-usdt-address' },
    })
    fireEvent.click(screen.getByRole('button', { name: '保存收款账户' }))

    expect(await screen.findByText('USDT 地址格式不正确，请检查网络与地址。')).toBeDefined()
    expect(apiMocks.postOnboarding).not.toHaveBeenCalled()
  })

  it('submits a TRC20 account with payout_network and the trimmed address', async () => {
    apiMocks.postOnboarding.mockResolvedValue({
      seller: sellerWith({
        payout_account_bound: true,
        payout_channel: 'usdt',
        payout_network: 'trc20',
      }),
    })
    renderCard(sellerWith({}))
    fireEvent.click(screen.getByRole('button', { name: 'USDT' }))

    expect(screen.getByLabelText('USDT 网络')).toBeDefined()
    fireEvent.change(screen.getByLabelText('真实姓名'), { target: { value: '张三' } })
    fireEvent.change(screen.getByLabelText('USDT 地址'), {
      target: { value: `  ${TRC20}  ` },
    })
    fireEvent.click(screen.getByRole('button', { name: '保存收款账户' }))

    await waitFor(() =>
      expect(apiMocks.postOnboarding).toHaveBeenCalledWith({
        payout_channel: 'usdt',
        payout_network: 'trc20',
        payout_name: '张三',
        payout_account: TRC20,
      }),
    )
  })

  it('switches to ERC20 and submits the lower-cased address', async () => {
    apiMocks.postOnboarding.mockResolvedValue({
      seller: sellerWith({
        payout_account_bound: true,
        payout_channel: 'usdt',
        payout_network: 'erc20',
      }),
    })
    renderCard(sellerWith({}))
    fireEvent.click(screen.getByRole('button', { name: 'USDT' }))

    fireEvent.change(screen.getByLabelText('USDT 网络'), { target: { value: 'erc20' } })
    fireEvent.change(screen.getByLabelText('真实姓名'), { target: { value: '李四' } })
    fireEvent.change(screen.getByLabelText('USDT 地址'), {
      target: { value: ERC20_MIXED },
    })
    fireEvent.click(screen.getByRole('button', { name: '保存收款账户' }))

    await waitFor(() =>
      expect(apiMocks.postOnboarding).toHaveBeenCalledWith({
        payout_channel: 'usdt',
        payout_network: 'erc20',
        payout_name: '李四',
        payout_account: ERC20_LOWER,
      }),
    )
  })
})
