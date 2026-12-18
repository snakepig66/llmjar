/**
 * 运营后台 · 查询用户订阅抽屉。
 *
 * 读取 GET /subscription/admin/users/:id/subscriptions，并支持绑定套餐、
 * 立即失效与删除订阅。绑定/失效/删除成功后刷新列表；后端若回报分组变化
 * （message_key + message_params.group），翻译后展示在抽屉顶部。
 */

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useMemo, useState, type FormEvent } from 'react'

import { copy } from '@/copy'
import { formatYuan } from '@/lib/money'
import { formatDateTime } from '@/lib/time'
import { subscriptionStatus, type UserSubscription } from '@/features/console/subscription'
import {
  Button,
  ConfirmDialog,
  Drawer,
  Empty,
  Notice,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeaderCell,
  TableRow,
  Tag,
  useToast,
} from '@/ui'

import {
  ErrorBlock,
  Field,
  Select,
  TableSkeleton,
  TextInput,
} from './components'
import { adminErrorMessage } from './errors'
import {
  adminUserSubscriptionsQuery,
  bindAdminUserSubscription,
  deleteAdminUserSubscription,
  invalidateAdminUserSubscription,
  type AdminSubscriptionPlan,
  type SubscriptionChangeResult,
} from './subscriptions-api'

const page = copy.pages.adminSubscriptions.userDrawer
const subscriptionCopy = copy.pages.adminSubscriptions
const errors = copy.pages.adminSubscriptions.errors

export interface SubscriptionUserDrawerProps {
  open: boolean
  plans: AdminSubscriptionPlan[]
  onClose: () => void
}

/** "User group will be upgraded to {{group}}" -> localized group notice. */
function changeNoticeText(result: SubscriptionChangeResult | null): string | null {
  if (!result?.messageKey) return null
  const group =
    typeof result.messageParams?.group === 'string' ? result.messageParams.group : ''
  if (result.messageKey === 'User group will be upgraded to {{group}}') {
    return page.groupUpgraded(group)
  }
  if (result.messageKey === 'User group will be reverted to {{group}}') {
    return page.groupReverted(group)
  }
  return null
}

function parseUserId(raw: string): number | null {
  const text = raw.trim()
  if (!/^\d+$/.test(text)) return null
  const value = Number(text)
  return Number.isSafeInteger(value) && value > 0 ? value : null
}

function sourceLabel(source: string | undefined): string {
  if (source === 'order') return page.sourceOrder
  if (source === 'admin') return page.sourceAdmin
  if (source === 'balance') return page.sourceBalance
  return page.sourceOther
}

export function SubscriptionUserDrawer(props: SubscriptionUserDrawerProps) {
  const toast = useToast()
  const queryClient = useQueryClient()
  const [input, setInput] = useState('')
  const [lookupId, setLookupId] = useState(0)
  const [lookupError, setLookupError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [bindPlanId, setBindPlanId] = useState('')
  const [invalidateTarget, setInvalidateTarget] = useState<UserSubscription | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<UserSubscription | null>(null)

  useEffect(() => {
    if (!props.open) return
    setInput('')
    setLookupId(0)
    setLookupError(null)
    setNotice(null)
    setBindPlanId('')
    setInvalidateTarget(null)
    setDeleteTarget(null)
  }, [props.open])

  const subs = useQuery(adminUserSubscriptionsQuery(lookupId))

  const enabledPlans = useMemo(
    () => props.plans.filter((plan) => plan.enabled !== false),
    [props.plans],
  )
  const effectivePlanId = enabledPlans.some((plan) => String(plan.id) === bindPlanId)
    ? bindPlanId
    : enabledPlans[0]
      ? String(enabledPlans[0].id)
      : ''

  function planTitle(planId: number): string {
    return (
      props.plans.find((plan) => plan.id === planId)?.title ||
      subscriptionCopy.planFallback(planId)
    )
  }

  function refresh() {
    return queryClient.invalidateQueries({
      queryKey: adminUserSubscriptionsQuery(lookupId).queryKey,
    })
  }

  function applyChangeResult(result: SubscriptionChangeResult | null) {
    const message = changeNoticeText(result)
    if (message) setNotice(message)
    return message
  }

  const bind = useMutation({
    mutationFn: (planId: number) => bindAdminUserSubscription(lookupId, planId),
    onSuccess: async (result) => {
      applyChangeResult(result)
      toast.show({ title: page.bindSuccess, tone: 'success' })
      await refresh()
    },
    onError: (error) => {
      toast.show({ title: adminErrorMessage(error), tone: 'error' })
    },
  })

  const invalidate = useMutation({
    mutationFn: (subscriptionId: number) => invalidateAdminUserSubscription(subscriptionId),
    onSuccess: async (result) => {
      setInvalidateTarget(null)
      applyChangeResult(result)
      toast.show({ title: page.invalidated, tone: 'success' })
      await refresh()
    },
    onError: (error) => {
      setInvalidateTarget(null)
      toast.show({ title: adminErrorMessage(error), tone: 'error' })
    },
  })

  const remove = useMutation({
    mutationFn: (subscriptionId: number) => deleteAdminUserSubscription(subscriptionId),
    onSuccess: async (result) => {
      setDeleteTarget(null)
      applyChangeResult(result)
      toast.show({ title: page.deleted, tone: 'success' })
      await refresh()
    },
    onError: (error) => {
      setDeleteTarget(null)
      toast.show({ title: adminErrorMessage(error), tone: 'error' })
    },
  })

  function handleLookup(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (lookupId > 0 && subs.isFetching) return
    const nextId = parseUserId(input)
    if (nextId === null) {
      setLookupError(errors.invalidUser)
      return
    }
    setLookupError(null)
    setNotice(null)
    if (nextId === lookupId) {
      void subs.refetch()
    } else {
      setLookupId(nextId)
    }
  }

  const subscriptions = (subs.data ?? []).map((record) => record.subscription)
  const busy = bind.isPending || invalidate.isPending || remove.isPending

  return (
    <>
      <Drawer
        open={props.open}
        onOpenChange={(next) => {
          if (!next && !busy) props.onClose()
        }}
        title={page.title}
        description={page.lead}
        width="xl"
      >
        <div className="space-y-5">
          <form onSubmit={handleLookup} noValidate className="flex flex-wrap items-start gap-3">
            <Field
              label={page.userId}
              htmlFor="subscription-user-id"
              error={lookupError}
              className="min-w-[220px] flex-1"
            >
              <TextInput
                id="subscription-user-id"
                inputMode="numeric"
                placeholder={page.userIdPlaceholder}
                value={input}
                invalid={Boolean(lookupError)}
                onChange={(event) => {
                  setInput(event.target.value)
                  setLookupError(null)
                }}
              />
            </Field>
            <Button
              type="submit"
              className="mt-[30px]"
              loading={lookupId > 0 && subs.isFetching}
            >
              {lookupId > 0 && subs.isFetching ? page.lookingUp : page.lookup}
            </Button>
          </form>
          <p className="text-meta leading-5 text-ink-3">{page.lookupHint}</p>

          {notice ? (
            <Notice tone="brand" title={notice} />
          ) : null}

          {lookupId <= 0 ? (
            <p className="text-body leading-6 text-ink-3">{page.beforeLookup}</p>
          ) : subs.isPending ? (
            <TableSkeleton rows={4} columns={6} />
          ) : subs.isError ? (
            <ErrorBlock error={subs.error} onRetry={() => void subs.refetch()} />
          ) : subscriptions.length === 0 ? (
            <Empty title={page.emptyTitle} reason={page.emptyReason} />
          ) : (
            <div>
              <div className="mb-2 text-meta font-medium text-ink">{page.listTitle}</div>
              <Table minWidth={720} size="compact">
                <TableHead>
                  <TableRow interactive={false}>
                    <TableHeaderCell>{page.columns.plan}</TableHeaderCell>
                    <TableHeaderCell>{page.columns.status}</TableHeaderCell>
                    <TableHeaderCell>{page.columns.quota}</TableHeaderCell>
                    <TableHeaderCell>{page.columns.used}</TableHeaderCell>
                    <TableHeaderCell>{page.columns.endTime}</TableHeaderCell>
                    <TableHeaderCell>{page.columns.source}</TableHeaderCell>
                    <TableHeaderCell>{page.columns.actions}</TableHeaderCell>
                  </TableRow>
                </TableHead>
                <TableBody>
                  {subscriptions.map((subscription) => {
                    const status = subscriptionStatus(subscription)
                    const totalRaw = Number(subscription.amount_total ?? 0)
                    const usedRaw = Number(subscription.amount_used ?? 0)
                    const title = planTitle(subscription.plan_id)
                    const active =
                      subscription.status === 'active' &&
                      Number(subscription.end_time ?? 0) * 1000 > Date.now()
                    return (
                      <TableRow key={subscription.id} interactive={false}>
                        <TableCell className="font-medium text-ink">{title}</TableCell>
                        <TableCell>
                          <Tag tone={status.tone} dot>
                            {status.label}
                          </Tag>
                        </TableCell>
                        <TableCell numeric className="text-meta text-ink-2">
                          {totalRaw > 0 ? formatYuan(Math.round(totalRaw)) : page.unlimitedQuota}
                        </TableCell>
                        <TableCell numeric className="text-meta text-ink-2">
                          {totalRaw > 0 ? formatYuan(Math.round(usedRaw)) : '—'}
                        </TableCell>
                        <TableCell className="whitespace-nowrap text-meta text-ink-3">
                          {subscription.end_time ? formatDateTime(subscription.end_time) : '—'}
                        </TableCell>
                        <TableCell className="text-meta text-ink-3">
                          {sourceLabel(subscription.source)}
                        </TableCell>
                        <TableCell>
                          <div className="flex items-center gap-1 whitespace-nowrap">
                            {active ? (
                              <Button
                                variant="secondary"
                                size="sm"
                                aria-label={page.invalidateLabel(title)}
                                onClick={() => setInvalidateTarget(subscription)}
                              >
                                {page.invalidate}
                              </Button>
                            ) : null}
                            <Button
                              variant="ghost"
                              size="sm"
                              className="text-danger hover:bg-danger/10"
                              aria-label={page.deleteLabel(title)}
                              onClick={() => setDeleteTarget(subscription)}
                            >
                              {page.delete}
                            </Button>
                          </div>
                        </TableCell>
                      </TableRow>
                    )
                  })}
                </TableBody>
              </Table>
            </div>
          )}

          {lookupId > 0 && subs.isSuccess ? (
            <div className="border-t border-line pt-4">
              <h4 className="text-meta font-semibold text-ink">{page.bindTitle}</h4>
              <div className="mt-3 flex flex-wrap items-start gap-3">
                <Field
                  label={page.bindPlan}
                  htmlFor="subscription-bind-plan"
                  className="min-w-[220px] flex-1"
                >
                  <Select
                    id="subscription-bind-plan"
                    value={effectivePlanId}
                    disabled={enabledPlans.length === 0}
                    onChange={(event) => setBindPlanId(event.target.value)}
                  >
                    {enabledPlans.length === 0 ? (
                      <option value="">{page.bindPlanEmpty}</option>
                    ) : (
                      enabledPlans.map((plan) => (
                        <option key={plan.id} value={plan.id}>
                          {plan.title || subscriptionCopy.planFallback(plan.id)}
                        </option>
                      ))
                    )}
                  </Select>
                </Field>
                <Button
                  className="mt-[30px]"
                  loading={bind.isPending}
                  disabled={!effectivePlanId}
                  onClick={() => {
                    if (effectivePlanId) bind.mutate(Number(effectivePlanId))
                  }}
                >
                  {bind.isPending ? page.binding : page.bind}
                </Button>
              </div>
              {enabledPlans.length === 0 ? (
                <p className="mt-2 text-meta text-ink-3">{page.bindPlanEmpty}</p>
              ) : null}
            </div>
          ) : null}
        </div>
      </Drawer>

      <ConfirmDialog
        open={invalidateTarget !== null}
        title={page.invalidateConfirmTitle}
        description={page.invalidateConfirmLead}
        confirmLabel={page.confirmInvalidate}
        loading={invalidate.isPending}
        onConfirm={() => {
          if (invalidateTarget) invalidate.mutate(invalidateTarget.id)
        }}
        onClose={() => {
          if (!invalidate.isPending) setInvalidateTarget(null)
        }}
      />

      <ConfirmDialog
        open={deleteTarget !== null}
        title={page.deleteConfirmTitle}
        description={page.deleteConfirmLead}
        confirmLabel={page.confirmDelete}
        loading={remove.isPending}
        onConfirm={() => {
          if (deleteTarget) remove.mutate(deleteTarget.id)
        }}
        onClose={() => {
          if (!remove.isPending) setDeleteTarget(null)
        }}
      />
    </>
  )
}
