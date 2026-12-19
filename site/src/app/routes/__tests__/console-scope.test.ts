import { describe, expect, it } from 'vitest'

import { consoleGroups } from '@/app/shell/console-nav'

import { scopeGroups } from '../console'

const allGroups = consoleGroups({
  sellerActive: true,
  isAdmin: true,
  isRoot: true,
})

describe('console scope navigation', () => {
  it('keeps both wallet and invoices for the buyer scope and hides operator groups', () => {
    const groups = scopeGroups(allGroups, 'buyer')
    expect(groups.map((group) => group.label)).toEqual([
      undefined,
      '使用',
      '资金',
      undefined,
    ])
    const funds = groups.find((group) => group.label === '资金')
    expect(funds?.items.map((item) => item.label)).toEqual([
      '钱包',
      '成长与权益',
      '我的发票',
    ])
    expect(funds?.items.map((item) => item.to)).toEqual([
      '/console/wallet',
      '/console/growth',
      '/console/invoices',
    ])
    expect(groups.flatMap((group) => group.items.map((item) => item.to))).not.toContain(
      '/console/ops/invoices',
    )
  })

  it('keeps invoices alongside wallet and earnings for the seller scope', () => {
    const groups = scopeGroups(allGroups, 'seller')
    expect(groups.map((group) => group.label)).toEqual(['分享', '资金', undefined])
    const funds = groups.find((group) => group.label === '资金')
    expect(funds?.items.map((item) => item.label)).toEqual([
      '钱包',
      '成长与权益',
      '我的发票',
      '收益与提现',
    ])
    const share = groups.find((group) => group.label === '分享')
    expect(share?.items.map((item) => item.to)).toEqual([
      '/console/listings',
      '/console/applications',
    ])
  })

  it('shows only the operator group plus account settings for the ops scope', () => {
    const groups = scopeGroups(allGroups, 'ops')
    expect(groups.map((group) => group.label)).toEqual(['运营', undefined])
    expect(groups[0]?.items.map((item) => item.to)).toContain('/console/ops/invoices')
    expect(groups[0]?.items.map((item) => item.to)).toContain('/console/ops/applications')
    expect(groups.at(-1)?.items.map((item) => item.to)).toEqual(['/console/account'])
  })
})
