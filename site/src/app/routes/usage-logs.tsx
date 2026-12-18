import { Navigate, createFileRoute } from '@tanstack/react-router'

/**
 * Payment providers return the browser to `<ServerAddress>/usage-logs` after
 * the gateway page. That path belongs to the upstream console, which this
 * site replaces, so send the buyer to the wallet where the credited balance is
 * visible. A failed or still-pending payment is also handled there.
 *
 * The `topup=returning` marker keeps the wallet's return poll running for
 * gateways whose order number was remembered in sessionStorage (Creem);
 * Stripe returns no order number, so the callback settles it in the meantime.
 */
export const Route = createFileRoute('/usage-logs')({
  component: () => (
    <Navigate
      to="/console/wallet"
      search={{ page: 1, topup: 'returning' }}
      replace
    />
  ),
})
