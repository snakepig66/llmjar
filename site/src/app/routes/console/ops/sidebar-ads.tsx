/**
 * 运营后台 · 侧栏广告配置。
 *
 * 接口挂在 RootAuth 组上（GET 公开、PUT 需 root），路由复用 requireRootRole，
 * 普通管理员会被送回控制台。
 */

import { createFileRoute } from '@tanstack/react-router'

import { requireRootRole } from '@/app/routes/console/ops/-root-only'
import { SidebarAdsPage } from '@/features/admin/SidebarAdsPage'

export const Route = createFileRoute('/console/ops/sidebar-ads')({
  beforeLoad: requireRootRole,
  component: SidebarAdsPage,
})
