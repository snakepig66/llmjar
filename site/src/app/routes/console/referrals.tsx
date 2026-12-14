import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { createFileRoute } from '@tanstack/react-router'
import { useState } from 'react'

import { copy } from '@/copy'
import {
  affCodeQuery,
  referralStatsQuery,
  transferAffQuota,
} from '@/features/console/referrals-api'
import { microToYuanInput, parseYuanToMicro } from '@/features/console/format'
import { ApiError } from '@/lib/api'
import { writeClipboard } from '@/lib/clipboard'
import { formatYuan } from '@/lib/money'
import { Button, Input, PageHeader, useToast } from '@/ui'

export const Route = createFileRoute('/console/referrals')({
  component: ReferralsPage,
})

function ReferralsPage() {
  const page = copy.pages.consoleReferrals
  const toast = useToast()
  const queryClient = useQueryClient()
  const stats = useQuery(referralStatsQuery())
  const affCode = useQuery(affCodeQuery())

  const inviteLink = affCode.data ? `${window.location.origin}/register?aff=${affCode.data}` : ''
  const pendingMicro = stats.data?.aff_quota ?? 0

  const [amountInput, setAmountInput] = useState('')
  const transfer = useMutation({
    mutationFn: (quotaMicro: number) => transferAffQuota(quotaMicro),
    onSuccess: async () => {
      toast.show({ title: page.transfer.success, tone: 'success' })
      setAmountInput('')
      await queryClient.invalidateQueries({ queryKey: referralStatsQuery().queryKey })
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
    if (micro > pendingMicro) {
      toast.show({ title: page.transfer.exceeds, tone: 'error' })
      return
    }
    transfer.mutate(micro)
  }

  async function copyLink() {
    if (!inviteLink) return
    const ok = await writeClipboard(inviteLink)
    toast.show({
      title: ok ? page.copied : copy.common.copyFailed,
      tone: ok ? 'success' : 'error',
    })
  }

  return (
    <div className="space-y-4">
      <PageHeader title={page.title} lead={page.lead} />

      <section className="glass p-6">
        <h2 className="text-title font-semibold text-ink">{page.linkTitle}</h2>
        <p className="mt-1 text-meta text-ink-3">{page.linkHint}</p>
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
      </section>

      <section className="grid gap-4 sm:grid-cols-3">
        <div className="glass p-5">
          <div className="text-meta text-ink-3">{page.stats.count}</div>
          <div className="mt-1.5 text-h2 font-semibold tabular-nums text-ink">
            {stats.data?.aff_count ?? 0}
          </div>
          <div className="mt-1 text-meta leading-5 text-ink-3">{page.stats.countHint}</div>
        </div>
        <div className="glass p-5">
          <div className="text-meta text-ink-3">{page.stats.pending}</div>
          <div className="mt-1.5 text-h2 font-semibold tabular-nums text-ink">
            {formatYuan(pendingMicro, 2)}
          </div>
          <div className="mt-1 text-meta leading-5 text-ink-3">{page.stats.pendingHint}</div>
        </div>
        <div className="glass p-5">
          <div className="text-meta text-ink-3">{page.stats.total}</div>
          <div className="mt-1.5 text-h2 font-semibold tabular-nums text-ink">
            {formatYuan(stats.data?.aff_history_quota ?? 0, 2)}
          </div>
          <div className="mt-1 text-meta leading-5 text-ink-3">{page.stats.totalHint}</div>
        </div>
      </section>

      <section className="glass p-6">
        <h2 className="text-title font-semibold text-ink">{page.transfer.title}</h2>
        {pendingMicro > 0 ? (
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
