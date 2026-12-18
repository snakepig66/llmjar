import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { TwoFactorCard } from '@/features/auth/TwoFactorCard'
import { clearSession } from '@/lib/session'
import { ToastProvider } from '@/ui'

interface RecordedCall {
  url: string
  method: string
  body: unknown
  headers: Headers
}

type MockResult = { status?: number; body: unknown }

const SETUP_DATA = {
  secret: 'JBSWY3DPEHPK3PXP',
  qr_code_data:
    'otpauth://totp/LLM%20Jar:alice?secret=JBSWY3DPEHPK3PXP&issuer=LLM%20Jar&digits=6&period=30',
  backup_codes: ['ABCD-1234', 'EFGH-5678', 'IJKL-9012', 'MNOP-3456'],
  flow_token: 'flow-1',
  expires_at: 1_800_000_300,
}

const PASSWORD_METHODS = {
  scope: '2fa.setup',
  methods: [{ method: 'password', available: true }],
  oauth_providers: [],
  password_encryption_enabled: false,
}

const OAUTH_ONLY_METHODS = {
  scope: '2fa.setup',
  methods: [{ method: 'oauth', available: true }],
  oauth_providers: [{ slug: 'github', name: 'GitHub' }],
  password_encryption_enabled: false,
}

const ENCRYPTED_METHODS = {
  scope: '2fa.setup',
  methods: [{ method: 'password', available: true }],
  oauth_providers: [],
  password_encryption_enabled: true,
}

let calls: RecordedCall[] = []
let statusRequests = 0
let enabledNow = false
let hold: Promise<void> | null
let statusError: string | null
let methodsResult: unknown
let verifyResult: (body: unknown) => MockResult
let setupResult: () => MockResult
let enableResult: (call: RecordedCall) => MockResult

function deferred() {
  let resolve!: () => void
  const promise = new Promise<void>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

function ok(data: unknown): Response {
  return jsonResponse({ success: true, message: '', data })
}

const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
  const url = String(input)
  const method = init?.method ?? 'GET'
  const call: RecordedCall = {
    url,
    method,
    body: init?.body ? (JSON.parse(String(init.body)) as unknown) : null,
    headers: new Headers(init?.headers),
  }
  calls.push(call)

  if (url === '/api/user/2fa/status') {
    statusRequests += 1
    if (hold) await hold
    if (statusError) return jsonResponse({ success: false, message: statusError }, 500)
    return ok(
      enabledNow
        ? { enabled: true, locked: false, backup_codes_remaining: 10 }
        : { enabled: false, locked: false },
    )
  }
  if (url.startsWith('/api/verify/methods')) {
    return ok(methodsResult)
  }
  if (url === '/api/verify' && method === 'POST') {
    const result = verifyResult(call.body)
    return jsonResponse(result.body, result.status ?? 200)
  }
  if (url === '/api/user/2fa/setup' && method === 'POST') {
    const result = setupResult()
    return jsonResponse(result.body, result.status ?? 200)
  }
  if (url === '/api/user/2fa/enable' && method === 'POST') {
    const result = enableResult(call)
    return jsonResponse(result.body, result.status ?? 200)
  }
  return jsonResponse({ success: false, message: 'not found' }, 404)
})

beforeEach(() => {
  calls = []
  statusRequests = 0
  enabledNow = false
  hold = null
  statusError = null
  methodsResult = PASSWORD_METHODS
  verifyResult = () => ({ body: { success: true, data: { proof_token: 'setup-proof' } } })
  setupResult = () => ({ body: { success: true, data: SETUP_DATA } })
  enableResult = () => {
    enabledNow = true
    return {
      body: {
        success: true,
        data: {
          access_token: 'rotated-token',
          token_type: 'Bearer',
          access_expires_at: 1_900_000_000,
          session: { sid: 'sid-2' },
        },
      },
    }
  }
  localStorage.clear()
  clearSession()
  fetchMock.mockClear()
  vi.stubGlobal('fetch', fetchMock)
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  clearSession()
  localStorage.clear()
})

function renderCard() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: 0 } },
  })
  return render(
    <QueryClientProvider client={queryClient}>
      <ToastProvider>
        <TwoFactorCard />
      </ToastProvider>
    </QueryClientProvider>,
  )
}

async function openEnablePasswordDialog() {
  renderCard()
  fireEvent.click(await screen.findByRole('button', { name: '开启两步验证' }))
  const dialog = await screen.findByRole('dialog')
  expect(within(dialog).getByRole('heading', { name: '验证身份' })).toBeTruthy()
  return dialog
}

describe('2FA enable flow', () => {
  it('shows the loading state while the status request is pending', async () => {
    const gate = deferred()
    hold = gate.promise
    renderCard()

    expect(screen.getByRole('status', { name: '正在加载' })).toBeTruthy()

    gate.resolve()
    expect(await screen.findByRole('button', { name: '开启两步验证' })).toBeTruthy()
    expect(screen.queryByRole('status', { name: '正在加载' })).toBeNull()
  })

  it('verifies the password, renders QR/secret/backup codes and enables with a 6-digit code', async () => {
    const dialog = await openEnablePasswordDialog()

    fireEvent.change(within(dialog).getByLabelText('当前密码'), {
      target: { value: 'login-pass' },
    })
    fireEvent.click(within(dialog).getByRole('button', { name: '验证身份' }))

    await waitFor(() =>
      expect(
        calls.some((call) => call.method === 'POST' && call.url === '/api/verify'),
      ).toBe(true),
    )
    const methodsCall = calls.find((call) => call.url.startsWith('/api/verify/methods'))
    expect(methodsCall?.url).toContain('scope=2fa.setup')
    expect(calls.find((call) => call.url === '/api/verify')?.body).toEqual({
      method: 'password',
      scope: '2fa.setup',
      password: 'login-pass',
    })

    const setupCall = calls.find((call) => call.url === '/api/user/2fa/setup')
    expect(setupCall?.headers.get('x-security-proof')).toBe('setup-proof')

    // Second phase: QR code, manual secret, backup codes and the 6-digit input.
    await screen.findByRole('img', { name: '两步验证二维码' })
    const setupDialog = screen.getByRole('dialog')
    expect(within(setupDialog).getByText('JBSWY3DPEHPK3PXP')).toBeTruthy()
    expect(within(setupDialog).getByText('ABCD-1234')).toBeTruthy()
    expect(within(setupDialog).getByText('EFGH-5678')).toBeTruthy()
    expect(within(setupDialog).getByRole('button', { name: '复制密钥' })).toBeTruthy()
    expect(within(setupDialog).getByRole('button', { name: '复制全部备份码' })).toBeTruthy()
    // The password is discarded from the visible flow once the proof is used.
    expect(within(setupDialog).queryByLabelText('当前密码')).toBeNull()

    const codeInput = within(setupDialog).getByLabelText('6 位动态码')
    fireEvent.change(codeInput, { target: { value: '123' } })
    fireEvent.click(within(setupDialog).getByRole('button', { name: '确认开启' }))
    expect(await within(setupDialog).findByRole('alert')).toBeTruthy()
    expect(within(setupDialog).getByText('请输入 6 位数字验证码。')).toBeTruthy()
    expect(calls.some((call) => call.url === '/api/user/2fa/enable')).toBe(false)

    fireEvent.change(codeInput, { target: { value: '123456' } })
    fireEvent.click(within(setupDialog).getByRole('button', { name: '确认开启' }))

    await waitFor(() =>
      expect(calls.some((call) => call.url === '/api/user/2fa/enable')).toBe(true),
    )
    expect(calls.find((call) => call.url === '/api/user/2fa/enable')?.body).toEqual({
      code: '123456',
      flow_token: 'flow-1',
    })

    // Enabling advances the auth version; the rotated access token is applied.
    await waitFor(() => {
      const session = JSON.parse(localStorage.getItem('token-market.auth.v1') ?? '{}') as {
        accessToken?: string
      }
      expect(session.accessToken).toBe('rotated-token')
    })

    expect(await screen.findByText('两步验证已开启')).toBeTruthy()
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(await screen.findByText('已开启')).toBeTruthy()
    expect(await screen.findByText('剩余备份码 10 个')).toBeTruthy()
    expect(statusRequests).toBeGreaterThanOrEqual(2)
  })

  it('keeps the setup dialog open after a rejected code so the user can retry', async () => {
    let attempts = 0
    enableResult = () => {
      attempts += 1
      if (attempts === 1) {
        return {
          body: {
            success: false,
            code: 'TWOFA_CODE_INVALID',
            message: 'The authenticator code is incorrect.',
          },
        }
      }
      enabledNow = true
      return {
        body: {
          success: true,
          data: {
            access_token: 'retry-token',
            access_expires_at: 1_900_000_000,
            session: { sid: 'sid-2' },
          },
        },
      }
    }
    const dialog = await openEnablePasswordDialog()
    fireEvent.change(within(dialog).getByLabelText('当前密码'), {
      target: { value: 'login-pass' },
    })
    fireEvent.click(within(dialog).getByRole('button', { name: '验证身份' }))
    await screen.findByRole('img', { name: '两步验证二维码' })
    const setupDialog = screen.getByRole('dialog')
    const codeInput = within(setupDialog).getByLabelText('6 位动态码')

    fireEvent.change(codeInput, { target: { value: '000000' } })
    fireEvent.click(within(setupDialog).getByRole('button', { name: '确认开启' }))

    expect(await within(setupDialog).findByRole('alert')).toBeTruthy()
    expect(within(setupDialog).getByText('验证码不正确，请重新输入。')).toBeTruthy()
    expect(screen.getByRole('dialog')).toBeTruthy()
    expect(await within(setupDialog).findByText('JBSWY3DPEHPK3PXP')).toBeTruthy()

    fireEvent.change(codeInput, { target: { value: '123456' } })
    fireEvent.click(within(setupDialog).getByRole('button', { name: '确认开启' }))

    expect(await screen.findByText('两步验证已开启')).toBeTruthy()
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    await waitFor(() => {
      const session = JSON.parse(localStorage.getItem('token-market.auth.v1') ?? '{}') as {
        accessToken?: string
      }
      expect(session.accessToken).toBe('retry-token')
    })
  })

  it('shows the password failure in Chinese and does not create a setup', async () => {
    verifyResult = () => ({
      body: {
        success: false,
        code: 'SECURITY_VERIFICATION_FAILED',
        message: 'Verification failed. Please try again.',
      },
    })
    const dialog = await openEnablePasswordDialog()
    fireEvent.change(within(dialog).getByLabelText('当前密码'), {
      target: { value: 'wrong-pass' },
    })
    fireEvent.click(within(dialog).getByRole('button', { name: '验证身份' }))

    expect(await within(dialog).findByRole('alert')).toBeTruthy()
    expect(within(dialog).getByText('当前密码不正确，请重新输入。')).toBeTruthy()
    expect(calls.some((call) => call.url === '/api/user/2fa/setup')).toBe(false)
    expect(screen.getByRole('dialog')).toBeTruthy()
  })

  it('explains that an account without a password cannot start setup', async () => {
    methodsResult = OAUTH_ONLY_METHODS
    const dialog = await openEnablePasswordDialog()
    fireEvent.change(within(dialog).getByLabelText('当前密码'), {
      target: { value: 'some-pass' },
    })
    fireEvent.click(within(dialog).getByRole('button', { name: '验证身份' }))

    expect(await within(dialog).findByRole('alert')).toBeTruthy()
    expect(
      within(dialog).getByText('当前账号没有设置密码，暂时无法在这里开启两步验证；请先设置登录密码。'),
    ).toBeTruthy()
    expect(calls.some((call) => call.method === 'POST' && call.url === '/api/verify')).toBe(false)
    expect(calls.some((call) => call.url === '/api/user/2fa/setup')).toBe(false)
  })

  it('does not submit when password encryption is enabled on the server', async () => {
    methodsResult = ENCRYPTED_METHODS
    const dialog = await openEnablePasswordDialog()
    fireEvent.change(within(dialog).getByLabelText('当前密码'), {
      target: { value: 'some-pass' },
    })
    fireEvent.click(within(dialog).getByRole('button', { name: '验证身份' }))

    expect(await within(dialog).findByRole('alert')).toBeTruthy()
    expect(
      within(dialog).getByText('站点启用了密码加密传输，当前页面暂不支持该操作。'),
    ).toBeTruthy()
    expect(calls.some((call) => call.method === 'POST' && call.url === '/api/verify')).toBe(false)
  })

  it('offers a restart when the setup has expired', async () => {
    enableResult = () => ({
      status: 409,
      body: {
        success: false,
        code: 'TWOFA_SETUP_INVALID',
        message: 'The two-factor setup has expired or changed. Start setup again.',
      },
    })
    const dialog = await openEnablePasswordDialog()
    fireEvent.change(within(dialog).getByLabelText('当前密码'), {
      target: { value: 'login-pass' },
    })
    fireEvent.click(within(dialog).getByRole('button', { name: '验证身份' }))
    await screen.findByRole('img', { name: '两步验证二维码' })
    const setupDialog = screen.getByRole('dialog')

    fireEvent.change(within(setupDialog).getByLabelText('6 位动态码'), {
      target: { value: '123456' },
    })
    fireEvent.click(within(setupDialog).getByRole('button', { name: '确认开启' }))

    expect(await within(setupDialog).findByRole('alert')).toBeTruthy()
    expect(
      within(setupDialog).getByText('两步验证设置已过期或已变更，请重新获取二维码。'),
    ).toBeTruthy()

    fireEvent.click(within(setupDialog).getByRole('button', { name: '重新验证身份' }))

    // Back to the password step; the expired secret and backup codes are gone.
    const passwordDialog = await screen.findByRole('dialog')
    expect(within(passwordDialog).getByRole('heading', { name: '验证身份' })).toBeTruthy()
    expect(within(passwordDialog).getByLabelText('当前密码')).toBeTruthy()
    expect(screen.queryByText('JBSWY3DPEHPK3PXP')).toBeNull()
  })
})
