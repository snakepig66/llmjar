/**
 * 运营后台 · 订阅套餐新建/编辑抽屉。
 *
 * 表单状态与校验在 subscription-form.ts；这里只负责布局、字段联动
 * （自定义时长/自定义重置间隔才显示秒数输入）与提交后的刷新/toast。
 */

import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useEffect, useMemo, useState } from 'react'

import { copy } from '@/copy'
import { Drawer, SaveBar, Switch, useToast } from '@/ui'

import { Field, Select, TextInput } from './components'
import { adminErrorMessage } from './errors'
import {
  emptySubscriptionPlanForm,
  subscriptionPlanToForm,
  validateSubscriptionPlanForm,
  type SubscriptionPlanForm,
  type SubscriptionPlanFormErrors,
} from './subscription-form'
import {
  SUBSCRIPTION_DURATION_UNITS,
  SUBSCRIPTION_RESET_PERIODS,
  adminSubscriptionPlansQuery,
  createAdminSubscriptionPlan,
  updateAdminSubscriptionPlan,
  type AdminSubscriptionPlan,
  type AdminSubscriptionPlanInput,
} from './subscriptions-api'

const page = copy.pages.adminSubscriptions
const fields = page.form.fields

export interface SubscriptionPlanDrawerProps {
  open: boolean
  /** null creates a new plan; an existing record switches the form to edit. */
  plan: AdminSubscriptionPlan | null
  onClose: () => void
}

export function SubscriptionPlanDrawer(props: SubscriptionPlanDrawerProps) {
  const toast = useToast()
  const queryClient = useQueryClient()
  const plan = props.plan
  const initialForm = useMemo(
    () => (plan ? subscriptionPlanToForm(plan) : emptySubscriptionPlanForm),
    [plan],
  )
  const [form, setForm] = useState<SubscriptionPlanForm>(initialForm)
  const [errors, setErrors] = useState<SubscriptionPlanFormErrors>({})

  useEffect(() => {
    if (!props.open) return
    setForm(initialForm)
    setErrors({})
  }, [props.open, initialForm])

  const save = useMutation({
    mutationFn: async (input: AdminSubscriptionPlanInput) => {
      if (plan) {
        await updateAdminSubscriptionPlan(plan.id, input)
        return
      }
      await createAdminSubscriptionPlan(input)
    },
    onSuccess: async () => {
      toast.show({
        title: plan ? page.toast.updated : page.toast.created,
        tone: 'success',
      })
      await queryClient.invalidateQueries({
        queryKey: adminSubscriptionPlansQuery().queryKey,
      })
      props.onClose()
    },
    onError: (error) => {
      toast.show({ title: adminErrorMessage(error), tone: 'error' })
    },
  })

  const dirty = plan ? JSON.stringify(form) !== JSON.stringify(initialForm) : true
  const isCustomDuration = form.duration_unit === 'custom'
  const isCustomReset = form.quota_reset_period === 'custom'
  const drawerTitle = plan
    ? page.form.editTitle(plan.title || page.form.createTitle)
    : page.form.createTitle

  function update<K extends keyof SubscriptionPlanForm>(
    key: K,
    value: SubscriptionPlanForm[K],
  ) {
    setForm((current) => ({ ...current, [key]: value }))
    setErrors((current) => {
      if (!(key in current)) return current
      const next = { ...current }
      delete next[key]
      return next
    })
  }

  function handleSave() {
    if (save.isPending) return
    const result = validateSubscriptionPlanForm(form)
    if (!result.ok) {
      setErrors(result.errors)
      return
    }
    setErrors({})
    save.mutate(result.input)
  }

  return (
    <Drawer
      open={props.open}
      onOpenChange={(next) => {
        if (!next && !save.isPending) props.onClose()
      }}
      title={drawerTitle}
      description={page.form.lead}
      width="xl"
      footer={
        <SaveBar
          dirty={dirty}
          saving={save.isPending}
          onSave={handleSave}
          onCancel={props.onClose}
          saveLabel={page.form.submit}
          savingLabel={page.form.submitting}
        />
      }
    >
      <div className="space-y-7">
        <div>
          <h4 className="text-meta font-semibold text-ink">{page.form.sections.base}</h4>
          <div className="mt-3 grid gap-4 sm:grid-cols-2">
            <Field
              label={fields.title}
              htmlFor="subscription-plan-title"
              error={errors.title}
              className="sm:col-span-2"
            >
              <TextInput
                id="subscription-plan-title"
                value={form.title}
                invalid={Boolean(errors.title)}
                placeholder={fields.titlePlaceholder}
                onChange={(event) => update('title', event.target.value)}
              />
            </Field>
            <Field
              label={fields.subtitle}
              htmlFor="subscription-plan-subtitle"
              error={errors.subtitle}
              className="sm:col-span-2"
            >
              <TextInput
                id="subscription-plan-subtitle"
                value={form.subtitle}
                invalid={Boolean(errors.subtitle)}
                placeholder={fields.subtitlePlaceholder}
                onChange={(event) => update('subtitle', event.target.value)}
              />
            </Field>
          </div>
        </div>

        <div>
          <h4 className="text-meta font-semibold text-ink">{page.form.sections.pricing}</h4>
          <div className="mt-3 grid gap-4 sm:grid-cols-2">
            <Field
              label={fields.price}
              htmlFor="subscription-plan-price"
              hint={fields.priceHint}
              error={errors.price}
            >
              <TextInput
                id="subscription-plan-price"
                inputMode="decimal"
                value={form.price}
                invalid={Boolean(errors.price)}
                placeholder="9.9"
                onChange={(event) => update('price', event.target.value)}
              />
            </Field>
            <Field
              label={fields.currency}
              htmlFor="subscription-plan-currency"
              hint={fields.currencyHint}
            >
              <TextInput
                id="subscription-plan-currency"
                value={fields.currencyValue}
                disabled
                readOnly
              />
            </Field>
            <Field
              label={fields.quota}
              htmlFor="subscription-plan-quota"
              hint={fields.quotaHint}
              error={errors.quota}
              className="sm:col-span-2"
            >
              <TextInput
                id="subscription-plan-quota"
                inputMode="decimal"
                value={form.quota}
                invalid={Boolean(errors.quota)}
                placeholder={fields.quotaPlaceholder}
                onChange={(event) => update('quota', event.target.value)}
              />
            </Field>
          </div>
        </div>

        <div>
          <h4 className="text-meta font-semibold text-ink">{page.form.sections.duration}</h4>
          <div className="mt-3 grid gap-4 sm:grid-cols-2">
            <Field
              label={fields.durationUnit}
              htmlFor="subscription-plan-duration-unit"
              error={errors.duration_unit}
            >
              <Select
                id="subscription-plan-duration-unit"
                value={form.duration_unit}
                onChange={(event) =>
                  update(
                    'duration_unit',
                    event.target.value as SubscriptionPlanForm['duration_unit'],
                  )
                }
              >
                {SUBSCRIPTION_DURATION_UNITS.map((unit) => (
                  <option key={unit} value={unit}>
                    {page.form.durationUnitOptions[unit]}
                  </option>
                ))}
              </Select>
            </Field>
            {isCustomDuration ? (
              <Field
                label={fields.customSeconds}
                htmlFor="subscription-plan-custom-seconds"
                hint={fields.customSecondsHint}
                error={errors.custom_seconds}
              >
                <TextInput
                  id="subscription-plan-custom-seconds"
                  inputMode="numeric"
                  value={form.custom_seconds}
                  invalid={Boolean(errors.custom_seconds)}
                  onChange={(event) => update('custom_seconds', event.target.value)}
                />
              </Field>
            ) : (
              <Field
                label={fields.durationValue}
                htmlFor="subscription-plan-duration-value"
                error={errors.duration_value}
              >
                <TextInput
                  id="subscription-plan-duration-value"
                  inputMode="numeric"
                  value={form.duration_value}
                  invalid={Boolean(errors.duration_value)}
                  onChange={(event) => update('duration_value', event.target.value)}
                />
              </Field>
            )}
            <Field
              label={fields.resetPeriod}
              htmlFor="subscription-plan-reset-period"
              error={errors.quota_reset_period}
            >
              <Select
                id="subscription-plan-reset-period"
                value={form.quota_reset_period}
                onChange={(event) =>
                  update(
                    'quota_reset_period',
                    event.target.value as SubscriptionPlanForm['quota_reset_period'],
                  )
                }
              >
                {SUBSCRIPTION_RESET_PERIODS.map((period) => (
                  <option key={period} value={period}>
                    {page.form.resetPeriodOptions[period]}
                  </option>
                ))}
              </Select>
            </Field>
            {isCustomReset ? (
              <Field
                label={fields.resetCustomSeconds}
                htmlFor="subscription-plan-reset-custom-seconds"
                hint={fields.resetCustomSecondsHint}
                error={errors.quota_reset_custom_seconds}
              >
                <TextInput
                  id="subscription-plan-reset-custom-seconds"
                  inputMode="numeric"
                  value={form.quota_reset_custom_seconds}
                  invalid={Boolean(errors.quota_reset_custom_seconds)}
                  onChange={(event) =>
                    update('quota_reset_custom_seconds', event.target.value)
                  }
                />
              </Field>
            ) : null}
          </div>
        </div>

        <div>
          <h4 className="text-meta font-semibold text-ink">{page.form.sections.rules}</h4>
          <div className="mt-3 space-y-4">
            <Switch
              checked={form.allow_balance_pay}
              onCheckedChange={(next) => update('allow_balance_pay', next)}
              label={fields.allowBalancePay}
              description={fields.allowBalancePayHint}
            />
            <Switch
              checked={form.allow_wallet_overflow}
              onCheckedChange={(next) => update('allow_wallet_overflow', next)}
              label={fields.allowWalletOverflow}
              description={fields.allowWalletOverflowHint}
            />
            <div className="grid gap-4 sm:grid-cols-2">
              <Field
                label={fields.maxPurchase}
                htmlFor="subscription-plan-max-purchase"
                hint={fields.maxPurchaseHint}
                error={errors.max_purchase_per_user}
              >
                <TextInput
                  id="subscription-plan-max-purchase"
                  inputMode="numeric"
                  value={form.max_purchase_per_user}
                  invalid={Boolean(errors.max_purchase_per_user)}
                  onChange={(event) =>
                    update('max_purchase_per_user', event.target.value)
                  }
                />
              </Field>
              <Field
                label={fields.sortOrder}
                htmlFor="subscription-plan-sort-order"
                hint={fields.sortOrderHint}
                error={errors.sort_order}
              >
                <TextInput
                  id="subscription-plan-sort-order"
                  inputMode="numeric"
                  value={form.sort_order}
                  invalid={Boolean(errors.sort_order)}
                  onChange={(event) => update('sort_order', event.target.value)}
                />
              </Field>
            </div>
          </div>
        </div>

        <div>
          <h4 className="text-meta font-semibold text-ink">{page.form.sections.groups}</h4>
          <div className="mt-3 grid gap-4 sm:grid-cols-2">
            <Field
              label={fields.upgradeGroup}
              htmlFor="subscription-plan-upgrade-group"
              error={errors.upgrade_group}
            >
              <TextInput
                id="subscription-plan-upgrade-group"
                value={form.upgrade_group}
                invalid={Boolean(errors.upgrade_group)}
                placeholder={fields.upgradeGroupPlaceholder}
                onChange={(event) => update('upgrade_group', event.target.value)}
              />
            </Field>
            <Field
              label={fields.downgradeGroup}
              htmlFor="subscription-plan-downgrade-group"
              error={errors.downgrade_group}
            >
              <TextInput
                id="subscription-plan-downgrade-group"
                value={form.downgrade_group}
                invalid={Boolean(errors.downgrade_group)}
                placeholder={fields.downgradeGroupPlaceholder}
                onChange={(event) => update('downgrade_group', event.target.value)}
              />
            </Field>
          </div>
        </div>

        <div>
          <h4 className="text-meta font-semibold text-ink">{page.form.sections.providers}</h4>
          <div className="mt-3 grid gap-4">
            <Field
              label={fields.stripePriceId}
              htmlFor="subscription-plan-stripe-price-id"
              error={errors.stripe_price_id}
            >
              <TextInput
                id="subscription-plan-stripe-price-id"
                value={form.stripe_price_id}
                invalid={Boolean(errors.stripe_price_id)}
                onChange={(event) => update('stripe_price_id', event.target.value)}
              />
            </Field>
            <Field
              label={fields.creemProductId}
              htmlFor="subscription-plan-creem-product-id"
              error={errors.creem_product_id}
            >
              <TextInput
                id="subscription-plan-creem-product-id"
                value={form.creem_product_id}
                invalid={Boolean(errors.creem_product_id)}
                onChange={(event) => update('creem_product_id', event.target.value)}
              />
            </Field>
            <Field
              label={fields.waffoProductId}
              htmlFor="subscription-plan-waffo-product-id"
              error={errors.waffo_pancake_product_id}
            >
              <TextInput
                id="subscription-plan-waffo-product-id"
                value={form.waffo_pancake_product_id}
                invalid={Boolean(errors.waffo_pancake_product_id)}
                onChange={(event) =>
                  update('waffo_pancake_product_id', event.target.value)
                }
              />
            </Field>
          </div>
        </div>

        <div>
          <h4 className="text-meta font-semibold text-ink">{page.form.sections.status}</h4>
          <div className="mt-3">
            <Switch
              checked={form.enabled}
              onCheckedChange={(next) => update('enabled', next)}
              label={fields.enabled}
              description={fields.enabledHint}
            />
          </div>
        </div>
      </div>
    </Drawer>
  )
}
