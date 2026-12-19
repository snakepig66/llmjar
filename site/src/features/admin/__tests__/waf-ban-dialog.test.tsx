import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { copy } from '@/copy'
import { ToastProvider } from '@/ui'

import { WafBanDialog } from '../WafBanDialog'

const dialog = copy.pages.adminWaf.bans.createDialog
const adminErrors = copy.pages.adminWaf.errors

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

let recorded: RecordedRequest[] = []
let banError: string | null = null
let banStatus = 400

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

  if (method === 'POST' && parsed.pathname === '/api/admin/waf/bans') {
    if (banError) return jsonResponse({ success: false, message: banError }, banStatus)
    return jsonResponse({
      success: true,
      data: {
        id: 80,
        ip: body?.ip,
        reason: body?.reason,
        minutes: body?.minutes ?? 90,
        expires_at: 1_760_010_000,
        created_by: 1,
        created_at: 1_760_000_000,
        lifted_at: 0,
        lifted_by: 0,
        status: 'active',
      },
    })
  }

  return jsonResponse({ success: false, message: 'not found' }, 404)
})

function renderDialog(defaultMinutes: number | null = 90) {
  const onClose = vi.fn()
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: 0 } },
  })
  render(
    <QueryClientProvider client={queryClient}>
      <ToastProvider>
        <WafBanDialog defaultMinutes={defaultMinutes} onClose={onClose} />
      </ToastProvider>
    </QueryClientProvider>,
  )
  return { onClose }
}

function ipInput(): HTMLInputElement {
  return screen.getByLabelText(dialog.ip) as HTMLInputElement
}

function minutesInput(): HTMLInputElement {
  return screen.getByLabelText(dialog.minutes) as HTMLInputElement
}

function reasonInput(): HTMLTextAreaElement {
  return screen.getByLabelText(dialog.reason) as HTMLTextAreaElement
}

function confirmButton(): HTMLButtonElement {
  return screen.getByRole('button', { name: dialog.confirm }) as HTMLButtonElement
}

function postCalls(): RecordedRequest[] {
  return recorded.filter((call) => call.method === 'POST')
}

beforeEach(() => {
  recorded = []
  banError = null
  banStatus = 400
  fetchMock.mockClear()
  vi.stubGlobal('fetch', fetchMock)
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('WAF create ban dialog', () => {
  it('shows the configured default duration and falls back to generic wording when unknown', () => {
    renderDialog(120)
    expect(screen.getByText(dialog.minutesHint(120))).toBeTruthy()
    expect(minutesInput().placeholder).toBe(dialog.minutesPlaceholder(120))
    cleanup()

    renderDialog(null)
    expect(screen.getByText(dialog.minutesHintUnknown)).toBeTruthy()
    expect(minutesInput().placeholder).toBe(dialog.minutesPlaceholderUnknown)
  })

  it('validates the IP, duration and reason before sending any request', async () => {
    renderDialog(90)

    fireEvent.click(confirmButton())
    expect(await screen.findByText(dialog.validation.ipRequired)).toBeTruthy()
    expect(screen.getByText(dialog.validation.reasonRequired)).toBeTruthy()
    expect(postCalls()).toHaveLength(0)

    fireEvent.change(ipInput(), { target: { value: '203.0.113.10/24' } })
    fireEvent.change(minutesInput(), { target: { value: '0' } })
    fireEvent.change(reasonInput(), { target: { value: '   ' } })
    fireEvent.click(confirmButton())
    expect(await screen.findByText(dialog.validation.ipInvalid)).toBeTruthy()
    expect(screen.getByText(dialog.validation.minutesRange)).toBeTruthy()
    expect(screen.getByText(dialog.validation.reasonRequired)).toBeTruthy()
    expect(postCalls()).toHaveLength(0)

    fireEvent.change(ipInput(), { target: { value: '203.0.113.10:80' } })
    fireEvent.change(minutesInput(), { target: { value: '60.5' } })
    fireEvent.change(reasonInput(), { target: { value: '理'.repeat(256) } })
    fireEvent.click(confirmButton())
    expect(await screen.findByText(dialog.validation.ipInvalid)).toBeTruthy()
    expect(screen.getByText(dialog.validation.minutesFormat)).toBeTruthy()
    expect(screen.getByText(dialog.validation.reasonTooLong)).toBeTruthy()
    expect(postCalls()).toHaveLength(0)
  })

  it('submits a trimmed reason, omits blank minutes, toasts and closes', async () => {
    const { onClose } = renderDialog(90)

    fireEvent.change(ipInput(), { target: { value: '2001:db8::10' } })
    fireEvent.change(reasonInput(), { target: { value: '  异常高频请求  ' } })
    fireEvent.click(confirmButton())

    await waitFor(() => expect(postCalls()).toHaveLength(1))
    expect(postCalls()[0]?.body).toEqual({ ip: '2001:db8::10', reason: '异常高频请求' })
    expect(await screen.findByText(dialog.toast)).toBeTruthy()
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
  })

  it('submits the explicit duration when provided', async () => {
    const { onClose } = renderDialog(90)

    fireEvent.change(ipInput(), { target: { value: '203.0.113.20' } })
    fireEvent.change(minutesInput(), { target: { value: ' 120 ' } })
    fireEvent.change(reasonInput(), { target: { value: '扫描端口' } })
    fireEvent.click(confirmButton())

    await waitFor(() => expect(postCalls()).toHaveLength(1))
    expect(postCalls()[0]?.body).toEqual({
      ip: '203.0.113.20',
      minutes: 120,
      reason: '扫描端口',
    })
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
  })

  it('maps a 409 already-banned conflict to the IP field and keeps the dialog open', async () => {
    banError = 'IP is already banned'
    banStatus = 409
    const { onClose } = renderDialog(90)

    fireEvent.change(ipInput(), { target: { value: '203.0.113.10' } })
    fireEvent.change(reasonInput(), { target: { value: '异常高频请求' } })
    fireEvent.click(confirmButton())

    expect(await screen.findByText(adminErrors.alreadyBanned)).toBeTruthy()
    expect(postCalls()).toHaveLength(1)
    expect(onClose).not.toHaveBeenCalled()
    expect(screen.queryByText(dialog.toast)).toBeNull()

    fireEvent.change(ipInput(), { target: { value: '203.0.113.11' } })
    await waitFor(() => expect(screen.queryByText(adminErrors.alreadyBanned)).toBeNull())
  })

  it('shows backend validation and server failures inline in Chinese and keeps the dialog open', async () => {
    banError = 'Invalid WAF ban payload'
    banStatus = 400
    const { onClose } = renderDialog(90)

    fireEvent.change(ipInput(), { target: { value: '203.0.113.10' } })
    fireEvent.change(reasonInput(), { target: { value: '异常高频请求' } })
    fireEvent.click(confirmButton())

    expect(await screen.findByText(adminErrors.invalidBody)).toBeTruthy()
    expect(onClose).not.toHaveBeenCalled()

    banError = 'Failed to create IP ban'
    banStatus = 500
    fireEvent.click(confirmButton())

    expect(await screen.findByText(adminErrors.actionFailed)).toBeTruthy()
    expect(postCalls()).toHaveLength(2)
    expect(onClose).not.toHaveBeenCalled()
    expect(screen.queryByText(dialog.toast)).toBeNull()
  })
})
