/**
 * 站点账本 · 新增 / 编辑账目抽屉。
 *
 * 金额以元输入，提交前用 BigInt 精确换算为整数分（正数收入、负数支出），
 * 带符号范围与后端一致（±10^12 分）。记账时间按 Asia/Shanghai 的
 * datetime-local 输入解析为 Unix 秒。编辑保存时始终提交四个可编辑字段，
 * 因为后端 PUT 是全量替换：note 清空会显式提交空串。
 */

import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useEffect, useState } from 'react'

import { copy } from '@/copy'
import { Drawer, SaveBar, useToast } from '@/ui'

import { Field, Select, TextArea, TextInput } from './components'
import { adminErrorMessage } from './errors'
import {
  LEDGER_NOTE_MAX_LENGTH,
  centsToYuanInput,
  checkLedgerAmount,
  createLedgerEntry,
  ledgerCharCount,
  shanghaiInputToUnix,
  unixToShanghaiInput,
  updateLedgerEntry,
  type LedgerCategory,
  type LedgerEntry,
  type LedgerEntryInput,
} from './site-ledger-api'

const page = copy.pages.adminSiteLedger
const form = page.entryForm

interface EntryFormState {
  categoryId: string
  amountYuan: string
  occurredAt: string
  note: string
}

interface EntryFormErrors {
  categoryId?: string
  amountYuan?: string
  occurredAt?: string
  note?: string
}

const EMPTY_FORM: EntryFormState = {
  categoryId: '',
  amountYuan: '',
  occurredAt: '',
  note: '',
}

function formFromEntry(entry: LedgerEntry): EntryFormState {
  return {
    categoryId: String(entry.category_id),
    amountYuan: centsToYuanInput(entry.amount_cents),
    occurredAt: unixToShanghaiInput(entry.occurred_at),
    note: entry.note,
  }
}

export interface LedgerEntryDrawerProps {
  open: boolean
  /** null creates a new entry; an existing record switches the drawer to edit. */
  entry: LedgerEntry | null
  categories: LedgerCategory[]
  onClose: () => void
}

export function LedgerEntryDrawer(props: LedgerEntryDrawerProps) {
  const toast = useToast()
  const queryClient = useQueryClient()
  const entry = props.entry
  const [formState, setFormState] = useState<EntryFormState>(EMPTY_FORM)
  // Snapshot of the form when the drawer opened; null for a new entry, which
  // is always considered dirty so Save is enabled.
  const [baseline, setBaseline] = useState<EntryFormState | null>(null)
  const [errors, setErrors] = useState<EntryFormErrors>({})

  useEffect(() => {
    if (!props.open) return
    if (props.entry) {
      const initial = formFromEntry(props.entry)
      setFormState(initial)
      setBaseline(initial)
    } else {
      // Preselect the first category and "now" only when the drawer opens, so
      // a background categories refetch never wipes what the operator typed.
      setFormState({
        categoryId: props.categories[0] ? String(props.categories[0].id) : '',
        amountYuan: '',
        occurredAt: unixToShanghaiInput(Math.floor(Date.now() / 1000)),
        note: '',
      })
      setBaseline(null)
    }
    setErrors({})
    // props.categories is intentionally read only when the drawer opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.open, props.entry])

  function clearError(field: keyof EntryFormErrors) {
    setErrors((current) => {
      if (!current[field]) return current
      const next = { ...current }
      delete next[field]
      return next
    })
  }

  const dirty = baseline === null || JSON.stringify(formState) !== JSON.stringify(baseline)

  const save = useMutation({
    mutationFn: async (input: { id: number | null; payload: LedgerEntryInput }) => {
      if (input.id === null) {
        await createLedgerEntry(input.payload)
        return
      }
      await updateLedgerEntry(input.id, input.payload)
    },
    onSuccess: async (_, input) => {
      toast.show({
        title: input.id === null ? page.toast.entryCreated : page.toast.entryUpdated,
        tone: 'success',
      })
      await queryClient.invalidateQueries({ queryKey: ['admin', 'site-ledger'] })
      props.onClose()
    },
    onError: (error) => {
      toast.show({ title: adminErrorMessage(error), tone: 'error' })
    },
  })

  function handleSave() {
    if (save.isPending) return
    const nextErrors: EntryFormErrors = {}

    const categoryId = Number(formState.categoryId)
    if (
      !formState.categoryId ||
      !Number.isInteger(categoryId) ||
      categoryId <= 0 ||
      !props.categories.some((category) => category.id === categoryId)
    ) {
      nextErrors.categoryId = page.entryValidation.categoryRequired
    }

    const amountCheck = checkLedgerAmount(formState.amountYuan)
    if (!amountCheck.ok) {
      if (amountCheck.error === 'format') {
        nextErrors.amountYuan = page.entryValidation.amountFormat
      } else if (amountCheck.error === 'zero') {
        nextErrors.amountYuan = page.entryValidation.amountZero
      } else {
        nextErrors.amountYuan = page.entryValidation.amountRange
      }
    }

    let occurredAt = 0
    if (!formState.occurredAt.trim()) {
      nextErrors.occurredAt = page.entryValidation.occurredAtRequired
    } else {
      const parsed = shanghaiInputToUnix(formState.occurredAt)
      if (parsed === null) {
        nextErrors.occurredAt = page.entryValidation.occurredAtInvalid
      } else {
        occurredAt = parsed
      }
    }

    const note = formState.note.trim()
    if (ledgerCharCount(note) > LEDGER_NOTE_MAX_LENGTH) {
      nextErrors.note = page.entryValidation.noteTooLong
    }

    const hasErrors =
      Boolean(nextErrors.categoryId) ||
      Boolean(nextErrors.amountYuan) ||
      Boolean(nextErrors.occurredAt) ||
      Boolean(nextErrors.note)
    if (hasErrors || !amountCheck.ok) {
      setErrors(nextErrors)
      return
    }

    setErrors({})
    save.mutate({
      id: entry?.id ?? null,
      payload: {
        category_id: categoryId,
        amount_cents: amountCheck.amountCents,
        occurred_at: occurredAt,
        note,
      },
    })
  }

  const noteLength = ledgerCharCount(formState.note)

  return (
    <Drawer
      open={props.open}
      onOpenChange={(next) => {
        if (!next) props.onClose()
      }}
      title={entry ? form.editTitle : form.createTitle}
      description={form.lead}
      width="lg"
      footer={
        <SaveBar
          dirty={dirty}
          saving={save.isPending}
          onSave={handleSave}
          onCancel={props.onClose}
          saveLabel={form.submit}
          savingLabel={copy.common.saving}
        />
      }
    >
      <div className="space-y-5">
        <Field
          label={form.category}
          htmlFor="ledger-entry-category"
          error={errors.categoryId}
        >
          <Select
            id="ledger-entry-category"
            value={formState.categoryId}
            aria-invalid={errors.categoryId ? true : undefined}
            className="aria-[invalid=true]:border-danger"
            onChange={(event) => {
              setFormState((current) => ({ ...current, categoryId: event.target.value }))
              clearError('categoryId')
            }}
          >
            <option value="">{form.categoryPlaceholder}</option>
            {props.categories.map((category) => (
              <option key={category.id} value={String(category.id)}>
                {category.name}
              </option>
            ))}
          </Select>
        </Field>

        <Field
          label={form.amount}
          htmlFor="ledger-entry-amount"
          error={errors.amountYuan}
          hint={form.amountHint}
        >
          <TextInput
            id="ledger-entry-amount"
            value={formState.amountYuan}
            inputMode="decimal"
            autoComplete="off"
            placeholder={form.amountPlaceholder}
            invalid={Boolean(errors.amountYuan)}
            onChange={(event) => {
              setFormState((current) => ({ ...current, amountYuan: event.target.value }))
              clearError('amountYuan')
            }}
          />
        </Field>

        <Field
          label={form.occurredAt}
          htmlFor="ledger-entry-occurred-at"
          error={errors.occurredAt}
          hint={form.occurredAtHint}
        >
          <TextInput
            id="ledger-entry-occurred-at"
            type="datetime-local"
            step={1}
            value={formState.occurredAt}
            invalid={Boolean(errors.occurredAt)}
            onChange={(event) => {
              setFormState((current) => ({ ...current, occurredAt: event.target.value }))
              clearError('occurredAt')
            }}
          />
        </Field>

        <Field
          label={form.note}
          htmlFor="ledger-entry-note"
          error={errors.note}
          hint={
            <span className="flex flex-wrap items-center justify-between gap-2">
              <span>{form.noteHint}</span>
              <span className="shrink-0 tabular-nums">
                {form.noteCount(noteLength, LEDGER_NOTE_MAX_LENGTH)}
              </span>
            </span>
          }
        >
          <TextArea
            id="ledger-entry-note"
            rows={3}
            value={formState.note}
            placeholder={form.notePlaceholder}
            invalid={Boolean(errors.note)}
            onChange={(event) => {
              setFormState((current) => ({ ...current, note: event.target.value }))
              clearError('note')
            }}
          />
        </Field>
      </div>
    </Drawer>
  )
}
