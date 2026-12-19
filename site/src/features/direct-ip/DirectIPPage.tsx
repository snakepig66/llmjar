/**
 * 买家控制台 · IP 直连（/console/direct-ip）。
 *
 * 登录保护由父级 /console 布局的 beforeLoad 统一承担（同钱包、记录页）。
 * 页面依次展示：开通条件与当前状态、申请表单、申请记录。所有数据来自
 * /api/user/direct-ip*；提交/取消成功后失效整个 ['direct-ip'] 查询前缀，
 * 让状态、表单可用性与记录列表一起刷新。
 */

import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'

import { copy } from '@/copy'
import { PageHeader } from '@/ui'
import { ErrorBlock, PageSkeleton } from '@/features/console/components/DataState'

import { directIpStatusQuery } from './api'
import { directIpErrorMessage } from './errors'
import { DirectIPApplicationFormSection } from './components/DirectIPApplicationFormSection'
import { DirectIPApplicationsSection } from './components/DirectIPApplicationsSection'
import { DirectIPOverviewSection } from './components/DirectIPOverviewSection'
import type { DirectIPStatus } from './types'

const page = copy.pages.consoleDirectIp

export function DirectIPPage() {
  const statusQuery = useQuery(directIpStatusQuery())
  const [statusFilter, setStatusFilter] = useState<DirectIPStatus | 'all'>('all')
  const [pageNo, setPageNo] = useState(1)

  let content
  if (statusQuery.isPending) {
    content = <PageSkeleton />
  } else if (statusQuery.isError) {
    content = (
      <ErrorBlock
        error={statusQuery.error}
        message={directIpErrorMessage(statusQuery.error)}
        onRetry={() => void statusQuery.refetch()}
      />
    )
  } else if (statusQuery.data) {
    content = (
      <div className="space-y-6">
        <DirectIPOverviewSection status={statusQuery.data} />
        <DirectIPApplicationFormSection
          status={statusQuery.data}
          onSubmitted={() => {
            setStatusFilter('all')
            setPageNo(1)
          }}
        />
        <DirectIPApplicationsSection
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
