/**
 * 广告素材展示（买家订单摘要与运营审核抽屉共用）。
 *
 * 素材地址只作为受限属性/文本渲染：仅 http(s) 或站内 / 路径可成为 <img src>
 * 或可点击链接；javascript:/data:/协议相对地址等一律按纯文本展示并标注不安全，
 * 不拼 HTML、不写入日志或 URL。
 */

import { cn } from '@/lib/cn'

import { isSafeAdUrl } from './api'

export interface AdMaterialsLabels {
  image: string
  target: string
  text: string
  unsafeImage: string
  unsafeTarget: string
  noImage: string
  noText: string
  noTarget: string
  openTarget: string
}

export interface AdMaterialsViewProps {
  kind: string
  imageUrl: string
  targetUrl: string
  text: string
  labels: AdMaterialsLabels
  compact?: boolean
}

export function AdMaterialsView(props: AdMaterialsViewProps) {
  const image = props.imageUrl.trim()
  const target = props.targetUrl.trim()
  const text = props.text.trim()
  const labels = props.labels
  const targetNode =
    target === '' ? (
      <span className="break-all text-ink-3">{labels.noTarget}</span>
    ) : isSafeAdUrl(target) ? (
      <a
        href={target}
        target="_blank"
        rel="noopener noreferrer"
        title={labels.openTarget}
        className="break-all text-brand-ink hover:underline"
      >
        {target}
      </a>
    ) : (
      <span className="break-all text-ink-2">
        <span className="text-warn">{labels.unsafeTarget}</span> {target}
      </span>
    )

  if (props.kind === 'image') {
    const imageNode =
      image === '' ? (
        <span className="text-ink-3">{labels.noImage}</span>
      ) : isSafeAdUrl(image) ? (
        props.compact ? (
          <span className="break-all text-ink-2">{image}</span>
        ) : (
          <img
            src={image}
            alt={labels.image}
            className="mt-1 max-h-48 w-auto max-w-full rounded-md border border-line object-contain"
          />
        )
      ) : (
        <span className="break-all text-ink-2">
          <span className="text-warn">{labels.unsafeImage}</span> {image}
        </span>
      )

    if (props.compact) {
      return (
        <div className="max-w-[240px] space-y-1 text-meta leading-5">
          <div>{imageNode}</div>
          <div>{targetNode}</div>
        </div>
      )
    }

    return (
      <div className="min-w-0 space-y-3 text-meta leading-5">
        <div>
          <div className="text-caption text-ink-3">{labels.image}</div>
          <div className="mt-0.5">{imageNode}</div>
        </div>
        <div>
          <div className="text-caption text-ink-3">{labels.target}</div>
          <div className="mt-0.5">{targetNode}</div>
        </div>
      </div>
    )
  }

  const textNode = (
    <span
      className={cn(
        'break-words whitespace-pre-wrap',
        text === '' ? 'text-ink-3' : 'text-ink',
      )}
    >
      {text === '' ? labels.noText : text}
    </span>
  )

  if (props.compact) {
    return (
      <div className="max-w-[240px] space-y-1 text-meta leading-5">
        <div>{textNode}</div>
        <div>{targetNode}</div>
      </div>
    )
  }

  return (
    <div className="min-w-0 space-y-3 text-meta leading-5">
      <div>
        <div className="text-caption text-ink-3">{labels.text}</div>
        <div className="mt-0.5 text-body leading-6">{textNode}</div>
      </div>
      <div>
        <div className="text-caption text-ink-3">{labels.target}</div>
        <div className="mt-0.5">{targetNode}</div>
      </div>
    </div>
  )
}
