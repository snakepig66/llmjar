import { useMemo, useState } from 'react'

import { copy } from '@/copy'
import { formatYuan } from '@/lib/money'
import {
  Button,
  Dialog,
  Input,
  StatusDot,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeaderCell,
  TableRow,
  Tag,
} from '@/ui'

import type { SquareModel } from './api'
import { estimateCostMicro, parseUsageField } from './estimate'
import { formatContext } from './format'
import { latencyDisplay, throughputDisplay } from './ModelCardParts'
import { vendorLabel, type VendorLookup } from './vendors'

/** How many models one comparison can hold. */
export const COMPARE_MAX = 3

const CAPABILITY_LABELS: Record<string, string> = {
  text: '文本',
  tools: '工具',
  cache: '缓存',
  vision: '视觉',
  image: '图像',
  embedding: '向量',
  reasoning: '推理',
  search: '搜索',
}

export interface ModelCompareDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  models: SquareModel[]
  vendorMeta?: VendorLookup
}

/**
 * Side-by-side comparison of up to `COMPARE_MAX` models, plus a cost
 * estimator: the reader types a daily request count and average tokens, and
 * every column shows what that usage would cost on that model.
 */
export function ModelCompareDialog({
  open,
  onOpenChange,
  models,
  vendorMeta,
}: ModelCompareDialogProps) {
  const t = copy.pages.models.compare
  const [requests, setRequests] = useState('1000')
  const [inputTokens, setInputTokens] = useState('2000')
  const [outputTokens, setOutputTokens] = useState('800')

  const usage = useMemo(
    () => ({
      requestsPerDay: parseUsageField(requests),
      inputTokens: parseUsageField(inputTokens),
      outputTokens: parseUsageField(outputTokens),
    }),
    [requests, inputTokens, outputTokens],
  )

  const costs = useMemo(
    () =>
      models.map((model) => {
        const prices = model.prices.flat
        const daily = estimateCostMicro(prices, { ...usage, days: 1 })
        const monthly = estimateCostMicro(prices, { ...usage, days: 30 })
        return { daily, monthly }
      }),
    [models, usage],
  )

  const cheapestMonthly = useMemo(() => {
    let lowest: bigint | null = null
    for (const cost of costs) {
      if (cost.monthly !== null && (lowest === null || cost.monthly < lowest)) lowest = cost.monthly
    }
    return lowest
  }, [costs])

  const rows: { label: string; cells: React.ReactNode[] }[] = [
    {
      label: t.rows.vendor,
      cells: models.map((model) => vendorLabel(model.origin_vendor || model.vendor, vendorMeta)),
    },
    {
      label: t.rows.input,
      cells: models.map((model) => priceText(model.prices.flat?.input_micro_per_mtok)),
    },
    {
      label: t.rows.output,
      cells: models.map((model) => priceText(model.prices.flat?.output_micro_per_mtok)),
    },
    {
      label: t.rows.cacheRead,
      cells: models.map((model) => priceText(model.prices.flat?.cache_read_micro_per_mtok)),
    },
    {
      label: t.rows.daily,
      cells: costs.map((cost) => (cost.daily === null ? t.noSample : formatYuan(cost.daily, 2))),
    },
    {
      label: t.rows.monthly,
      cells: costs.map((cost) =>
        cost.monthly === null ? (
          t.noSample
        ) : (
          <span className="inline-flex items-center gap-1.5">
            <span className="font-semibold text-ink">{formatYuan(cost.monthly, 2)}</span>
            {cheapestMonthly !== null && cost.monthly === cheapestMonthly && models.length > 1 ? (
              <Tag tone="success">{t.cheapest}</Tag>
            ) : null}
          </span>
        ),
      ),
    },
    {
      label: t.rows.success,
      cells: models.map((model) =>
        model.metrics && model.metrics.success_rate_24h_milli >= 0
          ? `${(model.metrics.success_rate_24h_milli / 10).toFixed(1)}%`
          : t.noSample,
      ),
    },
    {
      label: t.rows.latency,
      cells: models.map((model) => latencyDisplay(model.metrics?.latency_ms) ?? t.noSample),
    },
    {
      label: t.rows.tps,
      cells: models.map((model) => throughputDisplay(model.metrics?.tps_permille) ?? t.noSample),
    },
    {
      label: t.rows.channels,
      cells: models.map((model) => model.channel_count),
    },
    {
      label: t.rows.listings,
      cells: models.map((model) => model.listing_count),
    },
    {
      label: t.rows.context,
      cells: models.map((model) => formatContext(model.context_length ?? 0) || t.noSample),
    },
    {
      label: t.rows.capabilities,
      cells: models.map((model) =>
        model.capabilities && model.capabilities.length > 0 ? (
          <span className="flex flex-wrap gap-1">
            {model.capabilities.map((cap) => (
              <Tag key={cap}>{CAPABILITY_LABELS[cap] ?? cap}</Tag>
            ))}
          </span>
        ) : (
          t.noSample
        ),
      ),
    },
    {
      label: t.rows.status,
      cells: models.map((model) => <StatusDot level={model.metrics?.status ?? 'unknown'} showLabel />),
    },
  ]

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={t.title}
      description={t.lead}
      className="max-w-4xl"
      footer={
        <Button variant="secondary" size="sm" onClick={() => onOpenChange(false)}>
          {copy.actions.close}
        </Button>
      }
    >
      <div className="glass-inset mb-5 p-4">
        <h3 className="text-meta font-medium text-ink">{t.estimate.title}</h3>
        <div className="mt-3 grid gap-3 sm:grid-cols-3">
          <label className="block">
            <span className="mb-1.5 block text-caption text-ink-3">{t.estimate.requests}</span>
            <Input
              inputMode="numeric"
              value={requests}
              onChange={(event) => setRequests(event.target.value)}
              className="h-10 tabular-nums"
            />
          </label>
          <label className="block">
            <span className="mb-1.5 block text-caption text-ink-3">{t.estimate.inputTokens}</span>
            <Input
              inputMode="numeric"
              value={inputTokens}
              onChange={(event) => setInputTokens(event.target.value)}
              className="h-10 tabular-nums"
            />
          </label>
          <label className="block">
            <span className="mb-1.5 block text-caption text-ink-3">{t.estimate.outputTokens}</span>
            <Input
              inputMode="numeric"
              value={outputTokens}
              onChange={(event) => setOutputTokens(event.target.value)}
              className="h-10 tabular-nums"
            />
          </label>
        </div>
        <p className="mt-2 text-caption text-ink-3">{t.estimate.note}</p>
      </div>

      <Table minWidth={Math.max(560, 200 * models.length)} size="compact">
        <TableHead>
          <TableRow interactive={false}>
            <TableHeaderCell className="w-32" />
            {models.map((model) => (
              <TableHeaderCell key={model.model}>
                <span className="block truncate font-medium text-ink" title={model.model}>
                  {model.model}
                </span>
              </TableHeaderCell>
            ))}
          </TableRow>
        </TableHead>
        <TableBody>
          {rows.map((row) => (
            <TableRow key={row.label} interactive={false}>
              <TableCell className="whitespace-nowrap text-ink-3">{row.label}</TableCell>
              {row.cells.map((cell, index) => (
                <TableCell key={models[index]?.model ?? index} className="tabular-nums text-ink-2">
                  {cell}
                </TableCell>
              ))}
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </Dialog>
  )
}

function priceText(value: number | string | undefined): string {
  if (value === undefined) return copy.pages.models.compare.noSample
  const formatted = formatYuan(value)
  return formatted === '—' ? copy.pages.models.compare.noSample : formatted
}
