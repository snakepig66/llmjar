import { describe, expect, it } from 'vitest'

import { copy } from '@/copy'

import type { ApplicationType } from '../types'
import {
  validateApplicationApproveNote,
  validateApplicationForm,
  validateApplicationRejectNote,
  type ApplicationFormState,
} from '../validation'

const validation = copy.pages.consoleApplications.validation
const review = copy.pages.adminApplications.review

function makeForm(overrides: Partial<ApplicationFormState> = {}): ApplicationFormState {
  return {
    type: 'certification',
    listingId: '11',
    model: '',
    message: '申请认证渠道',
    ...overrides,
  }
}

describe('validateApplicationForm', () => {
  it('submits a trimmed certification request with the selected listing and no model', () => {
    const result = validateApplicationForm(
      makeForm({ listingId: ' 11 ', message: '  申请认证渠道  ' }),
    )
    expect(result.errors).toEqual({})
    expect(result.payload).toEqual({
      type: 'certification',
      listing_id: 11,
      message: '申请认证渠道',
    })
  })

  it('submits an unban request for a listing as well', () => {
    const result = validateApplicationForm(
      makeForm({ type: 'unban', listingId: '42', message: '渠道已整改，申请解封' }),
    )
    expect(result.payload).toEqual({
      type: 'unban',
      listing_id: 42,
      message: '渠道已整改，申请解封',
    })
  })

  it('trims and lower-cases a new model name and omits the listing', () => {
    const result = validateApplicationForm(
      makeForm({
        type: 'new_model',
        listingId: '11',
        model: '  GPT-4o-Mini  ',
        message: ' 希望上架新模型 ',
      }),
    )
    expect(result.errors).toEqual({})
    expect(result.payload).toEqual({
      type: 'new_model',
      model: 'gpt-4o-mini',
      message: '希望上架新模型',
    })
    expect(result.payload && 'listing_id' in result.payload).toBe(false)
  })

  it('rejects a missing or non-positive listing id for certification and unban', () => {
    for (const listingId of ['', '   ', '0', '-1', '1.5', 'abc', '9007199254740993']) {
      const result = validateApplicationForm(makeForm({ listingId }))
      expect(result.payload, listingId).toBeNull()
      expect(result.errors.listingId, listingId).toBe(validation.listingRequired)
    }
  })

  it('requires a model name for new_model and rejects control characters or >100 runes', () => {
    for (const model of ['', '   ']) {
      const result = validateApplicationForm(makeForm({ type: 'new_model', model }))
      expect(result.payload).toBeNull()
      expect(result.errors.model).toBe(validation.modelRequired)
    }

    const control = validateApplicationForm(
      makeForm({ type: 'new_model', model: 'gpt-4o\nmini' }),
    )
    expect(control.payload).toBeNull()
    expect(control.errors.model).toBe(validation.modelInvalid)

    const tooLong = validateApplicationForm(
      makeForm({ type: 'new_model', model: 'm'.repeat(101) }),
    )
    expect(tooLong.payload).toBeNull()
    expect(tooLong.errors.model).toBe(validation.modelTooLong)

    // 100 characters including emoji is allowed (Unicode rune count).
    const emoji = validateApplicationForm(
      makeForm({ type: 'new_model', model: `${'m'.repeat(99)}😀` }),
    )
    expect(emoji.payload).not.toBeNull()
  })

  it('requires a non-empty message and counts Unicode characters against 1000', () => {
    for (const message of ['', '   ', '\n\t']) {
      const result = validateApplicationForm(makeForm({ message }))
      expect(result.payload).toBeNull()
      expect(result.errors.message).toBe(validation.messageRequired)
    }

    const atLimit = validateApplicationForm(makeForm({ message: '😀'.repeat(1000) }))
    expect(atLimit.payload).not.toBeNull()
    expect(atLimit.errors.message).toBeUndefined()

    const overLimit = validateApplicationForm(makeForm({ message: '😀'.repeat(1001) }))
    expect(overLimit.payload).toBeNull()
    expect(overLimit.errors.message).toBe(validation.messageTooLong)
  })

  it('reports every invalid field together', () => {
    const result = validateApplicationForm(
      makeForm({ listingId: '', message: '' }),
    )
    expect(result.payload).toBeNull()
    expect(result.errors).toEqual({
      listingId: validation.listingRequired,
      message: validation.messageRequired,
    })
  })

  it('rejects an unknown application type', () => {
    const result = validateApplicationForm(
      makeForm({ type: 'other' as ApplicationType }),
    )
    expect(result.payload).toBeNull()
    expect(result.errors.type).toBe(validation.typeInvalid)
  })
})

describe('review note validation', () => {
  it('trims an optional note and allows an empty one', () => {
    expect(validateApplicationApproveNote('  已核实  ')).toEqual({
      note: '已核实',
      error: null,
    })
    expect(validateApplicationApproveNote('   ')).toEqual({ note: '', error: null })
    expect(validateApplicationRejectNote('  申请说明不完整  ')).toEqual({
      note: '申请说明不完整',
      error: null,
    })
    expect(validateApplicationRejectNote('')).toEqual({ note: '', error: null })
  })

  it('accepts 500 runes and rejects 501 runes', () => {
    expect(validateApplicationApproveNote('备'.repeat(500)).error).toBeNull()
    expect(validateApplicationApproveNote('备'.repeat(501))).toEqual({
      note: null,
      error: review.approveDialog.noteTooLong,
    })
    expect(validateApplicationRejectNote('因'.repeat(500)).error).toBeNull()
    expect(validateApplicationRejectNote('因'.repeat(501))).toEqual({
      note: null,
      error: review.rejectDialog.noteTooLong,
    })
  })
})
