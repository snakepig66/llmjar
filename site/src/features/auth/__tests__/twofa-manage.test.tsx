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

const CODE_METHODS = {
  scope: '2fa.disable',
  methods: [{ method: '2fa', available: true }],
  oauth_providers: [],
  password_encryption_enabled: false,
}

let calls: RecordedCall[] = []
let statusRequests = 0
let enabledNow = true
let lockedNow = false
let backupRemaining = 8
let statusError: string | null = null
let methodsResult: unknown = CODE_METHODS
let verifyResult: (body: unknown) => MockResult
let disableResult: (call: RecordedCall) => MockResult
let backupResult: (call: RecordedCall) => MockResult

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
    if (statusError) return jsonResponse({ success: false, message: statusError }, 500)
    const status: Record<string, unknown> = { enabled: enabledNow, locked: lockedNow }
    if (enabledNow) status.backup_codes_remaining = backupRemaining
    return ok(status)
  }
  if (url.startsWith('/api/verify/methods')) {
    return ok(methodsResult)
  }
  if (url === '/api/verify' && method === 'POST') {
    const result = verifyResult(call.body)
    return jsonResponse(result.body, result.status ?? 200)
  }
  if (url === '/api/user/2fa/disable' && method === 'POST') {
    const result = disableResult(call)
    return jsonResponse(result.body, result.status ?? 200)
  }
  if (url === '/api/user/2fa/backup_codes' && method === 'POST') {
    const result = backupResult(call)
    return jsonResponse(result.body, result.status ?? 200)
  }
  return jsonResponse({ success: false, message: 'not found' }, 404)
})

beforeEach(() => {
  calls = []
  statusRequests = 0
  enabledNow = true
  lockedNow = false
  backupRemaining = 8
  statusError = null
  methodsResult = CODE_METHODS
  verifyResult = () => ({ body: { success: true, data: { proof_token: 'code-proof' } } })
  disableResult = () => {
    enabledNow = false
    return {
      body: {
        success: true,
        data: {
          access_token: 'disable-token',
          access_expires_at: 1_900_000_000,
          session: { sid: 'sid-3' },
        },
      },
    }
  }
  backupResult = () => {
    backupRemaining = 10
    return {
      body: {
        success: true,
        data: {
          access_token: 'backup-token',
          access_expires_at: 1_900_000_000,
          session: { sid: 'sid-4' },
          backup_codes: ['WXYZ-1234', 'QRST-5678'],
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

async function openDisableDialog() {
  renderCard()
  fireEvent.click(await screen.findByRole('button', { name: '关闭两步验证' }))
  const dialog = await screen.findByRole('dialog')
  expect(within(dialog).getByRole('heading', { name: '关闭两步验证' })).toBeTruthy()
  return dialog
}

function readSessionToken(): string | undefined {
  const session = JSON.parse(localStorage.getItem('token-market.auth.v1') ?? '{}') as {
    accessToken?: string
  }
  return session.accessToken
}

describe('2FA management flows', () => {
  it('disables 2FA after verifying a code, rotates the session and refreshes status', async () => {
    const dialog = await openDisableDialog()
    expect(screen.getByText('已开启')).toBeTruthy()
    expect(screen.getByText('剩余备份码 8 个')).toBeTruthy()
    expect(
      within(dialog).getByText('关闭两步验证后，现有备份码会全部失效。请确认你仍保留其他登录方式。'),
    ).toBeTruthy()

    fireEvent.click(within(dialog).getByRole('button', { name: '验证并关闭' }))
    expect(await within(dialog).findByRole('alert')).toBeTruthy()
    expect(within(dialog).getByText('请输入动态码或备份码。')).toBeTruthy()
    expect(calls.some((call) => call.url === '/api/user/2fa/disable')).toBe(false)

    fireEvent.change(within(dialog).getByLabelText('动态码或备份码'), {
      target: { value: '123456' },
    })
    fireEvent.click(within(dialog).getByRole('button', { name: '验证并关闭' }))

    await waitFor(() =>
      expect(calls.some((call) => call.url === '/api/user/2fa/disable')).toBe(true),
    )
    const methodsCall = calls.find((call) => call.url.startsWith('/api/verify/methods'))
    expect(methodsCall?.url).toContain('scope=2fa.disable')
    expect(calls.find((call) => call.url === '/api/verify')?.body).toEqual({
      method: '2fa',
      scope: '2fa.disable',
      code: '123456',
    })
    expect(calls.find((call) => call.url === '/api/user/2fa/disable')?.headers.get('x-security-proof')).toBe(
      'code-proof',
    )
    await waitFor(() => expect(readSessionToken()).toBe('disable-token'))

    expect(await screen.findByText('两步验证已关闭')).toBeTruthy()
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(await screen.findByText('未开启')).toBeTruthy()
    expect(await screen.findByRole('button', { name: '开启两步验证' })).toBeTruthy()
    expect(statusRequests).toBeGreaterThanOrEqual(2)
  })

  it('shows the locked status and disables destructive actions', async () => {
    lockedNow = true
    renderCard()

    expect(await screen.findByText('已锁定')).toBeTruthy()
    expect(
      screen.getByText(
        '验证失败次数过多，两步验证已被临时锁定；锁定期间不能关闭两步验证或重新生成备份码。',
      ),
    ).toBeTruthy()
    expect(
      (screen.getByRole('button', { name: '重新生成备份码' }) as HTMLButtonElement).disabled,
    ).toBe(true)
    expect(
      (screen.getByRole('button', { name: '关闭两步验证' }) as HTMLButtonElement).disabled,
    ).toBe(true)
    expect(screen.queryByRole('button', { name: '开启两步验证' })).toBeNull()
  })

  it('keeps the disable dialog open after a wrong code and allows a retry', async () => {
    let attempts = 0
    verifyResult = () => {
      attempts += 1
      if (attempts === 1) {
        return {
          body: {
            success: false,
            code: 'SECURITY_VERIFICATION_FAILED',
            message: 'Verification failed. Please try again.',
          },
        }
      }
      return { body: { success: true, data: { proof_token: 'code-proof' } } }
    }
    const dialog = await openDisableDialog()
    const input = within(dialog).getByLabelText('动态码或备份码')

    fireEvent.change(input, { target: { value: '000000' } })
    fireEvent.click(within(dialog).getByRole('button', { name: '验证并关闭' }))

    expect(await within(dialog).findByRole('alert')).toBeTruthy()
    expect(within(dialog).getByText('验证码不正确，请重新输入。')).toBeTruthy()
    expect(calls.some((call) => call.url === '/api/user/2fa/disable')).toBe(false)
    expect(screen.getByRole('dialog')).toBeTruthy()

    fireEvent.change(input, { target: { value: '123456' } })
    fireEvent.click(within(dialog).getByRole('button', { name: '验证并关闭' }))

    await waitFor(() =>
      expect(calls.some((call) => call.url === '/api/user/2fa/disable')).toBe(true),
    )
    expect(await screen.findByText('两步验证已关闭')).toBeTruthy()
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })

  it('regenerates backup codes with a numeric authenticator code and shows them once', async () => {
    renderCard()
    fireEvent.click(await screen.findByRole('button', { name: '重新生成备份码' }))
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByRole('heading', { name: '重新生成备份码' })).toBeTruthy()

    fireEvent.change(within(dialog).getByLabelText('6 位动态码'), {
      target: { value: 'ABCD-1234' },
    })
    fireEvent.click(within(dialog).getByRole('button', { name: '生成新备份码' }))
    expect(await within(dialog).findByRole('alert')).toBeTruthy()
    expect(within(dialog).getByText('请输入 6 位数字验证码。')).toBeTruthy()
    expect(calls.some((call) => call.url === '/api/verify')).toBe(false)
    expect(calls.some((call) => call.url === '/api/user/2fa/backup_codes')).toBe(false)

    fireEvent.change(within(dialog).getByLabelText('6 位动态码'), {
      target: { value: '654321' },
    })
    fireEvent.click(within(dialog).getByRole('button', { name: '生成新备份码' }))

    await waitFor(() =>
      expect(calls.some((call) => call.url === '/api/user/2fa/backup_codes')).toBe(true),
    )
    const methodsCall = calls.find((call) => call.url.startsWith('/api/verify/methods'))
    expect(methodsCall?.url).toContain('scope=2fa.backup_codes.regenerate')
    expect(calls.find((call) => call.url === '/api/verify')?.body).toEqual({
      method: '2fa',
      scope: '2fa.backup_codes.regenerate',
      code: '654321',
    })
    const backupCall = calls.find((call) => call.url === '/api/user/2fa/backup_codes')
    expect(backupCall?.headers.get('x-security-proof')).toBe('code-proof')
    expect(backupCall?.body).toBeNull()
    await waitFor(() => expect(readSessionToken()).toBe('backup-token'))

    // The new codes replace the confirmation form; old codes are gone.
    expect(await within(dialog).findByText('WXYZ-1234')).toBeTruthy()
    expect(within(dialog).getByText('QRST-5678')).toBeTruthy()
    expect(within(dialog).getByRole('button', { name: '复制全部备份码' })).toBeTruthy()
    expect(within(dialog).queryByLabelText('6 位动态码')).toBeNull()
    expect(await screen.findByText('新的备份码已生成')).toBeTruthy()
    expect(await screen.findByText('剩余备份码 10 个')).toBeTruthy()
    expect(statusRequests).toBeGreaterThanOrEqual(2)

    fireEvent.click(within(dialog).getByRole('button', { name: '完成' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })

  it('shows a Chinese error when the 2FA verification method is temporarily locked', async () => {
    methodsResult = {
      scope: '2fa.disable',
      methods: [
        { method: '2fa', available: false, reason: 'Two-factor authentication is temporarily locked.' },
      ],
      oauth_providers: [],
      password_encryption_enabled: false,
    }
    const dialog = await openDisableDialog()
    fireEvent.change(within(dialog).getByLabelText('动态码或备份码'), {
      target: { value: '123456' },
    })
    fireEvent.click(within(dialog).getByRole('button', { name: '验证并关闭' }))

    expect(await within(dialog).findByRole('alert')).toBeTruthy()
    expect(within(dialog).getByText('验证失败次数过多，请稍后再试。')).toBeTruthy()
    expect(calls.some((call) => call.method === 'POST' && call.url === '/api/verify')).toBe(false)
    expect(calls.some((call) => call.url === '/api/user/2fa/disable')).toBe(false)
  })

  it('explains that a passkey-only account cannot complete the action here', async () => {
    methodsResult = {
      scope: '2fa.disable',
      methods: [
        { method: '2fa', available: false },
        { method: 'passkey', available: true },
      ],
      oauth_providers: [],
      password_encryption_enabled: false,
    }
    const dialog = await openDisableDialog()
    fireEvent.change(within(dialog).getByLabelText('动态码或备份码'), {
      target: { value: '123456' },
    })
    fireEvent.click(within(dialog).getByRole('button', { name: '验证并关闭' }))

    expect(await within(dialog).findByRole('alert')).toBeTruthy()
    expect(
      within(dialog).getByText('当前账号只能使用通行密钥完成验证，暂时无法在这里完成这项操作。'),
    ).toBeTruthy()
    expect(calls.some((call) => call.method === 'POST' && call.url === '/api/verify')).toBe(false)
    expect(calls.some((call) => call.url === '/api/user/2fa/disable')).toBe(false)
  })

  it('shows a status error with retry and recovers', async () => {
    statusError = '两步验证状态读取失败'
    renderCard()

    expect(await screen.findByText('两步验证状态读取失败')).toBeTruthy()
    statusError = null
    fireEvent.click(screen.getByRole('button', { name: '重试' }))

    expect(await screen.findByText('已开启')).toBeTruthy()
    expect(screen.queryByText('两步验证状态读取失败')).toBeNull()
  })
})
