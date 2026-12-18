import { describe, expect, it } from 'vitest'

import { noticeContentLength, noticeSummary } from '../format'

describe('system notice formatting', () => {
  it('counts Unicode code points like the backend rune limit', () => {
    expect(noticeContentLength('abc')).toBe(3)
    expect(noticeContentLength('公告😀')).toBe(3)
    expect(noticeContentLength('😀'.repeat(5000))).toBe(5000)
  })

  it('builds a one-line summary and falls back to the notice id when content is blank', () => {
    expect(noticeSummary('第一行\n\n第二行', 1)).toBe('第一行 第二行')
    expect(noticeSummary('a'.repeat(40), 1)).toBe(`${'a'.repeat(28)}…`)
    expect(noticeSummary('   ', 7)).toBe('公告 #7')
  })
})
