import { createFileRoute } from '@tanstack/react-router'

import { legacyRedirectComponent } from './-legacy-redirect'

/**
 * Legacy wallet path payment gateways still return to: Waffo defaults to
 * `<ServerAddress>/wallet?show_history=true`, and Stripe's default cancel URL
 * is `<ServerAddress>/wallet`. Send both to the console wallet and keep the
 * pending-order poll running; the watcher stays idle when no order number was
 * remembered (for example after a Stripe cancel).
 *
 * @deprecated Legacy compatibility shell; the wallet lives at /console/wallet.
 */
export const Route = createFileRoute('/wallet')({
  component: legacyRedirectComponent('/console/wallet', {
    page: 1,
    topup: 'returning',
  }),
})
