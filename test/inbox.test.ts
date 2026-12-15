// @vitest-environment happy-dom
import { act, createElement, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  applyInboxError,
  applyInboxList,
  applyInboxUnsupported,
  beginOptimisticInboxRead,
  confirmOptimisticInboxRead,
  decodeInboxList,
  enterInboxScope,
  inboxScopeKey,
  initialInboxState,
  isMissingInboxRpc,
  isRunningInboxSession,
  isStaleInboxList,
  rollbackOptimisticInboxRead
} from '../src/renderer/src/state/inbox'
import { useInbox, type InboxHandle } from '../src/renderer/src/state/useInbox'

afterEach(() => {
  document.body.innerHTML = ''
})

describe('Hermes scheduled-job Inbox state', () => {
  it('decodes inbox.list payloads and falls back when job_name is blank', () => {
    const decoded = decodeInboxList({
      items: [
        {
          session_id: 'local-run-1',
          job_id: 'job-1',
          job_name: 'Release Brief',
          delivered_at: 1765000000.5,
          preview: '  All checks green.  ',
          unread: true,
          running: false
        },
        {
          session_id: 'local-run-2',
          job_id: 'job-2',
          job_name: '',
          delivered_at: 1765000100,
          preview: '',
          unread: false,
          running: true
        }
      ],
      unread_count: 1
    })

    expect(decoded.unreadCount).toBe(1)
    expect(decoded.items).toHaveLength(2)
    expect(decoded.items[0]).toEqual({
      sessionId: 'local-run-1',
      jobId: 'job-1',
      jobName: 'Release Brief',
      deliveredAt: 1765000000.5,
      preview: 'All checks green.',
      unread: true,
      running: false
    })
    expect(decoded.items[1]?.jobName).toBe('job-2')
    expect(decoded.items[1]?.running).toBe(true)
  })

  it('preserves optimistic read toggles across stale list responses, rolls back on failure, and adopts serverUnread on confirm', () => {
    const scope = inboxScopeKey('https://hermes.local', 'default')
    let state = enterInboxScope(initialInboxState(), scope, true)
    const list = {
      items: [
        { sessionId: 's1', jobId: 'j1', jobName: 'Brief', deliveredAt: 100, preview: 'Hi', unread: true, running: false },
        { sessionId: 's2', jobId: 'j2', jobName: 'Build', deliveredAt: 200, preview: 'Running', unread: true, running: true }
      ],
      unreadCount: 2
    }

    state = applyInboxList(state, list, scope)
    expect(state.available).toBe(true)
    expect(state.unsupported).toBe(false)
    expect(state.loaded).toBe(true)
    expect(state.unreadCount).toBe(2)
    expect(isRunningInboxSession(state, 's2')).toBe(true)
    expect(isRunningInboxSession(state, 's1')).toBe(false)

    const opt = beginOptimisticInboxRead(state, 's1', true, scope)
    expect(opt.changed).toBe(true)
    state = opt.state
    expect(state.unreadCount).toBe(1)
    expect(state.items[0]?.unread).toBe(false)

    // Stale inbox.list must not overwrite unconfirmed optimistic read.
    state = applyInboxList(state, list, scope)
    expect(state.unreadCount).toBe(1)
    expect(state.items[0]?.unread).toBe(false)

    // Failure rolls back cleanly.
    state = rollbackOptimisticInboxRead(state, 's1', scope, opt.token)
    expect(state.unreadCount).toBe(2)
    expect(state.items[0]?.unread).toBe(true)

    // Confirm clears pending write and adopts serverUnread even if it differs from requested.
    const again = beginOptimisticInboxRead(state, 's1', true, scope)
    state = confirmOptimisticInboxRead(again.state, 's1', true, scope, again.token)
    expect(state.pendingWrites).toEqual({})
    expect(state.items[0]?.unread).toBe(true)
    expect(state.unreadCount).toBe(2)
  })

  it("settles overlapping toggles by their own writes: an older confirm can't strand a newer failure (issue 1826)", () => {
    const scope = inboxScopeKey('https://hermes.local', 'default')
    const list = {
      items: [{ sessionId: 's1', jobId: 'j1', jobName: 'Brief', deliveredAt: 100, preview: 'Hi', unread: true, running: false }],
      unreadCount: 1
    }
    let state = applyInboxList(enterInboxScope(initialInboxState(), scope, true), list, scope)
    const first = beginOptimisticInboxRead(state, 's1', true, scope) // read
    const second = beginOptimisticInboxRead(first.state, 's1', false, scope) // unread again
    state = second.state
    expect(state.items[0]?.unread).toBe(true)

    // The older write lands: the server now holds read, and the newer write still shows.
    state = confirmOptimisticInboxRead(state, 's1', false, scope, first.token)
    expect(state.items[0]?.unread).toBe(true)
    expect(state.pendingWrites).toEqual({ s1: true })

    // The newer write fails: the row goes back to what the server holds.
    state = rollbackOptimisticInboxRead(state, 's1', scope, second.token)
    expect(state.items[0]?.unread).toBe(false)
    expect(state.unreadCount).toBe(0)
    expect(state.pendingWrites).toEqual({})
  })

  it('leaves the row to the newest write when an older answer comes after it', () => {
    const scope = inboxScopeKey('https://hermes.local', 'default')
    const list = {
      items: [{ sessionId: 's1', jobId: 'j1', jobName: 'Brief', deliveredAt: 100, preview: 'Hi', unread: true, running: false }],
      unreadCount: 1
    }
    let state = applyInboxList(enterInboxScope(initialInboxState(), scope, true), list, scope)
    const first = beginOptimisticInboxRead(state, 's1', true, scope) // read
    const second = beginOptimisticInboxRead(first.state, 's1', false, scope) // unread again
    // The newer answer comes first and settles the row; the older one comes late.
    state = confirmOptimisticInboxRead(second.state, 's1', true, scope, second.token)
    const settled = state.readEpoch
    state = confirmOptimisticInboxRead(state, 's1', false, scope, first.token)
    expect(state.items[0]?.unread).toBe(true)
    expect(state.unreadCount).toBe(1)
    expect(state.readEpoch).toBe(settled + 1)
  })

  it('drops a list asked for before a write settled', () => {
    const scope = inboxScopeKey('https://hermes.local', 'default')
    const list = {
      items: [{ sessionId: 's1', jobId: 'j1', jobName: 'Brief', deliveredAt: 100, preview: 'Hi', unread: true, running: false }],
      unreadCount: 1
    }
    let state = applyInboxList(enterInboxScope(initialInboxState(), scope, true), list, scope)
    const asked = state.readEpoch
    const write = beginOptimisticInboxRead(state, 's1', true, scope)
    state = confirmOptimisticInboxRead(write.state, 's1', false, scope, write.token)
    expect(isStaleInboxList(state, asked)).toBe(true)
    state = applyInboxList(state, list, scope, asked)
    expect(state.items[0]?.unread).toBe(false)
    expect(isStaleInboxList(state, state.readEpoch)).toBe(false)
  })

  it('isolates scopes, keeps items on transient errors, and marks unsupported on -32601', () => {
    const scopeA = inboxScopeKey('https://a.local', 'default')
    const scopeA2 = inboxScopeKey('https://a.local', 'ops')
    const scopeB = inboxScopeKey('https://b.local', 'default')

    let state = enterInboxScope(initialInboxState(), scopeA, true)
    const list = {
      items: [{ sessionId: 's1', jobId: 'j1', jobName: 'Brief', deliveredAt: 100, preview: 'Hi', unread: true, running: false }],
      unreadCount: 1
    }
    state = applyInboxList(state, list, scopeA)
    expect(state.available).toBe(true)

    // Profile switch keeps availability on the same host, clears items.
    state = enterInboxScope(state, scopeA2, false)
    expect(state.available).toBe(true)
    expect(state.items).toHaveLength(0)

    // Late response from old scope is ignored.
    state = applyInboxList(state, list, scopeA)
    expect(state.items).toHaveLength(0)

    // Host switch resets availability and unsupported flag.
    state = enterInboxScope(state, scopeB, true)
    expect(state.available).toBe(false)
    expect(state.unsupported).toBe(false)

    state = applyInboxError(state, 'Could not load Inbox.', scopeB)
    expect(state.loadError).toBe('Could not load Inbox.')

    state = applyInboxList(state, list, scopeB)
    expect(state.loadError).toBeNull()
    state = applyInboxError(state, 'Transient', scopeB)
    expect(state.loadError).toBeNull()
    expect(state.items).toHaveLength(1)

    state = applyInboxUnsupported(state, scopeB)
    expect(state.available).toBe(false)
    expect(state.unsupported).toBe(true)
    expect(state.items).toHaveLength(0)
    expect(state.unreadCount).toBe(0)

    expect(isMissingInboxRpc({ code: -32601, message: 'Method not found' })).toBe(true)
    expect(isMissingInboxRpc(new Error('unknown method: inbox.list'))).toBe(true)
    expect(isMissingInboxRpc(new Error('timeout'))).toBe(false)
  })
})

describe('useInbox hook', () => {
  it('sends inbox.read when markRead is called in the same batched handler as sibling setState calls', async () => {
    const rpcOutcome = vi.fn(async (method: string) => {
      if (method === 'inbox.list') {
        return {
          ok: true,
          result: {
            items: [
              {
                session_id: 's1',
                job_id: 'j1',
                job_name: 'Morning Brief',
                delivered_at: 1765000000,
                preview: 'All green',
                unread: true,
                running: false
              }
            ],
            unread_count: 1
          }
        }
      }
      if (method === 'inbox.read') {
        return { ok: true, result: { session_id: 's1', unread: false } }
      }
      return { ok: true, result: {} }
    })
    ;(window as unknown as { conduit: unknown }).conduit = {
      rpcOutcome,
      onEvent: () => () => {}
    }

    let handle!: InboxHandle
    let triggerOpen!: () => void

    function Harness() {
      const [, setSection] = useState('inbox')
      const [, setSelected] = useState<string | null>(null)
      handle = useInbox(true, 'https://hermes.local', 'default')
      triggerOpen = () => {
        // Mirrors App.tsx onOpenItem: queues sibling state updates on the same fiber before markRead.
        setSelected('s1')
        setSection('chats')
        void handle.markRead('s1', true)
      }
      return null
    }

    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)

    await act(async () => {
      root.render(createElement(Harness))
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(handle.items).toHaveLength(1)
    expect(handle.unreadCount).toBe(1)

    await act(async () => {
      triggerOpen()
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(rpcOutcome).toHaveBeenCalledWith('inbox.read', { session_id: 's1', read: true })
    expect(handle.unreadCount).toBe(0)
    expect(handle.items[0]?.unread).toBe(false)

    act(() => root.unmount())
  })
})
