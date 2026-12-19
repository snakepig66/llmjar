/**
 * 卖家 · 用 SC 移除差评的二次确认弹窗。
 *
 * 复用 ConfirmDialog：写明将消耗的 SC（不退还）、评价会隐藏且不再进入公开
 * 评分、仅差评可移除、每评价仅可移除一次。请求失败时保持弹窗打开并在内部
 * 展示中文错误；SC 余额不足时额外给出前往 SC 商店的链接。
 */

import { Link } from '@tanstack/react-router'

import { copy } from '@/copy'
import { ConfirmDialog, Notice } from '@/ui'
import { formatSC } from '@/features/sc/sc'

import type { ReviewRemovalErrorInfo } from '../errors'

const page = copy.pages.sellerListingEdit.reviews.remove

export interface ReviewRemovalDialogProps {
  open: boolean
  cost: number
  threshold: number
  error: ReviewRemovalErrorInfo | null
  loading: boolean
  onConfirm: () => void
  onClose: () => void
}

export function ReviewRemovalDialog(props: ReviewRemovalDialogProps) {
  const costText = formatSC(props.cost)
  return (
    <ConfirmDialog
      open={props.open}
      title={page.confirmTitle(costText)}
      description={page.confirmLead(costText, props.threshold)}
      confirmLabel={page.confirm}
      cancelLabel={page.cancel}
      loading={props.loading}
      onConfirm={props.onConfirm}
      onClose={props.onClose}
    >
      {props.error ? (
        <Notice tone="warning" title={props.error.message}>
          {props.error.insufficientSC ? (
            <>
              <p>{page.insufficientHint}</p>
              <p className="mt-1">
                <Link
                  to="/console/sc-shop"
                  className="font-medium text-brand underline-offset-4 hover:underline"
                >
                  {page.goScShop}
                </Link>
              </p>
            </>
          ) : null}
        </Notice>
      ) : null}
    </ConfirmDialog>
  )
}
