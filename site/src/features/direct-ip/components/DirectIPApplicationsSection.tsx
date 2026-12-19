/**
 * 买家控制台 · IP 直连申请记录。
 *
 * 分页 + 状态筛选展示自己的全部申请；待审核记录可在二次确认后取消（后端
 * 释放地址占用）。加载/错误重试/空态与筛选空态完整，失败原因中文化。
 */

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'

import { copy } from '@/copy'
import { ApiError } from '@/lib/api'
import { formatDateTime } from '@/lib/time'
import {
  Button,
  ConfirmDialog,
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
  useToast,
} from '@/ui'
import { ErrorBlock, Section, TableSkeleton } from '@/features/console/components/DataState'

import {
  DIRECT_IP_QUERY_PREFIX,
  cancelDirectIPApplication,
  directIpApplicationsQuery,
} from '../api'
import { directIpErrorMessage } from '../errors'
import { directIPKindLabel, directIPStatusMeta } from '../labels'
import {
  DIRECT_IP_PAGE_SIZE,
  DIRECT_IP_STATUSES,
  type DirectIPApplication,
  type DirectIPStatus,
} from '../types'

const page = copy.pages.consoleDirectIp
const records = page.records
const shared = copy.pages.directIpCommon

type StatusFilter = DirectIPStatus | 'all'

const filterOptions = [
  { value: 'all', label: shared.all },
  ...DIRECT_IP_STATUSES.map((status) => ({
    value: status,
    label: shared.statuses[status],
  })),
]

export interface DirectIPApplicationsSectionProps {
  statusFilter: StatusFilter
  pageNo: number
  onStatusChange: (next: StatusFilter) => void
  onPageChange: (page: number) => void
}

export function DirectIPApplicationsSection(props: DirectIPApplicationsSectionProps) {
  const toast = useToast()
  const queryClient = useQueryClient()
  const [cancelTarget, setCancelTarget] = useState<DirectIPApplication | null>(null)

  const applications = useQuery(
    directIpApplicationsQuery(props.statusFilter, props.pageNo, DIRECT_IP_PAGE_SIZE),
  )

  const cancelMutation = useMutation({
    mutationFn: (id: number) => cancelDirectIPApplication(id),
    onSuccess: async () => {
      toast.show({ title: records.cancelDialog.toast, tone: 'success' })
      setCancelTarget(null)
      await queryClient.invalidateQueries({ queryKey: DIRECT_IP_QUERY_PREFIX })
      props.onPageChange(1)
    },
    onError: (error) => {
      toast.show({ title: directIpErrorMessage(error), tone: 'error' })
      setCancelTarget(null)
      if (error instanceof ApiError && (error.status === 409 || error.status === 404)) {
        void queryClient.invalidateQueries({ queryKey: DIRECT_IP_QUERY_PREFIX })
      }
    },
  })

  function handleStatusChange(next: string) {
    props.onStatusChange(next as StatusFilter)
    props.onPageChange(1)
  }

  function handleCancelConfirm() {
    if (cancelMutation.isPending || !cancelTarget) return
    cancelMutation.mutate(cancelTarget.id)
  }

  const items = applications.data?.items ?? []
  const total = applications.data?.total ?? 0
  const filtered = props.statusFilter !== 'all'

  return (
    <Section title={records.title} hint={records.hint}>
      <div className="mb-5">
        <Segmented
          options={filterOptions}
          value={props.statusFilter}
          onChange={handleStatusChange}
          ariaLabel={records.filterAria}
        />
      </div>

      {applications.isPending ? (
        <TableSkeleton rows={5} columns={6} />
      ) : applications.isError ? (
        <ErrorBlock
          error={applications.error}
          message={directIpErrorMessage(applications.error)}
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
          <Table minWidth={1120} size="compact">
            <TableHead>
              <TableRow interactive={false}>
                <TableHeaderCell>{records.columns.id}</TableHeaderCell>
                <TableHeaderCell>{records.columns.kind}</TableHeaderCell>
                <TableHeaderCell>{records.columns.address}</TableHeaderCell>
                <TableHeaderCell>{records.columns.node}</TableHeaderCell>
                <TableHeaderCell>{records.columns.note}</TableHeaderCell>
                <TableHeaderCell>{records.columns.status}</TableHeaderCell>
                <TableHeaderCell>{records.columns.rejectReason}</TableHeaderCell>
                <TableHeaderCell>{records.columns.createdAt}</TableHeaderCell>
                <TableHeaderCell>{records.columns.reviewedAt}</TableHeaderCell>
                <TableHeaderCell className="text-right">
                  {records.columns.actions}
                </TableHeaderCell>
              </TableRow>
            </TableHead>
            <TableBody>
              {items.map((application) => {
                const meta = directIPStatusMeta(application.status)
                return (
                  <TableRow key={application.id} interactive={false}>
                    <TableCell className="whitespace-nowrap tabular-nums text-meta text-ink-3">
                      #{application.id}
                    </TableCell>
                    <TableCell className="whitespace-nowrap text-meta text-ink-2">
                      {directIPKindLabel(application.kind)}
                    </TableCell>
                    <TableCell>
                      <span className="break-all font-mono text-meta text-ink">
                        {application.address}
                      </span>
                    </TableCell>
                    <TableCell className="whitespace-nowrap text-meta text-ink-2">
                      {application.node || shared.nodeNone}
                    </TableCell>
                    <TableCell>
                      {application.note.trim() ? (
                        <p className="max-w-[220px] whitespace-pre-wrap break-words text-meta leading-5 text-ink-2">
                          {application.note}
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
                      {application.reject_reason.trim() ? (
                        <p className="max-w-[220px] whitespace-pre-wrap break-words text-meta leading-5 text-danger/90">
                          {application.reject_reason}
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
                    <TableCell className="text-right">
                      {application.status === 'pending' ? (
                        <Button
                          variant="secondary"
                          size="sm"
                          aria-label={records.cancelLabel(application.id)}
                          onClick={() => setCancelTarget(application)}
                        >
                          {records.cancel}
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
          {total > DIRECT_IP_PAGE_SIZE ? (
            <Pagination
              showSummary
              page={props.pageNo}
              pageSize={DIRECT_IP_PAGE_SIZE}
              total={total}
              onPageChange={props.onPageChange}
              ariaLabel={records.paginationAria}
              className="mt-4"
            />
          ) : null}
        </>
      )}

      {cancelTarget ? (
        <ConfirmDialog
          open
          title={records.cancelDialog.title(cancelTarget.id)}
          description={records.cancelDialog.description(cancelTarget.address)}
          confirmLabel={records.cancelDialog.confirm}
          cancelLabel={copy.common.cancel}
          tone="danger"
          loading={cancelMutation.isPending}
          onConfirm={handleCancelConfirm}
          onClose={() => {
            if (!cancelMutation.isPending) setCancelTarget(null)
          }}
        />
      ) : null}
    </Section>
  )
}
