import { createFileRoute } from '@tanstack/react-router'

import { AnalyticsPage } from '@/features/analytics/components/AnalyticsPage'

export const Route = createFileRoute('/console/analytics')({
  // Login is enforced by the parent /console layout's beforeLoad.
  component: AnalyticsPage,
})
