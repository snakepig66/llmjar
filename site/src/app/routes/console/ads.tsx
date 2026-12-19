/**
 * 买家控制台 · 我的广告。
 *
 * 登录保护由父级 /console 布局的 beforeLoad 统一承担（同钱包、记录页）。
 * 接口均为 UserAuth 下的 /api/user/ad-slots*；页面组件在 features/ads。
 */

import { createFileRoute } from '@tanstack/react-router'

import { MyAdsPage } from '@/features/ads/MyAdsPage'

export const Route = createFileRoute('/console/ads')({
  component: MyAdsPage,
})
