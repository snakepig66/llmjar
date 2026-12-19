/**
 * 买家控制台 · IP 直连申请。
 *
 * 登录保护由父级 /console 布局的 beforeLoad 统一承担（同钱包、记录页）。
 * 接口均为 /api/user/direct-ip*；页面组件在 features/direct-ip。
 */

import { createFileRoute } from '@tanstack/react-router'

import { DirectIPPage } from '@/features/direct-ip/DirectIPPage'

export const Route = createFileRoute('/console/direct-ip')({
  component: DirectIPPage,
})
