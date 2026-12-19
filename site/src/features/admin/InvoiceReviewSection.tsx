/**
 * 运营后台 · 开票申请审核（GET /api/admin/invoices/requests）。
 *
 * 按状态筛选、分页展示全部申请及申请人用户名；待开票记录可开具或拒绝。
 * 页面明确提示本批只记录申请与开票结果：不生成/上传/下载发票文件，不自动
 * 投递邮件或对接税务系统。开具/拒绝成功后由弹窗失效全部 ['invoices'] 查询
 * 并刷新列表。
 */

import { useQuery } from '@tanstack/react-query'
import { useState, type ReactNode } from 'react'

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
  FilterTabs,
  Notice,
  Section,
  TableSkeleton,
  type FilterTabOption,
} from './components'
import {
  ADMIN_INVOICE_PAGE_SIZE,
  adminInvoiceRequestsQuery,
} from './invoices-api'
import { InvoiceIssueDialog } from './InvoiceIssueDialog'
import { InvoiceRejectDialog } from './InvoiceRejectDialog'
import { invoiceStatusMeta } from '@/features/invoices/labels'
import { formatCents, formatTaxRatePercent } from '@/features/invoices/money'
import {
  INVOICE_STATUSES,
  type InvoiceAdminRequest,
  type InvoiceStatus,
} from '@/features/invoices/types'

const review = copy.pages.adminInvoices.review
const shared = copy.pages.invoiceCommon

type StatusFilter = InvoiceStatus | 'all'

const filters: readonly FilterTabOption<StatusFilter>[] = [
  { value: 'all', label: shared.all },
  ...INVOICE_STATUSES.map((status) => ({
    value: status,
    label: shared.statuses[status],
  })),
]

function applicantLabel(request: InvoiceAdminRequest): { name: string; hint: string } {
  const username = request.username.trim()
  if (username) return { name: username, hint: review.applicantMeta(request.user_id) }
  return { name: shared.applicantFallback(request.user_id), hint: '' }
}

function reviewOutcome(request: InvoiceAdminRequest): ReactNode {
  const empty = copy.common.none
  const reviewedAt =
    request.reviewed_at > 0 ? (
      <p className="tabular-nums text-meta leading-5 text-ink-3">
        {formatDateTime(request.reviewed_at)}
        {request.reviewed_by > 0 ? ` · ${shared.reviewer(request.reviewed_by)}` : ''}
      </p>
    ) : null

  if (request.invoice_no.trim()) {
    return (
      <div className="max-w-[220px] space-y-0.5">
        <p className="break-all font-mono text-meta text-ink">{request.invoice_no}</p>
        {reviewedAt}
      </div>
    )
  }
  if (request.reject_reason.trim()) {
    return (
      <div className="max-w-[220px] space-y-0.5">
        <p className="whitespace-pre-wrap break-words text-meta leading-5 text-danger/90">
          {request.reject_reason}
        </p>
        {reviewedAt}
      </div>
    )
  }
  if (reviewedAt) return reviewedAt
  return <span className="text-meta text-ink-3">{empty}</span>
}

export function InvoiceReviewSection() {
  const [status, setStatus] = useState<StatusFilter>('all')
  const [pageNo, setPageNo] = useState(1)
  const [issueTarget, setIssueTarget] = useState<InvoiceAdminRequest | null>(null)
  const [rejectTarget, setRejectTarget] = useState<InvoiceAdminRequest | null>(null)

  const requests = useQuery(
    adminInvoiceRequestsQuery(status, pageNo, ADMIN_INVOICE_PAGE_SIZE),
  )

  function changeStatus(next: StatusFilter) {
    setStatus(next)
    setPageNo(1)
  }

  const items = requests.data?.items ?? []
  const total = requests.data?.total ?? 0
  const filtered = status !== 'all'
  const empty = copy.common.none

  return (
    <Section title={review.section} hint={review.hint}>
      <Notice tone="neutral" title={review.noticeTitle} className="mb-4">
        <p>{review.notice}</p>
      </Notice>

      <FilterTabs
        options={filters}
        value={status}
        onChange={changeStatus}
        ariaLabel={review.filterAria}
      />

      {requests.isPending ? (
        <TableSkeleton rows={6} columns={7} />
      ) : requests.isError ? (
        <ErrorBlock
          error={requests.error}
          onRetry={() => void requests.refetch()}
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
          <Table minWidth={1560} size="compact">
            <TableHead>
              <TableRow interactive={false}>
                <TableHeaderCell>{review.columns.id}</TableHeaderCell>
                <TableHeaderCell>{review.columns.applicant}</TableHeaderCell>
                <TableHeaderCell>{review.columns.kind}</TableHeaderCell>
                <TableHeaderCell>{review.columns.amount}</TableHeaderCell>
                <TableHeaderCell>{review.columns.tax}</TableHeaderCell>
                <TableHeaderCell>{review.columns.face}</TableHeaderCell>
                <TableHeaderCell>{review.columns.invoiceInfo}</TableHeaderCell>
                <TableHeaderCell>{review.columns.note}</TableHeaderCell>
                <TableHeaderCell>{review.columns.status}</TableHeaderCell>
                <TableHeaderCell>{review.columns.invoiceNo}</TableHeaderCell>
                <TableHeaderCell>{review.columns.createdAt}</TableHeaderCell>
                <TableHeaderCell className="text-right">
                  {review.columns.actions}
                </TableHeaderCell>
              </TableRow>
            </TableHead>
            <TableBody>
              {items.map((request) => {
                const meta = invoiceStatusMeta(request.status)
                const applicant = applicantLabel(request)
                const pending = request.status === 'pending'
                return (
                  <TableRow key={request.id} interactive={false}>
                    <TableCell className="whitespace-nowrap tabular-nums text-meta text-ink-3">
                      #{request.id}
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
                      <div className="whitespace-nowrap text-meta text-ink">
                        {request.kind_name}
                      </div>
                      <div className="mt-0.5 whitespace-nowrap text-caption text-ink-3">
                        {review.kindMeta(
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
                      <p className="mt-0.5 max-w-[200px] break-all text-caption leading-5 text-ink-3">
                        {review.taxNoValue(request.tax_no.trim() || empty)}
                      </p>
                      <p className="max-w-[200px] break-all text-caption leading-5 text-ink-3">
                        {review.emailValue(request.email.trim() || empty)}
                      </p>
                    </TableCell>
                    <TableCell>
                      {request.note.trim() ? (
                        <p className="max-w-[200px] whitespace-pre-wrap break-words text-meta leading-5 text-ink-2">
                          {request.note}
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
                    <TableCell>{reviewOutcome(request)}</TableCell>
                    <TableCell className="whitespace-nowrap text-meta tabular-nums text-ink-3">
                      {formatDateTime(request.created_at)}
                    </TableCell>
                    <TableCell className="text-right">
                      {pending ? (
                        <div className="flex justify-end gap-2">
                          <Button
                            size="sm"
                            aria-label={review.issueLabel(request.id)}
                            onClick={() => setIssueTarget(request)}
                          >
                            {review.issue}
                          </Button>
                          <Button
                            variant="danger"
                            size="sm"
                            aria-label={review.rejectLabel(request.id)}
                            onClick={() => setRejectTarget(request)}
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
          {total > ADMIN_INVOICE_PAGE_SIZE ? (
            <Pagination
              showSummary
              page={pageNo}
              pageSize={ADMIN_INVOICE_PAGE_SIZE}
              total={total}
              onPageChange={setPageNo}
              ariaLabel={review.paginationAria}
              className="mt-4"
            />
          ) : null}
        </>
      )}

      {issueTarget ? (
        <InvoiceIssueDialog
          key={issueTarget.id}
          target={issueTarget}
          onClose={() => setIssueTarget(null)}
        />
      ) : null}
      {rejectTarget ? (
        <InvoiceRejectDialog
          key={rejectTarget.id}
          target={rejectTarget}
          onClose={() => setRejectTarget(null)}
        />
      ) : null}
    </Section>
  )
}
