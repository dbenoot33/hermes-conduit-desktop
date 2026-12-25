// @vitest-environment happy-dom
import { beforeAll, describe, expect, it } from 'vitest'
import { renderHook, settle } from './hookHarness'

// A chat window runs the dashboard's Hermes Desktop plugins now (issue 2076), so
// plugins read this chat's host.state there as they do in the main window.

type Atom<T> = { get(): T; set(value: T): void }
interface HostState {
  profile: Atom<string>
  activeSessionId: Atom<string | null>
  focusedSessionId: Atom<string | null>
  focusedStoredSessionId: Atom<string | null>
  focusedSessionProfile: Atom<string | null>
  focusedSessionOwner: Atom<{ connectionId: string; profile: string } | null>
  cwd: Atom<string | null>
  model: Atom<string | null>
  busy: Atom<boolean>
  busyBySession: Atom<Record<string, boolean>>
  awaitingResponse: Atom<boolean>
  focusedUsage: Atom<unknown>
}
interface ChatState {
  profile: string
  focusedProfile: string
  connectionId: string
  liveId: string | null
  storedId: string | null
  cwd: string | null
  model: string | null
  running: boolean
  awaitingFirstReply: boolean
  usage: unknown
}

/** Loaded through variables: tsconfig.node.json type-checks this test, and sdk imports tsx. */
let useHostChatState: (state: ChatState) => void
let hostState: HostState

beforeAll(async () => {
  const hook = '../src/renderer/src/state/pluginHostState'
  const sdk = '../src/renderer/src/plugins/sdk'
  ;({ useHostChatState } = (await import(/* @vite-ignore */ hook)) as { useHostChatState: typeof useHostChatState })
  ;({ hostState } = (await import(/* @vite-ignore */ sdk)) as { hostState: HostState })
})

const state = (over: Partial<ChatState> = {}): ChatState => ({
  profile: 'coder',
  focusedProfile: 'coder',
  connectionId: 'https://lab.test',
  liveId: 'live-1',
  storedId: 'stored-1',
  cwd: '/home/mike/project',
  model: 'glm-5.3',
  running: true,
  awaitingFirstReply: true,
  usage: { tokens: 42 },
  ...over
})

const mount = (s: ChatState) => renderHook((p: ChatState) => (useHostChatState(p), null), s)

describe('the chat state Hermes Desktop plugins read', () => {
  it('reports the chat on screen, as the main window does', async () => {
    const hook = mount(state())
    await settle()
    expect(hostState.profile.get()).toBe('coder')
    expect(hostState.activeSessionId.get()).toBe('live-1')
    expect(hostState.focusedSessionId.get()).toBe('live-1')
    expect(hostState.focusedStoredSessionId.get()).toBe('stored-1')
    expect(hostState.focusedSessionProfile.get()).toBe('coder')
    expect(hostState.focusedSessionOwner.get()).toEqual({ connectionId: 'https://lab.test', profile: 'coder' })
    expect(hostState.cwd.get()).toBe('/home/mike/project')
    expect(hostState.model.get()).toBe('glm-5.3')
    expect(hostState.busy.get()).toBe(true)
    expect(hostState.busyBySession.get()).toEqual({ 'live-1': true })
    expect(hostState.awaitingResponse.get()).toBe(true)
    expect(hostState.focusedUsage.get()).toEqual({ tokens: 42 })
    hook.unmount()
  })

  it('leaves the focused-session fields empty for a chat with no stored id yet and marks no busy session', async () => {
    const hook = mount(state({ storedId: null, liveId: null, running: false, awaitingFirstReply: false, usage: null }))
    await settle()
    expect(hostState.focusedStoredSessionId.get()).toBeNull()
    expect(hostState.focusedSessionProfile.get()).toBeNull()
    expect(hostState.focusedSessionOwner.get()).toBeNull()
    expect(hostState.busy.get()).toBe(false)
    expect(hostState.busyBySession.get()).toEqual({})
    expect(hostState.awaitingResponse.get()).toBe(false)
    expect(hostState.focusedUsage.get()).toBeNull()
    hook.unmount()
  })
})
