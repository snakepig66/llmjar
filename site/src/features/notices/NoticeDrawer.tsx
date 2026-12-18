/**
 * 运营后台 · 系统公告新建/编辑抽屉。
 *
 * 内容按纯文本保存与展示，校验与后端一致：trim 后非空、最多 5000 字符；
 * 置顶开关随保存一起提交。编辑时 updated_at 由后端自动刷新，已读用户的
 * 未读置顶提醒会因此重新出现。
 */

import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useEffect, useMemo, useState } from 'react'

import { copy } from '@/copy'
import { Field, TextArea } from '@/features/admin/components'
import { adminErrorMessage } from '@/features/admin/errors'
import { Drawer, SaveBar, Switch, useToast } from '@/ui'

import {
  adminSystemNoticesQuery,
  createSystemNotice,
  updateSystemNotice,
  type SystemNotice,
  type SystemNoticeInput,
} from './api'
import { NOTICE_CONTENT_MAX_LENGTH } from './constants'
import { noticeContentLength, noticeSummary } from './format'

const page = copy.pages.adminNotices
const form = page.form

interface NoticeFormState {
  content: string
  is_pinned: boolean
}

export interface NoticeDrawerProps {
  open: boolean
  /** null creates a new notice; an existing record switches the drawer to edit. */
  notice: SystemNotice | null
  onClose: () => void
}

export function NoticeDrawer(props: NoticeDrawerProps) {
  const toast = useToast()
  const queryClient = useQueryClient()
  const notice = props.notice
  const initialForm = useMemo<NoticeFormState>(
    () => ({ content: notice?.content ?? '', is_pinned: notice?.is_pinned ?? false }),
    [notice],
  )
  const [formState, setFormState] = useState<NoticeFormState>(initialForm)
  const [contentError, setContentError] = useState<string | null>(null)

  useEffect(() => {
    if (!props.open) return
    setFormState(initialForm)
    setContentError(null)
  }, [props.open, initialForm])

  const save = useMutation({
    mutationFn: async (input: SystemNoticeInput) => {
      if (notice) {
        await updateSystemNotice(notice.id, input)
        return
      }
      await createSystemNotice(input)
    },
    onSuccess: async () => {
      toast.show({
        title: notice ? page.toast.updated : page.toast.created,
        tone: 'success',
      })
      await queryClient.invalidateQueries({
        queryKey: adminSystemNoticesQuery().queryKey,
      })
      props.onClose()
    },
    onError: (error) => {
      toast.show({ title: adminErrorMessage(error), tone: 'error' })
    },
  })

  const dirty = notice ? JSON.stringify(formState) !== JSON.stringify(initialForm) : true
  const title = notice
    ? form.editTitle(noticeSummary(notice.content, notice.id))
    : form.createTitle

  function handleSave() {
    if (save.isPending) return
    const content = formState.content.trim()
    if (!content) {
      setContentError(page.validation.contentRequired)
      return
    }
    if (noticeContentLength(content) > NOTICE_CONTENT_MAX_LENGTH) {
      setContentError(page.validation.contentTooLong)
      return
    }
    setContentError(null)
    save.mutate({ content, is_pinned: formState.is_pinned })
  }

  return (
    <Drawer
      open={props.open}
      onOpenChange={(next) => {
        if (!next) props.onClose()
      }}
      title={title}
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
          label={form.content}
          htmlFor="system-notice-content"
          error={contentError}
          hint={
            <span className="flex flex-wrap items-center justify-between gap-2">
              <span>{form.contentHint}</span>
              <span className="shrink-0 tabular-nums">
                {form.contentCount(
                  noticeContentLength(formState.content),
                  NOTICE_CONTENT_MAX_LENGTH,
                )}
              </span>
            </span>
          }
        >
          <TextArea
            id="system-notice-content"
            rows={12}
            value={formState.content}
            placeholder={form.contentPlaceholder}
            invalid={Boolean(contentError)}
            onChange={(event) => {
              setFormState((current) => ({ ...current, content: event.target.value }))
              if (contentError) setContentError(null)
            }}
          />
        </Field>

        <Switch
          checked={formState.is_pinned}
          onCheckedChange={(next) =>
            setFormState((current) => ({ ...current, is_pinned: next }))
          }
          label={form.pinned}
          description={form.pinnedHint}
        />
      </div>
    </Drawer>
  )
}
