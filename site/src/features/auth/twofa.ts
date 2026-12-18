/**
 * Two-factor authentication (TOTP) enrollment and recovery calls for the
 * console account page.
 *
 * Backend contract (controller/twofa.go, controller/secure_verification.go):
 *  - GET  /user/2fa/status          -> { enabled, locked, backup_codes_remaining? }
 *  - GET  /verify/methods?scope=... -> { scope, methods, oauth_providers, password_encryption_enabled? }
 *  - POST /verify                   -> { proof_token, expires_at, method, scope }
 *  - POST /user/2fa/setup           (X-Security-Proof) -> { secret, qr_code_data, backup_codes, flow_token, expires_at }
 *  - POST /user/2fa/enable          -> rotates the login session (access bundle)
 *  - POST /user/2fa/disable         (X-Security-Proof) -> rotates the login session
 *  - POST /user/2fa/backup_codes    (X-Security-Proof) -> rotates the session + { backup_codes }
 *
 * Setup is a step-up operation: the user re-verifies their password once to
 * get a one-use proof for `2fa.setup`; disabling 2FA and regenerating backup
 * codes require a one-use proof bound to `2fa.disable` /
 * `2fa.backup_codes.regenerate`, verified with an authenticator or backup code.
 * Enabling, disabling and regenerating all advance the account auth version,
 * so the rotated access bundle must be applied before the next request.
 *
 * Sensitive values (secret, QR payload, backup codes) exist only in component
 * state while a dialog is open and are never written to storage or logs.
 */

import { copy } from '@/copy'
import { ApiError, api } from '@/lib/api'
import { applyAuthBundle, type AuthBundlePayload } from '@/lib/session'

const page = copy.pages.consoleAccount.twofa

export const TWOFA_SETUP_SCOPE = '2fa.setup'
export const TWOFA_DISABLE_SCOPE = '2fa.disable'
export const TWOFA_BACKUP_CODES_SCOPE = '2fa.backup_codes.regenerate'

export type TwoFAProofScope =
  | typeof TWOFA_DISABLE_SCOPE
  | typeof TWOFA_BACKUP_CODES_SCOPE

export interface TwoFAStatus {
  enabled: boolean
  locked: boolean
  backup_codes_remaining?: number
}

export interface TwoFASetupData {
  secret: string
  qr_code_data: string
  backup_codes: string[]
  flow_token: string
  expires_at: number
}

interface VerificationMethodOption {
  method: string
  available: boolean
  reason?: string
}

interface VerificationRequirements {
  scope: string
  methods: VerificationMethodOption[]
  oauth_providers: { slug: string; name: string }[]
  password_encryption_enabled: boolean
}

interface SecurityProof {
  proof_token: string
  expires_at?: number
  method?: string
  scope?: string
}

export async function fetchTwoFAStatus(): Promise<TwoFAStatus> {
  const raw = await api.get<{
    enabled?: boolean
    locked?: boolean
    backup_codes_remaining?: number
  } | null>('/user/2fa/status')
  const status: TwoFAStatus = {
    enabled: raw?.enabled === true,
    locked: raw?.locked === true,
  }
  if (
    typeof raw?.backup_codes_remaining === 'number' &&
    Number.isFinite(raw.backup_codes_remaining)
  ) {
    status.backup_codes_remaining = Math.max(0, Math.floor(raw.backup_codes_remaining))
  }
  return status
}

async function fetchVerificationRequirements(
  scope: string,
): Promise<VerificationRequirements> {
  const raw = await api.get<Partial<VerificationRequirements> | null>('/verify/methods', {
    query: { scope },
  })
  return {
    scope: raw?.scope ?? scope,
    methods: Array.isArray(raw?.methods) ? raw.methods : [],
    oauth_providers: Array.isArray(raw?.oauth_providers) ? raw.oauth_providers : [],
    password_encryption_enabled: raw?.password_encryption_enabled === true,
  }
}

/** Step-up proof for enabling 2FA: the current password, when that method is available. */
export async function requestTwoFASetupProof(password: string): Promise<string> {
  const requirements = await fetchVerificationRequirements(TWOFA_SETUP_SCOPE)
  if (requirements.password_encryption_enabled) {
    throw new ApiError(400, 'PASSWORD_ENCRYPTION_UNSUPPORTED', page.encryptionUnsupported)
  }
  const passwordMethod = requirements.methods.find((method) => method.method === 'password')
  if (!passwordMethod?.available) {
    throw new ApiError(400, 'PASSWORD_VERIFY_UNAVAILABLE', page.noPassword)
  }
  const proof = await api.post<SecurityProof | null>('/verify', {
    method: 'password',
    scope: TWOFA_SETUP_SCOPE,
    password,
  })
  if (!proof?.proof_token) throw new ApiError(200, undefined, page.failed)
  return proof.proof_token
}

/**
 * Step-up proof for disabling 2FA or regenerating backup codes: an
 * authenticator code or (for disabling) an unused backup code.
 */
export async function requestTwoFACodeProof(
  scope: TwoFAProofScope,
  code: string,
): Promise<string> {
  const requirements = await fetchVerificationRequirements(scope)
  const method = requirements.methods.find((option) => option.method === '2fa')
  if (!method?.available) {
    if (method?.reason) {
      throw new ApiError(403, 'SECURITY_VERIFICATION_LOCKED', method.reason)
    }
    const passkeyAvailable = requirements.methods.some(
      (option) => option.method === 'passkey' && option.available,
    )
    throw new ApiError(
      400,
      'TWOFA_METHOD_UNAVAILABLE',
      passkeyAvailable ? page.passkeyOnly : page.verifyUnavailable,
    )
  }
  const proof = await api.post<SecurityProof | null>('/verify', {
    method: '2fa',
    scope,
    code,
  })
  if (!proof?.proof_token) throw new ApiError(200, undefined, page.failed)
  return proof.proof_token
}

export async function startTwoFASetup(proofToken: string): Promise<TwoFASetupData> {
  const raw = await api.post<Partial<TwoFASetupData> | null>(
    '/user/2fa/setup',
    undefined,
    { headers: { 'X-Security-Proof': proofToken } },
  )
  if (!raw?.secret || !raw.qr_code_data || !raw.flow_token) {
    throw new ApiError(200, undefined, page.failed)
  }
  return {
    secret: raw.secret,
    qr_code_data: raw.qr_code_data,
    backup_codes: Array.isArray(raw.backup_codes) ? raw.backup_codes : [],
    flow_token: raw.flow_token,
    expires_at: Number(raw.expires_at ?? 0),
  }
}

export async function enableTwoFA(code: string, flowToken: string): Promise<void> {
  const bundle = await api.post<AuthBundlePayload | null>('/user/2fa/enable', {
    code,
    flow_token: flowToken,
  })
  if (bundle?.access_token) applyAuthBundle(bundle)
}

export async function disableTwoFA(proofToken: string): Promise<void> {
  const bundle = await api.post<AuthBundlePayload | null>(
    '/user/2fa/disable',
    undefined,
    { headers: { 'X-Security-Proof': proofToken } },
  )
  if (bundle?.access_token) applyAuthBundle(bundle)
}

export async function regenerateBackupCodes(proofToken: string): Promise<string[]> {
  const raw = await api.post<
    (AuthBundlePayload & { backup_codes?: string[] }) | null
  >('/user/2fa/backup_codes', undefined, {
    headers: { 'X-Security-Proof': proofToken },
  })
  if (!Array.isArray(raw?.backup_codes) || raw.backup_codes.length === 0) {
    throw new ApiError(200, undefined, page.failed)
  }
  if (raw.access_token) applyAuthBundle(raw)
  return raw.backup_codes
}

export type TwoFAFailureContext = 'password' | 'code'

const KNOWN_MESSAGE_KEYS: ReadonlyArray<readonly [RegExp, string]> = [
  [
    /current sign-in method does not support security verification/i,
    page.unsupportedSession,
  ],
]

/**
 * ApiError already localizes stable `code`s through copy.errors. The shared
 * `SECURITY_VERIFICATION_FAILED` code covers both password and authenticator
 * failures, so the caller states which one it was; unknown backend messages
 * fall back to the localized ApiError text instead of being swallowed.
 */
export function twofaErrorMessage(
  error: unknown,
  fallback: string,
  context: TwoFAFailureContext = 'code',
): string {
  if (!(error instanceof ApiError)) return fallback
  if (error.code === 'SECURITY_VERIFICATION_FAILED') {
    return context === 'password' ? page.wrongPassword : page.wrongCode
  }
  const messageKey = error.details?.message_key
  const candidates = [messageKey, error.message].filter(
    (value): value is string => typeof value === 'string' && value.length > 0,
  )
  for (const [pattern, text] of KNOWN_MESSAGE_KEYS) {
    if (candidates.some((value) => pattern.test(value))) return text
  }
  return error.message || fallback
}
