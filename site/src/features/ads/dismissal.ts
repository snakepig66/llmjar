/**
 * 侧栏广告关闭记忆：按 Asia/Shanghai 自然日记在 localStorage，当天不再展示，
 * 跨天后重新展示。只保存日期（YYYY-MM-DD），不写日志、URL 或任何广告内容；
 * localStorage 不可用时降级为仅本组件隐藏，不抛错。
 */

export const SIDEBAR_ADS_DISMISS_KEY = 'llmjar:sidebar-ads:dismissed:v1'

const SHANGHAI_OFFSET_MS = 8 * 60 * 60 * 1000
const SIDEBAR_ADS_DISMISS_EVENT = 'llmjar:sidebar-ads:dismissed'

/** Asia/Shanghai（UTC+8，无夏令时）的日期键，格式 YYYY-MM-DD。 */
export function shanghaiDayKey(date: Date = new Date()): string {
  return new Date(date.getTime() + SHANGHAI_OFFSET_MS).toISOString().slice(0, 10)
}

function defaultStorage(): Storage | null {
  try {
    return typeof window !== 'undefined' ? window.localStorage : null
  } catch {
    return null
  }
}

export function isSidebarAdsDismissedForDay(
  day: string,
  storage: Storage | null = defaultStorage(),
): boolean {
  if (!storage) return false
  try {
    return storage.getItem(SIDEBAR_ADS_DISMISS_KEY) === day
  } catch {
    return false
  }
}

export function dismissSidebarAdsForDay(
  day: string,
  storage: Storage | null = defaultStorage(),
): void {
  if (storage) {
    try {
      storage.setItem(SIDEBAR_ADS_DISMISS_KEY, day)
    } catch {
      // Private mode / quota errors only lose the cross-visit memory.
    }
  }
  // Notify every mounted rail (e.g. desktop aside and mobile drawer are both
  // mounted on the console) so dismissing one hides the others immediately.
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new Event(SIDEBAR_ADS_DISMISS_EVENT))
  }
}

/** Subscribe to same-page dismissal changes; returns the unsubscribe callback. */
export function subscribeSidebarAdsDismissal(listener: () => void): () => void {
  if (typeof window === 'undefined') return () => {}
  window.addEventListener(SIDEBAR_ADS_DISMISS_EVENT, listener)
  return () => window.removeEventListener(SIDEBAR_ADS_DISMISS_EVENT, listener)
}
