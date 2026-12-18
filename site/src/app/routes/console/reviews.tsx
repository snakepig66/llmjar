/**
 * 买家控制台 · 我的评价。
 *
 * 登录保护由父级 /console 布局的 beforeLoad 统一承担（同钱包、记录页）。
 */

import { createFileRoute } from '@tanstack/react-router'

import { BuyerReviewsPage } from '@/features/reviews/BuyerReviewsPage'

export const Route = createFileRoute('/console/reviews')({
  component: BuyerReviewsPage,
})
