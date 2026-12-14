import { useQuery } from '@tanstack/react-query'
import { Link, createFileRoute } from '@tanstack/react-router'
import { Suspense, lazy, type ReactNode } from 'react'

import { copy } from '@/copy'
import { formatYuan } from '@/lib/money'
import { formatDateTime } from '@/lib/time'
import {
  Empty,
  ModelName,
  PageHeader,
  SellerId,
  Stat,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeaderCell,
  TableRow,
  buttonClasses,
} from '@/ui'

import {
  consoleKeysQuery,
  usageRecordsQuery,
  usageStatsQuery,
  walletQuery,
} from '@/features/console/api'
import {
  ErrorBlock,
  Section,
  Skeleton,
  StatSkeleton,
  TableSkeleton,
} from '@/features/console/components/DataState'
import { Notice } from '@/features/console/components/form'
import { formatCount } from '@/features/console/format'
import { meQuery } from '@/features/seller/api'
import { isSellerActive } from '@/features/seller/status'
import { soonestExpiringKey } from '@/features/console/key-expiry'
import { toUsageRow } from '@/features/console/records'

const UsageChart = lazy(async () => {
  const module = await import('@/features/console/components/UsageChart')
  return { default: module.UsageChart }
})

export const Route = createFileRoute('/console/')({
  component: ConsoleOverviewPage,
})

const page = copy.pages.console

function ConsoleOverviewPage() {
  const wallet = useQuery(walletQuery())
  const stats = useQuery(usageStatsQuery(7))
  const recent = useQuery(usageRecordsQuery(1, 10))
  const keys = useQuery(consoleKeysQuery())
  const me = useQuery(meQuery())
  const requestsTotal = stats.data?.items.reduce((sum, item) => sum + item.requests, 0) ?? 0
  const expiring = keys.data ? soonestExpiringKey(keys.data) : null
  const sellerActive = me.data ? isSellerActive(me.data.seller) : false

  return (
    <>
      <PageHeader
        title={page.title}
        lead={page.lead}
        actions={
          <Link to="/console/keys" search={{ create: 1 }} className={buttonClasses('primary', 'sm')}>
            {copy.pages.consoleKeys.create}
          </Link>
        }
      />

      {expiring ? (
        <Notice className="mt-6" tone="warning" title={copy.pages.consoleKeys.expirySoon.title}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span>
              {copy.pages.consoleKeys.expirySoon.body(
                expiring.token.name || copy.pages.consoleShared.none,
                formatDateTime(expiring.token.expired_time),
              )}
            </span>
            <Link
              to="/console/keys/$id"
              params={{ id: String(expiring.token.id) }}
              className="shrink-0 font-medium underline underline-offset-2"
            >
              {copy.pages.consoleKeys.expirySoon.action}
            </Link>
          </div>
        </Notice>
      ) : null}

      {wallet.isError ? (
        <ErrorBlock
          className="mt-6"
          error={wallet.error}
          onRetry={() => void wallet.refetch()}
        />
      ) : (
        <div className="mt-6 grid grid-cols-1 gap-4 lg:grid-cols-12">
          {wallet.isPending ? (
            <>
              <div className="lg:col-span-5">
                <StatCard>
                  <StatSkeleton />
                </StatCard>
              </div>
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:col-span-7">
                <StatCard>
                  <StatSkeleton />
                </StatCard>
                <StatCard>
                  <StatSkeleton />
                </StatCard>
              </div>
            </>
          ) : (
            <>
              <div className="balance-card-metallic flex flex-col justify-between rounded-2xl p-6 lg:col-span-5">
                <div className="relative z-10 flex items-start justify-between gap-3">
                  <div>
                    <div className="text-meta font-medium text-white/75">{page.stats.balance}</div>
                    <div className="mt-2 text-[34px] font-semibold leading-tight tracking-tight tabular-nums text-white">
                      {formatYuan(wallet.data.balance_micro, 2)}
                    </div>
                  </div>
                  <Link
                    to="/console/wallet"
                    className="inline-flex h-8 shrink-0 items-center rounded-full border border-white/25 bg-surface/15 px-3.5 text-meta font-medium text-white backdrop-blur-sm transition-colors hover:bg-surface/25"
                  >
                    {copy.pages.consoleWallet.recharge.title}
                  </Link>
                </div>
                <div className="relative z-10 mt-6 flex items-center justify-between gap-3 border-t border-white/15 pt-3.5 text-caption text-white/70">
                  <span className="truncate">{page.stats.balanceHint}</span>
                  <Link
                    to="/console/keys"
                    className="shrink-0 font-medium text-white hover:underline"
                  >
                    {copy.pages.console.nav.keys} →
                  </Link>
                </div>
              </div>

              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:col-span-7">
                <StatCard>
                  <Stat
                    label={page.stats.spendThisMonth}
                    value={formatYuan(wallet.data.month_spend_micro, 2)}
                    hint={page.stats.spendHint}
                  />
                </StatCard>
                <StatCard>
                  <Stat
                    label={page.stats.requests7d}
                    value={stats.data ? formatCount(requestsTotal) : copy.common.none}
                    hint={page.stats.requests7dHint}
                  />
                </StatCard>
              </div>
            </>
          )}
        </div>
      )}

      {/* Balance and usage come first; sharing is a secondary action and
          should not push the account's own numbers below the fold on mobile. */}
      {!sellerActive ? (
        <section className="mt-6 flex flex-col gap-3 glass p-4 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between sm:gap-4 sm:p-6">
          <div className="min-w-0">
            <h2 className="text-body font-semibold tracking-tight text-ink sm:text-title">
              {page.shareCard.title}
            </h2>
            <p className="mt-1 max-w-2xl text-meta leading-5 text-ink-2 sm:text-body sm:leading-6">
              {page.shareCard.body}
            </p>
          </div>
          <Link
            to="/share"
            className={buttonClasses('secondary', 'sm', 'shrink-0 self-start sm:self-auto')}
          >
            {page.shareCard.action}
          </Link>
        </section>
      ) : null}

      <Section
        className="mt-8"
        title={page.chart.title}
        hint={page.chart.hint}
      >
        {stats.isPending ? (
          <Skeleton className="h-[220px] w-full" />
        ) : stats.isError ? (
          <ErrorBlock error={stats.error} onRetry={() => void stats.refetch()} />
        ) : stats.data.items.every((item) => item.requests === 0) ? (
          <Empty
            title={page.chart.emptyTitle}
            reason={page.chart.emptyReason}
            next={page.chart.emptyNext}
            action={
              <Link to="/console/keys" search={{ create: 1 }} className={buttonClasses('secondary', 'sm')}>
                {copy.pages.consoleKeys.create}
              </Link>
            }
          />
        ) : (
          <Suspense fallback={<Skeleton className="h-[220px] w-full" />}>
            <UsageChart items={stats.data.items} />
          </Suspense>
        )}
      </Section>

      <Section
        className="mt-9"
        title={page.recent.title}
        hint={page.recent.hint}
        action={
          <Link
            to="/console/records"
            search={{ preset: '7d', page: 1, page_size: 20 }}
            className="text-meta text-brand-ink hover:underline"
          >
            {page.recent.viewAll}
          </Link>
        }
      >
        {recent.isPending ? (
          <TableSkeleton rows={5} columns={5} />
        ) : recent.isError ? (
          <ErrorBlock error={recent.error} onRetry={() => void recent.refetch()} />
        ) : recent.data.items.length === 0 ? (
          <Empty
            title={page.recent.emptyTitle}
            reason={page.recent.emptyReason}
            next={page.recent.emptyNext}
            action={
              <Link to="/console/keys" search={{ create: 1 }} className={buttonClasses('secondary', 'sm')}>
                {copy.pages.consoleKeys.create}
              </Link>
            }
          />
        ) : (
          <Table minWidth={820}>
            <TableHead>
              <TableRow interactive={false}>
                <TableHeaderCell>{page.recent.columns.time}</TableHeaderCell>
                <TableHeaderCell>{page.recent.columns.model}</TableHeaderCell>
                <TableHeaderCell>{page.recent.columns.seller}</TableHeaderCell>
                <TableHeaderCell numeric>{page.recent.columns.tokens}</TableHeaderCell>
                <TableHeaderCell numeric>{page.recent.columns.paid}</TableHeaderCell>
              </TableRow>
            </TableHead>
            <TableBody>
              {recent.data.items.map((record) => {
                const row = toUsageRow(record)
                return (
                  <TableRow key={row.requestId} interactive={false}>
                    <TableCell className="whitespace-nowrap tabular-nums text-meta text-ink-3">
                      {formatDateTime(row.createdAt)}
                    </TableCell>
                    <TableCell>
                      <span className="truncate font-medium text-ink"><ModelName model={row.model} size="sm" /></span>
                    </TableCell>
                    <TableCell>
                      <SellerId id={row.sellerId} />
                    </TableCell>
                    <TableCell numeric>
                      <div className="text-meta tabular-nums">
                        {copy.pages.consoleRecords.tokens.pair(
                          formatCount(row.inputTokens),
                          formatCount(row.outputTokens)
                        )}
                      </div>
                      {row.cacheReadTokens > 0 && (
                        <div className="flex items-center gap-1 text-meta tabular-nums text-ink-3">
                          <span>
                            {copy.pages.consoleRecords.tokens.cache(
                              formatCount(row.cacheReadTokens)
                            )}
                          </span>
                        </div>
                      )}
                    </TableCell>
                    <TableCell numeric>{formatYuan(row.totalDebitMicro, 4)}</TableCell>
                  </TableRow>
                )
              })}
            </TableBody>
          </Table>
        )}
      </Section>
    </>
  )
}

function StatCard({ children }: { children: ReactNode }) {
  return <div className="min-w-0 card p-5">{children}</div>
}
