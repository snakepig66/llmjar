import { createFileRoute } from '@tanstack/react-router'

import { legacyRedirectComponent } from '../-legacy-redirect'

/**
 * @deprecated Legacy compatibility shell — 开通分享 已迁移到 `/console/listings`。
 * Removal policy: see routes/-legacy-redirect.tsx.
 */
export const Route = createFileRoute('/console/onboarding')({
  component: legacyRedirectComponent('/console/listings'),
})
