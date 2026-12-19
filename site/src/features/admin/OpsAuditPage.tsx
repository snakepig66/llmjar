/**
 * 运营后台 · 审计日志（/console/ops/audit，root-only）。
 *
 * 后端 GET /api/audit 走 AdminAuth + authz.AuditRead；该权限默认只授予 root，
 * 因此页面复用 requireRootRole，普通管理员看不到入口。页面按用户名、类别、
 * 结果、请求 ID、令牌指纹与 Asia/Shanghai 自然日筛选；令牌指纹在列表与详情中
 * 脱敏展示，结构化 metadata 仅以纯文本 JSON 展示，不展示请求体或明文凭据。
 */

import { useQuery } from '@tanstack/react-query'
import { useState, type KeyboardEvent, type ReactNode } from 'react'

import { copy } from '@/copy'
import { formatDateTime } from '@/lib/time'
import {
  Button,
  Empty,
  PageHeader,
  Pagination,
  Segmented,
  Select,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeaderCell,
  TableRow,
  Tag,
  type SegmentedOption,
} from '@/ui'

import { AuditDetailDrawer } from './AuditDetailDrawer'
import {
  AUDIT_CATEGORIES,
  AUDIT_PAGE_SIZE,
  EMPTY_AUDIT_FILTER_INPUT,
  adminAuditLogsQuery,
  auditAction,
  auditDateRangeToTimestamps,
  auditFailureReason,
  auditMethod,
  auditRoute,
  auditStatus,
  isValidTokenFingerprint,
  maskTokenRef,
  normalizeTokenFingerprint,
  type AuditFilterInput,
  type AuditFilters,
  type AuditLogRow,
} from './audit-api'
import {
  auditCategoryLabel,
  auditCategoryTone,
  auditFailureReasonLabel,
  auditResultLabel,
  auditRoleLabel,
} from './audit-labels'
import { ErrorBlock, Field, PageSkeleton, TextInput } from './components'

const page = copy.pages.adminAudit
const filterCopy = page.filters

interface FilterErrors {
  tokenRef?: string
  excludeTokenRef?: string
  endDate?: string
}

const resultOptions: SegmentedOption[] = [
  { value: 'all', label: filterCopy.resultAll },
  { value: 'true', label: filterCopy.resultSuccess },
  { value: 'false', label: filterCopy.resultFailed },
]

function actionText(row: AuditLogRow): string {
  const action = auditAction(row)
  return action === 'generic' ? page.genericAction : action
}

export function OpsAuditPage() {
  const [draft, setDraft] = useState<AuditFilterInput>({ ...EMPTY_AUDIT_FILTER_INPUT })
  const [applied, setApplied] = useState<AuditFilters>({})
  const [errors, setErrors] = useState<FilterErrors>({})
  const [pageNo, setPageNo] = useState(1)
  const [selected, setSelected] = useState<AuditLogRow | null>(null)

  const logs = useQuery(adminAuditLogsQuery(applied, pageNo, AUDIT_PAGE_SIZE))
  const rows = logs.data?.items ?? []
  const total = logs.data?.total ?? 0
  const filtered = Object.values(applied).some((value) => value !== undefined)

  const categoryOptions = [
    { value: '', label: filterCopy.categoryAll },
    ...AUDIT_CATEGORIES.map((category) => ({
      value: category,
      label: page.categories[category],
    })),
  ]

  function patchDraft(patch: Partial<AuditFilterInput>) {
    setDraft((current) => ({ ...current, ...patch }))
  }

  function clearError(key: keyof FilterErrors) {
    setErrors((current) => {
      if (!current[key]) return current
      const next = { ...current }
      delete next[key]
      return next
    })
  }

  function applyFilters() {
    const nextErrors: FilterErrors = {}
    const tokenRef = normalizeTokenFingerprint(draft.tokenRef)
    const excludeTokenRef = normalizeTokenFingerprint(draft.excludeTokenRef)
    if (!isValidTokenFingerprint(tokenRef)) {
      nextErrors.tokenRef = page.filterErrors.tokenRefInvalid
    }
    if (!isValidTokenFingerprint(excludeTokenRef)) {
      nextErrors.excludeTokenRef = page.filterErrors.excludeTokenRefInvalid
    }
    const dateRange = auditDateRangeToTimestamps(draft.startDate, draft.endDate)
    if (!dateRange.ok) {
      nextErrors.endDate = page.filterErrors.timeRangeInvalid
    }
    if (Object.keys(nextErrors).length > 0 || !dateRange.ok) {
      setErrors(nextErrors)
      return
    }

    setErrors({})
    setApplied({
      username: draft.username.trim() || undefined,
      category: draft.category || undefined,
      requestId: draft.requestId.trim() || undefined,
      tokenRef: tokenRef || undefined,
      excludeTokenRef: excludeTokenRef || undefined,
      startTimestamp: dateRange.start,
      endTimestamp: dateRange.end,
      success: draft.result === 'all' ? undefined : draft.result === 'true',
    })
    setPageNo(1)
  }

  function resetFilters() {
    setDraft({ ...EMPTY_AUDIT_FILTER_INPUT })
    setErrors({})
    setApplied({})
    setPageNo(1)
  }

  function handleEnter(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === 'Enter') applyFilters()
  }

  let body: ReactNode
  if (logs.isPending) {
    body = <PageSkeleton rows={8} />
  } else if (logs.isError) {
    body = <ErrorBlock error={logs.error} onRetry={() => void logs.refetch()} />
  } else if (rows.length === 0) {
    if (filtered) {
      body = (
        <Empty
          title={page.empty.filteredTitle}
          reason={page.empty.filteredReason}
          next={page.empty.filteredNext}
          action={
            <Button variant="secondary" onClick={resetFilters}>
              {filterCopy.reset}
            </Button>
          }
        />
      )
    } else {
      body = <Empty title={page.empty.title} reason={page.empty.reason} next={page.empty.next} />
    }
  } else {
    body = (
      <>
        <Table minWidth={1700} size="compact">
          <TableHead>
            <TableRow interactive={false}>
              <TableHeaderCell>{page.columns.time}</TableHeaderCell>
              <TableHeaderCell>{page.columns.user}</TableHeaderCell>
              <TableHeaderCell>{page.columns.category}</TableHeaderCell>
              <TableHeaderCell>{page.columns.action}</TableHeaderCell>
              <TableHeaderCell>{page.columns.method}</TableHeaderCell>
              <TableHeaderCell>{page.columns.result}</TableHeaderCell>
              <TableHeaderCell>{page.columns.requestId}</TableHeaderCell>
              <TableHeaderCell>{page.columns.tokenRef}</TableHeaderCell>
              <TableHeaderCell>{page.columns.ip}</TableHeaderCell>
              <TableHeaderCell>{page.columns.summary}</TableHeaderCell>
              <TableHeaderCell className="text-right">{page.columns.actions}</TableHeaderCell>
            </TableRow>
          </TableHead>
          <TableBody>
            {rows.map((row, index) => {
              const route = auditRoute(row)
              const method = auditMethod(row)
              const status = auditStatus(row)
              const action = actionText(row)
              const summary = !row.success
                ? auditFailureReasonLabel(auditFailureReason(row)) || row.content.trim()
                : row.content.trim()
              const userLabel =
                row.username.trim() || (row.user_id > 0 ? `#${row.user_id}` : page.drawer.none)
              const metaLine =
                row.user_id > 0
                  ? `#${row.user_id} · ${auditRoleLabel(row.actor_role)}`
                  : auditRoleLabel(row.actor_role)
              return (
                <TableRow key={row.id > 0 ? row.id : `${row.event_id}-${index}`} interactive={false}>
                  <TableCell className="whitespace-nowrap text-meta tabular-nums text-ink-3">
                    {row.created_at ? formatDateTime(row.created_at) : page.drawer.none}
                  </TableCell>
                  <TableCell>
                    <div className="flex min-w-0 flex-col">
                      <span className="whitespace-nowrap text-meta text-ink-2">{userLabel}</span>
                      <span className="whitespace-nowrap text-caption text-ink-3">{metaLine}</span>
                    </div>
                  </TableCell>
                  <TableCell>
                    <Tag tone={auditCategoryTone(row.category)}>
                      {auditCategoryLabel(row.category)}
                    </Tag>
                  </TableCell>
                  <TableCell>
                    <div className="flex min-w-0 max-w-[280px] flex-col">
                      <span className="truncate font-mono text-meta text-ink">
                        {action || page.drawer.none}
                      </span>
                      {route ? (
                        <span
                          title={route}
                          className="truncate font-mono text-caption text-ink-3"
                        >
                          {route}
                        </span>
                      ) : null}
                    </div>
                  </TableCell>
                  <TableCell className="whitespace-nowrap font-mono text-meta">
                    <span className="text-ink-2">{method || page.drawer.none}</span>
                    <span className="text-ink-3"> · </span>
                    <span className={status >= 400 ? 'text-danger' : 'text-ink-2'}>
                      {status || page.drawer.none}
                    </span>
                  </TableCell>
                  <TableCell>
                    <Tag tone={row.success ? 'success' : 'danger'} dot>
                      {auditResultLabel(row.success)}
                    </Tag>
                  </TableCell>
                  <TableCell>
                    {row.request_id ? (
                      <span
                        title={row.request_id}
                        className="block max-w-[190px] truncate font-mono text-caption text-ink-2"
                      >
                        {row.request_id}
                      </span>
                    ) : (
                      <span className="text-ink-3">{page.drawer.none}</span>
                    )}
                  </TableCell>
                  <TableCell>
                    {row.token_ref ? (
                      <span
                        title={page.drawer.maskHint}
                        className="whitespace-nowrap font-mono text-caption text-ink-2"
                      >
                        {maskTokenRef(row.token_ref)}
                      </span>
                    ) : (
                      <span className="text-ink-3">{page.drawer.none}</span>
                    )}
                  </TableCell>
                  <TableCell className="whitespace-nowrap font-mono text-caption text-ink-2">
                    {row.ip || page.drawer.none}
                  </TableCell>
                  <TableCell>
                    {summary ? (
                      <p
                        title={summary}
                        className="line-clamp-2 max-w-[280px] whitespace-pre-wrap break-words text-meta leading-5 text-ink-2"
                      >
                        {summary}
                      </p>
                    ) : (
                      <span className="text-ink-3">{page.drawer.none}</span>
                    )}
                  </TableCell>
                  <TableCell className="text-right">
                    <Button
                      variant="secondary"
                      size="sm"
                      aria-label={page.detailLabel(row.request_id || row.event_id)}
                      onClick={() => setSelected(row)}
                    >
                      {page.detail}
                    </Button>
                  </TableCell>
                </TableRow>
              )
            })}
          </TableBody>
        </Table>

        {total > AUDIT_PAGE_SIZE ? (
          <Pagination
            compact
            showSummary
            page={pageNo}
            pageSize={AUDIT_PAGE_SIZE}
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
      <PageHeader title={page.title} lead={page.lead} />

      <div className="mt-6 space-y-4">
        <div role="search" aria-label={filterCopy.aria} className="space-y-4">
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-4">
            <Field label={filterCopy.username} htmlFor="audit-filter-username">
              <TextInput
                id="audit-filter-username"
                placeholder={filterCopy.usernamePlaceholder}
                value={draft.username}
                onChange={(event) => patchDraft({ username: event.target.value })}
                onKeyDown={handleEnter}
              />
            </Field>
            <Select
              id="audit-filter-category"
              label={filterCopy.category}
              options={categoryOptions}
              value={draft.category}
              onChange={(event) => patchDraft({ category: event.target.value })}
              wrapperClassName="w-full"
            />
            <div className="min-w-0">
              <p className="mb-2 block text-body font-medium text-ink">{filterCopy.result}</p>
              <div className="flex h-12 items-center">
                <Segmented
                  options={resultOptions}
                  value={draft.result}
                  onChange={(value) =>
                    patchDraft({ result: value as AuditFilterInput['result'] })
                  }
                  ariaLabel={filterCopy.resultAria}
                />
              </div>
            </div>
            <Field label={filterCopy.requestId} htmlFor="audit-filter-request-id">
              <TextInput
                id="audit-filter-request-id"
                placeholder={filterCopy.requestIdPlaceholder}
                value={draft.requestId}
                onChange={(event) => patchDraft({ requestId: event.target.value })}
                onKeyDown={handleEnter}
              />
            </Field>
            <Field
              label={filterCopy.tokenRef}
              htmlFor="audit-filter-token-ref"
              error={errors.tokenRef}
            >
              <TextInput
                id="audit-filter-token-ref"
                mono
                placeholder={filterCopy.tokenRefPlaceholder}
                value={draft.tokenRef}
                invalid={Boolean(errors.tokenRef)}
                onChange={(event) => {
                  patchDraft({ tokenRef: event.target.value })
                  clearError('tokenRef')
                }}
                onKeyDown={handleEnter}
              />
            </Field>
            <Field
              label={filterCopy.excludeTokenRef}
              htmlFor="audit-filter-exclude-token-ref"
              error={errors.excludeTokenRef}
            >
              <TextInput
                id="audit-filter-exclude-token-ref"
                mono
                placeholder={filterCopy.excludeTokenRefPlaceholder}
                value={draft.excludeTokenRef}
                invalid={Boolean(errors.excludeTokenRef)}
                onChange={(event) => {
                  patchDraft({ excludeTokenRef: event.target.value })
                  clearError('excludeTokenRef')
                }}
                onKeyDown={handleEnter}
              />
            </Field>
            <Field label={filterCopy.startDate} htmlFor="audit-filter-start-date">
              <TextInput
                id="audit-filter-start-date"
                type="date"
                value={draft.startDate}
                onChange={(event) => {
                  patchDraft({ startDate: event.target.value })
                  clearError('endDate')
                }}
              />
            </Field>
            <Field
              label={filterCopy.endDate}
              htmlFor="audit-filter-end-date"
              error={errors.endDate}
            >
              <TextInput
                id="audit-filter-end-date"
                type="date"
                value={draft.endDate}
                invalid={Boolean(errors.endDate)}
                onChange={(event) => {
                  patchDraft({ endDate: event.target.value })
                  clearError('endDate')
                }}
              />
            </Field>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-meta text-ink-3">{filterCopy.dateHint}</p>
            <div className="flex flex-wrap items-center gap-2">
              {logs.data ? (
                <span className="text-meta tabular-nums text-ink-3">{page.count(total)}</span>
              ) : null}
              <Button variant="secondary" size="sm" onClick={resetFilters}>
                {filterCopy.reset}
              </Button>
              <Button size="sm" onClick={applyFilters}>
                {filterCopy.apply}
              </Button>
            </div>
          </div>
        </div>

        {body}
      </div>

      <AuditDetailDrawer log={selected} onClose={() => setSelected(null)} />
    </>
  )
}
