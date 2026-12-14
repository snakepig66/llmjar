import { useEffect, useRef, useState } from 'react'

import { cn } from '@/lib/cn'
import { withLogoVersion } from '@/features/market/model-logo'
import { subscribeRelayEvents, type RelayEvent } from '@/features/market/relay-events'

export const ROUTING_NODES = [
  { id: 'deepseek', label: 'DeepSeek', logo: '/vendors/deepseek.svg' },
  { id: 'claude', label: 'Claude', logo: '/vendors/claude.svg' },
  { id: 'openai', label: 'OpenAI', logo: '/vendors/openai.svg' },
  { id: 'gemini', label: 'Gemini', logo: '/vendors/gemini.svg' },
] as const

export type RoutingNodeId = (typeof ROUTING_NODES)[number]['id']

/** A lit node stays lit this long after its last request. */
export const NODE_LIT_MS = 1_400
/** The light dot travels from the router to the vendor in this long. */
export const DOT_TRAVEL_MS = 620

interface Spark {
  id: number
  vendor: RoutingNodeId
  ok: boolean
  /** Points along router → vendor in the diagram's coordinate space. */
  path: string
}

interface LitState {
  since: number
  ok: boolean
}

let sparkSeq = 0

/**
 * Routing diagram driven by real traffic. Each finished relay request lights
 * its vendor node and sends a dot from the router to it. With no stream (or
 * when the server is over capacity) the diagram simply stays static.
 */
export function RoutingTopologyDiagram() {
  const root = useRef<HTMLDivElement | null>(null)
  const routerRef = useRef<HTMLDivElement | null>(null)
  const nodeRefs = useRef<Partial<Record<RoutingNodeId, HTMLDivElement | null>>>({})

  const [sparks, setSparks] = useState<Spark[]>([])
  const [lit, setLit] = useState<Partial<Record<RoutingNodeId, LitState>>>({})

  useEffect(() => {
    const litTimers: Partial<Record<RoutingNodeId, number>> = {}

    function pathTo(vendor: RoutingNodeId): string {
      const box = root.current?.getBoundingClientRect()
      const from = routerRef.current?.getBoundingClientRect()
      const to = nodeRefs.current[vendor]?.getBoundingClientRect()
      if (!box || !from || !to) return ''
      const x0 = from.right - box.left
      const y0 = from.top + from.height / 2 - box.top
      const x1 = to.left - box.left
      const y1 = to.top + to.height / 2 - box.top
      // Ease out of the router horizontally, then curve into the node.
      const bend = Math.max(24, (x1 - x0) * 0.45)
      return `M${x0} ${y0} C${x0 + bend} ${y0}, ${x1 - bend} ${y1}, ${x1} ${y1}`
    }

    const unsubscribe = subscribeRelayEvents((event: RelayEvent) => {
      const vendor = event.vendor as RoutingNodeId
      if (!ROUTING_NODES.some((node) => node.id === vendor)) return
      const path = pathTo(vendor)
      if (!path) return

      const id = ++sparkSeq
      setSparks((current) => [...current.slice(-11), { id, vendor, ok: event.ok, path }])
      window.setTimeout(() => {
        setSparks((current) => current.filter((spark) => spark.id !== id))
      }, DOT_TRAVEL_MS + 120)

      setLit((current) => ({ ...current, [vendor]: { since: Date.now(), ok: event.ok } }))
      if (litTimers[vendor] !== undefined) window.clearTimeout(litTimers[vendor])
      litTimers[vendor] = window.setTimeout(() => {
        setLit((current) => {
          const next = { ...current }
          delete next[vendor]
          return next
        })
      }, NODE_LIT_MS)
    })

    return () => {
      unsubscribe()
      for (const timer of Object.values(litTimers)) {
        if (timer !== undefined) window.clearTimeout(timer)
      }
    }
  }, [])

  return (
    <div
      ref={root}
      className="relative overflow-hidden rounded-2xl border border-line bg-bg-soft p-4 sm:p-5"
    >
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 bg-[linear-gradient(to_right,rgb(226_232_240/0.55)_1px,transparent_1px),linear-gradient(to_bottom,rgb(226_232_240/0.55)_1px,transparent_1px)] bg-[size:28px_28px] opacity-65"
      />
      <div className="relative flex flex-col items-center justify-between gap-3 sm:flex-row sm:gap-0">
        <div className="shrink-0 rounded-xl border border-line bg-surface px-3.5 py-2 text-meta font-medium text-ink shadow-[0_2px_8px_rgba(15,23,42,0.05)]">
          您的应用 Key
        </div>

        <svg
          width="44"
          height="16"
          viewBox="0 0 44 16"
          fill="none"
          aria-hidden="true"
          className="hidden shrink-0 sm:block"
        >
          <path d="M0 8H40" stroke="#94a3b8" strokeOpacity="0.6" strokeWidth="1.5" />
          <path d="M36 4L41 8L36 12" stroke="#3b5bff" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
        </svg>

        <div
          ref={routerRef}
          className="shrink-0 rounded-xl bg-[linear-gradient(135deg,#4e6eff_0%,#3b5bff_55%,#2641d4_100%)] px-4 py-2 text-meta font-semibold text-white shadow-[0_10px_24px_-6px_rgba(59,91,255,0.55)] ring-1 ring-white/25"
        >
          LLMJar 智能路由
        </div>

        <svg
          width="52"
          height="132"
          viewBox="0 0 52 132"
          fill="none"
          aria-hidden="true"
          className="hidden shrink-0 sm:block"
        >
          <path d="M0 66 C22 66, 22 15, 52 15" stroke="#3b5bff" strokeOpacity="0.45" strokeWidth="1.5" />
          <path d="M0 66 C24 66, 24 49, 52 49" stroke="#3b5bff" strokeOpacity="0.45" strokeWidth="1.5" />
          <path d="M0 66 C24 66, 24 83, 52 83" stroke="#3b5bff" strokeOpacity="0.45" strokeWidth="1.5" />
          <path d="M0 66 C22 66, 22 117, 52 117" stroke="#3b5bff" strokeOpacity="0.45" strokeWidth="1.5" />
        </svg>

        <div className="grid w-full grid-cols-2 gap-2 sm:w-[116px] sm:grid-cols-1">
          {ROUTING_NODES.map((node) => {
            const state = lit[node.id]
            return (
              <div
                key={node.id}
                ref={(element) => {
                  nodeRefs.current[node.id] = element
                }}
                data-lit={state ? (state.ok ? 'ok' : 'fail') : undefined}
                className={cn(
                  'flex items-center gap-2 rounded-xl border px-3 py-1.5 text-caption font-medium shadow-[0_1px_3px_rgba(15,23,42,0.04)] transition-[border-color,box-shadow,background-color,color] duration-300',
                  state
                    ? state.ok
                      ? 'border-brand/60 bg-brand-soft/70 text-brand-ink shadow-[0_0_0_3px_rgba(77,107,254,0.14),0_2px_10px_-2px_rgba(59,91,255,0.45)]'
                      : 'border-danger/60 bg-danger/5 text-danger shadow-[0_0_0_3px_rgba(229,72,77,0.12)]'
                    : 'border-line bg-surface text-ink',
                )}
              >
                <img
                  src={withLogoVersion(node.logo)}
                  alt=""
                  aria-hidden="true"
                  width={16}
                  height={16}
                  className="h-4 w-4 shrink-0 object-contain"
                />
                <span>{node.label}</span>
              </div>
            )
          })}
        </div>
      </div>

      {/* Traveling dots: one SVG overlay in the diagram's own coordinate space. */}
      {sparks.length > 0 ? (
        <svg
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 h-full w-full"
        >
          {sparks.map((spark) => (
            <g key={spark.id}>
              <path
                d={spark.path}
                fill="none"
                stroke={spark.ok ? '#3b5bff' : '#e5484d'}
                strokeWidth="2"
                strokeLinecap="round"
                strokeOpacity="0.28"
                strokeDasharray="3 7"
              />
              <circle r="3.5" fill={spark.ok ? '#3b5bff' : '#e5484d'}>
                <animateMotion
                  dur={`${DOT_TRAVEL_MS}ms`}
                  fill="freeze"
                  calcMode="spline"
                  keySplines="0.2 0.7 0.3 1"
                  path={spark.path}
                />
              </circle>
            </g>
          ))}
        </svg>
      ) : null}
    </div>
  )
}
