/**
 * 运营后台 · 系统公告管理。
 *
 * 接口挂在 RootAuth 组上，路由复用 requireRootRole，普通管理员会被送回控制台。
 */

import { createFileRoute } from '@tanstack/react-router'

import { requireRootRole } from '@/app/routes/console/ops/-root-only'
import { OpsNoticesPage } from '@/features/notices/OpsNoticesPage'

export const Route = createFileRoute('/console/ops/notices')({
  beforeLoad: requireRootRole,
  component: OpsNoticesPage,
})
