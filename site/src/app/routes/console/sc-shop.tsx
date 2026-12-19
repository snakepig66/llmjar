/**
 * 买家控制台 · SC 商店。
 *
 * 登录保护由父级 /console 布局的 beforeLoad 统一承担（同钱包、记录页）。
 * 接口均为 UserAuth 下的 /api/user/sc* 与 /api/user/sc-shop*；页面组件在
 * features/sc。
 */

import { createFileRoute } from '@tanstack/react-router'

import { ScShopPage } from '@/features/sc/ScShopPage'

export const Route = createFileRoute('/console/sc-shop')({
  component: ScShopPage,
})
