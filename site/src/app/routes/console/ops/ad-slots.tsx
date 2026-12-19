/**
 * 运营后台 · 广告租位（配置、概览与订单审核）。
 *
 * /api/admin/ad-slots/* 整组挂在 RootAuth 下，路由复用 requireRootRole，
 * 普通管理员会被送回控制台。
 */

import { createFileRoute } from '@tanstack/react-router'

import { requireRootRole } from '@/app/routes/console/ops/-root-only'
import { AdSlotsPage } from '@/features/admin/AdSlotsPage'

export const Route = createFileRoute('/console/ops/ad-slots')({
  beforeLoad: requireRootRole,
  component: AdSlotsPage,
})
