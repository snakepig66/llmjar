import { Navigate } from '@tanstack/react-router'

/**
 * Shared mount-time redirect for legacy compatibility shells.
 *
 * Every retired URL (`/admin/*`, `/seller/*`, `/plaza`, `/console/onboarding`)
 * keeps working by rendering this component, which navigates to the current
 * location of the page after mount. The redirect deliberately runs post-mount
 * instead of in `beforeLoad`: a redirect thrown during the initial route load
 * is occasionally swallowed by the router (P2-1 blank page), while a
 * mount-time navigation is not.
 *
 * Deprecation policy: these shells stay as long as external bookmarks and
 * shared links may still reference them. A shell becomes a removal candidate
 * once access logs show no hits on its legacy path for a full quarter; until
 * then the cost of keeping it is one file with three meaningful lines.
 */
export function LegacyRedirect({ to, search }: { to: string; search?: Record<string, unknown> }) {
  return <Navigate to={to} search={search} replace />
}

export function legacyRedirectComponent(to: string, search?: Record<string, unknown>) {
  return function LegacyRedirectRoute() {
    return <LegacyRedirect to={to} search={search} />
  }
}
