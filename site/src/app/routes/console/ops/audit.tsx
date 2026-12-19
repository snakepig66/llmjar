/**
 * 运营后台 · 审计日志。
 *
 * 后端 GET /api/audit 受 AdminAuth + authz.AuditRead 保护；AuditRead 默认只授予
 * root，普通管理员会得到 403。路由复用 requireRootRole，非超管被送回控制台。
 */

import { createFileRoute } from '@tanstack/react-router'

import { requireRootRole } from '@/app/routes/console/ops/-root-only'
import { OpsAuditPage } from '@/features/admin/OpsAuditPage'

export const Route = createFileRoute('/console/ops/audit')({
  beforeLoad: requireRootRole,
  component: OpsAuditPage,
})
