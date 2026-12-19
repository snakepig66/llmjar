/**
 * 买家控制台 · 成长与权益。
 *
 * 登录保护由父级 /console 布局的 beforeLoad 统一承担（同钱包、记录页）。
 * 接口为 /api/growth/tiers、/api/user/growth 与 /api/user/growth/history；
 * 页面组件在 features/growth。
 */

import { createFileRoute } from '@tanstack/react-router'

import { GrowthPage } from '@/features/growth/GrowthPage'

export const Route = createFileRoute('/console/growth')({
  component: GrowthPage,
})
