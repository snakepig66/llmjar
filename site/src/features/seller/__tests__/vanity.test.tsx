import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { copy } from '@/copy'
import { ToastProvider } from '@/ui'

import { VanityPanel } from '../VanityPanel'
import { validateVanityNumberInput, vanityErrorMessage } from '../vanity-api'
import { ApiError } from '@/lib/api'

const vanity = copy.pages.sellerVanity

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

interface Recorded {
  method: string
  pathname: string
  query: Record<string, string>
  body: Record<string, unknown> | null
}

let recorded: Recorded[] = []
let quoteForSale = true
let purchaseStatus = 200

const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = String(input)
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
    method: init?.method ?? 'GET',
    pathname: parsed.pathname,
    query: Object.fromEntries(parsed.searchParams.entries()),
    body,
  })

  if (parsed.pathname === '/api/seller/listings') {
    return jsonResponse({ success: true, data: [
      { id: 4, vendor: 'openai', label: '主渠道', models: ['gpt-4o-mini'], multiplier_milli: 1000,
        concurrency_limit: 2, rpm_limit: 0, daily_cap_micro: 0, hours: '', status: 'live',
        key_fingerprint8: 'abcd1234', created_at: '2026-01-01T00:00:00Z' },
    ] })
  }

  if (parsed.pathname === '/api/user/vanity') {
    return jsonResponse({ success: true, data: { numbers: [
      { id: 1, number: '8888', listing_id: 0, tier_code: 'legend', pattern: 'repdigit', price_sc: 500, created_at: 1766200000 },
    ] } })
  }

  if (parsed.pathname === '/api/user/vanity/quote') {
    const number = parsed.searchParams.get('number') ?? ''
    return jsonResponse({ success: true, data: {
      number,
      pattern: 'repdigit',
      tier_code: 'legend',
      tier_name: '豹子号',
      price_sc: 500,
      available: true,
      for_sale: quoteForSale,
    } })
  }

  if (parsed.pathname === '/api/user/vanity/purchase') {
    if (purchaseStatus !== 200) {
      return jsonResponse({ success: false, message: 'This vanity number is already taken' }, purchaseStatus)
    }
    return jsonResponse({ success: true, data: {
      number: { id: 2, number: '7777', listing_id: 4, tier_code: 'legend', pattern: 'repdigit', price_sc: 500, created_at: 1766200100 },
      balance: 100,
    } })
  }

  return jsonResponse({ success: false, message: 'not found' }, 404)
})

function renderPanel() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: 0 } },
  })
  return render(
    <QueryClientProvider client={queryClient}>
      <ToastProvider>
        <VanityPanel />
      </ToastProvider>
    </QueryClientProvider>,
  )
}

beforeEach(() => {
  recorded = []
  quoteForSale = true
  purchaseStatus = 200
  fetchMock.mockClear()
  vi.stubGlobal('fetch', fetchMock)
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('vanity number validation', () => {
  it('accepts 4 to 12 digits and rejects everything else', () => {
    expect(validateVanityNumberInput('8888')).toBeNull()
    expect(validateVanityNumberInput(' 123456789012 ')).toBeNull()
    expect(validateVanityNumberInput('')).toBe('empty')
    expect(validateVanityNumberInput('888')).toBe('length')
    expect(validateVanityNumberInput('1234567890123')).toBe('length')
    expect(validateVanityNumberInput('88a8')).toBe('digits')
  })

  it('translates the purchase errors the backend can answer', () => {
    expect(vanityErrorMessage(new ApiError(409, 'conflict', 'This vanity number is already taken'))).toContain('已经被别人买走了')
    expect(vanityErrorMessage(new ApiError(402, 'payment', 'Insufficient SC'))).toContain('SC 余额不足')
    expect(vanityErrorMessage(new ApiError(400, 'bad', 'This number is not for sale'))).toContain('没有定价')
    expect(vanityErrorMessage(new ApiError(400, 'bad', 'Listing does not belong to the caller'))).toContain('自己的渠道')
    expect(vanityErrorMessage(new Error('boom'))).toContain('请稍后重试')
  })
})

describe('vanity panel', () => {
  it('quotes a number, buys it and shows the owned numbers', async () => {
    renderPanel()

    await screen.findByText('8888')
    expect(screen.getByText(vanity.ownedTitle)).toBeTruthy()

    const input = screen.getByLabelText(vanity.numberLabel) as HTMLInputElement
    fireEvent.change(input, { target: { value: '8888' } })

    await waitFor(() => {
      expect(recorded.some((call) => call.pathname === '/api/user/vanity/quote')).toBe(true)
    })
    expect(await screen.findByText(vanity.quotePrice('500 SC'))).toBeTruthy()
    expect(screen.getByText(vanity.quoteTier(vanity.patterns.repdigit, '豹子号'))).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: vanity.buy }))

    await waitFor(() => {
      const purchase = recorded.find((call) => call.pathname === '/api/user/vanity/purchase')
      expect(purchase?.body).toEqual({ number: '8888', listing_id: 0 })
    })
    expect(await screen.findByText(vanity.bought('7777'))).toBeTruthy()
  })

  it('blocks a malformed number before asking the backend', async () => {
    renderPanel()
    await screen.findByText('8888')

    const input = screen.getByLabelText(vanity.numberLabel) as HTMLInputElement
    fireEvent.change(input, { target: { value: '88a8' } })
    fireEvent.click(screen.getByRole('button', { name: vanity.buy }))

    expect(await screen.findByText(vanity.validation.digits)).toBeTruthy()
    expect(recorded.some((call) => call.pathname === '/api/user/vanity/purchase')).toBe(false)
    expect(recorded.some((call) => call.pathname === '/api/user/vanity/quote')).toBe(false)
  })

  it('explains when a number is not for sale', async () => {
    quoteForSale = false
    renderPanel()
    await screen.findByText('8888')

    const input = screen.getByLabelText(vanity.numberLabel) as HTMLInputElement
    fireEvent.change(input, { target: { value: '8800' } })

    expect(await screen.findByText(vanity.quoteNotForSale)).toBeTruthy()
    expect(
      (screen.getByRole('button', { name: vanity.buy }) as HTMLButtonElement).disabled,
    ).toBe(true)
  })
})
