import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Link, createFileRoute, useNavigate, useSearch } from '@tanstack/react-router'
import { useState } from 'react'

import { copy } from '@/copy'
import { ApiError } from '@/lib/api'
import { formatYuan } from '@/lib/money'
import { formatDateTime } from '@/lib/time'
import {
  Button,
  Empty,
  Input,
  PageHeader,
  Stat,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeaderCell,
  TableRow,
  Tag,
  buttonClasses,
  useToast,
} from '@/ui'

import {
  redeemCode,
  fetchWalletTransactionsCsv,
  walletFlowQuery,
  walletQuery,
  walletTransactionsExportUrl,
} from '@/features/console/api'
import type { WalletFlowKind, WalletFlowRow } from '@/features/console/api'
import { sellerBalanceQuery } from '@/features/seller/api'
import {
  ErrorBlock,
  Section,
  Skeleton,
  StatSkeleton,
} from '@/features/console/components/DataState'
import { RechargePanel } from '@/features/console/components/RechargePanel'
import { SubscriptionSection } from '@/features/console/components/SubscriptionSection'
import { SubscriptionReturnWatcher } from '@/features/console/components/SubscriptionReturnWatcher'
import { TopupReturnWatcher } from '@/features/console/components/TopupReturnWatcher'
import { Notice } from '@/features/console/components/form'
import { redeemCodeSchema } from '@/features/console/schemas'
import { walletKindLabel, walletStatusMeta } from '@/features/console/wallet-labels'
import type { TagTone } from '@/ui'

// Kept exported from this route for callers that imported the poll timings
// from the page module before the watcher was extracted.
export {
  TOPUP_CONFIRM_POLL_INTERVAL_MS,
  TOPUP_CONFIRM_POLL_MAX_ATTEMPTS,
} from '@/features/console/components/TopupReturnWatcher'

const PAGE_SIZE = 20

export const Route = createFileRoute('/console/wallet')({
  validateSearch: (search: Record<string, unknown>): { page?: number; topup?: string } => {
    const parsed = Number(search.page)
    return {
      page: Number.isInteger(parsed) && parsed > 0 ? parsed : 1,
      topup: typeof search.topup === 'string' && search.topup ? search.topup : undefined,
    }
  },
  component: WalletPage,
})

const page = copy.pages.consoleWallet

/** Unified wallet stream copy (owned by consoleWallet.transactions). */
const tx = page.transactions

type WalletTab = WalletFlowKind

const WALLET_TABS: WalletTab[] = [
  'all',
  'usage',
  'topup',
  'earning',
  'withdrawal',
  'refund',
]

/** Type-column label; earning/withdrawal are not in the legacy label helper. */
function flowKindLabel(kind: WalletFlowRow['kind']): string {
  if (kind === 'earning') return tx.tabs.earning
  if (kind === 'withdrawal') return tx.tabs.withdrawal
  return walletKindLabel(kind)
}

/** Status label + tone for every flow kind, including seller payouts. */
function flowStatusMeta(
  kind: WalletFlowRow['kind'],
  status: string,
  createdAt?: string | number | Date,
): {
  label: string
  tone: TagTone
} {
  if (kind === 'earning') {
    const labels = tx.statuses.earning as Record<string, string>
    return {
      label: labels[status] ?? labels.unknown,
      tone: ledgerTone(status),
    }
  }
  if (kind === 'withdrawal') {
    const labels = tx.statuses.withdrawal as Record<string, string>
    const tone: TagTone =
      status === 'paid'
        ? 'brand'
        : status === 'rejected'
          ? 'danger'
          : status === 'pending' || status === 'approved'
            ? 'neutral'
            : 'neutral'
    return { label: labels[status] ?? labels.unknown, tone }
  }
  if (kind === 'topup') {
    return walletStatusMeta('topup', status, createdAt)
  }
  return { label: ledgerLabel(status), tone: ledgerTone(status) }
}

function ledgerLabel(status: string): string {
  const labels = page.ledger.status as Record<string, string>
  return labels[status] ?? labels.unknown
}

function ledgerTone(status: string): TagTone {
  if (status === 'available') return 'brand'
  if (status === 'pending') return 'neutral'
  if (status === 'reversed') return 'danger'
  return 'neutral'
}

/** Description column for every flow kind. */
function flowDescription(entry: WalletFlowRow): string {
  switch (entry.kind) {
    case 'topup':
      return entry.money !== undefined && entry.money !== null
        ? `${tx.descriptions.topup} · 实付 ¥${Number(entry.money).toFixed(2)}`
        : tx.descriptions.topup
    case 'refund':
      return tx.descriptions.refund
    case 'usage':
      return tx.descriptions.usage
    case 'earning':
      return tx.descriptions.earning
    case 'withdrawal':
      return tx.descriptions.withdrawal
    default:
      return tx.descriptions.unknown
  }
}

/** Read the validated page/topup search values. */
function useWalletSearch(): { page: number; topup?: string } {
  const search = useSearch({ strict: false }) as Record<string, unknown>
  const parsed = Number(search.page)
  return {
    page: Number.isInteger(parsed) && parsed > 0 ? parsed : 1,
    topup:
      typeof search.topup === 'string' && search.topup ? search.topup : undefined,
  }
}

export function WalletPage() {
  const { page: currentPage, topup } = useWalletSearch()
  const navigate = useNavigate()
  const toast = useToast()
  const [kind, setKind] = useState<WalletTab>('all')
  const [exporting, setExporting] = useState(false)
  const wallet = useQuery(walletQuery())
  const transactions = useQuery(walletFlowQuery(currentPage, kind))
  const sellerBalance = useQuery({ ...sellerBalanceQuery(), retry: false })

  const total = transactions.data?.total ?? 0
  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE))

  function goTo(next: number) {
    void navigate({
      to: '/console/wallet',
      search: { page: Math.min(Math.max(1, next), totalPages) },
    })
  }

  async function exportCsv() {
    setExporting(true)
    try {
      const blob = await fetchWalletTransactionsCsv(kind)
      saveCsvBlob(blob, `wallet-${kind}.csv`)
    } catch {
      toast.show({ title: tx.exportFailed, tone: 'error' })
    } finally {
      setExporting(false)
    }
  }

  function selectKind(next: WalletTab) {
    setKind(next)
    // A filtered stream has a different length; start over at page 1.
    if (currentPage !== 1) {
      void navigate({ to: '/console/wallet', search: { page: 1 } })
    }
  }

  return (
    <>
      <PageHeader title={page.title} lead={page.lead} />

      <TopupReturnWatcher topup={topup} />
      <SubscriptionReturnWatcher topup={topup} />

      <Notice tone="warning" title={page.warningTitle} className="mt-5">
        {page.warning}
      </Notice>

      {wallet.isPending ? (
        <div className="mt-6 grid grid-cols-2 gap-4 glass p-6 sm:grid-cols-3">
          <StatSkeleton />
          <StatSkeleton />
          <StatSkeleton />
        </div>
      ) : wallet.isError ? (
        <ErrorBlock
          className="mt-6"
          error={wallet.error}
          onRetry={() => void wallet.refetch()}
        />
      ) : (
        <div className="mt-6 grid gap-6 card p-6 sm:grid-cols-3 sm:divide-x sm:divide-line">
          <div className="min-w-0 sm:pr-6">
            <div className="text-meta text-ink-3">{page.balance}</div>
            <div className="mt-1 break-all text-h1 font-semibold leading-tight tracking-tight tabular-nums text-brand-ink">
              {formatYuan(wallet.data.balance_micro, 2)}
            </div>
            <div className="mt-1.5 text-meta leading-5 text-ink-3">{page.balanceHint}</div>
          </div>
          <Stat
            label={page.monthSpend}
            value={formatYuan(wallet.data.month_spend_micro, 2)}
            className="sm:px-6"
          />
          <div className="min-w-0 pt-4 sm:pt-0 sm:pl-6">
            <div className="flex items-center justify-between">
              <div className="text-meta text-ink-3">渠道收益</div>
              <Link
                to="/console/earnings/payouts"
                className="text-meta text-brand hover:underline font-medium"
              >
                提现 →
              </Link>
            </div>
            <div className="mt-1 break-all text-h1 font-semibold leading-tight tracking-tight tabular-nums text-ink">
              {sellerBalance.data ? formatYuan(sellerBalance.data.available_micro, 2) : '¥0.00'}
            </div>
            <div className="mt-1.5 text-meta leading-5 text-ink-3">
              {sellerBalance.data
                ? `待结算: ${formatYuan(sellerBalance.data.pending_micro, 2)} · 累计已提: ${formatYuan(sellerBalance.data.paid_micro, 2)}`
                : '分享渠道赚取收益'}
            </div>
          </div>
        </div>
      )}

      <div className="mt-6 grid gap-4 lg:grid-cols-2">
        <RechargePanel />
        <RedeemPanel />
      </div>

      <SubscriptionSection />

      <Section className="mt-9" title={tx.title} hint={tx.hint}>
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <div
            role="tablist"
            aria-label={tx.title}
            className="inline-flex flex-wrap glass-inset p-1"
          >
            {WALLET_TABS.map((tab) => (
              <button
                key={tab}
                type="button"
                role="tab"
                aria-selected={kind === tab}
                onClick={() => selectKind(tab)}
                className={
                  kind === tab
                    ? 'rounded-md bg-surface/90 px-3 py-1.5 text-meta font-medium text-brand-ink shadow-2xs dark:bg-slate-800 dark:text-white'
                    : 'rounded-md px-3 py-1.5 text-meta text-ink-2 transition-colors hover:text-ink'
                }
              >
                {tx.tabs[tab]}
              </button>
            ))}
          </div>
          <a
            href={walletTransactionsExportUrl(kind)}
            download={`wallet-${kind}.csv`}
            className={buttonClasses('secondary', 'sm')}
            title={tx.exportHint}
            aria-busy={exporting}
            onClick={(event) => {
              // This console authenticates with the Authorization header, so
              // the download must go through fetch instead of navigation.
              event.preventDefault()
              if (!exporting) void exportCsv()
            }}
          >
            {exporting ? tx.exporting : tx.export}
          </a>
        </div>

        {transactions.isPending ? (
          <div className="space-y-2">
            <Skeleton className="h-5 w-full" />
            <Skeleton className="h-5 w-full" />
            <Skeleton className="h-5 w-4/5" />
          </div>
        ) : transactions.isError ? (
          <ErrorBlock
            error={transactions.error}
            onRetry={() => void transactions.refetch()}
          />
        ) : transactions.data.items.length === 0 ? (
          <Empty
            title={tx.emptyTitle}
            reason={kind === 'topup' ? tx.emptyTopupReason : tx.emptyReason}
          />
        ) : (
          <>
            <Table minWidth={860}>
              <TableHead>
                <TableRow interactive={false}>
                  <TableHeaderCell>{tx.columns.time}</TableHeaderCell>
                  <TableHeaderCell>{tx.columns.type}</TableHeaderCell>
                  <TableHeaderCell>{tx.columns.description}</TableHeaderCell>
                  <TableHeaderCell numeric>{tx.columns.amount}</TableHeaderCell>
                  <TableHeaderCell>{tx.columns.status}</TableHeaderCell>
                  <TableHeaderCell>{tx.columns.reference}</TableHeaderCell>
                </TableRow>
              </TableHead>
              <TableBody>
                {transactions.data.items.map((entry) => {
                  const status = flowStatusMeta(entry.kind, entry.status, entry.created_at)
                  const description = flowDescription(entry)
                  return (
                    <TableRow key={entry.id}>
                      <TableCell className="whitespace-nowrap tabular-nums text-meta text-ink-3">
                        {formatDateTime(entry.created_at)}
                      </TableCell>
                      <TableCell>{flowKindLabel(entry.kind)}</TableCell>
                      <TableCell
                        className="max-w-[240px] truncate text-meta text-ink-3"
                        title={description}
                      >
                        {description}
                      </TableCell>
                      <TableCell
                        numeric
                        className={
                          entry.kind === 'refund' ||
                          entry.kind === 'topup' ||
                          entry.kind === 'earning'
                            ? 'text-brand-ink'
                            : undefined
                        }
                      >
                        {formatYuan(entry.amount_micro)}
                      </TableCell>
                      <TableCell>
                        <Tag tone={status.tone}>{status.label}</Tag>
                      </TableCell>
                      <TableCell
                        className="max-w-[220px] truncate font-mono text-caption text-ink-2"
                        title={entry.reference}
                      >
                        {entry.reference || copy.pages.consoleShared.none}
                      </TableCell>
                    </TableRow>
                  )
                })}
              </TableBody>
            </Table>

            <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-line pt-3">
              <span className="tabular-nums text-meta text-ink-3">
                {copy.pages.consoleRecords.pagination.summary(currentPage, totalPages)}
              </span>
              <div className="flex items-center gap-2">
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={currentPage <= 1}
                  onClick={() => goTo(currentPage - 1)}
                >
                  {page.pagination.previous}
                </Button>
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={currentPage >= totalPages}
                  onClick={() => goTo(currentPage + 1)}
                >
                  {page.pagination.next}
                </Button>
              </div>
            </div>
          </>
        )}
      </Section>
    </>
  )
}

/** Trigger a client-side download of the exported CSV blob. */
function saveCsvBlob(blob: Blob, filename: string) {
  if (typeof URL.createObjectURL !== 'function') return
  const objectUrl = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = objectUrl
  anchor.download = filename
  document.body.appendChild(anchor)
  anchor.click()
  anchor.remove()
  URL.revokeObjectURL(objectUrl)
}

function RedeemPanel() {
  const toast = useToast()
  const queryClient = useQueryClient()
  const [code, setCode] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)

  async function submit() {
    setError(null)
    const parsed = redeemCodeSchema.safeParse(code)
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message ?? page.redeem.required)
      return
    }
    setSubmitting(true)
    try {
      const quota = await redeemCode(parsed.data)
      toast.show({
        title: page.redeem.success(formatYuan(quota)),
        tone: 'success',
      })
      setCode('')
      await queryClient.invalidateQueries({ queryKey: ['console', 'wallet'] })
      await queryClient.invalidateQueries({ queryKey: ['console', 'wallet-transactions'] })
    } catch (redeemError) {
      setError(
        redeemError instanceof ApiError ? redeemError.message : copy.pages.consoleShared.errorHint,
      )
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <section className="glass p-6">
      <h2 className="text-title font-semibold tracking-tight text-ink">{page.redeem.title}</h2>
      <p className="mt-2 text-meta leading-6 text-ink-3">{page.redeem.hint}</p>
      <form
        className="mt-4 flex flex-col gap-2 sm:flex-row sm:items-start"
        onSubmit={(event) => {
          event.preventDefault()
          void submit()
        }}
        noValidate
      >
        <div className="min-w-0 flex-1">
          <label htmlFor="redeem-code" className="mb-2 block text-body font-medium text-ink">
            {page.redeem.label}
          </label>
          <Input
            id="redeem-code"
            autoComplete="off"
            placeholder={page.redeem.placeholder}
            value={code}
            invalid={Boolean(error)}
            onChange={(event) => setCode(event.target.value)}
          />
        </div>
        <Button type="submit" className="sm:mt-[30px]" loading={submitting}>
          {submitting ? page.redeem.redeeming : page.redeem.action}
        </Button>
      </form>
      {error ? (
        <p role="alert" className="mt-2 text-meta text-danger">
          {error}
        </p>
      ) : null}
    </section>
  )
}
