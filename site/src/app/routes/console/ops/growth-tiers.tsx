/**
 * 运营后台 · 成长等级配置。
 *
 * /api/growth/tiers 的写操作挂在 RootAuth 组上，路由复用 requireRootRole，
 * 普通管理员会被送回控制台。
 */

import { createFileRoute } from '@tanstack/react-router'

import { requireRootRole } from '@/app/routes/console/ops/-root-only'
import { GrowthTiersOpsPage } from '@/features/admin/GrowthTiersOpsPage'

export const Route = createFileRoute('/console/ops/growth-tiers')({
  beforeLoad: requireRootRole,
  component: GrowthTiersOpsPage,
})
