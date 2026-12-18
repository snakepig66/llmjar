import { describe, expect, it, vi } from 'vitest'

const authMocks = vi.hoisted(() => ({
  ensureAuth: vi.fn(),
}))

vi.mock('@/lib/auth', () => ({
  ensureAuth: authMocks.ensureAuth,
}))

import { Route } from '../playground'

type BeforeLoad = (ctx: { location: { href: string } }) => Promise<void>

const beforeLoad = Route.options.beforeLoad as unknown as BeforeLoad

describe('playground route guard', () => {
  it('redirects an unauthenticated visitor to login with the playground path', async () => {
    authMocks.ensureAuth.mockResolvedValue(false)
    let thrown: unknown
    try {
      await beforeLoad({ location: { href: '/playground' } })
    } catch (error) {
      thrown = error
    }

    expect(thrown).toBeInstanceOf(Response)
    const response = thrown as Response & { options?: Record<string, unknown> }
    expect(response.options).toMatchObject({
      to: '/login',
      search: { redirect: '/playground' },
      replace: true,
    })
  })

  it('lets an authenticated visitor through', async () => {
    authMocks.ensureAuth.mockResolvedValue(true)
    await expect(beforeLoad({ location: { href: '/playground' } })).resolves.toBeUndefined()
  })
})
