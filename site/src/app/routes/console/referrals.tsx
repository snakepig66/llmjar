import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { createFileRoute } from '@tanstack/react-router'
import { useState } from 'react'

import { copy } from '@/copy'
import {
  ErrorBlock,
  Section,
  Skeleton,
  StatSkeleton,
  TableSkeleton,
} from '@/features/console/components/DataState'
import { microToYuanInput, parseYuanToMicro } from '@/features/console/format'
import {
  affBonusQuery,
  affCodeQuery,
  affInviteesQuery,
  microToQuota,
  quotaToMicro,
  transferAffQuota,
  type AffInvitee,
  type AffRebateSummary,
} from '@/features/console/referrals-api'
import { ApiError } from '@/lib/api'
import { writeClipboard } from '@/lib/clipboard'
import { formatYuan } from '@/lib/money'
import { formatDateTime } from '@/lib/time'
import {
  Button,
  Empty,
  Input,
  PageHeader,
  Pagination,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeaderCell,
  TableRow,
  Tag,
  useToast,
} from '@/ui'

export const Route = createFileRoute('/console/referrals')({
  component: ReferralsPage,
})

const page = copy.pages.consoleReferrals
const PAGE_SIZE = 10

function inviteeStatusView(item: AffInvitee): { label: string; tone: 'success' | 'neutral' } {
  if (item.status === 'enabled') {
    return { label: page.invitees.status.enabled, tone: 'success' }
  }
  if (item.status === 'disabled') {
    return { label: page.invitees.status.disabled, tone: 'neutral' }
  }
  return { label: page.invitees.status.unknown, tone: 'neutral' }
}

function inviteeTopupLabel(item: AffInvitee): string {
  if (item.topup_status === 'topped_up') {
    return `${page.invitees.topup.toppedUp} · ${page.invitees.topup.count(item.topup_count)}`
  }
  return page.invitees.topup.noTopup
}

function rebateRateView(summary: AffRebateSummary): { value: string; hint: string } {
  if (summary.rebate_percent <= 0) {
    return { value: page.stats.rateOff, hint: page.stats.rateOffHint }
  }
  if (!summary.rebate_enabled) {
    return {
      value: `${summary.rebate_percent}%`,
      hint: page.stats.ratePendingHint(summary.rebate_percent),
    }
  }
  return {
    value: `${summary.rebate_percent}%`,
    hint: page.stats.rateHint(summary.rebate_percent),
  }
}

function StatCard({ label, value, hint }: { label: string; value: string; hint: string }) {
  return (
    <div className="glass p-5">
      <div className="text-meta text-ink-3">{label}</div>
      <div className="mt-1.5 text-h2 font-semibold tabular-nums text-ink">{value}</div>
      <div className="mt-1 text-meta leading-5 text-ink-3">{hint}</div>
    </div>
  )
}

function ReferralsPage() {
  const toast = useToast()
  const queryClient = useQueryClient()
  const [inviteePage, setInviteePage] = useState(1)
  const [bonusPage, setBonusPage] = useState(1)
  const [amountInput, setAmountInput] = useState('')

  const affCode = useQuery(affCodeQuery())
  const invitees = useQuery(affInviteesQuery(inviteePage, PAGE_SIZE))
  const bonus = useQuery(affBonusQuery(bonusPage, PAGE_SIZE))
  const summary = bonus.data?.summary ?? null

  const quotaPerUnit =
    summary?.quota_per_unit || invitees.data?.quota_per_unit || 1_000_000
  const pendingMicro = summary ? quotaToMicro(summary.pending_quota, quotaPerUnit) : 0
  const inviteLink = affCode.data ? `${window.location.origin}/register?aff=${affCode.data}` : ''

  const transfer = useMutation({
    mutationFn: (quota: number) => transferAffQuota(quota),
    onSuccess: async () => {
      toast.show({ title: page.transfer.success, tone: 'success' })
      setAmountInput('')
      await queryClient.invalidateQueries({ queryKey: ['console', 'aff'] })
    },
    onError: (error) => {
      toast.show({
        title: page.transfer.failed,
        description: error instanceof ApiError ? error.message : undefined,
        tone: 'error',
      })
    },
  })

  function submitTransfer() {
    const micro = parseYuanToMicro(amountInput)
    if (micro === null || micro <= 0) {
      toast.show({ title: page.transfer.invalidAmount, tone: 'error' })
      return
    }
    if (micro < 1_000_000) {
      toast.show({ title: page.transfer.minimum, tone: 'error' })
      return
    }
    if (micro > pendingMicro) {
      toast.show({ title: page.transfer.exceeds, tone: 'error' })
      return
    }
    transfer.mutate(microToQuota(micro, quotaPerUnit))
  }

  async function copyLink() {
    if (!inviteLink) return
    const ok = await writeClipboard(inviteLink)
    toast.show({
      title: ok ? page.copied : copy.common.copyFailed,
      tone: ok ? 'success' : 'error',
    })
  }

  const inviteeRows = invitees.data?.items ?? []
  const inviteeTotal = invitees.data?.total ?? 0
  const rebateRows = bonus.data?.items ?? []
  const rebateTotal = bonus.data?.total ?? 0
  const inviteeQuotaPerUnit = invitees.data?.quota_per_unit || quotaPerUnit
  const rateView = summary ? rebateRateView(summary) : null

  return (
    <div className="space-y-4">
      <PageHeader title={page.title} lead={page.lead} />

      <section className="glass p-6">
        <h2 className="text-title font-semibold text-ink">{page.linkTitle}</h2>
        <p className="mt-1 text-meta text-ink-3">{page.linkHint}</p>
        {affCode.isPending ? (
          <div className="mt-4" aria-busy="true" role="status">
            <Skeleton className="h-12 w-full" />
            <span className="sr-only">{page.linkLoading}</span>
          </div>
        ) : affCode.isError ? (
          <ErrorBlock
            error={affCode.error}
            onRetry={() => void affCode.refetch()}
            className="mt-4"
          />
        ) : (
          <div className="mt-4 flex flex-col gap-2 sm:flex-row">
            <Input readOnly mono value={inviteLink} onFocus={(e) => e.target.select()} />
            <Button
              variant="secondary"
              className="shrink-0"
              onClick={() => void copyLink()}
              disabled={!inviteLink}
            >
              {page.copy}
            </Button>
          </div>
        )}
      </section>

      {bonus.isPending ? (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-5" aria-busy="true">
          {Array.from({ length: 5 }, (_, index) => (
            <div key={index} className="glass p-5">
              <StatSkeleton />
            </div>
          ))}
        </div>
      ) : bonus.isError ? (
        <ErrorBlock error={bonus.error} onRetry={() => void bonus.refetch()} />
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-5">
          <StatCard
            label={page.stats.rate}
            value={rateView?.value ?? page.stats.rateOff}
            hint={rateView?.hint ?? page.stats.rateOffHint}
          />
          <StatCard
            label={page.stats.pending}
            value={formatYuan(pendingMicro, 2)}
            hint={page.stats.pendingHint}
          />
          <StatCard
            label={page.stats.total}
            value={formatYuan(
              summary ? quotaToMicro(summary.total_rebate_quota, quotaPerUnit) : 0,
              2,
            )}
            hint={page.stats.totalHint}
          />
          <StatCard
            label={page.stats.topup}
            value={formatYuan(
              summary ? quotaToMicro(summary.total_topup_quota, quotaPerUnit) : 0,
              2,
            )}
            hint={page.stats.topupHint}
          />
          <StatCard
            label={page.stats.count}
            value={String(summary?.invitee_count ?? 0)}
            hint={page.stats.countHint}
          />
        </div>
      )}

      <section className="glass p-6">
        <h2 className="text-title font-semibold text-ink">{page.transfer.title}</h2>
        {bonus.isPending ? (
          <div className="mt-4" aria-busy="true">
            <Skeleton className="h-10 w-full" />
          </div>
        ) : bonus.isError ? (
          <p className="mt-3 text-meta text-ink-3">{page.transfer.unavailable}</p>
        ) : pendingMicro > 0 ? (
          <div className="mt-4 flex flex-col gap-2 sm:flex-row">
            <div className="flex flex-1 items-center gap-2">
              <Input
                inputMode="decimal"
                placeholder={page.transfer.amountPlaceholder}
                aria-label={page.transfer.amount}
                value={amountInput}
                onChange={(e) => setAmountInput(e.target.value)}
              />
              <Button
                variant="ghost"
                size="sm"
                className="shrink-0"
                onClick={() => setAmountInput(microToYuanInput(pendingMicro))}
              >
                {page.transfer.all}
              </Button>
            </div>
            <Button
              className="shrink-0"
              loading={transfer.isPending}
              disabled={!amountInput.trim()}
              onClick={submitTransfer}
            >
              {transfer.isPending ? page.transfer.submitting : page.transfer.submit}
            </Button>
          </div>
        ) : (
          <p className="mt-3 text-meta text-ink-3">{page.transfer.empty}</p>
        )}
      </section>

      <Section
        title={page.invitees.title}
        hint={page.invitees.lead}
        action={
          <span className="text-meta tabular-nums text-ink-3">
            {page.stats.count} {summary?.invitee_count ?? 0}
          </span>
        }
      >
        {invitees.isPending ? (
          <TableSkeleton rows={4} columns={5} />
        ) : invitees.isError ? (
          <ErrorBlock error={invitees.error} onRetry={() => void invitees.refetch()} />
        ) : inviteeRows.length === 0 ? (
          <Empty
            title={page.invitees.empty.title}
            reason={page.invitees.empty.reason}
            next={page.invitees.empty.next}
          />
        ) : (
          <>
            <Table minWidth={720}>
              <TableHead>
                <TableRow interactive={false}>
                  <TableHeaderCell>{page.invitees.columns.user}</TableHeaderCell>
                  <TableHeaderCell>{page.invitees.columns.registeredAt}</TableHeaderCell>
                  <TableHeaderCell>{page.invitees.columns.status}</TableHeaderCell>
                  <TableHeaderCell>{page.invitees.columns.topup}</TableHeaderCell>
                  <TableHeaderCell numeric>{page.invitees.columns.totalTopup}</TableHeaderCell>
                </TableRow>
              </TableHead>
              <TableBody>
                {inviteeRows.map((item, index) => {
                  const status = inviteeStatusView(item)
                  return (
                    <TableRow key={`${item.alias}-${item.registered_at}-${index}`}>
                      <TableCell className="font-medium text-ink">{item.alias}</TableCell>
                      <TableCell className="whitespace-nowrap tabular-nums text-meta text-ink-3">
                        {formatDateTime(item.registered_at)}
                      </TableCell>
                      <TableCell>
                        <Tag tone={status.tone} dot>
                          {status.label}
                        </Tag>
                      </TableCell>
                      <TableCell className="text-meta text-ink-2">
                        {inviteeTopupLabel(item)}
                      </TableCell>
                      <TableCell numeric className="tabular-nums">
                        {formatYuan(
                          quotaToMicro(item.total_topup_quota, inviteeQuotaPerUnit),
                        )}
                      </TableCell>
                    </TableRow>
                  )
                })}
              </TableBody>
            </Table>
            {inviteeTotal > PAGE_SIZE ? (
              <Pagination
                className="mt-4 border-t border-line pt-4"
                page={inviteePage}
                pageSize={PAGE_SIZE}
                total={inviteeTotal}
                onPageChange={setInviteePage}
                showSummary
                ariaLabel={page.invitees.paginationAria}
              />
            ) : null}
          </>
        )}
      </Section>

      <Section title={page.records.title} hint={page.records.lead}>
        {bonus.isPending ? (
          <TableSkeleton rows={4} columns={5} />
        ) : bonus.isError ? (
          <ErrorBlock error={bonus.error} onRetry={() => void bonus.refetch()} />
        ) : rebateRows.length === 0 ? (
          <Empty
            title={page.records.empty.title}
            reason={page.records.empty.reason}
            next={page.records.empty.next}
          />
        ) : (
          <>
            <Table minWidth={640}>
              <TableHead>
                <TableRow interactive={false}>
                  <TableHeaderCell>{page.records.columns.time}</TableHeaderCell>
                  <TableHeaderCell>{page.records.columns.user}</TableHeaderCell>
                  <TableHeaderCell numeric>{page.records.columns.base}</TableHeaderCell>
                  <TableHeaderCell numeric>{page.records.columns.percent}</TableHeaderCell>
                  <TableHeaderCell numeric>{page.records.columns.rebate}</TableHeaderCell>
                </TableRow>
              </TableHead>
              <TableBody>
                {rebateRows.map((record) => (
                  <TableRow key={record.id}>
                    <TableCell className="whitespace-nowrap tabular-nums text-meta text-ink-3">
                      {formatDateTime(record.created_at)}
                    </TableCell>
                    <TableCell className="font-medium text-ink">
                      {record.invitee_alias}
                    </TableCell>
                    <TableCell numeric className="tabular-nums">
                      {formatYuan(quotaToMicro(record.base_quota, quotaPerUnit))}
                    </TableCell>
                    <TableCell numeric className="tabular-nums text-ink-2">
                      {record.percent}%
                    </TableCell>
                    <TableCell numeric className="tabular-nums font-medium text-brand-ink">
                      {formatYuan(quotaToMicro(record.rebate_quota, quotaPerUnit))}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
            {rebateTotal > PAGE_SIZE ? (
              <Pagination
                className="mt-4 border-t border-line pt-4"
                page={bonusPage}
                pageSize={PAGE_SIZE}
                total={rebateTotal}
                onPageChange={setBonusPage}
                showSummary
                ariaLabel={page.records.paginationAria}
              />
            ) : null}
          </>
        )}
      </Section>

      <section className="glass p-6">
        <h2 className="text-title font-semibold text-ink">{page.rulesTitle}</h2>
        <ul className="mt-3 list-disc space-y-2 pl-5 text-meta leading-6 text-ink-2">
          {page.rules.map((rule) => (
            <li key={rule}>{rule}</li>
          ))}
        </ul>
      </section>
    </div>
  )
}
