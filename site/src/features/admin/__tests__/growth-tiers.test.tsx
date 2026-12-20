import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { copy } from '@/copy'
import { formatCount } from '@/features/console/format'
import { ToastProvider } from '@/ui'

import { GrowthTiersOpsPage } from '../GrowthTiersOpsPage'

const page = copy.pages.adminGrowth
const fields = page.fields
const validation = page.validation
const errors = page.errors
const adminCommon = copy.pages.adminCommon
const adjust = page.adjust
const medalsCopy = page.medals

interface RawTier {
  level: number
  name: string
  min_growth: number
  benefits: string
}

const defaultTiers: RawTier[] = [
  { level: 1, name: 'Lv.1', min_growth: 0, benefits: '' },
  { level: 2, name: 'Lv.2', min_growth: 100, benefits: '专属客服' },
  { level: 3, name: 'Lv.3', min_growth: 500, benefits: '' },
]

const twentyTiers: RawTier[] = Array.from({ length: 20 }, (_, index) => ({
  level: index + 1,
  name: `Lv.${index + 1}`,
  min_growth: index * 100,
  benefits: '',
}))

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

let tiers: RawTier[] = []
let loadError = false
let saveError: string | null = null
let saveStatus = 400
let adjustError: string | null = null
let adjustStatus = 200
let adjustGrowth = 400
let medals: Array<Record<string, unknown>> = []
let medalSaveError: string | null = null
let recorded: RecordedRequest[] = []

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

  if (method === 'GET' && parsed.pathname === '/api/growth/tiers') {
    if (loadError) {
      return jsonResponse({ success: false, message: 'Failed to load growth tiers' }, 500)
    }
    return jsonResponse({ success: true, data: { tiers } })
  }

  if (method === 'PUT' && parsed.pathname === '/api/growth/tiers') {
    if (saveError) return jsonResponse({ success: false, message: saveError }, saveStatus)
    const next = Array.isArray(body?.tiers)
      ? (body?.tiers as RawTier[]).map((tier) => ({
          level: Number(tier.level),
          name: String(tier.name),
          min_growth: Number(tier.min_growth),
          benefits: String(tier.benefits ?? ''),
        }))
      : []
    tiers = [...next].sort((left, right) => left.level - right.level)
    return jsonResponse({ success: true, data: { tiers } })
  }

  if (method === 'GET' && parsed.pathname === '/api/growth/medals') {
    return jsonResponse({ success: true, data: { medals } })
  }

  if (method === 'PUT' && parsed.pathname === '/api/growth/medals') {
    if (medalSaveError) {
      return jsonResponse({ success: false, message: medalSaveError }, 400)
    }
    const next = Array.isArray(body?.medals)
      ? (body?.medals as Array<Record<string, unknown>>).map((medal) => ({
          code: String(medal.code),
          name: String(medal.name),
          description: String(medal.description ?? ''),
          icon: String(medal.icon ?? ''),
          min_growth: Number(medal.min_growth ?? 0),
          sort: Number(medal.sort ?? 0),
          enabled: medal.enabled === true,
        }))
      : []
    medals = next
    return jsonResponse({ success: true, data: { medals } })
  }

  if (method === 'POST' && parsed.pathname === '/api/growth/adjust') {
    if (adjustError) {
      return jsonResponse({ success: false, message: adjustError }, adjustStatus)
    }
    return jsonResponse({
      success: true,
      data: {
        user_id: Number(body?.user_id ?? 0),
        growth: adjustGrowth,
        delta: Number(body?.delta ?? 0),
        ref: 'growth:test',
      },
    })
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
        <GrowthTiersOpsPage />
      </ToastProvider>
    </QueryClientProvider>,
  )
}

function rowGroup(index: number): HTMLElement {
  return screen.getByRole('group', { name: page.rowLabel(index) })
}

function input(index: number, label: string): HTMLInputElement | HTMLTextAreaElement {
  return within(rowGroup(index)).getByLabelText(label) as
    | HTMLInputElement
    | HTMLTextAreaElement
}

function addButton(): HTMLButtonElement {
  return screen.getByRole('button', { name: page.add }) as HTMLButtonElement
}

function saveButton(): HTMLButtonElement {
  return screen.getByRole('button', { name: page.save }) as HTMLButtonElement
}

function resetButton(): HTMLButtonElement {
  return screen.getByRole('button', { name: page.cancel }) as HTMLButtonElement
}

function removeButton(index: number, name: string): HTMLButtonElement {
  return within(rowGroup(index)).getByRole('button', {
    name: page.removeLabel(index, name),
  }) as HTMLButtonElement
}

function adjustInput(label: string): HTMLInputElement | HTMLTextAreaElement {
  return screen.getByLabelText(label) as HTMLInputElement | HTMLTextAreaElement
}

function submitAdjust(): HTMLButtonElement {
  return screen.getByRole('button', { name: adjust.submit }) as HTMLButtonElement
}

function postAdjustCalls(): RecordedRequest[] {
  return recorded.filter(
    (call) => call.method === 'POST' && call.pathname === '/api/growth/adjust',
  )
}

function putCalls(): RecordedRequest[] {
  return recorded.filter(
    (call) => call.method === 'PUT' && call.pathname === '/api/growth/tiers',
  )
}

async function waitForRows(count: number) {
  await screen.findByRole('heading', { name: page.title })
  await waitFor(() => {
    expect(screen.getAllByRole('group')).toHaveLength(count)
  })
}

async function waitForEmpty() {
  await screen.findByRole('heading', { name: page.title })
  await screen.findByText(page.emptyTitle)
}

beforeEach(() => {
  tiers = defaultTiers
  loadError = false
  saveError = null
  saveStatus = 400
  adjustError = null
  adjustStatus = 200
  adjustGrowth = 400
  medals = []
  medalSaveError = null
  recorded = []
  fetchMock.mockClear()
  vi.stubGlobal('fetch', fetchMock)
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('ops growth tiers page', () => {
  it('loads tiers into editable rows and explains display-only benefits', async () => {
    renderPage()
    await waitForRows(3)

    expect(screen.getByRole('heading', { name: page.title })).toBeTruthy()
    expect(screen.getByText(page.lead)).toBeTruthy()
    expect(screen.getByText(page.noticeTitle)).toBeTruthy()
    expect(screen.getByText(page.notice)).toBeTruthy()
    expect(screen.getByText(page.sourceNotice)).toBeTruthy()
    expect(screen.getByText(page.count(3))).toBeTruthy()

    expect(input(1, fields.level).value).toBe('1')
    expect(input(1, fields.name).value).toBe('Lv.1')
    expect(input(1, fields.minGrowth).value).toBe('0')
    expect(input(1, fields.benefits).value).toBe('')
    expect(input(2, fields.level).value).toBe('2')
    expect(input(2, fields.minGrowth).value).toBe('100')
    expect(input(2, fields.benefits).value).toBe('专属客服')
    expect(input(3, fields.minGrowth).value).toBe('500')

    expect(within(rowGroup(1)).getByText(fields.levelHint)).toBeTruthy()
    expect(within(rowGroup(1)).getByText(fields.minGrowthHint)).toBeTruthy()

    expect(saveButton().disabled).toBe(true)
    expect(addButton().disabled).toBe(false)
    expect(removeButton(1, 'Lv.1').disabled).toBe(false)
  })

  it('adds a tier, validates min growth before sending, then saves and refreshes', async () => {
    renderPage()
    await waitForRows(3)

    fireEvent.click(addButton())
    await waitFor(() => expect(screen.getAllByRole('group')).toHaveLength(4))
    expect(screen.getByText(page.count(4))).toBeTruthy()
    expect(input(4, fields.level).value).toBe('4')
    expect(input(4, fields.name).value).toBe('Lv.4')
    expect(input(4, fields.minGrowth).value).toBe('')
    expect(saveButton().disabled).toBe(false)

    // 新增档位未填所需成长值：前端校验拦截，不发送请求。
    fireEvent.click(saveButton())
    expect(await within(rowGroup(4)).findByText(validation.minGrowthFormat)).toBeTruthy()
    expect(putCalls()).toHaveLength(0)

    fireEvent.change(input(4, fields.minGrowth), { target: { value: '1000' } })
    expect(within(rowGroup(4)).queryByText(validation.minGrowthFormat)).toBeNull()
    fireEvent.click(saveButton())

    await waitFor(() => expect(putCalls()).toHaveLength(1))
    expect(putCalls()[0]?.body).toEqual({
      tiers: [
        { level: 1, name: 'Lv.1', min_growth: 0, benefits: '' },
        { level: 2, name: 'Lv.2', min_growth: 100, benefits: '专属客服' },
        { level: 3, name: 'Lv.3', min_growth: 500, benefits: '' },
        { level: 4, name: 'Lv.4', min_growth: 1000, benefits: '' },
      ],
    })

    expect(await screen.findByText(page.saved)).toBeTruthy()
    await waitFor(() => expect(saveButton().disabled).toBe(true))
    expect(screen.getAllByRole('group')).toHaveLength(4)
    expect(input(4, fields.minGrowth).value).toBe('1000')
  })

  it('blocks saving when the first tier does not start at 0 and resets unsaved edits', async () => {
    renderPage()
    await waitForRows(3)

    fireEvent.change(input(1, fields.minGrowth), { target: { value: '5' } })
    expect(saveButton().disabled).toBe(false)
    fireEvent.click(saveButton())
    expect(await within(rowGroup(1)).findByText(validation.minGrowthFirst)).toBeTruthy()
    expect(putCalls()).toHaveLength(0)

    fireEvent.click(resetButton())
    expect(input(1, fields.minGrowth).value).toBe('0')
    expect(within(rowGroup(1)).queryByText(validation.minGrowthFirst)).toBeNull()
    expect(saveButton().disabled).toBe(true)
  })

  it('blocks duplicate levels and out-of-order levels', async () => {
    renderPage()
    await waitForRows(3)

    fireEvent.change(input(2, fields.level), { target: { value: '1' } })
    fireEvent.click(saveButton())
    expect(
      await within(rowGroup(2)).findByText(validation.levelDuplicate(1)),
    ).toBeTruthy()
    expect(putCalls()).toHaveLength(0)

    fireEvent.click(resetButton())
    fireEvent.change(input(2, fields.level), { target: { value: '5' } })
    fireEvent.change(input(3, fields.level), { target: { value: '3' } })
    fireEvent.click(saveButton())
    expect(await within(rowGroup(3)).findByText(validation.levelOrder)).toBeTruthy()
    expect(putCalls()).toHaveLength(0)
  })

  it('blocks non-increasing min growth and trims text fields when saving', async () => {
    renderPage()
    await waitForRows(3)

    fireEvent.change(input(3, fields.minGrowth), { target: { value: '100' } })
    fireEvent.click(saveButton())
    expect(
      await within(rowGroup(3)).findByText(validation.minGrowthOrder),
    ).toBeTruthy()
    expect(putCalls()).toHaveLength(0)

    fireEvent.change(input(3, fields.minGrowth), { target: { value: '500' } })
    fireEvent.change(input(2, fields.name), { target: { value: '  青铜会员  ' } })
    fireEvent.change(input(2, fields.benefits), { target: { value: '  专属客服  ' } })
    fireEvent.click(saveButton())

    await waitFor(() => expect(putCalls()).toHaveLength(1))
    expect(putCalls()[0]?.body).toMatchObject({
      tiers: [
        { level: 1, name: 'Lv.1', min_growth: 0, benefits: '' },
        { level: 2, name: '青铜会员', min_growth: 100, benefits: '专属客服' },
        { level: 3, name: 'Lv.3', min_growth: 500, benefits: '' },
      ],
    })
  })

  it('removes a tier, keeps the first tier rule after removal, and restores via reset', async () => {
    renderPage()
    await waitForRows(3)

    fireEvent.click(removeButton(3, 'Lv.3'))
    await waitFor(() => expect(screen.getAllByRole('group')).toHaveLength(2))
    expect(screen.getByText(page.count(2))).toBeTruthy()
    expect(saveButton().disabled).toBe(false)

    fireEvent.click(resetButton())
    await waitFor(() => expect(screen.getAllByRole('group')).toHaveLength(3))
    expect(screen.getByText(page.count(3))).toBeTruthy()
    expect(saveButton().disabled).toBe(true)

    // 删掉第一档后，新的第一档所需成长值不是 0，保存被拦截。
    fireEvent.click(removeButton(1, 'Lv.1'))
    await waitFor(() => expect(screen.getAllByRole('group')).toHaveLength(2))
    fireEvent.click(saveButton())
    expect(await within(rowGroup(1)).findByText(validation.minGrowthFirst)).toBeTruthy()
    expect(putCalls()).toHaveLength(0)
  })

  it('disables adding once 20 tiers are configured', async () => {
    tiers = twentyTiers
    renderPage()
    await waitForRows(20)

    expect(screen.getByText(page.count(20))).toBeTruthy()
    expect(screen.getByText(page.limitReached)).toBeTruthy()
    expect(addButton().disabled).toBe(true)
    expect(saveButton().disabled).toBe(true)
  })

  it('shows an empty state and lets the operator add the first tier at min growth 0', async () => {
    tiers = []
    renderPage()
    await waitForEmpty()

    expect(screen.getByText(page.emptyTitle)).toBeTruthy()
    expect(screen.getByText(page.emptyReason)).toBeTruthy()
    expect(screen.getByText(page.emptyNext)).toBeTruthy()
    expect(addButton().disabled).toBe(false)
    expect(saveButton().disabled).toBe(true)

    fireEvent.click(addButton())
    await waitFor(() => expect(screen.getAllByRole('group')).toHaveLength(1))
    expect(input(1, fields.level).value).toBe('1')
    expect(input(1, fields.name).value).toBe('Lv.1')
    expect(input(1, fields.minGrowth).value).toBe('0')
    expect(saveButton().disabled).toBe(false)

    fireEvent.click(saveButton())
    await waitFor(() => expect(putCalls()).toHaveLength(1))
    expect(putCalls()[0]?.body).toEqual({
      tiers: [{ level: 1, name: 'Lv.1', min_growth: 0, benefits: '' }],
    })
    expect(await screen.findByText(page.saved)).toBeTruthy()
  })

  it('shows the load error with retry and recovers', async () => {
    loadError = true
    renderPage()

    expect(await screen.findByText(adminCommon.loadError)).toBeTruthy()
    expect(screen.getByText(errors.loadTiers)).toBeTruthy()
    expect(addButton().disabled).toBe(true)
    expect(screen.queryAllByRole('group')).toHaveLength(0)

    loadError = false
    fireEvent.click(screen.getByRole('button', { name: adminCommon.retry }))
    await waitFor(() => expect(screen.getAllByRole('group')).toHaveLength(3))
    expect(addButton().disabled).toBe(false)
  })

  it('maps a save failure to a Chinese toast and keeps the edited form', async () => {
    saveError = 'name at index 2 must not exceed 50 characters'
    saveStatus = 400
    renderPage()
    await waitForRows(3)

    fireEvent.change(input(2, fields.name), { target: { value: '青铜会员' } })
    fireEvent.click(saveButton())

    expect(await screen.findByText(errors.nameTooLong)).toBeTruthy()
    expect(putCalls()).toHaveLength(1)
    expect(input(2, fields.name).value).toBe('青铜会员')
    await waitFor(() => expect(saveButton().disabled).toBe(false))
  })

  it('maps a server-side save failure without exposing the English message', async () => {
    saveError = 'Failed to save growth tiers'
    saveStatus = 500
    renderPage()
    await waitForRows(3)

    fireEvent.change(input(2, fields.name), { target: { value: '青铜会员' } })
    fireEvent.click(saveButton())

    expect(await screen.findByText(errors.saveFailed)).toBeTruthy()
    expect(screen.queryByText('Failed to save growth tiers')).toBeNull()
  })
})

describe('ops growth adjustment', () => {
  it('submits an adjustment, reports the new total and clears the form', async () => {
    renderPage()
    await waitForRows(3)

    fireEvent.change(adjustInput(adjust.userId), { target: { value: ' 42 ' } })
    fireEvent.change(adjustInput(adjust.delta), { target: { value: '100' } })
    fireEvent.change(adjustInput(adjust.reason), {
      target: { value: ' 活动补发 ' },
    })
    fireEvent.click(submitAdjust())

    await screen.findByText(adjust.success(formatCount(adjustGrowth)))

    expect(postAdjustCalls()).toHaveLength(1)
    expect(postAdjustCalls()[0]?.body).toEqual({
      user_id: 42,
      delta: 100,
      reason: '活动补发',
    })
    expect((adjustInput(adjust.userId) as HTMLInputElement).value).toBe('')
    expect((adjustInput(adjust.delta) as HTMLInputElement).value).toBe('')
    expect((adjustInput(adjust.reason) as HTMLTextAreaElement).value).toBe('')
  })

  it('blocks an invalid adjustment before sending it', async () => {
    renderPage()
    await waitForRows(3)

    fireEvent.change(adjustInput(adjust.userId), { target: { value: '0' } })
    fireEvent.change(adjustInput(adjust.delta), { target: { value: '0' } })
    fireEvent.click(submitAdjust())

    expect(await screen.findByText(adjust.validation.userId)).toBeTruthy()
    expect(screen.getByText(adjust.validation.delta)).toBeTruthy()
    expect(postAdjustCalls()).toHaveLength(0)
  })

  it('maps a negative-total conflict to Chinese copy', async () => {
    adjustError = 'growth must not become negative'
    adjustStatus = 409
    renderPage()
    await waitForRows(3)

    fireEvent.change(adjustInput(adjust.userId), { target: { value: '42' } })
    fireEvent.change(adjustInput(adjust.delta), { target: { value: '-500' } })
    fireEvent.click(submitAdjust())

    expect(await screen.findByText(adjust.errors.belowZero)).toBeTruthy()
    expect(postAdjustCalls()).toHaveLength(1)
  })
})

describe('ops growth medals', () => {
  it('loads the configuration, adds a medal and saves it', async () => {
    medals = [
      { code: 'starter', name: '启程', description: '首笔充值', icon: '🌱', min_growth: 0, sort: 10, enabled: true },
    ]
    renderPage()
    await screen.findByDisplayValue('starter')

    expect(screen.getByText(medalsCopy.count(1))).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: medalsCopy.add }))
    expect(screen.getByText(medalsCopy.count(2))).toBeTruthy()

    const codeInputs = screen.getAllByPlaceholderText(medalsCopy.fields.codePlaceholder)
    const nameInputs = screen.getAllByPlaceholderText(medalsCopy.fields.namePlaceholder)
    fireEvent.change(codeInputs[1] as HTMLInputElement, { target: { value: 'riser' } })
    fireEvent.change(nameInputs[1] as HTMLInputElement, { target: { value: '上升期' } })

    fireEvent.click(screen.getByRole('button', { name: medalsCopy.save }))

    await screen.findByText(medalsCopy.saved)
    const put = recorded.find(
      (call) => call.method === 'PUT' && call.pathname === '/api/growth/medals',
    )
    expect(put?.body).toEqual({
      medals: [
        { code: 'starter', name: '启程', description: '首笔充值', icon: '🌱', min_growth: 0, sort: 10, enabled: true },
        { code: 'riser', name: '上升期', description: '', icon: '', min_growth: 0, sort: 20, enabled: true },
      ],
    })
  })

  it('blocks an invalid medal before sending it', async () => {
    medals = []
    renderPage()
    await screen.findByText(medalsCopy.emptyTitle)

    fireEvent.click(screen.getByRole('button', { name: medalsCopy.add }))
    fireEvent.click(screen.getByRole('button', { name: medalsCopy.save }))

    expect(await screen.findByText(medalsCopy.validation.codeFormat)).toBeTruthy()
    expect(screen.getByText(medalsCopy.validation.nameRequired)).toBeTruthy()
    expect(
      recorded.filter(
        (call) => call.method === 'PUT' && call.pathname === '/api/growth/medals',
      ),
    ).toHaveLength(0)
  })

  it('maps a duplicate-code rejection to Chinese copy', async () => {
    medals = [
      { code: 'starter', name: '启程', description: '', icon: '', min_growth: 0, sort: 10, enabled: true },
    ]
    medalSaveError = 'code at index 2 is duplicated'
    renderPage()
    await screen.findByDisplayValue('starter')

    fireEvent.click(screen.getByRole('button', { name: medalsCopy.save }))
    expect(await screen.findByText(medalsCopy.validation.codeDuplicate)).toBeTruthy()
  })
})
