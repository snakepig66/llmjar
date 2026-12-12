/**
 * 运营后台 · 任务插件。
 *
 * 页面整体是 new-api 原版「任务插件」的移植：代码位于
 * `site/src/legacy/features/task-plugins`，这里只做站点外壳与鉴权/i18n 的桥接。
 * 原版只对超级管理员开放，这里同样只对 root 开放。
 */

import { QueryClientProvider, useQueryClient } from '@tanstack/react-query'
import { createFileRoute, redirect } from '@tanstack/react-router'
import {
  Component,
  lazy,
  Suspense,
  useMemo,
  type ComponentType,
  type ReactNode,
} from 'react'
import { I18nextProvider } from 'react-i18next'
import { Toaster } from 'sonner'

import { ROLE_ROOT_USER, getSession } from '@/lib/auth'

import { taskPluginsSearchSchema } from '@/legacy/features/task-plugins/lib/plugin-kinds'
import { legacyI18n } from '@/legacy/i18n'
import { syncLegacyAuthFromSite } from '@/legacy/lib/session-bridge'
import { useAuthStore } from '@/legacy/stores/auth-store'

function loadLegacyTaskPlugins() {
  return import('@/legacy/features/task-plugins').then((mod) => ({
    default: mod.TaskPlugins as ComponentType,
  }))
}

/** Retry once on a failed chunk load (e.g. right after a deploy). */
const LegacyTaskPlugins = lazy(() =>
  loadLegacyTaskPlugins().catch(
    () =>
      new Promise<{ default: ComponentType }>((resolve, reject) => {
        setTimeout(() => loadLegacyTaskPlugins().then(resolve, reject), 1500)
      })
  )
)

class LegacyErrorBoundary extends Component<
  { children: ReactNode },
  { failed: boolean }
> {
  state = { failed: false }
  static getDerivedStateFromError() {
    return { failed: true }
  }
  render() {
    if (this.state.failed) {
      return (
        <div className='text-meta text-ink-3 p-6'>
          任务插件加载失败。
          <button
            type='button'
            className='text-brand ml-2 underline'
            onClick={() => window.location.reload()}
          >
            重新加载
          </button>
        </div>
      )
    }
    return this.props.children
  }
}

export const Route = createFileRoute('/console/ops/task-plugins')({
  beforeLoad: () => {
    const role = getSession()?.user?.role ?? 0
    if (role < ROLE_ROOT_USER) {
      throw redirect({ to: '/console', replace: true })
    }
  },
  validateSearch: taskPluginsSearchSchema,
  component: TaskPluginsPage,
})

function TaskPluginsPage() {
  const queryClient = useQueryClient()
  const session = getSession()

  useMemo(() => {
    syncLegacyAuthFromSite(useAuthStore.getState().auth, {
      accessToken: session?.accessToken ?? '',
      accessExpiresAt: session?.accessExpiresAt ?? 0,
      sid: session?.sid ?? '',
      user: session?.user ?? null,
    })
  }, [session])

  return (
    <I18nextProvider i18n={legacyI18n}>
      <QueryClientProvider client={queryClient}>
        <div className='flex min-h-0 flex-1 flex-col'>
          <LegacyErrorBoundary>
            <Suspense
              fallback={
                <div className='text-meta text-ink-3 p-6'>
                  正在加载任务插件…
                </div>
              }
            >
              <LegacyTaskPlugins />
            </Suspense>
          </LegacyErrorBoundary>
        </div>
        <Toaster position='top-center' richColors closeButton />
      </QueryClientProvider>
    </I18nextProvider>
  )
}
