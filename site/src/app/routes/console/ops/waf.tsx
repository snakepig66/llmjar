/**
 * 运营后台 · WAF 封禁。
 *
 * /api/admin/waf/* 挂在 RootAuth 组上，路由复用 requireRootRole，
 * 普通管理员会被送回控制台。
 */

import { createFileRoute } from '@tanstack/react-router'

import { requireRootRole } from '@/app/routes/console/ops/-root-only'
import { WafOpsPage } from '@/features/admin/WafOpsPage'

export const Route = createFileRoute('/console/ops/waf')({
  beforeLoad: requireRootRole,
  component: WafOpsPage,
})
