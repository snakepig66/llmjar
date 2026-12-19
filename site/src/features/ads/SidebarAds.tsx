import { useQuery } from '@tanstack/react-query'
import { useEffect, useState } from 'react'

import { sidebarAdsQuery } from './api'
import {
  dismissSidebarAdsForDay,
  isSidebarAdsDismissedForDay,
  shanghaiDayKey,
  subscribeSidebarAdsDismissal,
} from './dismissal'
import { SidebarAdsView } from './SidebarAdsView'

/**
 * 公开侧栏广告位：读取 GET /api/sidebar-ads（匿名、5 分钟缓存），失败/加载
 * 时静默不渲染，不阻塞页面；关闭后按 Asia/Shanghai 自然日记忆，当天不再展示。
 * 在控制台侧栏底部与宽屏站点右侧 rail 各挂载一次。
 */
export function SidebarAds({ className }: { className?: string }) {
  const today = shanghaiDayKey()
  const [dismissedDay, setDismissedDay] = useState<string | null>(() => {
    const currentDay = shanghaiDayKey()
    return isSidebarAdsDismissedForDay(currentDay) ? currentDay : null
  })
  const dismissedToday = dismissedDay === today
  const ads = useQuery({
    ...sidebarAdsQuery(),
    enabled: !dismissedToday,
  })

  useEffect(
    () =>
      subscribeSidebarAdsDismissal(() => {
        const currentDay = shanghaiDayKey()
        setDismissedDay(isSidebarAdsDismissedForDay(currentDay) ? currentDay : null)
      }),
    [],
  )

  if (dismissedToday || !ads.data) return null

  function handleDismiss() {
    dismissSidebarAdsForDay(today)
    setDismissedDay(today)
  }

  return <SidebarAdsView ads={ads.data} onDismiss={handleDismiss} className={className} />
}

/**
 * 公共站点宽屏右侧 rail：只在超宽桌面显示，固定贴右，不挤压/遮挡主内容
 * （1680px 以下隐藏；主内容 max-width 1240px 居中，留出的边距足够放下 rail）。
 */
export function PublicSidebarAds() {
  return (
    <div className="pointer-events-none fixed right-4 top-24 z-20 hidden w-[168px] min-[1680px]:block">
      <div className="pointer-events-auto">
        <SidebarAds />
      </div>
    </div>
  )
}
