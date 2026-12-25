// @vitest-environment happy-dom
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { renderHook, settle } from './hookHarness'

// A chat in a window of its own drew a reply's plugin directive (GenUI's ::blocks layout) only as text: no
// plugin claiming it was loaded in that window, so the layout showed in the main view only (issue 2076).

const { refresh, unload, enabledKey } = vi.hoisted(() => ({
  refresh: vi.fn(async () => undefined),
  unload: vi.fn(),
  enabledKey: 'conduit.hermesPlugins.v1'
}))
vi.mock('../src/renderer/src/plugins/manager', () => ({
  refreshPlugins: refresh,
  unloadAllPlugins: unload,
  PLUGINS_ENABLED_KEY: enabledKey
}))

/** The renderer files are loaded through variables: tsconfig.node.json type-checks this test, and a literal path pulls tsx in without --jsx. */
type Atom<T> = { get(): T; set(value: T): void }
let useWindowPlugins: (phase: string | undefined, url: string | null | undefined) => void
let hostState: { connectionId: Atom<string>; gateway: Atom<string> }

beforeAll(async () => {
  const hook = '../src/renderer/src/state/windowPlugins'
  const sdk = '../src/renderer/src/plugins/sdk'
  ;({ useWindowPlugins } = (await import(/* @vite-ignore */ hook)) as { useWindowPlugins: typeof useWindowPlugins })
  ;({ hostState } = (await import(/* @vite-ignore */ sdk)) as { hostState: typeof hostState })
})

beforeEach(() => {
  refresh.mockClear()
  unload.mockClear()
  hostState.connectionId.set('')
  hostState.gateway.set('closed')
})

type Props = { phase?: string; url?: string | null }
const mount = (props: Props) => renderHook((p: Props) => (useWindowPlugins(p.phase, p.url), null), props)

describe('a window’s Hermes Desktop plugins', () => {
  it('are read for the open dashboard, and not while it is locked, signed out or without an address', async () => {
    const hook = mount({ phase: 'locked', url: 'https://lab.test' })
    await settle()
    expect(refresh).not.toHaveBeenCalled()
    expect(hostState.gateway.get()).toBe('closed')

    hook.rerender({ phase: 'open', url: 'https://lab.test' })
    await settle()
    expect(refresh).toHaveBeenCalledTimes(1)
    expect(refresh).toHaveBeenCalledWith('https://lab.test')
    expect(hostState.connectionId.get()).toBe('https://lab.test')
    expect(hostState.gateway.get()).toBe('open')

    hook.rerender({ phase: 'open', url: null })
    await settle()
    expect(refresh).toHaveBeenCalledTimes(1)
    expect(hostState.connectionId.get()).toBe('')
    expect(hostState.gateway.get()).toBe('closed')
    hook.unmount()
  })

  it('are read again when the dashboard opens again or another address is open', async () => {
    const hook = mount({ phase: 'open', url: 'https://one.test' })
    await settle()
    expect(refresh).toHaveBeenCalledWith('https://one.test')

    hook.rerender({ phase: 'open', url: 'https://two.test' })
    await settle()
    expect(refresh).toHaveBeenCalledTimes(2)
    expect(refresh).toHaveBeenLastCalledWith('https://two.test')

    hook.rerender({ phase: 'away', url: 'https://two.test' })
    await settle()
    hook.rerender({ phase: 'open', url: 'https://two.test' })
    await settle()
    expect(refresh).toHaveBeenCalledTimes(3)
    expect(refresh).toHaveBeenLastCalledWith('https://two.test')
    hook.unmount()
  })

  it('go when the window’s page goes', async () => {
    const hook = mount({ phase: 'open', url: 'https://lab.test' })
    await settle()
    expect(unload).not.toHaveBeenCalled()
    hook.unmount()
    expect(unload).toHaveBeenCalledTimes(1)
  })

  it('read the list again when another window turns a plugin on or off', async () => {
    const hook = mount({ phase: 'open', url: 'https://lab.test' })
    await settle()
    expect(refresh).toHaveBeenCalledTimes(1)

    window.dispatchEvent(new StorageEvent('storage', { key: 'some.other.key', newValue: '1' }))
    await settle()
    expect(refresh).toHaveBeenCalledTimes(1)

    window.dispatchEvent(new StorageEvent('storage', { key: 'conduit.hermesPlugins.v1', newValue: '{}' }))
    await settle()
    expect(refresh).toHaveBeenCalledTimes(2)
    expect(refresh).toHaveBeenLastCalledWith('https://lab.test', true)

    hook.unmount()
    window.dispatchEvent(new StorageEvent('storage', { key: 'conduit.hermesPlugins.v1', newValue: '{}' }))
    await settle()
    expect(refresh).toHaveBeenCalledTimes(2)
  })
})

describe('the wiring', () => {
  const read = (path: string) => readFileSync(join(__dirname, '../src/renderer/src', path), 'utf8')

  it('loads plugins in the main window and in a chat window, and puts a chat window’s composer on the bus', () => {
    const main = read('App.tsx')
    const chatWindow = read('components/ChatWindow.tsx')
    const chatScreen = read('components/ChatScreen.tsx')
    expect(main).toContain('useWindowPlugins(status.phase, status.url)')
    expect(main).not.toContain('refreshPlugins(')
    // Each window loads its dashboard's plugins; the chat screen (a chat window's, and the side panel's) is shared.
    expect(chatWindow).toContain('useWindowPlugins(status?.phase, status?.url)')
    // Both windows write the chat state plugins read (host.state): a chat window its own chat; a chat in the side
    // panel leaves the main window's.
    expect(main).toContain('useHostChatState(')
    expect(chatScreen).toContain('useHostChatState(')
    // The chat screen's composer is a window's primary one (not the side panel's): a plugin sending with no id reaches it.
    expect(chatScreen).toMatch(/<Composer\s+pluginSessions=\{\[chat\.liveId \?\? ''\, storedId \?\? ''\]\}\s+pluginPrimary=\{!embedded\}/)
  })
})
