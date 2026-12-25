// @vitest-environment happy-dom
import { act } from 'react'
import { describe, expect, it } from 'vitest'
import type { BrowserTab } from '../src/shared/sharedBrowser'
import { useBrowserNote } from '../src/renderer/src/state/sharedBrowser'
import { renderHook } from './hookHarness'

const NOTE = 'This page is still loading. Try Mark again once it’s in.'
const tab = (over: Partial<BrowserTab> = {}): BrowserTab => ({ id: 't1', url: 'https://cabins.example/', title: '', loading: true, canGoBack: false, canGoForward: false, ...over })

/** The bar's note for a tab, with Mark's "still loading" said while its page is coming. */
function noted() {
  const hook = renderHook(({ active }: { active: BrowserTab | null }) => useBrowserNote(active), { active: tab() })
  act(() => hook.result()[1](NOTE, 'loading'))
  return hook
}

describe("Mark's still-loading note (#899)", () => {
  it('stays while the page is still coming', () => {
    const hook = noted()
    hook.rerender({ active: tab({ title: 'Cabins' }) })
    expect(hook.result()[0]).toBe(NOTE)
    hook.unmount()
  })

  it('goes once the page is in, though the tab and its address are the same', () => {
    const hook = noted()
    hook.rerender({ active: tab({ loading: false }) })
    expect(hook.result()[0]).toBeNull()
    hook.unmount()
  })

  it('goes once marking starts', () => {
    const hook = noted()
    hook.rerender({ active: tab({ marking: true }) })
    expect(hook.result()[0]).toBeNull()
    hook.unmount()
  })

  it("gives way to an error line that comes after it, as Mark's reload note on a stopped page does (#1026)", () => {
    const hook = renderHook(({ active }: { active: BrowserTab | null }) => useBrowserNote(active), { active: tab({ loading: false }) })
    act(() => hook.result()[1]('This page didn’t finish loading. Reload it, then try Mark.', 'loading'))
    expect(hook.result()[0]).toBe('This page didn’t finish loading. Reload it, then try Mark.')
    hook.rerender({ active: tab({ loading: false, error: 'This page stopped working.' }) })
    expect(hook.result()[0]).toBeNull()
    hook.unmount()
  })

  it("keeps a password manager's note when an error line comes", () => {
    const hook = renderHook(({ active }: { active: BrowserTab | null }) => useBrowserNote(active), { active: tab({ loading: false }) })
    act(() => hook.result()[1]('Filled in. Look it over, then sign in.'))
    hook.rerender({ active: tab({ loading: false, error: 'This page stopped working.' }) })
    expect(hook.result()[0]).toBe('Filled in. Look it over, then sign in.')
    hook.unmount()
  })

  it('goes with another tab', () => {
    const hook = noted()
    hook.rerender({ active: tab({ id: 't2' }) })
    expect(hook.result()[0]).toBeNull()
    hook.unmount()
  })

  it("keeps a password manager's note said while the page was loading, once it's in and when marking starts", () => {
    const hook = renderHook(({ active }: { active: BrowserTab | null }) => useBrowserNote(active), { active: tab() })
    act(() => hook.result()[1]('No sign-in is saved for cabins.example. Add one in Settings › Passwords & logins.'))
    hook.rerender({ active: tab({ loading: false }) })
    expect(hook.result()[0]).toBe('No sign-in is saved for cabins.example. Add one in Settings › Passwords & logins.')
    hook.rerender({ active: tab({ loading: false, marking: true }) })
    expect(hook.result()[0]).toBe('No sign-in is saved for cabins.example. Add one in Settings › Passwords & logins.')
    hook.unmount()
  })

  it("keeps a note said once the page is in, such as a password manager's", () => {
    const hook = renderHook(({ active }: { active: BrowserTab | null }) => useBrowserNote(active), { active: tab({ loading: false }) })
    act(() => hook.result()[1]('Filled in. Look it over, then sign in.'))
    hook.rerender({ active: tab({ loading: false, title: 'Sign in' }) })
    expect(hook.result()[0]).toBe('Filled in. Look it over, then sign in.')
    hook.unmount()
  })
})

describe('the passkey note (desktop#1143)', () => {
  const PASSKEY = 'Passkeys can’t open here.'
  it('says it is the passkey note, and stays while the page loads', () => {
    const hook = renderHook(({ active }: { active: BrowserTab | null }) => useBrowserNote(active), { active: tab() })
    act(() => hook.result()[1](PASSKEY, 'passkey'))
    expect(hook.result()[2]).toBe('passkey')
    hook.rerender({ active: tab({ loading: false }) })
    expect(hook.result()[0]).toBe(PASSKEY)
    hook.unmount()
  })

  it('goes when the page goes elsewhere', () => {
    const hook = renderHook(({ active }: { active: BrowserTab | null }) => useBrowserNote(active), { active: tab({ loading: false }) })
    act(() => hook.result()[1](PASSKEY, 'passkey'))
    hook.rerender({ active: tab({ loading: false, url: 'https://cabins.example/account' }) })
    expect(hook.result()[0]).toBeNull()
    expect(hook.result()[2]).toBeUndefined()
    hook.unmount()
  })
})

describe('the recovery reload note', () => {
  const RELOADED = 'The page was reloaded because it stopped responding'

  it('stays once the page is back and when marking starts', () => {
    const hook = renderHook(({ active }: { active: BrowserTab | null }) => useBrowserNote(active), { active: tab() })
    act(() => hook.result()[1](RELOADED, 'recovery'))
    expect(hook.result()[2]).toBe('recovery')
    hook.rerender({ active: tab({ loading: false }) })
    expect(hook.result()[0]).toBe(RELOADED)
    hook.rerender({ active: tab({ loading: false, marking: true }) })
    expect(hook.result()[0]).toBe(RELOADED)
    hook.unmount()
  })

  it('gives way to an error line when the recovery reload failed', () => {
    const hook = renderHook(({ active }: { active: BrowserTab | null }) => useBrowserNote(active), { active: tab() })
    act(() => hook.result()[1](RELOADED, 'recovery'))
    hook.rerender({ active: tab({ loading: false, error: 'This page stopped working. Reload it to try again.' }) })
    expect(hook.result()[0]).toBeNull()
    hook.unmount()
  })

  it('goes with another tab or address', () => {
    const hook = renderHook(({ active }: { active: BrowserTab | null }) => useBrowserNote(active), { active: tab() })
    act(() => hook.result()[1](RELOADED, 'recovery'))
    hook.rerender({ active: tab({ url: 'https://cabins.example/next' }) })
    expect(hook.result()[0]).toBeNull()
    hook.unmount()
  })
})
