/**
 * 申请提交与审核备注的前端校验。
 *
 * 规则对齐 model/application.go 与 controller/application.go：
 *  - type 只能是 certification / new_model / unban；
 *  - certification / unban：listing_id 必填且为正整数（归属与是否存在由后端
 *    统一以 404 Listing not found 兜底），model 不发送；
 *  - new_model：model trim 后 1..100 个字符、不含控制字符，提交时转小写；
 *    listing_id 不发送；
 *  - message trim 后必填、最多 1000 个 Unicode 字符；
 *  - 审核备注／拒绝原因 trim 后最多 500 个字符，空允许。
 *
 * 后端仍是最终权威，这里提前给出与后端一致的错误，避免无效请求。
 */

import { copy } from '@/copy'
import { hasControlChars, runeLength } from '@/features/direct-ip/validation'

import {
  APPLICATION_MAX_MESSAGE_RUNES,
  APPLICATION_MAX_MODEL_RUNES,
  APPLICATION_MAX_REVIEW_NOTE_RUNES,
  APPLICATION_TYPES,
  type ApplicationType,
} from './types'

const validation = copy.pages.consoleApplications.validation
const review = copy.pages.adminApplications.review

export interface ApplicationFormState {
  type: ApplicationType
  listingId: string
  model: string
  message: string
}

export type ApplicationFormField = keyof ApplicationFormState

export type ApplicationFormFieldErrors = Partial<Record<ApplicationFormField, string>>

export type ApplicationPayload =
  | { type: 'new_model'; model: string; message: string }
  | { type: Exclude<ApplicationType, 'new_model'>; listing_id: number; message: string }

export interface ApplicationFormValidation {
  payload: ApplicationPayload | null
  errors: ApplicationFormFieldErrors
}

export function validateApplicationForm(
  form: ApplicationFormState,
): ApplicationFormValidation {
  const errors: ApplicationFormFieldErrors = {}
  const typeValid = (APPLICATION_TYPES as readonly string[]).includes(form.type)
  if (!typeValid) errors.type = validation.typeInvalid

  const message = form.message.trim()
  if (message === '') {
    errors.message = validation.messageRequired
  } else if (runeLength(message) > APPLICATION_MAX_MESSAGE_RUNES) {
    errors.message = validation.messageTooLong
  }

  if (form.type === 'new_model') {
    const model = form.model.trim()
    if (model === '') {
      errors.model = validation.modelRequired
    } else if (runeLength(model) > APPLICATION_MAX_MODEL_RUNES) {
      errors.model = validation.modelTooLong
    } else if (hasControlChars(model)) {
      errors.model = validation.modelInvalid
    }
    if (!typeValid || Object.keys(errors).length > 0) return { payload: null, errors }
    return {
      payload: { type: 'new_model', model: model.toLowerCase(), message },
      errors: {},
    }
  }

  const rawListing = form.listingId.trim()
  const listingId = /^\d+$/.test(rawListing) ? Number(rawListing) : Number.NaN
  if (!Number.isSafeInteger(listingId) || listingId <= 0) {
    errors.listingId = validation.listingRequired
  }

  if (!typeValid || Object.keys(errors).length > 0) return { payload: null, errors }
  return {
    payload: { type: form.type as Exclude<ApplicationType, 'new_model'>, listing_id: listingId, message },
    errors: {},
  }
}

export interface ApplicationNoteValidation {
  note: string | null
  error: string | null
}

export function validateApplicationApproveNote(raw: string): ApplicationNoteValidation {
  const note = raw.trim()
  if (runeLength(note) > APPLICATION_MAX_REVIEW_NOTE_RUNES) {
    return { note: null, error: review.approveDialog.noteTooLong }
  }
  return { note, error: null }
}

export function validateApplicationRejectNote(raw: string): ApplicationNoteValidation {
  const note = raw.trim()
  if (runeLength(note) > APPLICATION_MAX_REVIEW_NOTE_RUNES) {
    return { note: null, error: review.rejectDialog.noteTooLong }
  }
  return { note, error: null }
}
