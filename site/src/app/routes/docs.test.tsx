import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import {
  Outlet,
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
} from '@tanstack/react-router'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { DocsPage } from './docs'

function renderDocsPage() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: 0 } },
  })
  const rootRoute = createRootRoute({ component: Outlet })
  const docsRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/docs',
    component: DocsPage,
  })
  const modelDetailRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/models/$id',
    component: () => null,
  })
  const router = createRouter({
    routeTree: rootRoute.addChildren([docsRoute, modelDetailRoute]),
    history: createMemoryHistory({ initialEntries: ['/docs'] }),
  })

  return render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  )
}

const fetchMock = vi.fn(async () => {
  return new Response(JSON.stringify({ success: true, data: [] }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  })
})

describe('docs navigation and scroll behavior', () => {
  const originalScrollTo = window.scrollTo
  const originalReplaceState = window.history.replaceState

  beforeEach(() => {
    fetchMock.mockClear()
    vi.stubGlobal('fetch', fetchMock)
    // jsdom has no layout, so the scroll spy's frame callback would activate the
    // last section a tick after mount and race the assertions below. Holding
    // the frame back keeps the initial state deterministic.
    vi.stubGlobal('requestAnimationFrame', () => 0)
    vi.stubGlobal('cancelAnimationFrame', () => {})
    window.scrollTo = vi.fn()
    window.history.replaceState = vi.fn()
  })

  afterEach(() => {
    cleanup()
    vi.unstubAllGlobals()
    window.scrollTo = originalScrollTo
    window.history.replaceState = originalReplaceState
    vi.restoreAllMocks()
  })

  it('renders all table-of-contents links', async () => {
    renderDocsPage()

    expect(await screen.findByRole('heading', { level: 1, name: '文档' })).toBeTruthy()

    const navLinks = screen.getAllByRole('link', { name: '快速开始' })
    expect(navLinks.length).toBeGreaterThan(0)
    expect(screen.getAllByRole('link', { name: '计费说明' }).length).toBeGreaterThan(0)
    expect(screen.getAllByRole('link', { name: '图像' }).length).toBeGreaterThan(0)
    expect(screen.getAllByRole('link', { name: '音频' }).length).toBeGreaterThan(0)
    expect(screen.getAllByRole('link', { name: '重排 / Rerank' }).length).toBeGreaterThan(0)
    expect(screen.getAllByRole('link', { name: 'Playground' }).length).toBeGreaterThan(0)
    expect(screen.getByRole('heading', { level: 2, name: '音频' })).toBeTruthy()
    expect(screen.getByRole('heading', { level: 2, name: '重排 / Rerank' })).toBeTruthy()
    expect(screen.getByRole('heading', { level: 2, name: 'Playground' })).toBeTruthy()
  })

  it('smoothly scrolls to section and updates active state and URL hash without jumping', async () => {
    renderDocsPage()

    await screen.findByRole('heading', { level: 1, name: '文档' })

    // Find the desktop TOC link for billing
    const billingLinks = screen.getAllByRole('link', { name: '计费说明' })
    const targetLink = billingLinks[0]

    // Initially quickstart is active
    const quickstartLinks = screen.getAllByRole('link', { name: '快速开始' })
    expect(quickstartLinks[0].getAttribute('aria-current')).toBe('location')
    expect(targetLink.getAttribute('aria-current')).toBeNull()

    // Click on billing section link
    fireEvent.click(targetLink)

    // Active state updates immediately to billing
    expect(targetLink.getAttribute('aria-current')).toBe('location')
    expect(quickstartLinks[0].getAttribute('aria-current')).toBeNull()

    // Smooth scroll was called with smooth behavior
    expect(window.scrollTo).toHaveBeenCalledWith(
      expect.objectContaining({
        behavior: 'smooth',
      }),
    )

    // URL hash was updated using replaceState
    expect(window.history.replaceState).toHaveBeenCalledWith(null, '', '#billing')
  })

  it('filters TOC navigation and content when searching', async () => {
    renderDocsPage()

    await screen.findByRole('heading', { level: 1, name: '文档' })

    const searchInput = screen.getByRole('searchbox')
    fireEvent.change(searchInput, { target: { value: '向量' } })

    // Non-matching links should be filtered out
    expect(screen.queryByRole('link', { name: '图像' })).toBeNull()
    // Matching link should remain visible
    expect(screen.getAllByRole('link', { name: '向量 / Embeddings' }).length).toBeGreaterThan(0)
  })

  it.each([
    ['快速开始', '#quickstart'],
    ['图像', '#images'],
    ['音频', '#audio'],
    ['重排 / Rerank', '#rerank'],
    ['Playground', '#playground'],
  ])('navigates to %s and updates the hash', async (name, hash) => {
    renderDocsPage()

    await screen.findByRole('heading', { level: 1, name: '文档' })

    const links = screen.getAllByRole('link', { name })
    fireEvent.click(links[0])

    expect(links[0].getAttribute('aria-current')).toBe('location')
    expect(window.history.replaceState).toHaveBeenCalledWith(null, '', hash)
  })

  it('keeps rerank content searchable by its request fields', async () => {
    renderDocsPage()

    await screen.findByRole('heading', { level: 1, name: '文档' })

    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'relevance_score' } })

    expect(screen.getAllByRole('link', { name: '重排 / Rerank' }).length).toBeGreaterThan(0)
    expect(screen.queryByRole('link', { name: '快速开始' })).toBeNull()
    expect(screen.queryByRole('link', { name: '图像' })).toBeNull()
  })

  it('keeps Playground content searchable', async () => {
    renderDocsPage()

    await screen.findByRole('heading', { level: 1, name: '文档' })

    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'Playground' } })

    expect(screen.getAllByRole('link', { name: 'Playground' }).length).toBeGreaterThan(0)
    expect(screen.queryByRole('link', { name: '快速开始' })).toBeNull()
    expect(screen.queryByRole('link', { name: '错误码' })).toBeNull()
  })

  it('keeps the protocol overview searchable by protocol name', async () => {
    renderDocsPage()

    await screen.findByRole('heading', { level: 1, name: '文档' })

    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'Responses' } })

    expect(screen.getAllByRole('link', { name: '快速开始' }).length).toBeGreaterThan(0)
    expect(screen.getAllByRole('link', { name: '文本生成' }).length).toBeGreaterThan(0)
    expect(screen.queryByRole('link', { name: '图像' })).toBeNull()
  })

  it('documents the Gemini generateContent protocol and its constraints', async () => {
    renderDocsPage()

    await screen.findByRole('heading', { level: 1, name: '文档' })

    expect(screen.getByText('POST /v1beta/models/{model}:generateContent')).toBeTruthy()
    expect(screen.getByText(/仅 OpenAI 适配器的在售渠道可服务/)).toBeTruthy()
    expect(screen.getByText(/hosted tools（如 googleSearch）不会转发到上游/)).toBeTruthy()
    expect(screen.getByText(/错误响应统一为 OpenAI envelope/)).toBeTruthy()
    expect(screen.getByText(/embedContent、batchEmbedContents、countTokens 与媒体生成端点/)).toBeTruthy()
  })

  it('filters docs to the Gemini section from protocol-specific search terms', async () => {
    renderDocsPage()

    await screen.findByRole('heading', { level: 1, name: '文档' })
    const searchInput = screen.getByRole('searchbox')

    fireEvent.change(searchInput, { target: { value: 'Gemini' } })
    expect(screen.getAllByRole('link', { name: '快速开始' }).length).toBeGreaterThan(0)
    expect(screen.getAllByRole('link', { name: '文本生成' }).length).toBeGreaterThan(0)
    expect(screen.queryByRole('link', { name: '图像' })).toBeNull()

    fireEvent.change(searchInput, { target: { value: 'googleSearch' } })
    expect(screen.getAllByRole('link', { name: '快速开始' }).length).toBeGreaterThan(0)
    expect(screen.queryByRole('link', { name: '文本生成' })).toBeNull()

    fireEvent.change(searchInput, { target: { value: ':streamGenerateContent' } })
    expect(screen.getAllByRole('link', { name: '快速开始' }).length).toBeGreaterThan(0)
    expect(screen.queryByRole('link', { name: '图像' })).toBeNull()
  })

  it('uses on-sale embedding and rerank models in their code examples', async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          success: true,
          data: [
            { model: 'deepseek-flash', capabilities: ['text'] },
            { model: 'embed-on-sale', capabilities: ['embedding'] },
            { model: 'rerank-on-sale', capabilities: ['rerank'] },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      ),
    )
    renderDocsPage()

    await screen.findByRole('heading', { level: 1, name: '文档' })

    expect(
      await screen.findByText(
        (_, element) =>
          element?.tagName === 'CODE' &&
          (element.textContent ?? '').includes('"model":"rerank-on-sale"'),
      ),
    ).toBeTruthy()
    expect(
      screen.getByText(
        (_, element) =>
          element?.tagName === 'CODE' &&
          (element.textContent ?? '').includes('"model":"embed-on-sale"'),
      ),
    ).toBeTruthy()
  })

  it('uses an on-sale per-call image model in its code examples', async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          success: true,
          data: [
            {
              model: 'image-on-sale',
              capabilities: ['image'],
              per_call_price_micro: 2_000_000,
              prices: {},
            },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      ),
    )
    renderDocsPage()

    await screen.findByRole('heading', { level: 1, name: '文档' })

    expect(
      await screen.findByText(
        (_, element) =>
          element?.tagName === 'CODE' &&
          (element.textContent ?? '').includes('"model":"image-on-sale"') &&
          (element.textContent ?? '').includes('"prompt"'),
      ),
    ).toBeTruthy()
  })

  it('documents per-call image models, their protocols and billing rules', async () => {
    renderDocsPage()

    await screen.findByRole('heading', { level: 1, name: '文档' })

    expect(screen.getByText(/图像生成走 OpenAI 兼容的 \/images\/generations/)).toBeTruthy()
    expect(screen.getByText(/图像编辑走 \/images\/edits/)).toBeTruthy()
    expect(screen.getByText(/仅由 OpenAI 适配器的在售渠道提供服务/)).toBeTruthy()
    expect(
      screen.getByText(/实际出图数量 × 模型单价 × 渠道价格比例 × 倍率/),
    ).toBeTruthy()
    expect(screen.getByText(/上游失败、空响应或流式截断不扣费/)).toBeTruthy()
    expect(screen.getByText(/流式响应中客户端中途断开按请求的出图数量计费/)).toBeTruthy()
  })

  it('filters docs to the images section from image endpoint search terms', async () => {
    renderDocsPage()

    await screen.findByRole('heading', { level: 1, name: '文档' })
    const searchInput = screen.getByRole('searchbox')

    fireEvent.change(searchInput, { target: { value: 'images/edits' } })
    expect(screen.getAllByRole('link', { name: '图像' }).length).toBeGreaterThan(0)
    expect(screen.queryByRole('link', { name: '快速开始' })).toBeNull()
    expect(screen.queryByRole('link', { name: '重排 / Rerank' })).toBeNull()

    fireEvent.change(searchInput, { target: { value: '出图数量' } })
    expect(screen.getAllByRole('link', { name: '图像' }).length).toBeGreaterThan(0)
    expect(screen.queryByRole('link', { name: '快速开始' })).toBeNull()
    expect(screen.queryByRole('link', { name: '计费说明' })).toBeNull()
  })

  it('documents audio protocols, channel constraints and per-call billing rules', async () => {
    renderDocsPage()

    await screen.findByRole('heading', { level: 1, name: '文档' })

    expect(
      screen.getByRole('heading', { level: 3, name: '语音合成（POST /v1/audio/speech）' }),
    ).toBeTruthy()
    expect(
      screen.getByRole('heading', { level: 3, name: '语音转写（POST /v1/audio/transcriptions）' }),
    ).toBeTruthy()
    expect(
      screen.getByRole('heading', { level: 3, name: '语音翻译（POST /v1/audio/translations）' }),
    ).toBeTruthy()
    expect(screen.getByText(/只由 OpenAI 适配器（且非 WorkBuddy）的在售渠道提供服务/)).toBeTruthy()
    expect(screen.getByText(/DeepSeek 与仅配置 Anthropic 地址的渠道不参与音频选路/)).toBeTruthy()
    expect(screen.getByText(/音频只支持上述三个 HTTP 端点，不提供实时 WebSocket 音频/)).toBeTruthy()
    expect(screen.getByText(/按次计费：每成功请求计 1 次调用/)).toBeTruthy()
    expect(screen.getByText(/不按 token、字符或音频秒数计费/)).toBeTruthy()
    expect(screen.getByText(/没有按 token 的音频价格/)).toBeTruthy()
    expect(screen.getByText(/未配置时请求返回 400，不会回退到 token 计费/)).toBeTruthy()
    expect(screen.getByText(/speech 返回空音频或非音频内容/)).toBeTruthy()
    expect(screen.getByText(/transcriptions \/ translations 返回空文本时不扣费/)).toBeTruthy()
    expect(screen.getAllByText(/PerCallPriceMicro > 0/).length).toBeGreaterThan(0)
    expect(screen.getByText(/当前没有符合条件的模型时显示 <音频模型ID> 占位/)).toBeTruthy()
  })

  it('renders correct speech and multipart audio examples across language tabs', async () => {
    renderDocsPage()

    await screen.findByRole('heading', { level: 1, name: '文档' })

    const audioSection = screen
      .getByRole('heading', { level: 2, name: '音频' })
      .closest('section') as HTMLElement
    const region = within(audioSection)

    fireEvent.click(region.getAllByRole('tab', { name: 'Python' })[0])
    expect(
      region.getByText(
        (_, element) =>
          element?.tagName === 'CODE' &&
          (element.textContent ?? '').includes('/audio/speech') &&
          (element.textContent ?? '').includes('response.content') &&
          (element.textContent ?? '').includes('"voice"'),
      ),
    ).toBeTruthy()

    fireEvent.click(region.getAllByRole('tab', { name: 'Python' })[1])
    expect(
      region.getByText(
        (_, element) =>
          element?.tagName === 'CODE' &&
          (element.textContent ?? '').includes('/audio/transcriptions') &&
          (element.textContent ?? '').includes('files={"file": ("hello.mp3", audio, "audio/mpeg")}'),
      ),
    ).toBeTruthy()

    fireEvent.click(region.getAllByRole('tab', { name: 'Node.js' })[2])
    expect(
      region.getByText(
        (_, element) =>
          element?.tagName === 'CODE' &&
          (element.textContent ?? '').includes('/audio/translations') &&
          (element.textContent ?? '').includes('new FormData()') &&
          (element.textContent ?? '').includes('form.append("file"'),
      ),
    ).toBeTruthy()
  })

  it('uses an on-sale per-call audio model in its code examples', async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          success: true,
          data: [
            { model: 'deepseek-flash', capabilities: ['text'] },
            { model: 'audio-token-only', capabilities: ['audio'] },
            { model: 'audio-on-sale', capabilities: ['audio'], per_call_price_micro: 2_000_000 },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      ),
    )
    renderDocsPage()

    await screen.findByRole('heading', { level: 1, name: '文档' })

    expect(
      await screen.findByText(
        (_, element) =>
          element?.tagName === 'CODE' &&
          (element.textContent ?? '').includes('"model":"audio-on-sale"') &&
          (element.textContent ?? '').includes('"voice":"alloy"'),
      ),
    ).toBeTruthy()
    expect(
      screen.getAllByText(
        (_, element) =>
          element?.tagName === 'CODE' &&
          (element.textContent ?? '').includes('model=audio-on-sale') &&
          (element.textContent ?? '').includes('file=@hello.mp3'),
      ).length,
    ).toBeGreaterThanOrEqual(2)
    expect(
      screen.queryByText(
        (_, element) =>
          element?.tagName === 'CODE' && (element.textContent ?? '').includes('audio-token-only'),
      ),
    ).toBeNull()
  })

  it('falls back to an audio model placeholder when no per-call audio model is on sale', async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          success: true,
          data: [{ model: 'audio-token-only', capabilities: ['audio'] }],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      ),
    )
    renderDocsPage()

    await screen.findByRole('heading', { level: 1, name: '文档' })
    await screen.findByRole('link', { name: 'audio-token-only' })

    expect(
      screen.getByText(
        (_, element) =>
          element?.tagName === 'CODE' &&
          (element.textContent ?? '').includes('"model":"<音频模型ID>"') &&
          (element.textContent ?? '').includes('"voice":"alloy"'),
      ),
    ).toBeTruthy()
    expect(
      screen.getByText(/当前没有符合条件的模型时显示 <音频模型ID> 占位/),
    ).toBeTruthy()
  })

  it('filters docs to the audio section from audio search terms', async () => {
    renderDocsPage()

    await screen.findByRole('heading', { level: 1, name: '文档' })
    const searchInput = screen.getByRole('searchbox')

    fireEvent.change(searchInput, { target: { value: 'speech' } })
    expect(screen.getAllByRole('link', { name: '音频' }).length).toBeGreaterThan(0)
    expect(screen.getAllByRole('link', { name: '快速开始' }).length).toBeGreaterThan(0)
    expect(screen.queryByRole('link', { name: '向量 / Embeddings' })).toBeNull()

    fireEvent.change(searchInput, { target: { value: 'translations' } })
    expect(screen.getAllByRole('link', { name: '音频' }).length).toBeGreaterThan(0)
    expect(screen.queryByRole('link', { name: '图像' })).toBeNull()

    fireEvent.change(searchInput, { target: { value: '按次' } })
    expect(screen.getAllByRole('link', { name: '音频' }).length).toBeGreaterThan(0)
    expect(screen.getAllByRole('link', { name: '图像' }).length).toBeGreaterThan(0)
    expect(screen.queryByRole('link', { name: '向量 / Embeddings' })).toBeNull()

    fireEvent.change(searchInput, { target: { value: '非音频内容' } })
    expect(screen.getAllByRole('link', { name: '音频' }).length).toBeGreaterThan(0)
    expect(screen.queryByRole('link', { name: '快速开始' })).toBeNull()
    expect(screen.queryByRole('link', { name: '图像' })).toBeNull()
    expect(screen.queryByRole('link', { name: '计费说明' })).toBeNull()
  })
})
