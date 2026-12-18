/**
 * 写 / 修改评价抽屉（买家控制台）。
 *
 * 同一渠道只有一条评价：再次提交由后端按 (listing_id, buyer_user_id) 幂等
 * 更新，已隐藏的评价不会因为作者重新提交而恢复公开。前端先做评分范围、
 * 1000 字与最多 3 个 https 图片链接的校验，提交后失效评价与广场查询，
 * 让详情页评分、可评价渠道和我的评价一起刷新。
 */

import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useState, type FormEvent } from 'react'

import { copy } from '@/copy'
import { Field, Notice } from '@/features/console/components/form'
import {
  Button,
  Drawer,
  Segmented,
  useToast,
} from '@/ui'

import { submitReview, type MyReview } from '../api'
import { reviewErrorMessage } from '../errors'
import {
  contentLength,
  imageUrlsFromText,
  validateReviewDraft,
  type ReviewDraftIssues,
} from '../validation'

const page = copy.pages.consoleReviews
const drawer = page.drawer
const errors = page.errors

const ratingOptions = [1, 2, 3, 4, 5].map((value) => ({
  value: String(value),
  label: copy.pages.reviews.rating(value),
}))

const textareaBase =
  'w-full resize-y rounded-md border border-line-strong bg-surface/85 backdrop-blur-md px-3 py-2 text-ink transition-colors placeholder:text-ink-3 focus:border-brand/60 focus:bg-surface focus:outline-none focus:ring-[3px] focus:ring-brand/20 aria-[invalid=true]:border-danger aria-[invalid=true]:focus:ring-danger/10'

export interface ReviewTarget {
  listingId: number
  model: string
  label?: string
  vendor?: string
  reviewed?: boolean
}

export interface ReviewDrawerProps {
  target: ReviewTarget
  /** 已有评价时预填内容并进入修改模式；没有时按新评价提交。 */
  existing?: MyReview | null
  /** 提交成功后、抽屉关闭前触发；买家页用它回到我的评价第一页。 */
  onSubmitted?: () => void
  onClose: () => void
}

export function ReviewDrawer(props: ReviewDrawerProps) {
  const toast = useToast()
  const queryClient = useQueryClient()
  const listingId = props.existing?.listing_id ?? props.target.listingId
  const model = props.existing?.model || props.target.model

  const [rating, setRating] = useState(props.existing?.rating ?? 5)
  const [content, setContent] = useState(props.existing?.content ?? '')
  const [imageText, setImageText] = useState((props.existing?.images ?? []).join('\n'))
  const [issues, setIssues] = useState<ReviewDraftIssues>({})

  const mutation = useMutation({
    mutationFn: submitReview,
    onSuccess: async (result) => {
      toast.show({
        title: result.created ? drawer.created : drawer.updated,
        tone: 'success',
      })
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['marketplace', 'reviews'] }),
        queryClient.invalidateQueries({ queryKey: ['marketplace', 'square'] }),
      ])
      props.onSubmitted?.()
      props.onClose()
    },
    onError: (error) => {
      toast.show({ title: reviewErrorMessage(error), tone: 'error' })
    },
  })

  function clearIssue(key: keyof ReviewDraftIssues) {
    setIssues((current) => {
      if (!current[key]) return current
      const next = { ...current }
      delete next[key]
      return next
    })
  }

  function submit() {
    if (mutation.isPending) return
    const next = validateReviewDraft({ rating, content, imageText })
    setIssues(next)
    if (next.rating || next.content || next.images) return
    mutation.mutate({
      listing_id: listingId,
      model,
      rating,
      content: content.trim(),
      images: imageUrlsFromText(imageText),
    })
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    submit()
  }

  const ratingError = issues.rating === 'invalid' ? errors.ratingInvalid : undefined
  const contentError = issues.content === 'tooLong' ? errors.contentTooLong : undefined
  let imagesError: string | undefined
  if (issues.images === 'tooMany') imagesError = errors.imagesTooMany
  else if (issues.images === 'invalid') imagesError = errors.imagesInvalid

  const channelLabel =
    props.target.label?.trim() || drawer.channelFallback(listingId)
  const isEdit = Boolean(props.existing) || Boolean(props.target.reviewed)

  return (
    <Drawer
      open
      onOpenChange={(next) => {
        if (!next && !mutation.isPending) props.onClose()
      }}
      title={isEdit ? drawer.editTitle(model) : drawer.createTitle(model)}
      description={drawer.lead}
      width="md"
      footer={
        <>
          <Button
            variant="secondary"
            disabled={mutation.isPending}
            onClick={props.onClose}
          >
            {drawer.cancel}
          </Button>
          <Button type="button" loading={mutation.isPending} onClick={submit}>
            {mutation.isPending ? drawer.submitting : drawer.submit}
          </Button>
        </>
      }
    >
      <div className="space-y-5">
        <div className="glass-inset px-3.5 py-3">
          <div className="text-caption text-ink-3">{drawer.channel}</div>
          <div className="mt-1 text-body text-ink">{channelLabel}</div>
          <div className="mt-0.5 font-mono text-meta text-ink-3">{model}</div>
        </div>

        {isEdit ? <Notice>{drawer.editHint}</Notice> : null}

        <form id="review-form" onSubmit={handleSubmit} noValidate className="space-y-5">
          <Field label={drawer.rating} error={ratingError}>
            <Segmented
              ariaLabel={drawer.ratingAria}
              value={String(rating)}
              options={ratingOptions}
              onChange={(next) => {
                setRating(Number(next))
                clearIssue('rating')
              }}
            />
          </Field>

          <Field
            label={drawer.content}
            htmlFor="review-content"
            hint={drawer.contentHint(contentLength(content.trim()))}
            error={contentError}
          >
            <textarea
              id="review-content"
              rows={6}
              value={content}
              placeholder={drawer.contentPlaceholder}
              aria-invalid={contentError ? true : undefined}
              className={`${textareaBase} text-body leading-6`}
              onChange={(event) => {
                setContent(event.target.value)
                clearIssue('content')
              }}
            />
          </Field>

          <Field
            label={drawer.images}
            htmlFor="review-images"
            hint={drawer.imagesHint}
            error={imagesError}
          >
            <textarea
              id="review-images"
              rows={3}
              spellCheck={false}
              value={imageText}
              placeholder={drawer.imagesPlaceholder}
              aria-invalid={imagesError ? true : undefined}
              className={`${textareaBase} font-mono text-meta leading-6`}
              onChange={(event) => {
                setImageText(event.target.value)
                clearIssue('images')
              }}
            />
          </Field>
        </form>
      </div>
    </Drawer>
  )
}
