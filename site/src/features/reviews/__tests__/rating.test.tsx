import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'

import { copy } from '@/copy'

import { RatingBadge, RatingStars } from '../components/Rating'
import { ReviewImages } from '../components/ReviewImages'

const shared = copy.pages.reviews

afterEach(() => {
  cleanup()
})

describe('RatingStars', () => {
  it('exposes the two-decimal rating as an accessible name and shows the value when requested', () => {
    render(<RatingStars value={4.5} showValue />)

    const rating = screen.getByRole('img', { name: shared.ratingAria('4.50') })
    expect(rating).toBeTruthy()
    expect(screen.getByText('4.50')).toBeTruthy()
  })

  it('clamps out-of-range values for display', () => {
    render(<RatingStars value={9} />)
    expect(screen.getByRole('img', { name: shared.ratingAria('5.00') })).toBeTruthy()
  })
})

describe('RatingBadge', () => {
  it('shows average and review count when there are visible reviews', () => {
    render(<RatingBadge average={4.25} count={12} />)

    expect(
      screen.getByRole('img', { name: shared.ratingSummaryAria('4.25', 12) }),
    ).toBeTruthy()
    expect(screen.getByText('4.25')).toBeTruthy()
    expect(screen.getByText(new RegExp(shared.reviewCount(12)))).toBeTruthy()
  })

  it('renders nothing when the visible-review count is zero', () => {
    const { container } = render(<RatingBadge average={0} count={0} />)
    expect(container.firstChild).toBeNull()
  })
})

describe('ReviewImages', () => {
  it('renders only https links as safe external thumbnails and drops unsafe URLs', () => {
    const { container } = render(
      <ReviewImages
        images={[
          'https://cdn.example.com/a.png',
          'http://insecure.example.com/b.png',
          'javascript:alert(1)',
          'https://cdn.example.com/c.png',
        ]}
      />,
    )

    const links = screen.getAllByRole('link')
    expect(links).toHaveLength(2)
    expect(links[0]?.getAttribute('href')).toBe('https://cdn.example.com/a.png')
    expect(links[1]?.getAttribute('href')).toBe('https://cdn.example.com/c.png')
    for (const link of links) {
      expect(link.getAttribute('target')).toBe('_blank')
      expect(link.getAttribute('rel')).toContain('noopener')
      expect(link.getAttribute('rel')).toContain('noreferrer')
    }
    expect(screen.getByAltText(shared.imageAlt(1))).toBeTruthy()
    expect(screen.getByAltText(shared.imageAlt(2))).toBeTruthy()
    expect(container.querySelectorAll('img')).toHaveLength(2)
    expect(container.innerHTML).not.toContain('javascript:')
    expect(container.innerHTML).not.toContain('insecure.example.com')
  })

  it('renders nothing for an empty or missing image list', () => {
    const { container } = render(<ReviewImages images={[]} />)
    expect(container.firstChild).toBeNull()
  })
})
