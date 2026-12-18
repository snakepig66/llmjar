import { beforeEach, describe, expect, it, vi } from 'vitest'

import { api } from '@/lib/api'

import { OAuthChallengeRequired, completeOAuthLogin } from '../api'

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

const mockedGet = vi.mocked(api.get)

describe('LinuxDO callback exchange', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    window.localStorage.clear()
    window.sessionStorage.clear()
  })

  it('exchanges the callback code and state through /oauth/linuxdo', async () => {
    const user = { id: 7, username: 'lduser', role: 1 }
    mockedGet.mockResolvedValue({ access_token: 'token-1', user } as never)

    const result = await completeOAuthLogin('linuxdo', 'code-1', 'flow-1')

    expect(mockedGet).toHaveBeenCalledWith('/oauth/linuxdo', {
      query: { code: 'code-1', state: 'flow-1' },
    })
    expect(result).toEqual(user)
  })

  it('surfaces a login challenge as OAuthChallengeRequired instead of a session', async () => {
    mockedGet.mockResolvedValue({ challenge: { require_verification: true } } as never)

    await expect(completeOAuthLogin('linuxdo', 'code-1', 'flow-1')).rejects.toBeInstanceOf(
      OAuthChallengeRequired,
    )
  })
})
