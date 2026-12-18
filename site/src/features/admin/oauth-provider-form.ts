/**
 * 运营后台自定义 OAuth 提供方表单：初值、前端校验与请求体构造。
 *
 * 字段对齐 controller/custom_oauth.go 的 Create/Update 请求体：
 *  - Create 必填：name、slug、client_id、client_secret、
 *    authorization_endpoint、token_endpoint、user_info_endpoint。
 *  - Update 可选：client_secret 留空表示保持原密钥，因此编辑态不把空值放进
 *    请求体；其余字段按当前表单值提交。
 *  - slug 规则来自 model/custom_oauth_provider.go（仅小写字母、数字、连字符），
 *    github / linuxdo / oidc / telegram / discord 由内置登录占用；google 允许
 *    作为自定义提供方，用于驱动登录页的专用 Google 按钮。
 */

import { copy } from '@/copy'

import type {
  AdminOAuthDiscoveryInput,
  AdminOAuthProvider,
  AdminOAuthProviderInput,
} from './oauth-providers-api'

const messages = copy.pages.adminOAuth.form.errors
const SLUG_RE = /^[a-z0-9-]+$/
const RESERVED_SLUGS = new Set(['github', 'linuxdo', 'oidc', 'telegram', 'discord'])
const AUTH_STYLES = new Set([0, 1, 2])

export interface OAuthProviderForm {
  name: string
  slug: string
  icon: string
  enabled: boolean
  client_id: string
  client_secret: string
  authorization_endpoint: string
  token_endpoint: string
  user_info_endpoint: string
  scopes: string
  user_id_field: string
  username_field: string
  display_name_field: string
  email_field: string
  well_known: string
  auth_style: string
  access_policy: string
  access_denied_message: string
}

export type OAuthProviderFormErrors = Partial<Record<keyof OAuthProviderForm, string>>

export type OAuthProviderValidation =
  | { ok: true; input: AdminOAuthProviderInput }
  | { ok: false; errors: OAuthProviderFormErrors }

export type OAuthProviderFormMode = 'create' | 'edit'

export const emptyOAuthProviderForm: OAuthProviderForm = {
  name: '',
  slug: '',
  icon: '',
  enabled: true,
  client_id: '',
  client_secret: '',
  authorization_endpoint: '',
  token_endpoint: '',
  user_info_endpoint: '',
  scopes: 'openid profile email',
  user_id_field: 'sub',
  username_field: 'preferred_username',
  display_name_field: 'name',
  email_field: 'email',
  well_known: '',
  auth_style: '0',
  access_policy: '',
  access_denied_message: '',
}

export function isHttpUrl(value: string): boolean {
  try {
    const url = new URL(value.trim())
    return (
      (url.protocol === 'http:' || url.protocol === 'https:') && Boolean(url.hostname)
    )
  } catch {
    return false
  }
}

/** Backend provider record -> editable form state (client_secret never loaded). */
export function oauthProviderToForm(provider: AdminOAuthProvider): OAuthProviderForm {
  return {
    name: provider.name,
    slug: provider.slug,
    icon: provider.icon,
    enabled: provider.enabled,
    client_id: provider.client_id,
    client_secret: '',
    authorization_endpoint: provider.authorization_endpoint,
    token_endpoint: provider.token_endpoint,
    user_info_endpoint: provider.user_info_endpoint,
    scopes: provider.scopes,
    user_id_field: provider.user_id_field,
    username_field: provider.username_field,
    display_name_field: provider.display_name_field,
    email_field: provider.email_field,
    well_known: provider.well_known,
    auth_style: String(
      AUTH_STYLES.has(provider.auth_style) ? provider.auth_style : 0,
    ),
    access_policy: provider.access_policy,
    access_denied_message: provider.access_denied_message,
  }
}

/**
 * Parse an admin-entered discovery value into the backend request shape
 * (controller/custom_oauth.go FetchCustomOAuthDiscovery):
 *  - a full discovery document URL -> { well_known_url }
 *  - an issuer URL -> { issuer_url } (backend appends the well-known path)
 * Returns null when the value is empty or not http(s).
 */
export function buildDiscoveryInput(value: string): AdminOAuthDiscoveryInput | null {
  const trimmed = value.trim()
  if (!isHttpUrl(trimmed)) return null
  const lower = trimmed.toLowerCase()
  const isDocument =
    lower.includes('/.well-known/') || lower.endsWith('/openid-configuration')
  return isDocument ? { well_known_url: trimmed } : { issuer_url: trimmed }
}

export function validateOAuthProviderForm(
  form: OAuthProviderForm,
  mode: OAuthProviderFormMode,
): OAuthProviderValidation {
  const errors: OAuthProviderFormErrors = {}
  const name = form.name.trim()
  if (!name) errors.name = messages.nameRequired
  else if (name.length > 64) errors.name = messages.nameTooLong

  const slug = form.slug.trim()
  if (!slug) errors.slug = messages.slugRequired
  else if (slug.length > 64) errors.slug = messages.slugTooLong
  else if (!SLUG_RE.test(slug)) errors.slug = messages.slugInvalid
  else if (RESERVED_SLUGS.has(slug)) errors.slug = messages.slugReserved

  const icon = form.icon.trim()
  if (icon.length > 128) errors.icon = messages.iconTooLong

  const clientId = form.client_id.trim()
  if (!clientId) errors.client_id = messages.clientIdRequired
  else if (clientId.length > 256) errors.client_id = messages.clientIdTooLong

  const secret = form.client_secret.trim()
  if (mode === 'create' && !secret) errors.client_secret = messages.clientSecretRequired
  else if (secret.length > 512) errors.client_secret = messages.clientSecretTooLong

  const endpoints = [
    'authorization_endpoint',
    'token_endpoint',
    'user_info_endpoint',
  ] as const
  for (const field of endpoints) {
    const value = form[field].trim()
    if (!value) errors[field] = messages.endpointRequired
    else if (value.length > 512) errors[field] = messages.endpointTooLong
    else if (!isHttpUrl(value)) errors[field] = messages.endpointInvalid
  }

  const scopes = form.scopes.trim()
  if (scopes.length > 256) errors.scopes = messages.scopesTooLong

  const userIdField = form.user_id_field.trim()
  if (!userIdField) errors.user_id_field = messages.userIdFieldRequired
  else if (userIdField.length > 128) errors.user_id_field = messages.fieldTooLong
  const mappingFields = [
    'username_field',
    'display_name_field',
    'email_field',
  ] as const
  for (const field of mappingFields) {
    if (form[field].trim().length > 128) errors[field] = messages.fieldTooLong
  }

  const wellKnown = form.well_known.trim()
  if (wellKnown.length > 512) errors.well_known = messages.wellKnownTooLong
  else if (wellKnown && !isHttpUrl(wellKnown)) errors.well_known = messages.wellKnownInvalid

  const policy = form.access_policy.trim()
  if (policy) {
    try {
      const parsed: unknown = JSON.parse(policy)
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        errors.access_policy = messages.accessPolicyInvalid
      }
    } catch {
      errors.access_policy = messages.accessPolicyInvalid
    }
  }

  if (form.access_denied_message.trim().length > 512) {
    errors.access_denied_message = messages.accessDeniedMessageTooLong
  }

  const authStyle = Number(form.auth_style)
  if (!AUTH_STYLES.has(authStyle)) errors.auth_style = messages.authStyleInvalid

  if (Object.keys(errors).length > 0) return { ok: false, errors }

  return {
    ok: true,
    input: {
      name,
      slug,
      icon,
      enabled: form.enabled,
      client_id: clientId,
      ...(secret ? { client_secret: secret } : {}),
      authorization_endpoint: form.authorization_endpoint.trim(),
      token_endpoint: form.token_endpoint.trim(),
      user_info_endpoint: form.user_info_endpoint.trim(),
      scopes,
      user_id_field: userIdField,
      username_field: form.username_field.trim(),
      display_name_field: form.display_name_field.trim(),
      email_field: form.email_field.trim(),
      well_known: wellKnown,
      auth_style: authStyle,
      access_policy: policy,
      access_denied_message: form.access_denied_message.trim(),
    },
  }
}
