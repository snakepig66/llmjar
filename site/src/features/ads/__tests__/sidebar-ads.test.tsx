import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { copy } from '@/copy'

import { emptySidebarAds, type SidebarAds as SidebarAdsData } from '../api'
import { SIDEBAR_ADS_DISMISS_KEY } from '../dismissal'
import { SidebarAds } from '../SidebarAds'
import { SidebarAdsView } from '../SidebarAdsView'

const DAY1 = '2026-12-19T10:00:00+08:00'
const DAY2 = '2026-12-20T00:00:01+08:00'

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

function configured(overrides: Partial<SidebarAdsData> = {}): SidebarAdsData {
  return { ...emptySidebarAds(), ...overrides }
}

let payload: SidebarAdsData = configured()
let failLoad = false

const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
  if (String(input) === '/api/sidebar-ads') {
    if (failLoad) return jsonResponse({ success: false, message: 'load failed' }, 500)
    return jsonResponse({ success: true, data: payload })
  }
  return jsonResponse({ success: false, message: 'not found' }, 404)
})

function tree(queryClient: QueryClient) {
  return (
    <QueryClientProvider client={queryClient}>
      <SidebarAds />
    </QueryClientProvider>
  )
}

function renderConnected() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: 0 } },
  })
  return { ...render(tree(queryClient)), queryClient }
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(DAY1))
  localStorage.clear()
  payload = configured()
  failLoad = false
  fetchMock.mockClear()
  vi.stubGlobal('fetch', fetchMock)
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.useRealTimers()
  localStorage.clear()
})

describe('SidebarAds', () => {
  it('renders safe image/text slots: external links open in a new tab, internal links stay in place', async () => {
    payload = configured({
      images: [
        { image: '/ads/a.png', url: 'https://example.com/promo' },
        { image: '', url: '' },
        { image: '/ads/c.png', url: '/models' },
      ],
      texts: [
        { text: '站内文案', url: '/models' },
        { text: '无链接文案', url: '' },
        { text: '', url: '' },
      ],
    })
    renderConnected()

    const region = await screen.findByRole('region', { name: copy.ads.region })
    expect(within(region).getByText(copy.ads.title)).toBeTruthy()

    const external = region.querySelector('a[href="https://example.com/promo"]') as HTMLAnchorElement
    expect(external).not.toBeNull()
    expect(external.getAttribute('target')).toBe('_blank')
    expect(external.getAttribute('rel')).toBe('noopener noreferrer')
    expect(
      within(external).getByRole('img', { name: copy.ads.imageAlt(1) }).getAttribute('src'),
    ).toBe('/ads/a.png')

    const thirdImage = within(region).getByRole('img', { name: copy.ads.imageAlt(3) })
    const thirdLink = thirdImage.closest('a') as HTMLAnchorElement
    expect(thirdLink.getAttribute('href')).toBe('/models')
    expect(thirdLink.getAttribute('target')).toBeNull()

    const textLink = within(region).getByText('站内文案').closest('a') as HTMLAnchorElement
    expect(textLink.getAttribute('href')).toBe('/models')
    expect(textLink.getAttribute('target')).toBeNull()

    expect(within(region).getByText('无链接文案').closest('a')).toBeNull()
  })

  it('never renders unsafe URLs as links even if the payload bypassed normalization', () => {
    const { container } = render(
      <SidebarAdsView
        ads={configured({
          images: [
            { image: '/ads/a.png', url: 'javascript:alert(1)' },
            { image: 'data:image/png;base64,AAAA', url: '/models' },
            { image: '', url: '' },
          ],
          texts: [
            { text: '危险文案', url: 'javascript:alert(2)' },
            { text: '另一个危险文案', url: 'data:text/html,<script>alert(1)</script>' },
            { text: '', url: '' },
          ],
        })}
      />,
    )

    expect(container.querySelector('a')).toBeNull()
    expect(container.querySelector('img')).toBeNull()
    expect(container.textContent).not.toContain('危险文案')
  })

  it('drops unsafe slots returned by the API so an unsafe-only config renders no rail', async () => {
    payload = configured({
      images: [
        { image: '/ads/a.png', url: 'javascript:alert(1)' },
        { image: '', url: '' },
        { image: '', url: '' },
      ],
      texts: [
        { text: '危险文案', url: 'data:text/html,hi' },
        { text: '', url: '' },
        { text: '', url: '' },
      ],
    })
    const { queryClient } = renderConnected()

    await waitFor(() =>
      expect(queryClient.getQueryState(['sidebar-ads'])?.status).toBe('success'),
    )
    expect(screen.queryByRole('region', { name: copy.ads.region })).toBeNull()
    expect(document.querySelector('a[href^="javascript"]')).toBeNull()
  })

  it('hides only the image slot that fails to load and keeps the remaining slots', async () => {
    payload = configured({
      images: [
        { image: '/ads/broken.png', url: '/models' },
        { image: '', url: '' },
        { image: '/ads/ok.png', url: '/models' },
      ],
    })
    renderConnected()

    const broken = await screen.findByRole('img', { name: copy.ads.imageAlt(1) })
    fireEvent.error(broken)

    await waitFor(() =>
      expect(screen.queryByRole('img', { name: copy.ads.imageAlt(1) })).toBeNull(),
    )
    expect(screen.getByRole('img', { name: copy.ads.imageAlt(3) })).toBeTruthy()
  })

  it('shows rentable placeholders for empty rentable slots without links', async () => {
    payload = configured({ rentable: ['image_2', 'text_1'] })
    renderConnected()

    const region = await screen.findByRole('region', { name: copy.ads.region })
    expect(within(region).getAllByText(copy.ads.rentable)).toHaveLength(2)
    expect(within(region).queryByRole('link')).toBeNull()
    expect(within(region).queryByRole('img')).toBeNull()
  })

  it('renders no rail when all slots and rentable are empty', async () => {
    const { queryClient } = renderConnected()

    await waitFor(() =>
      expect(queryClient.getQueryState(['sidebar-ads'])?.status).toBe('success'),
    )
    expect(screen.queryByRole('region', { name: copy.ads.region })).toBeNull()
  })

  it('fails silently (no rail, no alert) when the public endpoint fails', async () => {
    failLoad = true
    const { queryClient } = renderConnected()

    await waitFor(() => expect(queryClient.getQueryState(['sidebar-ads'])?.status).toBe('error'))
    expect(screen.queryByRole('region', { name: copy.ads.region })).toBeNull()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('dismisses for the day and persists the dismissal across remounts', async () => {
    payload = configured({
      texts: [
        { text: '可关闭文案', url: '' },
        { text: '', url: '' },
        { text: '', url: '' },
      ],
    })
    const first = renderConnected()
    const region = await screen.findByRole('region', { name: copy.ads.region })
    fireEvent.click(within(region).getByRole('button', { name: copy.ads.close }))

    expect(screen.queryByRole('region', { name: copy.ads.region })).toBeNull()
    expect(localStorage.getItem(SIDEBAR_ADS_DISMISS_KEY)).toBe('2026-12-19')
    first.unmount()

    const callsBefore = fetchMock.mock.calls.length
    renderConnected()
    expect(screen.queryByRole('region', { name: copy.ads.region })).toBeNull()
    expect(fetchMock.mock.calls.length).toBe(callsBefore)
  })

  it('shows the rail again after the Asia/Shanghai day rolls over', async () => {
    payload = configured({
      texts: [
        { text: '跨天文案', url: '' },
        { text: '', url: '' },
        { text: '', url: '' },
      ],
    })
    const { queryClient, rerender } = renderConnected()
    const region = await screen.findByRole('region', { name: copy.ads.region })
    fireEvent.click(within(region).getByRole('button', { name: copy.ads.close }))
    expect(screen.queryByRole('region', { name: copy.ads.region })).toBeNull()
    expect(localStorage.getItem(SIDEBAR_ADS_DISMISS_KEY)).toBe('2026-12-19')

    act(() => {
      vi.setSystemTime(new Date(DAY2))
    })
    rerender(tree(queryClient))

    expect(await screen.findByRole('region', { name: copy.ads.region })).toBeTruthy()
    expect(localStorage.getItem(SIDEBAR_ADS_DISMISS_KEY)).toBe('2026-12-19')
  })

  it('hides every mounted rail immediately when one of them is dismissed', async () => {
    payload = configured({
      texts: [
        { text: '同步关闭文案', url: '' },
        { text: '', url: '' },
        { text: '', url: '' },
      ],
    })
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, staleTime: 0 } },
    })
    render(
      <QueryClientProvider client={queryClient}>
        <SidebarAds />
        <SidebarAds />
      </QueryClientProvider>,
    )

    const regions = await screen.findAllByRole('region', { name: copy.ads.region })
    expect(regions).toHaveLength(2)
    fireEvent.click(within(regions[0]).getByRole('button', { name: copy.ads.close }))

    await waitFor(() =>
      expect(screen.queryAllByRole('region', { name: copy.ads.region })).toHaveLength(0),
    )
  })
})
