/**
 * Playground chat calls: POST /pg/chat/completions.
 *
 * /pg is served outside /api (router/relay-router.go) and authenticates with
 * the signed-in browser session through middleware.UserAuth, so no API key is
 * involved. lib/api.ts keeps /pg paths as-is (it only prefixes /api for the
 * management endpoints). Replies are billed to the user's balance at official
 * prices, which is why the playground page, the one-shot trial drawer and the
 * streaming helper all share these request shapes.
 */

import { copy } from '@/copy'
import { ApiError, api } from '@/lib/api'
import { canRefresh, clearSession, getSession, refreshAccessToken } from '@/lib/session'

export type PlaygroundRole = 'user' | 'assistant'

export interface PlaygroundMessage {
  role: PlaygroundRole
  content: string
}

export interface PlaygroundChatOptions {
  /** Upper bound for the reply; shared callers pick their own cap. */
  maxTokens?: number
  timeoutMs?: number
  /** Error message shown when the model returns no content. */
  emptyReply?: string
  /** Caller-owned abort signal, e.g. the playground stop button. */
  signal?: AbortSignal
}

export interface PlaygroundStreamOptions extends PlaygroundChatOptions {
  /** Called for every content delta so the page can append it live. */
  onDelta?: (delta: string) => void
}

const DEFAULT_MAX_TOKENS = 2048
const DEFAULT_TIMEOUT_MS = 120_000
const PLAYGROUND_ENDPOINT = '/pg/chat/completions'

function requestSignal(timeoutMs: number, external?: AbortSignal): AbortSignal | undefined {
  const timeout =
    typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
      ? AbortSignal.timeout(timeoutMs)
      : undefined
  if (!external) return timeout
  if (!timeout) return external
  if (typeof AbortSignal.any === 'function') return AbortSignal.any([external, timeout])
  return external
}

function isAbortError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'name' in error &&
    (error as { name?: unknown }).name === 'AbortError'
  )
}

function pickString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value : undefined
}

function readErrorFields(payload: unknown): { code?: string; message?: string } {
  if (typeof payload === 'string') {
    return { message: pickString(payload) }
  }
  if (!payload || typeof payload !== 'object') return {}
  const record = payload as Record<string, unknown>
  const nested =
    record.error && typeof record.error === 'object'
      ? (record.error as Record<string, unknown>)
      : undefined
  return {
    code: pickString(record.code) ?? pickString(nested?.code) ?? pickString(nested?.type),
    message:
      pickString(record.message) ??
      pickString(nested?.message) ??
      pickString(record.error),
  }
}

function isErrorPayload(payload: unknown): boolean {
  if (!payload || typeof payload !== 'object') return false
  const record = payload as Record<string, unknown>
  if (record.error) return true
  if (record.success === false) return true
  return !('choices' in record) && (typeof record.message === 'string' || typeof record.code === 'string')
}

function errorFromPayload(status: number, payload: unknown, fallback?: string): ApiError {
  const { code, message } = readErrorFields(payload)
  return new ApiError(status, code, message ?? fallback, payload)
}

/** Mirrors lib/api.ts so a 401 during streaming refreshes once like normal calls. */
async function authorizedStreamFetch(body: string, signal?: AbortSignal): Promise<Response> {
  let retried = false
  for (;;) {
    const headers = new Headers({
      accept: 'text/event-stream',
      'content-type': 'application/json',
    })
    const token = getSession()?.accessToken
    if (token) headers.set('authorization', `Bearer ${token}`)
    let response: Response
    try {
      response = await fetch(PLAYGROUND_ENDPOINT, {
        method: 'POST',
        headers,
        credentials: 'include',
        body,
        signal,
      })
    } catch (error) {
      if (signal?.aborted || isAbortError(error)) throw error
      throw new ApiError(0, 'NETWORK_ERROR')
    }
    if (response.status === 401 && !retried && canRefresh()) {
      retried = true
      if (await refreshAccessToken()) continue
    }
    if (!response.ok) {
      let payload: unknown = null
      try {
        const text = await response.text()
        payload = text ? (JSON.parse(text) as unknown) : null
      } catch {
        // A non-JSON error body carries no extra detail.
      }
      if (response.status === 401) clearSession()
      throw errorFromPayload(response.status, payload)
    }
    return response
  }
}

/** Read the first choice's content from an OpenAI-style stream delta. */
function deltaContentOf(payload: unknown): string {
  if (!payload || typeof payload !== 'object') return ''
  const choices = (payload as { choices?: unknown }).choices
  if (!Array.isArray(choices) || choices.length === 0) return ''
  const first = choices[0] as { delta?: { content?: unknown } } | null | undefined
  return typeof first?.delta?.content === 'string' ? first.delta.content : ''
}

/**
 * Parse an OpenAI-compatible SSE response. `data: [DONE]` ends the stream;
 * `data: {"error": ...}` surfaces as an ApiError while the caller keeps any
 * text it already received through onDelta.
 */
async function readSseReply(
  response: Response,
  onDelta: ((delta: string) => void) | undefined,
  emptyReply: string,
  signal?: AbortSignal,
): Promise<string> {
  const decoder = new TextDecoder()
  let buffer = ''
  let text = ''
  let done = false
  let streamError: ApiError | null = null

  function processLine(rawLine: string): void {
    if (done || streamError) return
    const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine
    if (!line.startsWith('data:')) return
    const data = line.slice(5).trim()
    if (!data) return
    if (data === '[DONE]') {
      done = true
      return
    }
    let payload: unknown
    try {
      payload = JSON.parse(data) as unknown
    } catch {
      // Keep-alive or non-JSON comment lines are ignored.
      return
    }
    if (isErrorPayload(payload)) {
      streamError = errorFromPayload(200, payload, copy.pages.playground.streamFailed)
      return
    }
    const delta = deltaContentOf(payload)
    if (!delta) return
    text += delta
    onDelta?.(delta)
  }

  function processBuffer(final: boolean): void {
    const lines = buffer.split('\n')
    buffer = final ? '' : (lines.pop() ?? '')
    for (const line of lines) {
      processLine(line)
      if (done || streamError) {
        buffer = ''
        return
      }
    }
  }

  const reader = response.body?.getReader()
  try {
    if (!reader) {
      buffer += decoder.decode(await response.arrayBuffer())
      processBuffer(true)
    } else {
      for (;;) {
        const chunk = await reader.read()
        if (chunk.done) break
        buffer += decoder.decode(chunk.value, { stream: true })
        processBuffer(false)
        if (done || streamError) {
          void reader.cancel().catch(() => {})
          break
        }
      }
      if (!done && !streamError) {
        buffer += decoder.decode()
        processBuffer(true)
      }
    }
  } catch (error) {
    if (error instanceof ApiError) throw error
    if (signal?.aborted || isAbortError(error)) throw error
    throw new ApiError(0, 'NETWORK_ERROR')
  }
  if (streamError) throw streamError
  if (!text) throw new ApiError(200, undefined, emptyReply)
  return text
}

/**
 * Some deployments may answer `stream: true` with a regular JSON completion.
 * Treat that as a one-shot reply so the page still shows the answer instead of
 * failing on a missing SSE stream.
 */
async function readNonStreamReply(
  response: Response,
  onDelta: ((delta: string) => void) | undefined,
  emptyReply: string,
): Promise<string> {
  const raw = await response.text()
  if (!raw.trim()) throw new ApiError(200, undefined, emptyReply)
  let payload: unknown
  try {
    payload = JSON.parse(raw) as unknown
  } catch {
    throw new ApiError(200, undefined, copy.pages.playground.streamFailed)
  }
  if (isErrorPayload(payload)) {
    throw errorFromPayload(200, payload, copy.pages.playground.streamFailed)
  }
  const content = (
    payload as { choices?: Array<{ message?: { content?: unknown } }> } | null
  )?.choices?.[0]?.message?.content
  if (typeof content !== 'string' || !content) {
    throw new ApiError(200, undefined, emptyReply)
  }
  onDelta?.(content)
  return content
}

export async function postPlaygroundChat(
  model: string,
  messages: PlaygroundMessage[],
  options: PlaygroundChatOptions = {},
): Promise<string> {
  const payload = await api.post<{
    choices?: Array<{ message?: { content?: string } }>
  }>(
    PLAYGROUND_ENDPOINT,
    {
      model,
      messages,
      max_tokens: options.maxTokens ?? DEFAULT_MAX_TOKENS,
      stream: false,
    },
    {
      signal: requestSignal(options.timeoutMs ?? DEFAULT_TIMEOUT_MS, options.signal),
    },
  )
  const content = payload?.choices?.[0]?.message?.content
  if (!content) {
    throw new ApiError(
      200,
      undefined,
      options.emptyReply ?? copy.pages.playground.emptyReply,
    )
  }
  return content
}

/**
 * POST /pg/chat/completions with `stream: true`, reading the OpenAI SSE stream
 * through fetch so deltas can be appended live. The caller owns cancellation
 * through `options.signal` and sees the partial text it collected via onDelta
 * when an error or abort interrupts the stream.
 */
export async function streamPlaygroundChat(
  model: string,
  messages: PlaygroundMessage[],
  options: PlaygroundStreamOptions = {},
): Promise<string> {
  const body = JSON.stringify({
    model,
    messages,
    max_tokens: options.maxTokens ?? DEFAULT_MAX_TOKENS,
    stream: true,
  })
  const emptyReply = options.emptyReply ?? copy.pages.playground.emptyReply
  const response = await authorizedStreamFetch(body, options.signal)
  const contentType = response.headers.get('content-type')?.toLowerCase() ?? ''
  if (!contentType.includes('text/event-stream')) {
    return readNonStreamReply(response, options.onDelta, emptyReply)
  }
  return readSseReply(response, options.onDelta, emptyReply, options.signal)
}
