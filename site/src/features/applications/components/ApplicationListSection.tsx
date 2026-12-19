/**
 * 卖家控制台 · 我的申请。
 *
 * 分页 + 类型/状态筛选展示自己的全部申请；加载/错误重试/空态与筛选空态完整，
 * 失败原因中文化。列表展示类型、目标（渠道 #id 或模型名）、留言、状态、审核
 * 备注、提交与审核时间；本批后端未实现用户取消，因此没有行内操作。
 */

import { useQuery } from '@tanstack/react-query'

import { copy } from '@/copy'
import { cn } from '@/lib/cn'
import { formatDateTime } from '@/lib/time'
import {
  Empty,
  Pagination,
  Segmented,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeaderCell,
  TableRow,
  Tag,
} from '@/ui'
import { ErrorBlock, Section, TableSkeleton } from '@/features/console/components/DataState'

import { applicationListQuery } from '../api'
import { applicationErrorMessage } from '../errors'
import {
  applicationStatusMeta,
  applicationTargetLabel,
  applicationTypeLabel,
} from '../labels'
import {
  APPLICATION_PAGE_SIZE,
  APPLICATION_STATUSES,
  APPLICATION_TYPES,
  type ApplicationStatusFilter,
  type ApplicationTypeFilter,
} from '../types'

const page = copy.pages.consoleApplications
const records = page.records
const shared = copy.pages.applicationCommon

const typeOptions = [
  { value: 'all', label: shared.allTypes },
  ...APPLICATION_TYPES.map((type) => ({
    value: type,
    label: applicationTypeLabel(type),
  })),
]

const statusOptions = [
  { value: 'all', label: shared.allStatuses },
  ...APPLICATION_STATUSES.map((status) => ({
    value: status,
    label: applicationStatusMeta(status).label,
  })),
]

export interface ApplicationListSectionProps {
  typeFilter: ApplicationTypeFilter
  statusFilter: ApplicationStatusFilter
  pageNo: number
  onTypeChange: (next: ApplicationTypeFilter) => void
  onStatusChange: (next: ApplicationStatusFilter) => void
  onPageChange: (page: number) => void
}

export function ApplicationListSection(props: ApplicationListSectionProps) {
  const applications = useQuery(
    applicationListQuery(props.typeFilter, props.statusFilter, props.pageNo, APPLICATION_PAGE_SIZE),
  )

  const items = applications.data?.items ?? []
  const total = applications.data?.total ?? 0
  const filtered = props.typeFilter !== 'all' || props.statusFilter !== 'all'

  function handleTypeChange(next: string) {
    props.onTypeChange(next as ApplicationTypeFilter)
    props.onPageChange(1)
  }

  function handleStatusChange(next: string) {
    props.onStatusChange(next as ApplicationStatusFilter)
    props.onPageChange(1)
  }

  return (
    <Section title={records.title} hint={records.hint}>
      <div className="mb-5 flex flex-wrap items-center gap-x-4 gap-y-3">
        <Segmented
          options={typeOptions}
          value={props.typeFilter}
          onChange={handleTypeChange}
          ariaLabel={records.typeFilterAria}
        />
        <Segmented
          options={statusOptions}
          value={props.statusFilter}
          onChange={handleStatusChange}
          ariaLabel={records.statusFilterAria}
        />
      </div>

      {applications.isPending ? (
        <TableSkeleton rows={5} columns={8} />
      ) : applications.isError ? (
        <ErrorBlock
          error={applications.error}
          message={applicationErrorMessage(applications.error)}
          onRetry={() => void applications.refetch()}
        />
      ) : items.length === 0 ? (
        <Empty
          title={filtered ? records.filteredTitle : records.emptyTitle}
          reason={filtered ? records.filteredReason : records.emptyReason}
          next={filtered ? records.filteredNext : records.emptyNext}
        />
      ) : (
        <>
          <p className="mb-3 text-meta tabular-nums text-ink-3">{records.count(total)}</p>
          <Table minWidth={1240} size="compact">
            <TableHead>
              <TableRow interactive={false}>
                <TableHeaderCell>{records.columns.id}</TableHeaderCell>
                <TableHeaderCell>{records.columns.type}</TableHeaderCell>
                <TableHeaderCell>{records.columns.target}</TableHeaderCell>
                <TableHeaderCell>{records.columns.message}</TableHeaderCell>
                <TableHeaderCell>{records.columns.status}</TableHeaderCell>
                <TableHeaderCell>{records.columns.reviewNote}</TableHeaderCell>
                <TableHeaderCell>{records.columns.createdAt}</TableHeaderCell>
                <TableHeaderCell>{records.columns.reviewedAt}</TableHeaderCell>
              </TableRow>
            </TableHead>
            <TableBody>
              {items.map((application) => {
                const meta = applicationStatusMeta(application.status)
                return (
                  <TableRow key={application.id} interactive={false}>
                    <TableCell className="whitespace-nowrap tabular-nums text-meta text-ink-3">
                      #{application.id}
                    </TableCell>
                    <TableCell>
                      <Tag>{applicationTypeLabel(application.type)}</Tag>
                    </TableCell>
                    <TableCell className="whitespace-nowrap text-meta text-ink">
                      {applicationTargetLabel(application)}
                    </TableCell>
                    <TableCell>
                      {application.message.trim() ? (
                        <p
                          className="line-clamp-3 max-w-[240px] whitespace-pre-wrap break-words text-meta leading-5 text-ink-2"
                          title={application.message}
                        >
                          {application.message}
                        </p>
                      ) : (
                        <span className="text-meta text-ink-3">{copy.common.none}</span>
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
                        <span className="text-meta text-ink-3">{copy.common.none}</span>
                      )}
                    </TableCell>
                    <TableCell className="whitespace-nowrap text-meta tabular-nums text-ink-3">
                      {formatDateTime(application.created_at)}
                    </TableCell>
                    <TableCell className="whitespace-nowrap text-meta tabular-nums text-ink-3">
                      {application.reviewed_at > 0
                        ? formatDateTime(application.reviewed_at)
                        : copy.common.none}
                    </TableCell>
                  </TableRow>
                )
              })}
            </TableBody>
          </Table>
          {total > APPLICATION_PAGE_SIZE ? (
            <Pagination
              showSummary
              page={props.pageNo}
              pageSize={APPLICATION_PAGE_SIZE}
              total={total}
              onPageChange={props.onPageChange}
              ariaLabel={records.paginationAria}
              className="mt-4"
            />
          ) : null}
        </>
      )}
    </Section>
  )
}
