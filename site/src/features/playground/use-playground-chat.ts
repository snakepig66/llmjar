import { useEffect, useRef, useState } from 'react'

import { copy } from '@/copy'
import { ApiError } from '@/lib/api'

import {
  postPlaygroundChat,
  streamPlaygroundChat,
  type PlaygroundMessage,
} from './api'

const page = copy.pages.playground

export interface PlaygroundChatController {
  messages: PlaygroundMessage[]
  input: string
  setInput: (value: string) => void
  sending: boolean
  /** Text received so far for the assistant message being generated. */
  draft: string
  error: string | null
  send: (model: string, streaming: boolean) => Promise<void>
  stop: () => void
  clear: () => void
  reset: () => void
  clearError: () => void
}

/**
 * Conversation state for the playground.
 *
 * A request owns an AbortController; clear/new-session abort it and bump the
 * sequence so late deltas or a late rejection from the cancelled request are
 * ignored. If a stream is stopped or errors after some text arrived, that
 * partial assistant reply is kept in the transcript (and in the history sent
 * with the next turn) while the error is shown separately.
 */
export function usePlaygroundChat(): PlaygroundChatController {
  const [messages, setMessages] = useState<PlaygroundMessage[]>([])
  const [input, setInput] = useState('')
  const [sending, setSending] = useState(false)
  const [draft, setDraft] = useState('')
  const [error, setError] = useState<string | null>(null)
  const requestSeq = useRef(0)
  const draftRef = useRef('')
  const controllerRef = useRef<AbortController | null>(null)

  useEffect(
    () => () => {
      requestSeq.current += 1
      controllerRef.current?.abort()
      controllerRef.current = null
    },
    [],
  )

  function stop() {
    controllerRef.current?.abort()
  }

  function clear() {
    requestSeq.current += 1
    controllerRef.current?.abort()
    controllerRef.current = null
    draftRef.current = ''
    setMessages([])
    setDraft('')
    setError(null)
    setSending(false)
  }

  function reset() {
    clear()
    setInput('')
  }

  function clearError() {
    setError(null)
  }

  async function send(model: string, streaming: boolean) {
    const text = input.trim()
    if (!text || controllerRef.current) return
    if (!model) {
      setError(page.missingModel)
      return
    }

    const next: PlaygroundMessage[] = [...messages, { role: 'user', content: text }]
    setMessages(next)
    setInput('')
    setError(null)
    setSending(true)
    setDraft('')
    draftRef.current = ''

    const controller = new AbortController()
    controllerRef.current = controller
    const seq = requestSeq.current + 1
    requestSeq.current = seq

    try {
      let reply: string
      if (streaming) {
        reply = await streamPlaygroundChat(model, next, {
          signal: controller.signal,
          onDelta: (delta) => {
            if (requestSeq.current !== seq || controller.signal.aborted) return
            draftRef.current += delta
            setDraft(draftRef.current)
          },
        })
      } else {
        reply = await postPlaygroundChat(model, next, { signal: controller.signal })
      }

      // The conversation was cleared or replaced while the request was on its
      // way back; the reset already owns the UI state.
      if (requestSeq.current !== seq) return
      if (controller.signal.aborted) {
        // The response landed just as the user pressed stop; keep whatever
        // text we have (streamed deltas, or the completed one-shot reply).
        const partial = draftRef.current || reply
        if (partial) {
          setMessages((previous) => [...previous, { role: 'assistant', content: partial }])
        }
        draftRef.current = ''
        setDraft('')
        setSending(false)
        return
      }

      setMessages((previous) => [...previous, { role: 'assistant', content: reply }])
      draftRef.current = ''
      setDraft('')
      setSending(false)
    } catch (err) {
      if (requestSeq.current !== seq) return
      const partial = draftRef.current
      if (partial) {
        setMessages((previous) => [...previous, { role: 'assistant', content: partial }])
      }
      draftRef.current = ''
      setDraft('')
      setSending(false)
      if (!controller.signal.aborted) {
        setError(err instanceof ApiError ? err.message || page.failed : page.failed)
      }
    } finally {
      if (controllerRef.current === controller) controllerRef.current = null
    }
  }

  return { messages, input, setInput, sending, draft, error, send, stop, clear, reset, clearError }
}
