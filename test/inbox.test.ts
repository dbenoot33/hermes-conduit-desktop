// @vitest-environment happy-dom
import { act, createElement, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  inboxProfileLabel,
  InboxOtherProfileError,
  settleInboxLists,
  inboxProfilesFor,
  applyInboxError,
  applyInboxList,
  applyInboxUnsupported,
  beginOptimisticInboxRead,
  confirmOptimisticInboxRead,
  decodeInboxList,
  enterInboxScope,
  inboxScopeKey,
  mergeInboxLists,
  inboxRpcProfile,
  initialInboxState,
  isMissingInboxRpc,
  isRunningInboxSession,
  isStaleInboxList,
  rollbackOptimisticInboxRead,
  forgetInboxItem,
  inboxDays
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
      handle = useInbox(true, 'https://hermes.local', ['default'])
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

// hermes-conduit issue 4615: with All profiles, the scheduled jobs read every profile All lists.
describe('All profiles', () => {
  it('reads one scope whatever the order, and merges the lists newest first with their profiles', () => {
    expect(inboxScopeKey('h', ['default', 'rei'])).toBe(inboxScopeKey('h', ['Rei', 'default']))
    expect(inboxScopeKey('h', ['default', 'rei'])).not.toBe(inboxScopeKey('h', ['default']))
    const item = (sessionId: string, deliveredAt: number) => ({ sessionId, jobId: 'j', jobName: 'J', deliveredAt, preview: '', unread: true, running: false })
    const merged = mergeInboxLists([
      { profile: 'default', response: { items: [item('s1', 100)], unreadCount: 1 } },
      { profile: 'rei', response: { items: [item('s2', 300), item('s3', 200)], unreadCount: 4 } }
    ])
    expect(merged.items.map(i => [i.sessionId, i.profile])).toEqual([['s2', 'rei'], ['s3', 'rei'], ['s1', 'default']])
    expect(merged.unreadCount).toBe(5)
    expect(inboxRpcProfile('default')).toBeNull()
    expect(inboxRpcProfile('rei')).toBe('rei')
  })

  it('lists each profile and reads a run in the profile that listed it', async () => {
    const calls: Array<[string, Record<string, unknown>]> = []
    const rpcOutcome = vi.fn(async (method: string, params: Record<string, unknown>) => {
      calls.push([method, params])
      if (method === 'inbox.list') {
        const rei = params.profile === 'rei'
        return {
          ok: true,
          result: {
            items: [{ session_id: rei ? 'r1' : 'd1', job_id: 'j', job_name: rei ? 'Rei brief' : 'Brief', delivered_at: rei ? 200 : 100, preview: '', unread: true, running: false }],
            unread_count: 1
          }
        }
      }
      return { ok: true, result: { unread: false } }
    })
    ;(window as unknown as { conduit: unknown }).conduit = { rpcOutcome, onEvent: () => () => {} }
    let handle!: InboxHandle
    const profiles = ['default', 'rei']
    function Harness() {
      handle = useInbox(true, 'https://hermes.local', profiles)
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
    await act(async () => {
      await Promise.resolve()
    })
    expect(handle.items.map(i => [i.sessionId, i.profile])).toEqual([['r1', 'rei'], ['d1', 'default']])
    expect(handle.unreadCount).toBe(2)
    await act(async () => {
      await handle.markRead('r1', true)
    })
    expect(calls.find(([m]) => m === 'inbox.read')?.[1]).toEqual({ session_id: 'r1', read: true, profile: 'rei' })
    root.unmount()
    host.remove()
  })
})

describe("another profile's Inbox failing under All", () => {
  async function inboxWith(missingIn: string) {
    const rpcOutcome = vi.fn(async (method: string, params: Record<string, unknown>) => {
      if (method === 'inbox.list' && (params.profile ?? 'default') === missingIn) {
        return { ok: false, error: 'Method not found', code: -32601 }
      }
      return { ok: true, result: { items: [], unread_count: 0 } }
    })
    ;(window as unknown as { conduit: unknown }).conduit = { rpcOutcome, onEvent: () => () => {} }
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    let handle!: InboxHandle
    const profiles = ['default', 'rei']
    function Harness() {
      handle = useInbox(true, 'https://hermes.local', profiles)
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
    await act(async () => {
      await Promise.resolve()
    })
    const seen = { unsupported: handle.unsupported, loadError: handle.loadError, warned: warn.mock.calls.length }
    warn.mockRestore()
    root.unmount()
    host.remove()
    return seen
  }

  it("fails the refresh, never marks the Inbox unsupported; the first profile's still does", async () => {
    const other = await inboxWith('rei')
    expect(other.unsupported).toBe(false)
    expect(other.loadError).toBeTruthy()
    expect(other.warned).toBe(1)
    const first = await inboxWith('default')
    expect(first.unsupported).toBe(true)
  })
})

describe("the Inbox's profiles under All (issue 4615)", () => {
  it('reads the main profile once, by either name, and each other profile All lists once', () => {
    const bots = [
      { name: 'default', isDefault: true },
      { name: 'rei', isDefault: false },
      { name: 'Rei', isDefault: false },
      { name: 'asuka', isDefault: false }
    ]
    expect(inboxProfilesFor(null, bots, [])).toEqual(['default', 'rei', 'asuka'])
    expect(inboxProfilesFor(null, [{ name: 'hermes', isDefault: true }, { name: 'rei' }], [])).toEqual(['default', 'rei'])
    expect(inboxProfilesFor(null, bots, ['asuka'])).toEqual(['default', 'rei'])
    expect(inboxProfilesFor(null, [{ name: 'default', isDefault: true }], [])).toEqual(['default'])
    expect(inboxProfilesFor('rei', bots, [])).toEqual(['rei'])
  })

  it('Show in All changing says so in this window', async () => {
    const { writeLeftOut, LEFT_OUT_EVENT } = await import('../src/renderer/src/state/profileGroups')
    const heard = vi.fn()
    window.addEventListener(LEFT_OUT_EVENT, heard)
    writeLeftOut(['rei'])
    writeLeftOut([])
    window.removeEventListener(LEFT_OUT_EVENT, heard)
    expect(heard).toHaveBeenCalledTimes(2)
  })

  it('Show in All changing in another window is heard by its storage key alone', async () => {
    const { onLeftOutChange, LEFT_OUT_KEY } = await import('../src/renderer/src/state/profileGroups')
    const heard = vi.fn()
    const off = onLeftOutChange(heard)
    window.dispatchEvent(new StorageEvent('storage', { key: 'conduit-something-else' }))
    expect(heard).not.toHaveBeenCalled()
    window.dispatchEvent(new StorageEvent('storage', { key: LEFT_OUT_KEY }))
    window.dispatchEvent(new StorageEvent('storage', { key: null }))
    expect(heard).toHaveBeenCalledTimes(2)
    off()
    window.dispatchEvent(new StorageEvent('storage', { key: LEFT_OUT_KEY }))
    expect(heard).toHaveBeenCalledTimes(2)
  })

  it("names the default profile's runs after the main bot whatever it is called", () => {
    const bots = [
      { name: 'furina', title: 'Furina', isDefault: true },
      { name: 'rei', title: 'Rei Ayanami' }
    ]
    expect(inboxProfileLabel('default', bots)).toBe('Furina')
    expect(inboxProfileLabel('rei', bots)).toBe('Rei Ayanami')
    expect(inboxProfileLabel('asuka', bots)).toBe('asuka')
    expect(inboxProfileLabel('default', [{ name: 'default', title: 'Hermes' }, { name: 'x', isDefault: true }])).toBe('Hermes')
  })

  it("asks every profile, and another profile's failure is a failed refresh, not an Inbox Hermes lacks", async () => {
    const asked: string[] = []
    const ok = { items: [], unreadCount: 0 }
    const missing = Object.assign(new Error('method not found'), { code: -32601 })
    const failing = (bad: string) => async (profile: string) => {
      asked.push(profile)
      if (profile === bad) throw missing
      return ok
    }
    const other = await settleInboxLists(['default', 'rei', 'asuka'], failing('rei')).catch(e => e)
    expect(asked).toEqual(['default', 'rei', 'asuka'])
    expect(other).toBeInstanceOf(InboxOtherProfileError)
    expect(other.profile).toBe('rei')
    expect(isMissingInboxRpc(other)).toBe(false)
    const first = await settleInboxLists(['default', 'rei'], failing('default')).catch(e => e)
    expect(first).toBe(missing)
    expect(isMissingInboxRpc(first)).toBe(true)
    expect(await settleInboxLists(['default', 'rei'], async () => ok)).toHaveLength(2)
  })
})

describe('A report deleted from the Inbox (hermes-conduit issue 5336)', () => {
  const item = (sessionId: string, unread = false, deliveredAt = 100) => ({ sessionId, jobId: 'j', jobName: 'Brief', deliveredAt, preview: '', unread, running: false })
  const listed = applyInboxList(enterInboxScope(initialInboxState(), 'h', true), { items: [item('a', true), item('b')], unreadCount: 3 }, 'h')

  it('takes its row and its unread with it, and drops a list asked for before', () => {
    const next = forgetInboxItem(listed, 'a', 'h')
    expect(next.items.map(i => i.sessionId)).toEqual(['b'])
    expect(next.unreadCount).toBe(2)
    expect(isStaleInboxList(next, listed.readEpoch)).toBe(true)
    expect(forgetInboxItem(listed, 'b', 'h').unreadCount).toBe(3)
  })

  it('leaves another dashboard or profile shown since as it was', () => {
    expect(forgetInboxItem(listed, 'a', 'other')).toBe(listed)
  })
})

describe('The Inbox by day (hermes-conduit issue 5309)', () => {
  it('groups the runs by the day they arrived, in the list order', () => {
    const now = new Date(2026, 11, 28, 9).getTime()
    const at = (day: number, hour: number) => new Date(2026, 11, day, hour).getTime() / 1000
    const run = (sessionId: string, deliveredAt: number) => ({ sessionId, jobId: 'j', jobName: 'J', deliveredAt, preview: '', unread: false, running: false })
    const days = inboxDays([run('a', at(28, 8)), run('b', at(28, 1)), run('c', at(27, 23)), run('d', at(2, 5)), run('e', 0)], now)
    expect(days.map(d => [d.day, d.items.map(i => i.sessionId)])).toEqual([
      ['Today', ['a', 'b']],
      ['Yesterday', ['c']],
      ['Dec 2', ['d']],
      [null, ['e']]
    ])
    // A day keeps its key when its first run goes and past midnight; one the list comes back to is told apart.
    const again = inboxDays([run('b', at(28, 1)), run('c', at(27, 23)), run('f', at(28, 2))], now + 86_400_000)
    expect(again.slice(0, 2).map(d => d.key)).toEqual(days.slice(0, 2).map(d => d.key))
    expect(new Set(again.map(d => d.key)).size).toBe(3)
  })
})
