/**
 * 运营后台 · IP 直连（/console/ops/direct-ip，root-only）。
 *
 * 整页组合两个区块：申请配置（开关、累计充值门槛、节点选项）与申请审核
 * （筛选/分页、通过、拒绝）。接口全部挂在 RootAuth 下；路由层 requireRootRole
 * 拦截普通管理员。审批仅记录结果，不调用外部防火墙。
 */

import { copy } from '@/copy'
import { PageHeader } from '@/ui'

import { DirectIPConfigSection } from './DirectIPConfigSection'
import { DirectIPReviewSection } from './DirectIPReviewSection'

const page = copy.pages.adminDirectIp

export function DirectIPOpsPage() {
  return (
    <div className="space-y-4">
      <PageHeader title={page.title} lead={page.lead} />
      <div className="space-y-6">
        <DirectIPConfigSection />
        <DirectIPReviewSection />
      </div>
    </div>
  )
}
