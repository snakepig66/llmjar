/**
 * 买家控制台 · 我的发票（/console/invoices）。
 *
 * 登录保护由父级 /console 布局的 beforeLoad 统一承担（同钱包、记录页）。
 * 页面依次展示：可开票额度与门槛、提交开票申请、我的开票申请。所有数据来自
 * /api/user/invoices*；提交/取消成功后失效整个 ['invoices'] 查询前缀，让额度、
 * 表单可用性与申请列表一起刷新。
 */

import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'

import { copy } from '@/copy'
import { PageHeader } from '@/ui'
import { ErrorBlock, PageSkeleton } from '@/features/console/components/DataState'

import { invoiceSummaryQuery } from './api'
import { invoiceErrorMessage } from './errors'
import { InvoiceOverviewSection } from './components/InvoiceOverviewSection'
import { InvoiceRequestFormSection } from './components/InvoiceRequestFormSection'
import { InvoiceRequestsSection } from './components/InvoiceRequestsSection'
import type { InvoiceStatus } from './types'

const page = copy.pages.consoleInvoices

export function InvoicePage() {
  const summaryQuery = useQuery(invoiceSummaryQuery())
  const [statusFilter, setStatusFilter] = useState<InvoiceStatus | 'all'>('all')
  const [pageNo, setPageNo] = useState(1)

  let content
  if (summaryQuery.isPending) {
    content = <PageSkeleton />
  } else if (summaryQuery.isError) {
    content = (
      <ErrorBlock
        error={summaryQuery.error}
        message={invoiceErrorMessage(summaryQuery.error)}
        onRetry={() => void summaryQuery.refetch()}
      />
    )
  } else if (summaryQuery.data) {
    content = (
      <div className="space-y-6">
        <InvoiceOverviewSection summary={summaryQuery.data} />
        <InvoiceRequestFormSection
          summary={summaryQuery.data}
          onSubmitted={() => {
            setStatusFilter('all')
            setPageNo(1)
          }}
        />
        <InvoiceRequestsSection
          statusFilter={statusFilter}
          pageNo={pageNo}
          onStatusChange={setStatusFilter}
          onPageChange={setPageNo}
        />
      </div>
    )
  }

  return (
    <div className="space-y-4">
      <PageHeader title={page.title} lead={page.lead} />
      {content}
    </div>
  )
}
