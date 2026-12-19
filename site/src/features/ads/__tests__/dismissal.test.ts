import { afterEach, describe, expect, it } from 'vitest'

import {
  SIDEBAR_ADS_DISMISS_KEY,
  dismissSidebarAdsForDay,
  isSidebarAdsDismissedForDay,
  shanghaiDayKey,
} from '../dismissal'

afterEach(() => {
  localStorage.clear()
})

describe('sidebar ads dismissal day key', () => {
  it('uses the Asia/Shanghai date, rolling over at 16:00 UTC', () => {
    expect(shanghaiDayKey(new Date('2026-12-19T15:59:59Z'))).toBe('2026-12-19')
    expect(shanghaiDayKey(new Date('2026-12-19T16:00:00Z'))).toBe('2026-12-20')
    expect(shanghaiDayKey(new Date('2026-12-19T10:00:00+08:00'))).toBe('2026-12-19')
  })
})

describe('sidebar ads dismissal storage', () => {
  it('remembers the dismissed day and only hides on that day', () => {
    expect(isSidebarAdsDismissedForDay('2026-12-19')).toBe(false)

    dismissSidebarAdsForDay('2026-12-19')
    expect(localStorage.getItem(SIDEBAR_ADS_DISMISS_KEY)).toBe('2026-12-19')
    expect(isSidebarAdsDismissedForDay('2026-12-19')).toBe(true)
    expect(isSidebarAdsDismissedForDay('2026-12-20')).toBe(false)
  })

  it('degrades safely when localStorage is unavailable', () => {
    expect(isSidebarAdsDismissedForDay('2026-12-19', null)).toBe(false)
    expect(() => dismissSidebarAdsForDay('2026-12-19', null)).not.toThrow()

    const throwing = {
      getItem: () => {
        throw new Error('blocked')
      },
      setItem: () => {
        throw new Error('blocked')
      },
    } as unknown as Storage
    expect(isSidebarAdsDismissedForDay('2026-12-19', throwing)).toBe(false)
    expect(() => dismissSidebarAdsForDay('2026-12-19', throwing)).not.toThrow()
  })
})
