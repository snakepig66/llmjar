import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { copy } from '@/copy'
import { api } from '@/lib/api'
import { assignWindowLocation } from '@/lib/navigation'

import {
  buildCustomOAuthAuthorizeUrl,
  startCustomOAuthLogin,
  type CustomOAuthProviderInfo,
} from '../api'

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

vi.mock('@/lib/navigation', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/navigation')>()
  return {
    ...actual,
    assignWindowLocation: vi.fn(),
  }
})

const mockedPost = vi.mocked(api.post)
const mockedAssign = vi.mocked(assignWindowLocation)

const PROVIDER: CustomOAuthProviderInfo = {
  id: 7,
  name: 'Acme SSO',
  slug: 'acme',
  icon: 'OpenAI',
  client_id: 'acme-client',
  authorization_endpoint: 'https://idp.example.com/oauth/authorize?prompt=login',
  scopes: 'openid email profile',
}

describe('buildCustomOAuthAuthorizeUrl', () => {
  it('builds the authorization URL with client_id, callback, response_type, state and scope', () => {
    const url = new URL(
      buildCustomOAuthAuthorizeUrl(PROVIDER, 'flow-token', 'https://app.example.com'),
    )

    expect(url.origin).toBe('https://idp.example.com')
    expect(url.pathname).toBe('/oauth/authorize')
    expect(url.searchParams.get('prompt')).toBe('login')
    expect(url.searchParams.get('client_id')).toBe('acme-client')
    expect(url.searchParams.get('redirect_uri')).toBe(
      'https://app.example.com/oauth/acme',
    )
    expect(url.searchParams.get('response_type')).toBe('code')
    expect(url.searchParams.get('state')).toBe('flow-token')
    expect(url.searchParams.get('scope')).toBe('openid email profile')
  })

  it('omits scope when the provider has no scopes configured', () => {
    const url = new URL(
      buildCustomOAuthAuthorizeUrl(
        { ...PROVIDER, scopes: '  ' },
        'flow-token',
        'https://app.example.com',
      ),
    )

    expect(url.searchParams.has('scope')).toBe(false)
  })
})

describe('startCustomOAuthLogin', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    window.sessionStorage.clear()
    mockedPost.mockResolvedValue({ flow_token: 'flow-token' } as never)
  })

  afterEach(() => {
    window.sessionStorage.clear()
  })

  it('creates the state flow with aff, remembers the redirect and navigates to the provider', async () => {
    await startCustomOAuthLogin(PROVIDER, '/console/records', 'INVITE42')

    expect(mockedPost).toHaveBeenCalledWith('/oauth/state', {
      provider: 'acme',
      intent: 'login',
      aff: 'INVITE42',
    })
    expect(window.sessionStorage.getItem('token-market.oauth.redirect')).toBe(
      '/console/records',
    )

    const assigned = new URL(mockedAssign.mock.calls[0]?.[0] as string)
    expect(assigned.searchParams.get('state')).toBe('flow-token')
    expect(assigned.searchParams.get('redirect_uri')).toBe(
      `${window.location.origin}/oauth/acme`,
    )
    expect(assigned.searchParams.get('scope')).toBe('openid email profile')
  })

  it('omits aff entirely when no referral code was captured', async () => {
    await startCustomOAuthLogin(PROVIDER, '/console')

    const body = mockedPost.mock.calls[0]?.[1] as Record<string, unknown>
    expect(body).toEqual({ provider: 'acme', intent: 'login' })
    expect('aff' in body).toBe(false)
  })

  it('refuses a provider without a usable http(s) authorization endpoint before creating a flow', async () => {
    const broken: CustomOAuthProviderInfo = {
      ...PROVIDER,
      authorization_endpoint: 'javascript:alert(1)',
    }

    await expect(startCustomOAuthLogin(broken, '/console')).rejects.toThrow(
      copy.pages.login.customOAuthFailed('Acme SSO'),
    )
    expect(mockedPost).not.toHaveBeenCalled()
    expect(mockedAssign).not.toHaveBeenCalled()
  })

  it('rejects and does not navigate when the state endpoint returns no flow token', async () => {
    mockedPost.mockResolvedValue({} as never)

    await expect(startCustomOAuthLogin(PROVIDER, '/console')).rejects.toThrow(
      copy.pages.login.customOAuthFailed('Acme SSO'),
    )
    expect(mockedAssign).not.toHaveBeenCalled()
  })
})
