import { Navigate, createFileRoute } from '@tanstack/react-router'

export const Route = createFileRoute('/console/onboarding')({
  component: OnboardingRedirect,
})

/** 开通分享 was merged into /console/listings; keep old links working. */
function OnboardingRedirect() {
  return <Navigate to="/console/listings" replace />
}
