/**
 * 批量操作条（/console/keys 卡片列表）。
 *
 * 勾选至少一个 Key 后可：
 *  - 批量复制：POST /token/batch/keys 返回所选 Key 的完整值，只在弹窗内展示并允许复制；
 *    完整 Key 只保留在组件内存中，关闭弹窗即丢弃，不写入日志、URL 或本地存储；
 *  - 批量删除：确认弹窗后 POST /token/batch，只提交 number[] ids。
 * 批量删除成功后刷新列表，批量复制/删除成功后清空选择；单行操作仍在 KeyCard 内。
 */

import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useEffect, useRef, useState } from 'react'

import { copy } from '@/copy'
import { ApiError } from '@/lib/api'
import { Button, ConfirmDialog, CopyButton, Dialog, useToast } from '@/ui'

import { deleteKeysBatch, revealTokenKeysBatch } from '@/features/console/api'
import type { ConsoleKey } from '@/features/console/types'

import { Notice } from './form'

const page = copy.pages.consoleKeys
const shared = copy.pages.consoleShared

interface BatchKeyRow {
  id: number
  name: string
  key: string
}

export interface KeysBatchBarProps {
  items: ConsoleKey[]
  selectedIds: ReadonlySet<number>
  onSelectionChange: (next: ReadonlySet<number>) => void
}

export function KeysBatchBar(props: KeysBatchBarProps) {
  const toast = useToast()
  const queryClient = useQueryClient()
  const selectAllRef = useRef<HTMLInputElement>(null)
  const [deleteOpen, setDeleteOpen] = useState(false)
  const [deleteError, setDeleteError] = useState<string | null>(null)
  const [copying, setCopying] = useState(false)
  const [batchKeys, setBatchKeys] = useState<BatchKeyRow[] | null>(null)
  const [batchKeysRequested, setBatchKeysRequested] = useState(0)

  const selectedItems = props.items.filter((item) => props.selectedIds.has(item.token.id))
  const selectedCount = selectedItems.length
  const allSelected = props.items.length > 0 && selectedCount === props.items.length
  const someSelected = selectedCount > 0 && !allSelected

  useEffect(() => {
    if (selectAllRef.current) selectAllRef.current.indeterminate = someSelected
  }, [someSelected])

  function clearSelection() {
    props.onSelectionChange(new Set<number>())
  }

  function closeKeysDialog() {
    setBatchKeys(null)
    setBatchKeysRequested(0)
  }

  const deleteMutation = useMutation({
    mutationFn: (ids: number[]) => deleteKeysBatch(ids),
    onSuccess: (count) => {
      setDeleteOpen(false)
      setDeleteError(null)
      clearSelection()
      toast.show({ title: page.batch.deleted(count), tone: 'success' })
      void queryClient.invalidateQueries({ queryKey: ['console', 'keys'] })
    },
    onError: (error) => {
      setDeleteError(error instanceof ApiError ? error.message : page.batch.deleteFailed)
    },
  })

  // Reveal selected keys directly instead of through useMutation: the full
  // keys then live only in component state and disappear when the dialog
  // closes or the page unmounts, never in the query cache.
  async function copySelectedKeys() {
    if (selectedCount === 0 || copying || deleteMutation.isPending) return
    const selected = selectedItems
    setCopying(true)
    try {
      const keys = await revealTokenKeysBatch(selected.map((item) => item.token.id))
      const rows: BatchKeyRow[] = []
      for (const item of selected) {
        const key = keys[item.token.id]
        if (key) rows.push({ id: item.token.id, name: item.token.name || shared.none, key })
      }
      if (rows.length === 0) {
        toast.show({ title: page.batch.keysEmpty, tone: 'error' })
        return
      }
      setBatchKeys(rows)
      setBatchKeysRequested(selected.length)
      clearSelection()
    } catch (error) {
      toast.show({
        title: error instanceof ApiError ? error.message : page.batch.keysFailed,
        tone: 'error',
      })
    } finally {
      setCopying(false)
    }
  }

  const busy = deleteMutation.isPending || copying

  function toggleAll(next: boolean) {
    props.onSelectionChange(
      next ? new Set(props.items.map((item) => item.token.id)) : new Set<number>(),
    )
  }

  const batchKeyRows = batchKeys ?? []

  return (
    <>
      <div className="mt-6 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-line bg-surface px-4 py-3 shadow-xs">
        <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2">
          <label className="inline-flex items-center gap-2 text-meta text-ink">
            <input
              ref={selectAllRef}
              type="checkbox"
              aria-label={page.batch.selectAll}
              checked={allSelected}
              disabled={busy}
              onChange={(event) => toggleAll(event.target.checked)}
              className="h-4 w-4 accent-brand"
            />
            <span>{page.batch.selectAll}</span>
          </label>
          <span aria-live="polite" className="text-meta text-ink-3">
            {selectedCount > 0
              ? page.batch.selected(selectedCount)
              : page.batch.selectionHint}
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="secondary"
            size="sm"
            loading={copying}
            disabled={selectedCount === 0 || busy}
            onClick={() => void copySelectedKeys()}
          >
            {copying ? page.batch.copySelectedLoading : page.batch.copySelected}
          </Button>
          <Button
            variant="danger"
            size="sm"
            disabled={selectedCount === 0 || busy}
            onClick={() => {
              setDeleteError(null)
              setDeleteOpen(true)
            }}
          >
            {page.batch.deleteSelected}
          </Button>
        </div>
      </div>

      <ConfirmDialog
        open={deleteOpen}
        title={page.batch.deleteTitle(selectedCount)}
        description={page.batch.deleteDescription}
        confirmLabel={deleteMutation.isPending ? page.batch.deleting : page.batch.deleteConfirm}
        loading={deleteMutation.isPending}
        onConfirm={() =>
          deleteMutation.mutate(selectedItems.map((item) => item.token.id))
        }
        onClose={() => {
          if (deleteMutation.isPending) return
          setDeleteOpen(false)
          setDeleteError(null)
        }}
      >
        {deleteError ? (
          <p role="alert" className="text-meta text-danger">
            {deleteError}
          </p>
        ) : null}
      </ConfirmDialog>

      <Dialog
        open={batchKeys !== null}
        onOpenChange={(open) => {
          if (!open) closeKeysDialog()
        }}
        title={page.batch.keysTitle(batchKeyRows.length)}
        description={page.batch.keysHint}
        footer={
          <>
            <CopyButton
              text={batchKeyRows.map((row) => row.key).join('\n')}
              label={page.batch.copyAll}
              toast={page.batch.copiedAll}
            />
            <Button variant="secondary" onClick={closeKeysDialog}>
              {page.batch.closeKeys}
            </Button>
          </>
        }
      >
        <div className="space-y-3">
          {batchKeysRequested > batchKeyRows.length ? (
            <Notice tone="warning">
              {page.batch.keysMissing(batchKeyRows.length, batchKeysRequested)}
            </Notice>
          ) : null}
          <ul className="space-y-3">
            {batchKeyRows.map((row) => (
              <li key={row.id} className="rounded-lg border border-line bg-surface p-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="truncate text-meta font-medium text-ink">{row.name}</span>
                  <CopyButton
                    variant="icon"
                    label={page.batch.copyKey(row.name)}
                    toast={page.batch.copiedKey}
                    text={row.key}
                  />
                </div>
                <code className="mt-2 block break-all rounded-md border border-line bg-bg px-2.5 py-1.5 font-mono text-meta text-ink selection:bg-brand/20">
                  {row.key}
                </code>
              </li>
            ))}
          </ul>
        </div>
      </Dialog>
    </>
  )
}
