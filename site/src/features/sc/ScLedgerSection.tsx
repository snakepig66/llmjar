/**
 * 买家控制台 · SC 流水。
 *
 * GET /api/user/sc/ledger?page=&page_size=，按时间倒序；展示变动（正负着色）、
 * 原因中文映射、关联、备注与时间。
 */

import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'

import { copy } from '@/copy'
import { formatDateTime } from '@/lib/time'
import {
  Empty,
  Pagination,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeaderCell,
  TableRow,
} from '@/ui'
import {
  ErrorBlock,
  Section,
  TableSkeleton,
} from '@/features/console/components/DataState'

import { scLedgerQuery } from './api'
import { scErrorMessage } from './errors'
import {
  SC_LEDGER_PAGE_SIZE,
  formatSCDelta,
  scReasonLabel,
} from './sc'

const page = copy.pages.consoleScShop
const ledgerCopy = page.ledger

export function ScLedgerSection() {
  const [pageNo, setPageNo] = useState(1)
  const ledgerQuery = useQuery(scLedgerQuery(pageNo, SC_LEDGER_PAGE_SIZE))
  const items = ledgerQuery.data?.items ?? []
  const total = ledgerQuery.data?.total ?? 0

  let body
  if (ledgerQuery.isPending) {
    body = <TableSkeleton rows={5} columns={5} />
  } else if (ledgerQuery.isError) {
    body = (
      <ErrorBlock
        error={ledgerQuery.error}
        message={scErrorMessage(ledgerQuery.error)}
        onRetry={() => void ledgerQuery.refetch()}
      />
    )
  } else if (items.length === 0) {
    body = (
      <Empty
        title={ledgerCopy.emptyTitle}
        reason={ledgerCopy.emptyReason}
        next={ledgerCopy.emptyNext}
      />
    )
  } else {
    body = (
      <>
        <p className="mb-3 text-meta tabular-nums text-ink-3">
          {ledgerCopy.count(total)}
        </p>
        <Table minWidth={900} size="compact">
          <TableHead>
            <TableRow interactive={false}>
              <TableHeaderCell>{ledgerCopy.columns.time}</TableHeaderCell>
              <TableHeaderCell numeric>{ledgerCopy.columns.delta}</TableHeaderCell>
              <TableHeaderCell>{ledgerCopy.columns.reason}</TableHeaderCell>
              <TableHeaderCell>{ledgerCopy.columns.ref}</TableHeaderCell>
              <TableHeaderCell>{ledgerCopy.columns.note}</TableHeaderCell>
            </TableRow>
          </TableHead>
          <TableBody>
            {items.map((entry) => (
              <TableRow key={entry.id} interactive={false}>
                <TableCell className="whitespace-nowrap text-meta tabular-nums text-ink-3">
                  {formatDateTime(entry.created_at)}
                </TableCell>
                <TableCell
                  numeric
                  className={
                    entry.delta > 0
                      ? 'whitespace-nowrap font-medium text-ok-ink'
                      : 'whitespace-nowrap font-medium text-danger'
                  }
                >
                  {formatSCDelta(entry.delta)}
                </TableCell>
                <TableCell className="whitespace-nowrap text-meta text-ink-2">
                  {scReasonLabel(entry.reason)}
                </TableCell>
                <TableCell className="max-w-[200px]">
                  <span
                    title={entry.ref}
                    className="block truncate font-mono text-caption text-ink-3"
                  >
                    {entry.ref || ledgerCopy.noNote}
                  </span>
                </TableCell>
                <TableCell>
                  {entry.note.trim() ? (
                    <p className="max-w-[320px] whitespace-pre-wrap break-words text-meta leading-5 text-ink-2">
                      {entry.note}
                    </p>
                  ) : (
                    <span className="text-meta text-ink-3">{ledgerCopy.noNote}</span>
                  )}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
        {total > SC_LEDGER_PAGE_SIZE ? (
          <Pagination
            showSummary
            page={pageNo}
            pageSize={SC_LEDGER_PAGE_SIZE}
            total={total}
            onPageChange={setPageNo}
            ariaLabel={page.pagination.ledger}
            className="mt-4"
          />
        ) : null}
      </>
    )
  }

  return (
    <Section title={page.sections.ledger} hint={page.sections.ledgerHint}>
      {body}
    </Section>
  )
}
