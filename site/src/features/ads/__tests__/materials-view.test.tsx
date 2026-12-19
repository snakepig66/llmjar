import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'

import { copy } from '@/copy'

import { AdMaterialsView } from '../AdMaterialsView'

const labels = copy.pages.adminAdSlots.drawer.materialsLabels

afterEach(() => {
  cleanup()
})

describe('AdMaterialsView', () => {
  it('renders a safe image preview and an external target link with safe rel', () => {
    const { container } = render(
      <AdMaterialsView
        kind="image"
        imageUrl="https://cdn.example.com/a.png"
        targetUrl="https://example.com/landing"
        text=""
        labels={labels}
      />,
    )

    const image = container.querySelector('img')
    expect(image?.getAttribute('src')).toBe('https://cdn.example.com/a.png')
    expect(image?.getAttribute('alt')).toBe(labels.image)

    const link = screen.getByRole('link', { name: 'https://example.com/landing' })
    expect(link.getAttribute('href')).toBe('https://example.com/landing')
    expect(link.getAttribute('target')).toBe('_blank')
    expect(link.getAttribute('rel')).toBe('noopener noreferrer')
  })

  it('shows unsafe image and target URLs as plain text without img or anchor', () => {
    const { container } = render(
      <AdMaterialsView
        kind="image"
        imageUrl="javascript:alert(1)"
        targetUrl="data:text/html,hi"
        text=""
        labels={labels}
      />,
    )

    expect(container.querySelector('img')).toBeNull()
    expect(screen.queryByRole('link')).toBeNull()
    expect(container.textContent).toContain('javascript:alert(1)')
    expect(container.textContent).toContain(labels.unsafeImage)
    expect(container.textContent).toContain('data:text/html,hi')
    expect(container.textContent).toContain(labels.unsafeTarget)
  })

  it('renders a relative target link and text creative in compact mode', () => {
    render(
      <AdMaterialsView
        kind="text"
        imageUrl=""
        targetUrl="/models"
        text="限时优惠"
        labels={labels}
        compact
      />,
    )

    expect(screen.getByText('限时优惠')).toBeTruthy()
    const link = screen.getByRole('link', { name: '/models' })
    expect(link.getAttribute('href')).toBe('/models')
    expect(link.getAttribute('target')).toBe('_blank')
    expect(link.getAttribute('rel')).toBe('noopener noreferrer')
  })

  it('does not render an image in compact mode and falls back to missing-field labels', () => {
    const { container, rerender } = render(
      <AdMaterialsView
        kind="image"
        imageUrl="/ads/banner.png"
        targetUrl="/models"
        text=""
        labels={labels}
        compact
      />,
    )
    expect(container.querySelector('img')).toBeNull()
    expect(container.textContent).toContain('/ads/banner.png')

    rerender(
      <AdMaterialsView
        kind="text"
        imageUrl=""
        targetUrl=""
        text=""
        labels={labels}
      />,
    )
    expect(screen.getByText(labels.noText)).toBeTruthy()
    expect(screen.getByText(labels.noTarget)).toBeTruthy()
  })
})
