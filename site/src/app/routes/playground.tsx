import { createFileRoute, redirect } from '@tanstack/react-router'

import { PlaygroundPage } from '@/features/playground/PlaygroundPage'
import { ensureAuth } from '@/lib/auth'

export const Route = createFileRoute('/playground')({
  beforeLoad: async ({ location }) => {
    const authenticated = await ensureAuth()
    if (!authenticated) {
      throw redirect({
        to: '/login',
        search: { redirect: location.href },
        replace: true,
      })
    }
  },
  component: PlaygroundPage,
})
