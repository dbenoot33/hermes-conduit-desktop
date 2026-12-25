// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { describe, expect, it, vi } from 'vitest'
import { parseWork } from '../src/renderer/src/state/work'
import { workChats } from '../src/renderer/src/state/workSide'
import { settle } from './hookHarness'
import { drag, hold, letGo, place } from './pointerDrag'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const bot = (name: string, category?: string) => ({ name, title: name.toUpperCase(), hasAvatar: false, ...(category ? { category: { name: category } } : {}) })

async function drawBots(props: Record<string, unknown> = {}) {
  ;(window as unknown as { conduit: unknown }).conduit = new Proxy({ platform: 'linux' } as Record<string, unknown>, { get: (t, k: string) => (k in t ? t[k] : () => () => {}) })
  const path = '../src/renderer/src/components/BotsHome.tsx'
  const { BotsHome } = (await import(/* @vite-ignore */ path)) as { BotsHome: unknown }
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  const onMoveBot = vi.fn()
  const onOpen = vi.fn()
  act(() =>
    root.render(
      createElement(BotsHome as never, {
        bots: [bot('ayaka'), bot('bennett'), bot('chongyun')],
        error: null,
        runningProfiles: new Set(),
        rooms: [],
        canStartRooms: true,
        onOpen,
        onOpenRoom: () => {},
        onCreateRoom: async () => ({}),
        onMoveBot,
        side: {},
        ...props
      } as never)
    )
  )
  await settle()
  // Lay the list out top to bottom: each row 56 px high, its face the first 40 px, and a bot's workstreams 32 px each under it.
  let top = 0
  for (const el of host.querySelectorAll<HTMLElement>('.bot-category-head, .bot-side-bot')) {
    place(el, { left: 0, top, width: 300, height: 56 })
    const face = el.querySelector('.bot-tile-face')
    if (face) place(face, { left: 4, top: top + 8, width: 40, height: 40 })
    const block = el.closest('.bot-side-block')
    const kids = block?.querySelectorAll('.bot-side-kid').length ?? 0
    if (block) place(block, { left: 0, top, width: 300, height: 56 + kids * 32 })
    top += 60 + kids * 32
  }
  const row = (title: string) => [...host.querySelectorAll<HTMLElement>('.bot-side-bot')].find(el => el.querySelector('.row-title')?.textContent?.includes(title))!
  const box = (el: Element) => el.getBoundingClientRect()
  return { host, root, row, box, onMoveBot, onOpen, done: () => (act(() => root.unmount()), host.remove()) }
}

describe('dragging on Bots', () => {
  it("moves a bot dropped beside another's name, the others sliding aside, and opens nothing", async () => {
    const { row, box, onMoveBot, onOpen, done } = await drawBots()
    const target = box(row('AYAKA'))
    await drag(row('CHONGYUN'), 200, target.top + 28)
    await settle()
    expect(onMoveBot).toHaveBeenCalledWith('chongyun', 'ayaka', ['ayaka', 'bennett', 'chongyun'])
    expect(onOpen).not.toHaveBeenCalled()
    done()
  })

  it("goes by each bot's place, however many workstreams it has under it", async () => {
    const chats = workChats(parseWork({ work: ['W1', 'W2', 'W3', 'W4', 'W5'].map(ref => ({ ref, kind: 'workstream', status: 'running', title: ref, session_id: `s-${ref}` })) }).items)
    const props = { work: new Map([['bennett', { working: 5, needsYou: 0, chats }]]), onOpenWork: () => {}, onAllWork: () => {} }
    const ids = ['ayaka', 'bennett', 'chongyun']
    // Rows: Ayaka 0 to 56, Bennett 60 to 116 and its workstreams to 276, Chongyun 280 to 336.
    const near = await drawBots(props)
    const block = near.row('BENNETT').closest<HTMLElement>('.bot-side-block')!
    expect(block.querySelectorAll('.bot-side-kid')).toHaveLength(5)
    // Let go at the top of Bennett's row, Chongyun goes between the two: by the blocks' centers it went over Ayaka too.
    await drag(near.row('CHONGYUN'), 200, near.box(near.row('BENNETT')).top + 6)
    await settle()
    expect(near.onMoveBot).toHaveBeenLastCalledWith('chongyun', 'bennett', ids)
    near.done()

    // Among its lower rows, Chongyun is still nearest to where it was.
    const low = await drawBots(props)
    await drag(low.row('CHONGYUN'), 200, 250)
    await settle()
    expect(low.onMoveBot).not.toHaveBeenCalled()
    low.done()

    // Down past the middle of its rows, Ayaka goes under them all.
    const down = await drawBots(props)
    await drag(down.row('AYAKA'), 200, 160)
    await settle()
    expect(down.onMoveBot).toHaveBeenLastCalledWith('ayaka', 'bennett', ids)
    down.done()

    // Bennett takes its workstreams along: the block slides, not the row out of it.
    const whole = await drawBots(props)
    await hold(whole.row('BENNETT'), 200, 88 + 40)
    const moving = whole.row('BENNETT').closest<HTMLElement>('.bot-side-block')!
    expect(moving.style.transform).toMatch(/translate3d\(0px, 40px/)
    expect(whole.row('BENNETT').style.transform).toBe('')
    expect(whole.row('CHONGYUN').closest<HTMLElement>('.bot-side-block')!.style.transform).toMatch(/translate3d\(0px, -/)
    await letGo(whole.row('BENNETT'), 200, 88 + 40)
    expect(whole.onMoveBot).toHaveBeenLastCalledWith('bennett', 'chongyun', ids)
    whole.done()
  })

  it("starts a group chat when a bot is dropped on another's face", async () => {
    const { host, row, box, onMoveBot, done } = await drawBots()
    const face = box(row('BENNETT').querySelector('.bot-tile-face')!)
    await drag(row('AYAKA'), face.left + 20, face.top + 20)
    await settle()
    expect(onMoveBot).not.toHaveBeenCalled()
    expect(host.querySelector('.room-draft')).not.toBeNull()
    expect(host.querySelectorAll('.room-draft .draft-face')).toHaveLength(2)
    done()
  })

  it("files a bot dropped on a category's heading there", async () => {
    const file = vi.fn(async () => null)
    const { host, row, box, onMoveBot, done } = await drawBots({
      bots: [bot('ayaka'), bot('bennett', 'Work'), bot('chongyun')],
      onEdit: () => {},
      categories: { order: ['Work'], setOrder: () => {}, file }
    })
    const heading = [...host.querySelectorAll('.bot-category-head')].find(el => el.textContent?.includes('Work'))!
    const at = box(heading)
    await drag(row('AYAKA'), 200, at.top + 28)
    await settle()
    expect(file).toHaveBeenCalledWith([expect.objectContaining({ key: 'ayaka' })], 'Work')
    expect(onMoveBot).not.toHaveBeenCalled()
    done()
  })

  it("leaves a bot let go on its own category's heading where it was", async () => {
    const file = vi.fn(async () => null)
    const { host, row, box, onMoveBot, done } = await drawBots({
      bots: [bot('ayaka', 'Work'), bot('bennett', 'Work'), bot('chongyun', 'Work')],
      onEdit: () => {},
      categories: { order: ['Work'], setOrder: () => {}, file }
    })
    const heading = [...host.querySelectorAll('.bot-category-head')].find(el => el.textContent?.includes('Work'))!
    await drag(row('CHONGYUN'), 200, box(heading).top + 28)
    await settle()
    expect(file).not.toHaveBeenCalled()
    expect(onMoveBot).not.toHaveBeenCalled()
    done()
  })

  it('adds a bot dropped on the group chat being started', async () => {
    const { host, row, box, done } = await drawBots()
    const face = box(row('BENNETT').querySelector('.bot-tile-face')!)
    await drag(row('AYAKA'), face.left + 20, face.top + 20)
    await settle()
    const form = host.querySelector<HTMLElement>('.room-draft')!
    place(form, { left: 0, top: 400, width: 300, height: 120 })
    place(row('CHONGYUN'), { left: 0, top: 120, width: 300, height: 56 })
    await drag(row('CHONGYUN'), 150, 460)
    await settle()
    expect(host.querySelectorAll('.room-draft .draft-face')).toHaveLength(3)
    done()
  })

  it('moves a group chat dropped beside another', async () => {
    const onMoveRoom = vi.fn()
    const room = (roomId: string, name: string) => ({ roomId, name, members: [], disbanded: false, linked: false })
    const { row, box, onMoveBot, done } = await drawBots({ rooms: [room('r1', 'Alpha'), room('r2', 'Beta'), room('r3', 'Gamma')], onMoveRoom })
    await drag(row('Gamma'), 200, box(row('Alpha')).top + 28)
    await settle()
    expect(onMoveRoom).toHaveBeenCalledWith('r3', 'r1', ['r1', 'r2', 'r3'])
    expect(onMoveBot).not.toHaveBeenCalled()
    done()
  })

  it('slides the other group chats aside while one is dragged over them', async () => {
    const room = (roomId: string, name: string) => ({ roomId, name, members: [], disbanded: false, linked: false })
    const { row, box, done } = await drawBots({ rooms: [room('r1', 'Alpha'), room('r2', 'Beta'), room('r3', 'Gamma')], onMoveRoom: () => {} })
    const at = box(row('Alpha')).top + 28
    await hold(row('Gamma'), 200, at)
    expect(row('Alpha').style.transform).toMatch(/translate3d\(0px, [1-9]/)
    expect(row('Beta').style.transform).toMatch(/translate3d\(0px, [1-9]/)
    await letGo(row('Gamma'), 200, at)
    done()
  })
})

describe('the gestures’ tip on Bots (the phone’s BotsHomeGesturesTip)', () => {
  const tips = async () => {
    const { TIPS_DONE_KEY, resetTipsForTests } = await import('../src/renderer/src/state/tips')
    localStorage.removeItem(TIPS_DONE_KEY)
    resetTipsForTests()
    return TIPS_DONE_KEY
  }
  const shownTip = (host: HTMLElement) => host.querySelector('[data-tip]')?.getAttribute('data-tip') ?? null

  it('shows under the bots while they can be edited, and goes for good once a bot is dragged', async () => {
    const key = await tips()
    const { host, row, box, done } = await drawBots({ onEdit: () => {} })
    expect(shownTip(host)).toBe('botsGestures')
    const target = box(row('AYAKA'))
    await drag(row('CHONGYUN'), 200, target.top + 28)
    await settle()
    expect(localStorage.getItem(key)).toContain('botsGestures')
    // The shape's tip takes its turn.
    expect(shownTip(host)).toBe('avatarShape')
    done()
  })

  it('stays away without the bots’ menu, its first line', async () => {
    await tips()
    const { host, done } = await drawBots()
    expect(shownTip(host)).toBe('avatarShape')
    done()
  })
})
