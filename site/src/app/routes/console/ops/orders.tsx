/**
 * 运营后台 · 支付订单。
 *
 * 后端订单接口挂在 AdminAuth 组上，但财务页按产品约定只对超管开放，路由复用
 * requireRootRole，普通管理员会被送回控制台。
 */

import { createFileRoute } from '@tanstack/react-router'

import { requireRootRole } from '@/app/routes/console/ops/-root-only'
import { OpsOrdersPage } from '@/features/admin/OpsOrdersPage'

export const Route = createFileRoute('/console/ops/orders')({
  beforeLoad: requireRootRole,
  component: OpsOrdersPage,
})
