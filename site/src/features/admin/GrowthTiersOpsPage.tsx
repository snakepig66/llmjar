/**
 * 运营后台 · 成长等级配置（/console/ops/growth-tiers，root-only）。
 *
 * 接口 /api/growth/tiers 的写操作挂在 RootAuth 下；路由层 requireRootRole
 * 拦截普通管理员。页面只配置等级阶梯与权益说明，不自动发放额外权益。
 */

import { copy } from '@/copy'
import { PageHeader } from '@/ui'

import { GrowthTiersSection } from './GrowthTiersSection'

const page = copy.pages.adminGrowth

export function GrowthTiersOpsPage() {
  return (
    <div className="space-y-4">
      <PageHeader title={page.title} lead={page.lead} />
      <div className="space-y-6">
        <GrowthTiersSection />
      </div>
    </div>
  )
}
