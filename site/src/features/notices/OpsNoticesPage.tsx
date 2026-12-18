/**
 * 运营后台 · 系统公告管理（/console/ops/notices，root-only）。
 *
 * 列表展示置顶标识、内容摘要与更新时间；支持新建、编辑、置顶切换、删除。
 * 写接口先成功再刷新列表，失败时保持原状态并 toast 映射后的中文原因。
 */

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'react'

import { copy } from '@/copy'
import { formatDateTime } from '@/lib/time'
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
  Tag,
  useToast,
} from '@/ui'

import { ConfirmDialog, ErrorBlock, PageSkeleton } from '@/features/admin/components'
import { adminErrorMessage } from '@/features/admin/errors'

import {
  adminSystemNoticesQuery,
  deleteSystemNotice,
  setSystemNoticePinned,
  type SystemNotice,
} from './api'
import { noticeSummary } from './format'
import { NoticeDrawer } from './NoticeDrawer'

const page = copy.pages.adminNotices

export function OpsNoticesPage() {
  const toast = useToast()
  const queryClient = useQueryClient()
  const notices = useQuery(adminSystemNoticesQuery())
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [editing, setEditing] = useState<SystemNotice | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<SystemNotice | null>(null)
  const [pendingPinId, setPendingPinId] = useState<number | null>(null)

  async function refreshNotices() {
    await queryClient.invalidateQueries({
      queryKey: adminSystemNoticesQuery().queryKey,
    })
  }

  const pin = useMutation({
    mutationFn: (input: { id: number; isPinned: boolean }) =>
      setSystemNoticePinned(input.id, input.isPinned),
    onSuccess: async (_, input) => {
      setPendingPinId(null)
      toast.show({
        title: input.isPinned ? page.toast.pinned : page.toast.unpinned,
        tone: 'success',
      })
      await refreshNotices()
    },
    onError: (error) => {
      setPendingPinId(null)
      toast.show({ title: adminErrorMessage(error), tone: 'error' })
    },
  })

  const remove = useMutation({
    mutationFn: (notice: SystemNotice) => deleteSystemNotice(notice.id),
    onSuccess: async () => {
      setDeleteTarget(null)
      toast.show({ title: page.toast.deleted, tone: 'success' })
      await refreshNotices()
    },
    onError: (error) => {
      toast.show({ title: adminErrorMessage(error), tone: 'error' })
    },
  })

  const rows = notices.data ?? []

  function openCreate() {
    setEditing(null)
    setDrawerOpen(true)
  }

  function openEdit(notice: SystemNotice) {
    setEditing(notice)
    setDrawerOpen(true)
  }

  function handleTogglePin(notice: SystemNotice, isPinned: boolean) {
    if (pin.isPending) return
    setPendingPinId(notice.id)
    pin.mutate({ id: notice.id, isPinned })
  }

  function handleConfirmDelete() {
    if (remove.isPending || !deleteTarget) return
    remove.mutate(deleteTarget)
  }

  return (
    <>
      <PageHeader
        title={page.title}
        lead={page.lead}
        actions={<Button onClick={openCreate}>{page.newNotice}</Button>}
      />

      <div className="mt-6">
        {notices.isPending ? (
          <PageSkeleton rows={4} />
        ) : notices.isError ? (
          <ErrorBlock error={notices.error} onRetry={() => void notices.refetch()} />
        ) : rows.length === 0 ? (
          <Empty
            title={page.emptyTitle}
            reason={page.emptyReason}
            next={page.emptyNext}
            action={<Button onClick={openCreate}>{page.newNotice}</Button>}
          />
        ) : (
          <>
            <p className="mb-3 text-meta tabular-nums text-ink-3">
              {page.count(rows.length)}
            </p>
            <Table minWidth={880}>
              <TableHead>
                <TableRow interactive={false}>
                  <TableHeaderCell>{page.columns.content}</TableHeaderCell>
                  <TableHeaderCell>{page.columns.pinned}</TableHeaderCell>
                  <TableHeaderCell>{page.columns.updatedAt}</TableHeaderCell>
                  <TableHeaderCell className="text-right">
                    {page.columns.actions}
                  </TableHeaderCell>
                </TableRow>
              </TableHead>
              <TableBody>
                {rows.map((notice) => {
                  const summary = noticeSummary(notice.content, notice.id)
                  return (
                    <TableRow key={notice.id} interactive={false}>
                      <TableCell>
                        <div className="flex min-w-0 flex-wrap items-center gap-2">
                          {notice.is_pinned ? (
                            <Tag tone="brand" dot>
                              {page.pinnedTag}
                            </Tag>
                          ) : null}
                          <p className="line-clamp-2 max-w-[520px] whitespace-pre-line break-words text-meta leading-5 text-ink-2">
                            {notice.content}
                          </p>
                        </div>
                      </TableCell>
                      <TableCell>
                        <Switch
                          checked={notice.is_pinned}
                          loading={pendingPinId === notice.id}
                          aria-label={page.pinToggleLabel(summary)}
                          onCheckedChange={(next) => handleTogglePin(notice, next)}
                        />
                      </TableCell>
                      <TableCell className="whitespace-nowrap text-meta tabular-nums text-ink-3">
                        {formatDateTime(notice.updated_at)}
                      </TableCell>
                      <TableCell className="text-right">
                        <div className="inline-flex items-center gap-2">
                          <Button
                            variant="secondary"
                            size="sm"
                            aria-label={page.editLabel(summary)}
                            onClick={() => openEdit(notice)}
                          >
                            {page.edit}
                          </Button>
                          <Button
                            variant="danger"
                            size="sm"
                            aria-label={page.deleteLabel(summary)}
                            onClick={() => setDeleteTarget(notice)}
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
          </>
        )}
      </div>

      <NoticeDrawer
        open={drawerOpen}
        notice={editing}
        onClose={() => setDrawerOpen(false)}
      />

      <ConfirmDialog
        open={deleteTarget !== null}
        title={
          deleteTarget
            ? page.deleteDialog.title(noticeSummary(deleteTarget.content, deleteTarget.id))
            : ''
        }
        description={page.deleteDialog.description}
        confirmLabel={page.deleteDialog.confirm}
        loading={remove.isPending}
        onConfirm={handleConfirmDelete}
        onClose={() => {
          if (!remove.isPending) setDeleteTarget(null)
        }}
      />
    </>
  )
}
