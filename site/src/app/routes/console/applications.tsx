/**
 * 卖家控制台 · 申请中心。
 *
 * 登录保护由父级 /console 布局的 beforeLoad 统一承担（同钱包、记录页）。
 * 接口均为 /api/marketplace/seller/applications*；页面组件在 features/applications。
 */

import { createFileRoute } from '@tanstack/react-router'

import { ApplicationPage } from '@/features/applications/ApplicationPage'

export const Route = createFileRoute('/console/applications')({
  component: ApplicationPage,
})
