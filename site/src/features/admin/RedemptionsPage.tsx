/**
 * 运营后台 · 兑换码管理（/console/ops/redemptions）。
 *
 * 后端 /api/redemption 组挂 AdminAuth，管理员与超管都可用，因此本页对运营组
 * 管理员开放（不是 root-only）。列表只展示脱敏兑换码，完整 key 仅通过复制按钮
 * 写入剪贴板；生成结果只在弹窗中展示，关闭即丢弃，不写日志、URL 或本地存储。
 */

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useRef, useState, type ReactNode } from 'react'

import { copy } from '@/copy'
import { formatDateTime } from '@/lib/time'
import {
  Button,
  CopyButton,
  Empty,
  PageHeader,
  Pagination,
  Segmented,
  Switch,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeaderCell,
  TableRow,
  Tag,
  useToast,
} from '@/ui'

import { ConfirmDialog, ErrorBlock, PageSkeleton, TextInput } from './components'
import { adminErrorMessage } from './errors'
import { RedemptionDrawer, type RedemptionGenerationResult } from './RedemptionDrawer'
import { RedemptionKeysDialog } from './RedemptionKeysDialog'
import {
  REDEMPTION_PAGE_SIZE,
  REDEMPTION_STATUS_DISABLED,
  REDEMPTION_STATUS_ENABLED,
  REDEMPTION_STATUS_USED,
  adminRedemptionsQuery,
  deleteInvalidRedemptions,
  deleteRedemption,
  deleteRedemptionsBatch,
  formatQuotaYuan,
  maskRedemptionKey,
  redemptionStatusKey,
  updateRedemptionStatus,
  type Redemption,
  type RedemptionStatusFilter,
  type RedemptionStatusKey,
} from './redemptions-api'
import { DEFAULT_QUOTA_PER_UNIT, fetchQuotaPerUnit } from './users-api'

const page = copy.pages.adminRedemptions
const filters = page.filters
const statusLabels: Record<RedemptionStatusKey, string> = {
  unused: page.status.unused,
  disabled: page.status.disabled,
  used: page.status.used,
  expired: page.status.expired,
  unknown: page.status.unknown,
}

const filterOptions: readonly { value: RedemptionStatusFilter; label: string }[] = [
  { value: 'all', label: filters.all },
  { value: 'unused', label: filters.unused },
  { value: 'disabled', label: filters.disabled },
  { value: 'used', label: filters.used },
  { value: 'expired', label: filters.expired },
]

function statusTone(status: RedemptionStatusKey): 'success' | 'warning' | 'neutral' {
  if (status === 'unused') return 'success'
  if (status === 'expired') return 'warning'
  return 'neutral'
}

function redemptionLabel(row: Redemption): string {
  const name = row.name.trim()
  return name || page.rowFallback(row.id)
}

export function RedemptionsPage() {
  const toast = useToast()
  const queryClient = useQueryClient()
  const selectAllRef = useRef<HTMLInputElement>(null)

  const [keyword, setKeyword] = useState('')
  const [search, setSearch] = useState('')
  const [status, setStatus] = useState<RedemptionStatusFilter>('all')
  const [pageNo, setPageNo] = useState(1)
  const [selectedIds, setSelectedIds] = useState<ReadonlySet<number>>(() => new Set<number>())

  const [drawerOpen, setDrawerOpen] = useState(false)
  const [editing, setEditing] = useState<Redemption | null>(null)
  const [generated, setGenerated] = useState<RedemptionGenerationResult | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<Redemption | null>(null)
  const [batchDeleteOpen, setBatchDeleteOpen] = useState(false)
  const [cleanOpen, setCleanOpen] = useState(false)
  const [pendingToggleId, setPendingToggleId] = useState<number | null>(null)

  const statusQuery = useQuery({
    queryKey: ['admin', 'users', 'quota-per-unit'],
    queryFn: fetchQuotaPerUnit,
    staleTime: 300_000,
  })
  const perUnit = statusQuery.data ?? DEFAULT_QUOTA_PER_UNIT

  const redemptions = useQuery(
    adminRedemptionsQuery({
      page: pageNo,
      pageSize: REDEMPTION_PAGE_SIZE,
      keyword: search,
      status,
    }),
  )

  const rows = redemptions.data?.items ?? []
  const total = redemptions.data?.total ?? 0
  const filtered = search.trim() !== '' || status !== 'all'
  const now = Math.floor(Date.now() / 1000)

  const selectedItems = rows.filter((row) => selectedIds.has(row.id))
  const selectedCount = selectedItems.length
  const allSelected = rows.length > 0 && selectedCount === rows.length
  const someSelected = selectedCount > 0 && !allSelected

  // 分页、搜索或删除后，只保留当前页仍存在的选择，避免批量操作误删看不见的行。
  useEffect(() => {
    if (!redemptions.data) return
    setSelectedIds((current) => {
      if (current.size === 0) return current
      const available = new Set(redemptions.data.items.map((item) => item.id))
      const next = new Set([...current].filter((id) => available.has(id)))
      return next.size === current.size ? current : next
    })
  }, [redemptions.data])

  useEffect(() => {
    if (selectAllRef.current) selectAllRef.current.indeterminate = someSelected
  }, [someSelected])

  function refresh() {
    return queryClient.invalidateQueries({ queryKey: ['admin', 'redemptions'] })
  }

  function submitSearch() {
    setSearch(keyword.trim())
    setPageNo(1)
  }

  function changeStatus(next: RedemptionStatusFilter) {
    setStatus(next)
    setPageNo(1)
  }

  function resetFilters() {
    setKeyword('')
    setSearch('')
    setStatus('all')
    setPageNo(1)
  }

  function toggleSelected(id: number, next: boolean) {
    setSelectedIds((current) => {
      const set = new Set(current)
      if (next) set.add(id)
      else set.delete(id)
      return set
    })
  }

  function toggleAll(next: boolean) {
    setSelectedIds(next ? new Set(rows.map((row) => row.id)) : new Set<number>())
  }

  function openCreate() {
    setEditing(null)
    setDrawerOpen(true)
  }

  function openEdit(row: Redemption) {
    setEditing(row)
    setDrawerOpen(true)
  }

  function handleGenerated(result: RedemptionGenerationResult) {
    setGenerated(result)
    setDrawerOpen(false)
    setEditing(null)
    if (result.partial) {
      toast.show({ title: page.errors.createFailed, tone: 'error' })
    } else {
      toast.show({ title: page.toast.created(result.keys.length), tone: 'success' })
    }
    void refresh()
  }

  const toggle = useMutation({
    mutationFn: (input: { id: number; status: number }) =>
      updateRedemptionStatus(input.id, input.status),
    onSuccess: async (_, input) => {
      setPendingToggleId(null)
      toast.show({
        title:
          input.status === REDEMPTION_STATUS_ENABLED ? page.toggle.enabled : page.toggle.disabled,
        tone: 'success',
      })
      await refresh()
    },
    onError: (error) => {
      setPendingToggleId(null)
      toast.show({ title: adminErrorMessage(error), tone: 'error' })
    },
  })

  const remove = useMutation({
    mutationFn: (row: Redemption) => deleteRedemption(row.id),
    onSuccess: async () => {
      setDeleteTarget(null)
      toast.show({ title: page.toast.deleted, tone: 'success' })
      if (rows.length === 1 && pageNo > 1) setPageNo(pageNo - 1)
      await refresh()
    },
    onError: (error) => {
      toast.show({ title: adminErrorMessage(error), tone: 'error' })
    },
  })

  const batchDelete = useMutation({
    mutationFn: (ids: number[]) => deleteRedemptionsBatch(ids),
    onSuccess: async (count, ids) => {
      setBatchDeleteOpen(false)
      setSelectedIds(new Set<number>())
      toast.show({ title: page.batch.deleted(count), tone: 'success' })
      if (rows.length === ids.length && pageNo > 1) setPageNo(pageNo - 1)
      await refresh()
    },
    onError: (error) => {
      toast.show({ title: adminErrorMessage(error), tone: 'error' })
    },
  })

  const clean = useMutation({
    mutationFn: () => deleteInvalidRedemptions(),
    onSuccess: async (count) => {
      setCleanOpen(false)
      setSelectedIds(new Set<number>())
      setPageNo(1)
      toast.show({
        title: page.toast.cleaned(count),
        tone: count > 0 ? 'success' : 'default',
      })
      await refresh()
    },
    onError: (error) => {
      toast.show({ title: adminErrorMessage(error), tone: 'error' })
    },
  })

  const mutating = batchDelete.isPending || clean.isPending

  function handleToggle(row: Redemption, next: boolean) {
    if (pendingToggleId !== null || mutating) return
    setPendingToggleId(row.id)
    toggle.mutate({
      id: row.id,
      status: next ? REDEMPTION_STATUS_ENABLED : REDEMPTION_STATUS_DISABLED,
    })
  }

  function confirmDelete() {
    if (remove.isPending || !deleteTarget) return
    remove.mutate(deleteTarget)
  }

  function confirmBatchDelete() {
    if (batchDelete.isPending || selectedCount === 0) return
    batchDelete.mutate(selectedItems.map((row) => row.id))
  }

  function confirmClean() {
    if (clean.isPending) return
    clean.mutate()
  }

  let body: ReactNode
  if (redemptions.isPending) {
    body = <PageSkeleton rows={8} />
  } else if (redemptions.isError) {
    body = <ErrorBlock error={redemptions.error} onRetry={() => void redemptions.refetch()} />
  } else if (rows.length === 0) {
    if (filtered) {
      body = (
        <Empty
          title={page.empty.filteredTitle}
          reason={page.empty.filteredReason}
          next={page.empty.filteredNext}
          action={
            <Button variant="secondary" onClick={resetFilters}>
              {filters.reset}
            </Button>
          }
        />
      )
    } else {
      body = (
        <Empty
          title={page.empty.title}
          reason={page.empty.reason}
          next={page.empty.next}
          action={<Button onClick={openCreate}>{page.create}</Button>}
        />
      )
    }
  } else {
    body = (
      <>
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-line bg-surface px-4 py-3 shadow-xs">
          <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2">
            <label className="inline-flex items-center gap-2 text-meta text-ink">
              <input
                ref={selectAllRef}
                type="checkbox"
                aria-label={page.batch.selectAll}
                checked={allSelected}
                disabled={mutating}
                onChange={(event) => toggleAll(event.target.checked)}
                className="h-4 w-4 accent-brand"
              />
              <span>{page.batch.selectAll}</span>
            </label>
            <span aria-live="polite" className="text-meta text-ink-3">
              {selectedCount > 0 ? page.batch.selected(selectedCount) : page.batch.hint}
            </span>
          </div>
          <Button
            variant="danger"
            size="sm"
            disabled={selectedCount === 0 || mutating}
            onClick={() => setBatchDeleteOpen(true)}
          >
            {page.batch.deleteSelected}
          </Button>
        </div>

        <Table minWidth={1460} size="compact">
          <TableHead>
            <TableRow interactive={false}>
              <TableHeaderCell>{page.columns.select}</TableHeaderCell>
              <TableHeaderCell>{page.columns.id}</TableHeaderCell>
              <TableHeaderCell>{page.columns.name}</TableHeaderCell>
              <TableHeaderCell>{page.columns.key}</TableHeaderCell>
              <TableHeaderCell numeric>{page.columns.quota}</TableHeaderCell>
              <TableHeaderCell>{page.columns.status}</TableHeaderCell>
              <TableHeaderCell>{page.columns.createdAt}</TableHeaderCell>
              <TableHeaderCell>{page.columns.expiresAt}</TableHeaderCell>
              <TableHeaderCell>{page.columns.redeemed}</TableHeaderCell>
              <TableHeaderCell>{page.columns.toggle}</TableHeaderCell>
              <TableHeaderCell className="text-right">{page.columns.actions}</TableHeaderCell>
            </TableRow>
          </TableHead>
          <TableBody>
            {rows.map((row) => {
              const label = redemptionLabel(row)
              const rowStatus = redemptionStatusKey(row, now)
              const used = row.status === REDEMPTION_STATUS_USED
              return (
                <TableRow key={row.id} interactive={false}>
                  <TableCell>
                    <input
                      type="checkbox"
                      aria-label={page.batch.selectRow(label)}
                      checked={selectedIds.has(row.id)}
                      disabled={mutating}
                      onChange={(event) => toggleSelected(row.id, event.target.checked)}
                      className="h-4 w-4 accent-brand"
                    />
                  </TableCell>
                  <TableCell className="whitespace-nowrap tabular-nums text-meta text-ink-3">
                    #{row.id}
                  </TableCell>
                  <TableCell>
                    <span className="font-medium text-ink">{label}</span>
                  </TableCell>
                  <TableCell>
                    <div className="flex items-center gap-1">
                      <span className="font-mono text-caption text-ink-2">
                        {row.key ? maskRedemptionKey(row.key) : '—'}
                      </span>
                      {row.key ? (
                        <CopyButton
                          variant="icon"
                          text={row.key}
                          label={page.copyKeyLabel(label)}
                        />
                      ) : null}
                    </div>
                  </TableCell>
                  <TableCell numeric className="whitespace-nowrap font-medium">
                    {formatQuotaYuan(row.quota, perUnit)}
                  </TableCell>
                  <TableCell>
                    <Tag tone={statusTone(rowStatus)} dot>
                      {statusLabels[rowStatus]}
                    </Tag>
                  </TableCell>
                  <TableCell className="whitespace-nowrap text-meta tabular-nums text-ink-3">
                    {row.created_time ? formatDateTime(row.created_time) : '—'}
                  </TableCell>
                  <TableCell
                    className={
                      rowStatus === 'expired'
                        ? 'whitespace-nowrap text-meta tabular-nums text-danger'
                        : 'whitespace-nowrap text-meta tabular-nums text-ink-3'
                    }
                  >
                    {row.expired_time === 0 ? page.neverExpires : formatDateTime(row.expired_time)}
                  </TableCell>
                  <TableCell>
                    {row.used_user_id > 0 ? (
                      <div className="flex min-w-0 flex-col">
                        <span className="whitespace-nowrap text-meta text-ink-2">
                          {page.redeemedBy(row.used_user_id)}
                        </span>
                        {row.redeemed_time > 0 ? (
                          <span className="whitespace-nowrap text-caption tabular-nums text-ink-3">
                            {formatDateTime(row.redeemed_time)}
                          </span>
                        ) : null}
                      </div>
                    ) : (
                      <span className="text-ink-3">—</span>
                    )}
                  </TableCell>
                  <TableCell>
                    {used ? (
                      <span className="text-ink-3">—</span>
                    ) : (
                      <Switch
                        checked={row.status === REDEMPTION_STATUS_ENABLED}
                        loading={pendingToggleId === row.id}
                        disabled={pendingToggleId !== null && pendingToggleId !== row.id}
                        aria-label={page.toggleLabel(label)}
                        onCheckedChange={(next) => handleToggle(row, next)}
                      />
                    )}
                  </TableCell>
                  <TableCell className="text-right">
                    <div className="inline-flex items-center gap-2">
                      <Button
                        variant="secondary"
                        size="sm"
                        disabled={used}
                        aria-label={page.editLabel(label)}
                        onClick={() => openEdit(row)}
                      >
                        {page.edit}
                      </Button>
                      <Button
                        variant="danger"
                        size="sm"
                        aria-label={page.deleteLabel(label)}
                        onClick={() => setDeleteTarget(row)}
                      >
                        {page.delete}
                      </Button>
                    </div>
                  </TableCell>
                </TableRow>
              )
            })}
          </TableBody>
        </Table>

        {total > REDEMPTION_PAGE_SIZE ? (
          <Pagination
            compact
            showSummary
            page={pageNo}
            pageSize={REDEMPTION_PAGE_SIZE}
            total={total}
            onPageChange={setPageNo}
            ariaLabel={page.paginationAria}
          />
        ) : null}
      </>
    )
  }

  return (
    <>
      <PageHeader
        title={page.title}
        lead={page.lead}
        actions={
          <>
            <Button variant="secondary" onClick={() => setCleanOpen(true)}>
              {page.cleanup}
            </Button>
            <Button onClick={openCreate}>{page.create}</Button>
          </>
        }
      />

      <div className="mt-6 space-y-4">
        <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
          <div className="flex flex-wrap items-center gap-2">
            <div className="w-full sm:w-64">
              <TextInput
                aria-label={page.search.aria}
                placeholder={page.search.placeholder}
                value={keyword}
                onChange={(event) => setKeyword(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') submitSearch()
                }}
              />
            </div>
            <Button variant="secondary" size="sm" onClick={submitSearch}>
              {page.search.submit}
            </Button>
            <Segmented
              options={filterOptions.map((item) => ({ value: item.value, label: item.label }))}
              value={status}
              onChange={(value) => changeStatus(value as RedemptionStatusFilter)}
              size="sm"
              ariaLabel={filters.aria}
            />
          </div>
          {redemptions.data ? (
            <div className="text-meta tabular-nums text-ink-3">{page.count(total)}</div>
          ) : null}
        </div>

        {body}
      </div>

      <RedemptionDrawer
        open={drawerOpen}
        redemption={editing}
        perUnit={perUnit}
        onClose={() => setDrawerOpen(false)}
        onGenerated={handleGenerated}
      />

      <RedemptionKeysDialog
        result={generated}
        perUnit={perUnit}
        onClose={() => setGenerated(null)}
      />

      <ConfirmDialog
        open={deleteTarget !== null}
        title={deleteTarget ? page.deleteDialog.title(redemptionLabel(deleteTarget)) : ''}
        description={page.deleteDialog.description}
        confirmLabel={page.deleteDialog.confirm}
        loading={remove.isPending}
        onConfirm={confirmDelete}
        onClose={() => {
          if (!remove.isPending) setDeleteTarget(null)
        }}
      />

      <ConfirmDialog
        open={batchDeleteOpen}
        title={page.batch.deleteTitle(selectedCount)}
        description={page.batch.deleteDescription}
        confirmLabel={page.batch.deleteConfirm}
        loading={batchDelete.isPending}
        onConfirm={confirmBatchDelete}
        onClose={() => {
          if (!batchDelete.isPending) setBatchDeleteOpen(false)
        }}
      />

      <ConfirmDialog
        open={cleanOpen}
        title={page.cleanupDialog.title}
        description={page.cleanupDialog.description}
        confirmLabel={page.cleanupDialog.confirm}
        loading={clean.isPending}
        onConfirm={confirmClean}
        onClose={() => {
          if (!clean.isPending) setCleanOpen(false)
        }}
      />
    </>
  )
}
