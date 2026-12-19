/**
 * 买家控制台 · 我的开票申请。
 *
 * 分页 + 状态筛选展示自己的全部申请；待开票记录可在二次确认后取消（后端会
 * 释放占用的可开票额度）。加载/错误重试/空态与筛选空态完整，失败原因中文化。
 * 列表展示类型快照、金额/税额/价税合计（分→元）、抬头、状态、发票号、
 * 拒绝原因、备注与时间。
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
  INVOICE_QUERY_PREFIX,
  cancelInvoiceRequest,
  invoiceRequestsQuery,
} from '../api'
import { invoiceErrorMessage } from '../errors'
import { invoiceStatusMeta } from '../labels'
import { formatCents, formatTaxRatePercent } from '../money'
import {
  INVOICE_PAGE_SIZE,
  INVOICE_STATUSES,
  type InvoiceRequest,
  type InvoiceStatus,
} from '../types'

const page = copy.pages.consoleInvoices
const records = page.records
const shared = copy.pages.invoiceCommon

type StatusFilter = InvoiceStatus | 'all'

const filterOptions = [
  { value: 'all', label: shared.all },
  ...INVOICE_STATUSES.map((status) => ({
    value: status,
    label: shared.statuses[status],
  })),
]

export interface InvoiceRequestsSectionProps {
  statusFilter: StatusFilter
  pageNo: number
  onStatusChange: (next: StatusFilter) => void
  onPageChange: (page: number) => void
}

export function InvoiceRequestsSection(props: InvoiceRequestsSectionProps) {
  const toast = useToast()
  const queryClient = useQueryClient()
  const [cancelTarget, setCancelTarget] = useState<InvoiceRequest | null>(null)

  const requests = useQuery(
    invoiceRequestsQuery(props.statusFilter, props.pageNo, INVOICE_PAGE_SIZE),
  )

  const cancelMutation = useMutation({
    mutationFn: (id: number) => cancelInvoiceRequest(id),
    onSuccess: async () => {
      toast.show({ title: records.cancelDialog.toast, tone: 'success' })
      setCancelTarget(null)
      await queryClient.invalidateQueries({ queryKey: INVOICE_QUERY_PREFIX })
      props.onPageChange(1)
    },
    onError: (error) => {
      toast.show({ title: invoiceErrorMessage(error), tone: 'error' })
      setCancelTarget(null)
      if (error instanceof ApiError && (error.status === 409 || error.status === 404)) {
        void queryClient.invalidateQueries({ queryKey: INVOICE_QUERY_PREFIX })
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

  const items = requests.data?.items ?? []
  const total = requests.data?.total ?? 0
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

      {requests.isPending ? (
        <TableSkeleton rows={5} columns={7} />
      ) : requests.isError ? (
        <ErrorBlock
          error={requests.error}
          message={invoiceErrorMessage(requests.error)}
          onRetry={() => void requests.refetch()}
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
          <Table minWidth={1480} size="compact">
            <TableHead>
              <TableRow interactive={false}>
                <TableHeaderCell>{records.columns.id}</TableHeaderCell>
                <TableHeaderCell>{records.columns.kind}</TableHeaderCell>
                <TableHeaderCell>{records.columns.amount}</TableHeaderCell>
                <TableHeaderCell>{records.columns.tax}</TableHeaderCell>
                <TableHeaderCell>{records.columns.face}</TableHeaderCell>
                <TableHeaderCell>{records.columns.title}</TableHeaderCell>
                <TableHeaderCell>{records.columns.status}</TableHeaderCell>
                <TableHeaderCell>{records.columns.invoiceNo}</TableHeaderCell>
                <TableHeaderCell>{records.columns.rejectReason}</TableHeaderCell>
                <TableHeaderCell>{records.columns.note}</TableHeaderCell>
                <TableHeaderCell>{records.columns.createdAt}</TableHeaderCell>
                <TableHeaderCell className="text-right">
                  {records.columns.actions}
                </TableHeaderCell>
              </TableRow>
            </TableHead>
            <TableBody>
              {items.map((request) => {
                const meta = invoiceStatusMeta(request.status)
                return (
                  <TableRow key={request.id} interactive={false}>
                    <TableCell className="whitespace-nowrap tabular-nums text-meta text-ink-3">
                      #{request.id}
                    </TableCell>
                    <TableCell>
                      <div className="whitespace-nowrap text-meta text-ink">
                        {request.kind_name}
                      </div>
                      <div className="mt-0.5 whitespace-nowrap text-caption text-ink-3">
                        {records.kindMeta(
                          request.kind,
                          formatTaxRatePercent(request.tax_rate_bps),
                        )}
                      </div>
                    </TableCell>
                    <TableCell className="whitespace-nowrap tabular-nums text-meta text-ink">
                      {formatCents(request.amount_cents)}
                    </TableCell>
                    <TableCell className="whitespace-nowrap tabular-nums text-meta text-ink-2">
                      {formatCents(request.tax_cents)}
                    </TableCell>
                    <TableCell className="whitespace-nowrap tabular-nums text-meta text-ink">
                      {formatCents(request.face_amount_cents)}
                    </TableCell>
                    <TableCell>
                      <p className="max-w-[200px] whitespace-pre-wrap break-words text-meta leading-5 text-ink">
                        {request.title}
                      </p>
                    </TableCell>
                    <TableCell>
                      <Tag tone={meta.tone} dot>
                        {meta.label}
                      </Tag>
                    </TableCell>
                    <TableCell>
                      {request.invoice_no.trim() ? (
                        <span className="break-all font-mono text-meta text-ink">
                          {request.invoice_no}
                        </span>
                      ) : (
                        <span className="text-meta text-ink-3">{copy.common.none}</span>
                      )}
                    </TableCell>
                    <TableCell>
                      {request.reject_reason.trim() ? (
                        <p className="max-w-[220px] whitespace-pre-wrap break-words text-meta leading-5 text-danger/90">
                          {request.reject_reason}
                        </p>
                      ) : (
                        <span className="text-meta text-ink-3">{copy.common.none}</span>
                      )}
                    </TableCell>
                    <TableCell>
                      {request.note.trim() ? (
                        <p className="max-w-[200px] whitespace-pre-wrap break-words text-meta leading-5 text-ink-2">
                          {request.note}
                        </p>
                      ) : (
                        <span className="text-meta text-ink-3">{copy.common.none}</span>
                      )}
                    </TableCell>
                    <TableCell className="whitespace-nowrap text-meta tabular-nums text-ink-3">
                      {formatDateTime(request.created_at)}
                    </TableCell>
                    <TableCell className="text-right">
                      {request.status === 'pending' ? (
                        <Button
                          variant="secondary"
                          size="sm"
                          aria-label={records.cancelLabel(request.id)}
                          onClick={() => setCancelTarget(request)}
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
          {total > INVOICE_PAGE_SIZE ? (
            <Pagination
              showSummary
              page={props.pageNo}
              pageSize={INVOICE_PAGE_SIZE}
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
          description={records.cancelDialog.description(
            formatCents(cancelTarget.amount_cents),
          )}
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
