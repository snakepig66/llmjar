/**
 * 卖家控制台 · 申请中心（/console/applications）。
 *
 * 登录保护由父级 /console 布局的 beforeLoad 统一承担；页面在“分享者”导航范围
 * 下展示。依次展示人工审批说明、提交申请与我的申请。接口来自
 * /api/marketplace/seller/applications*；提交成功后失效整个 ['applications']
 * 查询前缀并让列表回到全部/第一页。
 */

import { useState } from 'react'

import { copy } from '@/copy'
import { PageHeader } from '@/ui'
import { Notice } from '@/features/console/components/form'

import { ApplicationFormSection } from './components/ApplicationFormSection'
import { ApplicationListSection } from './components/ApplicationListSection'
import type { ApplicationStatusFilter, ApplicationTypeFilter } from './types'

const page = copy.pages.consoleApplications

export function ApplicationPage() {
  const [typeFilter, setTypeFilter] = useState<ApplicationTypeFilter>('all')
  const [statusFilter, setStatusFilter] = useState<ApplicationStatusFilter>('all')
  const [pageNo, setPageNo] = useState(1)

  function handleSubmitted() {
    setTypeFilter('all')
    setStatusFilter('all')
    setPageNo(1)
  }

  return (
    <div className="space-y-4">
      <PageHeader title={page.title} lead={page.lead} />
      <Notice tone="neutral" title={page.workflowTitle}>
        <p>{page.workflowNotice}</p>
      </Notice>
      <div className="space-y-6">
        <ApplicationFormSection onSubmitted={handleSubmitted} />
        <ApplicationListSection
          typeFilter={typeFilter}
          statusFilter={statusFilter}
          pageNo={pageNo}
          onTypeChange={(next) => {
            setTypeFilter(next)
            setPageNo(1)
          }}
          onStatusChange={(next) => {
            setStatusFilter(next)
            setPageNo(1)
          }}
          onPageChange={setPageNo}
        />
      </div>
    </div>
  )
}
