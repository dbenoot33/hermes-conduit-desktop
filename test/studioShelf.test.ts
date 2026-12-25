// @vitest-environment happy-dom
/**
 * The Shelf place, drawn: each slot's state, the banner that confirms what an agent says was approved in its chat,
 * the filters, picking another version (whose review starts clean), and the turn-down it sends.
 */
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { clipFrame, frameTime, type Need, type ShelfItem, type StudioView } from '../src/shared/studio'

let root: Root
let element: HTMLElement
type ShelfProps = { v: StudioView; focus: { seq: number; id: string; t?: number; note?: string } | null; drafts: { current: Map<string, unknown> }; onStage: (scene: string) => void }
let Shelf: (p: ShelfProps) => null
const SHELF = '../src/renderer/src/studio/Shelf'
const act$ = vi.fn(async (_id: string, _a: Record<string, unknown>) => ({}))

beforeEach(async () => {
  ;(window as unknown as { studio: unknown }).studio = { act: act$ }
  act$.mockClear()
  drafts = { current: new Map() }
  element = document.createElement('div')
  document.body.append(element)
  root = createRoot(element)
  Shelf = ((await import(/* @vite-ignore */ SHELF)) as { Shelf: typeof Shelf }).Shelf
})

afterEach(() => {
  act(() => root.unmount())
  element.remove()
})

const item = (o: Partial<ShelfItem> & Pick<ShelfItem, 'id' | 'slot' | 'version'>): ShelfItem => ({
  sha: o.id,
  title: o.slot,
  kind: 'png',
  note: '',
  by: 'Nahida',
  agent: 'a1',
  approved: false,
  created: o.version,
  file: `/films/opening/.conduit-studio/shelf/${o.id}.png`,
  bytes: 3,
  ...o
})

const view = (shelf: ShelfItem[]): StudioView =>
  ({
    id: 'p1',
    title: 'Opening',
    folder: '/films/opening',
    files: 'http://127.0.0.1:1/f/p1/',
    plan: { scenes: [{ id: 's3', file: '.conduit-studio/shelf/sky2.png' }] },
    cuts: { working: { items: [{ id: 's1' }, { id: 's2' }, { id: 's3' }], missing: [], at: 0 } },
    passes: [],
    notes: [],
    changes: [],
    shelf,
    agents: [{ id: 'a1', name: 'Nahida', kind: 'hermes', state: 'idle', live: true, why: '' }]
  }) as unknown as StudioView

const shelf = [
  item({ id: 'sky1', slot: 'Sky', version: 1, approved: true }),
  item({ id: 'sky2', slot: 'Sky', version: 2 }),
  item({ id: 'card', slot: 'Card', version: 1, saidApproved: true, created: 10 }),
  item({ id: 'old', slot: 'Old', version: 1, declined: true, created: 0 })
]
// the production's drafts, kept across places: a test draws the Shelf again with the same map
let drafts = { current: new Map<string, unknown>() }
const draw = (v: StudioView, focus: ShelfProps['focus'] = null) => act(() => root.render(createElement(Shelf, { v, focus, drafts, onStage: () => undefined })))
const button = (name: string, scope: ParentNode = element): HTMLButtonElement => {
  const b = [...scope.querySelectorAll<HTMLButtonElement>('button')].find(x => x.textContent?.trim().startsWith(name))
  if (!b) throw new Error(`no ${name} button`)
  return b
}
const cards = () => [...element.querySelectorAll('.shelf-card')].map(c => [c.querySelector('b')?.textContent, c.querySelector('.chip')?.textContent])

describe('clip frames', () => {
  it('reads a frame start rounded to a microsecond as that frame, at every rate', () => {
    expect(clipFrame(1.633333, 30)).toBe(49)
    for (const fps of [23.976, 24, 25, 29.97, 30, 50, 60]) {
      for (let f = 0; f < 200; f++) {
        const start = Math.round((f / fps) * 1e6) / 1e6 // a frame's start as the player gives it
        expect(clipFrame(start, fps)).toBe(f)
        expect(clipFrame(frameTime(f, fps), fps)).toBe(f) // where Go to frame seeks
      }
    }
  })
})

describe('the Shelf, drawn', () => {
  it('shows each slot by the version that stands, and confirms what was said approved in chat', async () => {
    draw(view(shelf))
    expect(cards()).toEqual([
      ['Card', 'Approved in chat'],
      ['Sky', 'Approved'],
      ['Old', 'Turned down']
    ])
    expect(element.querySelector('.said-banner')?.textContent).toContain('Nahida says you approved 1 of these in chat.')
    await act(async () => button('Confirm all 1').click())
    expect(act$).toHaveBeenCalledWith('p1', { op: 'confirm-said', targets: [{ id: 'card', slot: 'Card', version: 1 }] })
    // two said versions of one slot are one approval
    draw(view([...shelf, item({ id: 'card0', slot: 'Card', version: 0, saidApproved: true, created: 5 })]))
    expect(element.querySelector('.said-banner')?.textContent).toContain('Nahida says you approved 1 of these in chat.')
    draw(view(shelf))
    act(() => button('Approved', element.querySelector('.shelf-filter')!).click())
    expect(cards()).toEqual([['Sky', 'Approved']])
  })

  it('never offers a hidden chat approval when a filter is empty or excludes that card', () => {
    draw(view(shelf))
    act(() => button('Approved', element.querySelector('.shelf-filter')!).click())
    expect(element.querySelector('.said-banner')).toBeNull()
    draw(view([shelf[2]]))
    expect(cards()).toEqual([])
    expect(element.querySelector('.review, .said-banner')).toBeNull()
  })

  it('closes a review that leaves Waiting without replacing the action under the pointer', () => {
    const second = item({ id: 'sea', slot: 'Sea', version: 1 })
    draw(view([shelf[2], second]))
    act(() => button('Waiting', element.querySelector('.shelf-filter')!).click())
    expect(element.querySelector('.review-bar .title')?.textContent).toContain('Card')
    draw(view([{ ...shelf[2], approved: true }, second]))
    expect(cards()).toEqual([['Sea', 'Waiting for you']])
    expect(element.querySelector('.review')).toBeNull()
    act(() => button('Sea', element.querySelector('.shelf-cards')!).click())
    expect(element.querySelector('.review-bar .title')?.textContent).toContain('Sea')
    draw(view([]))
    expect(element.querySelector('.review, .said-banner')).toBeNull()
  })

  it('confirms only the versions shown on eligible cards', async () => {
    const newer = item({ id: 'look2', slot: 'Look', version: 2 })
    const older = item({ id: 'look1', slot: 'Look', version: 1, saidApproved: true })
    const source = item({ id: 'plate', slot: 'Plate', version: 1, role: 'source', saidApproved: true })
    draw(view([newer, older, source, shelf[2]]))
    act(() => button('Waiting', element.querySelector('.shelf-filter')!).click())
    expect(cards().map(row => row[0])).toEqual(['Card', 'Look'])
    await act(async () => button('Confirm all 1').click())
    expect(act$).toHaveBeenCalledWith('p1', { op: 'confirm-said', targets: [{ id: 'card', slot: 'Card', version: 1 }] })
  })

  it('keeps an explicit version through reordering and excludes a different version from Confirm all', () => {
    const newer = item({ id: 'card2', slot: 'Card', version: 2, saidApproved: true })
    draw(view([shelf[2]]))
    draw(view([newer, shelf[2]]))
    expect(element.querySelector('.review-bar .title')?.textContent).toContain('v1')
    expect(element.querySelector('.said-banner')).toBeNull()
    act(() => button('Card', element.querySelector('.shelf-cards')!).click())
    expect(element.querySelector('.review-bar .title')?.textContent).toContain('v2')
    expect(element.querySelector('.said-banner')).not.toBeNull()
    draw(view([shelf[2]]))
    expect(element.querySelector('.review')).toBeNull()
  })

  it('approves the selected local card when another slot uses the same file', async () => {
    const sky = item({ id: 'same', slot: 'Sky', version: 3 })
    const sea = item({ id: 'same', slot: 'Sea', version: 1 })
    draw(view([sky, sea]))
    act(() => button('Sea', element.querySelector('.shelf-cards')!).click())
    await act(async () => button('Approve', element.querySelector('.review-actions')!).click())
    expect(act$).toHaveBeenCalledWith('p1', { op: 'approve-asset', id: 'same', slot: 'Sea', version: 1 })
    draw({ ...view([sky, sea]), home: { host: 'fixture', name: 'Fixture' } })
    expect(button('Approve', element.querySelector('.review-actions')!).disabled).toBe(true)
  })

  it('keeps a Room jump to a specific version ahead of the initial default card', async () => {
    draw(view(shelf), { id: 'sky2', seq: 1 })
    expect(element.querySelector('.review-bar .title')?.textContent).toContain('Sky')
    await act(async () => button('Approve', element.querySelector('.review-actions')!).click())
    expect(act$).toHaveBeenCalledWith('p1', { op: 'approve-asset', id: 'sky2', slot: 'Sky', version: 2 })
  })

  it('does not offer a substitute approval for a missing or ambiguous Room jump', () => {
    draw(view(shelf), { id: 'gone', seq: 1 })
    expect(element.querySelector('.review, .said-banner')).toBeNull()
    draw(view([...shelf, { ...shelf[2], slot: 'Other' }]), { id: 'card', seq: 2 })
    expect(element.querySelector('.review, .said-banner')).toBeNull()
    act(() => button('Card', element.querySelector('.shelf-cards')!).click())
    expect(element.querySelector('.review-bar .title')?.textContent).toContain('Card')
  })

  it('blocks an empty or unaddressable version in both approval controls', () => {
    for (const missing of [{ bytes: 0 }, { file: '' }]) {
      draw(view([{ ...shelf[2], ...missing }]))
      expect(element.querySelector('.said-banner')).toBeNull()
      expect(button('Confirm approval').disabled).toBe(true)
    }
  })

  it('says why Confirm all didn’t confirm them, and clears it once they are', async () => {
    draw(view([shelf[2]]))
    const why = () => element.querySelector('.said-banner .stale')?.textContent
    act$.mockResolvedValueOnce({ ok: 0 })
    await act(async () => button('Confirm all 1').click())
    expect(why()).toBe('Not approved: It changed since it was shown here. Look at it again, then approve it.')
    act$.mockResolvedValueOnce({ error: 'The disk is full.' })
    await act(async () => button('Confirm all 1').click())
    expect(why()).toBe('Not approved: The disk is full.')
    act$.mockRejectedValueOnce(new Error('gone'))
    await act(async () => button('Confirm all 1').click())
    expect(why()).toBe('Not approved: Studio didn’t answer. Try again.')
    act$.mockResolvedValueOnce({ ok: 1 })
    await act(async () => button('Confirm all 1').click())
    expect(why()).toBeUndefined()
  })

  it('keeps a delayed confirmation response with its original visible cards', async () => {
    let finish!: (r: { ok: number }) => void
    act$.mockImplementationOnce(() => new Promise(r => { finish = r }))
    draw(view([shelf[2]]))
    act(() => button('Confirm all 1').click())
    expect(button('Confirm all 1').disabled).toBe(true)
    act(() => button('Confirm all 1').click())
    expect(act$).toHaveBeenCalledTimes(1)
    draw(view([item({ id: 'sea', slot: 'Sea', version: 1, saidApproved: true })]))
    await act(async () => finish({ ok: 0 }))
    expect(element.querySelector('.said-banner .stale')).toBeNull()
    expect(button('Confirm all 1').disabled).toBe(false)
    expect(act$).toHaveBeenCalledTimes(1)
  })

  it('draws a clip’s card as Studio’s still of it, never a player, and keeps the clip shown when an agent puts up a newer one', () => {
    const clip = (id: string, created: number) => item({ id, slot: id, version: 1, kind: 'mp4', created, file: `/films/opening/.conduit-studio/shelf/${id}.mp4` })
    const here = (items: ShelfItem[]) => ({ ...view(items), files: 'http://127.0.0.1:1/p/p1/file?k=key' }) as StudioView
    draw(here([clip('sea', 2), clip('sky', 1)]))
    // one player on the page, the one being reviewed; the cards are stills
    expect(element.querySelectorAll('video')).toHaveLength(1)
    expect([...element.querySelectorAll<HTMLImageElement>('.shelf-card img.thumb')].map(i => i.getAttribute('src'))).toEqual([
      'http://127.0.0.1:1/p/p1/still/shelf/sea.mp4?k=key',
      'http://127.0.0.1:1/p/p1/still/shelf/sky.mp4?k=key'
    ])
    // a still that can't be made shows the film icon instead
    act(() => void element.querySelector('.shelf-card img.thumb')!.dispatchEvent(new Event('error')))
    expect(element.querySelector('.shelf-card .thumb.icon')).not.toBeNull()
    // the newest slot opened first; a newer one arriving while it plays doesn't take its place
    expect(element.querySelector('.review-bar .title')?.textContent).toContain('sea')
    draw(here([clip('sea', 2), clip('sky', 1), clip('rain', 3)]))
    expect(element.querySelector('.review-bar .title')?.textContent).toContain('sea')
    // a filter shows its own first slot, and nothing when it holds none
    act(() => button('Approved').click())
    expect(element.querySelector('.review-bar')).toBeNull()
    act(() => button('All').click())
    expect(element.querySelector('.review-bar .title')?.textContent).toContain('rain')
    // a film on the Hermes host has no stills here: its cards show the icon, still with no player of their own
    draw({ ...view([clip('sea', 2), clip('sky', 1)]), files: 'http://127.0.0.1:1/h/p1/file?k=key' } as StudioView)
    expect(element.querySelectorAll('.shelf-card video, .shelf-card img')).toHaveLength(0)
    expect(element.querySelectorAll('.shelf-card .thumb.icon')).toHaveLength(2)
  })

  it('counts review requests apart from technical inputs in Waiting', () => {
    draw(
      view([
        item({ id: 'plate', slot: 'Plate', version: 1, role: 'source', created: 12 }),
        item({ id: 'glow', slot: 'Glow', version: 1, role: 'overlay', created: 11 }),
        item({ id: 'look', slot: 'Look', version: 1, role: 'reference', created: 10 })
      ])
    )
    const waitingTab = () => button('Waiting', element.querySelector('.shelf-filter')!)
    expect(waitingTab().querySelector('.n')?.textContent).toBe('1')
    act(() => waitingTab().click())
    expect(cards()).toEqual([['Look', 'Waiting for you']])
    // a technical input remains under All and keeps its own pending approval state
    act(() => button('All', element.querySelector('.shelf-filter')!).click())
    expect(cards().map(c => c[0])).toEqual(['Plate', 'Glow', 'Look'])
  })

  it('reviews another version clean, links the shots that use it, and sends a turn-down with its reason', async () => {
    draw(view(shelf))
    act(() => (element.querySelectorAll('.shelf-card')[1] as HTMLButtonElement).click())
    // the slot opens on its approved version; v2 is beside it in the strip
    expect(element.querySelector('.review-bar .title')?.textContent).toContain('v1')
    act(() => button('Ask for changes').click())
    act(() => {
      const ta = element.querySelector<HTMLTextAreaElement>('.review .ask textarea')!
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(ta, 'Brighter')
      ta.dispatchEvent(new Event('input', { bubbles: true }))
    })
    act(() => button('v2', element.querySelector('.versions')!).click())
    // a new version's review starts with no ask open and nothing written
    expect(element.querySelector('.review-bar .title')?.textContent).toContain('v2')
    expect(element.querySelector('.review .ask')).toBeNull()
    // v2 is the clip the plan's third scene uses
    expect(element.querySelector('.used')?.textContent).toContain('3')
    // the compare list never offers the version shown
    expect([...element.querySelectorAll('.review-bar select option')].map(o => o.textContent)).toEqual(['Compare with…', 'v1 · Approved'])
    act(() => button('Turn down').click())
    act(() => {
      const ta = element.querySelector<HTMLTextAreaElement>('.review .ask textarea')!
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(ta, 'Too dark')
      ta.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => button('Turn it down').click())
    expect(act$).toHaveBeenCalledWith('p1', { op: 'decline-asset', id: 'sky2', why: 'Too dark' })
  })

  it('asks for what an agent needs made elsewhere, with its prompt, and shows the person’s own as theirs', async () => {
    const need: Need = { id: 'W-1', slot: 'Lantern sky', prompt: 'A night sky full of paper lanterns', kind: 'video', seconds: 4, shape: '16:9', by: 'a1', created: 1 }
    draw({ ...view([item({ id: 'mine', slot: 'Storyboard', version: 1, approved: true, mine: true, by: 'Eric', agent: undefined })]), needs: [need, { ...need, id: 'W-0', slot: 'Old', filled: 'x' }] } as StudioView)
    const needs = [...element.querySelectorAll('.need')]
    expect(needs).toHaveLength(1)
    expect(needs[0].textContent).toContain('A night sky full of paper lanterns')
    expect(needs[0].textContent).toContain('A clip · 16:9 · 4 s · for Nahida')
    await act(async () => button('Not needed', needs[0] as HTMLElement).click())
    expect(act$).toHaveBeenCalledWith('p1', { op: 'drop-need', id: 'W-1' })
    await act(async () => button('Add the file…', needs[0] as HTMLElement).click())
    expect(act$).toHaveBeenCalledWith('p1', { op: 'add-own', need: 'W-1' })
    expect(cards()).toEqual([['Storyboard', 'Yours']])
    act(() => (element.querySelector('.shelf-card') as HTMLButtonElement).click())
    expect(element.querySelector('.review-bar .title')?.textContent).toContain('By you')
    // nobody to ask for changes on the person's own
    expect([...element.querySelectorAll('.review-actions button')].map(b => b.textContent)).not.toContain('Ask for changes')
    act(() => button('Use in the film…').click())
    const [as, shot] = [...element.querySelectorAll<HTMLSelectElement>('.use-it select')]
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!.call(shot, '2')
      shot.dispatchEvent(new Event('change', { bubbles: true }))
    })
    expect(as.value).toBe('take')
    await act(async () => button('Add to Your changes').click())
    expect(act$).toHaveBeenCalledWith('p1', { op: 'change', where: 'shelf', asset: 'mine', text: 'Use this as another take of shot 2' })
  })

  it('shows a clip’s frames at its own rate from 0, steps and goes to a frame, and asks for changes at that frame', async () => {
    draw(view([item({ id: 'sea', slot: 'Sea', version: 1, kind: 'mp4', file: '/films/opening/.conduit-studio/shelf/sea.mp4', fps: 24 })]))
    act(() => (element.querySelector('.shelf-card') as HTMLButtonElement).click())
    const video = element.querySelector<HTMLVideoElement>('.review video')!
    // a 4 s clip at 24 fps, paused at its start
    let time = 0
    Object.defineProperties(video, {
      duration: { get: () => 4 },
      paused: { get: () => true },
      pause: { value: () => undefined },
      currentTime: { get: () => time, set: (x: number) => ((time = x), video.dispatchEvent(new Event('seeked'))) }
    })
    act(() => void video.dispatchEvent(new Event('loadedmetadata')))
    const bar = element.querySelector('.frame-bar')!
    const input = bar.querySelector('input')!
    expect(input.value).toBe('0')
    expect(bar.textContent).toContain('of 0–95 · 24 fps')
    act(() => (bar.querySelector('[aria-label="Forward one frame"]') as HTMLButtonElement).click())
    expect(time).toBeCloseTo(1.5 / 24)
    expect(input.value).toBe('1')
    // two quick clicks, before the bar repaints, step two frames
    act(() => {
      ;(bar.querySelector('[aria-label="Forward one frame"]') as HTMLButtonElement).click()
      ;(bar.querySelector('[aria-label="Forward one frame"]') as HTMLButtonElement).click()
    })
    expect(input.value).toBe('3')
    act(() => (bar.querySelector('[aria-label="Back one frame"]') as HTMLButtonElement).click())
    act(() => (bar.querySelector('[aria-label="Back one frame"]') as HTMLButtonElement).click())
    expect(input.value).toBe('1')
    // typed: frame 48 is the middle of 2.0–2.04 s; past the end stays on the last frame
    const type = (x: string) =>
      act(() => {
        input.focus()
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, x)
        input.dispatchEvent(new Event('input', { bubbles: true }))
        input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
      })
    type('500')
    expect(time).toBeCloseTo(95.5 / 24)
    type('48')
    expect(time).toBeCloseTo(48.5 / 24)
    expect(input.value).toBe('48')
    // , steps back, as in other players
    act(() => void video.dispatchEvent(new KeyboardEvent('keydown', { key: ',', bubbles: true })))
    expect(input.value).toBe('47')
    act(() => button('Ask for changes').click())
    expect(element.querySelector('.review .ask .where')?.textContent).toBe('Change v1 at frame 47 (1.98 s)')
    // paused at the very end, the player sits past the last frame: still frame 95
    act(() => void (video.currentTime = 4))
    expect(input.value).toBe('95')
  })

  it('takes several numbered marks across a clip in one note, lists them, ticks them on the frame bar and goes back to each', async () => {
    draw(view([item({ id: 'sea', slot: 'Sea', version: 1, kind: 'mp4', file: '/films/opening/.conduit-studio/shelf/sea.mp4', fps: 24 })]))
    act(() => (element.querySelector('.shelf-card') as HTMLButtonElement).click())
    const video = element.querySelector<HTMLVideoElement>('.review video')!
    let time = 12.5 / 24
    Object.defineProperties(video, {
      duration: { get: () => 4 },
      videoWidth: { get: () => 320 },
      videoHeight: { get: () => 180 },
      paused: { get: () => true },
      pause: { value: () => undefined },
      currentTime: { get: () => time, set: (x: number) => ((time = x), video.dispatchEvent(new Event('seeked'))) }
    })
    act(() => void video.dispatchEvent(new Event('loadedmetadata')))
    act(() => void video.dispatchEvent(new Event('pause')))
    act(() => button('Ask for changes').click())
    act(() => button('Point').click())
    const box = element.querySelector<HTMLElement>('.review .media-box')!
    box.getBoundingClientRect = () => ({ left: 0, top: 0, width: 320, height: 180, right: 320, bottom: 180, x: 0, y: 0, toJSON: () => ({}) })
    const press = (x: number, y: number) => act(() => void element.querySelector('.review .marks')!.dispatchEvent(new MouseEvent('pointerdown', { clientX: x, clientY: y, button: 0, bubbles: true })))
    press(40, 40)
    press(80, 60)
    // to frame 48 and a third mark there: the first two stay on frame 12, out of sight
    act(() => void (video.currentTime = 48.5 / 24))
    expect(element.querySelectorAll('.review .marks .shape')).toHaveLength(0)
    press(200, 100)
    expect(element.querySelector('.review .ask .where')?.textContent).toBe('Change v1, at 3 marks')
    const list = () => [...element.querySelectorAll('.review .ask .mark-list li')].map(li => li.textContent)
    expect(list()).toEqual(['1Pointframe 12', '2Pointframe 12', '3Pointframe 48'])
    // one tick a frame: the two on frame 12 share one, named for both
    expect([...element.querySelectorAll('.frame-ticks .tick')].map(b => b.textContent)).toEqual(['1·2', '3'])
    expect(element.querySelector('.frame-ticks .tick')?.getAttribute('aria-label')).toBe('Marks 1, 2 at frame 12')
    // back to a mark from the list: the clip goes to its frame and shows the marks there, numbered
    act(() => (element.querySelector('.review .ask .mark-list li button') as HTMLButtonElement).click())
    expect(time).toBeCloseTo(12.5 / 24)
    expect([...element.querySelectorAll('.review .marks .mark-n text')].map(x => x.textContent)).toEqual(['1', '2'])
    // removed: its number isn't reused while a higher one stands
    act(() => (element.querySelectorAll<HTMLButtonElement>('.review .ask .mark-list [aria-label="Remove this mark"]')[1]).click())
    expect(list()).toEqual(['1Pointframe 12', '3Pointframe 48'])
    // the newest removed: the next one drawn takes its number
    act(() => void (video.currentTime = 48.5 / 24))
    press(220, 120)
    expect(list()).toEqual(['1Pointframe 12', '3Pointframe 48', '4Pointframe 48'])
    act(() => (element.querySelectorAll<HTMLButtonElement>('.review .ask .mark-list [aria-label="Remove this mark"]')[2]).click())
    press(200, 100)
    act(() => (element.querySelectorAll<HTMLButtonElement>('.review .ask .mark-list [aria-label="Remove this mark"]')[1]).click())
    expect(list()).toEqual(['1Pointframe 12', '4Pointframe 48'])
    act(() => {
      const ta = element.querySelector<HTMLTextAreaElement>('.review .ask textarea')!
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(ta, '1 brighter, 3 take it out')
      ta.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => button('Send to').click())
    const sent = act$.mock.calls.at(-1)![1] as { marks: { n: number; t: number; mark: { pts: number[][] }; overlay?: string }[] }
    expect(sent.marks.map(m => [m.n, Math.round(m.t * 24 - 0.5), m.mark.pts[0], 'overlay' in m])).toEqual([
      [1, 12, [40, 40], true],
      [4, 48, [200, 100], true]
    ])
    // each moment's picture rides on its first mark (jsdom draws none, so the key is there with no picture)
  })

  it('sends marks drawn before the clip’s rate was known on one picture per frame, as the production groups them', async () => {
    const sea = { id: 'sea', slot: 'Sea', version: 1, kind: 'mp4', file: '/films/opening/.conduit-studio/shelf/sea.mp4' }
    draw(view([item(sea)]))
    act(() => (element.querySelector('.shelf-card') as HTMLButtonElement).click())
    const video = element.querySelector<HTMLVideoElement>('.review video')!
    let time = 12.2 / 24
    Object.defineProperties(video, {
      duration: { get: () => 4 },
      videoWidth: { get: () => 320 },
      videoHeight: { get: () => 180 },
      paused: { get: () => true },
      pause: { value: () => undefined },
      currentTime: { get: () => time, set: (x: number) => ((time = x), video.dispatchEvent(new Event('seeked'))) }
    })
    act(() => void video.dispatchEvent(new Event('loadedmetadata')))
    act(() => void video.dispatchEvent(new Event('pause')))
    act(() => button('Ask for changes').click())
    act(() => button('Point').click())
    const box = element.querySelector<HTMLElement>('.review .media-box')!
    box.getBoundingClientRect = () => ({ left: 0, top: 0, width: 320, height: 180, right: 320, bottom: 180, x: 0, y: 0, toJSON: () => ({}) })
    const press = (x: number, y: number) => act(() => void element.querySelector('.review .marks')!.dispatchEvent(new MouseEvent('pointerdown', { clientX: x, clientY: y, button: 0, bubbles: true })))
    press(40, 40)
    // a moment later in the same frame, before the rate is known
    act(() => void (video.currentTime = 12.8 / 24))
    press(80, 60)
    // the rate lands before the note goes
    draw(view([item({ ...sea, fps: 24 })]))
    // both now read as frame 12, on one tick of the frame bar
    expect([...element.querySelectorAll('.review .ask .mark-list li')].map(li => li.textContent)).toEqual(['1Pointframe 12', '2Pointframe 12'])
    expect([...element.querySelectorAll('.frame-ticks .tick')].map(b => b.textContent)).toEqual(['1·2'])
    act(() => {
      const ta = element.querySelector<HTMLTextAreaElement>('.review .ask textarea')!
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(ta, 'both of these')
      ta.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => button('Send to').click())
    const sent = act$.mock.calls.at(-1)![1] as { marks: { n: number; overlay?: string }[] }
    expect(sent.marks.map(m => [m.n, 'overlay' in m])).toEqual([
      [1, true],
      [2, false]
    ])
  })

  it('keeps every mark’s number unique and within 1–99 however many are drawn and taken away', () => {
    draw(view([item({ id: 'pic', slot: 'Hero', version: 1, kind: 'png', file: '/films/opening/.conduit-studio/shelf/hero.png' })]))
    act(() => (element.querySelector('.shelf-card') as HTMLButtonElement).click())
    const img = element.querySelector<HTMLImageElement>('.review img')!
    Object.defineProperties(img, { naturalWidth: { get: () => 320 }, naturalHeight: { get: () => 180 } })
    act(() => void img.dispatchEvent(new Event('load')))
    act(() => button('Ask for changes').click())
    act(() => button('Point').click())
    const box = element.querySelector<HTMLElement>('.review .media-box')!
    box.getBoundingClientRect = () => ({ left: 0, top: 0, width: 320, height: 180, right: 320, bottom: 180, x: 0, y: 0, toJSON: () => ({}) })
    const press = () => act(() => void element.querySelector('.review .marks')!.dispatchEvent(new MouseEvent('pointerdown', { clientX: 20, clientY: 20, button: 0, bubbles: true })))
    const numbers = () => [...element.querySelectorAll('.review .ask .mark-list .mark-num')].map(x => Number(x.textContent))
    const remove = (n: number) => act(() => element.querySelectorAll<HTMLButtonElement>('.review .ask .mark-list [aria-label="Remove this mark"]')[numbers().indexOf(n)].click())
    press()
    press()
    press()
    remove(2)
    // 1 and 3 kept while the rest come and go, until 99 is drawn
    for (let n = 4; n <= 99; n++) {
      press()
      if (n > 4) remove(n - 1)
    }
    expect(numbers()).toEqual([1, 3, 99])
    press()
    press()
    expect(numbers()).toEqual([1, 3, 99, 2, 4])
  })

  it('keeps a note not sent yet, its marks and words, while the person looks at another version or place and comes back', () => {
    draw(view([item({ id: 'hero1', slot: 'Hero', version: 1, kind: 'png', file: '/films/opening/.conduit-studio/shelf/hero1.png', created: 2 }), item({ id: 'sky', slot: 'Sky', version: 1, kind: 'png', file: '/films/opening/.conduit-studio/shelf/sky.png', created: 1 })]))
    const card = (slot: string) => [...element.querySelectorAll<HTMLButtonElement>('.shelf-card')].find(b => b.textContent?.includes(slot))!
    act(() => card('Hero').click())
    const img = () => element.querySelector<HTMLImageElement>('.review img')!
    const ready = () => {
      Object.defineProperties(img(), { naturalWidth: { configurable: true, get: () => 320 }, naturalHeight: { configurable: true, get: () => 180 } })
      act(() => void img().dispatchEvent(new Event('load')))
      element.querySelector<HTMLElement>('.review .media-box')!.getBoundingClientRect = () => ({ left: 0, top: 0, width: 320, height: 180, right: 320, bottom: 180, x: 0, y: 0, toJSON: () => ({}) })
    }
    ready()
    act(() => button('Ask for changes').click())
    act(() => button('Point').click())
    act(() => void element.querySelector('.review .marks')!.dispatchEvent(new MouseEvent('pointerdown', { clientX: 40, clientY: 40, button: 0, bubbles: true })))
    act(() => void element.querySelector('.review .marks')!.dispatchEvent(new MouseEvent('pointerdown', { clientX: 80, clientY: 40, button: 0, bubbles: true })))
    act(() => {
      const ta = element.querySelector<HTMLTextAreaElement>('.review .ask textarea')!
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(ta, '1 warmer, 2 gone')
      ta.dispatchEvent(new Event('input', { bubbles: true }))
    })
    act(() => card('Sky').click())
    expect(element.querySelector('.review .ask')).toBeNull()
    act(() => card('Hero').click())
    ready()
    expect([...element.querySelectorAll('.review .ask .mark-list .mark-num')].map(x => x.textContent)).toEqual(['1', '2'])
    expect(element.querySelector<HTMLTextAreaElement>('.review .ask textarea')!.value).toBe('1 warmer, 2 gone')
    // to another place (the Shelf goes) and back: still there
    const v = view([item({ id: 'hero1', slot: 'Hero', version: 1, kind: 'png', file: '/films/opening/.conduit-studio/shelf/hero1.png', created: 2 }), item({ id: 'sky', slot: 'Sky', version: 1, kind: 'png', file: '/films/opening/.conduit-studio/shelf/sky.png', created: 1 })])
    act(() => root.render(createElement('div')))
    draw(v)
    act(() => card('Hero').click())
    ready()
    expect([...element.querySelectorAll('.review .ask .mark-list .mark-num')].map(x => x.textContent)).toEqual(['1', '2'])
    expect(element.querySelector<HTMLTextAreaElement>('.review .ask textarea')!.value).toBe('1 warmer, 2 gone')
  })

  it.each(['draft', 'sent', 'pending', 'failed', 'success', 'removed', 'returned'])('keeps a late Shelf reply with its own send (%s)', async next => {
    const hero = item({ id: 'hero', slot: 'Hero', version: 1, created: 2 })
    const sky = item({ id: 'sky', slot: 'Sky', version: 1, created: 1 })
    const v = view([hero, sky])
    const pick = (slot: string) => act(() => [...element.querySelectorAll<HTMLButtonElement>('.shelf-card')].find(b => b.textContent?.includes(slot))!.click())
    const editor = () => element.querySelector<HTMLTextAreaElement>('.review .ask textarea')
    const write = (text: string) => {
      act(() => button('Ask for changes').click())
      act(() => {
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(editor(), text)
        editor()!.dispatchEvent(new Event('input', { bubbles: true }))
      })
    }
    const send = () => {
      let reply!: (r: Record<string, unknown>) => void
      act$.mockImplementationOnce(() => new Promise(r => (reply = r)))
      act(() => button('Send to').click())
      return async (result: Record<string, unknown>) => act(async () => reply(result))
    }
    draw(v)
    pick('Hero')
    write('original')
    const first = send()
    pick('Sky')
    if (next === 'removed') {
      draw(view([sky]))
      await first({ error: 'old failure' })
      expect(drafts.current.has(hero.id)).toBe(false)
      return
    }
    pick('Hero')
    expect(editor()).toBeNull()
    if (next === 'returned') {
      await first({ error: 'old failure' })
      expect(editor()?.value).toBe('original')
      expect(element.querySelector('.review .ask .stale')?.textContent).toBe('old failure')
      return
    }
    write('newer')
    const second = next === 'draft' || next === 'success' ? null : send()
    if (next === 'sent') await second!({ ok: {} })
    if (next === 'failed') await second!({ error: 'new failure' })
    await first(next === 'success' ? { ok: {} } : { error: 'old failure' })
    pick('Sky')
    pick('Hero')
    if (next === 'pending') {
      expect(editor()).toBeNull()
      await second!({ error: 'new failure' })
    }
    if (next === 'pending' || next === 'failed') {
      expect(element.querySelector('.review .ask .stale')?.textContent).toBe('new failure')
    } else {
      expect(element.querySelector('.review .ask .stale')).toBeNull()
    }
    expect(editor()?.value).toBe(next === 'sent' ? undefined : 'newer')
    expect(act$.mock.calls.map(([film, a]) => [film, a.asset, a.text])).toEqual(
      (second ? ['original', 'newer'] : ['original']).map(text => ['p1', hero.id, text])
    )
  })

  it('gives the note back when its send never got an answer', async () => {
    draw(view(shelf))
    act(() => button('Ask for changes').click())
    const area = () => element.querySelector('textarea')!
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(area(), 'Warmer light')
      area().dispatchEvent(new Event('input', { bubbles: true }))
    })
    act$.mockRejectedValueOnce(new Error('Disconnected'))
    const send = () => [...area().closest('form, .ask, .composer, .review')!.querySelectorAll('button')].find(b => /^Send/.test(b.textContent?.trim() ?? ''))!
    await act(async () => send().click())
    expect(element.textContent).toContain('Disconnected')
    expect(area().value).toBe('Warmer light')
    expect(area().readOnly).toBe(false)
    await act(async () => send().click())
    expect(act$).toHaveBeenCalledTimes(2)
    expect(element.querySelector('textarea')).toBeNull()
  })

  it('never brings back a note already sent when another version was picked while it went', async () => {
    const files = [item({ id: 'hero1', slot: 'Hero', version: 1, kind: 'png', file: '/films/opening/.conduit-studio/shelf/hero1.png', created: 2 }), item({ id: 'sky', slot: 'Sky', version: 1, kind: 'png', file: '/films/opening/.conduit-studio/shelf/sky.png', created: 1 })]
    draw(view(files))
    const card = (slot: string) => [...element.querySelectorAll<HTMLButtonElement>('.shelf-card')].find(b => b.textContent?.includes(slot))!
    act(() => card('Hero').click())
    act(() => button('Ask for changes').click())
    act(() => {
      const ta = element.querySelector<HTMLTextAreaElement>('.review .ask textarea')!
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(ta, 'warmer')
      ta.dispatchEvent(new Event('input', { bubbles: true }))
    })
    let landed: (r: Record<string, unknown>) => void = () => undefined
    act$.mockImplementationOnce(() => new Promise(r => (landed = r)))
    act(() => button('Send to').click())
    // another version while it goes, then the send lands
    act(() => card('Sky').click())
    await act(async () => landed({ ok: { ok: true } }))
    act(() => card('Hero').click())
    expect(element.querySelector('.review .ask')).toBeNull()
    // one that fails stays a draft
    act(() => button('Ask for changes').click())
    act(() => {
      const ta = element.querySelector<HTMLTextAreaElement>('.review .ask textarea')!
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(ta, 'cooler')
      ta.dispatchEvent(new Event('input', { bubbles: true }))
    })
    act$.mockImplementationOnce(() => new Promise(r => (landed = r)))
    act(() => button('Send to').click())
    act(() => card('Sky').click())
    await act(async () => landed({ error: 'Nahida is gone' }))
    act(() => card('Hero').click())
    expect(element.querySelector<HTMLTextAreaElement>('.review .ask textarea')?.value).toBe('cooler')
    // with why it didn't go
    expect(element.querySelector('.review .ask .stale')?.textContent).toBe('Nahida is gone')
    // while one goes, the words stay as sent
    act$.mockImplementationOnce(() => new Promise(r => (landed = r)))
    act(() => button('Send to').click())
    expect(element.querySelector<HTMLTextAreaElement>('.review .ask textarea')!.readOnly).toBe(true)
    // and it can't be put away until it settles
    expect(button('Cancel').disabled).toBe(true)
    act(() => void element.querySelector('.review .ask textarea')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
    expect(element.querySelector('.review .ask')).not.toBeNull()
    await act(async () => landed({ error: 'Still gone' }))
    expect(element.querySelector('.review .ask .stale')?.textContent).toBe('Still gone')
    expect(element.querySelector<HTMLTextAreaElement>('.review .ask textarea')!.readOnly).toBe(false)
    // a version gone from the shelf takes its draft with it
    expect(drafts.current.has('hero1')).toBe(true)
    draw(view([files[1]]))
    expect(drafts.current.has('hero1')).toBe(false)
  })

  it('opens a sent note on its clip at its moment with its marks drawn, and lets the player work under them', () => {
    const point = (x: number) => ({ tool: 'point', pts: [[x, 40]], w: 320, h: 180 })
    const v = {
      ...view([item({ id: 'sea', slot: 'Sea', version: 1, kind: 'mp4', file: '/films/opening/.conduit-studio/shelf/sea.mp4', fps: 24 })]),
      notes: [
        {
          id: 'n1',
          text: '1 brighter, 2 out',
          to: 'a1',
          created: 1,
          status: 'sent',
          seenIn: 'the shelf',
          asset: { id: 'sea', slot: 'Sea', title: 'Sea', version: 1, kind: 'mp4', by: 'Nahida' },
          marks: [
            { n: 1, mark: point(40), t: 12.5 / 24 },
            { n: 2, mark: point(80), t: 12.5 / 24 },
            { n: 3, mark: point(200), t: 48.5 / 24 }
          ]
        }
      ]
    } as unknown as StudioView
    let time = 0
    const had = Object.getOwnPropertyDescriptor(HTMLVideoElement.prototype, 'readyState')
    Object.defineProperty(HTMLVideoElement.prototype, 'readyState', { configurable: true, get: () => 0 })
    try {
      draw(v, { seq: 1, id: 'sea', t: 12.5 / 24, note: 'n1' })
      const video = element.querySelector<HTMLVideoElement>('.review video')!
      Object.defineProperties(video, {
        duration: { get: () => 4 },
        videoWidth: { get: () => 320 },
        videoHeight: { get: () => 180 },
        paused: { get: () => true },
        pause: { value: () => undefined },
        currentTime: { get: () => time, set: (x: number) => ((time = x), video.dispatchEvent(new Event('seeked'))) }
      })
      act(() => void video.dispatchEvent(new Event('loadedmetadata')))
      act(() => void video.dispatchEvent(new Event('pause')))
      expect(Math.round(time * 24 - 0.5)).toBe(12)
      // the two marks of frame 12, faint and numbered; the controls stay reachable under them
      expect(element.querySelectorAll('.review .marks .shape.faint')).toHaveLength(2)
      expect([...element.querySelectorAll('.review .marks .mark-n text')].map(x => x.textContent)).toEqual(['1', '2'])
      expect(element.querySelector('.review .marks')?.classList.contains('looking')).toBe(true)
      // on to frame 48: its own mark
      act(() => void (video.currentTime = 48.5 / 24))
      expect([...element.querySelectorAll('.review .marks .mark-n text')].map(x => x.textContent)).toEqual(['3'])
    } finally {
      if (had) Object.defineProperty(HTMLVideoElement.prototype, 'readyState', had)
      else delete (HTMLVideoElement.prototype as unknown as Record<string, unknown>).readyState
    }
  })

  it('sends Go there on a note made on the shelf to its version at its moment, one mark or several', async () => {
    const { shelfJump } = (await import(/* @vite-ignore */ SHELF)) as { shelfJump: (ch: Record<string, unknown>) => unknown }
    const asset = { id: 'sea', slot: 'Sea', title: 'Sea', version: 1, kind: 'mp4', by: 'Nahida' }
    expect(shelfJump({ id: 'n1', seenIn: 'the shelf', asset, t: 0.52 })).toEqual({ id: 'sea', t: 0.52, note: 'n1' })
    expect(shelfJump({ id: 'n2', seenIn: 'the shelf', asset, marks: [{ n: 1 }, { n: 2, t: 1.5 }] })).toEqual({ id: 'sea', t: 1.5, note: 'n2' })
    expect(shelfJump({ id: 'n3', seenIn: 'the shelf', asset })).toEqual({ id: 'sea', note: 'n3' })
    // a change that uses a shelf version somewhere else goes where it was made
    expect(shelfJump({ id: 'c1', seenIn: 'the Cut', asset, cut: 'working' })).toBeNull()
  })

  it('opens a clip from a mark in the Room on that mark’s frame', () => {
    const v = view([item({ id: 'sea', slot: 'Sea', version: 1, kind: 'mp4', file: '/films/opening/.conduit-studio/shelf/sea.mp4', fps: 24 })])
    let time = 0
    const watch = HTMLVideoElement.prototype as unknown as Record<string, unknown>
    const had = Object.getOwnPropertyDescriptor(HTMLVideoElement.prototype, 'readyState')
    Object.defineProperty(HTMLVideoElement.prototype, 'readyState', { configurable: true, get: () => 0 })
    try {
      draw(v, { seq: 1, id: 'sea', t: 30.5 / 24 })
      const video = element.querySelector<HTMLVideoElement>('.review video')!
      Object.defineProperties(video, {
        duration: { get: () => 4 },
        paused: { get: () => true },
        pause: { value: () => undefined },
        currentTime: { get: () => time, set: (x: number) => ((time = x), video.dispatchEvent(new Event('seeked'))) }
      })
      // it waits for the clip to be able to seek
      expect(time).toBe(0)
      act(() => void video.dispatchEvent(new Event('loadedmetadata')))
      expect(Math.round(time * 24 - 0.5)).toBe(30)
    } finally {
      if (had) Object.defineProperty(HTMLVideoElement.prototype, 'readyState', had)
      else delete watch.readyState
    }
  })

  it('parks a clip paused while playing on the frame on screen, so the number and the picture agree', () => {
    let presented: ((now: number, meta: { mediaTime: number }) => void) | null = null
    const proto = HTMLVideoElement.prototype as unknown as { requestVideoFrameCallback?: unknown; cancelVideoFrameCallback?: unknown }
    proto.requestVideoFrameCallback = (cb: typeof presented) => ((presented = cb), 1)
    proto.cancelVideoFrameCallback = () => undefined
    try {
      draw(view([item({ id: 'sea', slot: 'Sea', version: 1, kind: 'mp4', file: '/films/opening/.conduit-studio/shelf/sea.mp4', fps: 24 })]))
      act(() => (element.querySelector('.shelf-card') as HTMLButtonElement).click())
      const video = element.querySelector<HTMLVideoElement>('.review video')!
      let time = 0
      let playing = true
      Object.defineProperties(video, {
        duration: { get: () => 4 },
        paused: { get: () => !playing },
        pause: { value: () => (playing = false) },
        currentTime: { get: () => time, set: (x: number) => ((time = x), video.dispatchEvent(new Event('seeked'))) }
      })
      act(() => void video.dispatchEvent(new Event('play')))
      // frame 21 is on screen, but the player's time stops short of it
      act(() => presented!(0, { mediaTime: 0.875 }))
      time = 20.59 / 24
      playing = false
      act(() => void video.dispatchEvent(new Event('pause')))
      expect(time).toBeCloseTo(21.5 / 24)
      expect(element.querySelector<HTMLInputElement>('.frame-bar input')!.value).toBe('21')
      // a move to a frame while it plays (here a step) goes where it was sent, never back to the frame that showed
      playing = true
      act(() => void video.dispatchEvent(new Event('play')))
      act(() => presented!(0, { mediaTime: 30 / 24 }))
      time = 30.6 / 24
      act(() => element.querySelector<HTMLButtonElement>('.frame-bar [aria-label="Forward one frame"]')!.click())
      act(() => void video.dispatchEvent(new Event('pause')))
      expect(time).toBeCloseTo(31.5 / 24)
    } finally {
      delete proto.requestVideoFrameCallback
      delete proto.cancelVideoFrameCallback
    }
  })

  it('says a clip’s frame numbers wait for its frame rate', () => {
    draw(view([item({ id: 'sea', slot: 'Sea', version: 1, kind: 'mp4', file: '/films/opening/.conduit-studio/shelf/sea.mp4' })]))
    act(() => (element.querySelector('.shelf-card') as HTMLButtonElement).click())
    expect(element.querySelector('.frame-bar')?.textContent).toContain('Frame numbers show once Studio has read the clip’s frame rate.')
  })

  it('links the shots that use a version when the shelf is on Windows', () => {
    const win = shelf.map(e => ({ ...e, file: `C:\\films\\opening\\.conduit-studio\\shelf\\${e.id}.png` }))
    draw(view(win))
    act(() => (element.querySelectorAll('.shelf-card')[1] as HTMLButtonElement).click())
    act(() => button('v2', element.querySelector('.versions')!).click())
    expect(element.querySelector('.used')?.textContent).toContain('3')
  })
})
