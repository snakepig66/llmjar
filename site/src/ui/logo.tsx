import { useId } from 'react'

import { cn } from '@/lib/cn'

export interface LogoMarkProps {
  /** Square mark size in px. */
  size?: number
  className?: string
  /** Monochrome variant for dark backgrounds (no tile backdrop). */
  mono?: boolean
}

/** Brand mark: obsidian rounded square with cobalt aurora glow, asymmetrical J-vessel, liquid meniscus, and AI spark. */
export function LogoMark({ size = 24, className, mono = false }: LogoMarkProps) {
  const uid = useId().replace(/:/g, '')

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
        <path
          d="M 9.5 15.2 V 18.8 C 9.5 22.7 12.2 25.2 16 25.2 C 19.8 25.2 22.5 22.7 22.5 18.8 V 8.4"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.6"
          strokeLinecap="round"
        />
        <path
          opacity="0.72"
          d="M 12.3 18.8 C 13.7 19.8 14.9 18.3 16.2 18.6 C 17.5 18.9 18.4 19.8 19.7 18.8 C 19.5 21.3 18.0 22.4 16 22.4 C 14.0 22.4 12.5 21.3 12.3 18.8 Z"
        />
        <path d="M 11.6 5.9 Q 12.15 8.65 14.9 9.2 Q 12.15 9.75 11.6 12.5 Q 11.05 9.75 8.3 9.2 Q 11.05 8.65 11.6 5.9 Z" />
      </svg>
    )
  }
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 32 32"
      className={cn('shrink-0 drop-shadow-[0_4px_10px_rgba(15,23,42,0.22)]', className)}
      aria-hidden="true"
    >
      <defs>
        <linearGradient id={`${uid}-bg`} x1="2" y1="0" x2="30" y2="32" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#141C30" />
          <stop offset="52%" stopColor="#0B0F19" />
          <stop offset="100%" stopColor="#13214A" />
        </linearGradient>
        <radialGradient id={`${uid}-glow`} cx="25" cy="26" r="20" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#3B5BFF" stopOpacity="0.46" />
          <stop offset="100%" stopColor="#3B5BFF" stopOpacity="0" />
        </radialGradient>
        <linearGradient id={`${uid}-rim`} x1="0" y1="0" x2="32" y2="32" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#fff" stopOpacity="0.28" />
          <stop offset="60%" stopColor="#fff" stopOpacity="0.06" />
          <stop offset="100%" stopColor="#637DFF" stopOpacity="0.26" />
        </linearGradient>
        <linearGradient id={`${uid}-spark`} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor="#B8CEFF" />
          <stop offset="45%" stopColor="#6B8BFF" />
          <stop offset="100%" stopColor="#3B5BFF" />
        </linearGradient>
      </defs>
      <rect width="32" height="32" rx="9" fill={`url(#${uid}-bg)`} />
      <rect width="32" height="32" rx="9" fill={`url(#${uid}-glow)`} />
      <rect
        x="0.65"
        y="0.65"
        width="30.7"
        height="30.7"
        rx="8.35"
        fill="none"
        stroke={`url(#${uid}-rim)`}
        strokeWidth="1.1"
      />
      <path
        d="M 9.5 15.2 V 18.8 C 9.5 22.7 12.2 25.2 16 25.2 C 19.8 25.2 22.5 22.7 22.5 18.8 V 8.4"
        fill="none"
        stroke="#fff"
        strokeWidth="2.6"
        strokeLinecap="round"
      />
      <path
        fill={`url(#${uid}-spark)`}
        fillOpacity="0.92"
        d="M 12.3 18.8 C 13.7 19.8 14.9 18.3 16.2 18.6 C 17.5 18.9 18.4 19.8 19.7 18.8 C 19.5 21.3 18.0 22.4 16 22.4 C 14.0 22.4 12.5 21.3 12.3 18.8 Z"
      />
      <path
        fill={`url(#${uid}-spark)`}
        d="M 11.6 5.9 Q 12.15 8.65 14.9 9.2 Q 12.15 9.75 11.6 12.5 Q 11.05 9.75 8.3 9.2 Q 11.05 8.65 11.6 5.9 Z"
      />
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
