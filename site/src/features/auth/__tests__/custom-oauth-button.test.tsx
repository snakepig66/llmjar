import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { copy } from '@/copy'
import { api } from '@/lib/api'
import { assignWindowLocation } from '@/lib/navigation'

import { CustomOAuthButtons } from '../custom-oauth-button'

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

const mockedGet = vi.mocked(api.get)
const mockedPost = vi.mocked(api.post)
const mockedAssign = vi.mocked(assignWindowLocation)

const ACME_PROVIDER = {
  id: 7,
  name: 'Acme SSO',
  slug: 'acme',
  icon: 'https://cdn.example.com/acme.png',
  client_id: 'acme-client',
  authorization_endpoint: 'https://idp.example.com/oauth/authorize',
  scopes: 'openid email profile',
}

function renderButtons(
  props: Partial<React.ComponentProps<typeof CustomOAuthButtons>> = {},
) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: 0 } },
  })
  const view = render(
    <QueryClientProvider client={queryClient}>
      <CustomOAuthButtons
        redirectTo={props.redirectTo ?? '/console'}
        onError={props.onError ?? (() => {})}
        aff={props.aff}
        className={props.className}
      />
    </QueryClientProvider>,
  )
  return { ...view, queryClient }
}

async function waitForStatus(queryClient: QueryClient) {
  await waitFor(() =>
    expect(queryClient.getQueryState(['system', 'status'])?.status).toBe('success'),
  )
}

beforeEach(() => {
  vi.clearAllMocks()
  window.sessionStorage.clear()
  mockedPost.mockResolvedValue({ flow_token: 'flow-token' } as never)
})

afterEach(() => {
  cleanup()
  window.sessionStorage.clear()
})

describe('CustomOAuthButtons', () => {
  it('renders only enabled providers that are not covered by dedicated login buttons', async () => {
    mockedGet.mockResolvedValue({
      custom_oauth_providers: [
        ACME_PROVIDER,
        { ...ACME_PROVIDER, id: 1, name: 'Google', slug: 'google' },
        { ...ACME_PROVIDER, id: 2, name: 'GitHub', slug: 'github' },
        { ...ACME_PROVIDER, id: 3, name: 'LinuxDO', slug: 'linuxdo' },
      ],
    } as never)

    renderButtons()

    expect(
      await screen.findByRole('button', {
        name: copy.pages.login.customOAuth('Acme SSO'),
      }),
    ).toBeTruthy()
    expect(
      screen.queryByRole('button', { name: copy.pages.login.customOAuth('Google') }),
    ).toBeNull()
    expect(
      screen.queryByRole('button', { name: copy.pages.login.customOAuth('GitHub') }),
    ).toBeNull()
    expect(
      screen.queryByRole('button', { name: copy.pages.login.customOAuth('LinuxDO') }),
    ).toBeNull()
  })

  it('renders an image icon safely and falls back to the provider initial when no icon resolves', async () => {
    mockedGet.mockResolvedValue({
      custom_oauth_providers: [
        ACME_PROVIDER,
        {
          ...ACME_PROVIDER,
          id: 8,
          name: 'Keycloak',
          slug: 'keycloak',
          icon: 'not-a-real-brand',
        },
      ],
    } as never)

    const { container } = renderButtons()
    await screen.findByRole('button', {
      name: copy.pages.login.customOAuth('Acme SSO'),
    })

    const image = container.querySelector('img')
    expect(image?.getAttribute('src')).toBe('https://cdn.example.com/acme.png')
    expect(image?.getAttribute('alt')).toBe('')
    expect(image?.closest('[aria-hidden="true"]')).not.toBeNull()
    expect(screen.getByText('K')).toBeTruthy()
  })

  it('renders nothing at all when no custom provider is enabled', async () => {
    mockedGet.mockResolvedValue({} as never)
    const { container, queryClient } = renderButtons()

    await waitForStatus(queryClient)
    expect(container.firstChild).toBeNull()
  })

  it('renders nothing when status only carries dedicated providers', async () => {
    mockedGet.mockResolvedValue({
      custom_oauth_providers: [
        { ...ACME_PROVIDER, id: 1, name: 'Google', slug: 'google' },
        { ...ACME_PROVIDER, id: 2, name: 'GitHub', slug: 'github' },
        { ...ACME_PROVIDER, id: 3, name: 'LinuxDO', slug: 'linuxdo' },
      ],
    } as never)
    const { container, queryClient } = renderButtons()

    await waitForStatus(queryClient)
    expect(container.firstChild).toBeNull()
  })

  it('starts the custom handshake on click, carries aff and navigates to the built authorize URL', async () => {
    mockedGet.mockResolvedValue({
      custom_oauth_providers: [ACME_PROVIDER],
    } as never)

    renderButtons({ aff: 'INVITE42', redirectTo: '/register/done' })
    const button = (await screen.findByRole('button', {
      name: copy.pages.login.customOAuth('Acme SSO'),
    })) as HTMLButtonElement

    fireEvent.click(button)

    await waitFor(() =>
      expect(mockedPost).toHaveBeenCalledWith('/oauth/state', {
        provider: 'acme',
        intent: 'login',
        aff: 'INVITE42',
      }),
    )
    await waitFor(() => expect(mockedAssign).toHaveBeenCalledTimes(1))
    const url = new URL(mockedAssign.mock.calls[0]?.[0] as string)
    expect(url.searchParams.get('client_id')).toBe('acme-client')
    expect(url.searchParams.get('redirect_uri')).toBe(
      `${window.location.origin}/oauth/acme`,
    )
    expect(url.searchParams.get('response_type')).toBe('code')
    expect(url.searchParams.get('state')).toBe('flow-token')
    expect(url.searchParams.get('scope')).toBe('openid email profile')
    expect(window.sessionStorage.getItem('token-market.oauth.redirect')).toBe(
      '/register/done',
    )
  })

  it('reports a start failure through onError and re-enables the button', async () => {
    mockedGet.mockResolvedValue({
      custom_oauth_providers: [ACME_PROVIDER],
    } as never)
    mockedPost.mockRejectedValue(new Error('state failed'))
    const onError = vi.fn()

    renderButtons({ onError })
    const button = (await screen.findByRole('button', {
      name: copy.pages.login.customOAuth('Acme SSO'),
    })) as HTMLButtonElement

    fireEvent.click(button)

    await waitFor(() => expect(onError).toHaveBeenCalledWith('state failed'))
    expect(mockedAssign).not.toHaveBeenCalled()
    await waitFor(() => expect(button.disabled).toBe(false))
    expect(button.textContent).toContain(copy.pages.login.customOAuth('Acme SSO'))
  })
})
