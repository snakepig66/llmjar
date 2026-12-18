import { ReadableStream } from 'node:stream/web'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { api } from '@/lib/api'
import { applyAuthBundle, clearSession, getSession } from '@/lib/session'

import { postPlaygroundChat, streamPlaygroundChat } from '../api'

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>()
  return {
    ...actual,
    api: { get: vi.fn(), post: vi.fn() },
  }
})

const mockedPost = vi.mocked(api.post)

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

function sseResponse(chunks: string[]): Response {
  const encoder = new TextEncoder()
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk))
      controller.close()
    },
  })
  return new Response(stream as unknown as BodyInit, {
    status: 200,
    headers: { 'content-type': 'text/event-stream' },
  })
}

beforeEach(() => {
  window.localStorage.clear()
  applyAuthBundle({
    access_token: 'access-token-1',
    access_expires_at: Math.floor(Date.now() / 1000) + 900,
    session: { sid: 'sid-1' },
    user: { id: 1, username: 'buyer', role: 1 },
  })
})

afterEach(() => {
  clearSession()
  mockedPost.mockReset()
  vi.unstubAllGlobals()
})

describe('postPlaygroundChat', () => {
  it('posts to /pg/chat/completions with the browser session and extracts the reply', async () => {
    mockedPost.mockResolvedValueOnce({
      choices: [{ message: { content: 'hello from the model' } }],
    } as never)

    const reply = await postPlaygroundChat('deepseek-chat', [
      { role: 'user', content: 'hi' },
    ])

    expect(reply).toBe('hello from the model')
    expect(mockedPost).toHaveBeenCalledWith(
      '/pg/chat/completions',
      {
        model: 'deepseek-chat',
        messages: [{ role: 'user', content: 'hi' }],
        max_tokens: 2048,
        stream: false,
      },
      expect.objectContaining({ signal: expect.anything() }),
    )
  })

  it('lets a caller cap the reply length and override the empty-reply message', async () => {
    mockedPost.mockResolvedValueOnce({ choices: [] } as never)

    await expect(
      postPlaygroundChat('deepseek-chat', [{ role: 'user', content: 'hi' }], {
        maxTokens: 512,
        emptyReply: '没有内容',
      }),
    ).rejects.toThrow('没有内容')

    expect(mockedPost).toHaveBeenCalledWith(
      '/pg/chat/completions',
      expect.objectContaining({ max_tokens: 512, stream: false }),
      expect.objectContaining({ signal: expect.anything() }),
    )
  })

  it('rejects an empty reply with the playground fallback', async () => {
    mockedPost.mockResolvedValueOnce({
      choices: [{ message: {} }],
    } as never)

    await expect(
      postPlaygroundChat('deepseek-chat', [{ role: 'user', content: 'hi' }]),
    ).rejects.toThrow()
  })
})

describe('streamPlaygroundChat', () => {
  it('streams SSE deltas through fetch with the session bearer token', async () => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) =>
      sseResponse([
        'data: {"choices":[{"delta":{"content":"你"}}]}\n\n',
        'data: {"choices":[{"delta":{"content":"好"}}]}\n\ndata: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\n',
        'data: [DONE]\n\n',
      ]),
    )
    vi.stubGlobal('fetch', fetchMock)

    const deltas: string[] = []
    const reply = await streamPlaygroundChat(
      'deepseek-chat',
      [{ role: 'user', content: 'hi' }],
      { onDelta: (delta) => deltas.push(delta) },
    )

    expect(reply).toBe('你好')
    expect(deltas).toEqual(['你', '好'])
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(url).toBe('/pg/chat/completions')
    expect(init.method).toBe('POST')
    expect(init.credentials).toBe('include')
    expect(init.signal).toBeUndefined()
    const headers = init.headers as Headers
    expect(headers.get('authorization')).toBe('Bearer access-token-1')
    expect(headers.get('content-type')).toBe('application/json')
    expect(JSON.parse(String(init.body))).toEqual({
      model: 'deepseek-chat',
      messages: [{ role: 'user', content: 'hi' }],
      max_tokens: 2048,
      stream: true,
    })
  })

  it('reassembles SSE lines split across chunks and ignores comments and blank lines', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) =>
        sseResponse([
          'data: {"choices":[{"delta":{"cont',
          'ent":"A"}}]}\n\n: PING\n\ndata: {"choices":[{"delta":{"content":"B"}}]}\n\n',
          'data: [DONE]',
        ]),
      ),
    )

    const deltas: string[] = []
    const reply = await streamPlaygroundChat(
      'deepseek-chat',
      [{ role: 'user', content: 'hi' }],
      { maxTokens: 256, onDelta: (delta) => deltas.push(delta) },
    )

    expect(reply).toBe('AB')
    expect(deltas).toEqual(['A', 'B'])
  })

  it('treats a non-SSE JSON completion as a one-shot fallback', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) =>
        jsonResponse({ choices: [{ message: { content: 'fallback reply' } }] }),
      ),
    )

    const deltas: string[] = []
    const reply = await streamPlaygroundChat(
      'deepseek-chat',
      [{ role: 'user', content: 'hi' }],
      { onDelta: (delta) => deltas.push(delta) },
    )

    expect(reply).toBe('fallback reply')
    expect(deltas).toEqual(['fallback reply'])
  })

  it('surfaces an error event inside the stream after reporting earlier deltas', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) =>
        sseResponse([
          'data: {"choices":[{"delta":{"content":"部分"}}]}\n\n',
          'data: {"error":{"message":"上游中断","type":"upstream_error"}}\n\n',
          'data: [DONE]\n\n',
        ]),
      ),
    )

    const deltas: string[] = []
    const pending = streamPlaygroundChat(
      'deepseek-chat',
      [{ role: 'user', content: 'hi' }],
      { onDelta: (delta) => deltas.push(delta) },
    )

    await expect(pending).rejects.toMatchObject({
      name: 'ApiError',
      status: 200,
      message: '上游中断',
    })
    expect(deltas).toEqual(['部分'])
  })

  it('throws the API error before streaming when the endpoint rejects the request', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) =>
        jsonResponse(
          { error: { message: '余额不足', type: 'insufficient_quota' } },
          429,
        ),
      ),
    )

    const deltas: string[] = []
    await expect(
      streamPlaygroundChat('deepseek-chat', [{ role: 'user', content: 'hi' }], {
        onDelta: (delta) => deltas.push(delta),
      }),
    ).rejects.toMatchObject({ status: 429, message: '余额不足' })
    expect(deltas).toEqual([])
  })

  it('refreshes once on 401 and retries the stream with the renewed token', async () => {
    let calls = 0
    const fetchMock = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) => {
      calls += 1
      if (String(input) === '/api/user/auth/refresh') {
        return jsonResponse({
          success: true,
          data: {
            access_token: 'access-token-2',
            access_expires_at: Math.floor(Date.now() / 1000) + 900,
            session: { sid: 'sid-1' },
            user: { id: 1, username: 'buyer', role: 1 },
          },
        })
      }
      if (calls === 1) {
        return jsonResponse(
          { success: false, code: 'AUTH_TOKEN_EXPIRED', message: 'expired' },
          401,
        )
      }
      return sseResponse([
        'data: {"choices":[{"delta":{"content":"fresh"}}]}\n\n',
        'data: [DONE]\n\n',
      ])
    })
    vi.stubGlobal('fetch', fetchMock)

    const reply = await streamPlaygroundChat('deepseek-chat', [
      { role: 'user', content: 'hi' },
    ])

    expect(reply).toBe('fresh')
    expect(fetchMock).toHaveBeenCalledTimes(3)
    const second = fetchMock.mock.calls[1] as [string, RequestInit]
    const third = fetchMock.mock.calls[2] as [string, RequestInit]
    expect(second[0]).toBe('/api/user/auth/refresh')
    expect((third[1].headers as Headers).get('authorization')).toBe(
      'Bearer access-token-2',
    )
    expect(getSession()?.accessToken).toBe('access-token-2')
  })

  it('rejects with the abort error while keeping deltas already received', async () => {
    const encoder = new TextEncoder()
    let streamController: ReadableStreamDefaultController<Uint8Array> | null = null
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        streamController = controller
        controller.enqueue(
          encoder.encode('data: {"choices":[{"delta":{"content":"部分"}}]}\n\n'),
        )
      },
    })
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
        init?.signal?.addEventListener(
          'abort',
          () => {
            streamController?.error(new DOMException('Aborted', 'AbortError'))
          },
          { once: true },
        )
        return new Response(stream as unknown as BodyInit, {
          status: 200,
          headers: { 'content-type': 'text/event-stream' },
        })
      }),
    )

    const controller = new AbortController()
    const deltas: string[] = []
    const pending = streamPlaygroundChat(
      'deepseek-chat',
      [{ role: 'user', content: 'hi' }],
      { signal: controller.signal, onDelta: (delta) => deltas.push(delta) },
    )

    await vi.waitFor(() => expect(deltas).toEqual(['部分']))
    controller.abort()
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' })
  })

  it('rejects a stream that ends without content using the empty-reply fallback', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) =>
        sseResponse(['data: [DONE]\n\n']),
      ),
    )

    await expect(
      streamPlaygroundChat(
        'deepseek-chat',
        [{ role: 'user', content: 'hi' }],
        { emptyReply: '没有内容' },
      ),
    ).rejects.toMatchObject({
      name: 'ApiError',
      message: '没有内容',
    })
  })
})
