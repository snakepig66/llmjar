import { Navigate, createFileRoute } from '@tanstack/react-router'

/**
 * Legacy plaza shell. The model market (/models) is the single buyer-facing
 * catalog: it aggregates the same official supply the plaza showed (the
 * official filter) plus shared seller supply, so the two near-identical top
 * entries merged into one. The redirect runs from the component (post-mount)
 * instead of beforeLoad — see routes/seller.tsx for why.
 */
export const Route = createFileRoute('/plaza')({
  component: PlazaLegacyRedirect,
})

export function PlazaLegacyRedirect() {
  return <Navigate to="/models" search={{ official: true }} replace />
}
