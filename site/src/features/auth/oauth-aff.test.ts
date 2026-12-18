import { beforeEach, describe, expect, it, vi } from 'vitest'

import { api } from '@/lib/api'

import {
  buildLinuxDOAuthorizeUrl,
  startGithubLogin,
  startGoogleLogin,
  startLinuxDOLogin,
} from './api'

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>()
  return {
    ...actual,
    api: {
      get: vi.fn(),
      post: vi.fn(),
    },
  }
})

const mockedGet = vi.mocked(api.get)
const mockedPost = vi.mocked(api.post)

/**
 * Referral attribution must survive the OAuth round trip: the register page
 * hands the captured aff code to the handshake start, and the backend stores
 * it in the flow payload so a newly created account is attributed to the
 * inviter. These tests pin the frontend half of that contract.
 */
describe('oauth handshake carries the aff referral code', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    window.sessionStorage.clear()
    // jsdom's window.location.assign cannot be redefined or spied on; it logs
    // a "not implemented" virtual-console line instead of navigating, which is
    // harmless here because the assertions target the handshake POST body.
    mockedPost.mockImplementation(async (path: string) => {
      if (path === '/oauth/state') return { flow_token: 'flow-token' } as never
      return undefined as never
    })
  })

  it('startGithubLogin posts the aff code to /oauth/state when present', async () => {
    mockedGet.mockImplementation(async (path: string) => {
      if (path === '/status') return { github_oauth: true, github_client_id: 'client-123' } as never
      return undefined as never
    })

    await startGithubLogin('/console', 'INVITE42')

    expect(mockedPost).toHaveBeenCalledWith('/oauth/state', {
      provider: 'github',
      intent: 'login',
      aff: 'INVITE42',
    })
  })

  it('startGithubLogin omits the aff field entirely when absent', async () => {
    mockedGet.mockImplementation(async (path: string) => {
      if (path === '/status') return { github_oauth: true, github_client_id: 'client-123' } as never
      return undefined as never
    })

    await startGithubLogin('/console')

    const body = mockedPost.mock.calls.find((call) => call[0] === '/oauth/state')?.[1] as Record<string, unknown>
    expect(body).toEqual({ provider: 'github', intent: 'login' })
    expect('aff' in body).toBe(false)
  })

  it('startGoogleLogin posts the aff code to /oauth/state when present', async () => {
    mockedGet.mockImplementation(async (path: string) => {
      if (path === '/status') {
        return {
          custom_oauth_providers: [
            { slug: 'google', client_id: 'g-client', authorization_endpoint: 'https://accounts.google.com/o/oauth2/v2/auth', scopes: 'openid email' },
          ],
        } as never
      }
      return undefined as never
    })

    await startGoogleLogin('/console', 'INVITE42')

    expect(mockedPost).toHaveBeenCalledWith('/oauth/state', {
      provider: 'google',
      intent: 'login',
      aff: 'INVITE42',
    })
  })

  it('startLinuxDOLogin posts the aff code to /oauth/state when present', async () => {
    mockedGet.mockImplementation(async (path: string) => {
      if (path === '/status') {
        return { linuxdo_oauth: true, linuxdo_client_id: 'ld-client' } as never
      }
      return undefined as never
    })

    await startLinuxDOLogin('/console', 'INVITE42')

    expect(mockedPost).toHaveBeenCalledWith('/oauth/state', {
      provider: 'linuxdo',
      intent: 'login',
      aff: 'INVITE42',
    })
  })

  it('startLinuxDOLogin omits the aff field when absent and refuses a disabled provider', async () => {
    mockedGet.mockImplementation(async (path: string) => {
      if (path === '/status') {
        return { linuxdo_oauth: true, linuxdo_client_id: 'ld-client' } as never
      }
      return undefined as never
    })

    await startLinuxDOLogin('/console')

    const body = mockedPost.mock.calls.find((call) => call[0] === '/oauth/state')?.[1] as
      | Record<string, unknown>
      | undefined
    expect(body).toEqual({ provider: 'linuxdo', intent: 'login' })
    expect('aff' in (body ?? {})).toBe(false)

    mockedGet.mockResolvedValue({ linuxdo_oauth: false } as never)
    mockedPost.mockClear()
    await expect(startLinuxDOLogin('/console')).rejects.toThrow()
    expect(mockedPost).not.toHaveBeenCalled()
  })
})

describe('buildLinuxDOAuthorizeUrl', () => {
  it('builds the LinuxDO authorize URL with response_type, client_id and state', () => {
    const url = new URL(buildLinuxDOAuthorizeUrl('ld-client', 'flow-token'))
    expect(url.origin).toBe('https://connect.linux.do')
    expect(url.pathname).toBe('/oauth2/authorize')
    expect(url.searchParams.get('response_type')).toBe('code')
    expect(url.searchParams.get('client_id')).toBe('ld-client')
    expect(url.searchParams.get('state')).toBe('flow-token')
  })
})
