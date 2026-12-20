/**
 * 买家控制台 · SC 商店商品列表。
 *
 * 读取 GET /api/user/sc-shop（后端只返回 enabled 商品）；展示价格、库存、
 * 说明与安全的图片地址。图片字段按与后端一致的安全规则校验，加载失败时
 * 隐藏该图片；售罄或下架商品的购买按钮禁用。
 */

import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'

import { copy } from '@/copy'
import { Button, Empty, Tag } from '@/ui'
import { isSafeAdUrl } from '@/features/ads/api'
import {
  ErrorBlock,
  Section,
  Skeleton,
} from '@/features/console/components/DataState'

import { scShopQuery } from './api'
import { scErrorMessage } from './errors'
import {
  formatSC,
  isSCItemAvailable,
  scStockLabel,
  type SCShopItem,
} from './sc'

const page = copy.pages.consoleScShop
const shop = page.shop

function ScItemImage(props: { item: SCShopItem }) {
  const [failed, setFailed] = useState(false)
  const url = props.item.image_url.trim()
  if (url === '' || !isSafeAdUrl(url) || failed) return null
  return (
    <img
      src={url}
      alt={shop.imageAlt(props.item.name)}
      loading="lazy"
      decoding="async"
      onError={() => setFailed(true)}
      className="mb-3 block h-36 w-full rounded-lg border border-line object-cover"
    />
  )
}

export interface ScShopSectionProps {
  onPurchase: (item: SCShopItem) => void
}

export function ScShopSection(props: ScShopSectionProps) {
  const shopQuery = useQuery(scShopQuery())
  const items = shopQuery.data?.items ?? []

  let body
  if (shopQuery.isPending) {
    body = (
      <div
        className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3"
        aria-busy="true"
      >
        {[0, 1, 2].map((key) => (
          <div key={key} className="glass-inset p-4">
            <Skeleton className="h-28 w-full" />
            <Skeleton className="mt-3 h-4 w-1/2" />
            <Skeleton className="mt-2 h-3 w-full" />
            <Skeleton className="mt-4 h-8 w-full" />
          </div>
        ))}
      </div>
    )
  } else if (shopQuery.isError) {
    body = (
      <ErrorBlock
        error={shopQuery.error}
        message={scErrorMessage(shopQuery.error)}
        onRetry={() => void shopQuery.refetch()}
      />
    )
  } else if (items.length === 0) {
    body = (
      <Empty
        title={shop.emptyTitle}
        reason={shop.emptyReason}
        next={shop.emptyNext}
      />
    )
  } else {
    body = (
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
        {items.map((item) => {
          const available = isSCItemAvailable(item)
          return (
            <article
              key={item.id}
              className="flex min-w-0 flex-col rounded-lg border border-line bg-surface/60 p-4"
            >
              <ScItemImage item={item} />
              <div className="flex min-w-0 flex-1 flex-col">
                <div className="flex items-start justify-between gap-2">
                  <h3 className="min-w-0 break-words text-body font-semibold text-ink">
                    {item.name}
                  </h3>
                  <Tag tone={available ? 'success' : 'neutral'} dot>
                    {item.enabled ? shop.enabled : shop.disabled}
                  </Tag>
                </div>
                {item.description.trim() ? (
                  <p className="mt-1.5 whitespace-pre-wrap break-words text-meta leading-5 text-ink-3">
                    {item.description}
                  </p>
                ) : null}
                {item.medal_code ? (
                  <div className="mt-1.5 space-y-1">
                    <Tag tone="brand">{shop.medalTag}</Tag>
                    <p className="text-caption leading-5 text-ink-3">{shop.medalHint}</p>
                  </div>
                ) : null}
                <div className="mt-3 flex items-end justify-between gap-3">
                  <div className="min-w-0">
                    <div className="text-caption text-ink-3">{shop.price}</div>
                    <div className="mt-0.5 whitespace-nowrap text-title font-semibold tabular-nums text-ink">
                      {formatSC(item.price_sc)}
                    </div>
                  </div>
                  <div className="whitespace-nowrap pb-1 text-meta tabular-nums text-ink-3">
                    {scStockLabel(item.stock)}
                  </div>
                </div>
                <Button
                  size="sm"
                  className="mt-4 w-full"
                  disabled={!available}
                  aria-label={shop.buyLabel(item.name)}
                  onClick={() => props.onPurchase(item)}
                >
                  {shop.buy}
                </Button>
              </div>
            </article>
          )
        })}
      </div>
    )
  }

  return (
    <Section title={page.sections.shop} hint={page.sections.shopHint}>
      {body}
    </Section>
  )
}
