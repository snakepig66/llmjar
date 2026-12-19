/**
 * 运营后台 · 兑换码管理。
 *
 * 后端 /api/redemption 组挂 AdminAuth，管理员与超级管理员都可用；父级
 * /console/ops 路由已做管理员校验，因此本页不再额外要求 root。
 */

import { createFileRoute } from '@tanstack/react-router'

import { RedemptionsPage } from '@/features/admin/RedemptionsPage'

export const Route = createFileRoute('/console/ops/redemptions')({
  component: RedemptionsPage,
})
