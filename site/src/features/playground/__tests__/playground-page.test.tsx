import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const apiMocks = vi.hoisted(() => ({
  get: vi.fn(),
  postPlaygroundChat: vi.fn(),
  streamPlaygroundChat: vi.fn(),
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
    streamPlaygroundChat: apiMocks.streamPlaygroundChat,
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
    apiMocks.streamPlaygroundChat.mockReset()
  })

  afterEach(() => {
    cleanup()
    vi.clearAllMocks()
  })

  it('loads official models and streams a multi-turn conversation with a loading state', async () => {
    apiMocks.get.mockResolvedValue({ items: MODELS })
    let finishFirst: () => void = () => {}
    apiMocks.streamPlaygroundChat
      .mockImplementationOnce(
        () =>
          new Promise<string>((resolve) => {
            finishFirst = () => resolve('hello')
          }),
      )
      .mockResolvedValueOnce('second answer')

    renderPage()

    const select = (await screen.findByLabelText('模型')) as HTMLSelectElement
    expect(select.value).toBe('deepseek-chat')
    expect(screen.getByText('工具')).toBeDefined()
    expect(screen.getByText('计费说明')).toBeDefined()
    expect(
      screen.getByRole('switch', { name: '流式输出' }).getAttribute('aria-checked'),
    ).toBe('true')

    sendMessage('hi')
    expect(await screen.findByText('正在生成回复…')).toBeDefined()
    const sendButton = screen.getByRole('button', { name: '正在生成' })
    expect(sendButton.hasAttribute('disabled')).toBe(true)

    // Duplicate submit while in flight must not start a second billed request.
    fireEvent.click(sendButton)
    fireEvent.change(screen.getByLabelText('对话输入'), {
      target: { value: 'duplicate' },
    })
    fireEvent.keyDown(screen.getByLabelText('对话输入'), { key: 'Enter' })
    expect(apiMocks.streamPlaygroundChat).toHaveBeenCalledTimes(1)

    await act(async () => {
      finishFirst()
    })
    expect(await screen.findByText('hello')).toBeDefined()
    expect(apiMocks.streamPlaygroundChat).toHaveBeenNthCalledWith(
      1,
      'deepseek-chat',
      [{ role: 'user', content: 'hi' }],
      expect.objectContaining({ signal: expect.anything(), onDelta: expect.any(Function) }),
    )

    sendMessage('again')
    expect(await screen.findByText('second answer')).toBeDefined()
    expect(apiMocks.streamPlaygroundChat).toHaveBeenNthCalledWith(
      2,
      'deepseek-chat',
      [
        { role: 'user', content: 'hi' },
        { role: 'assistant', content: 'hello' },
        { role: 'user', content: 'again' },
      ],
      expect.objectContaining({ signal: expect.anything(), onDelta: expect.any(Function) }),
    )
  })

  it('appends streamed deltas to the assistant bubble before the stream ends', async () => {
    apiMocks.get.mockResolvedValue({ items: MODELS })
    let emit: ((delta: string) => void) | undefined
    let finish: (() => void) | undefined
    apiMocks.streamPlaygroundChat.mockImplementationOnce(
      (_model: string, _messages: unknown, options: { onDelta?: (delta: string) => void }) => {
        emit = (delta) => options.onDelta?.(delta)
        return new Promise<string>((resolve) => {
          finish = () => resolve('你好，世界')
        })
      },
    )

    renderPage()
    await screen.findByLabelText('模型')
    sendMessage('hi')
    await waitFor(() => expect(emit).toBeDefined())

    act(() => emit?.('你好'))
    expect(await screen.findByText('你好')).toBeDefined()
    expect(screen.getByText('正在流式生成…')).toBeDefined()

    act(() => emit?.('，世界'))
    expect(await screen.findByText('你好，世界')).toBeDefined()

    act(() => finish?.())
    await waitFor(() => {
      expect(screen.queryByText('正在流式生成…')).toBeNull()
    })
    expect(screen.getByText('你好，世界')).toBeDefined()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('shows an API error, keeps the transcript, and clears it on 清空对话', async () => {
    apiMocks.get.mockResolvedValue({ items: MODELS })
    apiMocks.streamPlaygroundChat.mockRejectedValue(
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

  it('shows a stream error while keeping the partial reply and user message', async () => {
    apiMocks.get.mockResolvedValue({ items: MODELS })
    apiMocks.streamPlaygroundChat.mockImplementationOnce(
      async (
        _model: string,
        _messages: unknown,
        options: { onDelta?: (delta: string) => void },
      ) => {
        options.onDelta?.('部分回复')
        throw new ApiError(500, undefined, '上游中断')
      },
    )

    renderPage()
    await screen.findByLabelText('模型')
    sendMessage('hi')

    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain('上游中断')
    expect(screen.getByText('hi')).toBeDefined()
    expect(screen.getByText('部分回复')).toBeDefined()

    // The retained partial reply becomes part of the next turn's history.
    apiMocks.streamPlaygroundChat.mockResolvedValueOnce('继续')
    sendMessage('继续聊')
    expect(await screen.findByText('继续')).toBeDefined()
    expect(apiMocks.streamPlaygroundChat).toHaveBeenNthCalledWith(
      2,
      'deepseek-chat',
      [
        { role: 'user', content: 'hi' },
        { role: 'assistant', content: '部分回复' },
        { role: 'user', content: '继续聊' },
      ],
      expect.objectContaining({ onDelta: expect.any(Function) }),
    )
  })

  it('stops generation, keeps the partial reply, and uses it in the next turn', async () => {
    apiMocks.get.mockResolvedValue({ items: MODELS })
    let receivedSignal: AbortSignal | undefined
    apiMocks.streamPlaygroundChat.mockImplementationOnce(
      (_model: string, _messages: unknown, options: { signal?: AbortSignal; onDelta?: (delta: string) => void }) => {
        receivedSignal = options.signal
        options.onDelta?.('部分')
        return new Promise<string>((_resolve, reject) => {
          options.signal?.addEventListener('abort', () =>
            reject(new DOMException('Aborted', 'AbortError')),
          )
        })
      },
    )

    renderPage()
    await screen.findByLabelText('模型')
    sendMessage('hi')
    expect(await screen.findByText('部分')).toBeDefined()

    fireEvent.click(screen.getByRole('button', { name: '停止生成' }))
    await waitFor(() => {
      expect(screen.queryByRole('button', { name: '停止生成' })).toBeNull()
    })
    expect(receivedSignal?.aborted).toBe(true)
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.getByText('部分')).toBeDefined()
    expect(screen.getByText('hi')).toBeDefined()

    apiMocks.streamPlaygroundChat.mockResolvedValueOnce('继续')
    sendMessage('再说一句')
    expect(await screen.findByText('继续')).toBeDefined()
    expect(apiMocks.streamPlaygroundChat).toHaveBeenNthCalledWith(
      2,
      'deepseek-chat',
      [
        { role: 'user', content: 'hi' },
        { role: 'assistant', content: '部分' },
        { role: 'user', content: '再说一句' },
      ],
      expect.objectContaining({ signal: expect.anything(), onDelta: expect.any(Function) }),
    )
  })

  it('clears the transcript and aborts an in-flight stream', async () => {
    apiMocks.get.mockResolvedValue({ items: MODELS })
    let receivedSignal: AbortSignal | undefined
    apiMocks.streamPlaygroundChat.mockImplementationOnce(
      (_model: string, _messages: unknown, options: { signal?: AbortSignal; onDelta?: (delta: string) => void }) => {
        receivedSignal = options.signal
        options.onDelta?.('先显示')
        return new Promise<string>((_resolve, reject) => {
          options.signal?.addEventListener('abort', () =>
            reject(new DOMException('Aborted', 'AbortError')),
          )
        })
      },
    )

    renderPage()
    await screen.findByLabelText('模型')
    sendMessage('hi')
    expect(await screen.findByText('先显示')).toBeDefined()

    fireEvent.click(screen.getByRole('button', { name: '清空对话' }))
    await waitFor(() => {
      expect(receivedSignal?.aborted).toBe(true)
    })
    await waitFor(() => {
      expect(screen.getByText('开始一段新对话')).toBeDefined()
    })
    expect(screen.queryByText('先显示')).toBeNull()
    expect(screen.queryByText('hi')).toBeNull()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('starts a new session and aborts an in-flight stream', async () => {
    apiMocks.get.mockResolvedValue({ items: MODELS })
    let receivedSignal: AbortSignal | undefined
    apiMocks.streamPlaygroundChat.mockImplementationOnce(
      (_model: string, _messages: unknown, options: { signal?: AbortSignal; onDelta?: (delta: string) => void }) => {
        receivedSignal = options.signal
        options.onDelta?.('先显示')
        return new Promise<string>((_resolve, reject) => {
          options.signal?.addEventListener('abort', () =>
            reject(new DOMException('Aborted', 'AbortError')),
          )
        })
      },
    )

    renderPage()
    await screen.findByLabelText('模型')
    fireEvent.change(screen.getByLabelText('模型'), { target: { value: 'qwen-max' } })
    sendMessage('hi')
    expect(await screen.findByText('先显示')).toBeDefined()

    fireEvent.click(screen.getByRole('button', { name: '新会话' }))
    await waitFor(() => {
      expect(receivedSignal?.aborted).toBe(true)
    })
    await waitFor(() => {
      expect((screen.getByLabelText('模型') as HTMLSelectElement).value).toBe('deepseek-chat')
    })
    expect(screen.queryByText('先显示')).toBeNull()
    expect(screen.getByText('开始一段新对话')).toBeDefined()
    expect((screen.getByLabelText('对话输入') as HTMLTextAreaElement).value).toBe('')
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('falls back to the non-streaming request when streaming is switched off', async () => {
    apiMocks.get.mockResolvedValue({ items: MODELS })
    apiMocks.postPlaygroundChat.mockResolvedValue('非流式回复')

    renderPage()
    await screen.findByLabelText('模型')
    const toggle = screen.getByRole('switch', { name: '流式输出' })
    expect(toggle.getAttribute('aria-checked')).toBe('true')
    fireEvent.click(toggle)
    expect(toggle.getAttribute('aria-checked')).toBe('false')

    sendMessage('hi')
    expect(await screen.findByText('非流式回复')).toBeDefined()
    expect(apiMocks.streamPlaygroundChat).not.toHaveBeenCalled()
    expect(apiMocks.postPlaygroundChat).toHaveBeenCalledWith(
      'deepseek-chat',
      [{ role: 'user', content: 'hi' }],
      expect.objectContaining({ signal: expect.anything() }),
    )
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
    ).toEqual(['deepseek-chat'])
  })

  it('starts a new session by resetting the transcript and the selected model', async () => {
    apiMocks.get.mockResolvedValue({ items: MODELS })
    apiMocks.streamPlaygroundChat.mockResolvedValue('ok')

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

    apiMocks.get.mockResolvedValue({ items: MODELS })
    fireEvent.click(screen.getByRole('button', { name: '重试' }))
    expect(await screen.findByLabelText('模型')).toBeDefined()
  })
})
