import { describe, expect, it, vi } from 'vitest'

const authMocks = vi.hoisted(() => ({ getSession: vi.fn() }))

vi.mock('@/lib/auth', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/auth')>()
  return { ...actual, getSession: authMocks.getSession }
})

import { Route } from '../direct-ip'

type BeforeLoad = () => void

const beforeLoad = Route.options.beforeLoad as unknown as BeforeLoad

describe('IP direct connection ops route guard', () => {
  it('redirects a non-root administrator to the console', () => {
    authMocks.getSession.mockReturnValue({ user: { role: 10 } })
    let thrown: unknown
    try {
      beforeLoad()
    } catch (error) {
      thrown = error
    }

    expect(thrown).toBeInstanceOf(Response)
    const response = thrown as Response & { options?: Record<string, unknown> }
    expect(response.options).toMatchObject({ to: '/console', replace: true })
  })

  it('lets a root administrator through', () => {
    authMocks.getSession.mockReturnValue({ user: { role: 100 } })
    expect(beforeLoad()).toBeUndefined()
  })
})
