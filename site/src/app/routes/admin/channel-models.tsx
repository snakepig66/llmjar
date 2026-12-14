import { createFileRoute } from '@tanstack/react-router'

import { legacyRedirectComponent } from '../-legacy-redirect'

/**
 * @deprecated Legacy compatibility shell — 旧渠道模型映射页 已迁移到 `/console/ops/models`。
 * Removal policy: see routes/-legacy-redirect.tsx.
 */
export const Route = createFileRoute('/admin/channel-models')({
  component: legacyRedirectComponent('/console/ops/models'),
})
