import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeAll, describe, expect, it } from 'vitest'
import { capacityText, parseCapacity, parseWork, sameBotWork } from '../src/renderer/src/state/work'

// How much more a bot can take on, as its plugin counts it (Eric, 2026-12-26: "I depend on seeing how many workstreams
// are actually working before I throw more on the table"). Before, a workstream that only waited on a build read as working.

const capacity = { limit: 12, held: 7, free: 5, working: 1, waiting: 6, needs_you: 0, unclear: 0 }
const read = (more: Record<string, unknown> = {}) => parseWork({ policy: 'lookups', counts: { working: 6, at_work: 1, ready: 0, needs_you: 0 }, work: [], capacity, ...more })

beforeAll(() => {
  const store = new Map<string, string>()
  Object.assign(globalThis, {
    window: Object.assign(globalThis.window ?? {}, { conduit: new Proxy({ platform: 'linux' } as Record<string, unknown>, { get: (t, k: string) => (k in t ? t[k] : () => () => {}) }), addEventListener() {}, removeEventListener() {} }),
    localStorage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) }
  })
})

describe('the count', () => {
  it('tells work from waits, and says what is free', () => {
    const snapshot = read()
    expect([snapshot.working, snapshot.waiting, snapshot.capacity?.free]).toEqual([1, 6, 5])
    expect(capacityText(snapshot.capacity!)).toBe('5 free')
  })

  it('never calls a place free on a guess', () => {
    for (const wrong of [undefined, null, 'x', {}, { ...capacity, free: undefined }, { ...capacity, free: '5' }, { ...capacity, free: 6 }, { ...capacity, held: -1, free: 13 }, { ...capacity, limit: 12.5 }, { ...capacity, waiting: 8 }])
      expect(parseCapacity(wrong)).toBeNull()
    // An older plugin: its count as before, and nothing about places.
    const old = parseWork({ policy: 'lookups', counts: { working: 6 }, work: [] })
    expect([old.working, old.waiting, old.capacity]).toEqual([6, null, null])
    // A free count that's wrong takes no wait away: the plugin's number, else the rows that say so.
    const waiting = { ref: 'W1', kind: 'workstream', status: 'running', assignment_state: 'waiting' }
    const off = (wrong: unknown) => read({ counts: { working: 1, at_work: 0 }, capacity: wrong, work: [waiting] })
    expect([off({ ...capacity, free: 9 }).waiting, off({ ...capacity, free: 9 }).capacity]).toEqual([6, null])
    expect([off(undefined).waiting, off(undefined).capacity]).toEqual([1, null])
    // Nor can more wait than hold a place, or part of one; and a yes is no count, so that answer reads as an older plugin's.
    for (const wrong of [8, 1.5, true]) expect(off({ ...capacity, waiting: wrong }).waiting).toBe(1)
    const yes = read({ counts: { working: 6, at_work: true } })
    expect([yes.working, yes.waiting]).toEqual([6, null])
  })

  it('shows none free at the limit and past it, and names what the plugin could not read', () => {
    expect(capacityText(parseCapacity({ ...capacity, held: 12, free: 0 })!)).toBe('0 free')
    expect(capacityText(parseCapacity({ ...capacity, held: 14, free: 0 })!)).toBe('0 free')
    expect(capacityText(parseCapacity({ ...capacity, unclear: 1 })!)).toBe('5 free · 1 unclear')
  })

  it('offers no places in a bot whose workstreams are off, whatever is free', () => {
    const off = read({ policy: 'off' })
    expect([off.working, off.waiting, off.capacity]).toEqual([1, 6, null])
  })

  it('counts as news when only the places changed', () => {
    const bots = (held: number, waiting: number) => new Map([['herta', { working: 1, waiting, needsYou: 0, capacity: { limit: 12, held, free: 12 - held, unclear: 0 } }]])
    expect(sameBotWork(bots(7, 6), bots(7, 6))).toBe(true)
    expect(sameBotWork(bots(7, 6), bots(8, 6))).toBe(false)
    expect(sameBotWork(bots(7, 6), bots(7, 5))).toBe(false)
    expect(sameBotWork(bots(7, 6), new Map([['herta', { working: 1, needsYou: 0 }]]))).toBe(false)
  })
})

describe('where it shows', () => {
  const panel = async (snapshot: ReturnType<typeof read>, error: string | null = null) => {
    const path = '../src/renderer/src/components/WorkPanel.tsx'
    const { WorkPanel } = (await import(/* @vite-ignore */ path)) as { WorkPanel: unknown }
    const html = renderToStaticMarkup(createElement(WorkPanel as never, { botName: 'Herta', snapshot, error, onReload() {}, onOpenChat() {}, onClose() {}, resolved: null, readResolved: async () => {} } as never))
    return html.replace(/<!-- -->/g, '')
  }

  it('heads the Work panel, and stays away with an older plugin or the workstreams off', async () => {
    const html = await panel(read())
    expect(html).toMatch(/Working <strong>1</)
    expect(html).toMatch(/Waiting <strong>6</)
    expect(html).toMatch(/work-free[^>]*>5 free</)
    expect(html).not.toContain('12')  // the limit is a setting, in Edit Bot (Eric, 2026-11-01)
    const old = await panel(parseWork({ policy: 'lookups', counts: { working: 6 }, work: [] }))
    expect(old).toMatch(/Working <strong>6</)
    expect(old).not.toMatch(/Waiting <strong>|work-free/)
    expect(await panel(read({ policy: 'off' }))).not.toContain('work-free')
    // A read that failed leaves the list up, but not how many are free: another device may have filled them.
    const stale = await panel(read(), 'HTTP 502')
    expect(stale).toMatch(/Waiting <strong>6</)
    expect(stale).not.toContain('work-free')
  })

  it('gives the tab and the bot what works first, then what waits, never a wait as work', async () => {
    const tabs = '../src/renderer/src/components/PanelTabs.tsx'
    const home = '../src/renderer/src/components/BotsHome.tsx'
    const { workCount } = (await import(/* @vite-ignore */ tabs)) as { workCount: (s: unknown) => unknown }
    const { workPill } = (await import(/* @vite-ignore */ home)) as { workPill: (w: unknown) => unknown }
    const waits = read({ counts: { working: 6, at_work: 0 } })
    expect(workCount(read())).toEqual({ tone: 'working', count: 1, label: '1 working' })
    expect(workCount(waits)).toEqual({ tone: 'waiting', count: 6, label: '6 waiting' })
    expect(workPill(read())).toEqual({ text: '1 working', needs: false })
    expect(workPill(waits)).toEqual({ text: '6 waiting', needs: false, waits: true })
    expect(workPill({ ...waits, needsYou: 2 })).toEqual({ text: '2 needs you', needs: true })
  })

  it('leaves a bot whose work only waits still in the Bots list, with its places on hover', async () => {
    const path = '../src/renderer/src/components/BotsHome.tsx'
    const { BotsHome } = (await import(/* @vite-ignore */ path)) as { BotsHome: unknown }
    const row = (working: number, running: string[] = [], waiting = 6) =>
      renderToStaticMarkup(
        createElement(BotsHome as never, {
          bots: [{ name: 'herta', title: 'Herta', hasAvatar: false }], work: new Map([['herta', { needsYou: 0, working, waiting, capacity: { limit: 12, held: 7, free: 5, unclear: 0 } }]]),
          error: null, runningProfiles: new Set(running), rooms: [], canStartRooms: true, onOpen() {}, onOpenRoom() {}, onCreateRoom: async () => ({}), side: {}
        } as never)
      )
    const waits = row(0)
    expect(waits).toContain('6 waiting')
    expect(waits).toContain('Herta · 6 waiting · 5 free')
    expect(waits).not.toContain('bot-side-working')
    expect(waits).not.toContain('work-ring')
    expect(row(1)).toContain('bot-side-working')
    // With nothing going, how many it could start is what there is to say.
    expect(row(0, [], 0)).toContain('title="Herta · 5 free"')
    // A screen reader gets the free count once, without the row's own words again.
    for (const said of [row(0), row(1), row(0, [], 0)]) {
      expect(said).toContain('aria-description="5 free"')
      expect(said.match(/aria-description=/g)).toHaveLength(1)
    }
    // Its Bot Chat is replying: that is work, whatever its workstreams wait on.
    expect(row(0, ['herta'])).toContain('bot-side-working')
  })
})
