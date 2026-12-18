/**
 * 运营后台 · 评价审核。
 *
 * 接口挂在 AdminAuth 组上，但产品上只对超级管理员开放（与审核与风控同）；
 * 路由复用 requireRootRole，普通管理员会被送回控制台。
 */

import { createFileRoute } from '@tanstack/react-router'

import { requireRootRole } from '@/app/routes/console/ops/-root-only'
import { OpsReviewsPage } from '@/features/reviews/OpsReviewsPage'

export const Route = createFileRoute('/console/ops/reviews')({
  beforeLoad: requireRootRole,
  component: OpsReviewsPage,
})
