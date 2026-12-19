import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { copy } from '@/copy'
import { ToastProvider } from '@/ui'

import { WafConfigSection } from '../WafConfigSection'

const configCopy = copy.pages.adminWaf.config
const adminErrors = copy.pages.adminWaf.errors
const adminCommon = copy.pages.adminCommon

interface RawConfig {
  enabled: boolean
  default_ban_minutes: number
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

let config: RawConfig = { enabled: true, default_ban_minutes: 60 }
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

  if (method === 'GET' && parsed.pathname === '/api/admin/waf/config') {
    if (loadError) {
      return jsonResponse({ success: false, message: 'Failed to load WAF config' }, 500)
    }
    return jsonResponse({ success: true, data: config })
  }

  if (method === 'PUT' && parsed.pathname === '/api/admin/waf/config') {
    if (saveError) return jsonResponse({ success: false, message: saveError }, saveStatus)
    config = {
      enabled: body?.enabled === true,
      default_ban_minutes: Number(body?.default_ban_minutes ?? 60),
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
        <WafConfigSection />
      </ToastProvider>
    </QueryClientProvider>,
  )
}

async function waitForForm() {
  await screen.findByRole('switch', { name: configCopy.enabled })
}

function enabledSwitch(): HTMLButtonElement {
  return screen.getByRole('switch', { name: configCopy.enabled }) as HTMLButtonElement
}

function minutesInput(): HTMLInputElement {
  return screen.getByLabelText(configCopy.defaultBanMinutes) as HTMLInputElement
}

function saveButton(): HTMLButtonElement {
  return screen.getByRole('button', { name: configCopy.save }) as HTMLButtonElement
}

function putCalls(): RecordedRequest[] {
  return recorded.filter((call) => call.method === 'PUT')
}

function getCalls(): RecordedRequest[] {
  return recorded.filter(
    (call) => call.method === 'GET' && call.pathname === '/api/admin/waf/config',
  )
}

beforeEach(() => {
  config = { enabled: true, default_ban_minutes: 60 }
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

describe('ops WAF config section', () => {
  it('loads the saved config, explains local-only scope and resets unsaved edits', async () => {
    renderSection()
    await waitForForm()

    expect(enabledSwitch().getAttribute('aria-checked')).toBe('true')
    expect(minutesInput().value).toBe('60')
    expect(screen.getByText(configCopy.localNoticeTitle)).toBeTruthy()
    expect(screen.getByText(configCopy.localNotice)).toBeTruthy()
    expect(saveButton().disabled).toBe(true)

    fireEvent.change(minutesInput(), { target: { value: '120' } })
    await waitFor(() => expect(saveButton().disabled).toBe(false))
    fireEvent.click(screen.getByRole('button', { name: configCopy.cancel }))
    expect(minutesInput().value).toBe('60')
    expect(saveButton().disabled).toBe(true)
  })

  it('validates the default duration before sending a request', async () => {
    renderSection()
    await waitForForm()

    fireEvent.change(minutesInput(), { target: { value: '0' } })
    fireEvent.click(saveButton())
    expect(await screen.findByText(configCopy.validation.minutesRange)).toBeTruthy()
    expect(putCalls()).toHaveLength(0)

    fireEvent.change(minutesInput(), { target: { value: '1.5' } })
    fireEvent.click(saveButton())
    expect(await screen.findByText(configCopy.validation.minutesFormat)).toBeTruthy()
    expect(putCalls()).toHaveLength(0)
  })

  it('saves the enabled switch and trimmed default duration, toasts and refreshes', async () => {
    renderSection()
    await waitForForm()

    fireEvent.click(enabledSwitch())
    fireEvent.change(minutesInput(), { target: { value: ' 120 ' } })
    fireEvent.click(saveButton())

    await waitFor(() => expect(putCalls()).toHaveLength(1))
    expect(putCalls()[0]?.body).toEqual({ enabled: false, default_ban_minutes: 120 })
    expect(await screen.findByText(configCopy.saved)).toBeTruthy()
    await waitFor(() => expect(getCalls().length).toBeGreaterThanOrEqual(2))
    await waitFor(() => expect(minutesInput().value).toBe('120'))
    expect(enabledSwitch().getAttribute('aria-checked')).toBe('false')
    expect(saveButton().disabled).toBe(true)
  })

  it('maps backend save validation errors to a Chinese toast', async () => {
    saveError = 'default_ban_minutes must be between 1 and 43200'
    saveStatus = 400
    renderSection()
    await waitForForm()

    fireEvent.change(minutesInput(), { target: { value: '61' } })
    fireEvent.click(saveButton())

    expect(await screen.findByText(adminErrors.defaultMinutesInvalid)).toBeTruthy()
    expect(putCalls()).toHaveLength(1)
  })

  it('shows a Chinese load error and retries into the form', async () => {
    loadError = true
    renderSection()

    expect(await screen.findByText(adminErrors.loadConfig)).toBeTruthy()
    expect(screen.getByText(adminCommon.loadError)).toBeTruthy()
    expect(screen.queryByRole('switch', { name: configCopy.enabled })).toBeNull()

    loadError = false
    fireEvent.click(screen.getByRole('button', { name: adminCommon.retry }))
    await waitForForm()
    expect(minutesInput().value).toBe('60')
  })
})
