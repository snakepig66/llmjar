import { cn } from '@/lib/cn'

export interface LogoMarkProps {
  /** Square mark size in px. */
  size?: number
  className?: string
  /** Monochrome variant for dark backgrounds (no blue tile). */
  mono?: boolean
}

/** Brand mark: jewel-cobalt rounded square with glossy top highlight and jar silhouette. */
export function LogoMark({ size = 24, className, mono = false }: LogoMarkProps) {
  if (mono) {
    return (
      <svg
        width={size}
        height={size}
        viewBox="0 0 32 32"
        className={cn('shrink-0', className)}
        aria-hidden="true"
        fill="currentColor"
      >
        <rect x="11.5" y="6.5" width="9" height="3" rx="1.5" />
        <rect
          x="8.75"
          y="11.25"
          width="14.5"
          height="14.5"
          rx="4.5"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.5"
        />
        <circle cx="16" cy="18.5" r="2.75" />
      </svg>
    )
  }
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 32 32"
      className={cn('shrink-0 drop-shadow-[0_4px_10px_rgba(59,91,255,0.28)]', className)}
      aria-hidden="true"
    >
      <defs>
        <linearGradient id="llmjar-mark-bg" x1="0" y1="0" x2="32" y2="32" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#5B7BFF" />
          <stop offset="55%" stopColor="#3B5BFF" />
          <stop offset="100%" stopColor="#2642DF" />
        </linearGradient>
      </defs>
      <rect width="32" height="32" rx="9" fill="url(#llmjar-mark-bg)" />
      <rect x="0.75" y="0.75" width="30.5" height="30.5" rx="8.25" fill="none" stroke="#fff" strokeOpacity="0.28" />
      <rect x="11.5" y="6.5" width="9" height="3" rx="1.5" fill="#fff" />
      <rect
        x="8.75"
        y="11.25"
        width="14.5"
        height="14.5"
        rx="4.5"
        fill="none"
        stroke="#fff"
        strokeWidth="2.5"
      />
      <circle cx="16" cy="18.5" r="2.75" fill="#fff" />
    </svg>
  )
}

export interface LogoProps {
  className?: string
  markSize?: number
  /** Optional quiet suffix rendered after the wordmark. */
  subtitle?: string
  /** White/monochrome wordmark for dark backgrounds. */
  mono?: boolean
}

/** Full wordmark: the jar mark plus "LLMJar". */
export function Logo({ className, markSize = 26, subtitle, mono = false }: LogoProps) {
  return (
    <span className={cn('inline-flex items-center gap-2.5', className)}>
      <LogoMark size={markSize} mono={mono} />
      <span
        className={cn(
          'font-semibold tracking-[-0.03em]',
          mono ? 'text-current' : 'text-ink',
        )}
        style={{ fontSize: `${Math.max(18, Math.round(markSize * 0.85))}px`, lineHeight: 1 }}
      >
        LLM<span className={mono ? 'text-current/80' : 'text-brand'}>Jar</span>
      </span>
      {subtitle ? (
        <span className={cn('text-meta leading-5', mono ? 'text-white/60' : 'text-ink-3')}>
          {subtitle}
        </span>
      ) : null}
    </span>
  )
}
