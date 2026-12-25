import { readFileSync } from 'node:fs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// Comments stripped, so a commented-out rule doesn't count.
const css = readFileSync(new URL('../src/renderer/src/styles/app.css', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
const rule = (selector: string) => css.match(new RegExp(`(?:^|\\n)${selector.replace(/[.[\]()]/g, '\\$&')}\\s*\\{([^}]*)\\}`))?.[1] ?? ''

describe('chat width column (Reddit, 2026-11-29)', () => {
  it('sets the column for each choice', () => {
    // Auto, the default, grows with the chat pane from 780 px, 80% of it, up to 1320 px (desktop#1156).
    expect(rule(':root')).toMatch(/--chat-column:\s*clamp\(780px, 80cqw, 1320px\)/)
    expect(rule(":root[data-chat-width='comfortable']")).toMatch(/--chat-column:\s*780px/)
    expect(rule(":root[data-chat-width='wide']")).toMatch(/--chat-column:\s*1040px/)
    expect(rule(":root[data-chat-width='full']")).toMatch(/--chat-column:\s*100%/)
    expect(rule(":root[data-chat-width='full'] .transcript-inner")).toMatch(/max-width:\s*none/)
  })

  it('keeps the transcript, docks and composer on the one column', () => {
    expect(rule('.transcript-inner')).toMatch(/max-width:\s*var\(--chat-column\)/)
    expect(css).toMatch(/--composer-max-width:\s*var\(--chat-column\)/)
    expect(rule('.room-approvals')).toMatch(/max-width:\s*var\(--chat-column\)/)
    expect(rule('.room-to')).toMatch(/max-width:\s*calc\(var\(--chat-column\) \+ 48px\)/)
    expect(rule('.plan-dock')).toMatch(/var\(--chat-column\)/)
    expect(rule('.control-dock')).toMatch(/var\(--chat-column\)/)
    expect(rule('.takeover-offer')).toMatch(/var\(--chat-column\)/)
  })

  it('leaves no fixed chat column width behind', () => {
    expect(css.match(/\b(?:780|760|736|828)px/g)).toEqual(['780px', '780px'])
  })

  it('lines the header up with the column and the composer with the Chats list (desktop#1156)', () => {
    expect(css).toMatch(/\.chat-head\.soft\s*\{\s*padding:\s*0 max\(var\(--composer-inline-padding\), calc\(\(100% - var\(--chat-column\)\) \/ 2\)\)/)
    expect(rule('.chats-section .chat .composer-wrap')).toMatch(/padding-bottom:\s*0/)
  })
})

describe('chat width state', () => {
  const store = new Map<string, string>()
  const listeners: ((event: StorageEvent) => void)[] = []
  beforeEach(() => {
    store.clear()
    listeners.length = 0
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k)
    })
    vi.stubGlobal('document', { documentElement: { dataset: {} as Record<string, string>, style: { getPropertyValue: () => '' } } })
    vi.stubGlobal('window', {
      addEventListener: (_: string, fn: (event: StorageEvent) => void) => listeners.push(fn),
      removeEventListener: () => {}
    })
  })
  afterEach(() => vi.unstubAllGlobals())

  it('draws, keeps and follows the choice', async () => {
    const { applyChatWidth, chatWidthFromStorage, followChatWidth, readChatWidth } = await import('../src/renderer/src/state/chatWidth')
    const dataset = document.documentElement.dataset
    expect(readChatWidth()).toBe('auto')
    applyChatWidth('wide')
    expect(dataset.chatWidth).toBe('wide')
    expect(store.get('conduit.chatWidth')).toBe('wide')
    applyChatWidth('comfortable')
    expect(dataset.chatWidth).toBe('comfortable')
    expect(store.get('conduit.chatWidth')).toBe('comfortable')
    applyChatWidth('auto')
    expect(dataset.chatWidth).toBeUndefined()
    expect(store.has('conduit.chatWidth')).toBe(false)

    expect(chatWidthFromStorage({ key: 'other', newValue: 'full' })).toBeNull()
    expect(chatWidthFromStorage({ key: 'conduit.chatWidth', newValue: 'nonsense' })).toBe('auto')

    store.set('conduit.chatWidth', 'full')
    followChatWidth()
    expect(dataset.chatWidth).toBe('full')
    listeners[0]!({ key: 'conduit.chatWidth', newValue: null } as StorageEvent)
    expect(dataset.chatWidth).toBeUndefined()
  })
})
