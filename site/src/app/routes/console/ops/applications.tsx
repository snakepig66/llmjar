/**
 * 运营后台 · 申请审核。
 *
 * /api/marketplace/admin/applications/* 挂在 RootAuth 组上，路由复用
 * requireRootRole，普通管理员会被送回控制台。
 */

import { createFileRoute } from '@tanstack/react-router'

import { requireRootRole } from '@/app/routes/console/ops/-root-only'
import { ApplicationsOpsPage } from '@/features/admin/ApplicationsOpsPage'

export const Route = createFileRoute('/console/ops/applications')({
  beforeLoad: requireRootRole,
  component: ApplicationsOpsPage,
})
