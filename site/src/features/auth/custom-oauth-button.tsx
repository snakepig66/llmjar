import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'

import { copy } from '@/copy'
import { cn } from '@/lib/cn'

import { startCustomOAuthLogin, systemStatusQuery, type CustomOAuthProviderInfo } from './api'
import { OAuthProviderMark } from './oauth-provider-icon'

/**
 * Dedicated buttons already cover these provider slugs (Google and GitHub use
 * their own handshakes, LinuxDO uses the built-in route). Custom providers that
 * reuse a reserved built-in slug are rejected by the backend, but the filter
 * keeps the login page from rendering a duplicate button defensively.
 */
const DEDICATED_SLUGS = new Set(['google', 'github', 'linuxdo'])

export interface CustomOAuthButtonsProps {
  redirectTo: string
  onError: (message: string) => void
  className?: string
  aff?: string
}

/**
 * Login buttons for admin-configured custom OAuth providers.
 *
 * GET /api/status only includes enabled providers (controller/misc.go), so no
 * disabled state is shown here: an empty list means nothing is rendered at all,
 * matching "无启用提供方时不渲染空区域". Each click starts the same handshake
 * as the Google button: POST /oauth/state, then redirect to the configured
 * authorization endpoint with state/pkce-free code flow and return to
 * /oauth/<slug>, which exchanges code+state via /api/oauth/:provider.
 */
export function CustomOAuthButtons(props: CustomOAuthButtonsProps) {
  const status = useQuery(systemStatusQuery())
  const [startingSlug, setStartingSlug] = useState<string | null>(null)
  const providers = [...(status.data?.custom_oauth_providers ?? [])]
    .filter(
      (provider) =>
        Boolean(provider.slug) &&
        !DEDICATED_SLUGS.has(provider.slug.trim().toLowerCase()),
    )
    // GET /status iterates a Go map, so its order is random; id keeps the
    // buttons in the same order as the admin list.
    .sort((left, right) => left.id - right.id)

  if (providers.length === 0) return null

  async function handleClick(provider: CustomOAuthProviderInfo) {
    if (startingSlug !== null) return
    const name = provider.name?.trim() || provider.slug
    setStartingSlug(provider.slug)
    try {
      await startCustomOAuthLogin(provider, props.redirectTo, props.aff)
    } catch (error) {
      setStartingSlug(null)
      props.onError(
        error instanceof Error && error.message
          ? error.message
          : copy.pages.login.customOAuthFailed(name),
      )
    }
  }

  return (
    <div className={cn('space-y-3', props.className)}>
      {providers.map((provider) => {
        const name = provider.name?.trim() || provider.slug
        const starting = startingSlug === provider.slug
        return (
          <button
            key={provider.slug}
            type="button"
            onClick={() => void handleClick(provider)}
            disabled={startingSlug !== null}
            className={cn(
              'inline-flex h-12 w-full items-center justify-center gap-2 rounded-xl border border-line bg-surface/70 px-5 text-body font-medium text-ink transition-colors',
              'hover:bg-brand/[0.06] disabled:cursor-not-allowed disabled:opacity-50',
            )}
          >
            <OAuthProviderMark icon={provider.icon} name={name} />
            {starting
              ? copy.pages.login.customOAuthStarting(name)
              : copy.pages.login.customOAuth(name)}
          </button>
        )
      })}
    </div>
  )
}
