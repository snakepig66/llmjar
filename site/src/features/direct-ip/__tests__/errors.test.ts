import { describe, expect, it } from 'vitest'

import { copy } from '@/copy'
import { ApiError } from '@/lib/api'

import { directIpErrorMessage } from '../errors'

const errors = copy.pages.consoleDirectIp.errors

describe('directIpErrorMessage', () => {
  it.each([
    ['IP direct connection is not configured yet', errors.notConfigured],
    ['Your cumulative top-ups have not reached the required amount', errors.ineligible],
    ['You already have a request waiting for review', errors.pendingExists],
    ['That address is already in use', errors.addressInUse],
    ['User not found', errors.userNotFound],
    ['Direct IP application not found', errors.applicationNotFound],
    ['Only pending IP direct connection applications can be cancelled', errors.notPendingCancel],
    ['Only pending IP direct connection applications can be changed', errors.notPending],
    ['Invalid IP direct connection application payload', errors.invalidPayload],
    ['Invalid IP direct connection application ID', errors.invalidId],
    ['Invalid IP direct connection application status', errors.invalidStatus],
    ['Failed to load IP direct connection status', errors.loadStatus],
    ['Failed to load IP direct connection applications', errors.loadApplications],
    ['Failed to submit IP direct connection application', errors.failedCreate],
    ['Failed to cancel IP direct connection application', errors.failedCancel],
    ['kind must be one of ipv4, ipv6, domain', errors.kindInvalid],
    ['address is required', errors.addressRequired],
    ['address must not exceed 255 characters', errors.addressTooLong],
    ['address must be a valid IPv4 address', errors.ipv4Invalid],
    ['address must be a valid IPv6 address', errors.ipv6Invalid],
    ['address must be a valid domain name', errors.domainInvalid],
    ['node must be one of the configured node options', errors.nodeNotOption],
    ['node must be 1 to 50 printable characters', errors.nodeInvalid],
    ['note must not exceed 500 characters', errors.noteTooLong],
  ])('maps "%s" to its Chinese message', (raw, expected) => {
    expect(directIpErrorMessage(new ApiError(400, undefined, raw))).toBe(expected)
  })

  it('falls back by HTTP status when the message is unknown', () => {
    expect(directIpErrorMessage(new ApiError(403, undefined, 'forbidden'))).toBe(errors.ineligible)
    expect(directIpErrorMessage(new ApiError(404, undefined, 'missing'))).toBe(
      errors.applicationNotFound,
    )
    expect(directIpErrorMessage(new ApiError(409, undefined, 'conflict'))).toBe(errors.conflict)
    expect(directIpErrorMessage(new Error('boom'))).toBe(errors.generic)
  })

  it('passes through an already localized error message', () => {
    expect(directIpErrorMessage(new ApiError(400, undefined, '地址已被占用'))).toBe('地址已被占用')
  })
})
