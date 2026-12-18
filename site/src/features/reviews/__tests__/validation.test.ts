import { describe, expect, it } from 'vitest'

import {
  contentLength,
  imageUrlsFromText,
  isHttpsUrl,
  safeReviewImages,
  validateReviewDraft,
} from '../validation'

describe('review URL and content helpers', () => {
  it('accepts https URLs with a host and rejects other schemes, blanks and whitespace', () => {
    expect(isHttpsUrl('https://cdn.example.com/a.png')).toBe(true)
    expect(isHttpsUrl('  https://cdn.example.com/a.png  ')).toBe(true)
    expect(isHttpsUrl('http://cdn.example.com/a.png')).toBe(false)
    expect(isHttpsUrl('javascript:alert(1)')).toBe(false)
    expect(isHttpsUrl('https://')).toBe(false)
    expect(isHttpsUrl('https://cdn.example.com/a b.png')).toBe(false)
    expect(isHttpsUrl('')).toBe(false)
  })

  it('counts content by code point, matching the backend rune limit', () => {
    expect(contentLength('评价')).toBe(2)
    expect(contentLength('😀')).toBe(1)
    expect(contentLength('😀'.repeat(1000))).toBe(1000)
  })

  it('splits image links by line and drops blank lines', () => {
    expect(
      imageUrlsFromText('  https://a.example/1.png \n\n https://b.example/2.png\n'),
    ).toEqual(['https://a.example/1.png', 'https://b.example/2.png'])
  })

  it('keeps only https image links for display, preserving order and dropping unsafe URLs', () => {
    expect(
      safeReviewImages([
        'https://cdn.example.com/a.png',
        'http://insecure.example.com/b.png',
        'javascript:alert(1)',
        'https://cdn.example.com/c.png',
      ]),
    ).toEqual(['https://cdn.example.com/a.png', 'https://cdn.example.com/c.png'])
    expect(safeReviewImages(undefined)).toEqual([])
  })
})

describe('validateReviewDraft', () => {
  const base = {
    rating: 5,
    content: '稳定',
    imageText: '',
  }

  it('returns no issues for a valid draft', () => {
    expect(
      validateReviewDraft({
        rating: 4,
        content: 'a'.repeat(1000),
        imageText: [
          'https://a.example/1.png',
          'https://a.example/2.png',
          'https://a.example/3.png',
        ].join('\n'),
      }),
    ).toEqual({})
  })

  it('rejects ratings outside 1..5 or non-integer ratings', () => {
    expect(validateReviewDraft({ ...base, rating: 0 })).toMatchObject({ rating: 'invalid' })
    expect(validateReviewDraft({ ...base, rating: 6 })).toMatchObject({ rating: 'invalid' })
    expect(validateReviewDraft({ ...base, rating: 4.5 })).toMatchObject({ rating: 'invalid' })
    expect(validateReviewDraft({ ...base, rating: 1 })).toEqual({})
    expect(validateReviewDraft({ ...base, rating: 5 })).toEqual({})
  })

  it('rejects content longer than 1000 characters but accepts exactly 1000', () => {
    expect(
      validateReviewDraft({ ...base, content: '字'.repeat(1001) }),
    ).toMatchObject({ content: 'tooLong' })
    expect(validateReviewDraft({ ...base, content: `  ${'字'.repeat(1000)}  ` })).toEqual({})
  })

  it('rejects more than three image links before checking each URL', () => {
    expect(
      validateReviewDraft({
        ...base,
        imageText: [
          'https://a.example/1.png',
          'https://a.example/2.png',
          'https://a.example/3.png',
          'https://a.example/4.png',
        ].join('\n'),
      }),
    ).toMatchObject({ images: 'tooMany' })
  })

  it('rejects any non-https or malformed image link', () => {
    expect(
      validateReviewDraft({
        ...base,
        imageText: 'https://a.example/1.png\nhttp://a.example/2.png',
      }),
    ).toMatchObject({ images: 'invalid' })
    expect(
      validateReviewDraft({ ...base, imageText: 'not-a-url' }),
    ).toMatchObject({ images: 'invalid' })
  })
})
