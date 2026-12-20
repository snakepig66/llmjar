/**
 * 运营后台 · 成长等级配置与成长值调整（/console/ops/growth-tiers，root-only）。
 *
 * /api/growth/tiers、/api/growth/medals、/api/growth/free-window 的写操作与
 * /api/growth/adjust 都挂在 RootAuth 下；路由层 requireRootRole 拦截普通管理
 * 员。页面配置等级阶梯与权益说明、荣誉勋章、每周免费模型窗口，并按用户手工
 * 增减成长值；等级与勋章都不会自动发放额外权益。
 */

import { copy } from '@/copy'
import { PageHeader } from '@/ui'

import { GrowthAdjustSection } from './GrowthAdjustSection'
import { GrowthFreeWindowSection } from './GrowthFreeWindowSection'
import { GrowthMedalsSection } from './GrowthMedalsSection'
import { GrowthTiersSection } from './GrowthTiersSection'
import { VanityConfigSection } from './VanityConfigSection'

const page = copy.pages.adminGrowth

export function GrowthTiersOpsPage() {
  return (
    <div className="space-y-4">
      <PageHeader title={page.title} lead={page.lead} />
      <div className="space-y-6">
        <GrowthTiersSection />
        <GrowthFreeWindowSection />
        <VanityConfigSection />
        <GrowthMedalsSection />
        <GrowthAdjustSection />
      </div>
    </div>
  )
}
