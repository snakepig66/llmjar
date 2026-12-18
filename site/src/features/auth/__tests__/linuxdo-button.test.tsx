import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { copy } from '@/copy'
import { api } from '@/lib/api'

import { LinuxDOButton } from '../linuxdo-button'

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
const mockedPost = vi.mocked(api.post)

function renderButton(onError: (message: string) => void = () => {}) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: 0 } },
  })
  return render(
    <QueryClientProvider client={queryClient}>
      <LinuxDOButton redirectTo="/console" onError={onError} />
    </QueryClientProvider>,
  )
}

beforeEach(() => {
  vi.clearAllMocks()
  window.sessionStorage.clear()
  mockedPost.mockResolvedValue({ flow_token: 'flow-token' } as never)
})

afterEach(() => {
  cleanup()
})

describe('LinuxDOButton', () => {
  it('disables the button and explains why when LinuxDO is not configured', async () => {
    mockedGet.mockResolvedValue({ linuxdo_oauth: false } as never)

    renderButton()

    const button = (await screen.findByRole('button', {
      name: copy.pages.login.linuxdo,
    })) as HTMLButtonElement
    expect(button.disabled).toBe(true)
    expect(await screen.findByText(copy.pages.login.linuxdoUnavailable)).toBeTruthy()

    fireEvent.click(button)
    expect(mockedPost).not.toHaveBeenCalled()
  })

  it('starts the LinuxDO handshake when the provider is enabled', async () => {
    mockedGet.mockResolvedValue({
      linuxdo_oauth: true,
      linuxdo_client_id: 'ld-client',
    } as never)
    const onError = vi.fn()

    renderButton(onError)

    const button = (await screen.findByRole('button', {
      name: copy.pages.login.linuxdo,
    })) as HTMLButtonElement
    await waitFor(() => expect(button.disabled).toBe(false))

    fireEvent.click(button)

    await waitFor(() =>
      expect(mockedPost).toHaveBeenCalledWith('/oauth/state', {
        provider: 'linuxdo',
        intent: 'login',
      }),
    )
    expect(onError).not.toHaveBeenCalled()
  })

  it('reports a start failure through onError instead of navigating', async () => {
    mockedGet.mockResolvedValue({
      linuxdo_oauth: true,
      linuxdo_client_id: 'ld-client',
    } as never)
    mockedPost.mockRejectedValue(new Error('flow unavailable'))
    const onError = vi.fn()

    renderButton(onError)

    const button = (await screen.findByRole('button', {
      name: copy.pages.login.linuxdo,
    })) as HTMLButtonElement
    await waitFor(() => expect(button.disabled).toBe(false))

    fireEvent.click(button)

    await waitFor(() => expect(onError).toHaveBeenCalledWith('flow unavailable'))
  })
})
