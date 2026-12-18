import { describe, expect, it } from 'vitest'

import { copy } from '@/copy'

import {
  buildDiscoveryInput,
  emptyOAuthProviderForm,
  oauthProviderToForm,
  validateOAuthProviderForm,
  type OAuthProviderForm,
} from '../oauth-provider-form'
import type { AdminOAuthProvider } from '../oauth-providers-api'

const messages = copy.pages.adminOAuth.form.errors

const PROVIDER: AdminOAuthProvider = {
  id: 1,
  name: 'Acme SSO',
  slug: 'acme',
  icon: 'OpenAI',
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
}

function filledForm(overrides: Partial<OAuthProviderForm> = {}): OAuthProviderForm {
  return {
    ...emptyOAuthProviderForm,
    name: 'Acme SSO',
    slug: 'acme',
    icon: 'OpenAI',
    client_id: 'acme-client',
    client_secret: 's3cret',
    authorization_endpoint: 'https://idp.example.com/oauth/authorize',
    token_endpoint: 'https://idp.example.com/oauth/token',
    user_info_endpoint: 'https://idp.example.com/oauth/userinfo',
    ...overrides,
  }
}

describe('oauthProviderToForm', () => {
  it('loads every editable field but never prefills the client secret', () => {
    const raw = { ...PROVIDER, client_secret: 'should-not-leak' } as AdminOAuthProvider
    const form = oauthProviderToForm(raw)

    expect(form.name).toBe('Acme SSO')
    expect(form.slug).toBe('acme')
    expect(form.icon).toBe('OpenAI')
    expect(form.authorization_endpoint).toBe(PROVIDER.authorization_endpoint)
    expect(form.scopes).toBe('openid profile email')
    expect(form.auth_style).toBe('0')
    expect(form.client_secret).toBe('')
    expect('client_secret' in form).toBe(true)
    expect(form).not.toHaveProperty('client_secret', 'should-not-leak')
  })
})

describe('validateOAuthProviderForm', () => {
  it('requires the create fields including client_secret and all three endpoints', () => {
    const result = validateOAuthProviderForm(
      {
        ...emptyOAuthProviderForm,
        user_id_field: '',
        authorization_endpoint: '',
        token_endpoint: '',
        user_info_endpoint: '',
      },
      'create',
    )

    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.errors.name).toBe(messages.nameRequired)
    expect(result.errors.slug).toBe(messages.slugRequired)
    expect(result.errors.client_id).toBe(messages.clientIdRequired)
    expect(result.errors.client_secret).toBe(messages.clientSecretRequired)
    expect(result.errors.authorization_endpoint).toBe(messages.endpointRequired)
    expect(result.errors.token_endpoint).toBe(messages.endpointRequired)
    expect(result.errors.user_info_endpoint).toBe(messages.endpointRequired)
    expect(result.errors.user_id_field).toBe(messages.userIdFieldRequired)
  })

  it('keeps client_secret optional when editing and never puts a blank secret in the payload', () => {
    const result = validateOAuthProviderForm(
      filledForm({ client_secret: '', enabled: false }),
      'edit',
    )

    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect('client_secret' in result.input).toBe(false)
    expect(result.input.enabled).toBe(false)
  })

  it('rejects malformed, uppercase and reserved slugs while allowing google', () => {
    const invalid = validateOAuthProviderForm(
      filledForm({ slug: 'Acme_SSO' }),
      'create',
    )
    expect(invalid.ok).toBe(false)
    if (!invalid.ok) expect(invalid.errors.slug).toBe(messages.slugInvalid)

    for (const slug of ['github', 'linuxdo', 'oidc', 'telegram', 'discord']) {
      const reserved = validateOAuthProviderForm(filledForm({ slug }), 'create')
      expect(reserved.ok).toBe(false)
      if (!reserved.ok) expect(reserved.errors.slug).toBe(messages.slugReserved)
    }

    expect(validateOAuthProviderForm(filledForm({ slug: 'google' }), 'create').ok).toBe(
      true,
    )
    expect(validateOAuthProviderForm(filledForm({ slug: 'my-sso-2' }), 'create').ok).toBe(
      true,
    )
  })

  it('rejects endpoints and well-known URLs that are not http(s) URLs', () => {
    const invalid = validateOAuthProviderForm(
      filledForm({
        authorization_endpoint: 'ftp://idp.example.com/auth',
        token_endpoint: 'not-a-url',
        user_info_endpoint: '/relative/userinfo',
        well_known: 'idp.example.com/.well-known/openid-configuration',
      }),
      'create',
    )

    expect(invalid.ok).toBe(false)
    if (invalid.ok) return
    expect(invalid.errors.authorization_endpoint).toBe(messages.endpointInvalid)
    expect(invalid.errors.token_endpoint).toBe(messages.endpointInvalid)
    expect(invalid.errors.user_info_endpoint).toBe(messages.endpointInvalid)
    expect(invalid.errors.well_known).toBe(messages.wellKnownInvalid)
  })

  it('rejects an access policy that is not a JSON object', () => {
    for (const access_policy of ['{bad', '[]', '"text"']) {
      const result = validateOAuthProviderForm(
        filledForm({ access_policy }),
        'create',
      )
      expect(result.ok).toBe(false)
      if (!result.ok) {
        expect(result.errors.access_policy).toBe(messages.accessPolicyInvalid)
      }
    }

    expect(
      validateOAuthProviderForm(
        filledForm({
          access_policy: '{"logic":"and","conditions":[]}',
        }),
        'create',
      ).ok,
    ).toBe(true)
  })

  it('builds a trimmed create payload with the secret and numeric auth_style', () => {
    const result = validateOAuthProviderForm(
      filledForm({
        name: '  Acme SSO  ',
        slug: ' acme ',
        icon: ' OpenAI ',
        client_secret: ' s3cret ',
        authorization_endpoint: ' https://idp.example.com/oauth/authorize ',
        auth_style: '2',
        enabled: true,
      }),
      'create',
    )

    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.input).toMatchObject({
      name: 'Acme SSO',
      slug: 'acme',
      icon: 'OpenAI',
      client_secret: 's3cret',
      authorization_endpoint: 'https://idp.example.com/oauth/authorize',
      token_endpoint: 'https://idp.example.com/oauth/token',
      user_info_endpoint: 'https://idp.example.com/oauth/userinfo',
      scopes: 'openid profile email',
      user_id_field: 'sub',
      auth_style: 2,
      enabled: true,
    })
  })

  it('includes a rotated client_secret on edit only when one was typed', () => {
    const result = validateOAuthProviderForm(
      filledForm({ client_secret: ' rotated-secret ' }),
      'edit',
    )

    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(result.input.client_secret).toBe('rotated-secret')
  })
})

describe('buildDiscoveryInput', () => {
  it('sends a discovery document URL as well_known_url and an issuer as issuer_url', () => {
    expect(
      buildDiscoveryInput('https://idp.example.com/.well-known/openid-configuration'),
    ).toEqual({
      well_known_url: 'https://idp.example.com/.well-known/openid-configuration',
    })
    expect(buildDiscoveryInput('https://idp.example.com')).toEqual({
      issuer_url: 'https://idp.example.com',
    })
    expect(buildDiscoveryInput('https://idp.example.com/openid-configuration')).toEqual({
      well_known_url: 'https://idp.example.com/openid-configuration',
    })
  })

  it('rejects empty and non-http(s) discovery values before calling the backend', () => {
    expect(buildDiscoveryInput('')).toBeNull()
    expect(buildDiscoveryInput('   ')).toBeNull()
    expect(buildDiscoveryInput('ftp://idp.example.com')).toBeNull()
    expect(buildDiscoveryInput('idp.example.com')).toBeNull()
  })
})
