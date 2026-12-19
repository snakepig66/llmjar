/**
 * 运营后台 · 站点账本（/console/ops/site-ledger，root-only）。
 *
 * 后端接口整组挂在 RootAuth 下（/api/site-ledger/*）：
 *  - 分类：GET/POST /categories，PUT/DELETE /categories/:id
 *  - 账目：GET/POST /entries，PUT/DELETE /entries/:id
 *  - 汇总：GET /summary，筛选与列表一致
 * 金额为带符号整数分（正收入、负支出）；前端输入元、BigInt 换算分。汇总卡与
 * 列表共用同一组筛选（分类 / 关键词 / 日期闭区间），日期按 Asia/Shanghai
 * 自然日换算为 Unix 秒传给后端。
 */

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState, type ReactNode } from 'react'

import { copy } from '@/copy'
import { formatDateTime } from '@/lib/time'
import {
  Button,
  Empty,
  PageHeader,
  Pagination,
  Select,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeaderCell,
  TableRow,
  useToast,
} from '@/ui'

import { ConfirmDialog, ErrorBlock, Field, PageSkeleton, TextInput } from './components'
import { adminErrorMessage } from './errors'
import { LedgerCategoryDrawer } from './LedgerCategoryDrawer'
import { LedgerEntryDrawer } from './LedgerEntryDrawer'
import { LedgerSummaryCards } from './LedgerSummaryCards'
import {
  LEDGER_ENTRIES_PAGE_SIZE,
  adminLedgerCategoriesQuery,
  adminLedgerEntriesQuery,
  adminLedgerSummaryQuery,
  deleteLedgerEntry,
  formatCents,
  formatSignedCents,
  shanghaiDayEndUnix,
  shanghaiDayStartUnix,
  type LedgerEntry,
} from './site-ledger-api'

const page = copy.pages.adminSiteLedger
const filtersCopy = page.filters

function entrySummary(entry: LedgerEntry): string {
  const category = entry.category_name || '—'
  return `${category} · ${formatCents(entry.amount_cents)}`
}

export function SiteLedgerPage() {
  const toast = useToast()
  const queryClient = useQueryClient()

  const [keyword, setKeyword] = useState('')
  const [appliedKeyword, setAppliedKeyword] = useState('')
  const [categoryId, setCategoryId] = useState('')
  const [fromDate, setFromDate] = useState('')
  const [toDate, setToDate] = useState('')
  const [pageNo, setPageNo] = useState(1)

  const [entryDrawerOpen, setEntryDrawerOpen] = useState(false)
  const [editingEntry, setEditingEntry] = useState<LedgerEntry | null>(null)
  const [categoryDrawerOpen, setCategoryDrawerOpen] = useState(false)
  const [deleteTarget, setDeleteTarget] = useState<LedgerEntry | null>(null)

  const categoriesQuery = useQuery(adminLedgerCategoriesQuery())
  const categories = categoriesQuery.data ?? []

  const entryFilters = {
    categoryId: categoryId ? Number(categoryId) : undefined,
    keyword: appliedKeyword || undefined,
    from: fromDate ? shanghaiDayStartUnix(fromDate) ?? undefined : undefined,
    to: toDate ? shanghaiDayEndUnix(toDate) ?? undefined : undefined,
  }
  const entries = useQuery(
    adminLedgerEntriesQuery({
      ...entryFilters,
      page: pageNo,
      pageSize: LEDGER_ENTRIES_PAGE_SIZE,
    }),
  )
  const summary = useQuery(adminLedgerSummaryQuery(entryFilters))

  const rows = entries.data?.items ?? []
  const total = entries.data?.total ?? 0
  const canCreate = categories.length > 0
  const filtered = Boolean(appliedKeyword || categoryId || fromDate || toDate)
  const noCategories = categoriesQuery.isSuccess && categories.length === 0

  function refreshLedger() {
    return queryClient.invalidateQueries({ queryKey: ['admin', 'site-ledger'] })
  }

  const remove = useMutation({
    mutationFn: (entry: LedgerEntry) => deleteLedgerEntry(entry.id),
    onSuccess: async () => {
      toast.show({ title: page.toast.entryDeleted, tone: 'success' })
      // 删掉当前页最后一条时回到上一页，避免停在空页。
      if (rows.length === 1 && pageNo > 1) setPageNo(pageNo - 1)
      setDeleteTarget(null)
      await refreshLedger()
    },
    onError: (error) => {
      toast.show({ title: adminErrorMessage(error), tone: 'error' })
    },
  })

  function submitSearch() {
    setAppliedKeyword(keyword.trim())
    setPageNo(1)
  }

  function resetFilters() {
    setKeyword('')
    setAppliedKeyword('')
    setCategoryId('')
    setFromDate('')
    setToDate('')
    setPageNo(1)
  }

  function openCreateEntry() {
    setEditingEntry(null)
    setEntryDrawerOpen(true)
  }

  function openEditEntry(entry: LedgerEntry) {
    setEditingEntry(entry)
    setEntryDrawerOpen(true)
  }

  function confirmDelete() {
    if (remove.isPending || !deleteTarget) return
    remove.mutate(deleteTarget)
  }

  const categoryOptions = [
    { value: '', label: filtersCopy.categoryAll },
    ...categories.map((category) => ({
      value: String(category.id),
      label: category.name,
    })),
  ]

  let entriesBody: ReactNode
  if (entries.isPending) {
    entriesBody = <PageSkeleton rows={6} />
  } else if (entries.isError) {
    entriesBody = <ErrorBlock error={entries.error} onRetry={() => void entries.refetch()} />
  } else if (rows.length === 0) {
    if (filtered) {
      entriesBody = (
        <Empty
          title={page.empty.filteredTitle}
          reason={page.empty.filteredReason}
          next={page.empty.filteredNext}
          action={
            <Button variant="secondary" onClick={resetFilters}>
              {filtersCopy.reset}
            </Button>
          }
        />
      )
    } else {
      entriesBody = (
        <Empty
          title={page.empty.title}
          reason={page.empty.reason}
          next={page.empty.next}
          action={
            <Button disabled={!canCreate} onClick={openCreateEntry}>
              {page.newEntry}
            </Button>
          }
        />
      )
    }
  } else {
    entriesBody = (
      <>
        <Table minWidth={880} size="compact">
          <TableHead>
            <TableRow interactive={false}>
              <TableHeaderCell>{page.columns.occurredAt}</TableHeaderCell>
              <TableHeaderCell>{page.columns.category}</TableHeaderCell>
              <TableHeaderCell numeric>{page.columns.amount}</TableHeaderCell>
              <TableHeaderCell>{page.columns.note}</TableHeaderCell>
              <TableHeaderCell className="text-right">{page.columns.actions}</TableHeaderCell>
            </TableRow>
          </TableHead>
          <TableBody>
            {rows.map((entry) => (
              <TableRow key={entry.id} interactive={false}>
                <TableCell className="whitespace-nowrap text-meta tabular-nums text-ink-3">
                  {entry.occurred_at ? formatDateTime(entry.occurred_at) : '—'}
                </TableCell>
                <TableCell>
                  <span className="text-ink-2">{entry.category_name || '—'}</span>
                </TableCell>
                <TableCell
                  numeric
                  className={
                    entry.amount_cents > 0n
                      ? 'whitespace-nowrap font-medium text-ok-ink'
                      : 'whitespace-nowrap font-medium text-danger'
                  }
                >
                  {formatSignedCents(entry.amount_cents)}
                </TableCell>
                <TableCell>
                  {entry.note.trim() ? (
                    <p
                      title={entry.note}
                      className="line-clamp-3 max-w-[420px] whitespace-pre-wrap break-words text-meta leading-5 text-ink-2"
                    >
                      {entry.note}
                    </p>
                  ) : (
                    <span className="text-meta text-ink-3">{page.noNote}</span>
                  )}
                </TableCell>
                <TableCell className="text-right">
                  <div className="inline-flex items-center gap-2">
                    <Button
                      variant="secondary"
                      size="sm"
                      aria-label={page.editLabel(
                        entry.category_name || '—',
                        formatCents(entry.amount_cents),
                      )}
                      onClick={() => openEditEntry(entry)}
                    >
                      {page.edit}
                    </Button>
                    <Button
                      variant="danger"
                      size="sm"
                      aria-label={page.deleteLabel(
                        entry.category_name || '—',
                        formatCents(entry.amount_cents),
                      )}
                      onClick={() => setDeleteTarget(entry)}
                    >
                      {page.delete}
                    </Button>
                  </div>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
        {total > LEDGER_ENTRIES_PAGE_SIZE ? (
          <Pagination
            compact
            showSummary
            page={pageNo}
            pageSize={LEDGER_ENTRIES_PAGE_SIZE}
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
            <Button variant="secondary" onClick={() => setCategoryDrawerOpen(true)}>
              {page.manageCategories}
            </Button>
            <Button disabled={!canCreate} onClick={openCreateEntry}>
              {page.newEntry}
            </Button>
          </>
        }
      />

      {categoriesQuery.isError ? (
        <ErrorBlock
          className="mt-6"
          error={categoriesQuery.error}
          onRetry={() => void categoriesQuery.refetch()}
        />
      ) : null}

      <div className="mt-6">
        <LedgerSummaryCards
          summary={summary.data}
          pending={summary.isPending}
          error={summary.isError ? summary.error : null}
          onRetry={() => void summary.refetch()}
        />
      </div>

      {noCategories ? (
        <div className="mt-6">
          <Empty
            title={page.noCategories.title}
            reason={page.noCategories.reason}
            action={
              <Button onClick={() => setCategoryDrawerOpen(true)}>
                {page.noCategories.action}
              </Button>
            }
          />
        </div>
      ) : (
        <div className="mt-6 space-y-4">
          <div className="flex flex-wrap items-end gap-3">
            <div className="w-full min-w-0 sm:w-72">
              <Field label={filtersCopy.keyword} htmlFor="ledger-filter-keyword">
                <div className="flex gap-2">
                  <TextInput
                    id="ledger-filter-keyword"
                    placeholder={filtersCopy.keywordPlaceholder}
                    value={keyword}
                    onChange={(event) => setKeyword(event.target.value)}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter') submitSearch()
                    }}
                  />
                  <Button
                    variant="secondary"
                    size="md"
                    className="h-12 shrink-0 px-4"
                    onClick={submitSearch}
                  >
                    {filtersCopy.search}
                  </Button>
                </div>
              </Field>
            </div>
            <div className="w-full sm:w-44">
              <Select
                id="ledger-filter-category"
                label={filtersCopy.category}
                options={categoryOptions}
                value={categoryId}
                onChange={(event) => {
                  setCategoryId(event.target.value)
                  setPageNo(1)
                }}
                wrapperClassName="w-full"
              />
            </div>
            <div className="w-full sm:w-40">
              <Field label={filtersCopy.from} htmlFor="ledger-filter-from">
                <TextInput
                  id="ledger-filter-from"
                  type="date"
                  value={fromDate}
                  onChange={(event) => {
                    setFromDate(event.target.value)
                    setPageNo(1)
                  }}
                />
              </Field>
            </div>
            <div className="w-full sm:w-40">
              <Field label={filtersCopy.to} htmlFor="ledger-filter-to">
                <TextInput
                  id="ledger-filter-to"
                  type="date"
                  value={toDate}
                  onChange={(event) => {
                    setToDate(event.target.value)
                    setPageNo(1)
                  }}
                />
              </Field>
            </div>
            <Button variant="ghost" size="md" className="h-12 px-3" onClick={resetFilters}>
              {filtersCopy.reset}
            </Button>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 text-meta text-ink-3">
            <p>{filtersCopy.dateHint}</p>
            {entries.data ? <p className="tabular-nums">{page.count(total)}</p> : null}
          </div>

          {entriesBody}
        </div>
      )}

      <LedgerEntryDrawer
        open={entryDrawerOpen}
        entry={editingEntry}
        categories={categories}
        onClose={() => setEntryDrawerOpen(false)}
      />

      <LedgerCategoryDrawer
        open={categoryDrawerOpen}
        categories={categories}
        categoriesPending={categoriesQuery.isPending}
        categoriesError={categoriesQuery.isError ? categoriesQuery.error : null}
        onRetryCategories={() => void categoriesQuery.refetch()}
        onClose={() => setCategoryDrawerOpen(false)}
      />

      <ConfirmDialog
        open={deleteTarget !== null}
        title={deleteTarget ? page.deleteDialog.title(entrySummary(deleteTarget)) : ''}
        description={page.deleteDialog.description}
        confirmLabel={page.deleteDialog.confirm}
        loading={remove.isPending}
        onConfirm={confirmDelete}
        onClose={() => {
          if (!remove.isPending) setDeleteTarget(null)
        }}
      />
    </>
  )
}
