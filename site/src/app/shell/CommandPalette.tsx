import { useQuery } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { useEffect, useMemo, useRef, useState } from 'react'

import { copy } from '@/copy'
import { isOnSale, squareModelsQuery } from '@/features/market/api'
import { vendorLabel } from '@/features/market/vendors'
import { useAuth } from '@/lib/auth'
import { cn } from '@/lib/cn'
import { formatYuan } from '@/lib/money'

import { consoleGroups } from './console-nav'

interface PaletteItem {
  id: string
  group: '页面' | '控制台' | '模型'
  label: string
  hint?: string
  keywords?: string
  to: string
  params?: Record<string, string>
  search?: Record<string, unknown>
}

const PUBLIC_ITEMS: PaletteItem[] = [
  { id: 'pub-home', group: '页面', label: copy.nav.home, hint: '门户与快速接入', to: '/' },
  { id: 'pub-plaza', group: '页面', label: copy.nav.plaza, hint: '平台自营模型，开箱即用', keywords: 'plaza official 官方', to: '/models', search: { official: true } },
  { id: 'pub-models', group: '页面', label: copy.nav.models, hint: '全网模型价格与渠道对比', keywords: '广场 plaza', to: '/models' },
  { id: 'pub-playground', group: '页面', label: copy.nav.playground, hint: '多轮对话调试官方在售模型', keywords: 'playground chat 对话 调试 试用', to: '/playground' },
  { id: 'pub-leader', group: '页面', label: copy.nav.leaderboard, hint: '调用量与响应排行', to: '/leaderboard' },
  { id: 'pub-notices', group: '页面', label: copy.footer.notices, hint: '平台维护、规则调整与重要通知', keywords: 'notices 公告 通知 维护', to: '/notices' },
  { id: 'pub-docs', group: '页面', label: copy.nav.docs, hint: 'SDK、接口协议与计费规则', to: '/docs' },
  { id: 'pub-about', group: '页面', label: copy.footer.trust, hint: '验真、巡检、零扣费与 T+7 结算机制', keywords: 'about 安全 验真', to: '/about' },
  { id: 'pub-share', group: '页面', label: copy.nav.seller, hint: '共享闲置算力额度赚取收益', to: '/share' },
]

export interface CommandPaletteProps {
  open: boolean
  onOpenChange: (open: boolean) => void
}

/**
 * Global command & model spotlight (`⌘K` / `Ctrl+K`) built on native `<dialog>`.
 * Uses `showModal()` for native top-layer promotion, inert page backdrop,
 * focus containment, and `Esc` dismissal, plus the `closedby="any"` fallback
 * from the modern-web-guidance dialog specification.
 */
export function CommandPalette({ open, onOpenChange }: CommandPaletteProps) {
  const { isLoggedIn, isAdmin, isRoot } = useAuth()
  const navigate = useNavigate()
  const dialogRef = useRef<HTMLDialogElement | null>(null)
  const inputRef = useRef<HTMLInputElement | null>(null)
  const pressedOutsideRef = useRef(false)
  const [query, setQuery] = useState('')
  const [activeIndex, setActiveIndex] = useState(0)

  const models = useQuery({ ...squareModelsQuery(), enabled: open })

  const items = useMemo<PaletteItem[]>(() => {
    const q = query.trim().toLowerCase()
    const list: PaletteItem[] = [...PUBLIC_ITEMS]

    if (isLoggedIn) {
      for (const group of consoleGroups({ sellerActive: true, isAdmin, isRoot })) {
        for (const item of group.items) {
          // Playground is already a public entry above; skip the console copy.
          if (list.some((existing) => existing.to === item.to)) continue
          list.push({
            id: `con-${item.to}-${item.label}`,
            group: '控制台',
            label: item.label,
            hint: group.label ?? '控制台',
            to: item.to,
            search: item.search,
          })
        }
      }
    }

    const modelRows = (models.data ?? [])
      .filter(isOnSale)
      .slice(0, q ? 40 : 6)

    for (const model of modelRows) {
      const origin = model.origin_vendor || model.vendor || ''
      const priceMicro = model.prices.flat?.input_micro_per_mtok
      const priceText =
        model.buyer_price_source !== 'official' && priceMicro !== undefined
          ? `${formatYuan(priceMicro)} / M`
          : undefined
      list.push({
        id: `mod-${model.model}`,
        group: '模型',
        label: model.model,
        hint: [vendorLabel(origin), priceText].filter(Boolean).join(' · '),
        keywords: `${origin} ${model.vendor}`,
        to: '/models/$id',
        params: { id: model.model },
      })
    }

    if (!q) return list.slice(0, 14)

    return list
      .filter((item) => {
        const hay = `${item.label} ${item.hint ?? ''} ${item.keywords ?? ''} ${item.group}`.toLowerCase()
        return hay.includes(q)
      })
      .slice(0, 16)
  }, [isAdmin, isLoggedIn, models.data, query])

  useEffect(() => {
    setActiveIndex(0)
  }, [query, open])

  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return

    if (open) {
      if (!dialog.open) {
        if (typeof dialog.showModal === 'function') {
          dialog.showModal()
        } else {
          dialog.setAttribute('open', '')
        }
      }
      setQuery('')
      window.requestAnimationFrame(() => inputRef.current?.focus())
    } else if (dialog.open) {
      if (typeof dialog.close === 'function') {
        dialog.close()
      } else {
        dialog.removeAttribute('open')
      }
    }
  }, [open])

  function selectItem(item: PaletteItem) {
    onOpenChange(false)
    void navigate({
      to: item.to as '/',
      ...(item.params ? { params: item.params as never } : {}),
      ...(item.search ? { search: item.search as never } : {}),
    })
  }

  function isOutsideDialog(clientX: number, clientY: number, dialog: HTMLDialogElement): boolean {
    const rect = dialog.getBoundingClientRect()
    return clientX < rect.left || clientX > rect.right || clientY < rect.top || clientY > rect.bottom
  }

  return (
    <dialog
      ref={dialogRef}
      aria-label="全局快速跳转与模型搜索"
      {...({ closedby: 'any' } as Record<string, string>)}
      onClose={() => onOpenChange(false)}
      onPointerDown={(event) => {
        if ('closedBy' in HTMLDialogElement.prototype) return
        pressedOutsideRef.current = isOutsideDialog(
          event.clientX,
          event.clientY,
          event.currentTarget,
        )
      }}
      onPointerUp={(event) => {
        if ('closedBy' in HTMLDialogElement.prototype) return
        if (
          pressedOutsideRef.current &&
          isOutsideDialog(event.clientX, event.clientY, event.currentTarget)
        ) {
          onOpenChange(false)
        }
        pressedOutsideRef.current = false
      }}
      className={cn(
        'm-auto w-[min(92dvw,600px)] max-w-none overflow-hidden rounded-2xl border border-line bg-surface p-0 text-ink shadow-[0_28px_70px_-14px_rgba(15,23,42,0.24)]',
        'backdrop:bg-ink/30 backdrop:backdrop-blur-[3px]',
      )}
    >
      <div className="flex items-center gap-3 border-b border-line px-4 py-3.5">
        <svg
          width="18"
          height="18"
          viewBox="0 0 20 20"
          fill="none"
          aria-hidden="true"
          className="shrink-0 text-ink-3"
        >
          <circle cx="9" cy="9" r="6" stroke="currentColor" strokeWidth="1.6" />
          <path d="m13.5 13.5 3.5 3.5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
        </svg>
        <input
          ref={inputRef}
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown') {
              e.preventDefault()
              setActiveIndex((idx) => (items.length === 0 ? 0 : (idx + 1) % items.length))
            } else if (e.key === 'ArrowUp') {
              e.preventDefault()
              setActiveIndex((idx) =>
                items.length === 0 ? 0 : (idx - 1 + items.length) % items.length,
              )
            } else if (e.key === 'Enter' && items[activeIndex]) {
              e.preventDefault()
              selectItem(items[activeIndex])
            }
          }}
          placeholder="搜索模型、导航页面或控制台功能..."
          aria-label="搜索模型或功能"
          className="min-w-0 flex-1 bg-transparent text-body text-ink placeholder:text-ink-3 focus:outline-none"
        />
        <button
          type="button"
          onClick={() => onOpenChange(false)}
          className="shrink-0 rounded-md border border-line bg-bg-soft px-2 py-0.5 text-caption font-medium text-ink-3 hover:text-ink"
        >
          Esc
        </button>
      </div>

      <div className="max-h-[min(62dvh,420px)] overflow-y-auto overscroll-contain p-2">
        {items.length === 0 ? (
          <p className="px-4 py-10 text-center text-meta text-ink-3">
            未找到匹配的页面或模型，试试输入 deepseek、claude 或 密钥
          </p>
        ) : (
          <ul role="listbox" aria-label="匹配结果" className="space-y-0.5">
            {items.map((item, idx) => {
              const selected = idx === activeIndex
              return (
                <li key={item.id}>
                  <button
                    type="button"
                    role="option"
                    aria-selected={selected}
                    onMouseEnter={() => setActiveIndex(idx)}
                    onClick={() => selectItem(item)}
                    className={cn(
                      'flex w-full items-center justify-between gap-3 rounded-lg px-3 py-2.5 text-left transition-colors',
                      selected ? 'bg-brand-soft/80 text-brand-ink' : 'text-ink hover:bg-bg-soft',
                    )}
                  >
                    <div className="flex min-w-0 items-center gap-2.5">
                      <span
                        className={cn(
                          'shrink-0 rounded-md px-1.5 py-0.5 text-caption font-medium',
                          item.group === '模型'
                            ? 'bg-brand/10 text-brand-ink'
                            : item.group === '控制台'
                              ? 'bg-bg-subtle text-ink-2'
                              : 'bg-bg-soft text-ink-3',
                        )}
                      >
                        {item.group}
                      </span>
                      <span className="truncate text-body font-medium">{item.label}</span>
                    </div>
                    {item.hint ? (
                      <span className="shrink-0 truncate text-caption text-ink-3">{item.hint}</span>
                    ) : null}
                  </button>
                </li>
              )
            })}
          </ul>
        )}
      </div>

      <div className="flex items-center justify-between border-t border-line bg-bg-soft/70 px-4 py-2 text-caption text-ink-3">
        <span>↑↓ 选择 · Enter 跳转</span>
        <span>⌘K / Ctrl+K 随时呼出</span>
      </div>
    </dialog>
  )
}

/** Global keyboard shortcut hook (`⌘K` / `Ctrl+K`) returning open state. */
export function useCommandPaletteShortcut() {
  const [open, setOpen] = useState(false)

  useEffect(() => {
    function handleKeyDown(event: KeyboardEvent) {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault()
        setOpen((prev) => !prev)
      }
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [])

  return { open, setOpen }
}
