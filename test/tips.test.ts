// @vitest-environment happy-dom
import { act, createElement, type ComponentType } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { TIPS_DONE_KEY, doneTips, resetTipsForTests, retireTip, shownTip, type TipId } from '../src/renderer/src/state/tips'

type GesturesProps = { wanted: boolean; rooms: boolean }
type ShapeProps = { wanted: boolean; onOpenAppearance?: () => void }
let BotsGesturesTip: ComponentType<GesturesProps>
let AvatarShapeTip: ComponentType<ShapeProps>

beforeAll(async () => {
  Object.assign(window, {
    conduit: new Proxy({ platform: 'linux' } as Record<string, unknown>, { get: (t, k: string) => (k in t ? t[k] : () => () => {}) })
  })
  // A path the node typecheck doesn't follow: the component is the renderer's, checked by tsconfig.web.json.
  const path = '../src/renderer/src/components/Tips.tsx'
  ;({ BotsGesturesTip, AvatarShapeTip } = (await import(/* @vite-ignore */ path)) as { BotsGesturesTip: ComponentType<GesturesProps>; AvatarShapeTip: ComponentType<ShapeProps> })
})

let host: HTMLElement
let root: Root
beforeEach(() => {
  localStorage.clear()
  document.documentElement.style.removeProperty('--face-radius')
  resetTipsForTests()
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

const draw = (gestures: GesturesProps | null, shape: ShapeProps | null) =>
  act(() =>
    root.render(
      createElement('div', null, gestures ? createElement(BotsGesturesTip, gestures) : null, shape ? createElement(AvatarShapeTip, shape) : null)
    )
  )
const shown = () => [...host.querySelectorAll('[data-tip]')].map(el => el.getAttribute('data-tip'))
const button = (text: string) => [...host.querySelectorAll('button')].find(b => b.textContent === text || b.getAttribute('aria-label') === text)!

describe('the one-time tips (the phone’s TipKit tips)', () => {
  it('shows one tip at a time, the gestures’ first, and the shape’s once that one is closed', () => {
    draw({ wanted: true, rooms: true }, { wanted: true })
    expect(shown()).toEqual(['botsGestures'])
    expect(host.textContent).toContain('drop it on another agent to start a group chat')
    act(() => button('Close').click())
    expect(shown()).toEqual(['avatarShape'])
    expect(doneTips()).toEqual(new Set(['botsGestures']))
  })

  it('shows a tip only while its place wants it, and leaves the room part out where rooms can’t start', () => {
    draw({ wanted: false, rooms: true }, { wanted: true })
    expect(shown()).toEqual(['avatarShape'])
    draw({ wanted: true, rooms: false }, null)
    expect(shown()).toEqual(['botsGestures'])
    expect(host.textContent).toContain('Drag it to move it.')
    expect(host.textContent).not.toContain('group chat')
  })

  it('never shows a tip again once it’s done, in a later run too', () => {
    retireTip('botsGestures')
    resetTipsForTests()
    expect(localStorage.getItem(TIPS_DONE_KEY)).toBe('["botsGestures"]')
    draw({ wanted: true, rooms: true }, null)
    expect(shown()).toEqual([])
  })

  it('switches the shape at once from the tip, and the pick retires it', () => {
    draw(null, { wanted: true })
    act(() => button('Circle').click())
    expect(document.documentElement.style.getPropertyValue('--face-radius')).toBe('50%')
    expect(shown()).toEqual([])
    expect(doneTips().has('avatarShape')).toBe(true)
  })

  it('retires the shape’s tip as Open Appearance takes the person there', () => {
    let opened = 0
    draw(null, { wanted: true, onOpenAppearance: () => opened++ })
    act(() => button('Open Appearance').click())
    expect(opened).toBe(1)
    expect(shown()).toEqual([])
  })

  it('takes a tip another window retired', () => {
    draw(null, { wanted: true })
    expect(shown()).toEqual(['avatarShape'])
    localStorage.setItem(TIPS_DONE_KEY, '["avatarShape"]')
    act(() => {
      window.dispatchEvent(new StorageEvent('storage', { key: TIPS_DONE_KEY }))
    })
    expect(shown()).toEqual([])
  })

  it('picks the first wanted tip not done, ignoring what storage holds that isn’t a tip', () => {
    const wanted = new Set<TipId>(['avatarShape', 'botsGestures'])
    expect(shownTip(wanted, new Set())).toBe('botsGestures')
    expect(shownTip(wanted, new Set(['botsGestures']))).toBe('avatarShape')
    // The Work panel's helper tip goes first, and lets the others by once it's done or its place is gone.
    const all = new Set<TipId>([...wanted, 'helperModel'])
    expect(shownTip(all, new Set())).toBe('helperModel')
    expect(shownTip(all, new Set(['helperModel']))).toBe('botsGestures')
    expect(shownTip(new Set(), new Set())).toBeNull()
    expect(doneTips({ getItem: () => '["nope","avatarShape"]' })).toEqual(new Set(['avatarShape']))
    expect(doneTips({ getItem: () => '{bad' })).toEqual(new Set())
  })
})

describe('the tips’ store when storage refuses', () => {
  it('keeps a retire it couldn’t write for the rest of the run, through a remount', () => {
    const refusing = { getItem: () => null, setItem: () => { throw new Error('quota') } }
    retireTip('avatarShape', refusing)
    draw(null, { wanted: true })
    expect(shown()).toEqual([])
    act(() => root.render(createElement('div')))
    draw(null, { wanted: true })
    expect(shown()).toEqual([])
  })

  it('writes an earlier refused retire once storage takes writes again, even retiring a tip it holds', () => {
    let refuse = true
    let held: string | null = JSON.stringify(['botsGestures'])
    const store = {
      getItem: () => held,
      setItem: (_key: string, value: string) => { if (refuse) throw new Error('quota'); held = value }
    }
    retireTip('avatarShape', store)
    expect(held).toBe(JSON.stringify(['botsGestures']))
    refuse = false
    retireTip('botsGestures', store)
    expect(held).toBe(JSON.stringify(['botsGestures', 'avatarShape']))
  })

  it('reads nothing done when storage itself can’t be reached', () => {
    const real = Object.getOwnPropertyDescriptor(window, 'localStorage')
    Object.defineProperty(window, 'localStorage', { configurable: true, get: () => { throw new Error('denied') } })
    try {
      expect(doneTips()).toEqual(new Set())
    } finally {
      if (real) Object.defineProperty(window, 'localStorage', real)
    }
  })
})
