/**
 * 评价图片缩略图：只把 https 链接渲染成外链与图片，防止 javascript:/http:
 * 等地址进入 href/src；新窗口打开并带 noopener/noreferrer，链接不传递来源页。
 */

import { copy } from '@/copy'
import { cn } from '@/lib/cn'

import { safeReviewImages } from '../validation'

export interface ReviewImagesProps {
  images?: string[]
  /** sm 用于表格行，md 用于详情页与评价列表。 */
  size?: 'sm' | 'md'
  className?: string
}

const sizeClass: Record<'sm' | 'md', string> = {
  sm: 'h-12 w-12',
  md: 'h-20 w-20',
}

export function ReviewImages(props: ReviewImagesProps) {
  const images = safeReviewImages(props.images)
  if (images.length === 0) return null
  return (
    <ul
      aria-label={copy.pages.reviews.imagesTitle}
      className={cn('flex flex-wrap gap-2', props.className)}
    >
      {images.map((url, index) => (
        <li key={`${url}-${index}`}>
          <a
            href={url}
            target="_blank"
            rel="noopener noreferrer nofollow"
            className="block overflow-hidden rounded-md border border-line bg-bg-subtle transition-colors hover:border-line-strong"
          >
            <img
              src={url}
              alt={copy.pages.reviews.imageAlt(index + 1)}
              loading="lazy"
              referrerPolicy="no-referrer"
              className={cn('object-cover', sizeClass[props.size ?? 'md'])}
            />
          </a>
        </li>
      ))}
    </ul>
  )
}
