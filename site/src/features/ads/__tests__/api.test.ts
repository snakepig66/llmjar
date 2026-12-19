import { describe, expect, it } from 'vitest'

import {
  emptySidebarAds,
  isSafeAdUrl,
  isSidebarAdsEmpty,
  normalizeSidebarAds,
  resolveSidebarAds,
  sidebarAdsTextLength,
  type SidebarAds,
} from '../api'

const NOW = Date.parse('2026-12-19T10:00:00+08:00')
const NOW_SECONDS = Math.floor(NOW / 1000)

function ads(overrides: Partial<SidebarAds> = {}): SidebarAds {
  return { ...emptySidebarAds(), ...overrides }
}

describe('sidebar ads URL safety', () => {
  it('accepts empty links, site-relative paths and http(s) URLs', () => {
    expect(isSafeAdUrl('')).toBe(true)
    expect(isSafeAdUrl('/models')).toBe(true)
    expect(isSafeAdUrl('/ads/banner.png?x=1#top')).toBe(true)
    expect(isSafeAdUrl('https://example.com/promo')).toBe(true)
    expect(isSafeAdUrl('http://example.com/promo')).toBe(true)
  })

  it('rejects protocol-relative, unsafe schemes, backslashes and control characters', () => {
    expect(isSafeAdUrl('//evil.example.com/a.png')).toBe(false)
    expect(isSafeAdUrl('javascript:alert(1)')).toBe(false)
    expect(isSafeAdUrl('data:text/html,<script>alert(1)</script>')).toBe(false)
    expect(isSafeAdUrl('ftp://example.com/a.png')).toBe(false)
    expect(isSafeAdUrl('http:example.com')).toBe(false)
    expect(isSafeAdUrl('https://')).toBe(false)
    expect(isSafeAdUrl('/\\evil.example.com')).toBe(false)
    expect(isSafeAdUrl('/a\nb')).toBe(false)
    expect(isSafeAdUrl('/a b')).toBe(false)
  })
})

describe('sidebar ads text length', () => {
  it('counts Unicode runes like the backend (emoji count as one)', () => {
    expect(sidebarAdsTextLength('你好世界')).toBe(4)
    expect(sidebarAdsTextLength('🚀🚀')).toBe(2)
    expect(sidebarAdsTextLength('a'.repeat(60))).toBe(60)
  })
})

describe('normalizeSidebarAds', () => {
  it('pads missing slots to three empty entries and tolerates malformed input', () => {
    for (const raw of [null, undefined, 'bad', [], {}, { images: 'bad', texts: 1 }]) {
      const normalized = normalizeSidebarAds(raw, NOW)
      expect(normalized.images).toEqual([
        { image: '', url: '' },
        { image: '', url: '' },
        { image: '', url: '' },
      ])
      expect(normalized.texts).toEqual([
        { text: '', url: '' },
        { text: '', url: '' },
        { text: '', url: '' },
      ])
      expect(normalized.manual_expires).toEqual({})
      expect(normalized.rentable).toEqual([])
    }
  })

  it('keeps safe slots, drops unsafe links and overlong text, and trims values', () => {
    const normalized = normalizeSidebarAds(
      {
        images: [
          { image: ' /ads/a.png ', url: ' /models ' },
          { image: '/ads/b.png', url: 'javascript:alert(1)' },
          { image: 'data:image/png;base64,AAAA', url: '/models' },
          { image: '/ads/extra.png', url: '/models' },
        ],
        texts: [
          { text: ' 正常文案 ', url: 'https://example.com' },
          { text: 'x'.repeat(61), url: '/models' },
          { text: '无链接文字', url: '' },
        ],
        manual_expires: {
          image_1: NOW_SECONDS + 60,
          image_2: NOW_SECONDS,
          text_1: NOW_SECONDS + 120,
          bogus: NOW_SECONDS + 60,
          image_3: 'soon',
        },
        rentable: ['image_1', 'image_1', 'bogus', 'text_2'],
      },
      NOW,
    )

    expect(normalized.images).toEqual([
      { image: '/ads/a.png', url: '/models' },
      { image: '', url: '' },
      { image: '', url: '' },
    ])
    expect(normalized.texts).toEqual([
      { text: '正常文案', url: 'https://example.com' },
      { text: '', url: '' },
      { text: '无链接文字', url: '' },
    ])
    expect(normalized.manual_expires).toEqual({
      image_1: NOW_SECONDS + 60,
      text_1: NOW_SECONDS + 120,
    })
    expect(normalized.rentable).toEqual(['image_1', 'text_2'])
  })
})

describe('resolveSidebarAds', () => {
  it('renders only configured slots in slot order', () => {
    const resolved = resolveSidebarAds(
      ads({
        images: [
          { image: '/ads/a.png', url: '/models' },
          { image: '', url: '' },
          { image: '/ads/c.png', url: 'https://example.com/c' },
        ],
        texts: [
          { text: '', url: '' },
          { text: '第二条文案', url: '/models' },
          { text: '', url: '' },
        ],
      }),
      NOW,
    )
    expect(resolved.images.map((cell) => cell.slot)).toEqual(['image_1', 'image_3'])
    expect(resolved.texts.map((cell) => cell.slot)).toEqual(['text_2'])
  })

  it('turns empty rentable slots into placeholders without inventing links', () => {
    const resolved = resolveSidebarAds(
      ads({
        images: [{ image: '/ads/a.png', url: '/models' }, { image: '', url: '' }, { image: '', url: '' }],
        texts: [{ text: '', url: '' }, { text: '', url: '' }, { text: '', url: '' }],
        rentable: ['image_1', 'image_2', 'text_3'],
      }),
      NOW,
    )
    expect(resolved.images).toEqual([
      { kind: 'ad', slot: 'image_1', image: '/ads/a.png', url: '/models' },
      { kind: 'rentable', slot: 'image_2' },
    ])
    expect(resolved.texts).toEqual([{ kind: 'rentable', slot: 'text_3' }])
  })

  it('drops slots whose manual expiry has passed and reuses rentable for the empty slot', () => {
    const resolved = resolveSidebarAds(
      ads({
        images: [{ image: '/ads/a.png', url: '/models' }],
        texts: [{ text: '已过期文案', url: '/models' }],
        manual_expires: { image_1: NOW_SECONDS - 1, text_1: NOW_SECONDS - 1 },
        rentable: ['image_1'],
      }),
      NOW,
    )
    expect(resolved.images).toEqual([{ kind: 'rentable', slot: 'image_1' }])
    expect(resolved.texts).toEqual([])
  })

  it('returns no cells when everything is empty, but keeps rentable placeholders', () => {
    const empty = resolveSidebarAds(ads(), NOW)
    expect(empty).toEqual({ images: [], texts: [] })

    const rentableOnly = resolveSidebarAds(ads({ rentable: ['image_3', 'text_1'] }), NOW)
    expect(rentableOnly).toEqual({
      images: [{ kind: 'rentable', slot: 'image_3' }],
      texts: [{ kind: 'rentable', slot: 'text_1' }],
    })
  })

  it('re-checks unsafe URLs and overlong text even if they bypassed normalization', () => {
    const resolved = resolveSidebarAds(
      ads({
        images: [{ image: '/ads/a.png', url: 'javascript:alert(1)' }],
        texts: [{ text: 'y'.repeat(61), url: '/models' }],
      }),
      NOW,
    )
    expect(resolved).toEqual({ images: [], texts: [] })
  })
})

describe('isSidebarAdsEmpty', () => {
  it('treats empty content with no rentable slots as empty, and rentable as non-empty', () => {
    expect(isSidebarAdsEmpty(ads())).toBe(true)
    expect(isSidebarAdsEmpty(ads({ rentable: ['image_1'] }))).toBe(false)
    expect(
      isSidebarAdsEmpty(ads({ texts: [{ text: '有内容', url: '' }, { text: '', url: '' }, { text: '', url: '' }] })),
    ).toBe(false)
  })
})
