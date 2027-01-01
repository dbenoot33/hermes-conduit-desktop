// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { settle, renderHook } from './hookHarness'
import type { GuestOwner } from '../src/shared/guestTypes'
import type { GuestReminderCard, GuestReminderRow, GuestRemindersData } from '../src/shared/guestReminders'

// Paths the node typecheck doesn't follow: the components are the renderer's, checked by tsconfig.web.json.
const load = async <T>(path: string) => (await import(/* @vite-ignore */ path)) as T
const REMINDERS = '../src/renderer/src/components/guest/GuestReminders.tsx'
const APP = '../src/renderer/src/components/guest/GuestApp.tsx'
const component = () => load<{ GuestReminders: unknown }>(REMINDERS).then((m) => m.GuestReminders)
const guestApp = () => load<{ GuestApp: unknown }>(APP).then((m) => m.GuestApp)

const ROW_A = 'aaaaaaaaaaaaaaaa'
const ROW_B = 'bbbbbbbbbbbbbbbb'
const owner = (over: Partial<GuestOwner> = {}): GuestOwner => ({
  inbox: 'i_eric', ownerName: 'Eric', guestName: 'Mei', guestId: 'g_mei', bots: [{ id: 'furina', name: 'Furina' }],
  joined: true, features: ['reminders'], notify: true, ...over,
})
const row = (id: string, over: Partial<GuestReminderRow> = {}): GuestReminderRow => ({
  id, bot: 'furina', text: id === ROW_A ? 'Pick up the kids' : 'Water the plants', how: 'notification',
  at: 1797600000, zone: 'Europe/London', start: '2026-12-26T17:00', repeat: null, paused: false, ...over,
})
const list = (rows: GuestReminderRow[], others: GuestRemindersData['others'] = []): GuestRemindersData => ({ reminders: rows, others })

let reminderCalls: unknown[][] = []
let reminderAnswer: (owner: string, action?: string, id?: string) => Promise<unknown>
let dismissCalls: unknown[][] = []
let ownersAnswer: GuestOwner[] = []
let chatsAnswer: () => Promise<unknown>
let reminderListener: ((event: unknown) => void) | null = null
let noticeListener: ((event: { id: string; what: string }) => void) | null = null
let shown: Array<{ id: string; title?: string; body?: string; tag?: string }> = []
let windowShow = vi.fn()

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((yes) => { resolve = yes })
  return { promise, resolve }
}

function installConduit() {
  ;(window as unknown as { conduit: unknown }).conduit = {
    window: { show: windowShow },
    notified: vi.fn(),
    notice: {
      show: (notice: { id: string }) => { shown.push(notice) },
      close: () => undefined,
      onEvent: (listener: (event: { id: string; what: string }) => void) => { noticeListener = listener; return () => undefined },
    },
    guest: {
      reminders: (...args: unknown[]) => {
        reminderCalls.push(args)
        return reminderAnswer(args[0] as string, args[1] as string | undefined, args[2] as string | undefined)
      },
      dismissReminder: (...args: unknown[]) => { dismissCalls.push(args); return Promise.resolve() },
      onReminder: (listener: (event: unknown) => void) => { reminderListener = listener; return () => { reminderListener = null } },
      onTurn: () => () => undefined,
      onOwners: () => () => undefined,
      onStaged: () => () => undefined,
      owners: async () => ownersAnswer,
      turns: async () => [],
      bots: async () => ({ ok: true, value: [] }),
      chats: () => chatsAnswer(),
      page: async () => ({ ok: true, value: { messages: [], more: false } }),
      staged: async () => [],
      avatar: async () => null,
    },
  }
}

beforeEach(async () => {
  reminderCalls = []
  dismissCalls = []
  ownersAnswer = []
  chatsAnswer = async () => ({ ok: true, value: [] })
  reminderListener = null
  noticeListener = null
  shown = []
  windowShow = vi.fn()
  localStorage.clear()
  reminderAnswer = async () => ({ ok: true, value: list([]) })
  installConduit()
  const { guestReminders } = await import('../src/renderer/src/state/guestReminders')
  guestReminders.reset()
})

afterEach(() => {
  vi.unstubAllGlobals()
  localStorage.clear()
})

async function mount(component: unknown, props: Record<string, unknown>) {
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  await act(async () => root.render(createElement(component as never, props)))
  await settle()
  return { host, unmount: () => act(() => root.unmount()) }
}

describe('GuestReminders list', () => {
  it('lists coming up and paused reminders with bot, time, repeat, how, actions and reads the owner\'s jobs only', async () => {
    reminderAnswer = async () => ({
      ok: true,
      value: list([
        row(ROW_A, { repeat: { unit: 'week', interval: 1, days: [0, 1, 2, 3, 4] }, how: 'message' }),
        row(ROW_B, { paused: true, at: null, text: 'Water the plants' }),
      ], [{ bot: 'furina', name: 'Morning news', at: 1797600000, paused: false }]),
    })
    const GuestReminders = await component()
    const { host, unmount } = await mount(GuestReminders, { owner: owner() })
    try {
      expect(host.textContent).toContain('Coming up')
      expect(host.textContent).toContain('Paused')
      expect(host.textContent).toContain('Pick up the kids')
      expect(host.textContent).toContain('Water the plants')
      expect(host.textContent).toContain('Every weekday')
      expect(host.textContent).toContain('Notification and message')
      expect(host.textContent).toContain('Furina')
      expect(host.textContent).toContain('Set by Eric')
      expect(host.textContent).toContain('Morning news')
      expect(host.textContent).toContain('To add or change one, ask Furina.')
      const labels = [...host.querySelectorAll('button')].map((b) => b.textContent)
      expect(labels).toContain('Pause')
      expect(labels).toContain('Resume')
      expect(labels.filter((l) => l === 'Delete')).toHaveLength(2)
      for (const button of host.querySelectorAll('button')) expect(button.textContent?.trim()).toBeTruthy()
    } finally { await unmount() }
  })

  it('shows the empty words with no reminders and the footer only when there are some', async () => {
    const GuestReminders = await component()
    const { host, unmount } = await mount(GuestReminders, { owner: owner() })
    try {
      expect(host.textContent).toContain('No reminders yet')
      expect(host.textContent).toContain('Ask Furina to remind you of something, like "Remind me to call Mum at five."')
      expect(host.textContent).not.toContain('To add or change one')
    } finally { await unmount() }
  })

  it('tells a Shared guest with none of their own how to add one, beside the jobs the owner set', async () => {
    reminderAnswer = async () => ({ ok: true, value: list([], [{ bot: 'furina', name: 'Morning news', at: 1797600000, paused: true }]) })
    const GuestReminders = await component()
    const { host, unmount } = await mount(GuestReminders, { owner: owner() })
    try {
      expect(host.querySelector('.guest-reminder-other')?.textContent).toContain('Paused')
      expect(host.textContent).toContain('No reminders yet')
      expect(host.textContent).toContain('Morning news')
      expect(host.querySelector('.guest-reminder-other')?.textContent).toContain('Furina')
      expect(host.querySelectorAll('.guest-reminder-other button')).toHaveLength(0)
    } finally { await unmount() }
  })

  it('a first read that fails offers Try again and never says there are none', async () => {
    reminderAnswer = async () => ({ ok: false, code: 'unavailable' })
    const GuestReminders = await component()
    const { host, unmount } = await mount(GuestReminders, { owner: owner() })
    try {
      expect(host.textContent).not.toContain('No reminders yet')
      const home = await mount(await guestApp(), { owners: [owner()], onJoinAnother: () => undefined })
      expect(home.host.querySelector('.guest-reminders-summary')?.textContent).toBe('')
      await home.unmount()
      reminderAnswer = async () => ({ ok: true, value: list([row(ROW_A)]) })
      await act(async () => [...host.querySelectorAll('button')].find((b) => b.textContent === 'Try again')!.click())
      await settle()
      expect(host.textContent).toContain('Pick up the kids')
      expect(host.querySelector('[role="alert"]')).toBeNull()
    } finally { await unmount() }
  })

  it('disables a row while its action is in flight and shows why a refusal failed', async () => {
    reminderAnswer = async (_owner, action) => action === 'pause'
      ? { ok: false, code: 'past' }
      : { ok: true, value: list([row(ROW_A)]) }
    const wait = deferred<unknown>()
    reminderAnswer = async (_owner, action) => {
      if (action === 'list') return { ok: true, value: list([row(ROW_A)]) }
      return wait.promise
    }
    const GuestReminders = await component()
    const { host, unmount } = await mount(GuestReminders, { owner: owner() })
    try {
      const pause = [...host.querySelectorAll('button')].find((b) => b.textContent === 'Pause')!
      await act(async () => pause.click())
      expect(pause.disabled).toBe(true)
      wait.resolve({ ok: false, code: 'past' })
      await settle()
      expect(host.querySelector('[role="alert"]')?.textContent).toContain('time has already passed')
      expect(host.textContent).toContain('Pick up the kids')
      expect([...host.querySelectorAll('button')].find((b) => b.textContent === 'Pause')!.disabled).toBe(false)
    } finally { await unmount() }
  })
})

describe('Guest home reminders row and arrived cards', () => {
  it('shows no row and makes no request without the feature, and a row with the next one when it is on', async () => {
    const GuestApp = await guestApp()
    const plain = owner({ features: ['files'] })
    const first = await mount(GuestApp, { owners: [plain], onJoinAnother: () => undefined })
    try {
      expect(first.host.textContent).not.toContain('Reminders')
      expect(reminderCalls).toEqual([])
    } finally { await first.unmount() }
    reminderCalls = []
    reminderAnswer = async () => ({ ok: true, value: list([row(ROW_A)]) })
    const second = await mount(GuestApp, { owners: [owner()], onJoinAnother: () => undefined })
    try {
      expect(second.host.textContent).toContain('Reminders')
      expect(second.host.textContent).toContain('Pick up the kids ·')
      expect(reminderCalls.some((c) => c[1] === 'list')).toBe(true)
    } finally { await second.unmount() }
  })

  it('reads the next one again once a reminder has come round', async () => {
    reminderAnswer = async () => ({ ok: true, value: list([row(ROW_A)]) })
    const GuestApp = await guestApp()
    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    const draw = async (one: GuestOwner) => {
      await act(async () => root.render(createElement(GuestApp as never, { owners: [one], onJoinAnother: () => undefined })))
      await settle()
    }
    await draw(owner())
    expect(host.querySelector('.guest-reminders-summary')?.textContent).toContain('Pick up the kids')
    reminderAnswer = async () => ({ ok: true, value: list([row(ROW_B)]) })
    await draw(owner({ reminders: [{ id: `${ROW_A}.1797600000`, bot: 'furina', text: 'Pick up the kids', due: 1797600000 }] }))
    expect(host.querySelector('.guest-reminders-summary')?.textContent).toContain('Water the plants')
    await act(async () => root.unmount())
  })

  it('left open past midnight, says Today for what was Tomorrow', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] })
    try {
      const evening = new Date(2026, 11, 25, 23, 58)
      vi.setSystemTime(evening)
      reminderAnswer = async () => ({ ok: true, value: list([row(ROW_A, { at: Math.floor(new Date(2026, 11, 26, 17).getTime() / 1000) })]) })
      const { host, unmount } = await mount(await guestApp(), { owners: [owner()], onJoinAnother: () => undefined })
      try {
        const summary = () => host.querySelector('.guest-reminders-summary')?.textContent
        expect(summary()).toContain('Tomorrow')
        await act(async () => { vi.advanceTimersByTime(3 * 60_000) })
        expect(summary()).toContain('Today')
      } finally { await unmount() }
    } finally { vi.useRealTimers() }
  })

  it('a chat a notification opens says whose it is once the owner has said so', async () => {
    const { openGuestChat } = await import('../src/renderer/src/state/guestNotify')
    const entry = (id: string, mine: boolean) => ({ id, title: 'Trip', updatedAt: 1797600000, startedBy: mine ? { id: 'g_mei', name: 'Mei' } : 'owner', mine })
    const { host, unmount } = await mount(await guestApp(), { owners: [owner()], onJoinAnother: () => undefined })
    const chip = () => host.querySelector('.guest-main .guest-chip')?.textContent ?? null
    try {
      chatsAnswer = async () => ({ ok: true, value: [entry('c_owner', false), entry('c_mine', true)] })
      await act(async () => openGuestChat({ owner: 'i_eric', bot: 'furina', chat: 'c_owner' } as never))
      await settle()
      expect(chip()).toContain('Shared with Eric')
      await act(async () => openGuestChat({ owner: 'i_eric', bot: 'furina', chat: 'c_mine' } as never))
      await settle()
      expect(chip()).toBeNull()
      // Not known: nothing is claimed either way.
      chatsAnswer = async () => ({ ok: false, code: 'unreachable' })
      await act(async () => openGuestChat({ owner: 'i_eric', bot: 'furina', chat: 'c_owner' } as never))
      await settle()
      expect(chip()).toBeNull()
    } finally { await unmount() }
  })

  it('shows an arrived reminder card with its words, bot, time and Done, and dismisses it', async () => {
    const card: GuestReminderCard = { id: `${ROW_A}.1797600000`, bot: 'furina', text: 'Call Mum', due: 1797600000 }
    const GuestApp = await guestApp()
    const { host, unmount } = await mount(GuestApp, { owners: [owner({ reminders: [card] })], onJoinAnother: () => undefined })
    try {
      expect(host.textContent).toContain('Call Mum')
      expect(host.textContent).toContain('Furina')
      const done = [...host.querySelectorAll('button')].find((b) => b.textContent === 'Done')!
      await act(async () => done.click())
      await settle()
      expect(dismissCalls).toEqual([['i_eric', card.id]])
      expect(host.textContent).not.toContain('Call Mum')
    } finally { await unmount() }
  })
})

describe('guest reminder chat refresh', () => {
  it('tells an open chat to read its page again when a reminder is written into it', async () => {
    const { GUEST_CHAT_REFRESH_EVENT } = await import('../src/shared/guestReminders')
    const heard: unknown[] = []
    const listener = (event: Event) => heard.push((event as CustomEvent).detail)
    window.addEventListener(GUEST_CHAT_REFRESH_EVENT, listener)
    vi.resetModules()  // the state starts listening once, to whichever window came first
    const { guestState } = await import('../src/renderer/src/state/guestApp')
    const unsubscribe = guestState.subscribe(() => undefined)
    try {
      expect(reminderListener).toBeTruthy()
      await act(async () => reminderListener!({ owner: 'i_eric', reminder: { id: 'r.1', bot: 'furina', text: 'Hi', due: 1, chat: 'c_1' } }))
      expect(heard).toEqual([{ owner: 'i_eric', chat: 'c_1' }])
    } finally {
      unsubscribe()
      window.removeEventListener(GUEST_CHAT_REFRESH_EVENT, listener)
    }
  })
})

describe('guest reminder notifications', () => {
  it('notifies only with the guest switch on, words only, once per reminder id, and clicks open the chat or home', async () => {
    vi.stubGlobal('Notification', { permission: 'granted' })
    const { guestState } = await import('../src/renderer/src/state/guestApp')
    ownersAnswer = [owner()]
    await guestState.refresh()
    const { useGuestReminderNotifications, reminderNotificationSpec } = await import('../src/renderer/src/state/guestReminders')
    expect(reminderNotificationSpec(undefined, { id: 'r1', bot: 'furina', text: 'Call **Mum**', due: 1 }, true)).toBeNull()
    expect(reminderNotificationSpec(owner({ notify: false }), { id: 'r1', bot: 'furina', text: 'Call Mum', due: 1 }, true)).toBeNull()
    expect(reminderNotificationSpec(owner(), { id: 'r1', bot: 'furina', text: 'Call Mum', due: 1 }, false)).toBeNull()
    expect(reminderNotificationSpec(owner(), { id: 'r1', bot: 'furina', text: 'Call **Mum**', due: 1 }, true))
      .toEqual({ title: 'Furina', body: 'Call Mum', tag: 'guest-reminder:i_eric:r1' })

    const open = { chat: vi.fn(), home: vi.fn() }
    const hook = renderHook(() => useGuestReminderNotifications(true, open), undefined)
    try {
      expect(reminderListener).toBeTruthy()
      await act(async () => reminderListener!({ owner: 'i_eric', reminder: { id: 'r1', bot: 'furina', text: 'Call Mum', due: 1, chat: 'c_1' } }))
      await act(async () => reminderListener!({ owner: 'i_eric', reminder: { id: 'r1', bot: 'furina', text: 'Call Mum', due: 1, chat: 'c_1' } }))
      expect(shown).toHaveLength(1)
      expect(shown[0]).toMatchObject({ title: 'Furina', body: 'Call Mum', tag: 'guest-reminder:i_eric:r1' })
      await act(async () => noticeListener!({ id: shown[0]!.id, what: 'click' }))
      expect(windowShow).toHaveBeenCalled()
      expect(open.chat).toHaveBeenCalledExactlyOnceWith('i_eric', 'furina', 'c_1')

      // No chat: the click opens the guest home instead.
      await act(async () => reminderListener!({ owner: 'i_eric', reminder: { id: 'r2', bot: 'furina', text: 'Stand up', due: 2 } }))
      expect(shown).toHaveLength(2)
      await act(async () => noticeListener!({ id: shown[1]!.id, what: 'click' }))
      expect(open.home).toHaveBeenCalledExactlyOnceWith('i_eric')

      // With the switch off, a different reminder says nothing.
      ownersAnswer = [owner({ notify: false })]
      await guestState.refresh()
      await act(async () => reminderListener!({ owner: 'i_eric', reminder: { id: 'r3', bot: 'furina', text: 'Quiet', due: 3 } }))
      expect(shown).toHaveLength(2)

      // With this computer's notifications off, nothing shows either.
      ownersAnswer = [owner()]
      await guestState.refresh()
      localStorage.setItem('conduit.notifications', 'off')
      await act(async () => reminderListener!({ owner: 'i_eric', reminder: { id: 'r4', bot: 'furina', text: 'Silent', due: 4 } }))
      expect(shown).toHaveLength(2)
    } finally { hook.unmount() }
  })
})
