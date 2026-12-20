import { describe, expect, it } from 'vitest'

import { copy } from '@/copy'
import { emptySidebarAds, resolveSidebarAds } from '@/features/ads/api'

import {
  emptySidebarAdsForm,
  formFromSidebarAds,
  formToPreviewAds,
  validateSidebarAdsForm,
} from '../sidebar-ads-api'

const page = copy.pages.adminSidebarAds
const validation = page.validation
const NOW = Date.parse('2026-12-19T10:00:00+08:00')
// Far enough out that the fixture never expires: these tests pin NOW instead.
const FUTURE = '2031-12-20T10:00:00'
const FUTURE_UNIX = Math.floor(Date.parse(`${FUTURE}+08:00`) / 1000)
const PAST = '2026-12-18T10:00:00'

function formWith(
  mutate: (form: ReturnType<typeof emptySidebarAdsForm>) => void,
): ReturnType<typeof emptySidebarAdsForm> {
  const form = emptySidebarAdsForm()
  mutate(form)
  return form
}

describe('formFromSidebarAds', () => {
  it('maps slots, future expiry (Asia/Shanghai datetime-local) and rentable toggles', () => {
    const ads = {
      ...emptySidebarAds(),
      images: [
        { image: '/ads/a.png', url: '/models' },
        { image: '', url: '' },
        { image: '', url: '' },
      ],
      texts: [
        { text: '文案一', url: 'https://example.com' },
        { text: '', url: '' },
        { text: '', url: '' },
      ],
      manual_expires: { image_1: FUTURE_UNIX, text_1: FUTURE_UNIX + 60 },
      rentable: ['image_3', 'text_2'],
    }
    const form = formFromSidebarAds(ads)

    expect(form.images[0]).toEqual({ image: '/ads/a.png', url: '/models', expiresAt: FUTURE })
    expect(form.images[1]).toEqual({ image: '', url: '', expiresAt: '' })
    expect(form.texts[0]).toEqual({
      text: '文案一',
      url: 'https://example.com',
      expiresAt: '2031-12-20T10:01:00',
    })
    expect(form.rentable).toMatchObject({
      image_1: false,
      image_3: true,
      text_1: false,
      text_2: true,
    })
  })
})

describe('validateSidebarAdsForm', () => {
  it('accepts an all-empty form and emits three empty slots', () => {
    const result = validateSidebarAdsForm(emptySidebarAdsForm(), NOW)

    expect(result.errors).toEqual({})
    expect(result.payload).toEqual({
      images: [
        { image: '', url: '' },
        { image: '', url: '' },
        { image: '', url: '' },
      ],
      texts: [
        { text: '', url: '' },
        { text: '', url: '' },
        { text: '', url: '' },
      ],
      manual_expires: {},
      rentable: [],
    })
  })

  it('trims values, converts future expiry to Unix seconds and keeps rentable in canonical slot order', () => {
    const form = formWith((current) => {
      current.images[0] = {
        image: ' /ads/a.png ',
        url: ' /models ',
        expiresAt: FUTURE,
      }
      current.texts[1] = { text: ' 文案 ', url: 'https://example.com', expiresAt: '' }
      current.rentable.image_3 = true
      current.rentable.text_2 = true
    })
    const result = validateSidebarAdsForm(form, NOW)

    expect(result.errors).toEqual({})
    expect(result.payload).toEqual({
      images: [
        { image: '/ads/a.png', url: '/models' },
        { image: '', url: '' },
        { image: '', url: '' },
      ],
      texts: [
        { text: '', url: '' },
        { text: '文案', url: 'https://example.com' },
        { text: '', url: '' },
      ],
      manual_expires: { image_1: FUTURE_UNIX },
      rentable: ['image_3', 'text_2'],
    })
  })

  it('rejects unsafe image/link URLs and links without content', () => {
    const unsafeImage = validateSidebarAdsForm(
      formWith((current) => {
        current.images[0] = { image: 'javascript:alert(1)', url: '', expiresAt: '' }
      }),
      NOW,
    )
    expect(unsafeImage.payload).toBeNull()
    expect(unsafeImage.errors['image_1.image']).toBe(validation.imageUrlInvalid)

    const unsafeLink = validateSidebarAdsForm(
      formWith((current) => {
        current.images[0] = { image: '/ads/a.png', url: '//evil.example.com', expiresAt: '' }
      }),
      NOW,
    )
    expect(unsafeLink.errors['image_1.url']).toBe(validation.urlInvalid)

    const linkWithoutImage = validateSidebarAdsForm(
      formWith((current) => {
        current.images[0] = { image: '', url: '/models', expiresAt: '' }
      }),
      NOW,
    )
    expect(linkWithoutImage.errors['image_1.url']).toBe(validation.imageUrlRequiredForLink)

    const textLink = validateSidebarAdsForm(
      formWith((current) => {
        current.texts[2] = { text: '', url: '/models', expiresAt: '' }
      }),
      NOW,
    )
    expect(textLink.errors['text_3.url']).toBe(validation.textRequiredForLink)

    const textUnsafeLink = validateSidebarAdsForm(
      formWith((current) => {
        current.texts[0] = { text: '文案', url: 'data:text/html,hi', expiresAt: '' }
      }),
      NOW,
    )
    expect(textUnsafeLink.errors['text_1.url']).toBe(validation.urlInvalid)
  })

  it('accepts 60 runes and rejects 61 runes including emoji', () => {
    const ok = validateSidebarAdsForm(
      formWith((current) => {
        current.texts[0] = { text: 'a'.repeat(60), url: '', expiresAt: '' }
      }),
      NOW,
    )
    expect(ok.errors).toEqual({})
    expect(ok.payload?.texts[0].text).toBe('a'.repeat(60))

    const tooLong = validateSidebarAdsForm(
      formWith((current) => {
        current.texts[0] = { text: '🚀'.repeat(61), url: '', expiresAt: '' }
      }),
      NOW,
    )
    expect(tooLong.payload).toBeNull()
    expect(tooLong.errors['text_1.text']).toBe(validation.textTooLong)
  })

  it('rejects malformed, past or current expiry times', () => {
    const malformed = validateSidebarAdsForm(
      formWith((current) => {
        current.images[0] = { image: '/ads/a.png', url: '', expiresAt: 'not-a-date' }
      }),
      NOW,
    )
    expect(malformed.errors['image_1.expiresAt']).toBe(validation.expiresInvalid)

    const past = validateSidebarAdsForm(
      formWith((current) => {
        current.texts[0] = { text: '文案', url: '', expiresAt: PAST }
      }),
      NOW,
    )
    expect(past.errors['text_1.expiresAt']).toBe(validation.expiresPast)

    const now = validateSidebarAdsForm(
      formWith((current) => {
        current.texts[0] = { text: '文案', url: '', expiresAt: '2026-12-19T10:00:00' }
      }),
      NOW,
    )
    expect(now.errors['text_1.expiresAt']).toBe(validation.expiresPast)
  })
})

describe('formToPreviewAds', () => {
  it('keeps only safe content and future expiry so preview matches what the site receives', () => {
    const form = formWith((current) => {
      current.images[0] = { image: '/ads/a.png', url: 'javascript:alert(1)', expiresAt: '' }
      current.images[1] = { image: '/ads/b.png', url: '/models', expiresAt: FUTURE }
      current.texts[0] = { text: '文案', url: '/models', expiresAt: PAST }
      current.rentable.image_1 = true
    })
    const preview = formToPreviewAds(form, NOW)

    expect(preview.images).toEqual([
      { image: '', url: '' },
      { image: '/ads/b.png', url: '/models' },
      { image: '', url: '' },
    ])
    expect(preview.texts[0]).toEqual({ text: '文案', url: '/models' })
    expect(preview.manual_expires).toEqual({ image_2: FUTURE_UNIX })

    const resolved = resolveSidebarAds(preview, NOW)
    expect(resolved.images).toEqual([
      { kind: 'rentable', slot: 'image_1' },
      { kind: 'ad', slot: 'image_2', image: '/ads/b.png', url: '/models' },
    ])
    expect(resolved.texts).toEqual([{ kind: 'ad', slot: 'text_1', text: '文案', url: '/models' }])
  })
})
