// @vitest-environment happy-dom
/**
 * The guest chat as a person meets it: a message refused by the owner goes back in the box,
 * and a reply sent from another window (or before a relaunch) shows in this one.
 */
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { describe, expect, it, vi } from 'vitest'
import { settle } from './hookHarness'

type Listener = (event: unknown) => void
const turnListeners: Listener[] = []
const sends: unknown[][] = []
let sendAnswer: unknown = { ok: false, code: 'busy' }

;(window as unknown as { conduit: unknown }).conduit = {
  guest: {
    onTurn: (listener: Listener) => { turnListeners.push(listener); return () => undefined },
    onOwners: () => () => undefined,
    owners: async () => [],
    turns: async () => [],
    page: async () => ({ ok: true, value: { messages: [], more: false } }),
    send: async (...args: unknown[]) => { sends.push(args); return sendAnswer },
    stop: async () => ({ ok: true, value: null }),
    answer: async () => ({ ok: true, value: null }),
    sync: async () => undefined,
  },
}

const owner = { inbox: 'i_eric', ownerName: 'Eric', guestName: 'Mei', guestId: 'g_mei', bots: [{ id: 'furina', name: 'Furina' }], joined: true }
const bot = { id: 'furina', name: 'Furina' }
const chatPath = '../src/renderer/src/components/guest/GuestChat.tsx'

async function mount(chat: string | null, onClosed?: () => void, shared = false) {
  const { GuestChat } = await import(/* @vite-ignore */ chatPath) as { GuestChat: never }
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  await act(async () => root.render(createElement(GuestChat, { owner, bot, chat, shared, onClosed } as never)))
  await settle()
  return { host, unmount: () => act(() => root.unmount()) }
}

function type(area: HTMLTextAreaElement, text: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
  setter.call(area, text)
  area.dispatchEvent(new Event('input', { bubbles: true }))
}

describe('guest chat', () => {
  it('serializes earlier reads and a shared refresh without losing older rows or their cursor', async () => {
    const answer = (ids: number[], more: boolean) => ({ ok: true as const, value: { more, messages: ids.map((id) => ({
      id, role: 'user', text: `row-${id}`, at: id, author: null, truncated: false,
    })) } })
    let finish!: (page: ReturnType<typeof answer>) => void
    const page = vi.spyOn(window.conduit.guest, 'page')
      .mockResolvedValueOnce(answer([3, 4], true))
      .mockImplementationOnce(() => new Promise((resolve) => { finish = resolve }))
      .mockResolvedValueOnce(answer([4, 5], true))
      .mockResolvedValueOnce(answer([8, 9], true))
      .mockResolvedValueOnce(answer([6, 7], true))
      .mockResolvedValueOnce(answer([10], true))
    const timer = vi.spyOn(globalThis, 'setInterval')
    const { host, unmount } = await mount('c_history', undefined, true)
    try {
      const button = host.querySelector<HTMLButtonElement>('button.link-button')!
      await act(async () => { button.click(); button.click() })
      expect(button.disabled).toBe(true)
      const tick = timer.mock.calls.find((call) => call[1] === 30_000)![0] as () => void
      await act(async () => { tick(); tick() })
      expect(page).toHaveBeenCalledTimes(2)
      expect(page.mock.calls[1][2]).toBe(3)
      await act(async () => finish(answer([1, 2, 3], false)))
      await settle()
      expect(page).toHaveBeenCalledTimes(3)
      expect(host.textContent?.match(/row-\d/g)).toEqual(['row-1', 'row-2', 'row-3', 'row-4', 'row-5'])
      expect(host.textContent).not.toContain('Show earlier messages')
      // A busy chat can move by more than a full page between ticks.
      await act(async () => { tick() })
      const gap = host.querySelector<HTMLButtonElement>('button.link-button')!
      await act(async () => gap.click())
      expect(page.mock.calls[4][2]).toBe(8)
      expect(host.textContent?.match(/row-\d/g)).toEqual(Array.from({ length: 9 }, (_, i) => `row-${i + 1}`))
      expect(host.textContent).not.toContain('Show earlier messages')
      await act(async () => { tick() })
      expect(host.textContent).toContain('row-10')
      expect(host.textContent).not.toContain('Show earlier messages')
    } finally { unmount(); page.mockRestore(); timer.mockRestore() }
  })

  it('keeps earlier reads retryable after a failure and closes on a revoked page', async () => {
    const row = { id: 2, role: 'user', text: 'Still here', at: 2, author: null, truncated: false }
    const page = vi.spyOn(window.conduit.guest, 'page')
      .mockResolvedValueOnce({ ok: true, value: { messages: [row], more: true } })
      .mockResolvedValueOnce({ ok: false, code: 'unavailable' })
      .mockResolvedValueOnce({ ok: false, code: 'revoked' })
    const closed = vi.fn()
    const { host, unmount } = await mount('c_retry', closed)
    try {
      const button = host.querySelector<HTMLButtonElement>('button.link-button')!
      await act(async () => button.click())
      expect(host.querySelector('[role="alert"]')?.textContent).toBeTruthy()
      expect(host.textContent).toContain('Still here')
      expect(button.disabled).toBe(false)
      await act(async () => button.click())
      expect(closed).toHaveBeenCalledOnce()
    } finally { unmount(); page.mockRestore() }
  })

  it('does not borrow rows from a read started before the send or from its earlier history', async () => {
    const clock = vi.spyOn(Date, 'now').mockReturnValue(100_000)
    const row = { id: 2, role: 'user', text: 'Yes', at: 103, author: null, truncated: false }
    const answer = { ok: true as const, value: { messages: [row], more: true } }
    let finish!: (page: typeof answer) => void
    const page = vi.spyOn(window.conduit.guest, 'page')
      .mockImplementationOnce(() => new Promise<typeof answer>(resolve => { finish = resolve }))
      .mockResolvedValueOnce({ ok: true, value: { messages: [{ ...row, id: 1 }], more: false } })
    const { host, unmount } = await mount('c_clock_flight')
    try {
      clock.mockReturnValue(103_000)
      const snapshot = { turn: 't_clock_flight', text: '', tools: [], prompts: [], openPrompt: null, lastContiguous: 0, state: { kind: 'arriving' } }
      await act(async () => turnListeners.forEach(l => l({ owner: 'i_eric', chat: 'c_clock_flight', bot: 'furina', text: 'Yes', sentAt: 103, retryOf: null, gone: false, snapshot })))
      await act(async () => finish(answer))
      expect(host.textContent?.match(/Yes/g)).toHaveLength(2)
      await act(async () => host.querySelector<HTMLButtonElement>('button.link-button')!.click())
      expect(host.textContent?.match(/Yes/g)).toHaveLength(3)
    } finally { unmount(); page.mockRestore(); clock.mockRestore() }
  })

  it('does not lend a row already on screen to a later identical send within clock grace', async () => {
    const clock = vi.spyOn(Date, 'now').mockReturnValue(100_000)
    const old = { id: 1, role: 'user', text: 'Yes', at: 100, author: null, truncated: false }
    const page = vi.spyOn(window.conduit.guest, 'page')
      .mockResolvedValueOnce({ ok: true, value: { messages: [old], more: false } })
      .mockResolvedValueOnce({ ok: true, value: { messages: [old], more: false } })
      .mockResolvedValueOnce({ ok: true, value: { messages: [old, { ...old, id: 2 }], more: false } })
    const timer = vi.spyOn(globalThis, 'setInterval')
    const { host, unmount } = await mount('c_clock_repeat', undefined, true)
    try {
      const tick = timer.mock.calls.find(call => call[1] === 30_000)![0] as () => void
      clock.mockReturnValue(103_000)
      const snapshot = { turn: 't_clock_repeat', text: '', tools: [], prompts: [], openPrompt: null, lastContiguous: 0, state: { kind: 'arriving' } }
      await act(async () => turnListeners.forEach(l => l({ owner: 'i_eric', chat: 'c_clock_repeat', bot: 'furina', text: 'Yes', sentAt: 103, retryOf: null, gone: false, snapshot })))
      expect(host.textContent?.match(/Yes/g)).toHaveLength(2)
      // Re-reading the old row cannot make it the new send. A distinct row with
      // the same owner timestamp can match, even if the owner's clock lags.
      for (const count of [2, 3]) {
        await act(async () => { tick() })
        await settle()
        expect(page).toHaveBeenCalledTimes(count)
        expect(host.textContent?.match(/Yes/g)).toHaveLength(2)
      }
    } finally { unmount(); page.mockRestore(); timer.mockRestore(); clock.mockRestore() }
  })

  it('a page read already in flight when a turn is sent cannot lend its pre-send row to that send', async () => {
    const clock = vi.spyOn(Date, 'now').mockReturnValue(100_000)
    const answer = (rows: { id: number; text: string; at: number }[]) => ({ ok: true as const, value: { more: false, messages: rows.map(({ id, text, at }) => ({ id, role: 'user' as const, text, at, author: null, truncated: false })) } })
    let finish!: (page: ReturnType<typeof answer>) => void
    const page = vi.spyOn(window.conduit.guest, 'page')
      .mockResolvedValueOnce(answer([]))
      .mockImplementationOnce(() => new Promise((resolve) => { finish = resolve }))
    const timer = vi.spyOn(globalThis, 'setInterval')
    const { host, unmount } = await mount('c_inflight', undefined, true)
    try {
      const tick = timer.mock.calls.find(call => call[1] === 30_000)![0] as () => void
      // The shared refresh is asked for at 100, before the send, but answers after it.
      await act(async () => { tick() })
      clock.mockReturnValue(103_000)
      const snapshot = { turn: 't_inflight', text: '', tools: [], prompts: [], openPrompt: null, lastContiguous: 0, state: { kind: 'arriving' } }
      await act(async () => turnListeners.forEach(l => l({ owner: 'i_eric', chat: 'c_inflight', bot: 'furina', text: 'Yes', sentAt: 103, retryOf: null, gone: false, snapshot })))
      clock.mockReturnValue(104_000)
      const old = { id: 2, text: 'Yes', at: 102 }
      await act(async () => finish(answer([old])))
      await settle()
      // Its row was already there before the send: it stays an old row, and the new send draws its own words.
      expect(host.textContent?.match(/Yes/g)).toHaveLength(2)
    } finally { unmount(); page.mockRestore(); timer.mockRestore(); clock.mockRestore() }
  })

  it('keeps the read-start bound when a read asked before the send answers with the send’s own row', async () => {
    const clock = vi.spyOn(Date, 'now').mockReturnValue(100_000)
    const answer = (rows: { id: number; text: string; at: number }[]) => ({ ok: true as const, value: { more: false, messages: rows.map(({ id, text, at }) => ({ id, role: 'user' as const, text, at, author: null, truncated: false })) } })
    let finish!: (page: ReturnType<typeof answer>) => void
    const page = vi.spyOn(window.conduit.guest, 'page')
      .mockResolvedValueOnce(answer([]))
      .mockImplementationOnce(() => new Promise((resolve) => { finish = resolve }))
    const timer = vi.spyOn(globalThis, 'setInterval')
    const { host, unmount } = await mount('c_inflight_own', undefined, true)
    try {
      const tick = timer.mock.calls.find(call => call[1] === 30_000)![0] as () => void
      // the refresh is asked for at 100, before the send, but its answer holds the send's own row
      await act(async () => { tick() })
      clock.mockReturnValue(103_000)
      const snapshot = { turn: 't_inflight_own', text: '', tools: [], prompts: [], openPrompt: null, lastContiguous: 0, state: { kind: 'arriving' } }
      await act(async () => turnListeners.forEach(l => l({ owner: 'i_eric', chat: 'c_inflight_own', bot: 'furina', text: 'Yes', sentAt: 103, retryOf: null, gone: false, snapshot })))
      clock.mockReturnValue(104_000)
      await act(async () => finish(answer([{ id: 2, text: 'Yes', at: 100 }])))
      await settle()
      // ambiguous without wire IDs: the pre-send read stamps the row pre-send, so the conservative bound keeps the turn drawn
      expect(host.textContent?.match(/Yes/g)).toHaveLength(2)
    } finally { unmount(); page.mockRestore(); timer.mockRestore(); clock.mockRestore() }
  })

  it.each(['distinct row', 'exact reply', 'complete exchange'])('requires evidence after a read spans a send: %s', async evidence => {
    const clock = vi.spyOn(Date, 'now').mockReturnValue(100_000)
    const row = { id: 1, role: 'user', text: 'Yes', at: 103, author: null, truncated: false }
    const answer = { ok: true as const, value: { messages: [row], more: false } }
    let finish!: (page: typeof answer) => void
    const page = vi.spyOn(window.conduit.guest, 'page').mockResolvedValue(answer)
      .mockImplementationOnce(() => new Promise<typeof answer>(resolve => { finish = resolve }))
    const timer = vi.spyOn(globalThis, 'setInterval')
    const chat = `c_span_${evidence}`
    const { host, unmount } = await mount(chat, undefined, true)
    try {
      const tick = timer.mock.calls.find(call => call[1] === 30_000)![0] as () => void
      const send = (done = false) => turnListeners.forEach(l => l({ owner: 'i_eric', chat, bot: 'furina', text: 'Yes', sentAt: 103.2, retryOf: null, gone: false,
        snapshot: { turn: chat, text: done ? 'Saved reply' : '', tools: [], prompts: [], openPrompt: null, lastContiguous: 0,
          state: done ? { kind: 'done', usage: {} } : { kind: 'arriving' } } }))
      clock.mockReturnValue(103_500)
      await act(async () => send())
      if (evidence === 'complete exchange') {
        answer.value.messages.push({ ...row, role: 'assistant', text: 'Saved reply', id: 2, at: 104 })
        await act(async () => send(true))
        clock.mockReturnValue(104_000)
        await act(async () => finish(answer))
        // The close queued a fresh read. An exact answer first received with
        // this question is affirmative evidence, not just a timestamp match.
        expect(page).toHaveBeenCalledTimes(2)
        expect(host.textContent?.match(/Yes/g)).toHaveLength(1)
        expect(host.textContent?.match(/Saved reply/g)).toHaveLength(1)
        return
      }
      await act(async () => finish(answer))
      expect(host.textContent?.match(/Yes/g)).toHaveLength(2)
      clock.mockReturnValue(104_000)
      await act(async () => tick())
      // The owner may be two seconds ahead: a reread of the same id is not proof.
      expect(host.textContent?.match(/Yes/g)).toHaveLength(2)
      if (evidence === 'distinct row') {
        page.mockResolvedValueOnce({ ok: true, value: { messages: [row, { ...row, id: 2, at: 105 }], more: false } })
        await act(async () => tick())
        expect(host.textContent?.match(/Yes/g)).toHaveLength(2)
      } else {
        page.mockResolvedValueOnce({ ok: true, value: { messages: [row, { ...row, role: 'assistant', text: 'Saved reply', id: 2, at: 104 }], more: false } })
        await act(async () => send(true))
        expect(host.textContent?.match(/Yes/g)).toHaveLength(1)
        expect(host.textContent?.match(/Saved reply/g)).toHaveLength(1)
      }
      expect(page).toHaveBeenCalledTimes(3)
    } finally { unmount(); page.mockRestore(); timer.mockRestore(); clock.mockRestore() }
  })

  it('reconciles a spanning read across another guest’s message when the exact reply is fresh', async () => {
    const clock = vi.spyOn(Date, 'now').mockReturnValue(100_000)
    const row: { id: number; role: string; text: string; at: number; author: { kind: 'guest'; id: string; name: string } | null; truncated: boolean } =
      { id: 1, role: 'user', text: 'Yes', at: 103, author: null, truncated: false }
    const answer = { ok: true as const, value: { messages: [row], more: false } }
    let finish!: (page: typeof answer) => void
    const page = vi.spyOn(window.conduit.guest, 'page').mockResolvedValue(answer)
      .mockImplementationOnce(() => new Promise<typeof answer>(resolve => { finish = resolve }))
    const timer = vi.spyOn(globalThis, 'setInterval')
    const chat = 'c_span_interleaved'
    const { host, unmount } = await mount(chat, undefined, true)
    try {
      const send = (done = false) => turnListeners.forEach(l => l({ owner: 'i_eric', chat, bot: 'furina', text: 'Yes', sentAt: 103.2, retryOf: null, gone: false,
        snapshot: { turn: chat, text: done ? 'Saved reply' : '', tools: [], prompts: [], openPrompt: null, lastContiguous: 0,
          state: done ? { kind: 'done', usage: {} } : { kind: 'arriving' } } }))
      clock.mockReturnValue(103_500)
      await act(async () => send())
      answer.value.messages.push(
        { ...row, id: 2, text: 'Other', at: 103.5, author: { kind: 'guest' as const, id: 'g_ana', name: 'Ana' } },
        { ...row, id: 3, role: 'assistant', text: 'Saved reply', at: 104 },
      )
      await act(async () => send(true))
      clock.mockReturnValue(104_000)
      await act(async () => finish(answer))
      await settle()
      expect(page).toHaveBeenCalledTimes(2)
      expect(host.textContent?.match(/Yes/g)).toHaveLength(1)
      expect(host.textContent?.match(/Saved reply/g)).toHaveLength(1)
    } finally { unmount(); page.mockRestore(); timer.mockRestore(); clock.mockRestore() }
  })

  it('collapses a finished turn from its own retiredBy rows, not another turn’s, and keeps a different answer', async () => {
    const clock = vi.spyOn(Date, 'now').mockReturnValue(103_500)
    const cases = [
      { name: 'own', turn: 't_own', rows: [[1, 'user', 'Yes', 103, 't_own'], [2, 'assistant', 'Saved reply', 104, 't_own']], expect: { yes: 1, reply: 1, different: 0 } },
      { name: 'other', turn: 't_own', rows: [[1, 'user', 'Yes', 103, 't_other'], [2, 'assistant', 'Saved reply', 104, 't_other']], expect: { yes: 2, reply: 2, different: 0 } },
      { name: 'different', turn: 't_own', rows: [[1, 'user', 'Yes', 103, 't_own'], [2, 'assistant', 'Different', 104, 't_own']], expect: { yes: 1, reply: 1, different: 1 } },
    ] as const
    try {
      for (const c of cases) {
        const chat = `c_retired_${c.name}`
        const messages = c.rows.map(([id, role, text, at, retiredBy]) => ({ id, role, text, at, author: null, truncated: false, retiredBy }))
        const page = vi.spyOn(window.conduit.guest, 'page').mockResolvedValue({ ok: true, value: { messages, more: false } })
        const { host, unmount } = await mount(chat)
        try {
          const snapshot = { turn: c.turn, text: 'Saved reply', tools: [], prompts: [], openPrompt: null, lastContiguous: 0, state: { kind: 'done', usage: {} } }
          await act(async () => turnListeners.forEach((l) => l({ owner: 'i_eric', chat, bot: 'furina', text: 'Yes', sentAt: 103.2, retryOf: null, gone: false, snapshot })))
          await settle()
          expect(host.textContent?.match(/Yes/g)?.length ?? 0, c.name).toBe(c.expect.yes)
          expect(host.textContent?.match(/Saved reply/g)?.length ?? 0, c.name).toBe(c.expect.reply)
          expect(host.textContent?.match(/Different/g)?.length ?? 0, c.name).toBe(c.expect.different)
        } finally { unmount(); page.mockRestore() }
      }
    } finally { clock.mockRestore() }
  })

  it('shows a long reply once when the page holds only a shortened head of it', async () => {
    const clock = vi.spyOn(Date, 'now').mockReturnValue(103_500)
    const chat = 'c_shortened'
    const question = { id: 1, role: 'user', text: 'Yes', at: 103, author: null, truncated: false }
    const shortened = { id: 2, role: 'assistant', text: 'A long saved', at: 104, author: null, truncated: true }
    const page = vi.spyOn(window.conduit.guest, 'page').mockResolvedValue({ ok: true, value: { messages: [question, shortened], more: false } })
    const { host, unmount } = await mount(chat)
    try {
      const snapshot = { turn: 't_shortened', text: 'A long saved reply', tools: [], prompts: [], openPrompt: null, lastContiguous: 0, state: { kind: 'done', usage: {} } }
      await act(async () => turnListeners.forEach((l) => l({ owner: 'i_eric', chat, bot: 'furina', text: 'Yes', sentAt: 103.2, retryOf: null, gone: false, snapshot })))
      await settle()
      expect(host.textContent?.match(/A long saved reply/g)).toHaveLength(1)
      expect(host.textContent).not.toContain('(shortened:')
      expect(host.textContent?.match(/Yes/g)).toHaveLength(1)
    } finally { unmount(); page.mockRestore(); clock.mockRestore() }
  })

  it('keeps a finished reply through interleaving, bounds rereads and retires the exact reply once', async () => {
    const own = { id: 1, role: 'user', text: 'Yes', at: 97, author: null, truncated: false }
    const another = { ...own, id: 2, text: 'Other', at: 98 }
    const later = { ...own, id: 3, role: 'assistant', text: 'Later reply', at: 99 }
    const page = vi.spyOn(window.conduit.guest, 'page').mockResolvedValueOnce({ ok: true, value: { messages: [], more: false } })
      .mockResolvedValue({ ok: true, value: { messages: [own, another, later], more: false } })
    const timer = vi.spyOn(globalThis, 'setInterval')
    const { host, unmount } = await mount('c_kept', undefined, true)
    try {
      const tick = (ms: number) => (timer.mock.calls.filter(call => call[1] === ms).at(-1)![0] as () => void)()
      const snapshot = { turn: 't_kept', text: 'Saved reply', tools: [], prompts: [], openPrompt: null, lastContiguous: 0, state: { kind: 'done', usage: {} } }
      await act(async () => turnListeners.forEach(l => l({ owner: 'i_eric', chat: 'c_kept', bot: 'furina', text: 'Yes', sentAt: 100, retryOf: null, gone: false, snapshot })))
      expect(host.textContent).toContain('Saved reply')
      expect(host.textContent).toContain('Later reply')
      expect(host.textContent?.match(/Yes/g)).toHaveLength(1)
      for (let i = 0; i < 8; i++) await act(async () => tick(1000))
      expect(page).toHaveBeenCalledTimes(7)
      page.mockResolvedValue({ ok: true, value: { messages: [own, another, later, { ...later, id: 4, text: 'Saved reply' }], more: false } })
      await act(async () => tick(30_000))
      expect(host.textContent?.match(/Saved reply/g)).toHaveLength(1)
    } finally { unmount(); page.mockRestore(); timer.mockRestore() }
  })

  it('matches a send’s own row when the read that returns it was asked after the send', async () => {
    const clock = vi.spyOn(Date, 'now').mockReturnValue(100_000)
    const answer = (rows: { id: number; text: string; at: number }[]) => ({ ok: true as const, value: { more: false, messages: rows.map(({ id, text, at }) => ({ id, role: 'user' as const, text, at, author: null, truncated: false })) } })
    const page = vi.spyOn(window.conduit.guest, 'page')
      .mockResolvedValueOnce(answer([]))
      .mockResolvedValueOnce(answer([{ id: 2, text: 'Yes', at: 100 }]))
    const timer = vi.spyOn(globalThis, 'setInterval')
    const { host, unmount } = await mount('c_after_send', undefined, true)
    try {
      const tick = timer.mock.calls.find(call => call[1] === 30_000)![0] as () => void
      clock.mockReturnValue(103_000)
      const snapshot = { turn: 't_after_send', text: '', tools: [], prompts: [], openPrompt: null, lastContiguous: 0, state: { kind: 'arriving' } }
      await act(async () => turnListeners.forEach(l => l({ owner: 'i_eric', chat: 'c_after_send', bot: 'furina', text: 'Yes', sentAt: 103, retryOf: null, gone: false, snapshot })))
      expect(host.textContent?.match(/Yes/g)).toHaveLength(1)
      clock.mockReturnValue(104_000)
      await act(async () => { tick() })
      await settle()
      // asked after the send: the owner-clock-behind row is the send's own, so its words stay on the row alone
      expect(host.textContent?.match(/Yes/g)).toHaveLength(1)
    } finally { unmount(); page.mockRestore(); timer.mockRestore(); clock.mockRestore() }
  })

  it('does not hide a new turn whose words match retained history', async () => {
    // The owner and local send in this fixture use seconds 2 and 3, not today's wall clock.
    const clock = vi.spyOn(Date, 'now').mockReturnValue(2000)
    const row = { id: 2, role: 'user', text: 'Recent', at: 2, author: null, truncated: false }
    const page = vi.spyOn(window.conduit.guest, 'page')
      .mockResolvedValueOnce({ ok: true, value: { messages: [row], more: true } })
      .mockResolvedValueOnce({ ok: true, value: { messages: [{ ...row, id: 1, text: 'Yes' }], more: false } })
    const { host, unmount } = await mount('c_repeat')
    try {
      await act(async () => host.querySelector<HTMLButtonElement>('button.link-button')!.click())
      clock.mockReturnValue(3000)
      const snapshot = { turn: 't_repeat', text: '', tools: [], prompts: [], openPrompt: null, lastContiguous: 0, state: { kind: 'arriving' } }
      await act(async () => turnListeners.forEach((l) => l({ owner: 'i_eric', chat: 'c_repeat', bot: 'furina', text: 'Yes', sentAt: 3, retryOf: null, gone: false, snapshot })))
      expect(host.textContent?.match(/Yes/g)).toHaveLength(2)
    } finally { unmount(); page.mockRestore(); clock.mockRestore() }
  })

  it("another guest's retained words do not stand in for this computer's stuck turn", async () => {
    const newer = { id: 11, role: 'user', text: 'Newer', at: 200, author: null, truncated: false }
    const other = { id: 10, role: 'user', text: 'Yes', at: 100, author: { kind: 'guest' as const, id: 'g_ana', name: 'Ana' }, truncated: false }
    const page = vi.spyOn(window.conduit.guest, 'page')
      .mockResolvedValueOnce({ ok: true, value: { messages: [newer], more: true } })
      .mockResolvedValueOnce({ ok: true, value: { messages: [other], more: false } })
    const { host, unmount } = await mount('c_shared_repeat')
    try {
      await act(async () => host.querySelector<HTMLButtonElement>('button.link-button')!.click())
      const snapshot = { turn: 't_stuck', text: '', tools: [], prompts: [], openPrompt: null, lastContiguous: 0, state: { kind: 'arriving' } }
      await act(async () => turnListeners.forEach((l) => l({ owner: 'i_eric', chat: 'c_shared_repeat', bot: 'furina', text: 'Yes', sentAt: 150, retryOf: null, gone: false, snapshot })))
      // Ana's retained "Yes" and this turn's own drawn bubble: this computer's words aren't hidden in favour of hers.
      expect(host.textContent?.match(/Yes/g)).toHaveLength(2)
    } finally { unmount(); page.mockRestore() }
  })

  it("a refresh that moves a running turn's row off the newest page keeps its words drawn once", async () => {
    const old = { id: 10, role: 'user', text: 'Yes', at: 100, author: null, truncated: false }
    const page = vi.spyOn(window.conduit.guest, 'page')
      .mockResolvedValueOnce({ ok: true, value: { messages: [old], more: true } })
      .mockResolvedValueOnce({ ok: true, value: { messages: [{ id: 11, role: 'user', text: 'Newer', at: 200, author: null, truncated: false }], more: true } })
    const timer = vi.spyOn(globalThis, 'setInterval')
    const { host, unmount } = await mount('c_busy', undefined, true)
    try {
      const tick = timer.mock.calls.find((call) => call[1] === 30_000)![0] as () => void
      const snapshot = (turn: string) => ({ turn, text: '', tools: [], prompts: [], openPrompt: null, lastContiguous: 0, state: { kind: 'arriving' } })
      await act(async () => turnListeners.forEach((l) => l({ owner: 'i_eric', chat: 'c_busy', bot: 'furina', text: 'Yes', sentAt: 100, retryOf: null, gone: false, snapshot: snapshot('t_old') })))
      await settle()
      expect(host.textContent?.match(/Yes/g)).toHaveLength(1)
      await act(async () => { tick() })
      await settle()
      expect(page).toHaveBeenCalledTimes(2)
      // Its row moved into retained history: the running turn still draws its words only once.
      expect(host.textContent?.match(/Yes/g)).toHaveLength(1)
      // A same-text turn sent after the newest page is a new turn and draws its own words.
      await act(async () => turnListeners.forEach((l) => l({ owner: 'i_eric', chat: 'c_busy', bot: 'furina', text: 'Yes', sentAt: 300, retryOf: null, gone: false, snapshot: snapshot('t_new') })))
      await settle()
      expect(host.textContent?.match(/Yes/g)).toHaveLength(2)
    } finally { unmount(); page.mockRestore(); timer.mockRestore() }
  })

  it('a refused message goes back in the box, with why', async () => {
    const { host, unmount } = await mount('c_1')
    const area = host.querySelector('textarea')!
    await act(async () => type(area, 'Hi Furina'))
    await act(async () => (host.querySelector('button.guest-send') as HTMLButtonElement).click())
    await settle()
    expect(sends).toHaveLength(1)
    expect(host.querySelector('textarea')!.value).toBe('Hi Furina')
    expect(host.querySelector('[role="alert"]')?.textContent).toBeTruthy()
    unmount()
  })

  it('a turn sent from another window shows its words and reply here', async () => {
    const { host, unmount } = await mount('c_1')
    const snapshot = { turn: 't_other', text: 'Hello Mei', tools: [], prompts: [], openPrompt: null, lastContiguous: 0, state: { kind: 'arriving' } }
    await act(async () => turnListeners.forEach((l) => l({ owner: 'i_eric', chat: 'c_1', bot: 'furina', text: 'From the other window', sentAt: Date.now() / 1000, retryOf: null, gone: false, snapshot })))
    await settle()
    expect(host.textContent).toContain('From the other window')
    expect(host.textContent).toContain('Hello Mei')
    // It's running here too, so this window offers Stop, not a second send.
    expect(host.querySelector('button.guest-send')?.getAttribute('aria-label')).toBe('Stop')
    unmount()
  })

  it('the first message in a new chat stays on screen when the accept names its chat', async () => {
    const { host, unmount } = await mount(null)
    const emit = async (chat: string) => {
      const snapshot = { turn: 't_new', text: '', tools: [], prompts: [], openPrompt: null, lastContiguous: 0, state: { kind: 'arriving' } }
      await act(async () => turnListeners.forEach((l) => l({ owner: 'i_eric', chat, bot: 'furina', text: 'First message', sentAt: Date.now() / 1000, retryOf: null, gone: false, snapshot })))
      await settle()
    }
    await emit('new')
    expect(host.textContent).toContain('First message')
    await emit('c_9')
    expect(host.textContent).toContain('First message')
    unmount()
  })

  it('a refused new-chat turn does not close the next new chat', async () => {
    let closed = 0
    const first = await mount(null, () => { closed += 1 })
    const snapshot = { turn: 't_gone', text: '', tools: [], prompts: [], openPrompt: null, lastContiguous: 0, state: { kind: 'failed', code: 'not_yours', tools: null } }
    await act(async () => turnListeners.forEach((l) => l({ owner: 'i_eric', chat: 'new', bot: 'furina', text: 'First', sentAt: Date.now() / 1000, retryOf: null, gone: false, snapshot })))
    await settle()
    expect(closed).toBe(1)
    first.unmount()
    let again = 0
    const second = await mount(null, () => { again += 1 })
    expect(again).toBe(0)
    expect(second.host.textContent).not.toContain('First')
    second.unmount()
  })

  it('a turn refused as not ours closes the chat, as an immediate refusal does', async () => {
    let closed = 0
    const { unmount } = await mount('c_1', () => { closed += 1 })
    const emit = async (turn: string, code: string) => {
      const snapshot = { turn, text: '', tools: [], prompts: [], openPrompt: null, lastContiguous: 0, state: { kind: 'failed', code, tools: null } }
      await act(async () => turnListeners.forEach((l) => l({ owner: 'i_eric', chat: 'c_1', bot: 'furina', text: 'Hi', sentAt: Date.now() / 1000, retryOf: null, gone: false, snapshot })))
      await settle()
    }
    await emit('t_busy', 'busy')
    expect(closed).toBe(0)
    await emit('t_late', 'not_yours')
    expect(closed).toBe(1)
    unmount()
  })
})
