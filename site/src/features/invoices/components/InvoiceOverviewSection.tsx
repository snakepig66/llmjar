/**
 * 买家控制台 · 发票额度与门槛。
 *
 * 展示可开票额度、累计充值、已占用金额与最低开票金额；未开启、未配置类型、
 * 无可用额度或额度低于门槛时明确提示并禁用提交（表单在下一个区块）。有额度
 * 不足类问题时给出钱包充值入口。金额展示复用 formatCents（基于 lib/money）。
 */

import { Link } from '@tanstack/react-router'

import { copy } from '@/copy'
import { Stat, Tag } from '@/ui'
import { Section } from '@/features/console/components/DataState'
import { Notice } from '@/features/console/components/form'

import { formatCents, formatTaxRatePercent } from '../money'
import type { InvoiceSummary } from '../types'
import { invoiceApplyBlock } from '../validation'

const page = copy.pages.consoleInvoices
const overview = page.overview

export function InvoiceOverviewSection(props: { summary: InvoiceSummary }) {
  const summary = props.summary
  const config = summary.config
  const block = invoiceApplyBlock(summary)
  const thresholdText =
    config.min_amount_cents === 0n
      ? overview.thresholdNone
      : formatCents(config.min_amount_cents)
  const availableText = formatCents(summary.available_cents)
  const minText = formatCents(config.min_amount_cents)

  return (
    <Section title={overview.title} hint={overview.hint}>
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <section className="glass-inset p-4">
          <Stat
            label={overview.available}
            value={availableText}
            hint={overview.availableHint}
          />
        </section>
        <section className="glass-inset p-4">
          <Stat
            label={overview.total}
            value={formatCents(summary.total_topup_cents)}
            hint={overview.totalHint}
          />
        </section>
        <section className="glass-inset p-4">
          <Stat
            label={overview.used}
            value={formatCents(summary.used_cents)}
            hint={overview.usedHint}
          />
        </section>
        <section className="glass-inset p-4">
          <Stat
            label={overview.threshold}
            value={thresholdText}
            hint={overview.thresholdHint}
          />
        </section>
      </div>

      <div className="mt-4 flex flex-wrap items-center gap-2">
        <span className="text-meta text-ink-3">{overview.kindsLabel}</span>
        {config.kinds.length > 0 ? (
          config.kinds.map((kind) => (
            <Tag key={kind.code}>
              {overview.kindMeta(kind.name, formatTaxRatePercent(kind.tax_rate_bps))}
            </Tag>
          ))
        ) : (
          <span className="text-meta text-ink-3">{overview.kindsEmpty}</span>
        )}
      </div>

      {block === 'disabled' ? (
        <Notice tone="warning" title={overview.notEnabledTitle} className="mt-4">
          <p>{overview.notEnabledReason}</p>
        </Notice>
      ) : null}
      {block === 'noKinds' ? (
        <Notice tone="warning" title={overview.noKindsTitle} className="mt-4">
          <p>{overview.noKindsReason}</p>
        </Notice>
      ) : null}
      {block === 'noQuota' || block === 'belowMin' ? (
        <Notice
          tone="warning"
          title={block === 'noQuota' ? overview.noQuotaTitle : overview.belowMinTitle}
          className="mt-4"
        >
          <p>
            {block === 'noQuota'
              ? overview.noQuotaReason
              : overview.belowMinReason(availableText, minText)}
          </p>
          <p className="mt-1">{overview.walletHint}</p>
          <p className="mt-2">
            <Link
              to="/console/wallet"
              className="font-medium text-brand underline-offset-4 hover:underline"
            >
              {overview.walletAction}
            </Link>
          </p>
        </Notice>
      ) : null}

      <p className="mt-4 text-meta leading-5 text-ink-3">{overview.processNotice}</p>
    </Section>
  )
}
