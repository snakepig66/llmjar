/**
 * Search/navigation helpers for the ported new-api management pages.
 *
 * The original features read and write URL search params through the new-api
 * route API. In the site each page lives under `/console/ops/...`; the helpers
 * patch the URL through the History API so a ported page also works as a plain
 * component tree (unit tests render it without a router).
 */
import { useNavigate } from '@tanstack/react-router'
import { useMemo, useSyncExternalStore } from 'react'

export type SearchRecord = Record<string, unknown>

export type LegacyNavigateOptions = {
  search?:
    | true
    | SearchRecord
    | ((prev: SearchRecord) => Partial<SearchRecord> | SearchRecord)
  replace?: boolean
}

export type LegacyNavigateFn = (opts: LegacyNavigateOptions) => void

function getSnapshot(): string {
  return typeof window === 'undefined' ? '' : window.location.search
}

function parseSearch(raw: string): SearchRecord {
  return Object.fromEntries(new URLSearchParams(raw).entries()) as SearchRecord
}

function resolveSearch(
  search: NonNullable<LegacyNavigateOptions['search']>,
  prev: SearchRecord
): SearchRecord {
  if (search === true) return prev
  if (typeof search === 'function') return search(prev) as SearchRecord
  return search
}

function buildQuery(next: SearchRecord): string {
  const params = new URLSearchParams()
  for (const [key, value] of Object.entries(next)) {
    if (value === undefined || value === null || value === '') continue
    if (Array.isArray(value)) {
      for (const item of value) params.append(key, String(item))
    } else {
      params.set(key, String(value))
    }
  }
  return params.toString()
}

function createLegacyRoute(path: string) {
  const listeners = new Set<() => void>()

  function subscribe(listener: () => void): () => void {
    listeners.add(listener)
    if (typeof window !== 'undefined') {
      window.addEventListener('popstate', listener)
    }
    return () => {
      listeners.delete(listener)
      if (typeof window !== 'undefined') {
        window.removeEventListener('popstate', listener)
      }
    }
  }

  /** Current search params of the page, re-rendering on URL changes. */
  function useSearch(): SearchRecord {
    const raw = useSyncExternalStore(subscribe, getSnapshot, () => '')
    return useMemo(() => parseSearch(raw), [raw])
  }

  /**
   * Patch the page's search params. The router's own navigate keeps the route
   * in sync when the page is mounted under the app router; otherwise this falls
   * back to the History API. The target is always an absolute path, so the
   * helper needs no `from` and stays independent of the generated route tree.
   */
  function usePageNavigate(): LegacyNavigateFn {
    const navigate = useNavigate()
    return (opts) => {
      if (typeof window === 'undefined') return
      const prev = parseSearch(window.location.search)
      const next =
        opts.search === undefined ? prev : resolveSearch(opts.search, prev)
      const query = buildQuery(next)
      const url = query ? `${path}?${query}` : path

      window.history.replaceState(null, '', url)
      for (const listener of listeners) listener()
      void navigate({
        to: path,
        search: next,
        replace: opts.replace,
      })
    }
  }

  return { useSearch, useNavigate: usePageNavigate }
}

const channelsRoute = createLegacyRoute('/console/ops/channels')

/** Current channel-page search params, re-rendering on URL changes. */
export const useLegacyChannelsSearch = channelsRoute.useSearch

/** Patch channel-page search params. */
export const useLegacyChannelsNavigate = channelsRoute.useNavigate

const taskPluginsRoute = createLegacyRoute('/console/ops/task-plugins')

/** Current task-plugin-page search params, re-rendering on URL changes. */
export const useLegacyTaskPluginsSearch = taskPluginsRoute.useSearch

/** Patch task-plugin-page search params. */
export const useLegacyTaskPluginsNavigate = taskPluginsRoute.useNavigate
