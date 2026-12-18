/**
 * Playground chat call: POST /pg/chat/completions.
 *
 * /pg is served outside /api (router/relay-router.go) and authenticates with
 * the signed-in browser session through middleware.UserAuth, so no API key is
 * involved. lib/api.ts keeps /pg paths as-is (it only prefixes /api for the
 * management endpoints). The reply is billed to the user's balance at official
 * prices, which is why both the playground page and the one-shot trial drawer
 * share this single request helper.
 */

import { copy } from '@/copy'
import { ApiError, api } from '@/lib/api'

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
}

const DEFAULT_MAX_TOKENS = 2048
const DEFAULT_TIMEOUT_MS = 120_000

function requestSignal(timeoutMs: number): AbortSignal | undefined {
  if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') {
    return AbortSignal.timeout(timeoutMs)
  }
  return undefined
}

export async function postPlaygroundChat(
  model: string,
  messages: PlaygroundMessage[],
  options: PlaygroundChatOptions = {},
): Promise<string> {
  const payload = await api.post<{
    choices?: Array<{ message?: { content?: string } }>
  }>(
    '/pg/chat/completions',
    {
      model,
      messages,
      max_tokens: options.maxTokens ?? DEFAULT_MAX_TOKENS,
      stream: false,
    },
    { signal: requestSignal(options.timeoutMs ?? DEFAULT_TIMEOUT_MS) },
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
