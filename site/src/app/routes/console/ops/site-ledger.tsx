/**
 * 运营后台 · 站点账本。
 *
 * 后端 /api/site-ledger/* 整组挂在 RootAuth 下，路由复用 requireRootRole，
 * 普通管理员会被送回控制台。
 */

import { createFileRoute } from '@tanstack/react-router'

import { requireRootRole } from '@/app/routes/console/ops/-root-only'
import { SiteLedgerPage } from '@/features/admin/SiteLedgerPage'

export const Route = createFileRoute('/console/ops/site-ledger')({
  beforeLoad: requireRootRole,
  component: SiteLedgerPage,
})
