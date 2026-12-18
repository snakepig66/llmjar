import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { copy } from '@/copy'
import { api } from '@/lib/api'
import { assignWindowLocation } from '@/lib/navigation'
import { ToastProvider } from '@/ui'

const routerMocks = vi.hoisted(() => ({
  search: {} as Record<string, unknown>,
  navigate: vi.fn(),
}))

vi.mock('@tanstack/react-router', () => ({
  createFileRoute: () => (options: { component?: React.ComponentType }) => ({
    options,
    useSearch: () => routerMocks.search,
  }),
  Link: ({
    to,
    children,
    className,
  }: {
    to: string
    children?: React.ReactNode
    className?: string
  }) => (
    <a href={to} className={className}>
      {children}
    </a>
  ),
  redirect: vi.fn(),
  useNavigate: () => routerMocks.navigate,
}))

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

import { Route as LoginRoute } from '../login'
import { Route as RegisterRoute } from '../register'

const mockedGet = vi.mocked(api.get)
const mockedPost = vi.mocked(api.post)
const mockedAssign = vi.mocked(assignWindowLocation)

const LoginPage = LoginRoute.options.component as React.ComponentType
const RegisterPage = RegisterRoute.options.component as React.ComponentType

const ACME_PROVIDER = {
  id: 7,
  name: 'Acme SSO',
  slug: 'acme',
  icon: 'Acme',
  client_id: 'acme-client',
  authorization_endpoint: 'https://idp.example.com/oauth/authorize',
  scopes: 'openid email profile',
}

function statusWithDedicatedAndCustom() {
  return {
    github_oauth: true,
    github_client_id: 'gh-client',
    linuxdo_oauth: true,
    linuxdo_client_id: 'ld-client',
    custom_oauth_providers: [
      { ...ACME_PROVIDER, id: 1, name: 'Google', slug: 'google', client_id: 'google-client' },
      { ...ACME_PROVIDER, id: 2, name: 'GitHub', slug: 'github', client_id: 'gh-icon' },
      { ...ACME_PROVIDER, id: 3, name: 'LinuxDO', slug: 'linuxdo', client_id: 'ld-icon' },
      ACME_PROVIDER,
    ],
  }
}

function renderWithQuery(component: React.ReactNode) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: 0 } },
  })
  return render(
    <QueryClientProvider client={queryClient}>
      <ToastProvider>{component}</ToastProvider>
    </QueryClientProvider>,
  )
}

beforeEach(() => {
  vi.clearAllMocks()
  window.sessionStorage.clear()
  routerMocks.search = {}
  routerMocks.navigate.mockReset()
  mockedGet.mockImplementation(async (path: string) => {
    if (path === '/status') return statusWithDedicatedAndCustom() as never
    return undefined as never
  })
  mockedPost.mockResolvedValue({ flow_token: 'flow-token' } as never)
})

afterEach(() => {
  cleanup()
  window.sessionStorage.clear()
})

describe('login and register custom OAuth integration', () => {
  it('renders one button per provider on login, without duplicating the dedicated Google/GitHub/LinuxDO buttons', async () => {
    routerMocks.search = { redirect: '/console/records' }
    renderWithQuery(<LoginPage />)

    const customButton = await screen.findByRole('button', {
      name: copy.pages.login.customOAuth('Acme SSO'),
    })
    expect(
      screen.getAllByRole('button', { name: copy.pages.login.google }),
    ).toHaveLength(1)
    expect(
      screen.getAllByRole('button', { name: copy.pages.login.github }),
    ).toHaveLength(1)
    expect(
      screen.getAllByRole('button', { name: copy.pages.login.linuxdo }),
    ).toHaveLength(1)

    fireEvent.click(customButton)

    await waitFor(() =>
      expect(mockedPost).toHaveBeenCalledWith('/oauth/state', {
        provider: 'acme',
        intent: 'login',
      }),
    )
    await waitFor(() => expect(mockedAssign).toHaveBeenCalledTimes(1))
    const url = new URL(mockedAssign.mock.calls[0]?.[0] as string)
    expect(url.origin).toBe('https://idp.example.com')
    expect(url.searchParams.get('client_id')).toBe('acme-client')
    expect(url.searchParams.get('redirect_uri')).toBe(
      `${window.location.origin}/oauth/acme`,
    )
    expect(url.searchParams.get('response_type')).toBe('code')
    expect(url.searchParams.get('state')).toBe('flow-token')
    expect(url.searchParams.get('scope')).toBe('openid email profile')
    expect(window.sessionStorage.getItem('token-market.oauth.redirect')).toBe(
      '/console/records',
    )
  })

  it('passes the register page aff code through the custom provider handshake', async () => {
    routerMocks.search = { aff: 'INVITE42' }
    renderWithQuery(<RegisterPage />)

    const customButton = await screen.findByRole('button', {
      name: copy.pages.login.customOAuth('Acme SSO'),
    })
    fireEvent.click(customButton)

    await waitFor(() =>
      expect(mockedPost).toHaveBeenCalledWith('/oauth/state', {
        provider: 'acme',
        intent: 'login',
        aff: 'INVITE42',
      }),
    )
    await waitFor(() => expect(mockedAssign).toHaveBeenCalledTimes(1))
  })
})
