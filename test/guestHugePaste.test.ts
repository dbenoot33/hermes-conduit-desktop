// @vitest-environment happy-dom
/**
 * hermes-conduit#5388: text a guest's message can't hold never fills the guest chat's box. It goes
 * as a text file through the guest's own uploads where the owner takes files, and is left out with
 * a notice elsewhere. The iPhone's GuestAccessTests+HugePaste runs the same cases.
 */
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { beforeEach, describe, expect, it } from 'vitest'
import { settle } from './hookHarness'

const sends: unknown[][] = []
const stages: unknown[][] = []
const UPLOAD = '20261225-' + 'a'.repeat(32)
let stageAnswer: (name: string, size: number) => Promise<unknown>

;(window as unknown as { conduit: unknown }).conduit = {
  guest: {
    onTurn: () => () => undefined,
    onOwners: () => () => undefined,
    owners: async () => [],
    turns: async () => [],
    page: async () => ({ ok: true, value: { messages: [], more: false } }),
    send: async (...args: unknown[]) => { sends.push(args); return { ok: true, value: { turn: 't1', chat: 'c_1' } } },
    stage: (...args: unknown[]) => { stages.push(args); return stageAnswer(args[1] as string, atob(args[3] as string).length) },
    unstage: async () => undefined,
    onSendProgress: () => () => undefined,
    avatar: async () => null,
  },
}

/** The first file is UPLOAD; each after it has an id of its own, as the main process gives them. */
const uploadId = () => (stages.length > 1 ? UPLOAD.slice(0, -2) + String(stages.length).padStart(2, '0') : UPLOAD)

beforeEach(async () => {
  // The box's words are this window's: a test starts as a new one.
  const path = '../src/renderer/src/state/guestUnsent.ts'
  const words = await import(/* @vite-ignore */ path) as typeof import('../src/renderer/src/state/guestUnsent')
  words.keepWordsOnlyFor([])
  sends.length = 0
  stages.length = 0
  stageAnswer = async (name, size) => ({ ok: true, value: { upload: uploadId(), name, size, mime: 'text/plain', kind: 'file' } })
})

const LEFT_OUT = "This text is too long for the message box and can't be attached as a file right now, so it wasn't added."
const line = '{"symbol":"größe 漢 👩‍👩‍👧","offset":4096},'
const REPORT = line.repeat(Math.ceil(790_608 / line.length))

async function mount(features: string[]) {
  const path = '../src/renderer/src/components/guest/GuestChat.tsx'
  const { GuestChat } = await import(/* @vite-ignore */ path) as { GuestChat: never }
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  const owner = { inbox: 'i_eric', ownerName: 'Eric', guestName: 'Mei', guestId: 'g_mei', bots: [{ id: 'furina', name: 'Furina' }], joined: true, features, notify: true }
  await act(async () => root.render(createElement(GuestChat, { owner, bot: { id: 'furina', name: 'Furina' }, chat: 'c_1', shared: false } as never)))
  await settle()
  const box = () => host.querySelector('textarea')!
  const type = async (value: string, from = value.length, to = from) => {
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(box(), value)
      box().dispatchEvent(new Event('input', { bubbles: true }))
    })
    box().setSelectionRange(from, to)
  }
  /** Fires a paste or drop holding `text`; whether the chat took it from the browser. */
  const bring = (kind: 'paste' | 'drop', text: string) => {
    const event = new Event(kind, { bubbles: true, cancelable: true })
    const data = { files: [], getData: (type: string) => (type === 'text/plain' ? text : '') }
    Object.assign(event, kind === 'paste' ? { clipboardData: data } : { dataTransfer: data })
    act(() => { box().dispatchEvent(event) })
    return event.defaultPrevented
  }
  return {
    host, box, type, bring,
    chips: () => [...host.querySelectorAll('.guest-staged-file')].map((chip) => chip.querySelector('.guest-file-name')?.textContent),
    notice: () => host.querySelector('[role="alert"]')?.textContent ?? null,
    enter: () => act(() => { box().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })) }),
    unmount: () => act(() => root.unmount()),
  }
}

const staged = (args: unknown[]) => new TextDecoder().decode(Uint8Array.from(atob(args[3] as string), (c) => c.charCodeAt(0)))

describe("a guest's huge paste", () => {
  it('goes as a text file with every character of it, and with the words typed', async () => {
    const c = await mount(['files'])
    await c.type('Why?')
    expect(c.bring('paste', REPORT)).toBe(true)
    await settle()
    expect(c.box().value).toBe('Why?')
    expect(c.chips()).toEqual(['Pasted text'])
    expect(c.notice()).toBeNull()
    expect(stages).toHaveLength(1)
    expect(stages[0].slice(0, 3)).toEqual(['i_eric', expect.stringMatching(/^pasted_content_.*\.txt$/), 'text/plain'])
    expect(staged(stages[0]) === REPORT).toBe(true)
    c.enter()
    await settle()
    expect(sends).toHaveLength(1)
    expect(sends[0][3]).toBe('Why?')
    expect(sends[0][5]).toEqual([UPLOAD])
    c.unmount()
  })

  it("is left out with a notice where the owner takes no files, the words and selection as they were", async () => {
    const c = await mount(['push'])
    await c.type('Why does this fail?', 4, 8)
    expect(c.bring('paste', REPORT)).toBe(true)
    await settle()
    expect(c.box().value).toBe('Why does this fail?')
    expect([c.box().selectionStart, c.box().selectionEnd]).toEqual([4, 8])
    expect(c.notice()).toBe(LEFT_OUT)
    expect(stages).toHaveLength(0)
    c.unmount()
  })

  it('leaves what a message can hold to the box', async () => {
    const c = await mount(['files'])
    await c.type('Why? ')
    for (const text of ['see the log', 'a'.repeat(3000), 'a'.repeat(31_995)]) expect(c.bring('paste', text)).toBe(false)
    // One more than a message holds, with what is there already.
    expect(c.bring('paste', 'a'.repeat(31_996))).toBe(true)
    await settle()
    expect(stages).toHaveLength(1)
    c.unmount()
  })

  it('measures as the owner does: an emoji counts once', async () => {
    const c = await mount([])
    expect(c.bring('paste', '😀'.repeat(32_000))).toBe(false)
    expect(c.bring('paste', '😀'.repeat(32_001))).toBe(true)
    await c.type('😀'.repeat(20_000))
    expect(c.bring('paste', '😀'.repeat(12_001))).toBe(true)
    c.box().setSelectionRange(0, 2)
    expect(c.bring('paste', '😀'.repeat(12_001))).toBe(false)
    c.unmount()
  })

  it('brings the notice into view each time, the same one too', async () => {
    const c = await mount([])
    let seen = 0
    const real = HTMLElement.prototype.scrollIntoView
    HTMLElement.prototype.scrollIntoView = () => { seen += 1 }
    try {
      c.bring('paste', REPORT)
      await settle()
      expect(seen).toBe(1)
      c.bring('paste', REPORT)
      await settle()
      expect(seen).toBe(2)
    } finally {
      HTMLElement.prototype.scrollIntoView = real
    }
    c.unmount()
  })

  it('makes a fast Send wait for the file, then sends both', async () => {
    let release: (() => void) | null = null
    stageAnswer = (name, size) => new Promise((resolve) => { release = () => resolve({ ok: true, value: { upload: UPLOAD, name, size, mime: 'text/plain', kind: 'file' } }) })
    const c = await mount(['files'])
    await c.type('Why?')
    c.bring('paste', REPORT)
    c.enter()
    await settle()
    expect(sends).toHaveLength(0)
    expect(c.box().value).toBe('Why?')
    await act(async () => release!())
    await settle()
    c.enter()
    await settle()
    expect(sends).toHaveLength(1)
    expect(sends[0][5]).toEqual([UPLOAD])
    c.unmount()
  })

  it('replaces the selection only once the file is kept', async () => {
    const c = await mount(['files'])
    await c.type('Why does this fail?', 4, 9)
    stageAnswer = async () => ({ ok: false, code: 'unavailable' })
    c.bring('paste', REPORT)
    await settle()
    expect(c.box().value).toBe('Why does this fail?')
    expect(c.chips()).toEqual([])
    expect(c.notice()).toContain('Eric')
    stageAnswer = async (name, size) => ({ ok: true, value: { upload: UPLOAD, name, size, mime: 'text/plain', kind: 'file' } })
    c.box().setSelectionRange(4, 9)
    c.bring('paste', REPORT)
    await settle()
    expect(c.box().value).toBe('Why this fail?')
    expect(c.notice()).toBeNull()
    c.unmount()
  })

  it("keeps a guest's file limits", async () => {
    const c = await mount(['files'])
    c.bring('paste', 'x'.repeat(16 * 1024 * 1024 + 1))
    await settle()
    expect(c.notice()).toBe('This file is over 16 MB.')
    expect(stages).toHaveLength(0)
    for (let i = 0; i < 10; i++) {
      c.bring('paste', 'x'.repeat(40_000))
      await settle()
    }
    c.bring('paste', 'x'.repeat(40_000))
    await settle()
    expect(stages).toHaveLength(10)
    expect(c.notice()).toContain('10 files')
    c.unmount()
  })

  it("takes a huge drop as a paste, but not the box's own words dragged within it", async () => {
    const c = await mount(['files'])
    await c.type('Why?')
    expect(c.bring('drop', 'dragged '.repeat(500))).toBe(false)
    expect(c.bring('drop', REPORT)).toBe(true)
    await settle()
    expect(c.box().value).toBe('Why?')
    expect(stages).toHaveLength(1)

    await c.type('b'.repeat(31_000))
    act(() => { c.box().dispatchEvent(new Event('dragstart', { bubbles: true })) })
    expect(c.bring('drop', 'b'.repeat(20_000))).toBe(false)
    act(() => { c.box().dispatchEvent(new Event('dragend', { bubbles: true })) })
    expect(c.bring('drop', 'b'.repeat(20_000))).toBe(true)
    await settle()
    expect(stages).toHaveLength(2)
    c.unmount()
  })
})
