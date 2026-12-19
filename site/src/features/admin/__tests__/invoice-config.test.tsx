import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { copy } from '@/copy'
import { ToastProvider } from '@/ui'

import { InvoiceConfigSection } from '../InvoiceConfigSection'

const configCopy = copy.pages.adminInvoices.config
const validation = configCopy.validation
const adminErrors = copy.pages.adminInvoices.errors
const adminCommon = copy.pages.adminCommon

interface RawKind {
  code: string
  name: string
  tax_rate_bps: number
}

interface RawConfig {
  enabled: boolean
  min_amount_cents: number
  email_required: boolean
  kinds: RawKind[]
}

const defaultConfig: RawConfig = {
  enabled: true,
  min_amount_cents: 10000,
  email_required: false,
  kinds: [
    { code: 'vat_normal', name: '增值税普通发票', tax_rate_bps: 600 },
    { code: 'vat_special', name: '增值税专用发票', tax_rate_bps: 1300 },
  ],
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

  if (method === 'GET' && parsed.pathname === '/api/admin/invoices/config') {
    if (loadError) return jsonResponse({ success: false, message: 'load failed' }, 500)
    return jsonResponse({ success: true, data: config })
  }

  if (method === 'PUT' && parsed.pathname === '/api/admin/invoices/config') {
    if (saveError) return jsonResponse({ success: false, message: saveError }, saveStatus)
    config = {
      enabled: body?.enabled === true,
      min_amount_cents: Number(body?.min_amount_cents ?? 0),
      email_required: body?.email_required === true,
      kinds: Array.isArray(body?.kinds) ? (body.kinds as RawKind[]) : [],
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
        <InvoiceConfigSection />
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

function kindGroup(position: number): HTMLElement {
  return screen.getByRole('group', { name: configCopy.kindRow(position) })
}

function fieldValue(position: number, label: string): string {
  return (within(kindGroup(position)).getByLabelText(label) as HTMLInputElement).value
}

function putCalls(): RecordedRequest[] {
  return recorded.filter((call) => call.method === 'PUT')
}

function getCalls(): RecordedRequest[] {
  return recorded.filter(
    (call) => call.method === 'GET' && call.pathname === '/api/admin/invoices/config',
  )
}

beforeEach(() => {
  config = defaultConfig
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

describe('ops invoice config section', () => {
  it('loads saved switches, minimum amount and kind rows and resets edits', async () => {
    renderSection()
    await waitForForm()

    expect(
      screen.getByRole('switch', { name: configCopy.enabled }).getAttribute('aria-checked'),
    ).toBe('true')
    expect(
      screen
        .getByRole('switch', { name: configCopy.emailRequired })
        .getAttribute('aria-checked'),
    ).toBe('false')
    expect((screen.getByLabelText(configCopy.minAmount) as HTMLInputElement).value).toBe('100')
    expect(screen.getByText(configCopy.kindCount(2))).toBeTruthy()

    expect(fieldValue(1, configCopy.code)).toBe('vat_normal')
    expect(fieldValue(1, configCopy.name)).toBe('增值税普通发票')
    expect(fieldValue(1, configCopy.taxRate)).toBe('6')
    expect(fieldValue(2, configCopy.code)).toBe('vat_special')
    expect(fieldValue(2, configCopy.taxRate)).toBe('13')
    expect(saveButton().disabled).toBe(true)

    fireEvent.click(screen.getByRole('switch', { name: configCopy.enabled }))
    fireEvent.click(screen.getByRole('switch', { name: configCopy.emailRequired }))
    fireEvent.change(screen.getByLabelText(configCopy.minAmount), {
      target: { value: '99' },
    })
    expect(
      screen.getByRole('switch', { name: configCopy.enabled }).getAttribute('aria-checked'),
    ).toBe('false')
    await waitFor(() => expect(saveButton().disabled).toBe(false))

    fireEvent.click(screen.getByRole('button', { name: configCopy.cancel }))
    expect(
      screen.getByRole('switch', { name: configCopy.enabled }).getAttribute('aria-checked'),
    ).toBe('true')
    expect(
      screen
        .getByRole('switch', { name: configCopy.emailRequired })
        .getAttribute('aria-checked'),
    ).toBe('false')
    expect((screen.getByLabelText(configCopy.minAmount) as HTMLInputElement).value).toBe('100')
    expect(saveButton().disabled).toBe(true)
  })

  it('validates the minimum and kind rows before saving', async () => {
    renderSection()
    await waitForForm()

    fireEvent.change(screen.getByLabelText(configCopy.minAmount), {
      target: { value: '-1' },
    })
    fireEvent.change(within(kindGroup(1)).getByLabelText(configCopy.taxRate), {
      target: { value: '50.01' },
    })
    fireEvent.change(within(kindGroup(2)).getByLabelText(configCopy.code), {
      target: { value: 'vat_normal' },
    })
    fireEvent.change(within(kindGroup(2)).getByLabelText(configCopy.name), {
      target: { value: '名'.repeat(51) },
    })
    fireEvent.click(saveButton())

    expect(await screen.findByText(validation.minNegative)).toBeTruthy()
    expect(screen.getByText(validation.taxRateRange(1))).toBeTruthy()
    expect(screen.getByText(validation.codeDuplicate(2, 'vat_normal'))).toBeTruthy()
    expect(screen.getByText(validation.nameTooLong(2))).toBeTruthy()
    expect(putCalls()).toHaveLength(0)
  })

  it('adds and removes kinds and saves trimmed codes, names and exact rates', async () => {
    renderSection()
    await waitForForm()

    fireEvent.click(screen.getByRole('button', { name: configCopy.addKind }))
    expect(screen.getByText(configCopy.kindCount(3))).toBeTruthy()
    fireEvent.change(within(kindGroup(3)).getByLabelText(configCopy.code), {
      target: { value: ' special ' },
    })
    fireEvent.change(within(kindGroup(3)).getByLabelText(configCopy.name), {
      target: { value: ' 定额发票 ' },
    })
    fireEvent.change(within(kindGroup(3)).getByLabelText(configCopy.taxRate), {
      target: { value: '13.5' },
    })
    fireEvent.click(saveButton())

    await waitFor(() => expect(putCalls()).toHaveLength(1))
    expect(putCalls()[0]?.body).toEqual({
      enabled: true,
      min_amount_cents: 10000,
      email_required: false,
      kinds: [
        { code: 'vat_normal', name: '增值税普通发票', tax_rate_bps: 600 },
        { code: 'vat_special', name: '增值税专用发票', tax_rate_bps: 1300 },
        { code: 'special', name: '定额发票', tax_rate_bps: 1350 },
      ],
    })
    expect(await screen.findByText(configCopy.saved)).toBeTruthy()
    await waitFor(() => expect(getCalls().length).toBeGreaterThanOrEqual(2))
    await waitFor(() => {
      expect(fieldValue(3, configCopy.code)).toBe('special')
      expect(fieldValue(3, configCopy.name)).toBe('定额发票')
      expect(fieldValue(3, configCopy.taxRate)).toBe('13.5')
    })
    expect(screen.getByText(configCopy.kindCount(3))).toBeTruthy()
    expect(saveButton().disabled).toBe(true)

    fireEvent.click(screen.getByRole('button', { name: configCopy.removeKindLabel(2) }))
    expect(screen.getByText(configCopy.kindCount(2))).toBeTruthy()
    expect(fieldValue(2, configCopy.code)).toBe('special')
    fireEvent.click(saveButton())

    await waitFor(() => expect(putCalls()).toHaveLength(2))
    expect(putCalls()[1]?.body).toEqual({
      enabled: true,
      min_amount_cents: 10000,
      email_required: false,
      kinds: [
        { code: 'vat_normal', name: '增值税普通发票', tax_rate_bps: 600 },
        { code: 'special', name: '定额发票', tax_rate_bps: 1350 },
      ],
    })
  })

  it('toggles the enabled and email switches and submits exact decimal cents', async () => {
    renderSection()
    await waitForForm()

    fireEvent.click(screen.getByRole('switch', { name: configCopy.enabled }))
    fireEvent.click(screen.getByRole('switch', { name: configCopy.emailRequired }))
    fireEvent.change(screen.getByLabelText(configCopy.minAmount), {
      target: { value: '123.45' },
    })
    fireEvent.click(saveButton())

    await waitFor(() => expect(putCalls()).toHaveLength(1))
    expect(putCalls()[0]?.body).toMatchObject({
      enabled: false,
      min_amount_cents: 12345,
      email_required: true,
    })
    expect(await screen.findByText(configCopy.saved)).toBeTruthy()
  })

  it('maps a backend save failure to a Chinese toast', async () => {
    saveError = 'kinds must not exceed 20 entries'
    saveStatus = 400
    renderSection()
    await waitForForm()

    fireEvent.change(screen.getByLabelText(configCopy.minAmount), {
      target: { value: '200' },
    })
    fireEvent.click(saveButton())

    expect(await screen.findByText(adminErrors.tooManyKinds)).toBeTruthy()
    expect(putCalls()).toHaveLength(1)
  })

  it('shows the empty kinds hint and can add the first kind', async () => {
    config = { ...defaultConfig, kinds: [] }
    renderSection()
    await waitForForm()

    expect(screen.getByText(configCopy.kindsEmpty)).toBeTruthy()
    expect(screen.getByText(configCopy.kindCount(0))).toBeTruthy()
    expect(screen.queryByRole('group')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: configCopy.addKind }))
    expect(screen.getByRole('group', { name: configCopy.kindRow(1) })).toBeTruthy()
    expect(screen.getByText(configCopy.kindCount(1))).toBeTruthy()
    expect(screen.queryByText(configCopy.kindsEmpty)).toBeNull()
  })

  it('disables adding kinds once 20 kinds are configured', async () => {
    config = {
      ...defaultConfig,
      kinds: Array.from({ length: 20 }, (_, index) => ({
        code: `kind_${index}`,
        name: `类型 ${index + 1}`,
        tax_rate_bps: 600,
      })),
    }
    renderSection()
    await waitForForm()

    expect(
      (screen.getByRole('button', { name: configCopy.addKind }) as HTMLButtonElement).disabled,
    ).toBe(true)
    expect(screen.getByText(configCopy.kindCount(20))).toBeTruthy()
  })

  it('shows a load error and retries into the form', async () => {
    loadError = true
    renderSection()

    expect(await screen.findByText(adminCommon.loadError)).toBeTruthy()
    loadError = false
    fireEvent.click(screen.getByRole('button', { name: adminCommon.retry }))

    await waitForForm()
    expect((screen.getByLabelText(configCopy.minAmount) as HTMLInputElement).value).toBe('100')
  })
})
