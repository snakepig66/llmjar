/**
 * 买家控制台 · 成长与权益（/console/growth）。
 *
 * 登录保护由父级 /console 布局的 beforeLoad 统一承担。页面依次展示：当前
 * 成长值与等级进度、等级阶梯与权益说明、成长记录、运营手工调整记录；数据来自
 * /api/growth/tiers、/api/user/growth、/api/user/growth/history 与
 * /api/user/growth/adjustments。本批仍不含免费模型窗口与荣誉勋章/奖章商店。
 */

import { copy } from '@/copy'
import { PageHeader } from '@/ui'

import { GrowthAdjustmentsSection } from './components/GrowthAdjustmentsSection'
import { GrowthHistorySection } from './components/GrowthHistorySection'
import { GrowthLadderSection } from './components/GrowthLadderSection'
import { GrowthOverviewSection } from './components/GrowthOverviewSection'

const page = copy.pages.consoleGrowth

export function GrowthPage() {
  return (
    <div className="space-y-4">
      <PageHeader title={page.title} lead={page.lead} />
      <div className="space-y-6">
        <GrowthOverviewSection />
        <GrowthLadderSection />
        <GrowthHistorySection />
        <GrowthAdjustmentsSection />
      </div>
    </div>
  )
}
