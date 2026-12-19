/**
 * 运营后台 · SC 商店与积分（/console/ops/sc-shop，root-only）。
 *
 * 整页组合四个独立区块：商品管理（CRUD）、订单管理（完成/取消退款）、评价
 * 奖励配置与管理员 SC 调整。接口全部挂在 RootAuth 下；路由层 requireRootRole
 * 拦截普通管理员。
 */

import { copy } from '@/copy'
import { PageHeader } from '@/ui'

import { ScAdjustSection } from './ScAdjustSection'
import { ScReviewConfigSection } from './ScReviewConfigSection'
import { ScShopItemsSection } from './ScShopItemsSection'
import { ScShopOrdersSection } from './ScShopOrdersSection'

const page = copy.pages.adminScShop

export function ScShopOpsPage() {
  return (
    <div className="space-y-4">
      <PageHeader title={page.title} lead={page.lead} />
      <div className="space-y-6">
        <ScShopItemsSection />
        <ScShopOrdersSection />
        <ScReviewConfigSection />
        <ScAdjustSection />
      </div>
    </div>
  )
}
