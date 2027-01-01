// @vitest-environment happy-dom
/**
 * What waits in a guest chat's box: files stay when the chat closes or the app quits (desktop#2550),
 * and a refused message's words are never lost, never land on the next one and never go by
 * themselves (hermes-conduit#5402). The chat is the real one over the real main-process service
 * and a temporary folder; only the owner's mailbox is a stand-in. The iPhone's
 * GuestAccessTests+UnsentWords and +Uploads run the same cases.
 */
import { existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { act, createElement, StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { GuestAccessStore, memoryVault } from '../src/main/guestAccess'
import { GuestService, outcome } from '../src/main/guestService'
import { UPLOAD_TTL_MS } from '../src/main/guestUploads'
import type { OpenedEnvelope } from '../src/main/roomEnvelope'
import type { GuestOwner, GuestStagePlace, GuestStagedRow } from '../src/shared/guestTypes'
import { b64u, FakeOwnerMailbox, OWNER, TestClock, testInvite, welcomeFor } from './guestFakes'
import './hookHarness'

const wait = (ms: number) => act(async () => { await new Promise((r) => setTimeout(r, ms)) })
async function until(check: () => boolean, what: string) {
  const end = Date.now() + 4000
  while (!check()) {
    if (Date.now() > end) throw new Error(`timed out: ${what}`)
    await wait(5)
  }
}

const reply = (o: OpenedEnvelope, body: Record<string, unknown>): [string, Record<string, unknown>][] => [['guest.reply', { req: o.body.req, ...body }]]

/** One computer: its saved sign-in and folder outlive `launch`, as a quit's do. */
function computer() {
  const root = mkdtempSync(join(tmpdir(), 'gd-'))
  const vault = memoryVault()
  const clock = new TestClock()
  const mailbox = new FakeOwnerMailbox(clock)
  const held = new Set<string>()
  const owner = {
    /** What a send gets: taken (naming its chat), refused with a code, or no answer until `answer`. */
    send: 'take' as 'take' | 'hold' | { refuse: string },
    chat: 'c_1', bots: ['furina', 'zhongli'], waiting: null as OpenedEnvelope | null, dropChunks: false,
  }
  mailbox.respond = (o) => {
    if (o.kind === 'guest.join') return welcomeFor(o)
    if (o.kind === 'guest.bots') return reply(o, { ok: true, data: { bots: owner.bots.map((id) => ({ id, name: id })), features: ['files'] } })
    if (o.kind === 'guest.page') return reply(o, { ok: true, data: { messages: [], more: false } })
    if (o.kind === 'guest.upload') { if (!owner.dropChunks) held.add(o.body.upload as string); return [] }
    if (o.kind === 'guest.attach') return reply(o, { ok: true, data: held.has(o.body.upload as string) ? { stored: true, size: 1, name: 'x' } : { missing: [0] } })
    if (o.kind === 'guest.leave') return [['guest.revoked', {}]]
    if (o.kind !== 'guest.send') return []
    if (owner.send === 'hold') { owner.waiting = o; return [] }
    return owner.send === 'take' ? reply(o, { ok: true, data: { turn: o.body.turn, chat: owner.chat } }) : reply(o, { ok: false, code: owner.send.refuse })
  }
  let service: GuestService
  const stagedListeners = new Set<(owner: string) => void>()
  const launch = () => {
    service?.stopAll()
    service = new GuestService({
      store: new GuestAccessStore(vault), mailboxFor: () => mailbox, deviceName: () => 'Mei’s PC', clock, requestWait: 5, uploadsRoot: root,
      onTurn: () => undefined, onRevoked: () => undefined, onOwners: () => undefined,
      onStaged: (inbox) => { for (const listener of [...stagedListeners]) listener(inbox) },
    })
    service.start()
    return service
  }
  launch()
  const safely = <T,>(run: () => T, otherwise: T) => { try { return run() } catch { return otherwise } }
  ;(window as unknown as { conduit: unknown }).conduit = {
    // A call's bar, never started here.
    wake: { onGuestHeard: () => () => undefined, guestListen: () => undefined, cancelDownload: () => undefined, stop: () => undefined, state: async () => null, status: async () => null, onState: () => () => undefined },
    guest: {
      onTurn: () => () => undefined, onOwners: () => () => undefined, onSendProgress: () => () => undefined,
      owners: async () => service.owners(), turns: async () => [], avatar: async () => null,
      page: (inbox: string, chat: string, before?: number) => outcome(() => service.page(inbox, chat, before)),
      send: (inbox: string, chat: string, bot: string, text: string, retryOf: string | null, uploads: string[], voice: { upload: string } | null, id: string) =>
        outcome(() => service.send(inbox, chat, bot, text, retryOf, uploads, voice, id)),
      stage: (inbox: string, name: string, mime: string, base64: string, to?: GuestStagePlace) => outcome(() => service.stage(inbox, name, mime, base64, to)),
      staged: async (inbox: string, chat: string, bot: string) => safely(() => service.staged(inbox, chat, bot), [] as GuestStagedRow[]),
      moveStaged: async (inbox: string, uploads: string[], chat: string, bot: string) => safely(() => service.moveStaged(inbox, uploads, chat, bot), undefined),
      unstage: async (inbox: string, upload: string) => safely(() => service.unstage(inbox, upload), undefined),
      onStaged: (listener: (owner: string) => void) => { stagedListeners.add(listener); return () => { stagedListeners.delete(listener) } },
    },
  }
  const folder = join(root, OWNER.inbox)
  return {
    owner, mailbox, clock, held, launch, folder,
    service: () => service,
    async join() {
      const { owner: name, ...rest } = testInvite()
      await service.join(`conduit://guest#${b64u(Buffer.from(JSON.stringify({ v: 1, owner: name ?? '', ...rest })))}`)
      await service.bots(OWNER.inbox)
    },
    sends: () => mailbox.sent.filter((s) => s.opened?.kind === 'guest.send').map((s) => s.opened!.body as { text: string; files?: { upload: string; name: string }[]; voice?: unknown }),
    answer(body: Record<string, unknown>) {
      const o = owner.waiting!
      owner.waiting = null
      mailbox.deliver('guest.reply', { req: o.body.req, ...body }, o.link)
    },
    files: () => (existsSync(folder) ? readdirSync(folder) : []),
  }
}
type Computer = ReturnType<typeof computer>

const open: (() => void)[] = []
afterEach(async () => {
  for (const close of open.splice(0)) close()
  // The box's words are this window's: a test starts as a new one.
  const path = '../src/renderer/src/state/guestUnsent.ts'
  const words = await import(/* @vite-ignore */ path) as typeof import('../src/renderer/src/state/guestUnsent')
  words.keepWordsOnlyFor([])
})

async function openChat(pc: Computer, chat: string | null = 'c_1', bot = 'furina', call?: 'classic' | 'live', strict = false) {
  const path = '../src/renderer/src/components/guest/GuestChat.tsx'
  const { GuestChat } = await import(/* @vite-ignore */ path) as { GuestChat: never }
  const owner = pc.service().owners()[0] as GuestOwner
  const row = owner.bots.find((b) => b.id === bot) ?? { id: bot, name: bot }
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  const element = createElement(GuestChat, { owner, bot: row, chat, shared: false, call } as never)
  await act(async () => root.render(strict ? createElement(StrictMode, null, element) : element))
  await wait(20)
  let closed = false
  const close = () => { if (!closed) act(() => root.unmount()); closed = true }
  open.push(close)
  const box = () => host.querySelector('textarea')!
  return {
    host, box, close,
    chips: () => [...host.querySelectorAll('.guest-staged-file .guest-file-name')].map((c) => c.textContent),
    unsent: () => [...host.querySelectorAll('.guest-unsent p')].map((p) => p.textContent),
    click: (within: string, label: string) => act(async () => {
      const button = [...host.querySelectorAll<HTMLButtonElement>(`${within} button`)].find((b) => b.textContent === label || b.getAttribute('aria-label') === label)
      if (!button) throw new Error(`no ${label}`)
      button.click()
    }),
    type: (value: string) => act(async () => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(box(), value)
      box().dispatchEvent(new Event('input', { bubbles: true }))
    }),
    enter: () => act(async () => { box().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })) }),
    async pick(...names: string[]) {
      const input = host.querySelector('input[type="file"]')!
      Object.defineProperty(input, 'files', { configurable: true, value: names.map((name) => new File([name], name)) })
      await act(async () => { input.dispatchEvent(new Event('change', { bubbles: true })) })
      await until(() => names.every((name) => host.textContent!.includes(name)), 'files kept')
    },
  }
}

describe("a guest's picked files", () => {
  it('are back when the chat is opened again and after a quit, on that chat only, and go once', async () => {
    const pc = computer()
    await pc.join()
    const first = await openChat(pc)
    await first.pick('menu.pdf', 'photo.jpg')
    first.close()

    const other = await openChat(pc, 'c_2')
    expect(other.chips()).toEqual([])
    other.close()
    const otherBot = await openChat(pc, 'c_1', 'zhongli')
    expect(otherBot.chips()).toEqual([])
    otherBot.close()

    pc.launch()
    const again = await openChat(pc)
    expect(again.chips()).toEqual(['menu.pdf', 'photo.jpg'])
    expect(pc.sends()).toHaveLength(0)
    await again.type('Here')
    await again.enter()
    await until(() => pc.sends().length === 1, 'sent')
    await until(() => again.chips().length === 0 && pc.files().length === 0, 'gone')
    expect(pc.sends()[0].files?.map((f) => f.name)).toEqual(['menu.pdf', 'photo.jpg'])
    again.close()

    pc.launch()
    expect((await openChat(pc)).chips()).toEqual([])
    await wait(50)
    expect(pc.sends()).toHaveLength(1)
  })

  it('stay removed once removed', async () => {
    const pc = computer()
    await pc.join()
    const chat = await openChat(pc)
    await chat.pick('menu.pdf', 'photo.jpg')
    await chat.click('.guest-staged', 'Remove menu.pdf')
    await until(() => pc.files().length === 1, 'deleted')
    chat.close()
    pc.launch()
    expect((await openChat(pc)).chips()).toEqual(['photo.jpg'])
  })

  it("follow a new chat to its id, and leave the next new chat's box empty", async () => {
    const pc = computer()
    await pc.join()
    const chat = await openChat(pc, null)
    pc.owner.send = 'hold'
    pc.owner.chat = 'c_9'
    await chat.type('Hello')
    await chat.enter()
    await until(() => pc.owner.waiting !== null, 'on its way')
    // Picked while the first message is still on its way: for the next one.
    await chat.pick('later.txt')
    pc.answer({ ok: true, data: { turn: pc.sends()[0], chat: 'c_9' } })
    await until(() => pc.service().staged(OWNER.inbox, 'c_9', 'furina').length === 1, 'moved')
    expect(chat.chips()).toEqual(['later.txt'])
    chat.close()
    expect((await openChat(pc, null)).chips()).toEqual([])
    expect((await openChat(pc, 'c_9')).chips()).toEqual(['later.txt'])
  })

  it('come back after a refusal, the chat closed or not, and are sent again only by the guest', async () => {
    const pc = computer()
    await pc.join()
    const chat = await openChat(pc)
    await chat.pick('menu.pdf')
    pc.owner.send = 'hold'
    await chat.enter()
    await until(() => pc.owner.waiting !== null, 'on its way')
    // On its way, it's in no box: another window can't send it too.
    const second = await openChat(pc)
    expect(second.chips()).toEqual([])
    chat.close()
    pc.answer({ ok: false, code: 'busy' })
    await until(() => second.chips().length === 1, 'back in the other window')
    second.close()
    expect((await openChat(pc)).chips()).toEqual(['menu.pdf'])
    expect(pc.sends()).toHaveLength(1)
  })

  it("sent just before a quit are never offered again", async () => {
    const pc = computer()
    await pc.join()
    const chat = await openChat(pc)
    await chat.pick('menu.pdf')
    pc.owner.send = 'hold'
    await chat.enter()
    await until(() => pc.owner.waiting !== null, 'on its way')
    expect(pc.files()).toHaveLength(1)
    chat.close()
    // The quit: the turn is saved with its files, their copies still here.
    pc.launch()
    expect((await openChat(pc)).chips()).toEqual([])
    expect(pc.files()).toEqual([])
  })

  it('two windows show the same files, and one file never goes in two messages', async () => {
    const pc = computer()
    await pc.join()
    const [a, b] = [await openChat(pc), await openChat(pc)]
    await a.pick('menu.pdf')
    await until(() => b.chips().length === 1, 'in both')
    const upload = pc.files()[0]
    pc.owner.send = 'hold'
    await a.enter()
    await until(() => pc.owner.waiting !== null, 'on its way')
    expect(b.chips()).toEqual([])
    expect(await outcome(() => pc.service().send(OWNER.inbox, 'c_1', 'furina', 'Again', null, [upload]))).toEqual({ ok: false, code: 'busy' })
    pc.answer({ ok: true, data: { turn: 't', chat: 'c_1' } })
    await until(() => pc.files().length === 0, 'gone')
    expect(pc.sends()).toHaveLength(1)
  })

  it('wait a day at most, and never more than ten', async () => {
    const pc = computer()
    await pc.join()
    const place = { chat: 'c_1', bot: 'furina' }
    // In any window: an eleventh is refused, not kept where nothing shows it.
    const keep = (i: number) => pc.service().stage(OWNER.inbox, `f${i}`, 'text/plain', 'YQ==', place)
    for (let i = 0; i < 10; i += 1) keep(i)
    expect(() => keep(10)).toThrow(expect.objectContaining({ code: 'too_many_files' }) as Error)
    expect(pc.files()).toHaveLength(10)
    expect(pc.service().staged(OWNER.inbox, 'c_1', 'furina')).toHaveLength(10)
    for (const upload of pc.files()) {
      const path = join(pc.folder, upload, 'state.json')
      const state = JSON.parse(readFileSync(path, 'utf8')) as { at: number }
      writeFileSync(path, JSON.stringify({ ...state, at: state.at - UPLOAD_TTL_MS - 1000 }))
    }
    expect(pc.service().staged(OWNER.inbox, 'c_1', 'furina')).toEqual([])
  })

  it("go with the bot's sharing, and aren't there when it's shared again", async () => {
    const pc = computer()
    await pc.join()
    const kept = await openChat(pc, 'c_2', 'zhongli')
    await kept.pick('kept.txt')
    const chat = await openChat(pc)
    await chat.pick('menu.pdf')
    pc.owner.bots = ['zhongli']
    await act(async () => { await pc.service().bots(OWNER.inbox) })
    await until(() => chat.chips().length === 0, 'gone from the open chat')
    expect(pc.files()).toHaveLength(1)
    // Read before the sharing ended, kept after: refused.
    const place = { chat: 'c_1', bot: 'furina' }
    const late = () => outcome(() => pc.service().stage(OWNER.inbox, 'late.txt', 'text/plain', 'YQ==', place))
    expect(await late()).toEqual({ ok: false, code: 'not_yours' })
    pc.owner.bots = ['furina', 'zhongli']
    await act(async () => { await pc.service().bots(OWNER.inbox) })
    expect(await late()).toEqual({ ok: false, code: 'not_yours' })
    chat.close()
    const again = await openChat(pc)
    expect(again.chips()).toEqual([])
    expect(kept.chips()).toEqual(['kept.txt'])
    await again.pick('new.txt')
    again.close()
    // A copy a quit kept from being deleted: of the sharing that's over, so never shown.
    const path = join(pc.folder, pc.files().find((f) => readFileSync(join(pc.folder, f, 'state.json'), 'utf8').includes('new.txt'))!, 'state.json')
    const { share, ...state } = JSON.parse(readFileSync(path, 'utf8')) as { share?: string }
    expect(share).toBeTruthy()
    pc.launch()
    expect(pc.service().staged(OWNER.inbox, 'c_1', 'furina')).toHaveLength(1)
    writeFileSync(path, JSON.stringify(state))
    expect(pc.service().staged(OWNER.inbox, 'c_1', 'furina')).toEqual([])
  })

  it('belong to the sign-in they were picked under, and leaving deletes them', async () => {
    const pc = computer()
    await pc.join()
    const chat = await openChat(pc)
    await chat.pick('menu.pdf')
    chat.close()
    const path = join(pc.folder, pc.files()[0], 'state.json')
    const state = JSON.parse(readFileSync(path, 'utf8')) as { device: string }
    // A copy an earlier sign-in with this owner left behind.
    writeFileSync(path, JSON.stringify({ ...state, device: 'dev_earlier' }))
    expect(pc.service().staged(OWNER.inbox, 'c_1', 'furina')).toEqual([])
    await pc.service().leave(OWNER.inbox)
    expect(existsSync(pc.folder)).toBe(false)
  })

  it('a refused recording is back as a voice message', async () => {
    const pc = computer()
    await pc.join()
    pc.service().stage(OWNER.inbox, 'Voice message.webm', 'audio/webm', 'YQ==', { chat: 'c_1', bot: 'furina', voice: true })
    pc.launch()
    const chat = await openChat(pc)
    expect(chat.chips()).toEqual(['Voice message.webm'])
    await chat.enter()
    await until(() => pc.sends().length === 1, 'sent')
    expect(pc.sends()[0].voice).toMatchObject({ name: 'Voice message.webm' })
    expect(pc.sends()[0].files).toBeUndefined()
  })
})

describe("a guest's refused words", () => {
  async function refusedWhileTyping() {
    const pc = computer()
    await pc.join()
    const chat = await openChat(pc)
    pc.owner.send = 'hold'
    await chat.type('First message')
    await chat.enter()
    await until(() => pc.owner.waiting !== null, 'on its way')
    await chat.type('Next one')
    chat.box().setSelectionRange(4, 4)
    pc.answer({ ok: false, code: 'busy' })
    await until(() => chat.unsent().length === 1, 'refused')
    return { pc, chat }
  }

  it('go back in an empty box', async () => {
    const pc = computer()
    await pc.join()
    const chat = await openChat(pc)
    pc.owner.send = { refuse: 'busy' }
    await chat.type('First message')
    await chat.enter()
    await until(() => chat.box().value === 'First message', 'back')
    expect(chat.unsent()).toEqual([])
    expect(pc.sends()).toHaveLength(1)
  })

  it('wait beside the next draft, which keeps its words and cursor and goes alone', async () => {
    const { pc, chat } = await refusedWhileTyping()
    expect(chat.box().value).toBe('Next one')
    expect(chat.box().selectionStart).toBe(4)
    expect(chat.unsent()).toEqual(['First message'])
    pc.owner.send = 'take'
    await chat.enter()
    await until(() => pc.sends().length === 2, 'sent')
    await wait(50)
    expect(pc.sends().map((s) => s.text)).toEqual(['First message', 'Next one'])
    expect(chat.box().value).toBe('')
    expect(chat.unsent()).toEqual(['First message'])
  })

  it('go back when asked, after the newer ones, and send nothing', async () => {
    const { pc, chat } = await refusedWhileTyping()
    await chat.click('.guest-unsent', 'Put back')
    expect(chat.box().value).toBe('Next one\n\nFirst message')
    expect(chat.unsent()).toEqual([])
    await wait(50)
    expect(pc.sends()).toHaveLength(1)
  })

  it('are gone when removed, the draft untouched', async () => {
    const { chat } = await refusedWhileTyping()
    await chat.click('.guest-unsent', 'Remove')
    expect(chat.unsent()).toEqual([])
    expect(chat.box().value).toBe('Next one')
  })

  it("are in the box when a chat closed meanwhile opens again, and in no other chat's", async () => {
    const pc = computer()
    await pc.join()
    const chat = await openChat(pc)
    // An older refused message waits beside the one this chat will refuse.
    const path = '../src/renderer/src/state/guestUnsent.ts'
    const words = await import(/* @vite-ignore */ path) as typeof import('../src/renderer/src/state/guestUnsent')
    const furina = pc.service().owners()[0].bots.find((b) => b.id === 'furina')!
    const place = { owner: OWNER.inbox, bot: 'furina', chat: 'c_1', ...(furina.share ? { share: furina.share } : {}) }
    words.keepUnsentWords(place, 'Older refused')
    pc.owner.send = 'hold'
    await chat.type('First message')
    await chat.enter()
    await until(() => pc.owner.waiting !== null, 'on its way')
    chat.close()
    pc.answer({ ok: false, code: 'busy' })
    await wait(50)
    // StrictMode runs the mount effect and its updaters twice: the refused words are taken once.
    const other = await openChat(pc, 'c_2', 'furina', undefined, true)
    expect([other.box().value, other.unsent()]).toEqual(['', []])
    const again = await openChat(pc, 'c_1', 'furina', undefined, true)
    expect([again.box().value, again.unsent()]).toEqual(['First message', ['Older refused']])
    expect(pc.sends()).toHaveLength(1)
  })

  it('of a second refusal go in the box alone, and both can be put back', async () => {
    const { pc, chat } = await refusedWhileTyping()
    pc.owner.send = { refuse: 'busy' }
    await chat.enter()
    await until(() => chat.box().value === 'Next one', 'back')
    expect(chat.unsent()).toEqual(['First message'])
    chat.close()
    const again = await openChat(pc)
    expect([again.box().value, again.unsent()]).toEqual(['Next one', ['First message']])
  })

  it('typed and not sent are there when the chat opens again, and gone once sent', async () => {
    const pc = computer()
    await pc.join()
    const chat = await openChat(pc)
    await chat.type('Half a thought')
    chat.close()
    const other = await openChat(pc, 'c_2')
    expect(other.box().value).toBe('')
    const again = await openChat(pc)
    expect(again.box().value).toBe('Half a thought')
    pc.owner.send = 'hold'
    await again.enter()
    again.close()
    expect((await openChat(pc)).box().value).toBe('')
    await until(() => pc.owner.waiting !== null, 'on its way')
    pc.answer({ ok: true, data: { turn: 't', chat: 'c_1' } })
    await wait(50)
    expect(pc.sends()).toHaveLength(1)
  })

  it('in the bot’s new chat stay there when what a Live call asks names its chat', async () => {
    const pc = computer()
    await pc.join()
    const next = await openChat(pc, null)
    await next.type('Another chat')
    await next.pick('for-it.txt')
    next.close()

    let deliver!: (event: { data: string }) => void
    const channel = { set onmessage(listener: typeof deliver) { deliver = listener } }
    const track = { enabled: true, stop: () => undefined }
    vi.stubGlobal('RTCPeerConnection', class {
      connectionState = 'connected'
      iceGatheringState = 'complete'
      localDescription = { sdp: 'v=0 offer' }
      addTrack() {}
      createDataChannel() { return channel }
      async createOffer() { return {} }
      async setLocalDescription() {}
      async setRemoteDescription() {}
      close() {}
    })
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia: async () => ({ getTracks: () => [track], getAudioTracks: () => [track] }) } })
    const marker = 'a'.repeat(64)
    const respond = pc.mailbox.respond
    pc.mailbox.respond = (o) => o.kind === 'guest.live' ? reply(o, { ok: true, data: { call: o.body.call, sdp: 'v=0 answer' } })
      : o.kind === 'guest.live.turn' ? reply(o, { ok: true, data: { turn: o.body.turn, chat: 'c_call' } })
        : o.kind.startsWith('guest.live') ? reply(o, { ok: true, data: {} }) : respond(o)
    Object.assign((window as unknown as { conduit: { guest: object } }).conduit.guest, {
      classicGrant: async () => ({ ok: true, value: marker }), onLiveOver: () => () => undefined,
      liveStart: (...args: Parameters<GuestService['liveStart']>) => outcome(() => pc.service().liveStart(...args)),
      liveOn: (...args: Parameters<GuestService['liveOn']>) => outcome(() => pc.service().liveOn(...args)),
      liveEnd: (...args: Parameters<GuestService['liveEnd']>) => outcome(() => pc.service().liveEnd(...args)),
      liveSend: (...args: Parameters<GuestService['liveSend']>) => outcome(() => pc.service().liveSend(...args)),
    })
    try {
      const call = await openChat(pc, null, 'furina', 'live')
      expect(call.chips()).toEqual([])
      await call.click('.guest-live', 'Call')
      await until(() => pc.mailbox.sent.some((s) => s.opened?.kind === 'guest.live'), 'the call starts')
      await wait(20)
      await act(async () => {
        for (const event of [{ type: 'session.started' }, { type: 'session.input_transcript.delta', delta: 'When is dinner?' },
          { type: 'session.delegation.created', delegation: { id: 'item_1', target: 'client' } }]) deliver({ data: JSON.stringify(event) })
      })
      const asked = () => pc.mailbox.sent.find((s) => s.opened?.kind === 'guest.live.turn')?.opened!.body
      await until(() => asked() !== undefined, 'the request goes')
      expect(asked()).toMatchObject({ text: 'When is dinner?', chat: 'new', delegation: 'item_1' })
      expect(asked()).not.toHaveProperty('files')
      await wait(50)
      await call.click('.guest-live', 'End call')
      call.close()
      const named = await openChat(pc, 'c_call')
      expect([named.box().value, named.chips()]).toEqual(['', []])
      const again = await openChat(pc, null)
      expect([again.box().value, again.chips()]).toEqual(['Another chat', ['for-it.txt']])
    } finally {
      vi.unstubAllGlobals()
      Reflect.deleteProperty(navigator, 'mediaDevices')
    }
  })

  it.each(['classic', 'live'] as const)('in the bot’s new chat stay there when a %s call, or a new chat closed earlier, gets its id', async (kind) => {
    const pc = computer()
    await pc.join()
    const first = await openChat(pc, null)
    pc.owner.send = 'hold'
    pc.owner.chat = 'c_9'
    await first.type('Hello')
    await first.enter()
    await until(() => pc.owner.waiting !== null, 'on its way')
    first.close()
    const next = await openChat(pc, null)
    await next.type('Another chat')
    await next.pick('for-it.txt')
    const call = await openChat(pc, null, 'furina', kind)
    expect(call.chips()).toEqual([])
    call.close()
    pc.answer({ ok: true, data: { turn: 't', chat: 'c_9' } })
    await wait(50)
    next.close()
    const named = await openChat(pc, 'c_9')
    expect([named.box().value, named.chips()]).toEqual(['', []])
    const again = await openChat(pc, null)
    expect([again.box().value, again.chips()]).toEqual(['Another chat', ['for-it.txt']])
  })

  it('go with the bot’s sharing, a refusal that comes later too', async () => {
    const path = '../src/renderer/src/state/guestUnsent.ts'
    const words = await import(/* @vite-ignore */ path) as typeof import('../src/renderer/src/state/guestUnsent')
    const place = { owner: 'i_a', bot: 'furina', chat: 'c_1' }
    const other = { ...place, bot: 'zhongli' }
    for (const p of [place, other]) {
      words.keepUnsentWords(p, 'First')
      words.keepUnsentWords(p, '  ')
      words.setBoxWords(p, 'Typed')
    }
    words.keepWordsOnlyFor([{ inbox: 'i_a', joined: true, bots: [{ id: 'zhongli' }] }])
    expect([words.unsentWords(place), words.boxWords(place)]).toEqual([[], ''])
    expect([words.unsentWords(other), words.boxWords(other)]).toEqual([['First'], 'Typed'])
    words.keepUnsentWords(place, 'Refused late')
    const again = { ...place, share: 's2' }
    expect(words.unsentWords(again)).toEqual([])
    words.keepWordsOnlyFor([{ inbox: 'i_a', joined: true, bots: [{ id: 'furina', share: 's2' }] }])
    expect([words.unsentWords(place), words.unsentWords(other), words.boxWords(other)]).toEqual([[], [], ''])
  })

  it('moveWords joins both the box and the refused words where they land', async () => {
    const path = '../src/renderer/src/state/guestUnsent.ts'
    const words = await import(/* @vite-ignore */ path) as typeof import('../src/renderer/src/state/guestUnsent')
    const from = { owner: 'i_move', bot: 'furina', chat: 'new' }
    const to = { owner: 'i_move', bot: 'furina', chat: 'c_9' }
    words.setBoxWords(from, 'Typed before')
    words.setBoxWords(to, 'Already in the box')
    words.keepUnsentWords(from, 'Refused before')
    words.keepUnsentWords(to, 'Refused after')
    words.moveWords(from, to)
    expect([words.boxWords(from), words.boxWords(to)]).toEqual(['', 'Already in the box\n\nTyped before'])
    expect([words.unsentWords(from), words.unsentWords(to)]).toEqual([[], ['Refused after', 'Refused before']])
  })
})
