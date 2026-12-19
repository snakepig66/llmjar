/**
 * 运营后台 · 发票审核（/console/ops/invoices，root-only）。
 *
 * 整页组合两个区块：开票配置（开关、最低金额、邮箱必填、发票类型）与开票
 * 审核（筛选/分页、开具、拒绝）。接口全部挂在 RootAuth 下；路由层
 * requireRootRole 拦截普通管理员。本批只记录申请与开票结果：不生成/上传/
 * 下载发票文件，不投递邮件或对接税务。
 */

import { copy } from '@/copy'
import { PageHeader } from '@/ui'

import { InvoiceConfigSection } from './InvoiceConfigSection'
import { InvoiceReviewSection } from './InvoiceReviewSection'

const page = copy.pages.adminInvoices

export function InvoiceOpsPage() {
  return (
    <div className="space-y-4">
      <PageHeader title={page.title} lead={page.lead} />
      <div className="space-y-6">
        <InvoiceConfigSection />
        <InvoiceReviewSection />
      </div>
    </div>
  )
}
