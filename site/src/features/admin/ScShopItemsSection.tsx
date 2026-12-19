/**
 * 运营后台 · SC 商店商品列表（CRUD）。
 *
 * GET /api/admin/sc-shop/items 返回全部商品（含下架）；新建/编辑在抽屉内校验
 * 并提交；删除经确认弹窗，失败时把后端英文原因（例如仍有 pending 订单的 409）
 * 映射为中文 toast，成功后刷新列表。
 */

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'

import { copy } from '@/copy'
import { formatDateTime } from '@/lib/time'
import {
  Button,
  Empty,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeaderCell,
  TableRow,
  Tag,
  useToast,
} from '@/ui'
import { isSafeAdUrl } from '@/features/ads/api'
import {
  formatSC,
  SC_SHOP_STOCK_UNLIMITED,
  type SCShopItem,
} from '@/features/sc/sc'

import {
  ADMIN_SC_ITEMS_QUERY_KEY,
  adminSCShopItemsQuery,
  deleteSCShopItem,
} from './sc-shop-api'
import {
  ConfirmDialog,
  ErrorBlock,
  Section,
  TableSkeleton,
} from './components'
import { adminErrorMessage } from './errors'
import { ScShopItemDrawer } from './ScShopItemDrawer'

const page = copy.pages.adminScShop
const itemsCopy = page.items

function ItemThumb(props: { item: SCShopItem }) {
  const [failed, setFailed] = useState(false)
  const url = props.item.image_url.trim()
  if (url === '' || !isSafeAdUrl(url) || failed) {
    return <span className="text-meta text-ink-3">{itemsCopy.imageNone}</span>
  }
  return (
    <img
      src={url}
      alt={props.item.name}
      loading="lazy"
      decoding="async"
      onError={() => setFailed(true)}
      className="block h-9 w-14 rounded border border-line object-cover"
    />
  )
}

export function ScShopItemsSection() {
  const toast = useToast()
  const queryClient = useQueryClient()
  const itemsQuery = useQuery(adminSCShopItemsQuery())
  const items = itemsQuery.data ?? []
  const [editing, setEditing] = useState<SCShopItem | null | 'create'>(null)
  const [deleteTarget, setDeleteTarget] = useState<SCShopItem | null>(null)

  const remove = useMutation({
    mutationFn: (id: number) => deleteSCShopItem(id),
    onSuccess: async () => {
      toast.show({ title: itemsCopy.toast.deleted, tone: 'success' })
      setDeleteTarget(null)
      await queryClient.invalidateQueries({ queryKey: ADMIN_SC_ITEMS_QUERY_KEY })
    },
    onError: (error) => {
      setDeleteTarget(null)
      toast.show({ title: adminErrorMessage(error), tone: 'error' })
    },
  })

  function confirmDelete() {
    if (remove.isPending || !deleteTarget) return
    remove.mutate(deleteTarget.id)
  }

  let body
  if (itemsQuery.isPending) {
    body = <TableSkeleton rows={4} columns={8} />
  } else if (itemsQuery.isError) {
    body = <ErrorBlock error={itemsQuery.error} onRetry={() => void itemsQuery.refetch()} />
  } else if (items.length === 0) {
    body = (
      <Empty
        title={itemsCopy.emptyTitle}
        reason={itemsCopy.emptyReason}
        next={itemsCopy.emptyNext}
      />
    )
  } else {
    body = (
      <>
        <p className="mb-3 text-meta tabular-nums text-ink-3">
          {itemsCopy.count(items.length)}
        </p>
        <Table minWidth={1180} size="compact">
          <TableHead>
            <TableRow interactive={false}>
              <TableHeaderCell>{itemsCopy.columns.id}</TableHeaderCell>
              <TableHeaderCell>{itemsCopy.columns.item}</TableHeaderCell>
              <TableHeaderCell numeric>{itemsCopy.columns.price}</TableHeaderCell>
              <TableHeaderCell numeric>{itemsCopy.columns.stock}</TableHeaderCell>
              <TableHeaderCell>{itemsCopy.columns.enabled}</TableHeaderCell>
              <TableHeaderCell numeric>{itemsCopy.columns.sortOrder}</TableHeaderCell>
              <TableHeaderCell>{itemsCopy.columns.image}</TableHeaderCell>
              <TableHeaderCell>{itemsCopy.columns.updatedAt}</TableHeaderCell>
              <TableHeaderCell className="text-right">
                {itemsCopy.columns.actions}
              </TableHeaderCell>
            </TableRow>
          </TableHead>
          <TableBody>
            {items.map((item) => (
              <TableRow key={item.id} interactive={false}>
                <TableCell className="whitespace-nowrap tabular-nums text-meta text-ink-3">
                  #{item.id}
                </TableCell>
                <TableCell className="min-w-[180px]">
                  <div className="break-words text-meta font-medium text-ink">
                    {item.name}
                  </div>
                  <div className="mt-0.5 max-w-[280px] whitespace-pre-wrap break-words text-caption leading-4 text-ink-3">
                    {item.description.trim()
                      ? item.description
                      : itemsCopy.descriptionEmpty}
                  </div>
                </TableCell>
                <TableCell numeric className="whitespace-nowrap font-medium">
                  {formatSC(item.price_sc)}
                </TableCell>
                <TableCell numeric className="tabular-nums text-meta text-ink-2">
                  {item.stock === SC_SHOP_STOCK_UNLIMITED
                    ? itemsCopy.unlimitedStock
                    : item.stock}
                </TableCell>
                <TableCell>
                  <Tag tone={item.enabled ? 'success' : 'neutral'} dot>
                    {item.enabled ? itemsCopy.enabledTag : itemsCopy.disabledTag}
                  </Tag>
                </TableCell>
                <TableCell numeric className="tabular-nums text-meta text-ink-2">
                  {item.sort_order}
                </TableCell>
                <TableCell>
                  <ItemThumb item={item} />
                </TableCell>
                <TableCell className="whitespace-nowrap text-meta tabular-nums text-ink-3">
                  {formatDateTime(item.updated_at ?? 0)}
                </TableCell>
                <TableCell className="text-right">
                  <div className="inline-flex items-center gap-2">
                    <Button
                      variant="secondary"
                      size="sm"
                      aria-label={itemsCopy.editLabel(item.name)}
                      onClick={() => setEditing(item)}
                    >
                      {itemsCopy.edit}
                    </Button>
                    <Button
                      variant="danger"
                      size="sm"
                      aria-label={itemsCopy.deleteLabel(item.name)}
                      onClick={() => setDeleteTarget(item)}
                    >
                      {itemsCopy.delete}
                    </Button>
                  </div>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </>
    )
  }

  return (
    <Section
      title={page.sections.items}
      hint={page.sections.itemsHint}
      action={
        <Button size="sm" onClick={() => setEditing('create')}>
          {itemsCopy.create}
        </Button>
      }
    >
      {body}

      {editing !== null ? (
        <ScShopItemDrawer
          key={editing === 'create' ? 'new' : editing.id}
          item={editing === 'create' ? null : editing}
          onClose={() => setEditing(null)}
        />
      ) : null}

      <ConfirmDialog
        open={deleteTarget !== null}
        title={
          deleteTarget ? itemsCopy.deleteDialog.title(deleteTarget.name) : ''
        }
        description={itemsCopy.deleteDialog.description}
        confirmLabel={itemsCopy.deleteDialog.confirm}
        loading={remove.isPending}
        onConfirm={confirmDelete}
        onClose={() => {
          if (!remove.isPending) setDeleteTarget(null)
        }}
      />
    </Section>
  )
}
