/**
 * 运营后台 · IP 直连申请审核（GET /api/admin/direct-ip/applications）。
 *
 * 按状态筛选、分页展示全部申请及申请人用户名；待审核记录可通过（可选覆盖
 * 节点）或拒绝（可选原因）。页面明确提示审批仅记录结果、不会调用外部防火墙
 * 或自动下发配置。审批成功后由弹窗失效全部 IP 直连查询并刷新列表。
 */

import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'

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
  ADMIN_DIRECT_IP_PAGE_SIZE,
  adminDirectIPApplicationsQuery,
  adminDirectIPConfigQuery,
} from './direct-ip-api'
import { DirectIPApproveDialog } from './DirectIPApproveDialog'
import { DirectIPRejectDialog } from './DirectIPRejectDialog'
import { directIPKindLabel, directIPStatusMeta } from '@/features/direct-ip/labels'
import {
  DIRECT_IP_STATUSES,
  type DirectIPAdminApplication,
  type DirectIPStatus,
} from '@/features/direct-ip/types'

const review = copy.pages.adminDirectIp.review
const shared = copy.pages.directIpCommon

type StatusFilter = DirectIPStatus | 'all'

const filters: readonly FilterTabOption<StatusFilter>[] = [
  { value: 'all', label: shared.all },
  ...DIRECT_IP_STATUSES.map((status) => ({
    value: status,
    label: shared.statuses[status],
  })),
]

function applicantLabel(application: DirectIPAdminApplication): {
  name: string
  hint: string
} {
  const username = application.username.trim()
  if (username) {
    return { name: username, hint: `#${application.user_id}` }
  }
  return { name: shared.applicantFallback(application.user_id), hint: '' }
}

export function DirectIPReviewSection() {
  const [status, setStatus] = useState<StatusFilter>('all')
  const [pageNo, setPageNo] = useState(1)
  const [approveTarget, setApproveTarget] = useState<DirectIPAdminApplication | null>(null)
  const [rejectTarget, setRejectTarget] = useState<DirectIPAdminApplication | null>(null)

  const configQuery = useQuery(adminDirectIPConfigQuery())
  const applications = useQuery(
    adminDirectIPApplicationsQuery(status, pageNo, ADMIN_DIRECT_IP_PAGE_SIZE),
  )
  const nodeOptions = configQuery.data?.node_options ?? []
  // 节点选项未加载或加载失败时不能安全地判断审批覆盖节点，先禁用通过；
  // 拒绝不需要节点配置。
  const approveDisabled = configQuery.isPending || configQuery.isError

  function changeStatus(next: StatusFilter) {
    setStatus(next)
    setPageNo(1)
  }

  const items = applications.data?.items ?? []
  const total = applications.data?.total ?? 0
  const filtered = status !== 'all'

  return (
    <Section title={review.section} hint={review.hint}>
      <Notice tone="neutral" title={review.firewallNoticeTitle} className="mb-4">
        <p>{review.firewallNotice}</p>
      </Notice>
      {configQuery.isError ? (
        <Notice tone="warning" title={review.configUnavailable} className="mb-4" />
      ) : null}

      <FilterTabs
        options={filters}
        value={status}
        onChange={changeStatus}
        ariaLabel={review.filterAria}
      />

      {applications.isPending ? (
        <TableSkeleton rows={6} columns={6} />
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
          <Table minWidth={1320} size="compact">
            <TableHead>
              <TableRow interactive={false}>
                <TableHeaderCell>{review.columns.id}</TableHeaderCell>
                <TableHeaderCell>{review.columns.applicant}</TableHeaderCell>
                <TableHeaderCell>{review.columns.kind}</TableHeaderCell>
                <TableHeaderCell>{review.columns.address}</TableHeaderCell>
                <TableHeaderCell>{review.columns.node}</TableHeaderCell>
                <TableHeaderCell>{review.columns.note}</TableHeaderCell>
                <TableHeaderCell>{review.columns.status}</TableHeaderCell>
                <TableHeaderCell>{review.columns.review}</TableHeaderCell>
                <TableHeaderCell>{review.columns.createdAt}</TableHeaderCell>
                <TableHeaderCell className="text-right">
                  {review.columns.actions}
                </TableHeaderCell>
              </TableRow>
            </TableHead>
            <TableBody>
              {items.map((application) => {
                const meta = directIPStatusMeta(application.status)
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
                      <Tag>{directIPKindLabel(application.kind)}</Tag>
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
                        <p className="max-w-[200px] whitespace-pre-wrap break-words text-meta leading-5 text-ink-2">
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
                      {application.reject_reason.trim() || application.reviewed_at > 0 ? (
                        <div className="max-w-[220px] space-y-0.5">
                          {application.reject_reason.trim() ? (
                            <p className="whitespace-pre-wrap break-words text-meta leading-5 text-danger/90">
                              {application.reject_reason}
                            </p>
                          ) : null}
                          {application.reviewed_at > 0 ? (
                            <p className="tabular-nums text-meta leading-5 text-ink-3">
                              {formatDateTime(application.reviewed_at)}
                              {application.reviewed_by > 0
                                ? ` · ${shared.reviewer(application.reviewed_by)}`
                                : ''}
                            </p>
                          ) : null}
                        </div>
                      ) : (
                        <span className="text-meta text-ink-3">{copy.common.none}</span>
                      )}
                    </TableCell>
                    <TableCell className="whitespace-nowrap text-meta tabular-nums text-ink-3">
                      {formatDateTime(application.created_at)}
                    </TableCell>
                    <TableCell className="text-right">
                      {pending ? (
                        <div className="flex justify-end gap-2">
                          <Button
                            size="sm"
                            disabled={approveDisabled}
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
                        <span className="text-meta text-ink-3">{copy.common.none}</span>
                      )}
                    </TableCell>
                  </TableRow>
                )
              })}
            </TableBody>
          </Table>
          {total > ADMIN_DIRECT_IP_PAGE_SIZE ? (
            <Pagination
              showSummary
              page={pageNo}
              pageSize={ADMIN_DIRECT_IP_PAGE_SIZE}
              total={total}
              onPageChange={setPageNo}
              ariaLabel={review.paginationAria}
              className="mt-4"
            />
          ) : null}
        </>
      )}

      {approveTarget ? (
        <DirectIPApproveDialog
          key={approveTarget.id}
          target={approveTarget}
          nodeOptions={nodeOptions}
          onClose={() => setApproveTarget(null)}
        />
      ) : null}
      {rejectTarget ? (
        <DirectIPRejectDialog
          key={rejectTarget.id}
          target={rejectTarget}
          onClose={() => setRejectTarget(null)}
        />
      ) : null}
    </Section>
  )
}
