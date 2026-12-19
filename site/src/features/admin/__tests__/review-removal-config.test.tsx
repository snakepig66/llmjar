import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { copy } from '@/copy'
import { ToastProvider } from '@/ui'

import { ReviewRemovalConfigSection } from '../ReviewRemovalConfigSection'

const configCopy = copy.pages.adminReviews.removalConfig
const validation = configCopy.validation
const adminCommon = copy.pages.adminCommon

interface RawConfig {
  sc_remove_bad_cost: number
  bad_rating_threshold: number
}

const defaultConfig: RawConfig = {
  sc_remove_bad_cost: 80,
  bad_rating_threshold: 4,
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

interface RecordedRequest {
  method: string
  pathname: string
  body: Record<string, unknown> | null
}

let config: RawConfig = defaultConfig
let recorded: RecordedRequest[] = []
let loadError: string | null = null
let saveError: { status: number; message: string } | null = null

const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = String(input)
  const method = (init?.method ?? 'GET').toUpperCase()
  const parsed = new URL(url, 'http://localhost')
  let body: Record<string, unknown> | null = null
  if (init?.body) {
    try {
      body = JSON.parse(String(init.body)) as Record<string, unknown>
    } catch {
      body = null
    }
  }
  recorded.push({ method, pathname: parsed.pathname, body })

  if (method === 'GET' && parsed.pathname === '/api/channel-review/config') {
    if (loadError) return jsonResponse({ success: false, message: loadError }, 500)
    return jsonResponse({ success: true, data: config })
  }

  if (method === 'PUT' && parsed.pathname === '/api/channel-review/config') {
    if (saveError) {
      return jsonResponse({ success: false, message: saveError.message }, saveError.status)
    }
    config = {
      sc_remove_bad_cost: Number(body?.sc_remove_bad_cost ?? 0),
      bad_rating_threshold: Number(body?.bad_rating_threshold ?? 3),
    }
    return jsonResponse({ success: true, data: config })
  }

  return jsonResponse({ success: false, message: 'not found' }, 404)
})

function renderSection() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: 0 }, mutations: { retry: false } },
  })
  return render(
    <QueryClientProvider client={queryClient}>
      <ToastProvider>
        <ReviewRemovalConfigSection />
      </ToastProvider>
    </QueryClientProvider>,
  )
}

function costInput(): HTMLInputElement {
  return screen.getByLabelText(configCopy.cost) as HTMLInputElement
}

function thresholdInput(): HTMLInputElement {
  return screen.getByLabelText(configCopy.threshold) as HTMLInputElement
}

function saveButton(): HTMLButtonElement {
  return screen.getByRole('button', { name: configCopy.save }) as HTMLButtonElement
}

function putCalls(): RecordedRequest[] {
  return recorded.filter((call) => call.method === 'PUT')
}

function configGets(): RecordedRequest[] {
  return recorded.filter(
    (call) => call.method === 'GET' && call.pathname === '/api/channel-review/config',
  )
}

beforeEach(() => {
  config = defaultConfig
  recorded = []
  loadError = null
  saveError = null
  fetchMock.mockClear()
  vi.stubGlobal('fetch', fetchMock)
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('ops review removal config section', () => {
  it('loads the saved cost and threshold and resets unsaved edits', async () => {
    renderSection()

    expect(await screen.findByLabelText(configCopy.cost)).toBeTruthy()
    expect(costInput().value).toBe('80')
    expect(thresholdInput().value).toBe('4')
    expect(
      screen.getByText('当前规则：卖家可用 80 SC 移除评分 ≤ 4 星的可见差评。'),
    ).toBeTruthy()
    expect(saveButton().disabled).toBe(true)

    fireEvent.change(costInput(), { target: { value: '0' } })
    expect(
      screen.getByText('当前已关闭：成本为 0，卖家看不到移除入口。'),
    ).toBeTruthy()
    fireEvent.change(thresholdInput(), { target: { value: '2' } })
    await waitFor(() => expect(saveButton().disabled).toBe(false))

    fireEvent.click(screen.getByRole('button', { name: copy.common.cancel }))

    expect(costInput().value).toBe('80')
    expect(thresholdInput().value).toBe('4')
    expect(saveButton().disabled).toBe(true)
  })

  it('validates the cost and threshold before sending a save request', async () => {
    renderSection()
    await screen.findByLabelText(configCopy.cost)

    fireEvent.change(costInput(), { target: { value: '-1' } })
    fireEvent.change(thresholdInput(), { target: { value: '6' } })
    fireEvent.click(saveButton())

    expect(await screen.findByText(validation.costInvalid)).toBeTruthy()
    expect(screen.getByText(validation.thresholdInvalid)).toBeTruthy()
    expect(putCalls()).toHaveLength(0)

    fireEvent.change(costInput(), { target: { value: '1.5' } })
    fireEvent.change(thresholdInput(), { target: { value: '3.5' } })
    fireEvent.click(saveButton())

    await waitFor(() => expect(putCalls()).toHaveLength(0))
    expect(screen.getByText(validation.costInvalid)).toBeTruthy()
    expect(screen.getByText(validation.thresholdInvalid)).toBeTruthy()
  })

  it('saves the integer payload, toasts success, and refreshes the config', async () => {
    renderSection()
    await screen.findByLabelText(configCopy.cost)

    fireEvent.change(costInput(), { target: { value: '0' } })
    fireEvent.change(thresholdInput(), { target: { value: '0' } })
    fireEvent.click(saveButton())

    await waitFor(() => expect(putCalls()).toHaveLength(1))
    expect(putCalls()[0]?.body).toEqual({
      sc_remove_bad_cost: 0,
      bad_rating_threshold: 0,
    })
    expect(await screen.findByText(configCopy.saved)).toBeTruthy()
    await waitFor(() => expect(configGets().length).toBeGreaterThanOrEqual(2))
    expect(costInput().value).toBe('0')
    expect(thresholdInput().value).toBe('0')
    expect(saveButton().disabled).toBe(true)
    expect(
      screen.getByText('当前已关闭：成本为 0，卖家看不到移除入口。'),
    ).toBeTruthy()
  })

  it('shows a translated toast and keeps the edits when the server rejects the save', async () => {
    saveError = {
      status: 400,
      message: 'sc_remove_bad_cost must not exceed 1000000000000',
    }
    renderSection()
    await screen.findByLabelText(configCopy.cost)

    fireEvent.change(costInput(), { target: { value: '120' } })
    fireEvent.click(saveButton())

    expect(await screen.findByText(configCopy.errors.costInvalid)).toBeTruthy()
    expect(costInput().value).toBe('120')
    await waitFor(() => expect(saveButton().disabled).toBe(false))
  })

  it('shows a mapped save failure for an unexpected backend error', async () => {
    saveError = { status: 500, message: 'Failed to save channel review config' }
    renderSection()
    await screen.findByLabelText(configCopy.cost)

    fireEvent.change(thresholdInput(), { target: { value: '2' } })
    fireEvent.click(saveButton())

    expect(await screen.findByText(configCopy.errors.saveFailed)).toBeTruthy()
  })

  it('shows a load error with a Chinese reason and recovers on retry', async () => {
    loadError = 'failed to load channel review config'
    renderSection()

    expect(await screen.findByText(adminCommon.loadError)).toBeTruthy()
    expect(screen.getByText(configCopy.errors.loadFailed)).toBeTruthy()

    loadError = null
    fireEvent.click(screen.getByRole('button', { name: adminCommon.retry }))

    expect(await screen.findByLabelText(configCopy.cost)).toBeTruthy()
    expect(costInput().value).toBe('80')
  })
})
