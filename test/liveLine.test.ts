// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { readFileSync } from 'node:fs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as folds from '../src/renderer/src/state/foldChoices'
import { liveLine, readLiveActivity, setLiveActivity, stepKind } from '../src/renderer/src/state/liveLine'
import { DEFAULT_DISPLAY } from '../src/renderer/src/state/display'

// Settings > Chat > While it works, One line (issue 1160): a running run as one row that changes in place.

const transcriptPath = '../src/renderer/src/components/Transcript.tsx'
const settingPath = '../src/renderer/src/components/LiveActivitySetting.tsx'
type Module = { StepRun: Parameters<typeof createElement>[0]; Transcript: Parameters<typeof createElement>[0]; revealMessage: (container: HTMLElement | null, key: string | undefined) => void }
let mod: Module

beforeEach(async () => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  ;(window as unknown as { conduit: unknown }).conduit = new Proxy({ platform: 'linux' } as Record<string, unknown>, {
    get: (target, key: string) => (key in target ? target[key] : () => () => {})
  })
  Element.prototype.scrollIntoView ??= () => {}
  mod ??= (await import(/* @vite-ignore */ transcriptPath)) as Module
  folds.forgetFolds()
  localStorage.clear()
})

let root: Root | null = null
let container: HTMLDivElement
afterEach(() => {
  act(() => root?.unmount())
  root = null
  container?.remove()
  vi.useRealTimers()
})

function mount(element: unknown) {
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  act(() => root!.render(element as never))
}

const summaries = { summary: () => null, lookingBack: () => false, explain: () => undefined }
const chat = folds.foldChatKey('default', 'chat-a')
const read = { kind: 'tool', key: 't-1', toolId: 'call_read_000001', name: 'read_file', status: 'done', at: 1_000, durationS: 0.2 }
const run = { kind: 'tool', key: 't-2', toolId: 'call_term_000002', name: 'terminal', status: 'running', at: 3_000, context: 'npm test' }
const items = [read, run]

function drawRun(props: Record<string, unknown> = {}, rowItems: unknown[] = items) {
  mount(
    createElement(
      folds.FoldChat.Provider,
      { value: chat },
      createElement(mod.StepRun as never, {
        row: { type: 'steps', id: 't-1', items: rowItems, trailing: true },
        live: true,
        expandTools: false,
        summaries,
        children: createElement('span', { className: 'step-card' }),
        ...props
      } as never)
    )
  )
}
const click = (el: Element | null) => act(() => (el as HTMLElement).click())

describe('the setting', () => {
  it('is Cards until One line is chosen, kept on this computer', () => {
    expect(readLiveActivity()).toBe('cards')
    setLiveActivity('line')
    expect(localStorage.getItem('conduit.liveActivity')).toBe('line')
    expect(readLiveActivity()).toBe('line')
    setLiveActivity('cards')
    expect(localStorage.getItem('conduit.liveActivity')).toBeNull()
    expect(readLiveActivity()).toBe('cards')
  })

  it('draws as two choices, greyed while Open tool cards is Always', async () => {
    const { LiveActivitySetting } = (await import(/* @vite-ignore */ settingPath)) as { LiveActivitySetting: Parameters<typeof createElement>[0] }
    mount(createElement(LiveActivitySetting as never, { cardsStayOpen: false } as never))
    const radios = () => [...container.querySelectorAll<HTMLButtonElement>('[role=radio]')]
    expect(radios().map(r => [r.textContent, r.getAttribute('aria-checked')])).toEqual([['Cards', 'true'], ['One line', 'false']])
    click(radios()[1]!)
    expect(readLiveActivity()).toBe('line')
    expect(radios().map(r => r.getAttribute('aria-checked'))).toEqual(['false', 'true'])
    act(() => root!.render(createElement(LiveActivitySetting as never, { cardsStayOpen: true } as never)))
    expect(radios().every(r => r.disabled)).toBe(true)
  })

  it('is there while the profile config can\'t load', async () => {
    const { ConfigPage } = (await import(/* @vite-ignore */ '../src/renderer/src/components/ConfigPage.tsx' as string)) as { ConfigPage: Parameters<typeof createElement>[0] }
    const { gateway } = (await import(/* @vite-ignore */ '../src/renderer/src/gateway' as string)) as { gateway: { http: () => Promise<unknown> } }
    const http = vi.spyOn(gateway, 'http').mockRejectedValue(new Error('offline'))
    const after = vi.fn((_config: unknown) => createElement('i', { className: 'mine' }))
    mount(createElement(ConfigPage as never, { title: 'Chat', subtitle: '', sections: () => [], after, bots: [], profile: 'default', onBack: () => {} } as never))
    await act(async () => {})
    expect(container.querySelector('.error-text')!.textContent).toContain('offline')
    expect(container.querySelector('.mine')).not.toBeNull()
    expect(after).toHaveBeenLastCalledWith(null)
    http.mockRestore()
  })
})

describe('what the row says', () => {
  it('names the newest step by the title the status line uses, with its detail, the count and the kind', () => {
    const line = liveLine(items as never)!
    expect(line).toMatchObject({ kind: 'command', label: 'Running a command', detail: 'npm test', count: 2, notRun: false })
    expect(liveLine([{ kind: 'thinking', key: 'k', text: 'Hm', streaming: true, at: 1 }] as never)).toMatchObject({ kind: 'thinking', label: 'Thinking…', count: 1 })
    expect(liveLine([{ ...run, status: 'done' }] as never)!.label).toBe('Working…')
    expect(liveLine([{ ...run, notRun: true }] as never)!.notRun).toBe(true)
    expect(liveLine([{ ...run, key: 'refused', notRun: true }, run] as never)!.notRun, 'a later step went fine').toBe(false)
    expect(liveLine([] as never)).toBeNull()
    expect(['read_file', 'patch', 'web_search', 'browser_navigate', 'delegate_task', 'nope'].map(name => stepKind({ ...run, name } as never))).toEqual(['read', 'edit', 'search', 'web', 'agent', 'other'])
  })
})

describe('a running run drawn as one line', () => {
  it('stays the cards with the default', () => {
    drawRun()
    expect(container.querySelector('.live-line')).toBeNull()
    expect(container.querySelector('.step-card')).not.toBeNull()
  })

  it('is one row with the newest step, Step N and a ticking time, and no cards', () => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] })
    vi.setSystemTime(1_000 + 9_000)
    drawRun({ oneLine: true })
    const row = container.querySelector('.live-line')!
    expect(row.querySelector('.live-line-label')!.textContent).toContain('Running a command')
    expect(row.querySelector('.live-line-label')!.textContent).toContain('npm test')
    expect(row.querySelector('.live-line-count')!.textContent).toBe('Step 2 · 9s')
    expect(row.querySelector('[role=timer]')!.getAttribute('aria-live')).toBe('off')
    expect(container.querySelector('.step-card')).toBeNull()
    act(() => void vi.advanceTimersByTime(3_000))
    expect(row.querySelector('.live-line-count')!.textContent).toBe('Step 2 · 12s')
  })

  it('opens today\'s cards on a click, and keeps them open', () => {
    drawRun({ oneLine: true, openWhileRunning: false })
    expect(container.querySelector('.live-line')).not.toBeNull()
    expect(container.querySelector('.step-card')).toBeNull()
    click(container.querySelector('.step-run-head'))
    expect(container.querySelector('.live-line')).toBeNull()
    expect(container.querySelector('.step-run.open .step-card')).not.toBeNull()
    expect(container.querySelector('.step-run-title')!.textContent).toMatch(/^2 steps/)
  })

  it('settles into the closed "N steps" row when the turn ends', () => {
    drawRun({ oneLine: true })
    expect(container.querySelector('.live-line')).not.toBeNull()
    act(() => root!.render(createElement(folds.FoldChat.Provider, { value: chat }, createElement(mod.StepRun as never, { row: { type: 'steps', id: 't-1', items: items.map(i => ({ ...i, status: 'done', durationS: 1 })), trailing: true }, live: false, expandTools: false, summaries, oneLine: true, children: createElement('span', { className: 'step-card' }) } as never))))
    expect(container.querySelector('.live-line')).toBeNull()
    expect(container.querySelector('.step-run')!.classList.contains('open')).toBe(false)
    expect(container.querySelector('.step-run-title')!.textContent).toMatch(/^2 steps/)
  })

  it('shows a step that was refused on this computer in the row', () => {
    drawRun({ oneLine: true }, [{ ...run, notRun: true }])
    expect(container.querySelector('.live-line.failed .live-line-failed')!.textContent).toContain('Not run on this computer')
  })
})

describe('a card that needs the reader is never hidden (issue 1160)', () => {
  const approval = { id: 'r1', method: 'approval', sessionId: 's1', params: { command: 'npm install', description: 'Install packages' }, receivedAt: 0 }
  const state = { items: [{ kind: 'user', key: 'u1', text: 'Fix the build', at: 500 }, read, run], running: true, turnFrom: 1, turnAt: 500 }
  const drawTranscript = (requests: unknown[], display = DEFAULT_DISPLAY) =>
    mount(createElement(mod.Transcript as never, { state, loading: false, error: null, chatId: 'c-line', requests, display } as never))

  it('turns the row amber, leaves the approval card in the chat, and goes to it on a click', () => {
    setLiveActivity('line')
    drawTranscript([approval])
    const row = container.querySelector('.live-line.waiting')!
    expect(row.textContent).toContain('Needs approval')
    const card = container.querySelector('.ask')!
    expect(card.textContent).toContain('npm install')
    expect([...card.querySelectorAll('button')].length).toBeGreaterThan(0)
    const scrolled = vi.spyOn(card, 'scrollIntoView')
    click(row.querySelector('.step-run-head'))
    expect(scrolled).toHaveBeenCalled()
    expect(document.activeElement).toBe(card.querySelector('.ask-title'))
    // The row stays a row: the card, not the run's cards, is what the click is for.
    expect(container.querySelector('.live-line.waiting')).not.toBeNull()
  })

  it('says a question waits when it is not an approval', () => {
    setLiveActivity('line')
    drawTranscript([{ ...approval, method: 'clarify', params: { question: 'Which one?', choices: ['a', 'b'] } }])
    expect(container.querySelector('.live-line.waiting')!.textContent).toContain('Waiting for your answer')
  })

  it('is plain cards with the default, with Always, and once nothing waits', () => {
    drawTranscript([approval])
    expect(container.querySelector('.live-line')).toBeNull()
    expect(container.querySelector('.ask')).not.toBeNull()
    act(() => setLiveActivity('line'))
    expect(container.querySelector('.live-line.waiting')).not.toBeNull()
    act(() => root!.render(createElement(mod.Transcript as never, { state, loading: false, error: null, chatId: 'c-line', requests: [approval], display: { ...DEFAULT_DISPLAY, expandTools: true } } as never)))
    expect(container.querySelector('.live-line')).toBeNull()
    act(() => root!.render(createElement(mod.Transcript as never, { state, loading: false, error: null, chatId: 'c-line', requests: [], display: DEFAULT_DISPLAY } as never)))
    expect(container.querySelector('.live-line:not(.waiting)')).not.toBeNull()
  })
})

describe('a lone step, which the cards never fold (issue 1160)', () => {
  const user = { kind: 'user', key: 'u1', text: 'Go', at: 500 }
  const state = { items: [user, run], running: true, turnFrom: 1, turnAt: 500 }
  const element = (s: unknown) => createElement(mod.Transcript as never, { state: s, loading: false, error: null, chatId: 'c-lone', requests: [], display: DEFAULT_DISPLAY } as never)

  it('is the line while it runs, and its card once the turn ends', () => {
    setLiveActivity('line')
    mount(element(state))
    expect(container.querySelector('.live-line')!.textContent).toContain('npm test')
    expect(container.querySelector('.tool-card, .lone-step')).toBeNull()
    expect(container.querySelector('.status-line')!.classList.contains('echoes')).toBe(true)
    act(() => root!.render(element({ ...state, running: false, items: [user, { ...run, status: 'done', durationS: 1 }] })))
    expect(container.querySelector('.live-line')).toBeNull()
    expect(container.querySelector('.lone-step')).not.toBeNull()
  })

  it('opens as its own card on a click, keeping focus, and stays open when a second step joins', () => {
    setLiveActivity('line')
    mount(element(state))
    const head = container.querySelector<HTMLButtonElement>('.live-line .step-run-head')!
    head.focus()
    click(head)
    expect(container.querySelector('.live-line')).toBeNull()
    expect(container.querySelector('.step-run')).toBeNull()
    expect(document.activeElement).toBe(container.querySelector('.lone-step'))
    act(() => root!.render(element({ ...state, items: [user, { ...run, status: 'done' }, { ...read, key: 't-3', toolId: 'call_read_000009', status: 'running' }] })))
    expect(container.querySelector('.live-line')).toBeNull()
    expect(container.querySelector('.step-run.open')).not.toBeNull()
  })

  it('stays a card with the default', () => {
    mount(element(state))
    expect(container.querySelector('.live-line')).toBeNull()
    expect(container.querySelector('.lone-step')).not.toBeNull()
  })
})

describe('the status line under the row', () => {
  const state = { items: [{ kind: 'user', key: 'u1', text: 'Go', at: 500 }, read, run], running: true, turnFrom: 1, turnAt: 500 }
  const css = readFileSync('src/renderer/src/styles/app.css', 'utf8')

  it('is marked as repeating the row, unless Hermes sent a status of its own, and the row hides it', () => {
    setLiveActivity('line')
    const draw = (status?: string) => {
      act(() => root?.unmount())
      container?.remove()
      mount(createElement(mod.Transcript as never, { state: { ...state, ...(status ? { status } : {}) }, loading: false, error: null, chatId: 'c-echo', display: DEFAULT_DISPLAY } as never))
      return container.querySelector('.status-line')!
    }
    expect(draw().classList.contains('echoes')).toBe(true)
    expect(draw('Compressing context…').classList.contains('echoes')).toBe(false)
    expect(css).toMatch(/\n\.status-line\.echoes \{\s*display: none;/)
    expect(css).not.toMatch(/\.live-line \+ \.status-line/)
  })
})

describe('Reduce Motion', () => {
  it('draws the label swap and the ring only where motion is welcome', () => {
    const css = readFileSync('src/renderer/src/styles/app.css', 'utf8')
    const start = css.indexOf('/* Settings > Chat > While it works, One line')
    const block = css.slice(start, css.indexOf('.lone-step {', start))
    const motion = block.indexOf('@media (prefers-reduced-motion: no-preference)')
    expect(motion).toBeGreaterThan(0)
    expect(block.slice(0, motion)).not.toMatch(/animation|transition/)
    expect(block.slice(motion)).toMatch(/\.live-line-label \{\s*animation/)
  })
})

describe('review fixes (issue 1160)', () => {
  const approval = { id: 'r1', method: 'approval', sessionId: 's1', params: { command: 'npm install', description: 'Install packages' }, receivedAt: 0 }
  const state = { items: [{ kind: 'user', key: 'u1', text: 'Fix the build', at: 500 }, read, run], running: true, turnFrom: 1, turnAt: 500 }
  const drawTranscript = (requests: unknown[], display = DEFAULT_DISPLAY, s: unknown = state) =>
    mount(createElement(mod.Transcript as never, { state: s, loading: false, error: null, chatId: 'c-fix', requests, display } as never))

  it('goes to the newest request card, not an older connection card', () => {
    setLiveActivity('line')
    drawTranscript([approval])
    const old = document.createElement('section')
    old.className = 'ask connection-card settled'
    container.querySelector('.transcript-inner')!.prepend(old)
    const oldScroll = vi.spyOn(old, 'scrollIntoView')
    const card = container.querySelector<HTMLElement>('[data-request]')!
    const scroll = vi.spyOn(card, 'scrollIntoView')
    click(container.querySelector('.live-line .step-run-head'))
    expect(oldScroll).not.toHaveBeenCalled()
    expect(scroll).toHaveBeenCalled()
  })

  it('a jump into a waiting row opens its cards and leaves focus alone', () => {
    const onAnswer = vi.fn()
    const field = document.createElement('input')
    document.body.append(field)
    field.focus()
    drawRun({ oneLine: true, waiting: 'approval', onAnswer })
    act(() => mod.revealMessage(container, 't-1'))
    expect(document.activeElement).toBe(field)
    field.remove()
    expect(onAnswer).not.toHaveBeenCalled()
    expect(container.querySelector('.live-line')).toBeNull()
    expect(container.querySelector('.step-card')).not.toBeNull()
    expect(folds.foldChoice(chat, folds.runFoldKeys('t-1', items as never))).toBeUndefined()
  })

  it('draws only the newest running section as the live line, and only it waits', () => {
    setLiveActivity('line')
    const split = {
      items: [{ kind: 'user', key: 'u1', text: 'Go', at: 500 }, { ...read, key: 'a1' }, { kind: 'assistant', key: 'q1', text: 'Which one?', at: 2_000, streaming: false }, { ...run, key: 'b1' }],
      running: true,
      turnFrom: 1,
      turnAt: 500
    }
    drawTranscript([approval], { ...DEFAULT_DISPLAY, foldNotes: true }, split)
    expect(container.querySelectorAll('.live-line')).toHaveLength(1)
    expect(container.querySelectorAll('.live-line.waiting')).toHaveLength(1)
    expect(container.querySelectorAll('.step-run')).toHaveLength(2)
    expect(container.querySelector('.step-run:not(.live-line) .time.elapsed, .step-run:not(.live-line) [role=timer]')).toBeNull()
  })

  it('marks the status line as repeating the row only while the row is drawn', () => {
    setLiveActivity('line')
    drawTranscript([approval])
    expect(container.querySelector('.status-line')!.classList.contains('echoes')).toBe(true)
    act(() => setLiveActivity('cards'))
    expect(container.querySelector('.status-line')!.classList.contains('echoes')).toBe(false)
    act(() => setLiveActivity('line'))
    drawTranscript([], DEFAULT_DISPLAY, { ...state, status: 'Compressing context…' })
    expect(container.querySelector('.status-line')!.classList.contains('echoes')).toBe(false)
  })

  it('keeps the status line hidden when an older settled run is drawn later', () => {
    setLiveActivity('line')
    drawTranscript([])
    const older = [{ kind: 'user', key: 'u0', text: 'Before', at: 100 }, { ...read, key: 'old-1', at: 110 }, { ...read, key: 'old-2', toolId: 'call_read_000003', at: 115 }, { kind: 'assistant', key: 'a0', text: 'Done', at: 120, streaming: false }]
    const longer = { ...state, items: [...older, ...state.items], turnFrom: older.length + 1 }
    act(() => root!.render(createElement(mod.Transcript as never, { state: longer, loading: false, error: null, chatId: 'c-fix', requests: [], display: DEFAULT_DISPLAY } as never)))
    expect(container.querySelectorAll('.step-run')).toHaveLength(2)
    expect(container.querySelectorAll('.live-line')).toHaveLength(1)
    expect(container.querySelector('.status-line')!.classList.contains('echoes')).toBe(true)
  })

  it('keeps keyboard focus on the run when the row opens its cards', () => {
    drawRun({ oneLine: true })
    const line = container.querySelector<HTMLButtonElement>('.live-line .step-run-head')!
    line.focus()
    click(line)
    expect(container.querySelector('.live-line')).toBeNull()
    expect(document.activeElement).toBe(container.querySelector('.step-run-head'))
  })

  it('shows no chevron while waiting and says where the click goes', () => {
    drawRun({ oneLine: true, waiting: 'approval', onAnswer: () => {} })
    const head = container.querySelector('.live-line .step-run-head')!
    expect(head.querySelector('.step-run-chevron')).toBeNull()
    expect(head.getAttribute('title')).toBe('Go to the request')
    act(() => root!.render(createElement(folds.FoldChat.Provider, { value: chat }, createElement(mod.StepRun as never, { row: { type: 'steps', id: 't-1', items, trailing: true }, live: true, expandTools: false, summaries, oneLine: true, children: null } as never))))
    expect(container.querySelector('.live-line .step-run-chevron')).not.toBeNull()
  })

  it('draws the running step’s bar: a command’s once it has run a while, a tool’s own progress at once', () => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] })
    const width = () => container.querySelector<HTMLElement>('.live-line .step-bar > span')?.style.width
    drawRun({ oneLine: true }, [{ ...run, at: Date.now(), limit: { seconds: 60 } }])
    expect(width()).toBeUndefined()
    act(() => void vi.advanceTimersByTime(6000))
    expect(width()).toBe('10%')
    expect(container.querySelector('.live-line-label')!.textContent).toMatch(/up to 1\s?m/)
    drawRun({ oneLine: true }, [{ ...run, at: Date.now(), progress: { fraction: 0.75, message: 'Picture 3 of 4' } }])
    expect(width()).toBe('75%')
    expect(container.querySelector('.live-line-detail')!.textContent).toContain('Picture 3 of 4')
    expect(container.querySelector('.live-line-label')!.textContent).toContain('75%')
  })

  it('starts no timer without a start time', () => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] })
    drawRun({ oneLine: true }, [{ ...run, at: undefined }])
    expect(container.querySelector('.live-line-count')!.textContent).toBe('Step 1')
    expect(vi.getTimerCount()).toBe(0)
  })
})
