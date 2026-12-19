import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { copy } from '@/copy'
import { formatYuan } from '@/lib/money'
import { formatDateTime } from '@/lib/time'

import { AdSlotBoard } from '../AdSlotBoard'
import type { AdSlotView } from '../ad-slots'

const page = copy.pages.consoleAds

const EXPIRES_AT = 1_700_300_000

const SLOTS: AdSlotView[] = [
  {
    slot_key: 'image_1',
    kind: 'image',
    rentable: true,
    available: true,
    reason: '',
    price_per_day_micro: 2_000_000,
    active_order: null,
    pending_order: null,
  },
  {
    slot_key: 'image_2',
    kind: 'image',
    rentable: false,
    available: false,
    reason: 'not_rentable',
    price_per_day_micro: 2_000_000,
    active_order: null,
    pending_order: null,
  },
  {
    slot_key: 'image_3',
    kind: 'image',
    rentable: true,
    available: false,
    reason: 'pending',
    price_per_day_micro: 2_000_000,
    active_order: null,
    pending_order: {
      id: 12,
      slot_key: 'image_3',
      kind: 'image',
      status: 'pending_review',
      days: 3,
      price_per_day_micro: 2_000_000,
      total_micro: 6_000_000,
      starts_at: 0,
      expires_at: 0,
      created_at: 1_700_000_000,
    },
  },
  {
    slot_key: 'text_1',
    kind: 'text',
    rentable: true,
    available: true,
    reason: '',
    price_per_day_micro: 1_000_000,
    active_order: null,
    pending_order: null,
  },
  {
    slot_key: 'text_2',
    kind: 'text',
    rentable: true,
    available: false,
    reason: 'occupied',
    price_per_day_micro: 1_000_000,
    active_order: {
      id: 11,
      slot_key: 'text_2',
      kind: 'text',
      status: 'active',
      days: 2,
      price_per_day_micro: 1_000_000,
      total_micro: 2_000_000,
      starts_at: 1_700_000_000,
      expires_at: EXPIRES_AT,
      created_at: 1_700_000_000,
    },
    pending_order: null,
  },
  {
    slot_key: 'text_3',
    kind: 'text',
    rentable: true,
    available: false,
    reason: 'sale_disabled',
    price_per_day_micro: 1_000_000,
    active_order: null,
    pending_order: null,
  },
]

function cardFor(title: string): HTMLElement {
  const heading = screen.getByRole('heading', { name: title })
  const card = heading.closest('article')
  if (!card) throw new Error(`card for ${title} not found`)
  return card
}

afterEach(() => {
  cleanup()
})

describe('AdSlotBoard', () => {
  it('renders all six slots with price, reason and active/pending summaries', () => {
    render(<AdSlotBoard slots={SLOTS} onRent={vi.fn()} />)

    expect(screen.getAllByRole('article')).toHaveLength(6)

    const image1 = cardFor(page.slot.image(1))
    expect(within(image1).getByText(page.slot.available)).toBeTruthy()
    expect(image1.textContent).toContain(page.slot.dailyPrice(formatYuan(2_000_000)))
    expect(
      (within(image1).getByRole('button', { name: page.slot.rentLabel(page.slot.image(1)) }) as HTMLButtonElement)
        .disabled,
    ).toBe(false)

    const image2 = cardFor(page.slot.image(2))
    expect(within(image2).getByText(page.slot.reasons.not_rentable)).toBeTruthy()
    expect(
      (within(image2).getByRole('button', { name: page.slot.rentLabel(page.slot.image(2)) }) as HTMLButtonElement)
        .disabled,
    ).toBe(true)

    const image3 = cardFor(page.slot.image(3))
    expect(within(image3).getByText(page.slot.reasons.pending)).toBeTruthy()
    expect(image3.textContent).toContain(page.slot.pendingOrder(12))
    expect(image3.textContent).toContain(
      page.slot.summary(3, formatYuan(6_000_000)),
    )
    expect(
      (within(image3).getByRole('button', { name: page.slot.rentLabel(page.slot.image(3)) }) as HTMLButtonElement)
        .disabled,
    ).toBe(true)

    const text2 = cardFor(page.slot.text(2))
    expect(within(text2).getByText(page.slot.reasons.occupied)).toBeTruthy()
    expect(text2.textContent).toContain(page.slot.activeOrder(11))
    expect(text2.textContent).toContain(page.slot.summary(2, formatYuan(2_000_000)))
    expect(text2.textContent).toContain(
      page.slot.expiresAt(formatDateTime(EXPIRES_AT)),
    )
    expect(
      (within(text2).getByRole('button', { name: page.slot.rentLabel(page.slot.text(2)) }) as HTMLButtonElement)
        .disabled,
    ).toBe(true)

    const text3 = cardFor(page.slot.text(3))
    expect(within(text3).getByText(page.slot.reasons.sale_disabled)).toBeTruthy()
  })

  it('rents only available slots and calls back with the slot key', () => {
    const onRent = vi.fn()
    render(<AdSlotBoard slots={SLOTS} onRent={onRent} />)

    fireEvent.click(
      within(cardFor(page.slot.image(1))).getByRole('button', {
        name: page.slot.rentLabel(page.slot.image(1)),
      }),
    )
    expect(onRent).toHaveBeenCalledTimes(1)
    expect(onRent).toHaveBeenCalledWith('image_1')

    fireEvent.click(
      within(cardFor(page.slot.image(3))).getByRole('button', {
        name: page.slot.rentLabel(page.slot.image(3)),
      }),
    )
    expect(onRent).toHaveBeenCalledTimes(1)
  })

  it('disables every rent button when sales are disabled', () => {
    const onRent = vi.fn()
    render(<AdSlotBoard slots={SLOTS} disabled onRent={onRent} />)

    for (const button of screen.getAllByRole('button')) {
      expect((button as HTMLButtonElement).disabled).toBe(true)
    }
    fireEvent.click(
      within(cardFor(page.slot.image(1))).getByRole('button', {
        name: page.slot.rentLabel(page.slot.image(1)),
      }),
    )
    expect(onRent).not.toHaveBeenCalled()
  })
})
