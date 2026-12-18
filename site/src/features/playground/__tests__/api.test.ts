import { describe, expect, it, vi } from 'vitest'

import { api } from '@/lib/api'

import { postPlaygroundChat } from '../api'

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>()
  return {
    ...actual,
    api: { get: vi.fn(), post: vi.fn() },
  }
})

const mockedPost = vi.mocked(api.post)

describe('postPlaygroundChat', () => {
  it('posts to /pg/chat/completions with the browser session and extracts the reply', async () => {
    mockedPost.mockResolvedValueOnce({
      choices: [{ message: { content: 'hello from the model' } }],
    } as never)

    const reply = await postPlaygroundChat('deepseek-chat', [
      { role: 'user', content: 'hi' },
    ])

    expect(reply).toBe('hello from the model')
    expect(mockedPost).toHaveBeenCalledWith(
      '/pg/chat/completions',
      {
        model: 'deepseek-chat',
        messages: [{ role: 'user', content: 'hi' }],
        max_tokens: 2048,
        stream: false,
      },
      expect.objectContaining({ signal: expect.anything() }),
    )
  })

  it('lets a caller cap the reply length and override the empty-reply message', async () => {
    mockedPost.mockResolvedValueOnce({ choices: [] } as never)

    await expect(
      postPlaygroundChat('deepseek-chat', [{ role: 'user', content: 'hi' }], {
        maxTokens: 512,
        emptyReply: '没有内容',
      }),
    ).rejects.toThrow('没有内容')

    expect(mockedPost).toHaveBeenCalledWith(
      '/pg/chat/completions',
      expect.objectContaining({ max_tokens: 512, stream: false }),
      expect.objectContaining({ signal: expect.anything() }),
    )
  })

  it('rejects an empty reply with the playground fallback', async () => {
    mockedPost.mockResolvedValueOnce({
      choices: [{ message: {} }],
    } as never)

    await expect(
      postPlaygroundChat('deepseek-chat', [{ role: 'user', content: 'hi' }]),
    ).rejects.toThrow()
  })
})
