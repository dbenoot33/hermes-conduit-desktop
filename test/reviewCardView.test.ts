// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { settle } from './hookHarness'
import { boardFrom, type Board, type Card } from '../src/renderer/src/state/boards'
import type { CardChat } from '../src/renderer/src/state/cardActions'

const shownHttp = vi.fn()
vi.mock('../src/renderer/src/gateway', () => ({
  gateway: { http: vi.fn() },
  keptGateway: () => ({ http: vi.fn() }),
  shownHostHttp: (host: string) => (...args: unknown[]) => shownHttp(host, ...args)
}))

const { CardChatContext } = await import('../src/renderer/src/state/cardActions')
const { forgetReviewRound } = await import('../src/renderer/src/state/reviewCards')
// The component is TSX, which the tests' typecheck doesn't compile; loaded by path.
const boardViewPath = '../src/renderer/src/components/BoardView.tsx'
const { BoardView } = (await import(/* @vite-ignore */ boardViewPath)) as { BoardView: (props: { board: Board }) => null }

const ID = 'rv-0123456789abcdef'
const roundOf = (pages: Record<string, string>, marks: unknown = null, decisions: unknown[] = DECISIONS) => ({
  review: { id: ID, round: 1, rounds: 1, title: 'Recipe app home', decisions, pages, marks }
})
const DECISIONS = [
  {
    id: 'd1',
    title: 'Home layout',
    text: 'Pick a home',
    layout: 'side',
    options: [
      { id: 'A', label: 'Cards', kind: 'page', recommended: true },
      { id: 'B', label: 'List', kind: 'page' }
    ]
  },
  {
    id: 'd2',
    title: 'Save button colour',
    layout: 'before_after',
    options: [
      { id: 'A', label: 'Amber', kind: 'page' },
      { id: 'B', label: 'Green', kind: 'page' }
    ]
  }
]
const PAGES = { 'd1/A': '<p>Cards</p>', 'd1/B': '<p>List</p>', 'd2/A': '<p>Amber</p>', 'd2/B': '<p>Green</p>' }

const quickCard = (): Card =>
  ({
    type: 'review',
    title: 'Chart',
    review: {
      id: ID,
      round: 1,
      decisions: [
        {
          id: 'd1',
          title: 'Layout',
          options: [
            { id: 'A', label: 'Bars', kind: 'page', recommended: true },
            { id: 'B', label: 'Line', kind: 'page' },
            { id: 'C', label: 'Photo', kind: 'image', url: 'https://img.test/photo.png' }
          ]
        }
      ]
    }
  }) as Card

const multiCard = (): Card => ({ type: 'review', title: 'Recipe app home', review: { id: ID, round: 1, decisions: DECISIONS } } as Card)

const boardOf = (card: Card): Board => boardFrom('conduit_show', { ok: true, cards: [card], markdown: '## Fallback' }, undefined)!

function chat(over: Partial<CardChat> = {}): CardChat {
  const value: CardChat = {
    chat: 'https://a\u001Fdefault\u001Fs1',
    host: 'https://a',
    profile: 'default',
    sessionIds: ['s1', 's2', 's3', 's4'],
    canSend: true,
    taps: true,
    drops: true,
    states: true,
    written: true,
    send: vi.fn(async () => true),
    latest: () => ({ chat: value.chat, canSend: value.canSend }),
    ...over
  }
  return value
}

let root: Root | null = null
let host: HTMLDivElement
let pages = 0

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  shownHttp.mockReset()
  pages = 0
  ;(window as unknown as { conduit: unknown }).conduit = {
    platform: 'linux',
    pageUrl: vi.fn(async () => `conduit-page://p${++pages}/`)
  }
})

afterEach(() => {
  act(() => root?.unmount())
  root = null
  host?.remove()
  forgetReviewRound({ id: ID, round: 1, host: 'https://a', profile: 'default' })
})

async function draw(board: Board, context: CardChat | null): Promise<HTMLDivElement> {
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await act(async () => {
    root!.render(createElement(CardChatContext.Provider, { value: context }, createElement(BoardView, { board })))
  })
  for (let i = 0; i < 3; i++) await settle()
  return host
}

const buttons = (where: ParentNode, text: string) =>
  [...where.querySelectorAll('button')].filter(button => (button.textContent ?? '').trim().includes(text)) as HTMLButtonElement[]
const byLabel = (where: ParentNode, label: string) =>
  [...where.querySelectorAll('button')].find(button => button.getAttribute('aria-label') === label) as HTMLButtonElement | undefined
const typeInto = (field: HTMLInputElement | HTMLTextAreaElement, value: string) => {
  const prototype = field instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype
  Object.getOwnPropertyDescriptor(prototype, 'value')!.set!.call(field, value)
  field.dispatchEvent(new Event('input', { bubbles: true }))
}

describe('a review card in the chat', () => {
  it('draws a quick pick’s options, their pages and pictures, and sends the pick with its note', async () => {
    let sent: unknown = null
    const quickDecisions = [
      {
        id: 'd1',
        title: 'Layout',
        options: [
          { id: 'A', label: 'Bars', kind: 'page', recommended: true },
          { id: 'B', label: 'Line', kind: 'page' },
          { id: 'C', label: 'Photo', kind: 'image', url: 'https://img.test/photo.png' }
        ]
      }
    ]
    shownHttp.mockImplementation((_host: string, method: string) => {
      if (method === 'POST') {
        sent = { decisions: [{ decision: 'd1', mark: 'approve', option: 'B' }] }
        return Promise.resolve({ ok: true, id: 'tap1' })
      }
      return Promise.resolve(roundOf({ 'd1/A': '<p>Bars</p>', 'd1/B': '<p>Line</p>' }, sent, quickDecisions))
    })
    const context = chat()
    const view = await draw(boardOf(quickCard()), context)
    expect(view.textContent).not.toContain('Fallback')
    expect(view.textContent).toContain('Pick one')
    for (const words of ['A · Bars', 'B · Line', 'C · Photo', 'Recommended']) expect(view.textContent).toContain(words)
    expect(view.querySelector('img[src="https://img.test/photo.png"]')).not.toBeNull()
    // The pages are sandboxed frames on the page scheme, told Conduit's look.
    await vi.waitFor(() => expect(view.querySelectorAll('iframe.page-frame').length).toBe(2))
    const frames = [...view.querySelectorAll('iframe.page-frame')]
    for (const frame of frames) {
      expect(frame.getAttribute('src')).toMatch(/^conduit-page:\/\/p\d+\/\?scheme=\w+&inline=1$/)
      expect(frame.getAttribute('sandbox')).toBe('allow-scripts allow-popups allow-popups-to-escape-sandbox')
    }
    const pickB = byLabel(view, 'B · Line')!
    expect(pickB.getAttribute('aria-pressed')).toBe('false')
    act(() => pickB.click())
    expect(byLabel(view, 'B · Line')!.getAttribute('aria-pressed')).toBe('true')
    const note = view.querySelector('input.shown-review-note') as HTMLInputElement
    act(() => typeInto(note, '  Looks better  '))
    const send = buttons(view, 'Send')[0]!
    expect(send.getAttribute('aria-disabled')).toBeNull()
    send.focus()
    act(() => send.click())
    await vi.waitFor(() => expect(context.send).toHaveBeenCalledWith('Picked B · Line'))
    const post = shownHttp.mock.calls.find(call => call[1] === 'POST')!
    expect(post[2]).toBe('/api/plugins/conduit_push/boards/taps?profile=default')
    expect(post[3]).toEqual({
      card: quickCard(),
      action: 'review',
      review: {
        round: 1,
        marks: [{ decision: 'd1', mark: 'approve', option: 'B', note: 'Looks better' }],
        label: 'Picked'
      },
      sessions: ['s1', 's2', 's3', 's4']
    })
    // The host now has the marks: the card shows it sent, and the pick as the one sent.
    for (let i = 0; i < 3; i++) await settle()
    expect(view.textContent).toContain('Sent')
    // Said out loud, once.
    expect(view.querySelector('[role="status"]')!.textContent).toBe('Sent')
    expect(view.querySelector('input.shown-review-note')).toBeNull()
    expect(document.activeElement).not.toBe(document.body)
    expect(byLabel(view, 'B · Line')!.getAttribute('aria-pressed')).toBe('true')
  })

  it('says a pick that never reached Hermes, and keeps it', async () => {
    shownHttp.mockImplementation((_host: string, method: string) =>
      method === 'POST' ? Promise.reject(new Error('offline')) : Promise.resolve(roundOf({}, null, [{ id: 'd1', title: 'Layout', options: [{ id: 'B', label: 'Line', kind: 'page' }] }]))
    )
    const view = await draw(boardOf(quickCard()), chat({ chat: 'https://a\u001Fdefault\u001Foffline' }))
    expect(view.querySelector('[role="alert"]')).toBeNull()
    act(() => byLabel(view, 'B · Line')!.click())
    act(() => buttons(view, 'Send')[0]!.click())
    await vi.waitFor(() => expect(view.querySelector('[role="alert"]')?.textContent).toContain("The tap didn't reach Hermes."))
    expect(view.querySelector('[role="status"]')!.textContent).toBe('')
    expect(byLabel(view, 'B · Line')!.getAttribute('aria-pressed')).toBe('true')
  })

  it('asks again for a page that couldn’t be made', async () => {
    const pageUrl = vi.fn(async () => 'conduit-page://later/')
    pageUrl.mockRejectedValueOnce(new Error('busy'))
    ;(window as unknown as { conduit: { pageUrl: unknown } }).conduit.pageUrl = pageUrl
    shownHttp.mockResolvedValue(roundOf({ 'd1/A': '<p>Only here</p>' }, null, [{ id: 'd1', title: 'Layout', options: [{ id: 'A', label: 'Bars', kind: 'page' }] }]))
    const first = await draw(boardOf(quickCard()), chat())
    expect(first.querySelectorAll('iframe.page-frame').length).toBe(0)
    act(() => root!.unmount())
    host.remove()
    const second = await draw(boardOf(quickCard()), chat())
    await vi.waitFor(() => expect(second.querySelectorAll('iframe.page-frame').length).toBe(1))
  })

  it('shows a failed load and tries again when asked', async () => {
    shownHttp.mockRejectedValueOnce(new Error('offline')).mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(roundOf({ 'd1/A': '<p>Bars</p>', 'd1/B': '<p>Line</p>' }, null, [
      {
        id: 'd1',
        title: 'Layout',
        options: [
          { id: 'A', label: 'Bars', kind: 'page', recommended: true },
          { id: 'B', label: 'Line', kind: 'page' },
          { id: 'C', label: 'Photo', kind: 'image', url: 'https://img.test/photo.png' }
        ]
      }
    ]))
    const view = await draw(boardOf(quickCard()), chat())
    expect(view.textContent).toContain("The options couldn't be loaded.")
    expect(view.querySelectorAll('iframe.page-frame').length).toBe(0)
    // Quiet as the chat draws it, said when the user asked again; the keyboard stays on the card.
    expect(view.querySelector('[role="alert"]')).toBeNull()
    buttons(view, 'Try again')[0]!.focus()
    act(() => buttons(view, 'Try again')[0]!.click())
    await vi.waitFor(() => expect(view.querySelector('[role="alert"]')?.textContent).toBe("The options couldn't be loaded."))
    expect(document.activeElement).toBe(view.querySelector('.shown-review'))
    act(() => buttons(view, 'Try again')[0]!.click())
    await vi.waitFor(() => expect(view.querySelectorAll('iframe.page-frame').length).toBe(2))
    expect(view.textContent).not.toContain("The options couldn't be loaded.")
  })

  it('draws the decisions without a chat’s controls outside a chat', async () => {
    shownHttp.mockResolvedValue(roundOf(PAGES))
    const view = await draw(boardOf(multiCard()), null)
    expect(view.textContent).toContain('Home layout')
    expect(view.textContent).toContain('Save button colour')
    expect(buttons(view, 'Review')).toHaveLength(0)
    expect(view.textContent).toContain('A · B')
  })
})

describe('the review sheet', () => {
  it('marks each decision Approve, Change or Skip with notes, and sends them', async () => {
    let sent: unknown = null
    shownHttp.mockImplementation((_host: string, method: string) => {
      if (method === 'POST') {
        sent = {
          decisions: [
            { decision: 'd1', mark: 'approve', option: 'A', note: 'Keep the cards' },
            { decision: 'd2', mark: 'skip' }
          ],
          note: 'Warmer'
        }
        return Promise.resolve({ ok: true, id: 'tap1' })
      }
      return Promise.resolve(roundOf(PAGES, sent))
    })
    const context = chat()
    const view = await draw(boardOf(multiCard()), context)
    expect(buttons(view, 'Review')).toHaveLength(1)
    act(() => buttons(view, 'Review')[0]!.click())
    await settle()
    const sheet = document.querySelector('.shown-review-sheet') as HTMLElement
    expect(sheet).not.toBeNull()
    expect(sheet.getAttribute('role')).toBe('dialog')
    expect(sheet.getAttribute('aria-modal')).toBe('true')
    expect(sheet.getAttribute('aria-label')).toBe('Recipe app home')
    for (const words of ['Width', 'Appearance', 'Home layout', 'Save button colour', 'A · Cards', 'B · List', 'Recommended'])
      expect(sheet.textContent).toContain(words)
    for (let i = 0; i < 2; i++) await settle()
    // Each option's page draws at the chosen width and look: dark turns the app's light theme dark.
    await vi.waitFor(() => expect(sheet.querySelectorAll('iframe.page-frame').length).toBe(2))
    expect([...sheet.querySelectorAll('iframe.page-frame')].every(frame => frame.getAttribute('src')!.includes('scheme=light'))).toBe(true)
    const appearance = sheet.querySelectorAll('select')[1] as HTMLSelectElement
    act(() => {
      appearance.value = 'dark'
      appearance.dispatchEvent(new Event('change', { bubbles: true }))
    })
    await vi.waitFor(() =>
      expect([...sheet.querySelectorAll('iframe.page-frame')].every(frame => frame.getAttribute('src')!.includes('scheme=dark'))).toBe(true)
    )

    // Approve the recommended option, with its note; the sheet moves on to the next decision.
    const approve = sheet.querySelector('button[aria-label^="Approve"]') as HTMLButtonElement
    act(() => approve.click())
    await settle()
    // Back to the first decision to give it a note.
    act(() => buttons(sheet, 'Home layout').find(button => button.classList.contains('chip'))!.click())
    await settle()
    const markNote = sheet.querySelector('input.shown-review-note') as HTMLInputElement
    expect(markNote.getAttribute('aria-label')).toBe('Add a note (optional)')
    act(() => typeInto(markNote, 'Keep the cards'))
    // The second decision opens Before / After, and Skip leaves it marked.
    act(() => buttons(sheet, 'Save button colour').find(button => button.classList.contains('chip'))!.click())
    await settle()
    for (const words of ['Before', 'After', 'A · Amber']) expect(sheet.textContent).toContain(words)
    expect(buttons(sheet, 'Before')).toHaveLength(1)
    expect(buttons(sheet, 'After')).toHaveLength(1)
    act(() => buttons(sheet, 'Skip')[0]!.click())
    await settle()
    const roundNote = sheet.querySelector('textarea.shown-review-round-note') as HTMLTextAreaElement
    expect(roundNote.getAttribute('aria-label')).toBe('Note on this round (optional)')
    act(() => typeInto(roundNote, 'Warmer'))
    const send = sheet.querySelector('button.shown-review-send') as HTMLButtonElement
    expect(send.getAttribute('aria-disabled')).toBeNull()
    act(() => send.click())
    await vi.waitFor(() => expect(context.send).toHaveBeenCalledWith('Sent review · Recipe app home'))
    const post = shownHttp.mock.calls.find(call => call[1] === 'POST')!
    expect(post[3]).toEqual({
      card: multiCard(),
      action: 'review',
      review: {
        round: 1,
        marks: [
          { decision: 'd1', mark: 'approve', option: 'A', note: 'Keep the cards' },
          { decision: 'd2', mark: 'skip' }
        ],
        label: 'Sent review',
        note: 'Warmer'
      },
      sessions: ['s1', 's2', 's3', 's4']
    })
    await vi.waitFor(() => expect(document.querySelector('.shown-review-sheet')).toBeNull())
    for (let i = 0; i < 3; i++) await settle()
    expect(view.textContent).toContain('Sent')
    expect(view.querySelector('button[aria-haspopup="dialog"]')).not.toBeNull()
  })

  it('keeps what was marked when it closes, and Escape in a full-screen option closes only that', async () => {
    shownHttp.mockImplementation(() => Promise.resolve(roundOf(PAGES)))
    const escape = () => act(() => void window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })))
    // A chat of its own, so the first test's sent tap isn't this one's.
    const view = await draw(boardOf(multiCard()), chat({ chat: 'https://a\u001Fdefault\u001Fs9' }))
    const open = async () => {
      act(() => buttons(view, 'Review')[0]!.click())
      for (let i = 0; i < 3; i++) await settle()
      return document.querySelector('.shown-review-sheet') as HTMLElement
    }
    let sheet = await open()
    act(() => (sheet.querySelector('button[aria-label^="Change"]') as HTMLButtonElement).click())
    await settle()
    act(() => typeInto(sheet.querySelector('input.shown-review-note') as HTMLInputElement, 'Bigger type'))
    act(() => byLabel(sheet, 'Open full screen, A · Cards')!.click())
    await settle()
    expect(document.querySelectorAll('.page-full')).toHaveLength(1)
    escape()
    await settle()
    expect(document.querySelectorAll('.page-full')).toHaveLength(0)
    expect(document.querySelector('.shown-review-sheet')).not.toBeNull()
    escape()
    await settle()
    expect(document.querySelector('.shown-review-sheet')).toBeNull()
    sheet = await open()
    expect(sheet.querySelector('button.shown-review-mark-button.change')!.getAttribute('aria-pressed')).toBe('true')
    expect((sheet.querySelector('input.shown-review-note') as HTMLInputElement).value).toBe('Bigger type')
  })

  it('lets a sent round’s options still be looked at, without changing its marks', async () => {
    const marks = { decisions: [{ decision: 'd1', mark: 'skip' }, { decision: 'd2', mark: 'approve', option: 'A' }] }
    shownHttp.mockImplementation(() => Promise.resolve(roundOf(PAGES, marks)))
    const view = await draw(boardOf(multiCard()), chat({ chat: 'https://a\u001Fdefault\u001Fs10' }))
    act(() => buttons(view, 'Review')[0]!.click())
    for (let i = 0; i < 3; i++) await settle()
    const sheet = document.querySelector('.shown-review-sheet') as HTMLElement
    act(() => buttons(sheet, 'Save button colour').find(button => button.classList.contains('chip'))!.click())
    await settle()
    act(() => buttons(sheet, 'After')[0]!.click())
    await settle()
    expect(sheet.textContent).toContain('B · Green')
    expect(sheet.querySelector('.shown-review-mark-view')!.textContent).toContain('A')
    expect(sheet.querySelector('.shown-review-send')).toBeNull()
  })
})
