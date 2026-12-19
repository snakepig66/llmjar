/**
 * 兑换码 · 生成 / 编辑抽屉。
 *
 * 面额以人民币元输入，提交前用 BigInt 换算为整数额度；过期时间按
 * Asia/Shanghai 的 datetime-local 输入解析为 Unix 秒（留空 = 0，永不过期）。
 * 生成接口成功时返回新 key 数组，交给页面在弹窗里展示；若中途失败但后端
 * 已写入部分 key，则把这些 key 交给页面保留展示，避免运营丢失已生成的码。
 * 已使用的兑换码不能编辑（后端拒绝修改或重新启用）。
 */

import { useQueryClient } from '@tanstack/react-query'
import { useEffect, useState } from 'react'

import { copy } from '@/copy'
import { Drawer, SaveBar, useToast } from '@/ui'

import { Field, TextInput } from './components'
import { adminErrorMessage } from './errors'
import {
  REDEMPTION_NAME_MAX_LENGTH,
  checkQuotaYuanInput,
  createRedemptions,
  createdKeysFromError,
  parseRedemptionCount,
  quotaToYuanInput,
  updateRedemption,
  type Redemption,
} from './redemptions-api'
import { shanghaiInputToUnix, unixToShanghaiInput } from './site-ledger-api'

const page = copy.pages.adminRedemptions
const form = page.form
const validation = page.validation

export interface RedemptionGenerationResult {
  keys: string[]
  name: string
  quota: number
  partial: boolean
}

interface FormState {
  name: string
  quotaYuan: string
  count: string
  expiredAt: string
}

interface FormErrors {
  name?: string
  quotaYuan?: string
  count?: string
  expiredAt?: string
}

const EMPTY_FORM: FormState = { name: '', quotaYuan: '', count: '1', expiredAt: '' }

function formFromRedemption(redemption: Redemption, perUnit: number): FormState {
  return {
    name: redemption.name,
    quotaYuan: quotaToYuanInput(redemption.quota, perUnit),
    count: '1',
    expiredAt: unixToShanghaiInput(redemption.expired_time),
  }
}

interface SaveVariables {
  id: number | null
  name: string
  quota: number
  expired_time: number
  count?: number
}

export interface RedemptionDrawerProps {
  open: boolean
  /** null 表示生成新兑换码；传入记录则切换为编辑。 */
  redemption: Redemption | null
  perUnit: number
  onClose: () => void
  onGenerated: (result: RedemptionGenerationResult) => void
}

export function RedemptionDrawer(props: RedemptionDrawerProps) {
  const toast = useToast()
  const queryClient = useQueryClient()
  const redemption = props.redemption
  const [formState, setFormState] = useState<FormState>(EMPTY_FORM)
  // 编辑时记录打开瞬间的表单快照用于判断 dirty；新建时恒为 null（始终可提交）。
  const [baseline, setBaseline] = useState<FormState | null>(null)
  const [errors, setErrors] = useState<FormErrors>({})
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    if (!props.open) return
    if (props.redemption) {
      const initial = formFromRedemption(props.redemption, props.perUnit)
      setFormState(initial)
      setBaseline(initial)
    } else {
      setFormState(EMPTY_FORM)
      setBaseline(null)
    }
    setErrors({})
    // props.perUnit is intentionally read only when the drawer opens so a
    // late-arriving status query never wipes what the operator already typed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.open, props.redemption])

  function clearError(field: keyof FormErrors) {
    setErrors((current) => {
      if (!current[field]) return current
      const next = { ...current }
      delete next[field]
      return next
    })
  }

  const dirty = baseline === null || JSON.stringify(formState) !== JSON.stringify(baseline)

  async function submit(variables: SaveVariables) {
    setSaving(true)
    try {
      if (variables.id === null) {
        // Creation keys are returned straight to the page and never pass through
        // React Query's mutation cache, so closing the dialog drops the full keys.
        const keys = await createRedemptions({
          name: variables.name,
          quota: variables.quota,
          count: variables.count ?? 1,
          expired_time: variables.expired_time,
        })
        if (keys.length === 0) {
          toast.show({ title: page.errors.createFailed, tone: 'error' })
          return
        }
        props.onGenerated({
          keys,
          name: variables.name,
          quota: variables.quota,
          partial: false,
        })
        return
      }
      await updateRedemption({
        id: variables.id,
        name: variables.name,
        quota: variables.quota,
        expired_time: variables.expired_time,
      })
      toast.show({ title: page.toast.updated, tone: 'success' })
      await queryClient.invalidateQueries({ queryKey: ['admin', 'redemptions'] })
      props.onClose()
    } catch (error) {
      if (variables.id === null) {
        const keys = createdKeysFromError(error)
        if (keys.length > 0) {
          props.onGenerated({
            keys,
            name: variables.name,
            quota: variables.quota,
            partial: true,
          })
          return
        }
      }
      toast.show({ title: adminErrorMessage(error), tone: 'error' })
    } finally {
      setSaving(false)
    }
  }

  function handleSave() {
    if (saving) return
    const nextErrors: FormErrors = {}

    const name = formState.name.trim()
    const nameLength = Array.from(name).length
    if (nameLength === 0) {
      nextErrors.name = validation.nameRequired
    } else if (nameLength > REDEMPTION_NAME_MAX_LENGTH) {
      nextErrors.name = validation.nameLength
    }

    const quotaCheck = checkQuotaYuanInput(formState.quotaYuan, props.perUnit)
    if (!quotaCheck.ok) {
      if (quotaCheck.reason === 'format') nextErrors.quotaYuan = validation.quotaFormat
      else if (quotaCheck.reason === 'positive') nextErrors.quotaYuan = validation.quotaPositive
      else nextErrors.quotaYuan = validation.quotaRange
    }

    let count: number | undefined
    if (!redemption) {
      const parsedCount = parseRedemptionCount(formState.count)
      if (parsedCount === null) nextErrors.count = validation.countInvalid
      else count = parsedCount
    }

    let expiredTime = 0
    const expiredRaw = formState.expiredAt.trim()
    if (expiredRaw) {
      const parsed = shanghaiInputToUnix(expiredRaw)
      if (parsed === null) {
        nextErrors.expiredAt = validation.expiredFormat
      } else if (parsed < Math.floor(Date.now() / 1000)) {
        nextErrors.expiredAt = validation.expiredPast
      } else {
        expiredTime = parsed
      }
    }

    const hasErrors =
      Boolean(nextErrors.name) ||
      Boolean(nextErrors.quotaYuan) ||
      Boolean(nextErrors.count) ||
      Boolean(nextErrors.expiredAt)
    if (hasErrors || !quotaCheck.ok) {
      setErrors(nextErrors)
      return
    }

    setErrors({})
    void submit({
      id: redemption?.id ?? null,
      name,
      quota: quotaCheck.quota,
      expired_time: expiredTime,
      count,
    })
  }

  return (
    <Drawer
      open={props.open}
      onOpenChange={(next) => {
        if (!next) props.onClose()
      }}
      title={
        redemption ? form.editTitle(redemption.name || page.rowFallback(redemption.id)) : form.createTitle
      }
      description={form.lead}
      width="md"
      footer={
        <SaveBar
          dirty={dirty}
          saving={saving}
          onSave={handleSave}
          onCancel={props.onClose}
          saveLabel={redemption ? form.save : form.submit}
          savingLabel={redemption ? form.saving : form.submitting}
        />
      }
    >
      <div className="space-y-5">
        <Field label={form.name} htmlFor="redemption-form-name" error={errors.name} hint={form.nameHint}>
          <TextInput
            id="redemption-form-name"
            value={formState.name}
            autoComplete="off"
            placeholder={form.namePlaceholder}
            invalid={Boolean(errors.name)}
            onChange={(event) => {
              setFormState((current) => ({ ...current, name: event.target.value }))
              clearError('name')
            }}
          />
        </Field>

        <Field
          label={form.quota}
          htmlFor="redemption-form-quota"
          error={errors.quotaYuan}
          hint={form.quotaHint}
        >
          <TextInput
            id="redemption-form-quota"
            value={formState.quotaYuan}
            inputMode="decimal"
            autoComplete="off"
            placeholder={form.quotaPlaceholder}
            invalid={Boolean(errors.quotaYuan)}
            onChange={(event) => {
              setFormState((current) => ({ ...current, quotaYuan: event.target.value }))
              clearError('quotaYuan')
            }}
          />
        </Field>

        {redemption ? (
          <p className="text-meta leading-5 text-ink-3">{form.editHint}</p>
        ) : (
          <Field
            label={form.count}
            htmlFor="redemption-form-count"
            error={errors.count}
            hint={form.countHint}
          >
            <TextInput
              id="redemption-form-count"
              value={formState.count}
              inputMode="numeric"
              autoComplete="off"
              placeholder={form.countPlaceholder}
              invalid={Boolean(errors.count)}
              onChange={(event) => {
                setFormState((current) => ({ ...current, count: event.target.value }))
                clearError('count')
              }}
            />
          </Field>
        )}

        <Field
          label={form.expiredAt}
          htmlFor="redemption-form-expired"
          error={errors.expiredAt}
          hint={form.expiredAtHint}
        >
          <TextInput
            id="redemption-form-expired"
            type="datetime-local"
            step={1}
            value={formState.expiredAt}
            invalid={Boolean(errors.expiredAt)}
            onChange={(event) => {
              setFormState((current) => ({ ...current, expiredAt: event.target.value }))
              clearError('expiredAt')
            }}
          />
        </Field>
      </div>
    </Drawer>
  )
}
