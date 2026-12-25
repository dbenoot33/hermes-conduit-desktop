import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  FEET_DROP_PX,
  REST,
  STROLL_EDGE,
  chooseMove,
  coverOver,
  groundTop,
  hopMs,
  hopPoint,
  overlapsX,
  resolveLedge,
  restsOnCovered,
  standingOn,
  standsOn,
  stillThere,
  restMs,
  stepToward,
  strollTarget,
  walkSpeed,
  withinHop,
  type Ledge
} from '../src/renderer/src/state/petRoam'
import { carve, ledgesFrom, outermost, roomFor, snapshotLedges } from '../src/renderer/src/state/petLedges'
import { DEFAULT_STATE_ROWS, TOP_BAND, petWalk, type PetInfo } from '../src/renderer/src/state/pets'

const floor: Ledge = { y: 800, left: 8, right: 900 }
const composer: Ledge = { y: 700, left: 300, right: 800 }
const bubble: Ledge = { y: 400, left: 500, right: 600 }

describe('the floating pet’s wandering', () => {
  it('rests between beats, short mostly, never shorter or longer than its bounds', () => {
    expect(restMs(() => 0)).toBe(REST.minMs)
    expect(restMs(() => 0.999999)).toBe(REST.maxMs)
    const middle = restMs(() => 0.5)
    expect(middle).toBeGreaterThan(REST.minMs)
    expect(middle).toBeLessThan(REST.maxMs)
  })

  it('keeps resting on most beats, and hops only when a surface is in reach', () => {
    expect(chooseMove(true, () => 0.1)).toBe('rest')
    expect(chooseMove(true, () => 0.9)).toBe('walk')
    const draws = [0.9, 0.1]
    expect(chooseMove(true, () => draws.shift()!)).toBe('hop')
    const again = [0.9, 0.1]
    expect(chooseMove(false, () => again.shift()!)).toBe('walk')
  })

  it('walks toward the roomier side of its surface, far enough to cross some of it, and stays on it', () => {
    const right = strollTarget(floor, 8, () => 0)
    expect(right).toBeGreaterThanOrEqual(118)
    expect(strollTarget(floor, 900, () => 0)).toBeLessThan(900)
    for (const r of [0, 0.3, 0.84, 0.86, 0.999]) {
      const x = strollTarget(composer, 550, () => r)
      expect(x).toBeGreaterThanOrEqual(composer.left)
      expect(x).toBeLessThanOrEqual(composer.right)
    }
    expect(strollTarget({ y: 10, left: 40, right: 42 }, 41, () => 0.5)).toBe(40)
  })

  it('stands on the highest surface at or under its feet, else the floor', () => {
    const ledges = [floor, composer, bubble]
    const h = 60
    expect(resolveLedge(ledges, 400, groundTop(composer, h), h)).toBe(composer)
    // In the air over the bubble: it lands on the bubble.
    expect(resolveLedge(ledges, 550, 100, h)).toBe(bubble)
    // In the air over nothing: the floor.
    expect(resolveLedge(ledges, 100, 100, h)).toBe(floor)
    // Already under the composer: not back up onto it.
    expect(resolveLedge(ledges, 400, 750, h)).toBe(floor)
    expect(groundTop(composer, h)).toBe(700 - h + FEET_DROP_PX)
  })

  it('hops only between surfaces that share some width', () => {
    expect(overlapsX(composer, bubble)).toBe(true)
    expect(overlapsX({ y: 1, left: 0, right: 100 }, { y: 2, left: 200, right: 300 })).toBe(false)
    // Or across a gap narrower than a hop.
    expect(withinHop({ y: 1, left: 0, right: 100 }, { y: 2, left: 150, right: 300 }, 60)).toBe(true)
    expect(withinHop({ y: 1, left: 0, right: 100 }, { y: 2, left: 200, right: 300 }, 60)).toBe(false)
  })

  it('checks a landing and a picked surface against the page as it is now', () => {
    const h = 60
    const ledges = [floor, composer, bubble]
    expect(standingOn(ledges, 400, groundTop(composer, h), h)).toBe(composer)
    // A bubble that scrolled away mid-hop leaves it in the air.
    expect(standingOn([floor, composer], 550, groundTop(bubble, h), h)).toBeNull()
    // Behind something: at the floor's height but off its pieces.
    expect(standingOn([{ ...floor, right: 200 }, composer], 400, groundTop(floor, h), h)).toBeNull()
    // The bubble it walked toward moved: found by its height and span, else gone.
    expect(stillThere([floor, { ...bubble, left: 510 }], bubble)).toEqual({ ...bubble, left: 510 })
    expect(stillThere([floor, { ...bubble, y: 300 }], bubble)).toBeNull()
  })

  it('knows when it stands behind something, and what to climb onto', () => {
    const h = 60
    const left: Ledge = { y: 800, left: 8, right: 240 }
    const ledges = [left, { y: 800, left: 801, right: 900 }, composer, bubble]
    expect(standsOn(left, 100)).toBe(true)
    expect(standsOn(left, 400)).toBe(false)
    expect(standsOn({ ...left, covered: true }, 100)).toBe(false)
    // On a covered floor it stays put inside its span, and walks back in from outside it.
    expect(restsOnCovered({ ...left, covered: true }, 100)).toBe(true)
    expect(restsOnCovered({ ...left, covered: true }, 600)).toBe(false)
    expect(restsOnCovered(left, 100)).toBe(false)
    // On the floor behind the composer: the composer, not the bubble higher up.
    expect(coverOver(ledges, 400, groundTop(left, h), 60, h)).toBe(composer)
    // In the corner past the composer's last standing place, still under it.
    expect(coverOver(ledges, 840, groundTop(left, h), 60, h)).toBe(composer)
    expect(coverOver(ledges, 100, groundTop(left, h), 60, h)).toBeNull()
  })

  it('walks a stride a loop of its frames, kept between a dawdle and a dash, never past its target', () => {
    expect(walkSpeed(64, 1100)).toBeCloseTo((64 * 0.8) / 1.1)
    expect(walkSpeed(4, 1100)).toBe(30)
    expect(walkSpeed(400, 200)).toBe(180)
    expect(stepToward(0, 100, 0.5, 70)).toBe(35)
    expect(stepToward(100, 0, 0.5, 70)).toBe(65)
    expect(stepToward(90, 100, 1, 70)).toBe(100)
  })

  it('jumps in an arc over both ends, from where it took off to where it lands', () => {
    const from = { x: 0, y: 500 }
    const to = { x: 40, y: 300 }
    expect(hopPoint(from, to, 0)).toEqual(from)
    expect(hopPoint(from, to, 1)).toEqual(to)
    const ys = Array.from({ length: 21 }, (_, i) => hopPoint(from, to, i / 20).y)
    // It rises above where it lands, and a drop still hops up a little first.
    expect(Math.min(...ys)).toBeLessThan(300)
    const down = Array.from({ length: 21 }, (_, i) => hopPoint(to, from, i / 20).y)
    expect(Math.min(...down)).toBeLessThan(300)
    expect(hopMs(500, 500)).toBe(380)
    expect(hopMs(0, 1000)).toBe(720)
  })
})

describe('what the pet stands on', () => {
  const view = { width: 1000, height: 820 }
  const pet = { width: 60, height: 60 }
  const rect = (top: number, left: number, right: number) => ({ top, left, right, bottom: top + 30, width: right - left, height: 30 })

  it('always has the floor first, then the surfaces it fits on, nearest the floor first', () => {
    const ledges = ledgesFrom([{ rect: rect(300, 400, 700) }, { rect: rect(600, 300, 900) }], view, pet)
    expect(ledges[0]).toEqual({ y: 820 - STROLL_EDGE - FEET_DROP_PX, left: STROLL_EDGE, right: 1000 - 60 - STROLL_EDGE })
    expect(ledges.slice(1).map(l => l.y)).toEqual([600, 300])
    expect(ledges[2]).toEqual({ y: 300, left: 400, right: 640 })
  })

  it('leaves out surfaces narrower than the pet, with no headroom under the title bar, on the floor, or hidden', () => {
    const ledges = ledgesFrom(
      [
        { rect: rect(300, 400, 440) },
        { rect: rect(TOP_BAND + 10, 0, 800) },
        { rect: rect(805, 0, 800) },
        { rect: { ...rect(300, 0, 800), width: 0, height: 0 } }
      ],
      view,
      pet
    )
    expect(ledges).toHaveLength(1)
  })

  it('keeps a chat surface only where the chat shows it', () => {
    const clip = { ...rect(200, 300, 900), bottom: 650, height: 450 }
    const ledges = ledgesFrom(
      [
        { rect: rect(150, 400, 700), clip },
        { rect: rect(400, 100, 700), clip },
        { rect: rect(660, 400, 700), clip }
      ],
      view,
      pet
    )
    expect(ledges.slice(1)).toEqual([{ y: 400, left: 300, right: 640 }])
  })

  it('cuts a surface where something solid stands in the pet’s way, so it stands on top, not behind', () => {
    const floorLedge = { y: 808, left: 8, right: 932 }
    // The composer over the floor: the floor keeps only its ends.
    const composerBox = { top: 700, left: 300, right: 900, bottom: 810, width: 600, height: 110 }
    expect(carve(floorLedge, [composerBox], pet)).toEqual([
      { y: 808, left: 8, right: 239 },
      { y: 808, left: 901, right: 932 }
    ])
    // Something well above the pet's head, or under its feet, is no bar.
    expect(carve(floorLedge, [{ ...composerBox, top: 100, bottom: 200 }], pet)).toEqual([floorLedge])
    expect(carve(floorLedge, [{ ...composerBox, top: 808, bottom: 900 }], pet)).toEqual([floorLedge])
    // From the page: the floor's pieces first, then the composer's top.
    const ledges = ledgesFrom([{ rect: composerBox }], view, pet)
    expect(ledges.map(l => [l.y, l.left, l.right])).toEqual([
      [808, 8, 239],
      [808, 901, 932],
      [700, 300, 840]
    ])
    // In a room (the chat column), the floor and surfaces stay inside it: not behind the side panel or the sidebar.
    const room = ledgesFrom([{ rect: { ...composerBox, left: 400, right: 1100, width: 700 } }], { left: 280, width: 720, height: 820 }, pet)
    expect(room.map(l => [l.y, l.left, l.right])).toEqual([
      [808, 288, 339],
      [700, 400, 932]
    ])
    // A tall chat box hanging just over the composer (its top scrolled out of the chat) leaves the composer's top be.
    const clip = { top: 50, left: 280, right: 1000, bottom: 690, width: 720, height: 640 }
    const tall = { top: 0, left: 300, right: 900, bottom: 690, width: 600, height: 690 }
    const kept = ledgesFrom([{ rect: composerBox }, { rect: tall, clip }], view, pet)
    expect(kept.map(l => [l.y, l.left, l.right])).toContainEqual([700, 300, 840])
    // A web page docked over the chat only blocks: no surface on its top, and the floor before it is covered.
    const docked = ledgesFrom([{ rect: { top: 200, left: 0, right: 1000, bottom: 820, width: 1000, height: 620 }, solidOnly: true }], view, pet)
    expect(docked).toEqual([{ ...floorLedge, covered: true }])
    // A docked page beside the chat list is its own room, so the floor in front of it is wholly covered (the pet rests).
    const pane = { top: 10, left: 400, right: 1000, bottom: 820, width: 600, height: 810 }
    const inPane = ledgesFrom([{ rect: pane, solidOnly: true }], roomFor([pane], 600, pet, view), pet)
    expect(inPane).toEqual([{ y: 808, left: 408, right: 932, covered: true }])
    // A floor covered end to end is kept whole, to fall to.
    expect(ledgesFrom([{ rect: { ...composerBox, left: 0, right: 1000, width: 1000 } }], view, pet)[0]).toEqual({ ...floorLedge, covered: true })
  })
})

describe('reading the page', () => {
  afterEach(() => vi.unstubAllGlobals())
  const el = (r: { top: number; left: number; right: number; bottom: number }, opts: { inert?: boolean; hidden?: boolean; kids?: object[] } = {}) => ({
    getBoundingClientRect: () => ({ ...r, width: r.right - r.left, height: r.bottom - r.top }),
    closest: (sel: string) => (sel === '[inert]' && opts.inert ? {} : null),
    checkVisibility: () => !opts.hidden,
    querySelectorAll: () => opts.kids ?? []
  })

  it('leaves out a chat kept mounted behind another section', () => {
    const shown = el({ top: 50, left: 400, right: 1200, bottom: 700 }, { kids: [el({ top: 300, left: 500, right: 900, bottom: 340 })] })
    const away = el({ top: 50, left: 400, right: 1200, bottom: 700 }, { inert: true, kids: [el({ top: 200, left: 500, right: 900, bottom: 240 })] })
    const page: Record<string, object[]> = {
      '.composer': [el({ top: 720, left: 450, right: 1150, bottom: 810 }, { hidden: true })],
      '.transcript': [shown, away],
      'main.chat': [el({ top: 10, left: 400, right: 1200, bottom: 810 }, { inert: true })]
    }
    vi.stubGlobal('document', { querySelectorAll: (sel: string) => page[sel] ?? [] })
    vi.stubGlobal('window', { innerWidth: 1280, innerHeight: 820 })
    const ledges = snapshotLedges({ width: 60, height: 60 }, 600)
    // The hidden composer and the away chat give nothing; the away column isn't the room (the whole window is).
    expect(ledges.map(l => [l.y, l.left, l.right])).toEqual([
      [808, 8, 1212],
      [300, 500, 840]
    ])
  })
})

describe('the chat’s boxes', () => {
  it('counts only the outermost box of a nest, so the pet stands on a card, not inside it', () => {
    const transcript = { contains: (n: unknown) => n === card }
    const card = { closest: () => null }
    const title = { parentElement: { closest: () => card } }
    const lone = { parentElement: { closest: () => null } }
    // A box whose nearest box is the transcript (it matches a class too) still counts.
    const inChat = { parentElement: { closest: () => transcript } }
    expect(outermost(title as unknown as Element, transcript as unknown as Element)).toBe(false)
    expect(outermost(lone as unknown as Element, transcript as unknown as Element)).toBe(true)
    expect(outermost(inChat as unknown as Element, transcript as unknown as Element)).toBe(true)
  })
})

describe('the pet’s room', () => {
  const box = (left: number, right: number) => ({ top: 10, bottom: 810, left, right, width: right - left, height: 800 })
  const win = { width: 1600, height: 820 }
  it('is the chat column under the pet, or the nearest one, else the whole window', () => {
    const chat = box(400, 1200)
    const docked = box(1210, 1590)
    expect(roomFor([chat, docked], 600, { width: 60 }, win)).toEqual({ left: 400, width: 800, height: 810 })
    expect(roomFor([chat, docked], 1300, { width: 60 }, win)).toEqual({ left: 1210, width: 380, height: 810 })
    // Over the sidebar: the nearest column.
    expect(roomFor([chat, docked], 100, { width: 60 }, win)).toEqual({ left: 400, width: 800, height: 810 })
    // A column too narrow for it, or none at all: the window.
    expect(roomFor([box(0, 50)], 10, { width: 60 }, win)).toEqual({ left: 0, width: 1600, height: 820 })
    expect(roomFor([], 10, { width: 60 }, win)).toEqual({ left: 0, width: 1600, height: 820 })
  })
})

describe('the walking row', () => {
  const sheet = (rows: string[]): PetInfo => ({ enabled: true, stateRows: rows, framesPerState: 6, framesByState: { run: 8 } })

  it('uses the sheet’s own row for each way, unmirrored', () => {
    const info = sheet(DEFAULT_STATE_ROWS)
    expect(petWalk(info, 1)).toEqual({ row: 1, frames: 8, mirror: false })
    expect(petWalk(info, -1)).toEqual({ row: 2, frames: 8, mirror: false })
  })

  it('mirrors the one it has for the other way', () => {
    expect(petWalk(sheet(['idle', 'running-left']), 1)).toEqual({ row: 1, frames: 8, mirror: true })
  })

  it('runs in place on the running row without them, turned the way it goes', () => {
    const info = sheet(['idle', 'running'])
    expect(petWalk(info, 1)).toEqual({ row: 1, frames: 8, mirror: true })
    expect(petWalk(info, -1)).toEqual({ row: 1, frames: 8, mirror: false })
  })
})
