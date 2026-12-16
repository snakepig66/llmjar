import { redirect } from '@tanstack/react-router'

import { ROLE_ROOT_USER, getSession } from '@/lib/auth'

/**
 * Route guard for pages whose API endpoints are root-only (marketplace supply,
 * pricing, review, settings). A plain administrator would otherwise see the
 * page render and then fail every request with 403.
 */
export function requireRootRole(): void {
  const role = getSession()?.user?.role ?? 0
  if (role < ROLE_ROOT_USER) {
    throw redirect({ to: '/console', replace: true })
  }
}
