import { useState, type ReactNode } from 'react'

import { copy } from '@/copy'
import { cn } from '@/lib/cn'
import { Icon } from '@/ui'

import { resolveSidebarAds, type SidebarAds } from './api'

export interface SidebarAdsViewProps {
  ads: SidebarAds
  /** 预览/测试可注入当前时间；默认取渲染时的 Date.now()。 */
  nowMs?: number
  /** 传入时显示关闭按钮；运营预览不传入。 */
  onDismiss?: () => void
  className?: string
}

function isExternalAdUrl(url: string): boolean {
  return /^https?:\/\//i.test(url)
}

function AdLink({
  href,
  className,
  children,
}: {
  href: string
  className?: string
  children: ReactNode
}) {
  if (isExternalAdUrl(href)) {
    return (
      <a
        href={href}
        target="_blank"
        rel="noopener noreferrer"
        title={copy.ads.external}
        className={className}
      >
        {children}
      </a>
    )
  }
  return (
    <a href={href} className={className}>
      {children}
    </a>
  )
}

/**
 * 侧栏广告的纯展示组件，公开侧栏与运营预览共用。
 *
 * 图片加载失败时隐藏对应槽位；图片槽有跳转链接时整张图可点；文字槽可带
 * 链接；空槽且标记 rentable 时显示「招租 · 虚位以待」占位（不带链接）。
 * 没有任何可展示内容时返回 null，不占位。所有内容只作为文本/属性渲染。
 */
export function SidebarAdsView(props: SidebarAdsViewProps) {
  const [failedImages, setFailedImages] = useState<ReadonlySet<string>>(() => new Set<string>())
  const resolved = resolveSidebarAds(props.ads, props.nowMs)
  const images = resolved.images.filter(
    (cell) => cell.kind === 'rentable' || !failedImages.has(cell.image),
  )
  const hasAny = images.length > 0 || resolved.texts.length > 0
  if (!hasAny) return null

  function markImageFailed(src: string) {
    setFailedImages((current) => {
      if (current.has(src)) return current
      const next = new Set(current)
      next.add(src)
      return next
    })
  }

  return (
    <section
      aria-label={copy.ads.region}
      className={cn('rounded-xl border border-line bg-surface/90 p-3', props.className)}
    >
      <div className="mb-2 flex items-center justify-between gap-2 px-0.5">
        <p className="text-caption font-medium uppercase tracking-[0.12em] text-ink-3">
          {copy.ads.title}
        </p>
        {props.onDismiss ? (
          <button
            type="button"
            onClick={props.onDismiss}
            aria-label={copy.ads.close}
            className="grid h-6 w-6 shrink-0 place-items-center rounded-full text-ink-3 transition-colors hover:bg-bg-soft hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
          >
            <Icon name="close" size={11} />
          </button>
        ) : null}
      </div>

      {images.length > 0 ? (
        <ul className="space-y-2">
          {images.map((cell) => {
            if (cell.kind === 'rentable') {
              return (
                <li key={cell.slot}>
                  <div className="grid min-h-16 place-items-center rounded-lg border border-dashed border-line-strong bg-bg-soft/60 px-2 py-3 text-center text-caption leading-5 text-ink-3">
                    {copy.ads.rentable}
                  </div>
                </li>
              )
            }

            const slotIndex = Number(cell.slot.slice(-1))
            const image = (
              <img
                src={cell.image}
                alt={copy.ads.imageAlt(slotIndex)}
                loading="lazy"
                decoding="async"
                onError={() => markImageFailed(cell.image)}
                className="block h-auto w-full rounded-lg border border-line object-cover"
              />
            )
            return (
              <li key={cell.slot}>
                {cell.url ? (
                  <AdLink
                    href={cell.url}
                    className="block rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
                  >
                    {image}
                  </AdLink>
                ) : (
                  image
                )}
              </li>
            )
          })}
        </ul>
      ) : null}

      {resolved.texts.length > 0 ? (
        <ul className={cn('space-y-1.5', images.length > 0 && 'mt-2')}>
          {resolved.texts.map((cell) => {
            if (cell.kind === 'rentable') {
              return (
                <li key={cell.slot}>
                  <div className="rounded-lg border border-dashed border-line-strong px-3 py-2 text-caption leading-5 text-ink-3">
                    {copy.ads.rentable}
                  </div>
                </li>
              )
            }

            const content = <span className="break-words">{cell.text}</span>
            return (
              <li key={cell.slot}>
                {cell.url ? (
                  <AdLink
                    href={cell.url}
                    className="block rounded-lg bg-bg-soft px-3 py-2 text-meta leading-5 text-ink-2 transition-colors hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
                  >
                    {content}
                  </AdLink>
                ) : (
                  <div className="rounded-lg bg-bg-soft px-3 py-2 text-meta leading-5 text-ink-2">
                    {content}
                  </div>
                )}
              </li>
            )
          })}
        </ul>
      ) : null}
    </section>
  )
}
