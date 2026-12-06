import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { subscribeRelayEvents } from './relay-events'

type Listener = ((event: MessageEvent<string>) => void) | null

function fakeEventSource() {
  const sources: Array<{
    url: string
    onmessage: Listener
    onopen: (() => void) | null
    onerror: (() => void) | null
    listeners: Map<string, () => void>
    close: ReturnType<typeof vi.fn>
  }> = []
  class FakeEventSource {
    url: string
    onmessage: Listener = null
    onopen: (() => void) | null = null
    onerror: (() => void) | null = null
    listeners = new Map<string, () => void>()
    close = vi.fn()
    constructor(url: string) {
      this.url = url
      sources.push(this)
    }
    addEventListener(type: string, handler: () => void) {
      this.listeners.set(type, handler)
    }
  }
  vi.stubGlobal('EventSource', FakeEventSource)
  return sources
}

describe('subscribeRelayEvents', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('connects to the public events endpoint and hands parsed events to the callback', () => {
    const sources = fakeEventSource()
    const received: unknown[] = []
    const stop = subscribeRelayEvents((event) => received.push(event))

    expect(sources[0]?.url).toBe('/api/marketplace/stats/events')
    sources[0]?.onmessage?.({ data: '{"vendor":"deepseek","ok":true,"ms":4100}' } as MessageEvent<string>)
    sources[0]?.onmessage?.({ data: '{"vendor":"claude","ok":false,"ms":900}' } as MessageEvent<string>)
    sources[0]?.onmessage?.({ data: 'not json' } as MessageEvent<string>)
    sources[0]?.onmessage?.({ data: '' } as MessageEvent<string>)

    expect(received).toEqual([
      { vendor: 'deepseek', ok: true, ms: 4100 },
      { vendor: 'claude', ok: false, ms: 900 },
    ])
    stop()
    expect(sources[0]?.close).toHaveBeenCalledTimes(1)
  })

  it('stops retrying for the rest of the visit after a capacity event', () => {
    const sources = fakeEventSource()
    const stop = subscribeRelayEvents(() => {})

    sources[0]?.listeners.get('capacity')?.()
    sources[0]?.onerror?.()
    vi.advanceTimersByTime(120_000)

    expect(sources).toHaveLength(1)
    stop()
  })

  it('reconnects with a growing delay after an error', () => {
    const sources = fakeEventSource()
    const stop = subscribeRelayEvents(() => {})

    sources[0]?.onerror?.()
    vi.advanceTimersByTime(2_000)
    expect(sources).toHaveLength(2)

    sources[1]?.onerror?.()
    vi.advanceTimersByTime(2_000)
    expect(sources).toHaveLength(2)
    vi.advanceTimersByTime(2_000)
    expect(sources).toHaveLength(3)
    stop()
  })

  it('is inert when EventSource is unavailable', () => {
    vi.stubGlobal('EventSource', undefined)
    const received: unknown[] = []
    const stop = subscribeRelayEvents((event) => received.push(event))

    expect(() => stop()).not.toThrow()
    expect(received).toEqual([])
  })
})
