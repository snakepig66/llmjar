/**
 * Public relay event stream: GET /api/marketplace/stats/events (Server-Sent
 * Events). The server pushes one anonymized event per finished relay request:
 * {vendor, ok, ms}. It names only the routing vendor, never a user, key, token
 * counts, model or IP.
 */

export interface RelayEvent {
  /** Routing node to light: deepseek | claude | openai | gemini. Empty = unknown. */
  vendor: string
  ok: boolean
  ms: number
}

export type RelayEventHandler = (event: RelayEvent) => void

const RECONNECT_MIN_MS = 2_000
const RECONNECT_MAX_MS = 30_000
/** With no traffic the server sends a keep-alive comment every 20s. */
const STALE_AFTER_MS = 60_000

/**
 * Subscribe to the public relay events. Returns an unsubscribe function.
 *
 * Falls back silently when EventSource is unavailable or the server answers
 * with its "capacity" event (too many open streams): the caller keeps its
 * 5-second aggregate polling either way, so a closed stream is harmless.
 */
export function subscribeRelayEvents(onEvent: RelayEventHandler): () => void {
  if (typeof window === 'undefined' || typeof window.EventSource === 'undefined') {
    return () => {}
  }

  let source: EventSource | null = null
  let closed = false
  let reconnectDelay = RECONNECT_MIN_MS
  let timer: number | null = null
  let staleTimer: number | null = null

  function clearTimers() {
    if (timer !== null) window.clearTimeout(timer)
    if (staleTimer !== null) window.clearTimeout(staleTimer)
    timer = null
    staleTimer = null
  }

  function scheduleReconnect() {
    if (closed) return
    window.setTimeout(() => {
      if (closed) return
      reconnectDelay = Math.min(reconnectDelay * 2, RECONNECT_MAX_MS)
      connect()
    }, reconnectDelay)
  }

  function armStaleWatchdog() {
    if (staleTimer !== null) window.clearTimeout(staleTimer)
    // A stream that stays silent longer than two keep-alives is dead behind a
    // proxy; reconnect instead of waiting on it.
    staleTimer = window.setTimeout(() => {
      source?.close()
      scheduleReconnect()
    }, STALE_AFTER_MS)
  }

  function connect() {
    if (closed) return
    source = new EventSource(`${import.meta.env.VITE_API_BASE ?? ''}/api/marketplace/stats/events`)

    source.onopen = () => {
      reconnectDelay = RECONNECT_MIN_MS
      armStaleWatchdog()
    }
    source.onmessage = (message: MessageEvent<string>) => {
      armStaleWatchdog()
      const event = parseRelayEvent(message.data)
      if (event) onEvent(event)
    }
    // "capacity" means the server declined the stream; stop retrying this
    // visit so a busy homepage cannot hammer the endpoint.
    source.addEventListener('capacity', () => {
      source?.close()
      closed = true
      clearTimers()
    })
    source.onerror = () => {
      source?.close()
      scheduleReconnect()
    }
  }

  connect()

  return () => {
    closed = true
    clearTimers()
    source?.close()
  }
}

function parseRelayEvent(raw: string): RelayEvent | null {
  if (!raw) return null
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return null
  }
  if (typeof parsed !== 'object' || parsed === null) return null
  const record = parsed as Record<string, unknown>
  return {
    vendor: typeof record.vendor === 'string' ? record.vendor : '',
    ok: record.ok !== false,
    ms: typeof record.ms === 'number' && Number.isFinite(record.ms) ? record.ms : 0,
  }
}
