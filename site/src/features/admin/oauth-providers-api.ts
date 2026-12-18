/**
 * 运营后台 · 自定义 OAuth 登录配置 API。
 *
 * 后端契约（controller/custom_oauth.go、router/api-router.go，RootAuth）：
 *  - GET    /custom-oauth-provider/           -> [CustomOAuthProviderResponse]
 *  - POST   /custom-oauth-provider/           -> 新建（Create 请求体）
 *  - PUT    /custom-oauth-provider/:id        -> 更新（Update 请求体，字段均可选）
 *  - DELETE /custom-oauth-provider/:id        -> 删除（仍有绑定用户时拒绝）
 *  - POST   /custom-oauth-provider/discovery  -> { well_known_url?, issuer_url? }
 *                                               -> { well_known_url, discovery }
 *
 * 响应结构体明确排除了 client_secret（json:"-"）；normalize 只挑白名单字段，
 * 即使后端未来多返回字段也不会把密钥带进页面状态。
 */

import { queryOptions } from '@tanstack/react-query'

import { api } from '@/lib/api'

type UnknownRecord = Record<string, unknown>

function record(raw: unknown): UnknownRecord {
  return raw && typeof raw === 'object' ? (raw as UnknownRecord) : {}
}

function text(value: unknown): string {
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  return ''
}

function int(value: unknown): number {
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : 0
}

function bool(value: unknown): boolean {
  return value === true || value === 'true' || value === 1
}

/** One row of GET /api/custom-oauth-provider/ — never includes client_secret. */
export interface AdminOAuthProvider {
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

export function normalizeAdminOAuthProvider(raw: unknown): AdminOAuthProvider {
  const row = record(raw)
  return {
    id: int(row.id),
    name: text(row.name),
    slug: text(row.slug),
    icon: text(row.icon),
    enabled: bool(row.enabled),
    client_id: text(row.client_id),
    authorization_endpoint: text(row.authorization_endpoint),
    token_endpoint: text(row.token_endpoint),
    user_info_endpoint: text(row.user_info_endpoint),
    scopes: text(row.scopes),
    user_id_field: text(row.user_id_field),
    username_field: text(row.username_field),
    display_name_field: text(row.display_name_field),
    email_field: text(row.email_field),
    well_known: text(row.well_known),
    auth_style: int(row.auth_style),
    access_policy: text(row.access_policy),
    access_denied_message: text(row.access_denied_message),
  }
}

/**
 * Request body for create / update. `client_secret` is only present when the
 * admin typed a new secret: create requires it, while update omits it so the
 * backend keeps the stored secret (`if req.ClientSecret != ""`).
 */
export interface AdminOAuthProviderInput {
  name: string
  slug: string
  icon: string
  enabled: boolean
  client_id: string
  client_secret?: string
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

export const adminOAuthProvidersQuery = () =>
  queryOptions({
    queryKey: ['admin', 'oauth-providers'],
    queryFn: async (): Promise<AdminOAuthProvider[]> => {
      const rows = await api.get<unknown[]>('/custom-oauth-provider/')
      return (Array.isArray(rows) ? rows : []).map(normalizeAdminOAuthProvider)
    },
    staleTime: 15_000,
  })

export async function createAdminOAuthProvider(
  input: AdminOAuthProviderInput,
): Promise<AdminOAuthProvider> {
  const created = await api.post<unknown>('/custom-oauth-provider/', input)
  return normalizeAdminOAuthProvider(created)
}

export async function updateAdminOAuthProvider(
  id: number,
  input: AdminOAuthProviderInput,
): Promise<AdminOAuthProvider> {
  const updated = await api.put<unknown>(`/custom-oauth-provider/${id}`, input)
  return normalizeAdminOAuthProvider(updated)
}

/** Toggle uses PUT with only `enabled`; the backend keeps every other field. */
export async function setAdminOAuthProviderEnabled(
  id: number,
  enabled: boolean,
): Promise<void> {
  await api.put<unknown>(`/custom-oauth-provider/${id}`, { enabled })
}

export async function deleteAdminOAuthProvider(id: number): Promise<void> {
  await api.delete<unknown>(`/custom-oauth-provider/${id}`)
}

/** Subset of the OIDC discovery document the form can backfill. */
export interface AdminOAuthDiscoveryDocument {
  authorization_endpoint?: string
  token_endpoint?: string
  userinfo_endpoint?: string
  scopes_supported?: string[]
}

export interface AdminOAuthDiscovery {
  well_known_url: string
  discovery: AdminOAuthDiscoveryDocument
}

export interface AdminOAuthDiscoveryInput {
  well_known_url?: string
  issuer_url?: string
}

export async function discoverAdminOAuthProvider(
  input: AdminOAuthDiscoveryInput,
): Promise<AdminOAuthDiscovery> {
  const raw = await api.post<unknown>('/custom-oauth-provider/discovery', input)
  const row = record(raw)
  const discovery = record(row.discovery)
  const scopes = discovery.scopes_supported
  return {
    well_known_url: text(row.well_known_url),
    discovery: {
      authorization_endpoint: text(discovery.authorization_endpoint),
      token_endpoint: text(discovery.token_endpoint),
      userinfo_endpoint: text(discovery.userinfo_endpoint),
      scopes_supported: Array.isArray(scopes)
        ? scopes.filter((item): item is string => typeof item === 'string')
        : [],
    },
  }
}
