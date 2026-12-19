/**
 * 运营后台 · IP 直连配置与审核。
 *
 * /api/admin/direct-ip/* 挂在 RootAuth 组上，路由复用 requireRootRole，
 * 普通管理员会被送回控制台。
 */

import { createFileRoute } from '@tanstack/react-router'

import { requireRootRole } from '@/app/routes/console/ops/-root-only'
import { DirectIPOpsPage } from '@/features/admin/DirectIPOpsPage'

export const Route = createFileRoute('/console/ops/direct-ip')({
  beforeLoad: requireRootRole,
  component: DirectIPOpsPage,
})
