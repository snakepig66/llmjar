import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { copy } from '@/copy'
import { ToastProvider } from '@/ui'

import { OAuthProvidersPage } from '../oauth-providers'

interface ProviderFixture {
  id: number
  name: string
  slug: string
  icon: string
  enabled: boolean
  client_id: string
  authorization_endpoint: string
  token_endpoint: string
  user_info_endpoint: string
  scopes: string
  user_id_field: string
  username_field: string
  display_name_field: string
  email_field: string
  well_known: string
  auth_style: number
  access_policy: string
  access_denied_message: string
}

const page = copy.pages.adminOAuth
const form = page.form
const fields = form.fields
const messages = form.errors

function makeProvider(overrides: Partial<ProviderFixture> = {}): ProviderFixture {
  return {
    id: 1,
    name: 'Acme SSO',
    slug: 'acme',
    icon: '',
    enabled: true,
    client_id: 'acme-client',
    authorization_endpoint: 'https://idp.example.com/oauth/authorize',
    token_endpoint: 'https://idp.example.com/oauth/token',
    user_info_endpoint: 'https://idp.example.com/oauth/userinfo',
    scopes: 'openid profile email',
    user_id_field: 'sub',
    username_field: 'preferred_username',
    display_name_field: 'name',
    email_field: 'email',
    well_known: 'https://idp.example.com/.well-known/openid-configuration',
    auth_style: 0,
    access_policy: '',
    access_denied_message: '',
    ...overrides,
  }
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

interface RecordedRequest {
  method: string
  url: string
  body: Record<string, unknown> | null
}

/** Simulates a backend that echoes a secret; the UI must still never show it. */
const LEAKED_SECRET = 'server-secret-should-not-render'
const DISCOVERY_DOCUMENT = {
  authorization_endpoint: 'https://idp.example.com/oauth2/auth',
  token_endpoint: 'https://idp.example.com/oauth2/token',
  userinfo_endpoint: 'https://idp.example.com/oauth2/userinfo',
  scopes_supported: ['openid', 'profile', 'email', 'groups'],
}

let providers: ProviderFixture[] = []
let recorded: RecordedRequest[] = []
let failLoad = false
let failToggle = false
let failSave: string | null = null
let failDelete = false
let failDiscovery = false
let discoveryEmpty = false
let nextId = 2

const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = String(input)
  const method = init?.method ?? 'GET'
  let body: Record<string, unknown> | null = null
  if (init?.body) {
    try {
      body = JSON.parse(String(init.body)) as Record<string, unknown>
    } catch {
      body = null
    }
  }
  recorded.push({ method, url, body })

  if (url === '/api/custom-oauth-provider/' && method === 'GET') {
    if (failLoad) return jsonResponse({ success: false, message: 'load failed' }, 500)
    return jsonResponse({
      success: true,
      data: providers.map((provider) => ({
        ...provider,
        client_secret: LEAKED_SECRET,
      })),
    })
  }

  if (url === '/api/custom-oauth-provider/' && method === 'POST') {
    if (failSave) return jsonResponse({ success: false, message: failSave }, 400)
    const input = (body ?? {}) as Partial<ProviderFixture>
    const created: ProviderFixture = {
      ...makeProvider(),
      ...input,
      id: nextId++,
    }
    providers = [...providers, created]
    return jsonResponse({
      success: true,
      data: { ...created, client_secret: LEAKED_SECRET },
    })
  }

  if (url === '/api/custom-oauth-provider/discovery' && method === 'POST') {
    if (failDiscovery) {
      return jsonResponse(
        { success: false, message: 'Failed to fetch the Discovery configuration: timeout' },
        500,
      )
    }
    const wellKnown =
      typeof body?.well_known_url === 'string'
        ? body.well_known_url
        : `${String(body?.issuer_url ?? '').replace(/\/+$/, '')}/.well-known/openid-configuration`
    return jsonResponse({
      success: true,
      data: {
        well_known_url: wellKnown,
        discovery: discoveryEmpty ? {} : DISCOVERY_DOCUMENT,
      },
    })
  }

  if (url.startsWith('/api/custom-oauth-provider/') && (method === 'PUT' || method === 'DELETE')) {
    const id = Number(url.split('/').at(-1))
    const existing = providers.find((provider) => provider.id === id)
    if (!existing) return jsonResponse({ success: false, message: 'OAuth provider not found' }, 404)
    if (method === 'DELETE') {
      if (failDelete) {
        return jsonResponse(
          {
            success: false,
            message:
              'This OAuth provider still has linked users and cannot be deleted. Unbind all users first.',
          },
          400,
        )
      }
      providers = providers.filter((provider) => provider.id !== id)
      return jsonResponse({ success: true, data: null })
    }
    const isToggle = Boolean(body && Object.keys(body).length === 1 && 'enabled' in body)
    if (isToggle && failToggle) {
      return jsonResponse({ success: false, message: 'toggle failed' }, 500)
    }
    if (!isToggle && failSave) {
      return jsonResponse({ success: false, message: failSave }, 400)
    }
    const updated = { ...existing, ...(body ?? {}) } as ProviderFixture
    providers = providers.map((provider) => (provider.id === id ? updated : provider))
    return jsonResponse({
      success: true,
      data: { ...updated, client_secret: LEAKED_SECRET },
    })
  }

  return jsonResponse({ success: false, message: 'not found' }, 404)
})

beforeEach(() => {
  providers = []
  recorded = []
  failLoad = false
  failToggle = false
  failSave = null
  failDelete = false
  failDiscovery = false
  discoveryEmpty = false
  nextId = 2
  fetchMock.mockClear()
  vi.stubGlobal('fetch', fetchMock)
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

function renderPage() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: 0 } },
  })
  return render(
    <QueryClientProvider client={queryClient}>
      <ToastProvider>
        <OAuthProvidersPage />
      </ToastProvider>
    </QueryClientProvider>,
  )
}

async function openCreateDrawer() {
  const buttons = await screen.findAllByRole('button', { name: page.newProvider })
  fireEvent.click(buttons[0])
  return screen.findByRole('dialog')
}

async function openEditDrawer(name = 'Acme SSO') {
  fireEvent.click(
    await screen.findByRole('button', { name: page.actions.editLabel(name) }),
  )
  return screen.findByRole('dialog')
}

function changeField(dialog: HTMLElement, label: string, value: string) {
  fireEvent.change(within(dialog).getByLabelText(label), { target: { value } })
}

describe('ops oauth providers page', () => {
  it('lists providers with icon, slug, client id, endpoint and enabled state without leaking secrets', async () => {
    providers = [
      makeProvider({
        icon: 'https://cdn.example.com/acme.png',
        name: 'Acme SSO',
      }),
      makeProvider({
        id: 2,
        name: 'GitHub Enterprise',
        slug: 'github-ent',
        icon: 'github',
        enabled: false,
        client_id: 'gh-client',
        authorization_endpoint: 'https://github.example.com/login/oauth/authorize',
      }),
    ]
    const { container } = renderPage()

    expect(await screen.findByText('Acme SSO')).toBeTruthy()
    expect(screen.getByText('GitHub Enterprise')).toBeTruthy()
    expect(screen.getByText('github-ent')).toBeTruthy()
    expect(screen.getByText('gh-client')).toBeTruthy()
    expect(
      screen.getByText('https://github.example.com/login/oauth/authorize'),
    ).toBeTruthy()
    expect(
      screen.getByRole('switch', { name: page.status.toggleLabel('Acme SSO') }).getAttribute(
        'aria-checked',
      ),
    ).toBe('true')
    expect(
      screen
        .getByRole('switch', { name: page.status.toggleLabel('GitHub Enterprise') })
        .getAttribute('aria-checked'),
    ).toBe('false')

    const image = container.querySelector('img')
    expect(image?.getAttribute('src')).toBe('https://cdn.example.com/acme.png')
    expect(container.innerHTML).not.toContain(LEAKED_SECRET)
  })

  it('shows the empty state with a create shortcut when no provider exists', async () => {
    renderPage()

    expect(await screen.findByText(page.emptyTitle)).toBeTruthy()
    expect(
      screen.getAllByRole('button', { name: page.newProvider }).length,
    ).toBeGreaterThan(0)
  })

  it('shows a load error and recovers after retrying', async () => {
    failLoad = true
    providers = [makeProvider()]
    renderPage()

    expect(await screen.findByText(copy.pages.adminCommon.loadError)).toBeTruthy()
    failLoad = false
    fireEvent.click(screen.getByRole('button', { name: copy.pages.adminCommon.retry }))

    expect(await screen.findByText('Acme SSO')).toBeTruthy()
  })

  it('toggles a provider with PUT { enabled } and refreshes the list', async () => {
    providers = [makeProvider()]
    renderPage()

    const toggle = await screen.findByRole('switch', {
      name: page.status.toggleLabel('Acme SSO'),
    })
    fireEvent.click(toggle)

    await waitFor(() =>
      expect(recorded.find((request) => request.method === 'PUT')).toMatchObject({
        url: '/api/custom-oauth-provider/1',
        body: { enabled: false },
      }),
    )
    await waitFor(() => expect(screen.getByText(page.toast.disabled)).toBeTruthy())
    await waitFor(() =>
      expect(
        screen
          .getByRole('switch', { name: page.status.toggleLabel('Acme SSO') })
          .getAttribute('aria-checked'),
      ).toBe('false'),
    )
  })

  it('keeps the switch unchanged and toasts a translated failure when toggling fails', async () => {
    failToggle = true
    providers = [makeProvider()]
    renderPage()

    const toggle = await screen.findByRole('switch', {
      name: page.status.toggleLabel('Acme SSO'),
    })
    fireEvent.click(toggle)

    await waitFor(() =>
      expect(screen.getByText(copy.pages.adminCommon.errors.generic)).toBeTruthy(),
    )
    expect(
      screen
        .getByRole('switch', { name: page.status.toggleLabel('Acme SSO') })
        .getAttribute('aria-checked'),
    ).toBe('true')
  })

  it('validates required fields, then posts the new provider with its secret and refreshes the list', async () => {
    providers = []
    renderPage()
    const dialog = await openCreateDrawer()
    expect(within(dialog).getByText(form.createTitle)).toBeTruthy()

    fireEvent.click(within(dialog).getByRole('button', { name: form.submit }))
    expect(await within(dialog).findByText(messages.nameRequired)).toBeTruthy()
    expect(within(dialog).getByText(messages.slugRequired)).toBeTruthy()
    expect(within(dialog).getByText(messages.clientIdRequired)).toBeTruthy()
    expect(within(dialog).getByText(messages.clientSecretRequired)).toBeTruthy()
    expect(within(dialog).getAllByText(messages.endpointRequired)).toHaveLength(3)
    expect(recorded.filter((request) => request.method === 'POST')).toHaveLength(0)

    changeField(dialog, fields.name, 'New SSO')
    changeField(dialog, fields.slug, 'new-sso')
    changeField(dialog, fields.icon, 'OpenAI')
    changeField(dialog, fields.clientId, 'new-client')
    changeField(dialog, fields.clientSecret, 'new-secret')
    changeField(dialog, fields.authorizationEndpoint, 'https://sso.example.com/auth')
    changeField(dialog, fields.tokenEndpoint, 'https://sso.example.com/token')
    changeField(dialog, fields.userInfoEndpoint, 'https://sso.example.com/userinfo')
    fireEvent.click(within(dialog).getByRole('button', { name: form.submit }))

    await waitFor(() => {
      const post = recorded.find(
        (request) =>
          request.method === 'POST' && request.url === '/api/custom-oauth-provider/',
      )
      expect(post?.body).toMatchObject({
        name: 'New SSO',
        slug: 'new-sso',
        icon: 'OpenAI',
        enabled: true,
        client_id: 'new-client',
        client_secret: 'new-secret',
        authorization_endpoint: 'https://sso.example.com/auth',
        token_endpoint: 'https://sso.example.com/token',
        user_info_endpoint: 'https://sso.example.com/userinfo',
        scopes: 'openid profile email',
        user_id_field: 'sub',
        username_field: 'preferred_username',
        display_name_field: 'name',
        email_field: 'email',
        well_known: '',
        auth_style: 0,
        access_policy: '',
        access_denied_message: '',
      })
    })
    await waitFor(() => expect(screen.getByText(page.toast.created)).toBeTruthy())
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(await screen.findByText('New SSO')).toBeTruthy()
    expect(document.body.innerHTML).not.toContain(LEAKED_SECRET)
  })

  it('keeps the drawer open and toasts the translated reason when saving fails', async () => {
    failSave = 'This slug is already in use'
    providers = []
    renderPage()
    const dialog = await openCreateDrawer()

    changeField(dialog, fields.name, 'Dup SSO')
    changeField(dialog, fields.slug, 'dup-sso')
    changeField(dialog, fields.clientId, 'dup-client')
    changeField(dialog, fields.clientSecret, 'dup-secret')
    changeField(dialog, fields.authorizationEndpoint, 'https://dup.example.com/auth')
    changeField(dialog, fields.tokenEndpoint, 'https://dup.example.com/token')
    changeField(dialog, fields.userInfoEndpoint, 'https://dup.example.com/userinfo')
    fireEvent.click(within(dialog).getByRole('button', { name: form.submit }))

    expect(await screen.findByText(messages.slugTaken)).toBeTruthy()
    expect(screen.getByRole('dialog')).toBeTruthy()
    expect(screen.queryByText(page.toast.created)).toBeNull()
  })

  it('prefills the edit drawer without a secret, saves without one when unchanged and PUTs the full form', async () => {
    providers = [makeProvider()]
    renderPage()
    const dialog = await openEditDrawer()
    expect(within(dialog).getByText(form.editTitle('Acme SSO'))).toBeTruthy()

    expect((within(dialog).getByLabelText(fields.name) as HTMLInputElement).value).toBe(
      'Acme SSO',
    )
    expect(
      (within(dialog).getByLabelText(fields.clientSecret) as HTMLInputElement).value,
    ).toBe('')
    expect(within(dialog).getByText(fields.clientSecretEditHint)).toBeTruthy()

    const saveButton = within(dialog).getByRole('button', {
      name: form.submit,
    }) as HTMLButtonElement
    expect(saveButton.disabled).toBe(true)
    changeField(dialog, fields.name, 'Acme IDP')
    await waitFor(() => expect(saveButton.disabled).toBe(false))
    fireEvent.click(saveButton)

    await waitFor(() => {
      const put = recorded.find(
        (request) =>
          request.method === 'PUT' && request.url === '/api/custom-oauth-provider/1',
      )
      expect(put?.body).toMatchObject({
        name: 'Acme IDP',
        slug: 'acme',
        client_id: 'acme-client',
        authorization_endpoint: 'https://idp.example.com/oauth/authorize',
        token_endpoint: 'https://idp.example.com/oauth/token',
        user_info_endpoint: 'https://idp.example.com/oauth/userinfo',
        well_known: 'https://idp.example.com/.well-known/openid-configuration',
        enabled: true,
      })
      expect('client_secret' in (put?.body ?? {})).toBe(false)
    })
    await waitFor(() => expect(screen.getByText(page.toast.updated)).toBeTruthy())
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(await screen.findByText('Acme IDP')).toBeTruthy()
  })

  it('sends a rotated client_secret on edit only when the admin types a new one', async () => {
    providers = [makeProvider()]
    renderPage()
    const dialog = await openEditDrawer()

    changeField(dialog, fields.clientSecret, 'rotated-secret')
    await waitFor(() =>
      expect(
        (
          within(dialog).getByRole('button', {
            name: form.submit,
          }) as HTMLButtonElement
        ).disabled,
      ).toBe(false),
    )
    fireEvent.click(within(dialog).getByRole('button', { name: form.submit }))

    await waitFor(() => {
      const put = recorded.find((request) => request.method === 'PUT')
      expect(put?.body?.client_secret).toBe('rotated-secret')
    })
    await waitFor(() => expect(screen.getByText(page.toast.updated)).toBeTruthy())
    expect(document.body.innerHTML).not.toContain('rotated-secret')
  })

  it('backfills endpoints from Discovery for an issuer URL and stores the resolved well-known URL', async () => {
    providers = [makeProvider()]
    renderPage()
    const dialog = await openEditDrawer()

    changeField(dialog, fields.wellKnown, 'https://idp.example.com')
    fireEvent.click(within(dialog).getByRole('button', { name: form.discovery.button }))

    await waitFor(() =>
      expect(
        recorded.find((request) => request.url === '/api/custom-oauth-provider/discovery')
          ?.body,
      ).toEqual({ issuer_url: 'https://idp.example.com' }),
    )
    await waitFor(() =>
      expect(
        (within(dialog).getByLabelText(fields.authorizationEndpoint) as HTMLInputElement)
          .value,
      ).toBe(DISCOVERY_DOCUMENT.authorization_endpoint),
    )
    expect(
      (within(dialog).getByLabelText(fields.tokenEndpoint) as HTMLInputElement).value,
    ).toBe(DISCOVERY_DOCUMENT.token_endpoint)
    expect(
      (within(dialog).getByLabelText(fields.userInfoEndpoint) as HTMLInputElement).value,
    ).toBe(DISCOVERY_DOCUMENT.userinfo_endpoint)
    expect(
      (within(dialog).getByLabelText(fields.wellKnown) as HTMLInputElement).value,
    ).toBe('https://idp.example.com/.well-known/openid-configuration')
    expect(await screen.findByText(page.toast.discovered)).toBeTruthy()
  })

  it('submits a full discovery document as well_known_url and toasts when the response has no endpoints', async () => {
    providers = [makeProvider()]
    discoveryEmpty = true
    renderPage()
    const dialog = await openEditDrawer()

    changeField(
      dialog,
      fields.wellKnown,
      'https://idp.example.com/.well-known/openid-configuration',
    )
    fireEvent.click(within(dialog).getByRole('button', { name: form.discovery.button }))

    await waitFor(() =>
      expect(
        recorded.find((request) => request.url === '/api/custom-oauth-provider/discovery')
          ?.body,
      ).toEqual({
        well_known_url: 'https://idp.example.com/.well-known/openid-configuration',
      }),
    )
    expect(await screen.findByText(form.discovery.empty)).toBeTruthy()
    expect(
      (within(dialog).getByLabelText(fields.authorizationEndpoint) as HTMLInputElement)
        .value,
    ).toBe('https://idp.example.com/oauth/authorize')
  })

  it('shows an inline error and skips the request for an invalid discovery URL, and toasts server failures', async () => {
    providers = [makeProvider()]
    renderPage()
    const dialog = await openEditDrawer()

    changeField(dialog, fields.wellKnown, 'ftp://idp.example.com')
    fireEvent.click(within(dialog).getByRole('button', { name: form.discovery.button }))
    expect(await within(dialog).findByText(form.discovery.invalidUrl)).toBeTruthy()
    expect(
      recorded.filter((request) => request.url === '/api/custom-oauth-provider/discovery'),
    ).toHaveLength(0)

    failDiscovery = true
    changeField(dialog, fields.wellKnown, 'https://idp.example.com')
    fireEvent.click(within(dialog).getByRole('button', { name: form.discovery.button }))
    expect(await screen.findByText(messages.discoveryFetch)).toBeTruthy()
  })

  it('deletes a provider after confirming and refreshes the list', async () => {
    providers = [makeProvider()]
    renderPage()

    fireEvent.click(
      await screen.findByRole('button', { name: page.actions.deleteLabel('Acme SSO') }),
    )
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByText(page.delete.title('Acme SSO'))).toBeTruthy()
    fireEvent.click(within(dialog).getByRole('button', { name: page.delete.confirm }))

    await waitFor(() =>
      expect(recorded.find((request) => request.method === 'DELETE')).toMatchObject({
        url: '/api/custom-oauth-provider/1',
      }),
    )
    await waitFor(() => expect(screen.getByText(page.toast.deleted)).toBeTruthy())
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(await screen.findByText(page.emptyTitle)).toBeTruthy()
  })

  it('keeps the delete dialog open and toasts the linked-users reason when deletion is refused', async () => {
    failDelete = true
    providers = [makeProvider()]
    renderPage()

    fireEvent.click(
      await screen.findByRole('button', { name: page.actions.deleteLabel('Acme SSO') }),
    )
    const dialog = await screen.findByRole('dialog')
    fireEvent.click(within(dialog).getByRole('button', { name: page.delete.confirm }))

    expect(await screen.findByText(messages.hasBindings)).toBeTruthy()
    expect(screen.getByRole('dialog')).toBeTruthy()
    expect(screen.getByText('Acme SSO')).toBeTruthy()
  })
})
