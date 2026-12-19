import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { copy } from '@/copy'
import { ToastProvider } from '@/ui'

import { SidebarAdsPage } from '../SidebarAdsPage'

const page = copy.pages.adminSidebarAds
const form = page.form

interface AdsFixture {
  images: { image: string; url: string }[]
  texts: { text: string; url: string }[]
  manual_expires: Record<string, number>
  rentable: string[]
}

function emptyAds(): AdsFixture {
  return {
    images: [
      { image: '', url: '' },
      { image: '', url: '' },
      { image: '', url: '' },
    ],
    texts: [
      { text: '', url: '' },
      { text: '', url: '' },
      { text: '', url: '' },
    ],
    manual_expires: {},
    rentable: [],
  }
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

interface RecordedRequest {
  method: string
  url: string
  body: Record<string, unknown> | null
}

let saved: AdsFixture = emptyAds()
let recorded: RecordedRequest[] = []
let failLoad = false
let failSave: string | null = null
let loadGate: Promise<void> | null = null

const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = String(input)
  const method = init?.method ?? 'GET'
  let body: Record<string, unknown> | null = null
  if (init?.body) {
    try {
      body = JSON.parse(String(init.body)) as Record<string, unknown>
    } catch {
      body = null
    }
  }
  recorded.push({ method, url, body })

  if (url === '/api/sidebar-ads' && method === 'GET') {
    if (loadGate) await loadGate
    if (failLoad) return jsonResponse({ success: false, message: 'load failed' }, 500)
    return jsonResponse({ success: true, data: saved })
  }
  if (url === '/api/sidebar-ads' && method === 'PUT') {
    if (failSave) return jsonResponse({ success: false, message: failSave }, 400)
    saved = {
      images: (body?.images as AdsFixture['images']) ?? [],
      texts: (body?.texts as AdsFixture['texts']) ?? [],
      manual_expires: (body?.manual_expires as Record<string, number>) ?? {},
      rentable: (body?.rentable as string[]) ?? [],
    }
    return jsonResponse({ success: true, data: saved })
  }
  return jsonResponse({ success: false, message: 'not found' }, 404)
})

function renderPage() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: 0 } },
  })
  return render(
    <QueryClientProvider client={queryClient}>
      <ToastProvider>
        <SidebarAdsPage />
      </ToastProvider>
    </QueryClientProvider>,
  )
}

function imageGroup(index: number): HTMLElement {
  return screen.getByRole('group', { name: page.slot.image(index) })
}

function textGroup(index: number): HTMLElement {
  return screen.getByRole('group', { name: page.slot.text(index) })
}

async function waitForForm() {
  await screen.findByRole('group', { name: page.slot.image(1) })
}

function saveButton(): HTMLButtonElement {
  return screen.getByRole('button', { name: page.actions.save }) as HTMLButtonElement
}

async function waitForSaveEnabled() {
  await waitFor(() => expect(saveButton().disabled).toBe(false))
}

beforeEach(() => {
  saved = emptyAds()
  recorded = []
  failLoad = false
  failSave = null
  loadGate = null
  fetchMock.mockClear()
  vi.stubGlobal('fetch', fetchMock)
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('ops sidebar ads page', () => {
  it('loads the saved configuration into slot inputs, expiry inputs and rentable switches', async () => {
    const future = Math.floor(Date.parse('2026-12-20T10:00:00+08:00') / 1000)
    saved = {
      ...emptyAds(),
      images: [
        { image: '/ads/a.png', url: '/models' },
        { image: '', url: '' },
        { image: '', url: '' },
      ],
      texts: [{ text: '已保存文案', url: 'https://example.com' }, { text: '', url: '' }, { text: '', url: '' }],
      manual_expires: { image_1: future },
      rentable: ['image_1'],
    }
    renderPage()
    await waitForForm()

    const image = within(imageGroup(1)).getByLabelText(form.image) as HTMLInputElement
    expect(image.value).toBe('/ads/a.png')
    expect((within(imageGroup(1)).getByLabelText(form.url) as HTMLInputElement).value).toBe('/models')
    expect(
      (within(imageGroup(1)).getByLabelText(form.expiresAt) as HTMLInputElement).value,
    ).toMatch(/^2026-12-20T10:00(:00)?$/)
    expect((within(textGroup(1)).getByLabelText(form.text) as HTMLInputElement).value).toBe('已保存文案')
    expect(
      screen.getByRole('switch', { name: form.rentableLabel(page.slot.image(1)) }).getAttribute(
        'aria-checked',
      ),
    ).toBe('true')
    expect(
      screen.getByRole('switch', { name: form.rentableLabel(page.slot.text(2)) }).getAttribute(
        'aria-checked',
      ),
    ).toBe('false')
    // Saved config matches the loaded baseline, so Save stays disabled until edited.
    expect(saveButton().disabled).toBe(true)
  })

  it('shows the loading state until the first response arrives', async () => {
    let release!: () => void
    loadGate = new Promise<void>((resolve) => {
      release = resolve
    })
    renderPage()

    expect(await screen.findByLabelText(copy.pages.adminCommon.loading)).toBeTruthy()
    loadGate = null
    release()

    expect(await screen.findByRole('button', { name: page.actions.save })).toBeTruthy()
  })

  it('shows the empty state notice and preview empty text for an unconfigured site', async () => {
    renderPage()

    expect(await screen.findByText(page.emptyTitle)).toBeTruthy()
    expect(screen.getByText(page.emptyReason)).toBeTruthy()
    expect(screen.getByText(page.emptyNext)).toBeTruthy()
    expect(screen.getByText(page.sections.previewEmpty)).toBeTruthy()
  })

  it('shows a load error and recovers after retrying', async () => {
    failLoad = true
    saved = { ...emptyAds(), texts: [{ text: '重试后出现的文案', url: '' }, { text: '', url: '' }, { text: '', url: '' }] }
    renderPage()

    expect(await screen.findByText(copy.pages.adminCommon.loadError)).toBeTruthy()
    failLoad = false
    fireEvent.click(screen.getByRole('button', { name: copy.pages.adminCommon.retry }))

    await waitForForm()
    const input = within(textGroup(1)).getByLabelText(form.text) as HTMLInputElement
    expect(input.value).toBe('重试后出现的文案')
  })

  it('validates unsafe URLs, text length and past expiry before sending any PUT', async () => {
    renderPage()
    await waitForForm()

    fireEvent.change(within(imageGroup(1)).getByLabelText(form.url), {
      target: { value: '/models' },
    })
    fireEvent.click(saveButton())
    expect(await within(imageGroup(1)).findByText(page.validation.imageUrlRequiredForLink)).toBeTruthy()
    expect(recorded.filter((request) => request.method === 'PUT')).toHaveLength(0)

    fireEvent.change(within(imageGroup(1)).getByLabelText(form.image), {
      target: { value: 'javascript:alert(1)' },
    })
    fireEvent.click(saveButton())
    expect(await within(imageGroup(1)).findByText(page.validation.imageUrlInvalid)).toBeTruthy()
    expect(recorded.filter((request) => request.method === 'PUT')).toHaveLength(0)

    fireEvent.change(within(imageGroup(1)).getByLabelText(form.image), {
      target: { value: '/ads/a.png' },
    })
    fireEvent.change(within(textGroup(1)).getByLabelText(form.text), {
      target: { value: 'x'.repeat(61) },
    })
    fireEvent.click(saveButton())
    expect(await within(textGroup(1)).findByText(page.validation.textTooLong)).toBeTruthy()
    expect(recorded.filter((request) => request.method === 'PUT')).toHaveLength(0)

    fireEvent.change(within(textGroup(1)).getByLabelText(form.text), {
      target: { value: '正常文案' },
    })
    fireEvent.change(within(textGroup(1)).getByLabelText(form.expiresAt), {
      target: { value: '2026-12-18T10:00:00' },
    })
    fireEvent.click(saveButton())
    expect(await within(textGroup(1)).findByText(page.validation.expiresPast)).toBeTruthy()
    expect(recorded.filter((request) => request.method === 'PUT')).toHaveLength(0)
  })

  it('saves trimmed slot data, expiry and rentable slots, toasts success and refreshes the form', async () => {
    renderPage()
    await waitForForm()

    fireEvent.change(within(imageGroup(1)).getByLabelText(form.image), {
      target: { value: ' /ads/a.png ' },
    })
    fireEvent.change(within(imageGroup(1)).getByLabelText(form.url), {
      target: { value: ' https://example.com/promo ' },
    })
    fireEvent.change(within(imageGroup(1)).getByLabelText(form.expiresAt), {
      target: { value: '2026-12-20T10:00:00' },
    })
    fireEvent.change(within(textGroup(1)).getByLabelText(form.text), {
      target: { value: ' 限时优惠 ' },
    })
    fireEvent.click(screen.getByRole('switch', { name: form.rentableLabel(page.slot.image(2)) }))
    await waitForSaveEnabled()
    fireEvent.click(saveButton())

    await waitFor(() =>
      expect(recorded.find((request) => request.method === 'PUT')).toMatchObject({
        url: '/api/sidebar-ads',
        body: {
          images: [
            { image: '/ads/a.png', url: 'https://example.com/promo' },
            { image: '', url: '' },
            { image: '', url: '' },
          ],
          texts: [
            { text: '限时优惠', url: '' },
            { text: '', url: '' },
            { text: '', url: '' },
          ],
          manual_expires: {
            image_1: Math.floor(Date.parse('2026-12-20T10:00:00+08:00') / 1000),
          },
          rentable: ['image_2'],
        },
      }),
    )
    await waitFor(() => expect(screen.getByText(page.toast.saved)).toBeTruthy())
    await waitFor(() => expect(saveButton().disabled).toBe(true))
    // The refreshed GET returns the saved config, so the form keeps the
    // trimmed values and the preview renders the text slot.
    expect((within(textGroup(1)).getByLabelText(form.text) as HTMLInputElement).value).toBe(
      '限时优惠',
    )
    expect(within(screen.getByRole('region', { name: copy.ads.region })).getByText('限时优惠')).toBeTruthy()
  })

  it('previews the live form: rentable empty slots show the placeholder before saving', async () => {
    renderPage()
    await waitForForm()

    fireEvent.change(within(textGroup(1)).getByLabelText(form.text), {
      target: { value: '预览文案' },
    })
    expect(await screen.findByText('预览文案')).toBeTruthy()
    expect(screen.queryByText(copy.ads.rentable)).toBeNull()

    fireEvent.click(screen.getByRole('switch', { name: form.rentableLabel(page.slot.image(1)) }))
    expect(await screen.findByText(copy.ads.rentable)).toBeTruthy()
  })

  it('keeps the form values and toasts a translated server error when saving fails', async () => {
    failSave = 'Sidebar ads image slot #1 has an invalid or unsafe image URL'
    renderPage()
    await waitForForm()

    fireEvent.change(within(imageGroup(1)).getByLabelText(form.image), {
      target: { value: '/ads/a.png' },
    })
    await waitForSaveEnabled()
    fireEvent.click(saveButton())

    expect(await screen.findByText(page.errors.imageUrlInvalid)).toBeTruthy()
    expect((within(imageGroup(1)).getByLabelText(form.image) as HTMLInputElement).value).toBe(
      '/ads/a.png',
    )
    expect(screen.queryByText(page.toast.saved)).toBeNull()
  })

  it('resets unsaved edits back to the loaded baseline', async () => {
    saved = {
      ...emptyAds(),
      texts: [{ text: '原始文案', url: '' }, { text: '', url: '' }, { text: '', url: '' }],
    }
    renderPage()
    await waitForForm()
    const input = within(textGroup(1)).getByLabelText(form.text) as HTMLInputElement
    expect(input.value).toBe('原始文案')

    fireEvent.change(input, { target: { value: '改过的文案' } })
    await waitForSaveEnabled()
    fireEvent.click(screen.getByRole('button', { name: page.actions.reset }))

    expect(input.value).toBe('原始文案')
    expect(saveButton().disabled).toBe(true)
  })
})
