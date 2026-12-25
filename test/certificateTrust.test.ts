import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  BrowserWindow: { getAllWindows: () => [], fromWebContents: () => null },
  Menu: { buildFromTemplate: () => ({ popup: () => undefined }) },
  WebContentsView: class {},
  app: { getPath: () => '/tmp/conduit-1967', getName: () => 'Conduit' },
  clipboard: {},
  session: { fromPartition: () => ({}) },
  shell: { openExternal: () => Promise.resolve() }
}))

import { CertificateTrust, untrustedPage } from '../src/main/certificateTrust'
import { SharedBrowser } from '../src/main/sharedBrowser'

const key = 'https://hermes.example.com\u001fdefault'
const URL = 'https://192.168.1.20:8443/admin'
const SELF_SIGNED = 'net::ERR_CERT_AUTHORITY_INVALID'

/** A browser on one tab whose page is wired, and what the page and the site's certificate do to it. */
function browsing() {
  const browser = new SharedBrowser({ onState: vi.fn(), onHere: vi.fn(), onStill: vi.fn(), onNote: vi.fn() })
  const listeners = new Map<string, (...args: unknown[]) => void>()
  const loadURL = vi.fn((_url: string) => Promise.resolve())
  const contents = {
    id: 7,
    on: (name: string, listener: (...args: unknown[]) => void) => listeners.set(name, listener),
    once: vi.fn(),
    ipc: { on: vi.fn() },
    setWindowOpenHandler: vi.fn(),
    isDestroyed: () => false,
    getURL: () => URL,
    loadURL,
    navigationHistory: { canGoBack: () => false, canGoForward: () => false },
    session: { getUserAgent: () => 'Mozilla/5.0 Chrome/152.0.0.0' }
  }
  const tab = { id: 't1', view: { webContents: contents }, url: URL, title: '', loading: true, byBot: false }
  // Another tab is on screen, so nothing here lays a page over a window.
  const shown = { id: 't2', view: null, url: '', title: '', loading: false, byBot: false }
  const space = { key, tabs: [tab, shown], activeId: 't2', presenters: new Map(), windowContents: null, attached: null, working: false, paused: false, still: null, holder: null }
  const inner = browser as unknown as { spaces: Map<string, unknown>; wire: (space: unknown, tab: unknown, contents: unknown) => void }
  inner.spaces.set(key, space)
  inner.wire(space, tab, contents)
  /** Whether the page was let in past its certificate; a refused main page fails to load, as Chromium's does. */
  const certificate = (fingerprint: string, error = SELF_SIGNED, url = URL, isMainFrame = true) => {
    const event = { preventDefault: vi.fn() }
    const callback = vi.fn()
    listeners.get('certificate-error')!(event, url, error, { fingerprint }, callback, isMainFrame)
    const allowed = event.preventDefault.mock.calls.length === 1 && callback.mock.calls[0]?.[0] === true
    if (!allowed && isMainFrame) listeners.get('did-fail-load')!({}, -202, error.replace('net::', ''), url, true)
    return allowed
  }
  const state = () => browser.state(key)!.tabs[0]
  return { browser, certificate, state, loadURL, fail: (description: string, url = URL) => listeners.get('did-fail-load')!({}, -102, description, url, true) }
}

describe('a site whose certificate this computer does not trust (desktop issue 1967)', () => {
  it('stops, and says which site the user can open anyway', () => {
    const { certificate, state } = browsing()
    expect(certificate('sha256/a')).toBe(false)
    expect(state().untrusted).toBe('192.168.1.20:8443')
    expect(state().error).toContain('192.168.1.20:8443')
  })

  it('opens after the user’s Open Anyway, with that certificate and no other', () => {
    const { browser, certificate, state, loadURL } = browsing()
    certificate('sha256/a')
    browser.command(key, { kind: 'trust', tabId: 't1', host: '192.168.1.20:8443' })
    expect(loadURL).toHaveBeenCalledWith(URL)
    expect(state().untrusted).toBeUndefined()
    expect(certificate('sha256/a')).toBe(true)
    expect(certificate('sha256/a', SELF_SIGNED, 'https://192.168.1.20:8443/api', false)).toBe(true)
    expect(certificate('sha256/b')).toBe(false)
    expect(certificate('sha256/a', SELF_SIGNED, 'https://192.168.1.21:8443/')).toBe(false)
  })

  it('trusts nothing when the panel named another site than the one that stopped', () => {
    const { browser, certificate, loadURL } = browsing()
    certificate('sha256/a')
    browser.command(key, { kind: 'trust', tabId: 't1', host: 'bank.example' })
    expect(loadURL).not.toHaveBeenCalled()
    expect(certificate('sha256/a')).toBe(false)
  })

  it('offers nothing for a revoked certificate, or a later failure of another kind', () => {
    const { certificate, state, fail } = browsing()
    certificate('sha256/a', 'net::ERR_CERT_REVOKED')
    expect(state().untrusted).toBeUndefined()
    expect(state().error).toContain('ERR_CERT_REVOKED')
    certificate('sha256/a')
    fail('ERR_CONNECTION_REFUSED')
    expect(state().untrusted).toBeUndefined()
    expect(state().error).toContain('ERR_CONNECTION_REFUSED')
  })
})

describe('CertificateTrust', () => {
  const page = untrustedPage(URL, SELF_SIGNED, 'sha256/a')!

  it('keeps each bot’s browser apart, and forgets one that is cleared', () => {
    const trust = new CertificateTrust()
    trust.trust(key, page)
    expect(trust.allows(key, 'wss://192.168.1.20:8443/live', SELF_SIGNED, 'sha256/a')).toBe(true)
    expect(trust.allows('https://hermes.example.com\u001fother', URL, SELF_SIGNED, 'sha256/a')).toBe(false)
    expect(trust.allows(key, URL, 'net::ERR_CERT_REVOKED', 'sha256/a')).toBe(false)
    trust.forget(key)
    expect(trust.allows(key, URL, SELF_SIGNED, 'sha256/a')).toBe(false)
  })
})
