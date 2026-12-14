import {
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
} from '@tanstack/react-router'
import { cleanup, render, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'

import { PlazaLegacyRedirect } from './plaza'

afterEach(() => {
  cleanup()
})

/**
 * /plaza merged into the model market: the legacy URL must keep working and
 * land on /models with the official-supply filter preselected, so bookmarks
 * and shared links never 404.
 */
describe('/plaza legacy redirect', () => {
  it('redirects to /models with the official filter', async () => {
    const rootRoute = createRootRoute()
    const plazaRoute = createRoute({
      getParentRoute: () => rootRoute,
      path: '/plaza',
      component: PlazaLegacyRedirect,
    })
    const modelsRoute = createRoute({
      getParentRoute: () => rootRoute,
      path: '/models',
      validateSearch: (search: Record<string, unknown>) => ({
        official: search.official === true,
      }),
      component: () => null,
    })
    const router = createRouter({
      routeTree: rootRoute.addChildren([plazaRoute, modelsRoute]),
      history: createMemoryHistory({ initialEntries: ['/plaza'] }),
    })
    render(<RouterProvider router={router} />)

    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/models')
    })
    expect(router.state.location.search).toEqual({ official: true })
  })
})
