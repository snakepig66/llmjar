/**
 * 运营后台 · SC 商店与积分（商品、订单、评价奖励与 SC 调整）。
 *
 * /api/admin/sc-shop/*、/api/admin/sc/adjust 与 /api/growth/review-config 均挂在
 * RootAuth 下，路由复用 requireRootRole，普通管理员会被送回控制台。
 */

import { createFileRoute } from '@tanstack/react-router'

import { requireRootRole } from '@/app/routes/console/ops/-root-only'
import { ScShopOpsPage } from '@/features/admin/ScShopOpsPage'

export const Route = createFileRoute('/console/ops/sc-shop')({
  beforeLoad: requireRootRole,
  component: ScShopOpsPage,
})
