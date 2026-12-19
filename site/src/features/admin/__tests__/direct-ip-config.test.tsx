import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { copy } from '@/copy'
import { ToastProvider } from '@/ui'

import { DirectIPConfigSection } from '../DirectIPConfigSection'

const configCopy = copy.pages.adminDirectIp.config
const adminErrors = copy.pages.adminDirectIp.errors

interface RawConfig {
  enabled: boolean
  min_topup_cents: number
  node_options: string[]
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

let config: RawConfig = {
  enabled: true,
  min_topup_cents: 5000,
  node_options: ['东京-01', '香港-02'],
}
let recorded: RecordedRequest[] = []
let loadError = false
let saveError: string | null = null
let saveStatus = 400

const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = String(input)
  const method = init?.method ?? 'GET'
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

  if (method === 'GET' && parsed.pathname === '/api/admin/direct-ip/config') {
    if (loadError) {
      return jsonResponse({ success: false, message: 'load failed' }, 500)
    }
    return jsonResponse({ success: true, data: config })
  }

  if (method === 'PUT' && parsed.pathname === '/api/admin/direct-ip/config') {
    if (saveError) return jsonResponse({ success: false, message: saveError }, saveStatus)
    config = {
      enabled: body?.enabled === true,
      min_topup_cents: Number(body?.min_topup_cents ?? 0),
      node_options: Array.isArray(body?.node_options)
        ? (body.node_options as string[])
        : [],
    }
    return jsonResponse({ success: true, data: config })
  }

  return jsonResponse({ success: false, message: 'not found' }, 404)
})

function renderSection() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: 0 } },
  })
  return render(
    <QueryClientProvider client={queryClient}>
      <ToastProvider>
        <DirectIPConfigSection />
      </ToastProvider>
    </QueryClientProvider>,
  )
}

async function waitForForm() {
  await screen.findByRole('switch', { name: configCopy.enabled })
}

function saveButton(): HTMLButtonElement {
  return screen.getByRole('button', { name: configCopy.save }) as HTMLButtonElement
}

function putCalls(): RecordedRequest[] {
  return recorded.filter((call) => call.method === 'PUT')
}

function getCalls(): RecordedRequest[] {
  return recorded.filter(
    (call) => call.method === 'GET' && call.pathname === '/api/admin/direct-ip/config',
  )
}

beforeEach(() => {
  config = { enabled: true, min_topup_cents: 5000, node_options: ['东京-01', '香港-02'] }
  recorded = []
  loadError = false
  saveError = null
  saveStatus = 400
  fetchMock.mockClear()
  vi.stubGlobal('fetch', fetchMock)
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('ops IP direct connection config section', () => {
  it('loads the saved configuration into the switch, yuan input and node textarea', async () => {
    renderSection()
    await waitForForm()

    expect(screen.getByRole('switch', { name: configCopy.enabled }).getAttribute('aria-checked')).toBe('true')
    expect((screen.getByLabelText(configCopy.minTopUp) as HTMLInputElement).value).toBe('50')
    expect(
      (screen.getByLabelText(configCopy.nodeOptions) as HTMLTextAreaElement).value,
    ).toBe('东京-01\n香港-02')
    expect(screen.getByText(configCopy.nodeCount(2))).toBeTruthy()
    expect(saveButton().disabled).toBe(true)

    fireEvent.change(screen.getByLabelText(configCopy.minTopUp), { target: { value: '99' } })
    await waitFor(() => expect(saveButton().disabled).toBe(false))
    fireEvent.click(screen.getByRole('button', { name: configCopy.cancel }))
    expect((screen.getByLabelText(configCopy.minTopUp) as HTMLInputElement).value).toBe('50')
    expect(saveButton().disabled).toBe(true)
  })

  it('validates the minimum amount and node lines before saving', async () => {
    renderSection()
    await waitForForm()

    fireEvent.change(screen.getByLabelText(configCopy.minTopUp), { target: { value: 'abc' } })
    fireEvent.change(screen.getByLabelText(configCopy.nodeOptions), {
      target: { value: `ok\n${'n'.repeat(51)}` },
    })
    fireEvent.click(saveButton())

    expect(await screen.findByText(configCopy.validation.minFormat)).toBeTruthy()
    expect(screen.getByText(configCopy.validation.nodeInvalid(2))).toBeTruthy()
    expect(putCalls()).toHaveLength(0)
  })

  it('saves trimmed and de-duplicated node options with exact cents, toasts and refreshes', async () => {
    renderSection()
    await waitForForm()

    fireEvent.change(screen.getByLabelText(configCopy.minTopUp), {
      target: { value: '123.45' },
    })
    fireEvent.change(screen.getByLabelText(configCopy.nodeOptions), {
      target: { value: ' 东京-01 \n\n香港-02\n东京-01' },
    })
    fireEvent.click(saveButton())

    await waitFor(() => expect(putCalls()).toHaveLength(1))
    expect(putCalls()[0]?.body).toEqual({
      enabled: true,
      min_topup_cents: 12345,
      node_options: ['东京-01', '香港-02'],
    })
    expect(await screen.findByText(configCopy.saved)).toBeTruthy()
    await waitFor(() => expect(getCalls().length).toBeGreaterThanOrEqual(2))
    await waitFor(() => {
      expect(
        (screen.getByLabelText(configCopy.nodeOptions) as HTMLTextAreaElement).value,
      ).toBe('东京-01\n香港-02')
    })
    expect(screen.getByText(configCopy.nodeCount(2))).toBeTruthy()
    expect(saveButton().disabled).toBe(true)
  })

  it('toggles the enabled switch and submits the new state', async () => {
    renderSection()
    await waitForForm()

    fireEvent.click(screen.getByRole('switch', { name: configCopy.enabled }))
    expect(
      screen.getByRole('switch', { name: configCopy.enabled }).getAttribute('aria-checked'),
    ).toBe('false')
    fireEvent.click(saveButton())

    await waitFor(() => expect(putCalls()).toHaveLength(1))
    expect(putCalls()[0]?.body).toMatchObject({ enabled: false })
    expect(await screen.findByText(configCopy.saved)).toBeTruthy()
  })

  it('maps backend save errors to a Chinese toast', async () => {
    saveError = 'min_topup_cents must not exceed 1000000000000'
    saveStatus = 400
    renderSection()
    await waitForForm()

    fireEvent.change(screen.getByLabelText(configCopy.minTopUp), {
      target: { value: '10000000000' },
    })
    fireEvent.click(saveButton())

    expect(await screen.findByText(adminErrors.minTooHigh)).toBeTruthy()
    expect(putCalls()).toHaveLength(1)
  })

  it('shows a load error and retries into the form', async () => {
    loadError = true
    renderSection()

    expect(await screen.findByText(copy.pages.adminCommon.loadError)).toBeTruthy()
    loadError = false
    fireEvent.click(screen.getByRole('button', { name: copy.pages.adminCommon.retry }))

    await waitForForm()
    expect((screen.getByLabelText(configCopy.minTopUp) as HTMLInputElement).value).toBe('50')
  })
})
