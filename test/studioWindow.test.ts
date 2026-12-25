// @vitest-environment happy-dom
/**
 * The Studio window's leftovers from #1639's reviews (desktop#1640): the Activity
 * section says when it has nothing to show, and a second Copy press starts the
 * "Copied" window again instead of letting the first press's clock end it.
 */
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { StudioView } from '../src/shared/studio'
import { settle } from './hookHarness'

let root: Root
let element: HTMLElement
type SideProps = { v: StudioView; to?: string; onTo: () => void; onJump: () => void; onAgents: () => void }
type CopyProps = { code: string }
type ActivityProps = { log: { t: number; m: string }[]; onClose: () => void }
let Side: (p: SideProps) => null
let CopyBlock: (p: CopyProps) => null
let ActivitySheet: (p: ActivityProps) => null

const SIDE = '../src/renderer/src/studio/Side'
const STUDIO = '../src/renderer/src/studio/Studio'
const CUT = '../src/renderer/src/studio/Cut'

beforeEach(async () => {
  ;(window as unknown as { studio: unknown }).studio = {}
  localStorage.clear()
  element = document.createElement('div')
  document.body.append(element)
  root = createRoot(element)
  Side = ((await import(/* @vite-ignore */ SIDE)) as { Side: typeof Side }).Side
  CopyBlock = ((await import(/* @vite-ignore */ STUDIO)) as { CopyBlock: typeof CopyBlock }).CopyBlock
  ActivitySheet = ((await import(/* @vite-ignore */ STUDIO)) as { ActivitySheet: typeof ActivitySheet }).ActivitySheet
})

afterEach(() => {
  act(() => root.unmount())
  element.remove()
  vi.useRealTimers()
})

/** A production with nothing yet: no changes, no agents, no notes, no shelf, the log it is given. */
const view = (log: { t: number; m: string }[]): StudioView =>
  ({
    id: 'p1',
    title: 'Opening',
    folder: '/films/opening',
    sceneUrl: '',
    page: '',
    stageScene: null,
    scenes: {},
    plan: { scenes: [] },
    cuts: {},
    passes: [],
    notes: [],
    changes: [],
    shelf: [],
    sources: [],
    board: [],
    idea: '',
    pages: [],
    facts: [],
    agents: [],
    log,
    queue: [],
    rendering: null,
    files: '',
    problem: null
  }) as unknown as StudioView

const noop = () => {}
const drawSide = (v: StudioView) => act(() => root.render(createElement(Side, { v, to: undefined, onTo: noop, onJump: noop, onAgents: noop })))

describe('the Studio window, drawn', () => {
  it('gives a shelf version in the Room the face of the agent that put it there, by id, when two share a name', async () => {
    const LOOKS = '../src/renderer/src/studio/looks'
    const { LooksContext } = (await import(/* @vite-ignore */ LOOKS)) as { LooksContext: import('react').Context<Record<string, unknown>> }
    const now = Date.now()
    const agent = (id: string) => ({ id, name: 'Hermes', kind: 'hermes', state: 'idle', live: true, why: '' })
    const v = { ...view([]), agents: [agent('hermes-a'), agent('hermes-b')], shelf: [{ id: 'e1', slot: 'Sky', title: 'Sky', kind: 'png', file: 'sky.png', version: 1, by: 'Hermes', agent: 'hermes-b', created: now - 5_000, approved: false }] } as unknown as StudioView
    const looks = { 'hermes-a': { color: '#111111', avatar: null, face: 1 }, 'hermes-b': { color: '#222222', avatar: null, face: 2 } }
    act(() => root.render(createElement(LooksContext.Provider, { value: looks }, createElement(Side, { v, to: undefined, onTo: noop, onJump: noop, onAgents: noop }))))
    const face = element.querySelector('.feed .said .face') as HTMLElement
    expect(face.style.getPropertyValue('--face')).toBe('#222222')
    // a publisher no longer in the production goes by its name, as the shelf review does
    const gone = { ...v, agents: [agent('hermes-a')], shelf: [{ ...(v.shelf[0] as object), agent: 'hermes-gone' }] } as unknown as StudioView
    act(() => root.render(createElement(LooksContext.Provider, { value: looks }, createElement(Side, { v: gone, to: undefined, onTo: noop, onJump: noop, onAgents: noop }))))
    expect((element.querySelector('.feed .said .face') as HTMLElement).style.getPropertyValue('--face')).toBe('#111111')
    // a publisher still here with no look (a Claude Code agent) keeps its letter face, not a same-named bot’s picture
    const { letterColor } = (await import(/* @vite-ignore */ LOOKS)) as { letterColor: (n: string) => string }
    const lookless = { ...v, agents: [agent('hermes-a'), { ...agent('claude-x'), kind: 'claude-code' }], shelf: [{ ...(v.shelf[0] as object), agent: 'claude-x' }] } as unknown as StudioView
    act(() => root.render(createElement(LooksContext.Provider, { value: looks }, createElement(Side, { v: lookless, to: undefined, onTo: noop, onJump: noop, onAgents: noop }))))
    expect((element.querySelector('.feed .said .face') as HTMLElement).style.getPropertyValue('--face')).toBe(letterColor('Hermes'))
  })

  it('draws a clip on the shelf in the Room as Studio’s still of it, or the film icon for a film on the Hermes host', () => {
    const clip = { id: 'e1', slot: 'Sea', title: 'Sea', kind: 'mov', file: '/films/f/.conduit-studio/shelf/sea.mov', version: 1, by: 'Ana', created: Date.now() - 5_000, approved: false }
    const here = { ...view([]), folder: '/films/f', files: 'http://127.0.0.1:1/p/p1/file?k=key', shelf: [clip] } as unknown as StudioView
    drawSide(here)
    expect(element.querySelectorAll('.feed video')).toHaveLength(0)
    expect(element.querySelector('.feed img.clip-still')?.getAttribute('src')).toBe('http://127.0.0.1:1/p/p1/still/shelf/sea.mov?k=key')
    drawSide({ ...here, files: 'http://127.0.0.1:1/h/p1/file?k=key' } as StudioView)
    expect(element.querySelector('.feed img.clip-still')).toBeNull()
    expect(element.querySelector('.feed .clip-still.icon')).not.toBeNull()
  })

  it('keeps Activity out of the side panel: it opens from More, and says when it has nothing yet', () => {
    drawSide(view([{ t: Date.now(), m: 'Approved the Cut' }]))
    expect(element.textContent).not.toContain('Approved the Cut')
    act(() => root.render(createElement(ActivitySheet, { log: [], onClose: noop })))
    expect(element.textContent).toContain('No activity yet.')
  })

  it('lists every Activity line, newest first, under its day', () => {
    const now = Date.now()
    act(() => root.render(createElement(ActivitySheet, { log: [{ t: now, m: 'Approved the Cut' }, { t: now - 1000, m: 'B-1 sent: 1 change' }], onClose: noop })))
    expect([...element.querySelectorAll('.log li span')].map(x => x.textContent)).toEqual(['Approved the Cut', 'B-1 sent: 1 change'])
    expect(element.querySelectorAll('.log .day')).toHaveLength(1)
  })

  it('keeps an agent’s unfinished steps in the Room between its calls, and lists each note as a thread, by its last line', () => {
    localStorage.setItem('conduit.studio.sideTab', 'room')
    const now = Date.now()
    const v = {
      ...view([]),
      agents: [
        {
          id: 'a1',
          name: 'Ana',
          kind: 'mcp',
          // more than 8 s since its last call: idle, but mid-step
          state: 'idle',
          live: true,
          why: '',
          status: 'Rendering shot 7',
          since: now - 40_000,
          steps: [
            { text: 'Read the notes', state: 'done' },
            { text: 'Render shot 7', state: 'now', progress: 0.4 },
            { text: 'Check the join', state: 'next' }
          ]
        }
      ],
      notes: [{ id: 'N-1', where: 'film', film: true, text: 'Warmer overall', created: now - 30_000, status: 'done', to: 'a1', reply: 'Warmed the grade', closed: now - 10_000, thread: [{ by: 'a1', text: 'Warmed the grade', t: now - 10_000, done: true }] }],
      rendering: { id: 's07', progress: 0.5 },
      shelf: [{ id: 'e1', slot: 'Glow', title: 'Glow', kind: 'txt', file: 'glow.txt', version: 1, by: 'Ana', created: now - 20_000, approved: false }]
    } as unknown as StudioView
    drawSide(v)
    const steps = [...element.querySelectorAll('.steps li')].map(li => [li.className, li.textContent])
    expect(steps).toEqual([
      ['done', 'Read the notes'],
      ['now', 'Render shot 7'],
      ['next', 'Check the join']
    ])
    expect(element.querySelector('.steps [role="progressbar"]')?.getAttribute('aria-valuenow')).toBe('40')
    expect(element.textContent).toContain('2 of 3')
    // a closed thread is one line, its last line in the tooltip; a click opens it whole
    const folded = element.querySelector('.feed .thread.folded') as HTMLButtonElement
    expect(folded.textContent).toContain('Warmer overall')
    expect(folded.getAttribute('aria-expanded')).toBe('false')
    expect(folded.title).toBe('Ana: Warmed the grade')
    expect(element.querySelector('.feed .thread .answer')).toBeNull()
    act(() => folded.click())
    const said = [...element.querySelectorAll('.feed .said .text')].map(x => x.textContent)
    expect(said).toEqual(['Warmer overall', 'Warmed the grade'])
    // a thread sits where its last line was said: the answer came after the shelf item, so the thread is below it
    expect(element.querySelector('.feed')!.textContent!.indexOf('Glow')).toBeLessThan(element.querySelector('.feed')!.textContent!.indexOf('Warmer overall'))
    expect([...element.querySelectorAll('.thread .st.done')].map(x => x.textContent)).toEqual(['done', 'closed it'])
    expect(element.querySelector('.thread .answer textarea')?.getAttribute('placeholder')).toBe('Answer to open it again')
    // and folds again
    act(() => (element.querySelector('.thread .fold') as HTMLButtonElement).click())
    expect(element.querySelector('.feed .thread.folded')).not.toBeNull()
    localStorage.removeItem('conduit.studio.sideTab')
  })

  it('shows an idle agent’s last action with its time in the Room, never the line it set while it worked', () => {
    localStorage.setItem('conduit.studio.sideTab', 'room')
    const now = Date.now()
    const v = {
      ...view([]),
      agents: [{ id: 'n1', name: 'Nahida', kind: 'mcp', state: 'idle', live: true, why: '', status: 'Plaza rebuild looks good; next up is the shrine fight.', since: now - 3_600_000, did: { kind: 'publish', what: 'Shrine fight v3', at: now - 120_000 } }]
    } as unknown as StudioView
    act(() => root.render(createElement(Side, { v, to: 'n1', onTo: noop, onJump: noop, onAgents: noop })))
    const card = element.querySelector('.agent')!
    expect(card.textContent).not.toContain('Plaza rebuild')
    expect(card.querySelector('.status')?.textContent).toBe('Put Shrine fight v3 on the shelf · 2 min ago')
    localStorage.removeItem('conduit.studio.sideTab')
  })

  it('shows a Hermes bot’s chat for the film in the Room as Conduit’s own chat page, with no box of its own', async () => {
    localStorage.setItem('conduit.studio.sideTab', 'room')
    const asked: unknown[] = []
    ;(window as unknown as { studio: unknown }).studio = {
      act: async (_id: string, a: unknown) => (asked.push(a), { ok: { url: 'file:///app/index.html#chat=x' } })
    }
    const v = { ...view([]), agents: [{ id: 'n1', name: 'Nahida', kind: 'hermes', state: 'idle', live: true, why: '' }] } as unknown as StudioView
    act(() => root.render(createElement(Side, { v, to: 'n1', onTo: noop, onJump: noop, onAgents: noop })))
    expect(element.textContent).toContain('Opening Nahida’s chat for this film…')
    await act(async () => settle())
    expect(asked).toEqual([{ op: 'chat-open', agent: 'n1' }])
    expect(element.querySelector('webview.film-chat')?.getAttribute('src')).toBe('file:///app/index.html#chat=x')
    // the chat page has its own composer: the Room's whole-film box is gone
    expect(element.querySelector('.send.talk')).toBeNull()
    localStorage.removeItem('conduit.studio.sideTab')
  })

  it('shows the conversation with an agent Studio runs in the Room, and its box sends the person’s words to it', async () => {
    localStorage.setItem('conduit.studio.sideTab', 'room')
    const asked: unknown[] = []
    ;(window as unknown as { studio: unknown }).studio = { act: async (_id: string, a: unknown) => (asked.push(a), { ok: { ok: true } }) }
    const now = Date.now()
    const v = {
      ...view([]),
      agents: [{ id: 'c1', name: 'Codex', kind: 'codex', sessionId: 'studio-codex-1', state: 'working', status: 'Rendering shot 2', live: true, why: '' }],
      chats: {
        c1: [
          { by: 'you', text: 'Make the opening quieter', t: now - 30_000 },
          { by: 'agent', text: 'On it.\nLowering the music.', t: now - 20_000 },
          { by: 'studio', text: 'Sent B-1: 1 change', t: now - 10_000 }
        ]
      }
    } as unknown as StudioView
    act(() => root.render(createElement(Side, { v, to: 'c1', onTo: noop, onJump: noop, onAgents: noop })))
    const chat = element.querySelector('.agent-chat')!
    expect([...chat.querySelectorAll('.said .text')].map(x => x.textContent)).toEqual(['Make the opening quieter', 'On it.\nLowering the music.'])
    expect(chat.querySelector('.said.mine .who b')?.textContent).toBe('You')
    expect(chat.querySelector('.chat-line.said-by-studio')?.textContent).toBe('Sent B-1: 1 change')
    expect(chat.querySelector('.chat-line.working')?.textContent).toBe('Rendering shot 2')
    // no line inside the window takes the window's own class (it would draw the window's background behind it)
    expect(chat.querySelector('.studio')).toBeNull()
    // its own box, not the Room's whole-film note box
    expect(element.querySelectorAll('.send.talk')).toHaveLength(1)
    const box = chat.querySelector('textarea')!
    expect(box.getAttribute('placeholder')).toBe('Message Codex. Enter sends')
    await act(async () => {
      const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
      set.call(box, 'And warmer')
      box.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => {
      box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
      await settle()
    })
    expect(asked).toEqual([{ op: 'chat-say', agent: 'c1', text: 'And warmer' }])
    expect(box.value).toBe('')
    localStorage.removeItem('conduit.studio.sideTab')
  })

  it('keeps the shelf and whole-film threads of agents with no Room conversation under a bot’s film chat, and says when the chat can’t load', async () => {
    localStorage.setItem('conduit.studio.sideTab', 'room')
    ;(window as unknown as { studio: unknown }).studio = { act: async () => ({ ok: { url: 'file:///app/index.html#chat=x' } }) }
    const now = Date.now()
    const v = {
      ...view([]),
      agents: [
        { id: 'n1', name: 'Nahida', kind: 'hermes', state: 'idle', live: true, why: '', chat: 'film-1' },
        { id: 'c1', name: 'Claude', kind: 'mcp', state: 'idle', live: true, why: '' }
      ],
      notes: [{ id: 'N-1', where: 'film', film: true, text: 'Tighter pacing', created: now - 30_000, status: 'open', to: 'c1' }],
      shelf: [{ id: 'e1', slot: 'Glow', title: 'Glow', kind: 'txt', file: 'glow.txt', version: 1, by: 'Claude', created: now - 20_000, approved: false }]
    } as unknown as StudioView
    act(() => root.render(createElement(Side, { v, to: 'n1', onTo: noop, onJump: noop, onAgents: noop })))
    await act(async () => settle())
    const also = element.querySelector('details.room-also')!
    expect(also.querySelector('summary')?.textContent).toBe('Also in this film · 2')
    expect(also.textContent).toContain('Glow')
    expect(also.textContent).toContain('Tighter pacing')
    // the page failing to load (Conduit left that dashboard) shows why, with Try again
    act(() => {
      element.querySelector('webview.film-chat')!.dispatchEvent(Object.assign(new Event('did-fail-load'), { errorCode: -102, isMainFrame: true }))
    })
    expect(element.querySelector('webview.film-chat')).toBeNull()
    expect(element.textContent).toContain('Nahida’s chat didn’t open.')
    expect(element.querySelector('.film-chat.waiting button')?.textContent).toBe('Try again')
    localStorage.removeItem('conduit.studio.sideTab')
  })

  it('lets the side panel take 300 px up to 60% of the window, at most 960 px', async () => {
    const { sideWidth } = (await import(/* @vite-ignore */ SIDE)) as { sideWidth: (w: number, win: number) => number }
    expect(sideWidth(200, 1440)).toBe(300)
    expect(sideWidth(500, 1440)).toBe(500)
    expect(sideWidth(1200, 1440)).toBe(864)
    expect(sideWidth(1500, 2560)).toBe(960)
    // a window too narrow for 60% to reach 300 still leaves the panel 300
    expect(sideWidth(400, 400)).toBe(300)
  })

  it('asks to answer the agent, not to open it again, under a suggestion still being decided', () => {
    // a suggestion is a thread under Your changes, with the notes pinned to a place
    localStorage.setItem('conduit.studio.sideTab', 'changes')
    const now = Date.now()
    const v = {
      ...view([]),
      agents: [{ id: 'a1', name: 'Ana', kind: 'mcp', state: 'idle', live: true, why: '' }],
      notes: [{ id: 'N-1', where: 'film', film: true, by: 'a1', to: 'a1', text: 'Shorter opening?', created: now - 5000, status: 'done', suggest: { state: 'open' } }]
    } as unknown as StudioView
    drawSide(v)
    // it doesn't fold: it waits for the person
    expect(element.querySelector('.thread.folded')).toBeNull()
    expect(element.querySelector('.thread .answer textarea')?.getAttribute('placeholder')).toBe('Answer Ana')
    // and the tab says something waits on the person
    expect(element.querySelector('.side-tabs .answer-dot')).not.toBeNull()
    localStorage.removeItem('conduit.studio.sideTab')
  })

  it('says what changed going from a batch’s before to its after, the way the person reads it', async () => {
    const { Differences } = (await import(/* @vite-ignore */ CUT)) as { Differences: (p: Record<string, unknown>) => null }
    const it2 = (id: string, out: number) => ({ id, hash: id, version: 1, in: 0, out, xfadeIn: 0 })
    // the before (shown) holds shot 2 for 60 frames; the after holds it for 30 and drops shot 3
    const before = { fps: 30, starts: [0, 30, 90], items: [it2('a', 30), it2('b', 60), it2('c', 30)] }
    const after = { fps: 30, starts: [0, 30], items: [it2('a', 30), it2('b', 30)] }
    const v = { scenes: {} } as unknown as StudioView
    const draw = (older: boolean) => act(() => root.render(createElement(Differences, { v, a: before, b: after, aName: 'Before B-1', bName: 'After B-1', older, onSeek: () => {} })))
    draw(true)
    expect(element.textContent).toContain('What changed from Before B-1 to After B-1')
    expect(element.textContent).toContain('Shot 2 is 1 s shorter')
    expect(element.textContent).toContain('Shot 3 is taken out')
    // two cuts with no order between them keep the plain comparison
    draw(false)
    expect(element.textContent).toContain('Shot 2 held 1 s longer')
  })

  it('starts the Copied window again on a second press, not on the first press’s clock', async () => {
    vi.useFakeTimers()
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: async () => {} }, configurable: true })
    act(() => root.render(createElement(CopyBlock, { code: 'x' })))
    const button = () => element.querySelector('button')!

    await act(async () => button().click())
    await settle()
    expect(button().textContent).toBe('Copied')

    // a second press 1 s in: without a restart, the first press's 1.5 s would end the label at 1.5 s
    act(() => vi.advanceTimersByTime(1000))
    await act(async () => button().click())
    await settle()
    act(() => vi.advanceTimersByTime(1000))
    expect(button().textContent).toBe('Copied')

    // 1.6 s after the second press the window has run out
    act(() => vi.advanceTimersByTime(600))
    expect(button().textContent).toBe('Copy')
  })
})

describe('the Cut’s Save video menu', () => {
  it('closes on Escape, but leaves Escape to a sheet opened over it', async () => {
    const { Cut } = (await import(/* @vite-ignore */ CUT)) as { Cut: (p: Record<string, unknown>) => null }
    ;(window as unknown as { studio: unknown }).studio = { act: async () => ({ ok: null }), showing: async () => true }
    const v = { ...view([]), cuts: { working: { key: 'w1', file: '/films/opening/.conduit-studio/cut-w1.mp4', frames: 48, starts: [0], items: [], missing: [], at: 1 } } } as unknown as StudioView
    act(() => root.render(createElement(Cut, { v, to: undefined, detail: false, onDetail: noop, focus: null, onStage: noop })))
    const save = () => [...element.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent?.startsWith('Save video'))!
    const open = () => element.querySelector('[role="menu"]') !== null
    const escape = () => act(() => void document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
    act(() => save().click())
    expect(open()).toBe(true)
    escape()
    expect(open()).toBe(false)
    // a note started on the Cut (n), then the menu
    const composing = () => element.querySelector('.compose') !== null
    act(() => void document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'n', bubbles: true })))
    expect(composing()).toBe(true)
    act(() => save().click())
    // a sheet (Agents, Activity) opened over the menu takes this Escape; the menu and the note stay under it
    const sheet = document.createElement('div')
    sheet.className = 'sheet-back'
    document.body.append(sheet)
    try {
      escape()
      expect(open()).toBe(true)
      expect(composing()).toBe(true)
    } finally {
      sheet.remove()
    }
    escape()
    expect(open()).toBe(false)
  })
})
