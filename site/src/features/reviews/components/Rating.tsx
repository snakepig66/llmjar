import { copy } from '@/copy'
import { cn } from '@/lib/cn'

/** 评分保留两位小数：4.5 → "4.50"，0 → "0.00"。 */
export function formatRating(value: number): string {
  if (!Number.isFinite(value)) return '0.00'
  const clamped = Math.max(0, Math.min(5, value))
  return clamped.toFixed(2)
}

function clampedRating(value: number): number {
  if (!Number.isFinite(value)) return 0
  return Math.max(0, Math.min(5, value))
}

/** 五颗星轨道：底层是空星，上层按均分百分比裁切出实星。纯装饰，由外层提供可读文本。 */
function StarTrack({ value }: { value: number }) {
  const percent = `${(clampedRating(value) / 5) * 100}%`
  return (
    <span
      aria-hidden="true"
      className="relative inline-block whitespace-nowrap leading-none tracking-[0.08em]"
    >
      <span className="text-line-strong">★★★★★</span>
      <span
        className="absolute inset-y-0 left-0 overflow-hidden whitespace-nowrap text-warn"
        style={{ width: percent }}
      >
        ★★★★★
      </span>
    </span>
  )
}

export interface RatingStarsProps {
  value: number
  /** 同时展示两位小数的数字（如 "4.50"）。 */
  showValue?: boolean
  className?: string
}

/** 单条评价的星级展示；可访问名称携带精确到两位小数的评分。 */
export function RatingStars(props: RatingStarsProps) {
  const text = formatRating(props.value)
  return (
    <span
      role="img"
      aria-label={copy.pages.reviews.ratingAria(text)}
      className={cn('inline-flex items-center gap-1.5', props.className)}
    >
      <StarTrack value={props.value} />
      {props.showValue ? (
        <span aria-hidden="true" className="tabular-nums text-meta text-ink-2">
          {text}
        </span>
      ) : null}
    </span>
  )
}

export interface RatingBadgeProps {
  average: number
  count: number
  className?: string
}

/**
 * 模型 / 渠道评分徽章：星级 + 两位小数 + 评价数量。没有可见评价时不渲染，
 * 调用方无需重复判断（但列表数据可能缺失字段，调用方仍应传 0）。
 */
export function RatingBadge(props: RatingBadgeProps) {
  if (!(props.count > 0)) return null
  const text = formatRating(props.average)
  return (
    <span
      role="img"
      aria-label={copy.pages.reviews.ratingSummaryAria(text, props.count)}
      className={cn(
        'inline-flex items-center gap-1.5 rounded-full bg-bg-subtle/80 px-2 py-0.5 text-caption leading-none text-ink-2',
        props.className,
      )}
    >
      <StarTrack value={props.average} />
      <span aria-hidden="true" className="tabular-nums font-medium text-ink">
        {text}
      </span>
      <span aria-hidden="true" className="tabular-nums text-ink-3">·</span>
      <span aria-hidden="true" className="tabular-nums text-ink-3">
        {copy.pages.reviews.reviewCount(props.count)}
      </span>
    </span>
  )
}
