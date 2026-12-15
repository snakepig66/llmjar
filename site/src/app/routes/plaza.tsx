import { createFileRoute } from '@tanstack/react-router'

import { legacyRedirectComponent } from './-legacy-redirect'

/**
 * @deprecated Legacy compatibility shell. The model market (/models) is the
 * single buyer-facing catalog: it aggregates the same official supply the
 * plaza showed (the official filter) plus shared seller supply, so the two
 * near-identical top entries merged into one.
 * Removal policy: see routes/-legacy-redirect.tsx.
 */
export const Route = createFileRoute('/plaza')({
  component: legacyRedirectComponent('/models', { official: true }),
})
