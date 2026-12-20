/**
 * 成长与权益 · 每周免费模型窗口。
 *
 * 数据来自 GET /api/user/free-window，开启走 POST /api/user/free-window/start。
 * 窗口是连续的时间区间（默认 5 小时）：开启后窗口内运营配置的模型不扣额度，
 * 到期自动结束，每周（北京时间 ISO 周）只能开启一次、不累计、不结转。页面只
 * 展示后端给出的 eligible / can_start / active / remaining_seconds，不在前端
 * 重新推导资格与时长；模型市场上由卖家供给的模型不参与窗口，这一点在文案中
 * 明确说明，避免用户误以为市场模型免费。
 */

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'

import { copy } from '@/copy'
import { formatDateTime } from '@/lib/time'
import {
  ErrorBlock,
  Section,
  TableSkeleton,
} from '@/features/console/components/DataState'
import { Button, Empty, Input, Notice, Tag, useToast } from '@/ui'
import { formatCount } from '@/features/console/format'

import { freeWindowQuery, renewFreeWindow, startFreeWindow } from '../api'
import { growthErrorMessage } from '../errors'

const page = copy.pages.consoleGrowth
const windowCopy = page.freeWindow

/** 把剩余秒数拆成小时与分钟；不足一分钟按一分钟展示。 */
function remainingText(seconds: number): string {
  const totalMinutes = Math.max(1, Math.ceil(seconds / 60))
  const hours = Math.floor(totalMinutes / 60)
  const minutes = totalMinutes % 60
  if (hours > 0 && minutes > 0) {
    return `${windowCopy.durationHours(hours)} ${windowCopy.durationMinutes(minutes)}`
  }
  if (hours > 0) return windowCopy.durationHours(hours)
  return windowCopy.durationMinutes(minutes)
}

export function GrowthFreeWindowSection() {
  const toast = useToast()
  const queryClient = useQueryClient()
  const windowQuery = useQuery(freeWindowQuery())
  const state = windowQuery.data
  const [renewHours, setRenewHours] = useState('1')
  const [renewError, setRenewError] = useState<string | null>(null)

  const renew = useMutation({
    mutationFn: renewFreeWindow,
    onSuccess: (result) => {
      queryClient.setQueryData(freeWindowQuery().queryKey, result.state)
      toast.show({ title: windowCopy.renewed, tone: 'success' })
      void queryClient.invalidateQueries({ queryKey: freeWindowQuery().queryKey })
    },
    onError: (error) => {
      toast.show({ title: growthErrorMessage(error), tone: 'error' })
    },
  })

  const start = useMutation({
    mutationFn: startFreeWindow,
    onSuccess: (next) => {
      queryClient.setQueryData(freeWindowQuery().queryKey, next)
      toast.show({ title: windowCopy.started, tone: 'success' })
      void queryClient.invalidateQueries({ queryKey: freeWindowQuery().queryKey })
    },
    onError: (error) => {
      toast.show({ title: growthErrorMessage(error), tone: 'error' })
    },
  })

  let body
  if (windowQuery.isPending) {
    body = <TableSkeleton rows={2} columns={2} />
  } else if (windowQuery.isError) {
    body = (
      <ErrorBlock
        error={windowQuery.error}
        message={growthErrorMessage(windowQuery.error)}
        onRetry={() => void windowQuery.refetch()}
      />
    )
  } else if (!state || !state.enabled) {
    body = (
      <Empty
        title={windowCopy.disabledTitle}
        reason={windowCopy.disabledReason}
        next={windowCopy.disabledNext}
      />
    )
  } else {
    let statusBlock
    if (state.active) {
      statusBlock = (
        <Notice tone="brand" title={windowCopy.activeTitle}>
          <p>{windowCopy.activeReason(remainingText(state.remaining_seconds))}</p>
          <p className="mt-1 tabular-nums text-ink-3">
            {windowCopy.startedAt(formatDateTime(state.starts_at))}
          </p>
          <p className="tabular-nums text-ink-3">
            {windowCopy.expiresAt(formatDateTime(state.expires_at))}
          </p>
          <p className="mt-1">{windowCopy.activeNext}</p>
          {state.can_renew ? (
            <form
              className="mt-3 flex flex-wrap items-end gap-3"
              noValidate
              onSubmit={(event) => {
                event.preventDefault()
                const parsed = Number(renewHours.trim())
                if (!Number.isInteger(parsed) || parsed < 1 || parsed > state.renew_max_hours) {
                  setRenewError(windowCopy.renewHint('', state.renew_max_hours))
                  return
                }
                setRenewError(null)
                renew.mutate(parsed)
              }}
            >
              <div>
                <label className="mb-1 block text-meta font-medium text-ink" htmlFor="free-window-renew-hours">
                  {windowCopy.renewHours}
                </label>
                <Input
                  id="free-window-renew-hours"
                  mono
                  inputMode="numeric"
                  className="w-24"
                  value={renewHours}
                  onChange={(event) => {
                    setRenewHours(event.target.value)
                    setRenewError(null)
                  }}
                />
              </div>
              <Button disabled={renew.isPending} type="submit" size="sm">
                {renew.isPending ? windowCopy.renewing : windowCopy.renew}
              </Button>
              <p className="text-caption tabular-nums text-ink-3">
                {windowCopy.renewTitle}：{windowCopy.renewCost(`${formatCount(state.renew_price_sc_per_hour * Math.max(1, Number(renewHours) || 1))} SC`)}
              </p>
            </form>
          ) : null}
          <p className="mt-2 text-caption leading-5 text-ink-3">
            {state.renew_price_sc_per_hour > 0
              ? windowCopy.renewHint(`${formatCount(state.renew_price_sc_per_hour)} SC`, state.renew_max_hours)
              : windowCopy.renewFull}
          </p>
          {renewError ? (
            <p className="mt-1 text-meta text-danger" role="alert">
              {renewError}
            </p>
          ) : null}
        </Notice>
      )
    } else if (state.can_start) {
      statusBlock = (
        <Notice tone="brand" title={windowCopy.idleTitle}>
          <p>
            {windowCopy.idleReason(state.hours, state.models.length)}
          </p>
          <p className="mt-1">{windowCopy.idleNext}</p>
          <div className="mt-3 flex flex-wrap items-center gap-3">
            <Button
              disabled={start.isPending}
              onClick={() => start.mutate()}
              type="button"
            >
              {start.isPending ? windowCopy.starting : windowCopy.start}
            </Button>
            {state.week_key ? (
              <span className="text-caption tabular-nums text-ink-3">
                {windowCopy.week(state.week_key)}
              </span>
            ) : null}
          </div>
        </Notice>
      )
    } else if (!state.eligible) {
      statusBlock = (
        <Notice tone="warning" title={windowCopy.lockedTitle}>
          <p>{windowCopy.lockedReason(state.min_tier_level)}</p>
          <p className="mt-1">{windowCopy.lockedNext}</p>
        </Notice>
      )
    } else {
      statusBlock = (
        <Notice tone="neutral" title={windowCopy.usedTitle}>
          <p>{windowCopy.usedReason}</p>
          <p className="mt-1">{windowCopy.usedNext}</p>
        </Notice>
      )
    }

    body = (
      <div className="space-y-4">
        {statusBlock}
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <p className="text-body font-medium text-ink">{windowCopy.modelsTitle}</p>
            <Tag tone="neutral">
              {windowCopy.durationHours(state.hours)}
            </Tag>
            {state.min_tier_level > 0 ? (
              <Tag tone="neutral">{windowCopy.minTier(state.min_tier_level)}</Tag>
            ) : null}
          </div>
          <p className="mt-1 text-meta leading-5 text-ink-2">{windowCopy.modelsHint}</p>
          {state.models.length === 0 ? (
            <p className="mt-2 text-meta text-ink-3">{windowCopy.modelsEmpty}</p>
          ) : (
            <ul className="mt-2 flex flex-wrap gap-2">
              {state.models.map((model) => (
                <li key={model}>
                  <Tag tone="brand">{model}</Tag>
                </li>
              ))}
            </ul>
          )}
        </div>
        <p className="text-caption leading-5 text-ink-3">{windowCopy.notice}</p>
      </div>
    )
  }

  return (
    <Section title={windowCopy.title} hint={windowCopy.hint}>
      {body}
    </Section>
  )
}
