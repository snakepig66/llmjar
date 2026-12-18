/**
 * 运营后台 · 订阅管理。
 *
 * 维护可购买的订阅套餐（列表 / 新建 / 编辑 / 启停），并提供按用户 ID
 * 查询订阅、绑定套餐、失效与删除的入口。接口要求 root，路由复用
 * requireRootRole。
 */

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { createFileRoute } from '@tanstack/react-router'
import { useState } from 'react'

import { copy } from '@/copy'
import {
  Button,
  Empty,
  PageHeader,
  Switch,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeaderCell,
  TableRow,
  useToast,
} from '@/ui'

import { requireRootRole } from '@/app/routes/console/ops/-root-only'
import {
  formatPlanDuration,
  formatPlanPrice,
  formatPlanQuota,
  formatPlanReset,
} from '@/features/console/subscription'
import { ErrorBlock, PageSkeleton } from '@/features/admin/components'
import { adminErrorMessage } from '@/features/admin/errors'
import { SubscriptionPlanDrawer } from '@/features/admin/SubscriptionPlanDrawer'
import { SubscriptionUserDrawer } from '@/features/admin/SubscriptionUserDrawer'
import {
  adminSubscriptionPlansQuery,
  setAdminSubscriptionPlanEnabled,
  type AdminSubscriptionPlan,
} from '@/features/admin/subscriptions-api'

export const Route = createFileRoute('/console/ops/subscriptions')({
  beforeLoad: requireRootRole,
  component: SubscriptionsPage,
})

const page = copy.pages.adminSubscriptions

function planTitle(plan: AdminSubscriptionPlan): string {
  return plan.title || page.planFallback(plan.id)
}

export function SubscriptionsPage() {
  const toast = useToast()
  const queryClient = useQueryClient()
  const plans = useQuery(adminSubscriptionPlansQuery())
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [editing, setEditing] = useState<AdminSubscriptionPlan | null>(null)
  const [userDrawerOpen, setUserDrawerOpen] = useState(false)
  const [pendingToggleId, setPendingToggleId] = useState<number | null>(null)

  const toggle = useMutation({
    mutationFn: ({ id, enabled }: { id: number; enabled: boolean }) =>
      setAdminSubscriptionPlanEnabled(id, enabled),
    onSuccess: async (_, variables) => {
      setPendingToggleId(null)
      toast.show({
        title: variables.enabled ? page.toast.enabled : page.toast.disabled,
        tone: 'success',
      })
      await queryClient.invalidateQueries({
        queryKey: adminSubscriptionPlansQuery().queryKey,
      })
    },
    onError: (error) => {
      setPendingToggleId(null)
      toast.show({ title: adminErrorMessage(error), tone: 'error' })
    },
  })

  const rows = plans.data ?? []

  function openCreate() {
    setEditing(null)
    setDrawerOpen(true)
  }

  function openEdit(plan: AdminSubscriptionPlan) {
    setEditing(plan)
    setDrawerOpen(true)
  }

  function handleToggle(plan: AdminSubscriptionPlan, enabled: boolean) {
    setPendingToggleId(plan.id)
    toggle.mutate({ id: plan.id, enabled })
  }

  return (
    <>
      <PageHeader
        title={page.title}
        lead={page.lead}
        actions={
          <>
            <Button variant="secondary" onClick={() => setUserDrawerOpen(true)}>
              {page.lookupUser}
            </Button>
            <Button onClick={openCreate}>{page.newPlan}</Button>
          </>
        }
      />

      <div className="mt-6">
        {plans.isPending ? (
          <PageSkeleton rows={5} />
        ) : plans.isError ? (
          <ErrorBlock error={plans.error} onRetry={() => void plans.refetch()} />
        ) : rows.length === 0 ? (
          <Empty
            title={page.emptyTitle}
            reason={page.emptyReason}
            next={page.emptyNext}
            action={<Button onClick={openCreate}>{page.newPlan}</Button>}
          />
        ) : (
          <Table minWidth={1040}>
            <TableHead>
              <TableRow interactive={false}>
                <TableHeaderCell>{page.columns.plan}</TableHeaderCell>
                <TableHeaderCell>{page.columns.price}</TableHeaderCell>
                <TableHeaderCell>{page.columns.quota}</TableHeaderCell>
                <TableHeaderCell>{page.columns.duration}</TableHeaderCell>
                <TableHeaderCell>{page.columns.reset}</TableHeaderCell>
                <TableHeaderCell>{page.columns.payment}</TableHeaderCell>
                <TableHeaderCell>{page.columns.limit}</TableHeaderCell>
                <TableHeaderCell>{page.columns.status}</TableHeaderCell>
                <TableHeaderCell>{page.columns.actions}</TableHeaderCell>
              </TableRow>
            </TableHead>
            <TableBody>
              {rows.map((plan) => {
                const title = planTitle(plan)
                const balanceAllowed = plan.allow_balance_pay !== false
                const overflowAllowed = plan.allow_wallet_overflow !== false
                const limit = Number(plan.max_purchase_per_user ?? 0)
                return (
                  <TableRow key={plan.id} interactive={false}>
                    <TableCell>
                      <div className="min-w-0">
                        <div className="font-medium text-ink">{title}</div>
                        {plan.subtitle ? (
                          <div className="mt-0.5 text-meta leading-5 text-ink-3">
                            {plan.subtitle}
                          </div>
                        ) : null}
                      </div>
                    </TableCell>
                    <TableCell>
                      <div className="whitespace-nowrap font-medium tabular-nums text-brand-ink">
                        {formatPlanPrice(plan)}
                      </div>
                      <div className="mt-0.5 text-caption text-ink-3">
                        {page.currencyNote(plan.currency || 'USD')}
                      </div>
                    </TableCell>
                    <TableCell numeric className="whitespace-nowrap text-meta text-ink-2">
                      {formatPlanQuota(plan.total_amount)}
                    </TableCell>
                    <TableCell className="whitespace-nowrap text-meta text-ink-2">
                      {formatPlanDuration(plan)}
                    </TableCell>
                    <TableCell className="whitespace-nowrap text-meta text-ink-2">
                      {formatPlanReset(plan)}
                    </TableCell>
                    <TableCell>
                      <div className="space-y-0.5 text-meta leading-5">
                        <div
                          className={balanceAllowed ? 'text-ink-2' : 'text-warn-ink'}
                        >
                          {balanceAllowed ? page.payment.balanceAllowed : page.payment.balanceBlocked}
                        </div>
                        <div
                          className={overflowAllowed ? 'text-ink-2' : 'text-warn-ink'}
                        >
                          {overflowAllowed
                            ? page.payment.overflowAllowed
                            : page.payment.overflowBlocked}
                        </div>
                      </div>
                    </TableCell>
                    <TableCell className="whitespace-nowrap text-meta text-ink-2">
                      {limit > 0 ? page.limitCount(limit) : page.limitUnlimited}
                    </TableCell>
                    <TableCell>
                      <Switch
                        checked={plan.enabled !== false}
                        loading={pendingToggleId === plan.id}
                        aria-label={page.status.toggleLabel(title)}
                        onCheckedChange={(next) => handleToggle(plan, next)}
                      />
                    </TableCell>
                    <TableCell>
                      <Button
                        variant="secondary"
                        size="sm"
                        aria-label={page.actions.editLabel(title)}
                        onClick={() => openEdit(plan)}
                      >
                        {page.actions.edit}
                      </Button>
                    </TableCell>
                  </TableRow>
                )
              })}
            </TableBody>
          </Table>
        )}
      </div>

      <SubscriptionPlanDrawer
        open={drawerOpen}
        plan={editing}
        onClose={() => setDrawerOpen(false)}
      />
      <SubscriptionUserDrawer
        open={userDrawerOpen}
        plans={rows}
        onClose={() => setUserDrawerOpen(false)}
      />
    </>
  )
}
