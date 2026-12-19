/**
 * 运营后台 · WAF 封禁（/console/ops/waf，root-only）。
 *
 * 整页组合两个区块：封禁策略（开关、默认封禁时长）与封禁台账（筛选、搜索、
 * 分页、新建封禁、解除封禁）。接口全部挂在 RootAuth 下；路由层 requireRootRole
 * 拦截普通管理员。功能仅维护本地封禁台账，不调用也不同步外部防火墙。
 */

import { copy } from '@/copy'
import { PageHeader } from '@/ui'

import { WafBansSection } from './WafBansSection'
import { WafConfigSection } from './WafConfigSection'

const page = copy.pages.adminWaf

export function WafOpsPage() {
  return (
    <div className="space-y-4">
      <PageHeader title={page.title} lead={page.lead} />
      <div className="space-y-6">
        <WafConfigSection />
        <WafBansSection />
      </div>
    </div>
  )
}
