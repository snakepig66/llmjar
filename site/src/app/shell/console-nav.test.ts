import { describe, expect, it } from 'vitest'

import { consoleGroups } from './console-nav'

function labels(groups: ReturnType<typeof consoleGroups>): string[] {
  return groups.flatMap((group) => group.items.map((item) => item.label))
}

describe('console navigation', () => {
  it('groups navigation by function, with 概览 on its own', () => {
    const groups = consoleGroups({ sellerActive: false, isAdmin: false })
    expect(groups.map((group) => group.label)).toEqual([
      undefined,
      '使用',
      '分享',
      '资金',
      undefined,
    ])
    expect(groups[0]?.items.map((item) => item.label)).toEqual(['概览'])
    expect(groups.at(-1)?.items.map((item) => item.label)).toEqual(['账号设置'])
    expect(labels(groups)).toContain('API 密钥')
    expect(labels(groups)).toContain('使用记录')
    expect(labels(groups)).toContain('用量分析')
    expect(labels(groups)).toContain('我的评价')
    expect(labels(groups)).toContain('我的广告')
    expect(labels(groups)).toContain('SC 商店')
    expect(labels(groups)).toContain('IP 直连')
    expect(labels(groups)).toContain('我的发票')
    expect(labels(groups)).toContain('成长与权益')
    expect(labels(groups)).toContain('申请中心')
    expect(labels(groups)).toContain('Playground')
    expect(labels(groups)).toContain('钱包')
    expect(labels(groups)).toContain('分享渠道')
    expect(labels(groups)).toContain('收益与提现')
    expect(labels(groups)).toContain('账号设置')
    expect(labels(groups)).not.toContain('模型知识库')
    expect(labels(groups)).not.toContain('帮助中心')
    expect(labels(groups)).not.toContain('运营看板')
    expect(labels(groups)).not.toContain('团体工具')
    const usage = groups.find((group) => group.label === '使用')
    expect(usage?.items.map((item) => item.to)).toContain('/console/analytics')
    expect(usage?.items.map((item) => item.to)).toContain('/console/direct-ip')
    expect(usage?.items.map((item) => item.to)).toContain('/console/sc-shop')
  })

  it('keeps wallet and earnings in the same 资金 group', () => {
    const groups = consoleGroups({ sellerActive: true, isAdmin: false })
    const funds = groups.find((group) => group.label === '资金')
    expect(funds?.items.map((item) => item.label)).toEqual([
      '钱包',
      '成长与权益',
      '我的发票',
      '邀请返利',
      '收益与提现',
    ])
    expect(funds?.items.map((item) => item.to)).toContain('/console/growth')
    expect(funds?.items.map((item) => item.to)).toContain('/console/invoices')
  })

  it('keeps one 分享 entry regardless of seller state', () => {
    const buyer = consoleGroups({ sellerActive: false, isAdmin: false })
    const seller = consoleGroups({ sellerActive: true, isAdmin: false })
    const shareOf = (groups: ReturnType<typeof consoleGroups>) =>
      groups.find((group) => group.label === '分享')?.items

    expect(shareOf(buyer)?.map((item) => item.label)).toEqual(['分享渠道', '申请中心'])
    expect(shareOf(seller)?.map((item) => item.label)).toEqual(['分享渠道', '申请中心'])
    expect(shareOf(buyer)?.[0].to).toBe('/console/listings')
    expect(shareOf(buyer)?.map((item) => item.to)).toEqual([
      '/console/listings',
      '/console/applications',
    ])
    expect(labels(buyer)).not.toContain('被调用记录')
  })

  it('marks the 分享 entry while onboarding is unfinished', () => {
    const pending = consoleGroups({
      sellerActive: true,
      isAdmin: false,
      onboardingPending: true,
    })
    const ready = consoleGroups({
      sellerActive: true,
      isAdmin: false,
      onboardingPending: false,
    })
    const itemOf = (groups: ReturnType<typeof consoleGroups>) =>
      groups
        .find((group) => group.label === '分享')
        ?.items.find((item) => item.label === '分享渠道')

    expect(itemOf(pending)?.badge).toBe('待完善')
    expect(itemOf(ready)?.badge).toBeUndefined()
  })

  it('gives admins a collapsible 运营 group and hides buyer-facing help links', () => {
    const groups = consoleGroups({ sellerActive: false, isAdmin: true, isRoot: true })
    expect(groups.map((group) => group.label)).toEqual([
      undefined,
      '使用',
      '分享',
      '资金',
      '运营',
      undefined,
    ])
    expect(labels(groups)).not.toContain('模型知识库')
    expect(labels(groups)).not.toContain('帮助中心')
    expect(labels(groups)).toContain('账号设置')
    const ops = groups.find((group) => group.label === '运营')
    expect(ops?.collapsible).toBe(true)
    expect(ops?.items.map((item) => item.label)).toEqual([
      '实时面板',
      '运营看板',
      '日志排查',
      '用户与充值',
      '兑换码管理',
      '内置网关',
      '审计日志',
      '广场渠道',
      '供给与定价',
      '广场上架',
      '审核与风控',
      '评价审核',
      '成长等级',
      '系统公告',
      '侧栏广告',
      '广告租位',
      'SC 商店',
      'IP 直连',
      'WAF 封禁',
      '团体工具',
      '系统设置',
      '任务插件',
      '订阅管理',
      'OAuth 登录配置',
      '支付订单',
      '发票审核',
      '申请审核',
      '站点账本',
    ])
    // Entries reachable through in-page tab navigation must not clutter the
    // sidebar: 明文日志 is a tab of 日志排查. 广场上架 stays a top-level entry
    // because the 广场倍率 editor lives there.
    expect(ops?.items.map((item) => item.to)).not.toContain('/console/ops/payload-logs')
    expect(ops?.items.map((item) => item.to)).toContain('/console/ops/plaza')
    expect(ops?.items.map((item) => item.to)).toContain('/console/ops/reviews')
    expect(ops?.items.map((item) => item.to)).toContain('/console/ops/growth-tiers')
    expect(ops?.items.map((item) => item.to)).toContain('/console/ops/notices')
    expect(ops?.items.map((item) => item.to)).toContain('/console/ops/sidebar-ads')
    expect(ops?.items.map((item) => item.to)).toContain('/console/ops/ad-slots')
    expect(ops?.items.map((item) => item.to)).toContain('/console/ops/sc-shop')
    expect(ops?.items.map((item) => item.to)).toContain('/console/ops/direct-ip')
    expect(ops?.items.map((item) => item.to)).toContain('/console/ops/waf')
    expect(ops?.items.map((item) => item.to)).toContain('/console/ops/subscriptions')
    expect(ops?.items.map((item) => item.to)).toContain('/console/ops/oauth-providers')
    expect(ops?.items.map((item) => item.to)).toContain('/console/ops/orders')
    expect(ops?.items.map((item) => item.to)).toContain('/console/ops/invoices')
    expect(ops?.items.map((item) => item.to)).toContain('/console/ops/applications')
    expect(ops?.items.map((item) => item.to)).toContain('/console/ops/site-ledger')
    expect(ops?.items.map((item) => item.to)).toContain('/console/ops/redemptions')
    expect(ops?.items.map((item) => item.to)).toContain('/console/ops/audit')

    // A plain administrator keeps the read-only monitoring pages but not the
    // root-only supply/pricing/settings pages, which answer 403.
    const adminOnly = consoleGroups({ sellerActive: false, isAdmin: true })
    const adminOps = adminOnly.find((group) => group.label === '运营')
    expect(adminOps?.items.map((item) => item.label)).toEqual([
      '实时面板',
      '运营看板',
      '日志排查',
      '用户与充值',
      '兑换码管理',
      '内置网关',
    ])
    expect(adminOps?.items.map((item) => item.to)).not.toContain('/console/ops/audit')
  })
})
