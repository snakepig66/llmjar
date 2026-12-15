import { createFileRoute } from '@tanstack/react-router'

import { legacyRedirectComponent } from '../-legacy-redirect'

/**
 * @deprecated Legacy compatibility shell — 旧节假日日历 已迁移到 `/console/ops/tools`。
 * Removal policy: see routes/-legacy-redirect.tsx.
 */
export const Route = createFileRoute('/admin/holidays')({
  component: legacyRedirectComponent('/console/ops/tools'),
})
