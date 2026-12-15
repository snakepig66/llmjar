import { cleanup, render, screen } from '@testing-library/react'
import {
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
} from '@tanstack/react-router'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, describe, expect, it } from 'vitest'

import { copy } from '@/copy'

import { AboutPage } from './about'

afterEach(() => {
  cleanup()
})

function renderAbout() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  const rootRoute = createRootRoute()
  const aboutRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/about',
    component: AboutPage,
  })
  const modelsRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/models',
    component: () => null,
  })
  const docsRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: '/docs',
    component: () => null,
  })
  const router = createRouter({
    routeTree: rootRoute.addChildren([aboutRoute, modelsRoute, docsRoute]),
    history: createMemoryHistory({ initialEntries: ['/about'] }),
  })
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  )
}

describe('/about trust page', () => {
  it('renders the title and all four defense layers', async () => {
    renderAbout()
    const page = copy.pages.about
    expect(await screen.findByText(page.title)).toBeTruthy()
    for (const layer of page.layers) {
      expect(screen.getByText(layer.title)).toBeTruthy()
      expect(screen.getByText(layer.body)).toBeTruthy()
    }
    expect(screen.getByRole('link', { name: page.ctaModels })).toBeTruthy()
    expect(screen.getByRole('link', { name: page.ctaDocs })).toBeTruthy()
  })

  it('pins the canary thresholds and the T+7 escrow in the copy', () => {
    const layers = copy.pages.about.layers
    expect(layers).toHaveLength(4)
    // These numbers mirror marketplace/jobs.go canary constants and the
    // ledger's T+7 maturity; if the backend changes, the page must follow.
    expect(layers[1].body).toContain('24 小时')
    expect(layers[1].body).toContain('20 笔')
    expect(layers[1].body).toContain('98%')
    expect(layers[3].body).toContain('7 天')
  })
})
