import { describe, expect, it } from 'vitest'

import { copy } from '@/copy'
import { ApiError } from '@/lib/api'

import { adminErrorMessage } from '../errors'

const growth = copy.pages.adminGrowth.errors
const common = copy.pages.adminCommon.errors

function apiError(message: string, status = 400, code?: string): ApiError {
  return new ApiError(status, code, message)
}

describe('admin growth tier error mapping', () => {
  it('maps backend validation messages to Chinese copy', () => {
    const cases: Array<[string, string]> = [
      ['Invalid growth tiers payload', growth.invalidPayload],
      ['tiers must contain between 1 and 20 entries', growth.tiersCount],
      ['level at index 2 must be between 1 and 99', growth.levelInvalid],
      ['tier levels must be strictly ascending without duplicates', growth.levelInvalid],
      ['the first tier must start at min_growth 0', growth.minGrowthInvalid],
      ['min_growth at index 2 must be greater than the previous tier', growth.minGrowthInvalid],
      ['min_growth at index 2 must not exceed 1000000000000', growth.minGrowthInvalid],
      ['min_growth at index 2 must not be negative', growth.minGrowthInvalid],
      ['name at index 1 must be 1 to 50 characters', growth.nameInvalid],
      ['name at index 1 must not exceed 50 characters', growth.nameTooLong],
      ['benefits at index 1 must not exceed 500 characters', growth.benefitsTooLong],
      ['Failed to load growth tiers', growth.loadTiers],
      ['Failed to save growth tiers', growth.saveFailed],
    ]
    for (const [message, expected] of cases) {
      expect(adminErrorMessage(apiError(message))).toBe(expected)
      expect(adminErrorMessage(new Error(message))).toBe(expected)
    }
  })

  it('maps permission failures and keeps already-localized messages', () => {
    expect(adminErrorMessage(apiError('root privileges required', 403))).toBe(common.forbidden)
    expect(adminErrorMessage(apiError('tier levels must be strictly ascending', 400))).toBe(
      growth.levelInvalid,
    )
    expect(adminErrorMessage(apiError('等级名称最多 50 个字符', 400))).toBe(
      '等级名称最多 50 个字符',
    )
  })
})

describe('admin growth adjustment error mapping', () => {
  const adjust = copy.pages.adminGrowth.adjust

  it('maps the adjustment contract messages to Chinese copy', () => {
    const cases: Array<[string, string]> = [
      ['Invalid growth adjustment payload', growth.invalidPayload],
      ['growth user_id must be a positive integer', adjust.validation.userId],
      ['growth delta must not be zero', adjust.validation.delta],
      ['growth delta is out of range', adjust.validation.delta],
      ['growth reason must not exceed 500 characters', adjust.validation.reasonTooLong],
      ['Growth adjustment user not found', adjust.errors.notFound],
      ['growth must not become negative', adjust.errors.belowZero],
      ['growth adjustment would make the total negative', adjust.errors.belowZero],
      ['Failed to adjust growth', adjust.errors.failed],
    ]
    for (const [message, expected] of cases) {
      expect(adminErrorMessage(apiError(message))).toBe(expected)
      expect(adminErrorMessage(new Error(message))).toBe(expected)
    }
  })

  it('keeps the adjustment 409 conflict localized even with a status code', () => {
    expect(
      adminErrorMessage(
        apiError('Growth adjustment user not found', 404),
      ),
    ).toBe(adjust.errors.notFound)
    expect(
      adminErrorMessage(apiError('growth must not become negative', 409)),
    ).toBe(adjust.errors.belowZero)
  })
})
