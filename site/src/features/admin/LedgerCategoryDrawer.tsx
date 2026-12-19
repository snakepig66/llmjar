/**
 * 站点账本 · 收支分类管理抽屉。
 *
 * 在同一个抽屉里完成新增、编辑与删除分类：上方表单新增或改当前选中的分类，
 * 下方列表展示已有分类并支持编辑 / 删除。删除前用 ConfirmDialog 二次确认；
 * 被账目引用的分类由后端拒绝（409），中文原因通过 toast 展示并保留弹窗。
 */

import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useEffect, useState } from 'react'

import { copy } from '@/copy'
import { Button, ConfirmDialog, Drawer, useToast } from '@/ui'

import { ErrorBlock, Field, Notice, TextInput } from './components'
import { adminErrorMessage } from './errors'
import {
  LEDGER_CATEGORY_NAME_MAX_LENGTH,
  createLedgerCategory,
  deleteLedgerCategory,
  ledgerCharCount,
  updateLedgerCategory,
  type LedgerCategory,
} from './site-ledger-api'

const page = copy.pages.adminSiteLedger
const form = page.categoryForm
const SORT_ORDER_MIN = -1_000_000_000
const SORT_ORDER_MAX = 1_000_000_000

export interface LedgerCategoryDrawerProps {
  open: boolean
  categories: LedgerCategory[]
  categoriesPending: boolean
  categoriesError: unknown
  onRetryCategories: () => void
  onClose: () => void
}

export function LedgerCategoryDrawer(props: LedgerCategoryDrawerProps) {
  const toast = useToast()
  const queryClient = useQueryClient()
  const [editingId, setEditingId] = useState<number | null>(null)
  const [name, setName] = useState('')
  const [sortOrder, setSortOrder] = useState('')
  const [nameError, setNameError] = useState<string | null>(null)
  const [sortOrderError, setSortOrderError] = useState<string | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<LedgerCategory | null>(null)

  function resetForm() {
    setEditingId(null)
    setName('')
    setSortOrder('')
    setNameError(null)
    setSortOrderError(null)
  }

  useEffect(() => {
    if (!props.open) return
    resetForm()
    setDeleteTarget(null)
  }, [props.open])

  function refreshLedger() {
    return queryClient.invalidateQueries({ queryKey: ['admin', 'site-ledger'] })
  }

  const save = useMutation({
    mutationFn: (input: { id: number | null; name: string; sortOrder: number }) =>
      input.id === null
        ? createLedgerCategory({ name: input.name, sort_order: input.sortOrder })
        : updateLedgerCategory(input.id, { name: input.name, sort_order: input.sortOrder }),
    onSuccess: async (_, input) => {
      toast.show({
        title: input.id === null ? page.toast.categoryCreated : page.toast.categoryUpdated,
        tone: 'success',
      })
      resetForm()
      await refreshLedger()
    },
    onError: (error) => {
      toast.show({ title: adminErrorMessage(error), tone: 'error' })
    },
  })

  const remove = useMutation({
    mutationFn: (id: number) => deleteLedgerCategory(id),
    onSuccess: async (_, id) => {
      toast.show({ title: page.toast.categoryDeleted, tone: 'success' })
      setDeleteTarget(null)
      if (editingId === id) resetForm()
      await refreshLedger()
    },
    onError: (error) => {
      toast.show({ title: adminErrorMessage(error), tone: 'error' })
    },
  })

  function startEdit(category: LedgerCategory) {
    setEditingId(category.id)
    setName(category.name)
    setSortOrder(String(category.sort_order))
    setNameError(null)
    setSortOrderError(null)
  }

  function handleSave() {
    if (save.isPending) return
    const trimmedName = name.trim()
    if (!trimmedName) {
      setNameError(page.categoryValidation.nameRequired)
      return
    }
    if (ledgerCharCount(trimmedName) > LEDGER_CATEGORY_NAME_MAX_LENGTH) {
      setNameError(page.categoryValidation.nameTooLong)
      return
    }
    let parsedSortOrder = 0
    const rawSortOrder = sortOrder.trim()
    if (rawSortOrder !== '') {
      if (!/^-?\d+$/.test(rawSortOrder)) {
        setSortOrderError(form.sortOrderInvalid)
        return
      }
      const numeric = Number(rawSortOrder)
      if (!Number.isSafeInteger(numeric) || numeric < SORT_ORDER_MIN || numeric > SORT_ORDER_MAX) {
        setSortOrderError(form.sortOrderInvalid)
        return
      }
      parsedSortOrder = numeric
    }
    setNameError(null)
    setSortOrderError(null)
    save.mutate({ id: editingId, name: trimmedName, sortOrder: parsedSortOrder })
  }

  const editingCategory = editingId === null
    ? null
    : props.categories.find((category) => category.id === editingId) ?? null

  return (
    <>
      <Drawer
        open={props.open}
        onOpenChange={(next) => {
          if (!next) props.onClose()
        }}
        title={form.title}
        description={form.lead}
        width="md"
      >
        <div className="space-y-5">
          {editingId !== null ? (
            <Notice tone="brand" title={form.editing(editingCategory?.name ?? name)} />
          ) : null}

          <Field
            label={form.name}
            htmlFor="ledger-category-name"
            error={nameError}
            hint={form.nameHint}
          >
            <TextInput
              id="ledger-category-name"
              value={name}
              placeholder={form.namePlaceholder}
              invalid={Boolean(nameError)}
              onChange={(event) => {
                setName(event.target.value)
                if (nameError) setNameError(null)
              }}
            />
          </Field>

          <Field
            label={form.sortOrder}
            htmlFor="ledger-category-sort"
            error={sortOrderError}
            hint={form.sortOrderHint}
          >
            <TextInput
              id="ledger-category-sort"
              value={sortOrder}
              inputMode="numeric"
              placeholder={form.sortOrderPlaceholder}
              invalid={Boolean(sortOrderError)}
              onChange={(event) => {
                setSortOrder(event.target.value)
                if (sortOrderError) setSortOrderError(null)
              }}
            />
          </Field>

          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" loading={save.isPending} onClick={handleSave}>
              {editingId === null ? form.add : form.saveEdit}
            </Button>
            {editingId !== null ? (
              <Button
                variant="secondary"
                size="sm"
                disabled={save.isPending}
                onClick={resetForm}
              >
                {form.cancelEdit}
              </Button>
            ) : null}
          </div>

          <div className="border-t border-line pt-4">
            <p className="mb-3 text-meta font-medium text-ink-2">
              {form.existing(props.categories.length)}
            </p>

            {props.categoriesPending ? (
              <p className="text-meta text-ink-3">{copy.pages.adminCommon.loading}</p>
            ) : props.categoriesError ? (
              <ErrorBlock
                error={props.categoriesError}
                onRetry={props.onRetryCategories}
              />
            ) : props.categories.length === 0 ? (
              <p className="text-meta leading-5 text-ink-3">{form.empty}</p>
            ) : (
              <ul className="space-y-2">
                {props.categories.map((category) => (
                  <li
                    key={category.id}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-line bg-surface/70 px-3 py-2"
                  >
                    <div className="min-w-0">
                      <p className="truncate text-body font-medium text-ink">
                        {category.name}
                      </p>
                      <p className="text-caption text-ink-3">
                        {form.sortOrder} {category.sort_order}
                      </p>
                    </div>
                    <div className="flex shrink-0 items-center gap-1.5">
                      <Button
                        variant="secondary"
                        size="sm"
                        aria-label={form.editLabel(category.name)}
                        onClick={() => startEdit(category)}
                      >
                        {form.edit}
                      </Button>
                      <Button
                        variant="danger"
                        size="sm"
                        aria-label={form.deleteLabel(category.name)}
                        onClick={() => setDeleteTarget(category)}
                      >
                        {form.delete}
                      </Button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      </Drawer>

      <ConfirmDialog
        open={deleteTarget !== null}
        title={deleteTarget ? page.categoryDeleteDialog.title(deleteTarget.name) : ''}
        description={page.categoryDeleteDialog.description}
        confirmLabel={page.categoryDeleteDialog.confirm}
        loading={remove.isPending}
        onConfirm={() => {
          if (remove.isPending || !deleteTarget) return
          remove.mutate(deleteTarget.id)
        }}
        onClose={() => {
          if (!remove.isPending) setDeleteTarget(null)
        }}
      />
    </>
  )
}
