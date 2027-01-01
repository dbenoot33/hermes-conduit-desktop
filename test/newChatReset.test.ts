import { afterEach, describe, expect, it, vi } from 'vitest'
import { forgetReplacedChat, noteReplacedChat, REPLACED_PATH, REPLACED_WAIT_MS, tellReplacedChat } from '../src/renderer/src/state/newChatReset'

afterEach(() => vi.useRealTimers())

describe('/new tells Hermes which chat was replaced (hermes-conduit issue 5498)', () => {
  it('names both chats once the new one is made, and only once', async () => {
    const http = vi.fn().mockResolvedValue({ ok: true, told: true })
    noteReplacedChat(7, 'old')
    await tellReplacedChat(http, REPLACED_PATH, 7, 'new')
    await tellReplacedChat(http, REPLACED_PATH, 7, 'newer')
    expect(http.mock.calls).toEqual([['POST', REPLACED_PATH, { old_session_id: 'old', new_session_id: 'new' }]])
  })

  it('says nothing for a new chat /new did not open', async () => {
    const http = vi.fn().mockResolvedValue({})
    noteReplacedChat(8, 'old')
    noteReplacedChat(9, null)
    await tellReplacedChat(http, REPLACED_PATH, 9, 'new')
    await tellReplacedChat(http, REPLACED_PATH, undefined, 'new')
    expect(http).not.toHaveBeenCalled()
    await tellReplacedChat(http, REPLACED_PATH, 8, 'new')
    expect(http).toHaveBeenCalledTimes(1)
  })

  it('says nothing for a question opened another way after a /new that never sent', async () => {
    const http = vi.fn().mockResolvedValue({})
    noteReplacedChat(undefined, 'old')
    forgetReplacedChat(undefined)
    await tellReplacedChat(http, REPLACED_PATH, undefined, 'new')
    expect(http).not.toHaveBeenCalled()
  })

  it('never holds or fails the first message', async () => {
    noteReplacedChat(undefined, 'old')
    await tellReplacedChat(vi.fn().mockRejectedValue(new Error('404')), REPLACED_PATH, undefined, 'new')
    vi.useFakeTimers()
    noteReplacedChat(undefined, 'old')
    const waiting = tellReplacedChat(() => new Promise(() => {}), REPLACED_PATH, undefined, 'new')
    await vi.advanceTimersByTimeAsync(REPLACED_WAIT_MS)
    await waiting
  })
})
