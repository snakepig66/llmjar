import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'

import { copy } from '@/copy'
import { cn } from '@/lib/cn'

import { startLinuxDOLogin, systemStatusQuery } from './api'

export function LinuxDOMark() {
  return (
    <span
      aria-hidden="true"
      className="inline-flex h-4 w-4 items-center justify-center rounded-[4px] bg-ink text-[9px] font-bold leading-none text-surface"
    >
      LD
    </span>
  )
}

export interface LinuxDOButtonProps {
  redirectTo: string
  onError: (message: string) => void
  className?: string
  aff?: string
}

/**
 * LinuxDO login via the built-in provider. The button stays visible even when
 * the provider is not configured, disabled with an explanation, matching the
 * GitHub and Google buttons.
 */
export function LinuxDOButton({ redirectTo, onError, className, aff }: LinuxDOButtonProps) {
  const status = useQuery(systemStatusQuery())
  const [starting, setStarting] = useState(false)
  const enabled =
    status.data?.linuxdo_oauth === true && Boolean(status.data?.linuxdo_client_id)
  const disabled = starting || status.isLoading || !enabled

  async function handleClick() {
    if (disabled) return
    setStarting(true)
    try {
      await startLinuxDOLogin(redirectTo, aff)
    } catch (error) {
      setStarting(false)
      onError(
        error instanceof Error && error.message
          ? error.message
          : copy.pages.login.linuxdoFailed,
      )
    }
  }

  return (
    <div className={className}>
      <button
        type="button"
        onClick={() => void handleClick()}
        disabled={disabled}
        className={cn(
          'inline-flex h-12 w-full items-center justify-center gap-2 rounded-xl border border-line bg-surface/70 px-5 text-body font-medium text-ink transition-colors',
          'hover:bg-brand/[0.06] disabled:cursor-not-allowed disabled:opacity-50',
        )}
      >
        <LinuxDOMark />
        {starting ? copy.pages.login.linuxdoStarting : copy.pages.login.linuxdo}
      </button>
      {!status.isLoading && !enabled ? (
        <p className="mt-2 text-meta text-ink-3">{copy.pages.login.linuxdoUnavailable}</p>
      ) : null}
    </div>
  )
}
