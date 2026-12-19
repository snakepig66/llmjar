import { describe, expect, it } from 'vitest'

import { copy } from '@/copy'
import { ApiError } from '@/lib/api'

import {
  directIPConfigFormFromConfig,
  directIPConfigSignature,
  parseDirectIPNodeOptions,
  validateDirectIPApprovalNode,
  validateDirectIPConfigForm,
  validateDirectIPRejectReason,
  type DirectIPConfigFormState,
} from '../direct-ip-api'
import { adminErrorMessage } from '../errors'

const configCopy = copy.pages.adminDirectIp.config
const reviewCopy = copy.pages.adminDirectIp.review
const adminErrors = copy.pages.adminDirectIp.errors

function makeConfigForm(
  overrides: Partial<DirectIPConfigFormState> = {},
): DirectIPConfigFormState {
  return { enabled: true, minTopUp: '50', nodeOptions: '东京-01\n香港-02', ...overrides }
}

describe('admin IP direct connection config form', () => {
  it('converts cents into a yuan input and node options into one-per-line text', () => {
    expect(
      directIPConfigFormFromConfig({
        enabled: true,
        min_topup_cents: 2058n,
        node_options: ['东京-01', '香港-02'],
      }),
    ).toEqual({ enabled: true, minTopUp: '20.58', nodeOptions: '东京-01\n香港-02' })
  })

  it('changes the signature when any config field changes', () => {
    const base = { enabled: true, min_topup_cents: 5000n, node_options: ['a'] }
    expect(directIPConfigSignature(base)).toBe(directIPConfigSignature({ ...base }))
    expect(directIPConfigSignature(base)).not.toBe(
      directIPConfigSignature({ ...base, enabled: false }),
    )
    expect(directIPConfigSignature(base)).not.toBe(
      directIPConfigSignature({ ...base, min_topup_cents: 5001n }),
    )
    expect(directIPConfigSignature(base)).not.toBe(
      directIPConfigSignature({ ...base, node_options: ['b'] }),
    )
  })

  it('trims, drops blank lines and de-duplicates node options while keeping order', () => {
    expect(parseDirectIPNodeOptions(' 东京-01 \n\n香港-02\n东京-01\n 香港-02 ')).toEqual({
      nodes: ['东京-01', '香港-02'],
      invalidLine: null,
    })
    expect(parseDirectIPNodeOptions('ok\n\n')).toEqual({ nodes: ['ok'], invalidLine: null })
    expect(parseDirectIPNodeOptions('')).toEqual({ nodes: [], invalidLine: null })
  })

  it('reports the first invalid node line and rejects options longer than 50 runes', () => {
    expect(parseDirectIPNodeOptions('ok\n' + 'n'.repeat(51) + '\nafter')).toEqual({
      nodes: ['ok', 'after'],
      invalidLine: 2,
    })
    expect(parseDirectIPNodeOptions('ok\nbad\u0001node')).toEqual({
      nodes: ['ok'],
      invalidLine: 2,
    })
  })

  it('builds an exact cents payload and accepts duplicates and empty node options', () => {
    expect(
      validateDirectIPConfigForm(
        makeConfigForm({
          minTopUp: '123.45',
          nodeOptions: ' 东京-01 \n\n香港-02\n东京-01',
        }),
      ),
    ).toEqual({
      payload: {
        enabled: true,
        min_topup_cents: 12345,
        node_options: ['东京-01', '香港-02'],
      },
      errors: {},
    })
    expect(validateDirectIPConfigForm(makeConfigForm({ nodeOptions: '' })).payload).toEqual({
      enabled: true,
      min_topup_cents: 5000,
      node_options: [],
    })
    expect(validateDirectIPConfigForm(makeConfigForm({ minTopUp: '10000000000' })).payload)
      .toMatchObject({ min_topup_cents: 1_000_000_000_000 })
  })

  it('rejects malformed, negative or excessive minimum top-up amounts', () => {
    expect(validateDirectIPConfigForm(makeConfigForm({ minTopUp: 'abc' }))).toEqual({
      payload: null,
      errors: { minTopUp: configCopy.validation.minFormat },
    })
    expect(validateDirectIPConfigForm(makeConfigForm({ minTopUp: '-1' }))).toEqual({
      payload: null,
      errors: { minTopUp: configCopy.validation.minNegative },
    })
    expect(
      validateDirectIPConfigForm(makeConfigForm({ minTopUp: '10000000000.01' })),
    ).toEqual({
      payload: null,
      errors: { minTopUp: configCopy.validation.minTooHigh },
    })
  })

  it('rejects invalid node lines and more than 100 unique options', () => {
    expect(
      validateDirectIPConfigForm(makeConfigForm({ nodeOptions: 'ok\nbad\u0001node' })),
    ).toEqual({
      payload: null,
      errors: { nodeOptions: configCopy.validation.nodeInvalid(2) },
    })

    const tooMany = Array.from({ length: 101 }, (_, index) => `node-${index}`).join('\n')
    expect(validateDirectIPConfigForm(makeConfigForm({ nodeOptions: tooMany }))).toEqual({
      payload: null,
      errors: { nodeOptions: configCopy.validation.tooManyNodes },
    })
  })
})

describe('admin IP direct connection approval validation', () => {
  const options = ['东京-01', '香港-02']

  it('keeps the requested node when the override is empty and the node is still configured', () => {
    expect(validateDirectIPApprovalNode('', '东京-01', options)).toEqual({
      node: '',
      error: null,
    })
    expect(validateDirectIPApprovalNode('   ', '', options)).toEqual({
      node: '',
      error: null,
    })
  })

  it('blocks keeping a requested node that is no longer in the configured options', () => {
    expect(validateDirectIPApprovalNode('', '旧节点', options)).toEqual({
      node: '',
      error: reviewCopy.approveDialog.keepNodeInvalid('旧节点'),
    })
  })

  it('accepts an override from the node options and rejects others', () => {
    expect(validateDirectIPApprovalNode(' 香港-02 ', '东京-01', options)).toEqual({
      node: '香港-02',
      error: null,
    })
    expect(validateDirectIPApprovalNode('node-x', '东京-01', options)).toEqual({
      node: '',
      error: reviewCopy.approveDialog.nodeNotOption,
    })
    expect(validateDirectIPApprovalNode('n'.repeat(51), '', options)).toEqual({
      node: '',
      error: reviewCopy.approveDialog.nodeInvalid,
    })
  })

  it('accepts any printable node override when no node options are configured', () => {
    expect(validateDirectIPApprovalNode(' custom ', '旧节点', [])).toEqual({
      node: 'custom',
      error: null,
    })
    expect(validateDirectIPApprovalNode('bad\u0001', '', [])).toEqual({
      node: '',
      error: reviewCopy.approveDialog.nodeInvalid,
    })
  })
})

describe('admin IP direct connection reject note validation', () => {
  it('allows a trimmed note up to 500 runes and rejects longer input', () => {
    expect(validateDirectIPRejectReason('')).toBeNull()
    expect(validateDirectIPRejectReason('  ' + '理'.repeat(500) + '  ')).toBeNull()
    expect(validateDirectIPRejectReason('理'.repeat(501))).toBe(
      reviewCopy.rejectDialog.noteTooLong,
    )
  })
})

describe('adminErrorMessage direct-ip mappings', () => {
  it.each([
    ['Invalid IP direct connection config payload', adminErrors.invalidConfigPayload],
    ['min_topup_cents must not be negative', adminErrors.minNegative],
    ['min_topup_cents must not exceed 1000000000000', adminErrors.minTooHigh],
    ['node_options must not contain empty values', adminErrors.nodeEmpty],
    ['node option at index 1 must be 1 to 50 printable characters', adminErrors.nodeInvalid],
    ['node_options must not exceed 100 entries', adminErrors.tooManyNodes],
    ['node must be one of the configured node options', adminErrors.nodeNotOption],
    ['node must be 1 to 50 printable characters', adminErrors.nodeInvalid],
    ['Only pending IP direct connection applications can be approved', adminErrors.notPendingApprove],
    ['Only pending IP direct connection applications can be rejected', adminErrors.notPendingReject],
    ['Only pending IP direct connection applications can be cancelled', adminErrors.notPending],
    ['Direct IP application not found', adminErrors.notFound],
    ['Invalid IP direct connection application ID', adminErrors.invalidId],
    ['Invalid IP direct connection application status', adminErrors.invalidStatus],
    ['Invalid IP direct connection application payload', adminErrors.invalidBody],
    ['Invalid IP direct connection approval payload', adminErrors.invalidBody],
    ['Invalid IP direct connection rejection payload', adminErrors.invalidBody],
    ['Failed to load IP direct connection applications', adminErrors.loadApplications],
    ['Failed to save IP direct connection config', adminErrors.saveConfigFailed],
    ['Failed to approve IP direct connection application', adminErrors.actionFailed],
    ['Failed to reject IP direct connection application', adminErrors.actionFailed],
  ])('maps "%s" to its Chinese message', (raw, expected) => {
    expect(adminErrorMessage(new ApiError(400, undefined, raw))).toBe(expected)
  })
})
