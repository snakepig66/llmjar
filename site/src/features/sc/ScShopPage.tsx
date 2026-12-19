/**
 * 买家控制台 · SC 商店（/console/sc-shop）。
 *
 * 登录保护由父级 /console 布局统一承担。页面组合：SC 余额与获取说明、
 * 商品列表与购买弹窗、我的订单（状态筛选/分页）、SC 流水（分页）。
 */

import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'

import { copy } from '@/copy'
import { PageHeader } from '@/ui'
import {
  ErrorBlock,
  PageSkeleton,
} from '@/features/console/components/DataState'

import { scAccountQuery } from './api'
import { scErrorMessage } from './errors'
import { ScBalanceSection } from './ScBalanceSection'
import { ScLedgerSection } from './ScLedgerSection'
import { ScOrdersSection } from './ScOrdersSection'
import { ScPurchaseDialog } from './ScPurchaseDialog'
import { ScShopSection } from './ScShopSection'
import type { SCShopItem } from './sc'

const page = copy.pages.consoleScShop

export function ScShopPage() {
  const account = useQuery(scAccountQuery())
  const [purchaseTarget, setPurchaseTarget] = useState<SCShopItem | null>(null)

  let content = null
  if (account.isPending) {
    content = <PageSkeleton />
  } else if (account.isError) {
    content = (
      <ErrorBlock
        error={account.error}
        message={scErrorMessage(account.error)}
        onRetry={() => void account.refetch()}
      />
    )
  } else if (account.data) {
    content = (
      <div className="space-y-6">
        <ScBalanceSection account={account.data} />
        <ScShopSection onPurchase={setPurchaseTarget} />
        <ScOrdersSection />
        <ScLedgerSection />
      </div>
    )
  }

  return (
    <div className="space-y-4">
      <PageHeader title={page.title} lead={page.lead} />
      {content}

      {purchaseTarget && account.data ? (
        <ScPurchaseDialog
          item={purchaseTarget}
          balance={account.data.balance}
          onClose={() => setPurchaseTarget(null)}
        />
      ) : null}
    </div>
  )
}
