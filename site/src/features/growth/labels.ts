/**
 * 成长等级展示辅助。
 */

import { copy } from '@/copy'
import type { GrowthTier } from './types'

/** 等级名称；name 为空时回退到 Lv.{level}。 */
export function growthTierName(tier: Pick<GrowthTier, 'level' | 'name'>): string {
  const name = tier.name.trim()
  return name || copy.pages.consoleGrowth.overview.levelBadge(tier.level)
}

/**
 * 阶梯条目里的等级徽标和名称：name 已经等于 Lv.{level} 时不再重复展示名称。
 */
export function growthTierTitle(tier: GrowthTier): {
  badge: string
  name: string
} {
  const badge = copy.pages.consoleGrowth.overview.levelBadge(tier.level)
  const name = tier.name.trim()
  const duplicate = name.toLowerCase() === badge.toLowerCase()
  return { badge, name: duplicate ? '' : name }
}
