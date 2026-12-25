import { beforeEach, describe, expect, it, vi } from 'vitest'
import { botPanelKey, readBotPanelTab, writeBotPanelTab } from '../src/renderer/src/state/botPanelTab'

describe('side panel tab per bot', () => {
  let store: Map<string, string>
  beforeEach(() => {
    store = new Map<string, string>()
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k)
    })
  })

  it('keeps each bot its own tab, closed included, per dashboard and profile', () => {
    const furina = botPanelKey('https://a', 'furina')
    const raiden = botPanelKey('https://a', 'raiden')
    const elsewhere = botPanelKey('https://b', 'furina')
    expect(readBotPanelTab(furina)).toBeUndefined()
    writeBotPanelTab(furina, 'browser')
    writeBotPanelTab(raiden, 'work')
    expect(readBotPanelTab(furina)).toBe('browser')
    expect(readBotPanelTab(raiden)).toBe('work')
    expect(readBotPanelTab(elsewhere)).toBeUndefined()
    writeBotPanelTab(raiden, null)
    expect(readBotPanelTab(raiden)).toBeNull()
    // the bot's CollaborativeIA Studio production is a tab like the rest
    writeBotPanelTab(elsewhere, 'studio')
    expect(readBotPanelTab(elsewhere)).toBe('studio')
  })

  it('names the default profile and keeps nothing without a dashboard', () => {
    expect(botPanelKey('https://a', null)).toBe(botPanelKey('https://a', 'default'))
    expect(botPanelKey(null, 'furina')).toBeNull()
    writeBotPanelTab(null, 'work')
    expect(store.size).toBe(0)
  })

  it('reads a damaged or unknown choice as never set', () => {
    const key = botPanelKey('https://a', 'furina')
    store.set('conduit.panelTabByBot', '{')
    expect(readBotPanelTab(key)).toBeUndefined()
    store.set('conduit.panelTabByBot', JSON.stringify({ [key!]: 'terminal' }))
    expect(readBotPanelTab(key)).toBeUndefined()
  })

  it('forgets the bots picked longest ago past 200', () => {
    for (let i = 0; i < 205; i++) writeBotPanelTab(botPanelKey('https://a', `bot${i}`), 'chat')
    expect(readBotPanelTab(botPanelKey('https://a', 'bot0'))).toBeUndefined()
    expect(readBotPanelTab(botPanelKey('https://a', 'bot204'))).toBe('chat')
    writeBotPanelTab(botPanelKey('https://a', 'bot5'), 'files')
    writeBotPanelTab(botPanelKey('https://a', 'new'), 'files')
    expect(readBotPanelTab(botPanelKey('https://a', 'bot5'))).toBe('files')
    expect(readBotPanelTab(botPanelKey('https://a', 'bot6'))).toBeUndefined()
  })
  it('counts a pick that changes nothing as the newest', () => {
    for (let i = 0; i < 200; i++) writeBotPanelTab(botPanelKey('https://a', `bot${i}`), 'chat')
    writeBotPanelTab(botPanelKey('https://a', 'bot0'), 'chat')
    writeBotPanelTab(botPanelKey('https://a', 'new'), 'work')
    expect(readBotPanelTab(botPanelKey('https://a', 'bot0'))).toBe('chat')
    expect(readBotPanelTab(botPanelKey('https://a', 'bot1'))).toBeUndefined()
  })
})
