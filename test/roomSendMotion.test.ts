// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { GLIDE_MS } from '../src/renderer/src/state/sendMotion'
import { eventFromWire } from '../src/renderer/src/state/groups'
import { parseCopies } from '../src/renderer/src/state/roomCopies'
import { settle } from './hookHarness'

type Pending = { eventId: string; text: string; attachments: never[] }
const hosted = vi.hoisted(() => ({ events: [] as unknown[], pending: [] as unknown[], landed: {} as Record<string, string>, working: false }))
const copied = vi.hoisted(() => ({ events: [] as unknown[], outbox: [] as unknown[], posts: {} as Record<string, unknown> }))
vi.mock('../src/renderer/src/state/useRoomCopies', async importOriginal => ({
  ...(await importOriginal<object>()),
  useRoomCopy: () => ({
    ...copied,
    status: { working: false, busy: [], disbanded: false, approvals: [] },
    loading: false,
    error: null,
    you: 'Bo',
    inFlight: new Set(),
    post: async () => {},
    dismiss: () => {}
  })
}))
vi.mock('../src/renderer/src/state/useGroups', async importOriginal => ({
  ...(await importOriginal<object>()),
  useRoom: () => ({
    events: hosted.events,
    status: { working: hosted.working, busy: [], disbanded: false, approvals: [] },
    loading: false,
    error: null,
    pending: hosted.pending,
    landedAs: (id: string) => hosted.landed[id],
    send: async () => {},
    stop: async () => {},
    saveContext: async () => {},
    continueDiscussion: async () => {},
    approvals: [],
    answers: {},
    approve: async () => {}
  })
}))

const room = { roomId: 'r1', name: 'Launch room', members: [], disbanded: false, linked: false }
const said = (seq: number, eventId = `user:${seq}`) => ({ seq, eventId, kind: 'message.user', actor: { kind: 'user' }, payload: { text: `message ${seq}`, thread_id: `t${seq}` }, createdAt: 1_760_000_000_000 + seq })
const waiting = (eventId: string): Pending => ({ eventId, text: 'sent from here', attachments: [] })

let clock = 0
let frames: FrameRequestCallback[] = []
const run = (ms: number) =>
  act(() => {
    for (const end = clock + ms; clock < end; ) {
      clock += 1000 / 60
      for (const cb of frames.splice(0)) cb(clock)
    }
  })

// happy-dom lays nothing out: the room is 2,000 px tall in a 500 px scroller, a bubble 40 px tall ending 60 px over its end.
const tops = new WeakMap<Element, number>()
const kept = ['scrollHeight', 'clientHeight', 'scrollTop', 'getBoundingClientRect'].map(name => [name, Object.getOwnPropertyDescriptor(HTMLElement.prototype, name)] as const)
let root: Root
let host: HTMLElement
let render: (more?: Record<string, unknown>) => void

beforeEach(async () => {
  localStorage.clear()
  Object.assign(hosted, { events: Array.from({ length: 6 }, (_, i) => said(i + 1)), pending: [], landed: {}, working: false })
  clock = 1000
  frames = []
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => frames.push(cb))
  vi.stubGlobal('cancelAnimationFrame', () => (frames = []))
  vi.spyOn(performance, 'now').mockImplementation(() => clock)
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  ;(window as unknown as { conduit: unknown }).conduit = new Proxy({ platform: 'linux' } as Record<string, unknown>, { get: (target, key: string) => (key in target ? target[key] : () => () => {}) })
  Object.defineProperty(HTMLElement.prototype, 'scrollHeight', { configurable: true, get: () => 2000 })
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', { configurable: true, get: () => 500 })
  Object.defineProperty(HTMLElement.prototype, 'scrollTop', {
    configurable: true,
    get(this: Element) {
      return tops.get(this) ?? 0
    },
    set(this: Element, value: number) {
      tops.set(this, Math.max(0, Math.min(1500, value)))
    }
  })
  Object.defineProperty(HTMLElement.prototype, 'getBoundingClientRect', {
    configurable: true,
    value(this: HTMLElement) {
      const [top, bottom] = this.classList.contains('bubble') ? [400, 440] : this.classList.contains('composer') ? [505, 585] : this.classList.contains('transcript') ? [0, 500] : [0, 600]
      return { left: 100, right: 500, width: 400, top, bottom, height: bottom - top } as DOMRect
    }
  })
  const path = '../src/renderer/src/components/RoomView.tsx'
  const { RoomView } = (await import(/* @vite-ignore */ path)) as { RoomView: unknown }
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
  render = more => act(() => root.render(createElement(RoomView as never, { room, people: { onChanged: () => {} }, bots: [], connected: true, canEditSettings: true, ...more } as never)))
  render()
  await settle()
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  for (const [name, was] of kept) was ? Object.defineProperty(HTMLElement.prototype, name, was) : delete (HTMLElement.prototype as unknown as Record<string, unknown>)[name]
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const scroller = () => host.querySelector<HTMLElement>('.transcript')!
const threads = () => host.querySelectorAll('.sent-thread').length
const readUpTo = (top: number) =>
  act(() => {
    scroller().scrollTop = top
    scroller().dispatchEvent(new Event('scroll'))
  })

describe('sending in a group room', () => {
  it('takes a reader who scrolled up to the message they sent', () => {
    readUpTo(300)
    hosted.pending = [waiting('mine')]
    render()
    run(GLIDE_MS + 50)
    expect(scroller().scrollTop).toBe(1500)
  })

  it('carries on when the room takes the message mid-way, under its own name for it', () => {
    hosted.pending = [waiting('mine')]
    render()
    run(50)
    expect(threads()).toBe(1)
    const rising = host.querySelector<HTMLElement>('.user.pending')!.style.translate
    expect(rising).not.toBe('')

    hosted.landed = { mine: 'user:filed' }
    hosted.events = [...hosted.events, said(7, 'user:filed')]
    hosted.pending = []
    render()
    const landed = host.querySelector<HTMLElement>('.user[data-key="user:filed"]')!
    expect(landed.style.translate).toBe(rising)
    run(17)
    expect(threads()).toBe(1)

    run(GLIDE_MS + 400)
    expect(threads()).toBe(0)
    expect(landed.style.translate).toBe('')
    expect(scroller().scrollTop).toBe(1500)
    expect(frames).toHaveLength(0)
  })

  it('carries on in a room someone else hosts, whose log has your post as yours', () => {
    const copy = parseCopies({
      ok: true,
      copies: [{ room_id: 'r1', name: 'Trip', link: 'L1', from: 'Ana', members: [{ member_id: 'l4-1', handle: 'h', owner: 'Bo' }], yours: [{ member_id: 'l4-1', profile: 'default', handle: 'h' }], status: 'started', last_seq: 1 }]
    })![0]!
    const show = () => render({ copy, canPostInCopy: true })
    const event = (seq: number, text: string, post?: unknown) => eventFromWire({ seq, event_id: `host-${seq}`, kind: 'message.user', actor: { kind: 'user', id: 'u' }, payload: { text }, ...(post ? { post } : {}) })
    Object.assign(copied, { events: [event(1, 'Where to?')], outbox: [], posts: {} })
    show()
    copied.outbox = [{ eventId: 'mine', text: 'Lisbon' }]
    show()
    run(50)
    expect(threads()).toBe(1)
    const rising = host.querySelector<HTMLElement>('.user.pending')!.style.translate
    expect(rising).not.toBe('')
    // As the plugin marks your own post: no `by`.
    Object.assign(copied, { events: [...copied.events, event(2, 'Bo: Lisbon', {})], outbox: [], posts: { mine: { eventId: 'mine', status: { kind: 'posted', seq: 2 } } } })
    show()
    expect(host.querySelector<HTMLElement>('.user[data-key="host-2"]')!.style.translate).toBe(rising)
    run(17)
    expect(threads()).toBe(1)
    run(GLIDE_MS + 400)
    expect(threads()).toBe(0)
    expect(frames).toHaveLength(0)
  })

  it('leaves a reader who scrolled up where they are for anyone else’s message', () => {
    readUpTo(300)
    hosted.events = [...hosted.events, said(7)]
    render()
    run(GLIDE_MS + 100)
    expect(scroller().scrollTop).toBe(300)
    expect(threads()).toBe(0)
  })

  it('keeps the room for a message’s actions while it sends', () => {
    hosted.pending = [waiting('mine')]
    render()
    expect(host.querySelector('.user.pending .message-actions')?.getAttribute('aria-hidden')).toBe('true')
  })
})
