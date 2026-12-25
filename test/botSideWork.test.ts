// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { settle } from './hookHarness'
import { parseWork } from '../src/renderer/src/state/work'
import { workChat, workChats } from '../src/renderer/src/state/workSide'

/** A bot's workstreams under its row in the Bots list, as it draws them and as they're clicked (state/workSide.ts has the rules). */
const FAR = 'https://far.example'
const now = Date.now() / 1000
const row = (ref: string, status: string, title: string, minutes = 0) => ({ ref, kind: 'workstream', status, title, session_id: `s-${ref}`, updated_at: now - minutes * 60 })
const read = (rows: { session_id: string }[], ...resolved: string[]) => ({ working: 1, needsYou: 0, chats: workChats(parseWork({ work: rows }).items), sessions: [...rows.map(one => one.session_id), ...resolved] })
const bot = (name: string, title: string, more: object = {}) => ({ name, title, hasAvatar: false, face: 0, pinned: false, hidden: false, isDefault: false, meta: {}, ...more })

const herta = read([row('W1', 'running', 'Login bug'), ...[2, 3, 4, 5].map(n => row(`W${n}`, 'done', `Old job ${n}`, n))])
const raiden = read([row('W7', 'running', 'iPad build')])
const work = new Map([['herta', herta], ['raiden', raiden]])

let root: Root
let host: HTMLElement
const realAnimate = Element.prototype.animate

beforeEach(() => {
  localStorage.clear()
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  ;(window as unknown as { conduit: unknown }).conduit = new Proxy({ platform: 'linux' } as Record<string, unknown>, { get: (target, key: string) => (key in target ? target[key] : () => () => {}) })
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
  // happy-dom's own rejects a promise nobody holds for each one cancelled.
  Element.prototype.animate = () => ({ cancel() {}, onfinish: null }) as unknown as Animation
})
afterEach(() => {
  act(() => root.unmount())
  Element.prototype.animate = realAnimate
  host.remove()
})

async function draw(over: Record<string, unknown> = {}) {
  // A path the node typecheck doesn't follow: the component is the renderer's, checked by tsconfig.web.json.
  const path = '../src/renderer/src/components/BotsHome.tsx'
  const { BotsHome } = (await import(/* @vite-ignore */ path)) as { BotsHome: unknown }
  const calls = { onOpen: vi.fn(), onOpenWork: vi.fn(), onAllWork: vi.fn() }
  const base = {
    bots: [bot('herta', 'Herta'), bot('raiden', 'Raiden')],
    error: null,
    runningProfiles: new Set(),
    rooms: [],
    canStartRooms: true,
    onOpenRoom: () => {},
    onCreateRoom: async () => ({}),
    work,
    side: {},
    ...calls
  }
  act(() => root.render(createElement(BotsHome as never, { ...base, ...over } as never)))
  await settle()
  return calls
}
const block = (key: string) => host.querySelector<HTMLElement>(`[data-motion-key="${key}"]`)!
// One that just went is still there, fading, for no one to click or hear.
const names = (inside: Element = host) => [...inside.querySelectorAll('.bot-side-kid:not([inert]) .bot-side-kid-name')].map(el => el.textContent)
const kid = (name: string) => [...host.querySelectorAll<HTMLButtonElement>('.bot-side-kid')].find(el => el.textContent!.includes(name))!
const current = () => [...host.querySelectorAll('[aria-current="true"]:not([inert])')].map(el => el.querySelector('.bot-side-kid-name, .row-title')?.textContent?.trim())
const search = async (text: string) => {
  const field = host.querySelector<HTMLInputElement>('.bot-side-search input')!
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, text)
    field.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await settle()
}
const click = async (el: HTMLElement) => {
  act(() => el.click())
  await settle()
}

describe("a bot's workstreams in the Bots list", () => {
  it('are right under it, the open bot’s finished ones too, and open with a click', async () => {
    const calls = await draw({ side: { openProfile: 'herta', openIds: ['botchat'] } })
    expect(names(block('herta'))).toEqual(['Login bug', 'Old job 2', 'Old job 3', '2 finished'])
    expect(names(block('raiden'))).toEqual(['iPad build'])
    expect(current()).toEqual(['Herta'])
    await click(kid('iPad build'))
    expect(calls.onOpenWork).toHaveBeenCalledWith(expect.objectContaining({ key: 'raiden', own: true }), expect.objectContaining({ ref: 'W7', sessionId: 's-W7' }))
    await click(kid('2 finished'))
    expect(calls.onAllWork).toHaveBeenCalledWith(expect.objectContaining({ key: 'herta' }))
    // Neither is a click on the bot, whose row opens its Bot Chat.
    expect(calls.onOpen).not.toHaveBeenCalled()
    await click(block('raiden').querySelector<HTMLButtonElement>('.bot-side-bot')!)
    expect(calls.onOpen).toHaveBeenCalledTimes(1)
  })

  it('mark the one on screen instead of its bot, whose own row is then its Bot Chat, unread or not', async () => {
    const botUnread = (tile: { key: string }) => tile.key === 'herta'
    await draw({ side: { openProfile: 'herta', openIds: ['root', 's-W1'] }, botUnread })
    expect(current()).toEqual(['Login bug'])
    expect(block('herta').querySelector('.bot-unread-dot')).not.toBeNull()
    await draw({ side: { openProfile: 'herta', openIds: ['botchat'] }, botUnread })
    expect(block('herta').querySelector('.bot-unread-dot')).toBeNull()
    // A resolved one has left its bot's list, and is there while it's open.
    const openWork = workChat(parseWork({ work: [{ ...row('W20', 'done', 'Older still', 9000), closed: true }] }).items[0]!)
    await draw({ side: { openProfile: 'herta', openIds: ['s-W20'], openWork } })
    expect(current()).toEqual(['Older still'])
    // Searched away, or on another dashboard known only by its chat: its bot's row still isn't it.
    await search('old job 3')
    expect(names()).toEqual(['Old job 3'])
    expect(current()).toEqual([])
    await search('')
    await draw({ work: new Map([['herta', read([row('W1', 'running', 'Login bug')], 's-W30')]]), side: { openProfile: 'herta', openIds: ['s-W30'] } })
    expect(current()).toEqual([])
  })

  it('say what waits on you once: by name under the bot, whose own line is its last message', async () => {
    const line = () => block('herta').querySelector('.bot-side-bot .bot-side-text .meta')?.textContent
    const waiting = (needsYou: number) => new Map([['herta', { ...read([row('W5', 'needs_you', 'Faster startup')]), needsYou }]])
    const bots = [bot('herta', 'Herta', { lastLine: 'Which iPhones should it cover?' })]
    await draw({ bots, work: waiting(1) })
    expect(line()).toBe('Which iPhones should it cover?')
    expect(kid('Faster startup').textContent).toContain('Needs you')
    // A question it asked in its Bot Chat has no row, so the bot's says it.
    await draw({ bots, work: waiting(2) })
    expect(line()).toBe('2 needs you')
    // A pinned tile has no message on it: its words stay.
    await draw({ bots: [bot('herta', 'Herta', { pinned: true, lastLine: 'Which iPhones should it cover?' }), bot('raiden', 'Raiden')], work: waiting(1) })
    expect(host.querySelector('.bot-side-pin .bot-side-pill')!.textContent).toBe('1 needs you')
  })

  it('are found by the search with their bot, whatever the bot is called', async () => {
    await draw()
    await search('old job 5')
    expect(block('raiden')).toBeNull()
    expect(names()).toEqual(['Old job 5'])
    await search('raiden')
    expect(block('herta')).toBeNull()
    expect(names()).toEqual(['iPad build'])
    await search('nothing here')
    expect(host.textContent).toContain('No agents match')
  })

  it("follow the tiles for pinned bots, with the bot's face, and another dashboard's bots have theirs", async () => {
    const calls = await draw({
      bots: [bot('herta', 'Herta', { pinned: true }), bot('raiden', 'Raiden')],
      hostUrl: 'https://own.example',
      savedHosts: ['https://own.example', FAR],
      otherBots: [{ host: FAR, bot: bot('furina', 'Furina') }],
      otherWork: new Map([[`${FAR}\u0000furina`, read([row('W3', 'needs_you', 'Trip plan')])]]),
      side: { openProfile: 'furina', openHost: FAR, openIds: ['s-W3'] }
    })
    const pins = host.querySelector('.bot-side-pins')!
    expect(names(pins)).toEqual(['Login bug'])
    expect(pins.querySelector('.bot-side-kid .bot-avatar')).not.toBeNull()
    expect(kid('Login bug').title).toBe('Herta · Login bug · Working')
    expect(current()).toEqual(['Trip plan'])
    await click(kid('Trip plan'))
    expect(calls.onOpenWork).toHaveBeenCalledWith(expect.objectContaining({ host: FAR, own: false }), expect.objectContaining({ ref: 'W3' }))
  })

  it('are out of the way while a group chat is being started, and where nothing opens them', async () => {
    await draw({ draft: { roomId: 'r1', members: ['herta'], name: '', busy: false }, onDraft: () => {} })
    expect(host.querySelector('.bot-side-kids')).toBeNull()
    await draw({ draft: null, onDraft: () => {}, onOpenWork: undefined })
    expect(host.querySelector('.bot-side-kids')).toBeNull()
  })

  it('settle a finished one’s dot into its check, in the row it had', async () => {
    const real = Element.prototype.animate
    const moved: Element[] = []
    Element.prototype.animate = function (this: Element) {
      moved.push(this)
      return { cancel() {}, onfinish: null } as unknown as Animation
    } as typeof real
    try {
      const side = { openProfile: 'raiden', openIds: ['botchat'] }
      await draw({ side })
      const was = kid('iPad build')
      moved.length = 0
      await draw({ side, work: new Map([['herta', herta], ['raiden', read([row('W7', 'done', 'iPad build')])]]) })
      expect(kid('iPad build')).toBe(was)
      expect(was.querySelector('.bot-side-kid-mark svg')).not.toBeNull()
      expect(moved).toContain(was.querySelector('.bot-side-kid-mark'))
    } finally {
      Element.prototype.animate = real
    }
  })
})
