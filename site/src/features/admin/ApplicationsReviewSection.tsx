/**
 * 运营后台 · 申请审核列表（GET /api/marketplace/admin/applications）。
 *
 * 按类型与状态筛选、分页展示全部卖家申请及申请人 username/user_id；待审核
 * 记录可通过或拒绝。页面明确提示审批只记录结果：不会自动改动渠道状态、不会
 * 自动新增模型、也不会自动解封，运营需据此人工处理。审批成功后由弹窗失效
 * 全部 ['applications'] 查询并刷新列表。
 */

import { useQuery } from '@tanstack/react-query'
import { useState, type ReactNode } from 'react'

import { copy } from '@/copy'
import { cn } from '@/lib/cn'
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
  applicationStatusMeta,
  applicationTargetLabel,
  applicationTypeLabel,
} from '@/features/applications/labels'
import {
  APPLICATION_STATUSES,
  APPLICATION_TYPES,
  type AdminApplication,
  type ApplicationStatusFilter,
  type ApplicationTypeFilter,
} from '@/features/applications/types'

import {
  ADMIN_APPLICATION_PAGE_SIZE,
  adminApplicationListQuery,
} from './applications-api'
import { ApplicationApproveDialog } from './ApplicationApproveDialog'
import { ApplicationRejectDialog } from './ApplicationRejectDialog'
import {
  ErrorBlock,
  FilterTabs,
  Notice,
  Section,
  TableSkeleton,
  type FilterTabOption,
} from './components'

const review = copy.pages.adminApplications.review
const shared = copy.pages.applicationCommon

const typeFilters: readonly FilterTabOption<ApplicationTypeFilter>[] = [
  { value: 'all', label: shared.allTypes },
  ...APPLICATION_TYPES.map((type) => ({
    value: type,
    label: applicationTypeLabel(type),
  })),
]

const statusFilters: readonly FilterTabOption<ApplicationStatusFilter>[] = [
  { value: 'all', label: shared.allStatuses },
  ...APPLICATION_STATUSES.map((status) => ({
    value: status,
    label: applicationStatusMeta(status).label,
  })),
]

function applicantLabel(application: AdminApplication): { name: string; hint: string } {
  const username = application.username.trim()
  if (username) return { name: username, hint: review.applicantMeta(application.user_id) }
  return { name: shared.applicantFallback(application.user_id), hint: '' }
}

function reviewMeta(application: AdminApplication): ReactNode {
  const empty = copy.common.none
  if (application.reviewed_at <= 0 && application.reviewed_by <= 0) {
    return <span className="text-meta text-ink-3">{empty}</span>
  }
  return (
    <div className="max-w-[200px] space-y-0.5">
      {application.reviewed_at > 0 ? (
        <p className="whitespace-nowrap tabular-nums text-meta leading-5 text-ink-3">
          {formatDateTime(application.reviewed_at)}
        </p>
      ) : null}
      {application.reviewed_by > 0 ? (
        <p className="text-caption leading-5 text-ink-3">
          {shared.reviewer(application.reviewed_by)}
        </p>
      ) : null}
    </div>
  )
}

export function ApplicationsReviewSection() {
  const [type, setType] = useState<ApplicationTypeFilter>('all')
  const [status, setStatus] = useState<ApplicationStatusFilter>('all')
  const [pageNo, setPageNo] = useState(1)
  const [approveTarget, setApproveTarget] = useState<AdminApplication | null>(null)
  const [rejectTarget, setRejectTarget] = useState<AdminApplication | null>(null)

  const applications = useQuery(
    adminApplicationListQuery(type, status, pageNo, ADMIN_APPLICATION_PAGE_SIZE),
  )

  function changeType(next: ApplicationTypeFilter) {
    setType(next)
    setPageNo(1)
  }

  function changeStatus(next: ApplicationStatusFilter) {
    setStatus(next)
    setPageNo(1)
  }

  const items = applications.data?.items ?? []
  const total = applications.data?.total ?? 0
  const filtered = type !== 'all' || status !== 'all'
  const empty = copy.common.none

  return (
    <Section title={review.section} hint={review.hint}>
      <Notice tone="neutral" title={review.workflowNoticeTitle} className="mb-4">
        <p>{review.workflowNotice}</p>
      </Notice>

      <div className="space-y-1">
        <FilterTabs
          options={typeFilters}
          value={type}
          onChange={changeType}
          ariaLabel={review.typeFilterAria}
        />
        <FilterTabs
          options={statusFilters}
          value={status}
          onChange={changeStatus}
          ariaLabel={review.statusFilterAria}
        />
      </div>

      {applications.isPending ? (
        <TableSkeleton rows={6} columns={8} />
      ) : applications.isError ? (
        <ErrorBlock
          error={applications.error}
          onRetry={() => void applications.refetch()}
        />
      ) : items.length === 0 ? (
        <Empty
          title={filtered ? review.filteredTitle : review.emptyTitle}
          reason={filtered ? review.filteredReason : review.emptyReason}
          next={filtered ? review.filteredNext : review.emptyNext}
        />
      ) : (
        <>
          <p className="mb-3 text-meta tabular-nums text-ink-3">{review.count(total)}</p>
          <Table minWidth={1520} size="compact">
            <TableHead>
              <TableRow interactive={false}>
                <TableHeaderCell>{review.columns.id}</TableHeaderCell>
                <TableHeaderCell>{review.columns.applicant}</TableHeaderCell>
                <TableHeaderCell>{review.columns.type}</TableHeaderCell>
                <TableHeaderCell>{review.columns.target}</TableHeaderCell>
                <TableHeaderCell>{review.columns.message}</TableHeaderCell>
                <TableHeaderCell>{review.columns.status}</TableHeaderCell>
                <TableHeaderCell>{review.columns.reviewNote}</TableHeaderCell>
                <TableHeaderCell>{review.columns.reviewer}</TableHeaderCell>
                <TableHeaderCell>{review.columns.createdAt}</TableHeaderCell>
                <TableHeaderCell className="text-right">
                  {review.columns.actions}
                </TableHeaderCell>
              </TableRow>
            </TableHead>
            <TableBody>
              {items.map((application) => {
                const meta = applicationStatusMeta(application.status)
                const applicant = applicantLabel(application)
                const pending = application.status === 'pending'
                return (
                  <TableRow key={application.id} interactive={false}>
                    <TableCell className="whitespace-nowrap tabular-nums text-meta text-ink-3">
                      #{application.id}
                    </TableCell>
                    <TableCell>
                      <div className="break-words text-meta text-ink">{applicant.name}</div>
                      {applicant.hint ? (
                        <div className="mt-0.5 tabular-nums text-caption text-ink-3">
                          {applicant.hint}
                        </div>
                      ) : null}
                    </TableCell>
                    <TableCell>
                      <Tag>{applicationTypeLabel(application.type)}</Tag>
                    </TableCell>
                    <TableCell className="whitespace-nowrap text-meta text-ink-2">
                      {applicationTargetLabel(application)}
                    </TableCell>
                    <TableCell>
                      {application.message.trim() ? (
                        <p className="max-w-[260px] whitespace-pre-wrap break-words text-meta leading-5 text-ink-2">
                          {application.message}
                        </p>
                      ) : (
                        <span className="text-meta text-ink-3">{empty}</span>
                      )}
                    </TableCell>
                    <TableCell>
                      <Tag tone={meta.tone} dot>
                        {meta.label}
                      </Tag>
                    </TableCell>
                    <TableCell>
                      {application.review_note.trim() ? (
                        <p
                          className={cn(
                            'max-w-[220px] whitespace-pre-wrap break-words text-meta leading-5',
                            application.status === 'rejected'
                              ? 'text-danger/90'
                              : 'text-ink-2',
                          )}
                        >
                          {application.review_note}
                        </p>
                      ) : (
                        <span className="text-meta text-ink-3">{empty}</span>
                      )}
                    </TableCell>
                    <TableCell>{reviewMeta(application)}</TableCell>
                    <TableCell className="whitespace-nowrap text-meta tabular-nums text-ink-3">
                      {formatDateTime(application.created_at)}
                    </TableCell>
                    <TableCell className="text-right">
                      {pending ? (
                        <div className="flex justify-end gap-2">
                          <Button
                            size="sm"
                            aria-label={review.approveLabel(application.id)}
                            onClick={() => setApproveTarget(application)}
                          >
                            {review.approve}
                          </Button>
                          <Button
                            variant="danger"
                            size="sm"
                            aria-label={review.rejectLabel(application.id)}
                            onClick={() => setRejectTarget(application)}
                          >
                            {review.reject}
                          </Button>
                        </div>
                      ) : (
                        <span className="text-meta text-ink-3">{empty}</span>
                      )}
                    </TableCell>
                  </TableRow>
                )
              })}
            </TableBody>
          </Table>
          {total > ADMIN_APPLICATION_PAGE_SIZE ? (
            <Pagination
              showSummary
              page={pageNo}
              pageSize={ADMIN_APPLICATION_PAGE_SIZE}
              total={total}
              onPageChange={setPageNo}
              ariaLabel={review.paginationAria}
              className="mt-4"
            />
          ) : null}
        </>
      )}

      {approveTarget ? (
        <ApplicationApproveDialog
          key={approveTarget.id}
          target={approveTarget}
          onClose={() => setApproveTarget(null)}
        />
      ) : null}
      {rejectTarget ? (
        <ApplicationRejectDialog
          key={rejectTarget.id}
          target={rejectTarget}
          onClose={() => setRejectTarget(null)}
        />
      ) : null}
    </Section>
  )
}
