/**
 * 买家控制台 · 我的发票。
 *
 * 登录保护由父级 /console 布局的 beforeLoad 统一承担（同钱包、记录页）。
 * 接口均为 /api/user/invoices*；页面组件在 features/invoices。
 */

import { createFileRoute } from '@tanstack/react-router'

import { InvoicePage } from '@/features/invoices/InvoicePage'

export const Route = createFileRoute('/console/invoices')({
  component: InvoicePage,
})
