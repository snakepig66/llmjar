import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const apiMocks = vi.hoisted(() => ({
  get: vi.fn(),
  postPlaygroundChat: vi.fn(),
}))

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>()
  return {
    ...actual,
    api: {
      ...actual.api,
      get: apiMocks.get,
    },
  }
})

vi.mock('@/features/playground/api', async (importOriginal) => {
  const original = await importOriginal<typeof import('@/features/playground/api')>()
  return {
    ...original,
    postPlaygroundChat: apiMocks.postPlaygroundChat,
  }
})

vi.mock('@tanstack/react-router', () => ({
  Link: ({
    children,
    to,
    className,
  }: {
    children: React.ReactNode
    to: string
    className?: string
  }) => (
    <a href={to} className={className}>
      {children}
    </a>
  ),
}))

import { ApiError } from '@/lib/api'

import { PlaygroundPage } from '../PlaygroundPage'

const MODELS = [
  {
    model: 'deepseek-chat',
    origin_vendor: 'deepseek',
    vendor: 'deepseek',
    capabilities: ['text', 'tools'],
    context_length: 131072,
    status: 'active',
    enable_plaza: true,
    prices: {
      input_micro_per_mtok: 2_000_000,
      output_micro_per_mtok: 8_000_000,
    },
  },
  {
    model: 'qwen-max',
    origin_vendor: 'qwen',
    vendor: 'qwen',
    capabilities: ['text', 'reasoning'],
    context_length: 131072,
    status: 'active',
    enable_plaza: true,
    prices: {
      input_micro_per_mtok: 4_000_000,
      output_micro_per_mtok: 16_000_000,
    },
  },
]

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={client}>
      <PlaygroundPage />
    </QueryClientProvider>,
  )
}

function sendMessage(text: string) {
  fireEvent.change(screen.getByLabelText('对话输入'), { target: { value: text } })
  fireEvent.click(screen.getByRole('button', { name: '发送' }))
}

describe('PlaygroundPage', () => {
  beforeEach(() => {
    apiMocks.get.mockReset()
    apiMocks.postPlaygroundChat.mockReset()
  })

  afterEach(() => {
    cleanup()
    vi.clearAllMocks()
  })

  it('loads official models and runs a multi-turn conversation with a loading state', async () => {
    apiMocks.get.mockResolvedValue({ items: MODELS })
    let resolveFirst: (value: string) => void = () => {}
    const firstReply = new Promise<string>((resolve) => {
      resolveFirst = resolve
    })
    apiMocks.postPlaygroundChat
      .mockReturnValueOnce(firstReply)
      .mockResolvedValueOnce('second answer')

    renderPage()

    const select = (await screen.findByLabelText('模型')) as HTMLSelectElement
    expect(select.value).toBe('deepseek-chat')
    expect(screen.getByText('工具')).toBeDefined()
    expect(screen.getByText('计费说明')).toBeDefined()

    sendMessage('hi')
    expect(await screen.findByText('正在生成回复…')).toBeDefined()
    expect(
      screen.getByRole('button', { name: '正在生成' }).hasAttribute('disabled'),
    ).toBe(true)

    resolveFirst('hello')
    expect(await screen.findByText('hello')).toBeDefined()
    expect(apiMocks.postPlaygroundChat).toHaveBeenNthCalledWith(1, 'deepseek-chat', [
      { role: 'user', content: 'hi' },
    ])

    sendMessage('again')
    expect(await screen.findByText('second answer')).toBeDefined()
    expect(apiMocks.postPlaygroundChat).toHaveBeenNthCalledWith(2, 'deepseek-chat', [
      { role: 'user', content: 'hi' },
      { role: 'assistant', content: 'hello' },
      { role: 'user', content: 'again' },
    ])
  })

  it('shows an API error, keeps the transcript, and clears it on 清空对话', async () => {
    apiMocks.get.mockResolvedValue({ items: MODELS })
    apiMocks.postPlaygroundChat.mockRejectedValue(
      new ApiError(500, undefined, '上游返回错误'),
    )

    renderPage()
    await screen.findByLabelText('模型')
    sendMessage('hi')

    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain('上游返回错误')
    expect(screen.getByText('hi')).toBeDefined()

    fireEvent.click(screen.getByRole('button', { name: '清空对话' }))
    await waitFor(() => {
      expect(screen.queryByRole('alert')).toBeNull()
    })
    expect(screen.queryByText('hi')).toBeNull()
    expect(screen.getByText('开始一段新对话')).toBeDefined()
  })

  it('offers only models that can hold a chat conversation', async () => {
    apiMocks.get.mockResolvedValue({
      items: [
        MODELS[0],
        {
          ...MODELS[1],
          model: 'text-embedding-3-large',
          capabilities: ['embedding'],
        },
      ],
    })

    renderPage()
    const select = (await screen.findByLabelText('模型')) as HTMLSelectElement
    expect(
      Array.from(select.options)
        .map((option) => option.value)
        .filter(Boolean),
    ).toEqual([
      'deepseek-chat',
    ])
  })

  it('starts a new session by resetting the transcript and the selected model', async () => {
    apiMocks.get.mockResolvedValue({ items: MODELS })
    apiMocks.postPlaygroundChat.mockResolvedValue('ok')

    renderPage()
    const select = (await screen.findByLabelText('模型')) as HTMLSelectElement
    fireEvent.change(select, { target: { value: 'qwen-max' } })
    expect(select.value).toBe('qwen-max')

    sendMessage('hello')
    expect(await screen.findByText('ok')).toBeDefined()

    fireEvent.click(screen.getByRole('button', { name: '新会话' }))
    await waitFor(() => {
      expect(screen.queryByText('ok')).toBeNull()
    })
    expect((screen.getByLabelText('模型') as HTMLSelectElement).value).toBe('deepseek-chat')
    expect((screen.getByLabelText('对话输入') as HTMLTextAreaElement).value).toBe('')
    expect(screen.getByText('开始一段新对话')).toBeDefined()
  })

  it('offers a refresh action when no official model is on sale', async () => {
    apiMocks.get
      .mockResolvedValueOnce({ items: [] })
      .mockResolvedValueOnce({ items: MODELS })

    renderPage()
    expect(await screen.findByText('暂时没有官方在售模型')).toBeDefined()

    fireEvent.click(screen.getByRole('button', { name: '刷新模型' }))
    expect(await screen.findByLabelText('模型')).toBeDefined()
    expect(apiMocks.get).toHaveBeenCalledTimes(2)
  })

  it('shows a retry state when the plaza model list fails to load', async () => {
    apiMocks.get.mockRejectedValueOnce(new Error('plaza down'))

    renderPage()
    expect(await screen.findByText('官方在售模型加载失败')).toBeDefined()
    expect(screen.getByText('官方在售模型加载失败')).toBeDefined()

    apiMocks.get.mockResolvedValue({ items: MODELS })
    fireEvent.click(screen.getByRole('button', { name: '重试' }))
    expect(await screen.findByLabelText('模型')).toBeDefined()
  })
})
