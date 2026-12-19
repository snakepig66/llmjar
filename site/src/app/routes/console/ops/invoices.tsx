/**
 * 运营后台 · 发票审核。
 *
 * /api/admin/invoices/* 挂在 RootAuth 组上，路由复用 requireRootRole，
 * 普通管理员会被送回控制台。
 */

import { createFileRoute } from '@tanstack/react-router'

import { requireRootRole } from '@/app/routes/console/ops/-root-only'
import { InvoiceOpsPage } from '@/features/admin/InvoiceOpsPage'

export const Route = createFileRoute('/console/ops/invoices')({
  beforeLoad: requireRootRole,
  component: InvoiceOpsPage,
})
