import {
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  type RouteComponent,
} from '@tanstack/react-router'
import { cleanup, render, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'

import { Route as adminChannelModels } from './admin/channel-models'
import { Route as adminHolidays } from './admin/holidays'
import { Route as adminIndex } from './admin/index'
import { Route as adminListings } from './admin/listings'
import { Route as adminPayouts } from './admin/payouts'
import { Route as adminPerCallPrices } from './admin/per-call-prices'
import { Route as adminPool } from './admin/pool'
import { Route as adminPrices } from './admin/prices'
import { Route as adminTools } from './admin/tools'
import { Route as consoleOnboarding } from './console/onboarding'
import { Route as plaza } from './plaza'
import { SellerLegacyRedirect } from './seller'

afterEach(() => {
  cleanup()
})

type FileRouteLike = { options: { component?: RouteComponent } }

function shellComponent(route: unknown): RouteComponent {
  const component = (route as FileRouteLike).options.component
  if (!component) throw new Error('shell route has no component')
  return component
}

/** Loose search passthrough so dummy targets accept any redirect params. */
const passthroughSearch = (search: Record<string, unknown>) => search

/**
 * Mounts a shell component at `from` inside a minimal memory router whose
 * other routes are dummies, then returns the router so the final location
 * can be asserted. This mirrors how the production shells behave without
 * pulling real target pages (and their data dependencies) into the test.
 */
async function renderRedirect(component: RouteComponent, from: string) {
  const rootRoute = createRootRoute()
  const shellRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: from,
    component,
  })
  const catchAll = createRoute({
    getParentRoute: () => rootRoute,
    path: '$',
    validateSearch: passthroughSearch,
    component: () => null,
  })
  const router = createRouter({
    routeTree: rootRoute.addChildren([shellRoute, catchAll]),
    history: createMemoryHistory({ initialEntries: [from] }),
  })
  render(<RouterProvider router={router} />)
  return router
}

describe('legacy admin/seller redirect shells', () => {
  const adminCases: Array<[string, unknown, string]> = [
    ['/admin', adminIndex, '/console/ops/pricing'],
    ['/admin/channel-models', adminChannelModels, '/console/ops/models'],
    ['/admin/holidays', adminHolidays, '/console/ops/tools'],
    ['/admin/listings', adminListings, '/console/ops/review'],
    ['/admin/payouts', adminPayouts, '/console/ops/review/payouts'],
    ['/admin/per-call-prices', adminPerCallPrices, '/console/ops/pricing/per-call'],
    ['/admin/pool', adminPool, '/console/ops/models'],
    ['/admin/prices', adminPrices, '/console/ops/pricing'],
    ['/admin/tools', adminTools, '/console/ops/tools/reversal'],
    ['/console/onboarding', consoleOnboarding, '/console/listings'],
  ]

  it.each(adminCases)('%s redirects to %s', async (from, route, to) => {
    const router = await renderRedirect(shellComponent(route), from)
    await waitFor(() => {
      expect(router.state.location.pathname).toBe(to)
    })
  })

  it('/plaza redirects to /models with the official filter preselected', async () => {
    const router = await renderRedirect(shellComponent(plaza), '/plaza')
    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/models')
    })
    expect(router.state.location.search).toEqual({ official: true })
  })
})

describe('/seller legacy mapping', () => {
  async function renderSellerAt(path: string) {
    const rootRoute = createRootRoute()
    const sellerRoute = createRoute({
      getParentRoute: () => rootRoute,
      path: '/seller',
      component: SellerLegacyRedirect,
    })
    const splat = createRoute({
      getParentRoute: () => sellerRoute,
      path: '$',
      component: () => null,
    })
    const catchAll = createRoute({
      getParentRoute: () => rootRoute,
      path: '$',
      validateSearch: passthroughSearch,
      component: () => null,
    })
    const router = createRouter({
      routeTree: rootRoute.addChildren([sellerRoute.addChildren([splat]), catchAll]),
      history: createMemoryHistory({ initialEntries: [path] }),
    })
    render(<RouterProvider router={router} />)
    return router
  }

  const sellerCases: Array<[string, string]> = [
    ['/seller/listings/new', '/console/listings/new'],
    ['/seller/listings/abc123', '/console/listings/abc123'],
    ['/seller/listings', '/console/listings'],
    ['/seller/payouts', '/console/earnings'],
    ['/seller/onboarding', '/console/onboarding'],
    ['/seller/unknown-deep-path', '/console'],
  ]

  it.each(sellerCases)('%s redirects to %s', async (from, to) => {
    const router = await renderSellerAt(from)
    await waitFor(() => {
      expect(router.state.location.pathname).toBe(to)
    })
  })

  it('/seller/records redirects to /console/records with the sales view', async () => {
    const router = await renderSellerAt('/seller/records')
    await waitFor(() => {
      expect(router.state.location.pathname).toBe('/console/records')
    })
    expect(router.state.location.search).toEqual({ view: 'sales' })
  })
})
