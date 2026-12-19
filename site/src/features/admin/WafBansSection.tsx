/**
 * 运营后台 · WAF 封禁台账（GET/POST /api/admin/waf/bans、POST /:id/lift）。
 *
 * 按状态筛选、关键词（匹配 IP 或原因）、分页展示封禁记录；active 行可通过
 * 确认弹窗解除，解除后该 IP 立即恢复访问。列表与操作只影响本地台账，不会
 * 同步 Cloudflare 等外部防火墙。
 */

import { useQuery } from '@tanstack/react-query'
import { useEffect, useState } from 'react'

import { copy } from '@/copy'
import { formatDateTime } from '@/lib/time'
import {
  Button,
  Empty,
  Pagination,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeaderCell,
  TableRow,
  Tag,
} from '@/ui'

import {
  ErrorBlock,
  Field,
  FilterTabs,
  Section,
  TableSkeleton,
  TextInput,
  type FilterTabOption,
} from './components'
import {
  WAF_BAN_STATUSES,
  WAF_PAGE_SIZE,
  adminWafBansQuery,
  adminWafConfigQuery,
  wafStatusMeta,
  type WafBan,
  type WafBanStatus,
} from './waf-api'
import { WafBanDialog } from './WafBanDialog'
import { WafLiftDialog } from './WafLiftDialog'

const bans = copy.pages.adminWaf.bans

type StatusFilter = WafBanStatus | 'all'

const filters: readonly FilterTabOption<StatusFilter>[] = [
  { value: 'all', label: bans.statuses.all },
  ...WAF_BAN_STATUSES.map((status) => ({
    value: status,
    label: bans.statuses[status],
  })),
]

export function WafBansSection() {
  const [status, setStatus] = useState<StatusFilter>('all')
  const [pageNo, setPageNo] = useState(1)
  const [keywordInput, setKeywordInput] = useState('')
  const [keyword, setKeyword] = useState('')
  const [createOpen, setCreateOpen] = useState(false)
  const [liftTarget, setLiftTarget] = useState<WafBan | null>(null)

  const configQuery = useQuery(adminWafConfigQuery())
  const bansQuery = useQuery(adminWafBansQuery(status, keyword, pageNo, WAF_PAGE_SIZE))
  // 配置未加载或加载失败时不回显具体默认时长，避免误导。
  const defaultMinutes = configQuery.data ? configQuery.data.default_ban_minutes : null

  function changeStatus(next: StatusFilter) {
    setStatus(next)
    setPageNo(1)
  }

  function applySearch() {
    const next = keywordInput.trim()
    const unchanged = next === keyword && pageNo === 1
    setKeyword(next)
    setPageNo(1)
    if (unchanged) void bansQuery.refetch()
  }

  function clearSearch() {
    setKeywordInput('')
    setKeyword('')
    setPageNo(1)
  }

  const items = bansQuery.data?.items ?? []
  const total = bansQuery.data?.total ?? 0
  const filtered = status !== 'all' || keyword !== ''
  const showClear = keyword !== '' || keywordInput !== ''

  // 解除/封禁后当前页可能因筛选结果减少而变空（例如 active 筛选第 2 页的
  // 最后一条被解除）；此时回到第 1 页，避免停在空页无法翻回。
  useEffect(() => {
    if (bansQuery.isSuccess && items.length === 0 && total > 0 && pageNo > 1) {
      setPageNo(1)
    }
  }, [bansQuery.isSuccess, items.length, total, pageNo])

  return (
    <Section
      title={bans.section}
      hint={bans.hint}
      action={
        <Button size="sm" onClick={() => setCreateOpen(true)}>
          {bans.add}
        </Button>
      }
    >
      <FilterTabs
        options={filters}
        value={status}
        onChange={changeStatus}
        ariaLabel={bans.filterAria}
      />

      <div className="mb-5 flex flex-wrap items-end gap-3">
        <div className="w-full min-w-0 sm:w-80">
          <Field
            label={bans.searchLabel}
            htmlFor="waf-ban-keyword"
          >
            <div className="flex gap-2">
              <TextInput
                id="waf-ban-keyword"
                value={keywordInput}
                placeholder={bans.searchPlaceholder}
                onChange={(event) => setKeywordInput(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') {
                    event.preventDefault()
                    applySearch()
                  }
                }}
              />
              <Button
                variant="secondary"
                size="md"
                className="h-12 shrink-0 px-4"
                onClick={applySearch}
              >
                {bans.search}
              </Button>
              {showClear ? (
                <Button
                  variant="ghost"
                  size="md"
                  className="h-12 shrink-0 px-3"
                  onClick={clearSearch}
                >
                  {bans.clearSearch}
                </Button>
              ) : null}
            </div>
          </Field>
        </div>
      </div>

      {bansQuery.isPending ? (
        <TableSkeleton rows={6} columns={7} />
      ) : bansQuery.isError ? (
        <ErrorBlock
          error={bansQuery.error}
          onRetry={() => void bansQuery.refetch()}
        />
      ) : items.length === 0 ? (
        <Empty
          title={filtered ? bans.filteredTitle : bans.emptyTitle}
          reason={filtered ? bans.filteredReason : bans.emptyReason}
          next={filtered ? bans.filteredNext : bans.emptyNext}
        />
      ) : (
        <>
          <p className="mb-3 text-meta tabular-nums text-ink-3">{bans.count(total)}</p>
          <Table minWidth={1280} size="compact">
            <TableHead>
              <TableRow interactive={false}>
                <TableHeaderCell>{bans.columns.id}</TableHeaderCell>
                <TableHeaderCell>{bans.columns.ip}</TableHeaderCell>
                <TableHeaderCell>{bans.columns.reason}</TableHeaderCell>
                <TableHeaderCell>{bans.columns.minutes}</TableHeaderCell>
                <TableHeaderCell>{bans.columns.createdAt}</TableHeaderCell>
                <TableHeaderCell>{bans.columns.expiresAt}</TableHeaderCell>
                <TableHeaderCell>{bans.columns.status}</TableHeaderCell>
                <TableHeaderCell>{bans.columns.liftedAt}</TableHeaderCell>
                <TableHeaderCell className="text-right">
                  {bans.columns.actions}
                </TableHeaderCell>
              </TableRow>
            </TableHead>
            <TableBody>
              {items.map((ban) => {
                const meta = wafStatusMeta(ban.status)
                return (
                  <TableRow key={ban.id} interactive={false}>
                    <TableCell className="whitespace-nowrap tabular-nums text-meta text-ink-3">
                      #{ban.id}
                    </TableCell>
                    <TableCell>
                      <span className="break-all font-mono text-meta text-ink">{ban.ip}</span>
                    </TableCell>
                    <TableCell>
                      {ban.reason.trim() ? (
                        <p className="max-w-[220px] whitespace-pre-wrap break-words text-meta leading-5 text-ink-2">
                          {ban.reason}
                        </p>
                      ) : (
                        <span className="text-meta text-ink-3">{copy.common.none}</span>
                      )}
                    </TableCell>
                    <TableCell className="whitespace-nowrap tabular-nums text-meta text-ink-2">
                      {bans.minutesValue(ban.minutes)}
                    </TableCell>
                    <TableCell className="whitespace-nowrap tabular-nums text-meta text-ink-3">
                      {formatDateTime(ban.created_at)}
                    </TableCell>
                    <TableCell className="whitespace-nowrap tabular-nums text-meta text-ink-3">
                      {formatDateTime(ban.expires_at)}
                    </TableCell>
                    <TableCell>
                      <Tag tone={meta.tone} dot>
                        {meta.label}
                      </Tag>
                    </TableCell>
                    <TableCell>
                      {ban.lifted_at > 0 ? (
                        <div className="space-y-0.5">
                          <p className="whitespace-nowrap tabular-nums text-meta text-ink-3">
                            {formatDateTime(ban.lifted_at)}
                          </p>
                          {ban.lifted_by > 0 ? (
                            <p className="whitespace-nowrap tabular-nums text-caption text-ink-3">
                              {bans.liftedBy(ban.lifted_by)}
                            </p>
                          ) : null}
                        </div>
                      ) : (
                        <span className="text-meta text-ink-3">{copy.common.none}</span>
                      )}
                    </TableCell>
                    <TableCell className="text-right">
                      {ban.status === 'active' ? (
                        <Button
                          variant="danger"
                          size="sm"
                          aria-label={bans.liftLabel(ban.id, ban.ip)}
                          onClick={() => setLiftTarget(ban)}
                        >
                          {bans.lift}
                        </Button>
                      ) : (
                        <span className="text-meta text-ink-3">{copy.common.none}</span>
                      )}
                    </TableCell>
                  </TableRow>
                )
              })}
            </TableBody>
          </Table>
          {total > WAF_PAGE_SIZE ? (
            <Pagination
              showSummary
              page={pageNo}
              pageSize={WAF_PAGE_SIZE}
              total={total}
              onPageChange={setPageNo}
              ariaLabel={bans.paginationAria}
              className="mt-4"
            />
          ) : null}
        </>
      )}

      {createOpen ? (
        <WafBanDialog
          defaultMinutes={defaultMinutes}
          onClose={() => setCreateOpen(false)}
        />
      ) : null}
      {liftTarget ? (
        <WafLiftDialog
          key={liftTarget.id}
          target={liftTarget}
          onClose={() => setLiftTarget(null)}
        />
      ) : null}
    </Section>
  )
}
