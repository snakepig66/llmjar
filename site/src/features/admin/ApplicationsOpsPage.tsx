/**
 * 运营后台 · 申请审核（/console/ops/applications，root-only）。
 *
 * 接口全部挂在 RootAuth 下（/api/marketplace/admin/applications*）；路由层
 * requireRootRole 拦截普通管理员。审批只记录状态与审核信息，不自动改动渠道
 * 状态、不自动新增模型、也不自动解封。
 */

import { copy } from '@/copy'
import { PageHeader } from '@/ui'

import { ApplicationsReviewSection } from './ApplicationsReviewSection'

const page = copy.pages.adminApplications

export function ApplicationsOpsPage() {
  return (
    <div className="space-y-4">
      <PageHeader title={page.title} lead={page.lead} />
      <div className="space-y-6">
        <ApplicationsReviewSection />
      </div>
    </div>
  )
}
