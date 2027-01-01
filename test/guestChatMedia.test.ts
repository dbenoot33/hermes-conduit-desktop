// @vitest-environment happy-dom
/**
 * Guest access stage 3 in the guest chat: Attach and the mic only for owners whose plugin takes
 * files, a reply's pictures and cards, a placeholder per missing picture, and a card's follow-up
 * sent as a message.
 */
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { describe, expect, it } from 'vitest'
import { settle } from './hookHarness'

const sends: unknown[][] = []
const stages: unknown[][] = []
const saves: unknown[][] = []
const unstages: unknown[][] = []
const cancels: unknown[][] = []
let progressListener: ((event: unknown) => void) | null = null
let turnListener: ((event: unknown) => void) | null = null
let page: unknown = { messages: [], more: false }
let sendAnswer: () => Promise<unknown> = async () => ({ ok: true, value: { turn: 't1', chat: 'c_1' } })
let stageAnswer: (name: string) => Promise<unknown> = async (name) => ({ ok: true, value: { upload: '20261219-' + 'a'.repeat(32), name, size: 4, mime: 'image/png', kind: 'image' } })

;(window as unknown as { conduit: unknown }).conduit = {
  guest: {
    onTurn: (listener: (event: unknown) => void) => { turnListener = listener; return () => undefined },
    onOwners: () => () => undefined,
    owners: async () => [],
    turns: async () => [],
    page: async () => ({ ok: true, value: page }),
    send: (...args: unknown[]) => { sends.push(args); return sendAnswer() },
    cancelSend: async (...args: unknown[]) => { cancels.push(args) },
    stage: (...args: unknown[]) => { stages.push(args); return stageAnswer(args[1] as string) },
    unstage: async (...args: unknown[]) => { unstages.push(args) },
    onSendProgress: (listener: (event: unknown) => void) => { progressListener = listener; return () => undefined },
    file: async () => ({ kind: 'ready', url: 'conduit-file://gabc/file.png' }),
    avatar: async (_owner: string, bot: string) => (bot === 'furina' ? 'conduit-file://gface/avatar.png' : null),
    saveFile: async (...args: unknown[]) => { saves.push(args); return 'saved' },
    stop: async () => ({ ok: true, value: null }),
    answer: async () => ({ ok: true, value: null }),
    sync: async () => undefined,
  },
}

const ownerWith = (features: string[]) => ({ inbox: 'i_eric', ownerName: 'Eric', guestName: 'Mei', guestId: 'g_mei', bots: [{ id: 'furina', name: 'Furina' }], joined: true, features, notify: true })
const bot = { id: 'furina', name: 'Furina' }
const chatPath = '../src/renderer/src/components/guest/GuestChat.tsx'

async function mount(features: string[], chat: string | null = 'c_1') {
  const { GuestChat } = await import(/* @vite-ignore */ chatPath) as { GuestChat: never }
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  await act(async () => root.render(createElement(GuestChat, { owner: ownerWith(features), bot, chat, shared: false } as never)))
  await settle()
  return { host, unmount: () => act(() => root.unmount()) }
}

const label = (host: HTMLElement, name: string) => host.querySelector(`[aria-label="${name}"]`)

class FakeRecorder {
  static isTypeSupported = () => true
  state = 'inactive'
  mimeType = 'audio/webm'
  ondataavailable: ((event: { data: Blob }) => void) | null = null
  onstop: (() => void) | null = null
  start() { this.state = 'recording' }
  stop() {
    this.state = 'inactive'
    this.ondataavailable?.({ data: new Blob(['speech']) })
    this.onstop?.()
  }
}

function withMicrophone(granted: boolean) {
  const track = { stop() {} }
  ;(navigator as unknown as { mediaDevices: unknown }).mediaDevices = {
    getUserMedia: async () => {
      if (!granted) throw Object.assign(new Error('denied'), { name: 'NotAllowedError' })
      return { getTracks: () => [track] }
    },
  }
  class Context {
    sampleRate = 16000
    createMediaStreamSource() { return { connect() {} } }
    createAnalyser() { return { fftSize: 512, getByteTimeDomainData() {} } }
    close() { return Promise.resolve() }
  }
  ;(globalThis as unknown as { AudioContext: unknown }).AudioContext = Context
  ;(globalThis as unknown as { MediaRecorder: unknown }).MediaRecorder = FakeRecorder
  return () => {
    delete (globalThis as unknown as { MediaRecorder?: unknown }).MediaRecorder
    delete (globalThis as unknown as { AudioContext?: unknown }).AudioContext
  }
}

describe('guest chat media', () => {
  it('keeps the text composer without features', async () => {
    const { host, unmount } = await mount([])
    expect(label(host, 'Attach files')).toBeNull()
    expect(label(host, 'Record a voice message')).toBeNull()
    unmount()
  })

  it('shows attach and mic with files', async () => {
    const { host, unmount } = await mount(['files', 'push'])
    expect(label(host, 'Attach files')).not.toBeNull()
    expect(label(host, 'Record a voice message')).not.toBeNull()
    unmount()
  })

  it('draws a reply picture and a placeholder per missing picture', async () => {
    page = { messages: [{ id: 1, role: 'assistant', text: 'Here', at: 1, author: null, truncated: false,
      files: [{ file: 'f.' + '1'.repeat(32), name: 'chart.png', size: 10, mime: 'image/png', kind: 'image' }], cards: null, missingPictures: 2 }], more: false }
    const { host, unmount } = await mount(['files'])
    await settle()
    expect(host.querySelector('.guest-picture img')?.getAttribute('src')).toBe('conduit-file://gabc/file.png')
    expect(host.querySelectorAll('.guest-picture.missing')).toHaveLength(2)
    unmount()
    page = { messages: [], more: false }
  })

  it("opens a bot's file in Conduit's viewer and never runs it", async () => {
    const opened: unknown[] = []
    ;(window.conduit as unknown as { guest: Record<string, unknown> }).guest.openFile = async (...args: unknown[]) => { opened.push(args); return true }
    const realFetch = globalThis.fetch
    globalThis.fetch = (async () => new Response(new Uint8Array([104, 105]))) as typeof fetch
    page = { messages: [{ id: 1, role: 'assistant', text: 'Here', at: 1, author: null, truncated: false,
      files: [{ file: 'f.' + '3'.repeat(32), name: 'setup.exe', size: 10, mime: 'application/octet-stream', kind: 'file' }], cards: null, missingPictures: 0 }], more: false }
    const { host, unmount } = await mount(['files'])
    await settle()
    await act(async () => (host.querySelector('button.guest-file') as HTMLButtonElement).click())
    await settle()
    expect(opened).toHaveLength(0)
    expect(document.querySelector('.file-viewer[role="dialog"]')).not.toBeNull()
    saves.length = 0
    const save = [...host.querySelectorAll('button')].find((b) => b.textContent === 'Download') as HTMLButtonElement
    await act(async () => save.click())
    expect(saves[0]?.[1]).toMatchObject({ name: 'setup.exe' })
    unmount()
    document.querySelectorAll('.file-viewer').forEach((n) => n.closest('[data-over-window]')?.remove() ?? n.remove())
    globalThis.fetch = realFetch
    page = { messages: [], more: false }
  })

  it('sends a card follow-up as a message', async () => {
    sends.length = 0
    page = { messages: [{ id: 1, role: 'assistant', text: '', at: 1, author: null, truncated: false, files: [],
      cards: { markdown: 'Steps: 9,000', next: ['Show me more'] }, missingPictures: 0 }], more: false }
    const { host, unmount } = await mount(['files'])
    const chip = [...host.querySelectorAll('button.chip')].find((b) => b.textContent === 'Show me more') as HTMLButtonElement | undefined
    // A markdown-only board still offers its follow-ups.
    expect(chip).toBeTruthy()
    await act(async () => chip!.click())
    await settle()
    expect(sends[0]?.[3]).toBe('Show me more')
    unmount()
    page = { messages: [], more: false }
  })

  it('holds send while a file is still staging, then sends it', async () => {
    sends.length = 0
    let release: (() => void) | null = null
    stageAnswer = (name) => new Promise((resolve) => { release = () => resolve({ ok: true, value: { upload: '20261219-' + 'b'.repeat(32), name, size: 4, mime: 'image/png', kind: 'image' } }) })
    const { host, unmount } = await mount(['files'])
    const input = host.querySelector('input[type="file"]') as HTMLInputElement
    const file = new File([new Uint8Array([1, 2, 3, 4])], 'menu.png', { type: 'image/png' })
    Object.defineProperty(input, 'files', { value: [file], configurable: true })
    await act(async () => input.dispatchEvent(new Event('change', { bubbles: true })))
    await settle()
    const send = host.querySelector('button.guest-send') as HTMLButtonElement
    expect(send.disabled).toBe(true)
    await act(async () => release!())
    await settle()
    expect((host.querySelector('button.guest-send') as HTMLButtonElement).disabled).toBe(false)
    await act(async () => (host.querySelector('button.guest-send') as HTMLButtonElement).click())
    await settle()
    expect(sends[0]?.[5]).toEqual(['20261219-' + 'b'.repeat(32)])
    unmount()
  })

  it('refuses an eleventh file', async () => {
    stageAnswer = async (name) => ({ ok: true, value: { upload: '20261219-' + 'c'.repeat(32), name, size: 4, mime: 'image/png', kind: 'image' } })
    stages.length = 0
    const { host, unmount } = await mount(['files'])
    const input = host.querySelector('input[type="file"]') as HTMLInputElement
    const files = Array.from({ length: 11 }, (_, i) => new File([new Uint8Array([i])], `p${i}.png`, { type: 'image/png' }))
    Object.defineProperty(input, 'files', { value: files, configurable: true })
    await act(async () => input.dispatchEvent(new Event('change', { bubbles: true })))
    await settle()
    expect(stages).toHaveLength(0)
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('10')
    unmount()
  })

  it('a refused send puts its files back first, and they count against the cap while it runs', async () => {
    sends.length = 0
    let n = 0
    stageAnswer = async (name) => ({ ok: true, value: { upload: '20261219-' + String(n++).padStart(32, '0'), name, size: 4, mime: 'image/png', kind: 'image' } })
    let refuse: (() => void) | null = null
    sendAnswer = () => new Promise((resolve) => { refuse = () => resolve({ ok: false, code: 'busy' }) })
    const { host, unmount } = await mount(['files'])
    const input = host.querySelector('input[type="file"]') as HTMLInputElement
    const pick = async (names: string[]) => {
      Object.defineProperty(input, 'files', { value: names.map((name) => new File([new Uint8Array([1])], name, { type: 'image/png' })), configurable: true })
      await act(async () => input.dispatchEvent(new Event('change', { bubbles: true })))
      await settle()
    }
    await pick(['first.png', 'second.png'])
    await act(async () => (host.querySelector('button.guest-send') as HTMLButtonElement).click())
    await settle()
    expect(sends).toHaveLength(1)
    // Nine more while the two are out would make eleven once they come back.
    await pick(Array.from({ length: 9 }, (_, i) => `more${i}.png`))
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('10')
    expect(host.querySelectorAll('.guest-staged-file')).toHaveLength(0)
    await pick(['meanwhile.png'])
    await act(async () => refuse!())
    await settle()
    const names = [...host.querySelectorAll('.guest-staged-file')].map((chip) => chip.textContent)
    expect(names).toHaveLength(3)
    expect(names[0]).toContain('first.png')
    expect(names[1]).toContain('second.png')
    expect(names[2]).toContain('meanwhile.png')
    unmount()
    sendAnswer = async () => ({ ok: true, value: { turn: 't1', chat: 'c_1' } })
  })

  it('shows a bot picture once fetched and the starter face before', async () => {
    const facesPath = '../src/renderer/src/components/guest/GuestBotFaces.tsx'
    const { GuestBotFaces } = await import(/* @vite-ignore */ facesPath) as { GuestBotFaces: never }
    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    const bots = [{ id: 'furina', name: 'Furina', avatar: { file: 'f.' + '2'.repeat(32), revision: 'png:1:2' } }, { id: 'zhongli', name: 'Zhongli' }]
    await act(async () => root.render(createElement(GuestBotFaces, { bots, owner: 'i_eric' } as never)))
    await settle()
    expect(host.querySelector('img.guest-face')?.getAttribute('src')).toBe('conduit-file://gface/avatar.png')
    expect(host.querySelectorAll('span.guest-face')).toHaveLength(1)
    act(() => root.unmount())
  })

  it('a refused voice send keeps its recording in the box to send again', async () => {
    const restore = withMicrophone(true)
    sends.length = 0
    unstages.length = 0
    stageAnswer = async (name) => ({ ok: true, value: { upload: '20261219-' + 'd'.repeat(32), name, size: 4, mime: 'audio/webm', kind: 'audio' } })
    sendAnswer = async () => ({ ok: false, code: 'busy' })
    try {
      const { host, unmount } = await mount(['files'])
      await act(async () => (label(host, 'Record a voice message') as HTMLButtonElement).click())
      await settle()
      expect(label(host, 'Send voice message')).not.toBeNull()
      await act(async () => (label(host, 'Send voice message') as HTMLButtonElement).click())
      await settle()
      expect(sends).toHaveLength(1)
      expect(sends[0]?.[6]).toEqual({ upload: '20261219-' + 'd'.repeat(32) })
      expect(unstages).toHaveLength(0)
      expect(host.querySelectorAll('.guest-staged-file')).toHaveLength(1)
      // Sent again from the box, it still goes as a voice message, not a file.
      await act(async () => (host.querySelector('button.guest-send') as HTMLButtonElement).click())
      await settle()
      expect(sends).toHaveLength(2)
      expect(sends[1]?.[5]).toEqual([])
      expect(sends[1]?.[6]).toEqual({ upload: '20261219-' + 'd'.repeat(32) })
      unmount()
    } finally {
      restore()
      sendAnswer = async () => ({ ok: true, value: { turn: 't1', chat: 'c_1' } })
    }
  })

  it('a newer voice send replaces an older refused recording', async () => {
    const restore = withMicrophone(true)
    sends.length = 0
    unstages.length = 0
    const uploads = ['20261219-' + 'e'.repeat(32), '20261219-' + 'f'.repeat(32)]
    let n = 0
    stageAnswer = async (name) => ({ ok: true, value: { upload: uploads[n++], name, size: 4, mime: 'audio/webm', kind: 'audio' } })
    sendAnswer = async () => ({ ok: false, code: 'busy' })
    try {
      const { host, unmount } = await mount(['files'])
      const record = async () => {
        await act(async () => (label(host, 'Record a voice message') as HTMLButtonElement).click())
        await settle()
        await act(async () => (label(host, 'Send voice message') as HTMLButtonElement).click())
        await settle()
      }
      await record()
      expect(host.querySelectorAll('.guest-staged-file')).toHaveLength(1)
      sendAnswer = async () => ({ ok: true, value: { turn: 't1', chat: 'c_1' } })
      await record()
      expect(sends).toHaveLength(2)
      expect(sends[1]?.[6]).toEqual({ upload: uploads[1] })
      // The refused one is let go instead of riding on the next message.
      expect(unstages).toEqual([['i_eric', uploads[0]]])
      expect(host.querySelectorAll('.guest-staged-file')).toHaveLength(0)
      unmount()
    } finally {
      restore()
      sendAnswer = async () => ({ ok: true, value: { turn: 't1', chat: 'c_1' } })
    }
  })

  it('shows a file send’s progress with Cancel, which cancels it', async () => {
    cancels.length = 0
    sends.length = 0
    let finish: ((value: unknown) => void) | null = null
    sendAnswer = () => new Promise((resolve) => { finish = resolve })
    try {
      const { host, unmount } = await mount(['files'])
      const area = host.querySelector('textarea')!
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
      await act(async () => {
        setter.call(area, 'Hi')
        area.dispatchEvent(new Event('input', { bubbles: true }))
      })
      await act(async () => (host.querySelector('button.guest-send') as HTMLButtonElement).click())
      await settle()
      expect(sends).toHaveLength(1)
      const sendId = sends[0]?.[7] as string
      expect(typeof sendId).toBe('string')
      // Another send's progress doesn't show in this chat.
      await act(async () => progressListener?.({ owner: 'i_eric', sendId: 'other', done: 1, total: 4, name: 'other.png' }))
      await settle()
      expect(host.querySelector('.guest-sending')).toBeNull()
      await act(async () => progressListener?.({ owner: 'i_eric', sendId, done: 1, total: 4, name: 'menu.png' }))
      await settle()
      expect(host.querySelector('.guest-sending')?.textContent).toContain('Sending menu.png… 25%')
      const cancel = [...host.querySelectorAll('button')].find((b) => b.textContent === 'Cancel') as HTMLButtonElement
      await act(async () => cancel.click())
      expect(cancels).toEqual([['i_eric', sendId]])
      await act(async () => progressListener?.({ owner: 'i_eric', sendId, done: 4, total: 4, name: 'menu.png' }))
      await settle()
      expect(host.querySelector('.guest-sending')).toBeNull()
      await act(async () => finish!({ ok: true, value: { turn: 't1', chat: 'c_1' } }))
      await settle()
      unmount()
    } finally {
      sendAnswer = async () => ({ ok: true, value: { turn: 't1', chat: 'c_1' } })
    }
  })

  it('a second submit while one send is in flight is ignored', async () => {
    sends.length = 0
    let finish: ((value: unknown) => void) | null = null
    sendAnswer = () => new Promise((resolve) => { finish = resolve })
    try {
      const { host, unmount } = await mount(['files'])
      const area = host.querySelector('textarea')!
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
      await act(async () => {
        setter.call(area, 'Hi Furina')
        area.dispatchEvent(new Event('input', { bubbles: true }))
      })
      await act(async () => {
        const button = host.querySelector('button.guest-send') as HTMLButtonElement
        button.click()
        button.click()
      })
      await settle()
      expect(sends).toHaveLength(1)
      await act(async () => finish!({ ok: true, value: { turn: 't1', chat: 'c_1' } }))
      await settle()
      expect(host.querySelector('textarea')!.value).toBe('')
      unmount()
    } finally {
      sendAnswer = async () => ({ ok: true, value: { turn: 't1', chat: 'c_1' } })
    }
  })

  it('a remounted chat sends with a new send id', async () => {
    sends.length = 0
    sendAnswer = async () => ({ ok: true, value: { turn: 't1', chat: 'c_1' } })
    const sendDraft = async (host: HTMLElement, text: string) => {
      const area = host.querySelector('textarea')!
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
      await act(async () => {
        setter.call(area, text)
        area.dispatchEvent(new Event('input', { bubbles: true }))
      })
      await act(async () => (host.querySelector('button.guest-send') as HTMLButtonElement).click())
      await settle()
    }
    const first = await mount(['files'], 'c_4')
    await sendDraft(first.host, 'One')
    first.unmount()
    const second = await mount(['files'], 'c_5')
    await sendDraft(second.host, 'Two')
    second.unmount()
    expect(sends).toHaveLength(2)
    expect(sends[0]?.[7]).not.toBe(sends[1]?.[7])
  })

  it('a second refused recording replaces the first and unstages it', async () => {
    const restore = withMicrophone(true)
    sends.length = 0
    unstages.length = 0
    let n = 0
    const ids = ['e'.repeat(32), 'f'.repeat(32)]
    stageAnswer = async (name) => ({ ok: true, value: { upload: '20261219-' + ids[n++], name, size: 4, mime: 'audio/webm', kind: 'audio' } })
    sendAnswer = async () => ({ ok: false, code: 'busy' })
    try {
      const { host, unmount } = await mount(['files'], 'c_3')
      for (let i = 0; i < 2; i++) {
        await act(async () => (label(host, 'Record a voice message') as HTMLButtonElement).click())
        await settle()
        await act(async () => (label(host, 'Send voice message') as HTMLButtonElement).click())
        await settle()
      }
      expect(host.querySelectorAll('.guest-staged-file')).toHaveLength(1)
      expect(unstages).toEqual([['i_eric', '20261219-' + ids[0]]])
      unmount()
    } finally {
      restore()
      sendAnswer = async () => ({ ok: true, value: { turn: 't1', chat: 'c_1' } })
    }
  })

  it('an in-flight voice send counts against the cap, so files attached meanwhile cannot overflow it', async () => {
    const restore = withMicrophone(true)
    sends.length = 0
    unstages.length = 0
    let n = 0
    stageAnswer = async (name) => {
      const isVoice = name.endsWith('.webm')
      return { ok: true, value: { upload: '20261219-' + String(n++).padStart(32, '0'), name, size: 4, mime: isVoice ? 'audio/webm' : 'image/png', kind: isVoice ? 'audio' : 'image' } }
    }
    let refuse: (() => void) | null = null
    sendAnswer = () => new Promise((resolve) => { refuse = () => resolve({ ok: false, code: 'busy' }) })
    try {
      const { host, unmount } = await mount(['files'], 'c_6')
      const input = host.querySelector('input[type="file"]') as HTMLInputElement
      const pick = async (names: string[]) => {
        Object.defineProperty(input, 'files', { value: names.map((name) => new File([new Uint8Array([1])], name, { type: 'image/png' })), configurable: true })
        await act(async () => input.dispatchEvent(new Event('change', { bubbles: true })))
        await settle()
      }
      await act(async () => (label(host, 'Record a voice message') as HTMLButtonElement).click())
      await settle()
      await act(async () => (label(host, 'Send voice message') as HTMLButtonElement).click())
      await settle()
      expect(sends).toHaveLength(1)
      // Ten files while the voice is in flight would make eleven once it is restored: refused.
      await pick(Array.from({ length: 10 }, (_, i) => `more${i}.png`))
      expect(host.querySelector('[role="alert"]')?.textContent).toContain('10')
      expect(host.querySelectorAll('.guest-staged-file')).toHaveLength(0)
      // Nine fit alongside the in-flight voice.
      await pick(Array.from({ length: 9 }, (_, i) => `fit${i}.png`))
      expect(host.querySelectorAll('.guest-staged-file')).toHaveLength(9)
      // The refused voice comes back, making ten staged items; one more is refused.
      await act(async () => refuse!())
      await settle()
      expect(host.querySelectorAll('.guest-staged-file')).toHaveLength(10)
      expect([...host.querySelectorAll('.guest-staged-file')].some((chip) => chip.textContent?.includes('voice-message-'))).toBe(true)
      await pick(['eleventh.png'])
      expect(host.querySelector('[role="alert"]')?.textContent).toContain('10')
      expect(host.querySelectorAll('.guest-staged-file')).toHaveLength(10)
      unmount()
    } finally {
      restore()
      sendAnswer = async () => ({ ok: true, value: { turn: 't1', chat: 'c_1' } })
    }
  })

  it('a submit while a voice is still staging keeps both counts against the cap', async () => {
    const restore = withMicrophone(true)
    sends.length = 0
    stages.length = 0
    let n = 0
    let finishStage: (() => void) | null = null
    stageAnswer = (name) => {
      if (name.endsWith('.webm')) {
        return new Promise((resolve) => {
          finishStage = () => resolve({ ok: true, value: { upload: '20261219-' + 'e'.repeat(32), name, size: 4, mime: 'audio/webm', kind: 'audio' } })
        })
      }
      return Promise.resolve({ ok: true, value: { upload: '20261219-' + String(n++).padStart(32, '0'), name, size: 4, mime: 'image/png', kind: 'image' } })
    }
    let refuse: (() => void) | null = null
    sendAnswer = () => new Promise((resolve) => { refuse = () => resolve({ ok: false, code: 'busy' }) })
    try {
      const { host, unmount } = await mount(['files'], 'c_7')
      const input = host.querySelector('input[type="file"]') as HTMLInputElement
      const pick = async (names: string[]) => {
        Object.defineProperty(input, 'files', { value: names.map((name) => new File([new Uint8Array([1])], name, { type: 'image/png' })), configurable: true })
        await act(async () => input.dispatchEvent(new Event('change', { bubbles: true })))
        await settle()
      }
      await pick(['a.png', 'b.png', 'c.png', 'd.png', 'e.png'])
      expect(host.querySelectorAll('.guest-staged-file')).toHaveLength(5)
      // Record a voice; its stage is still in flight when the five files go out.
      await act(async () => (label(host, 'Record a voice message') as HTMLButtonElement).click())
      await settle()
      await act(async () => (label(host, 'Send voice message') as HTMLButtonElement).click())
      await settle()
      expect(sends).toHaveLength(0)
      await act(async () => (host.querySelector('button.guest-send') as HTMLButtonElement).click())
      await settle()
      expect(sends).toHaveLength(1)
      // The voice stage lands while the five files are out: its send is refused (one send at a time),
      // so it joins the box, and its count must not be taken off the five in flight.
      await act(async () => finishStage!())
      await settle()
      expect(host.querySelectorAll('.guest-staged-file')).toHaveLength(1)
      // Five files in flight plus the recording leave room for four more, not five.
      await pick(['f.png', 'g.png', 'h.png', 'i.png', 'j.png'])
      expect(host.querySelector('[role="alert"]')?.textContent).toContain('10')
      expect(host.querySelectorAll('.guest-staged-file')).toHaveLength(1)
      // When the files are refused, the box holds the five files and the recording: six, not eleven.
      await act(async () => refuse!())
      await settle()
      expect(host.querySelectorAll('.guest-staged-file')).toHaveLength(6)
      unmount()
    } finally {
      restore()
      sendAnswer = async () => ({ ok: true, value: { turn: 't1', chat: 'c_1' } })
      stageAnswer = async (name) => ({ ok: true, value: { upload: '20261219-' + 'a'.repeat(32), name, size: 4, mime: 'image/png', kind: 'image' } })
    }
  })

  it('a refused voice recording is dropped when the box is already full', async () => {
    const restore = withMicrophone(true)
    sends.length = 0
    stages.length = 0
    unstages.length = 0
    let n = 0
    stageAnswer = async (name) => {
      const isVoice = name.endsWith('.webm')
      return { ok: true, value: { upload: '20261219-' + String(n++).padStart(32, '0'), name, size: 4, mime: isVoice ? 'audio/webm' : 'image/png', kind: isVoice ? 'audio' : 'image' } }
    }
    sendAnswer = async () => ({ ok: false, code: 'busy' })
    try {
      const { host, unmount } = await mount(['files'], 'c_8')
      const input = host.querySelector('input[type="file"]') as HTMLInputElement
      const files = Array.from({ length: 10 }, (_, i) => new File([new Uint8Array([1])], `p${i}.png`, { type: 'image/png' }))
      Object.defineProperty(input, 'files', { value: files, configurable: true })
      await act(async () => input.dispatchEvent(new Event('change', { bubbles: true })))
      await settle()
      expect(host.querySelectorAll('.guest-staged-file')).toHaveLength(10)
      const voiceUpload = '20261219-' + String(n).padStart(32, '0')
      await act(async () => (label(host, 'Record a voice message') as HTMLButtonElement).click())
      await settle()
      await act(async () => (label(host, 'Send voice message') as HTMLButtonElement).click())
      await settle()
      expect(sends).toHaveLength(1)
      // Ten files are already staged: the refused recording is unstaged instead of making eleven.
      expect(host.querySelectorAll('.guest-staged-file')).toHaveLength(10)
      expect(host.querySelector('[role="alert"]')?.textContent).toContain('10')
      expect(unstages).toContainEqual(['i_eric', voiceUpload])
      // The next send carries the ten files and no voice.
      await act(async () => (host.querySelector('button.guest-send') as HTMLButtonElement).click())
      await settle()
      expect(sends[1]?.[5]).toHaveLength(10)
      expect(sends[1]?.[6]).toBeNull()
      unmount()
    } finally {
      restore()
      sendAnswer = async () => ({ ok: true, value: { turn: 't1', chat: 'c_1' } })
      stageAnswer = async (name) => ({ ok: true, value: { upload: '20261219-' + 'a'.repeat(32), name, size: 4, mime: 'image/png', kind: 'image' } })
    }
  })

  it('drops a refused recording when a file send in flight would bring the box to eleven', async () => {
    const restore = withMicrophone(true)
    sends.length = 0
    unstages.length = 0
    let n = 0
    stageAnswer = async (name) => {
      const isVoice = name.endsWith('.webm')
      return { ok: true, value: { upload: '20261219-' + String(n++).padStart(32, '0'), name, size: 4, mime: isVoice ? 'audio/webm' : 'image/png', kind: isVoice ? 'audio' : 'image' } }
    }
    let refuse: (() => void) | null = null
    sendAnswer = () => new Promise((resolve) => { refuse = () => resolve({ ok: false, code: 'busy' }) })
    try {
      const { host, unmount } = await mount(['files'], 'c_10')
      const input = host.querySelector('input[type="file"]') as HTMLInputElement
      const pick = async (names: string[]) => {
        Object.defineProperty(input, 'files', { value: names.map((name) => new File([new Uint8Array([1])], name, { type: 'image/png' })), configurable: true })
        await act(async () => input.dispatchEvent(new Event('change', { bubbles: true })))
        await settle()
      }
      await pick(['first.png'])
      // Start recording before the send; the mic would refuse to start while it is in flight.
      await act(async () => (label(host, 'Record a voice message') as HTMLButtonElement).click())
      await settle()
      // One file goes out; nine more fill the box while it is in flight.
      await act(async () => (host.querySelector('button.guest-send') as HTMLButtonElement).click())
      await settle()
      expect(sends).toHaveLength(1)
      await pick(Array.from({ length: 9 }, (_, i) => `fit${i}.png`))
      expect(host.querySelectorAll('.guest-staged-file')).toHaveLength(9)
      // The voice is refused while the one file is still out; if it came back, that file's refusal would make eleven.
      const voiceUpload = '20261219-' + String(n).padStart(32, '0')
      await act(async () => (label(host, 'Send voice message') as HTMLButtonElement).click())
      await settle()
      expect(host.querySelector('[role="alert"]')?.textContent).toContain('10')
      expect(unstages).toContainEqual(['i_eric', voiceUpload])
      // The file's refusal restores it: ten files, no voice.
      await act(async () => refuse!())
      await settle()
      expect(host.querySelectorAll('.guest-staged-file')).toHaveLength(10)
      expect([...host.querySelectorAll('.guest-staged-file')].some((chip) => chip.textContent?.includes('voice-message-'))).toBe(false)
      unmount()
    } finally {
      restore()
      sendAnswer = async () => ({ ok: true, value: { turn: 't1', chat: 'c_1' } })
      stageAnswer = async (name) => ({ ok: true, value: { upload: '20261219-' + 'a'.repeat(32), name, size: 4, mime: 'image/png', kind: 'image' } })
    }
  })

  it('counts a file still staging when a refused voice would overflow the cap', async () => {
    const restore = withMicrophone(true)
    sends.length = 0
    unstages.length = 0
    let n = 0
    let finishFile: (() => void) | null = null
    stageAnswer = (name) => {
      if (name.endsWith('.webm')) return Promise.resolve({ ok: true, value: { upload: '20261219-' + 'e'.repeat(32), name, size: 4, mime: 'audio/webm', kind: 'audio' } })
      if (name === 'tenth.png') {
        return new Promise((resolve) => {
          finishFile = () => resolve({ ok: true, value: { upload: '20261219-' + String(n++).padStart(32, '0'), name, size: 4, mime: 'image/png', kind: 'image' } })
        })
      }
      return Promise.resolve({ ok: true, value: { upload: '20261219-' + String(n++).padStart(32, '0'), name, size: 4, mime: 'image/png', kind: 'image' } })
    }
    sendAnswer = async () => ({ ok: false, code: 'busy' })
    try {
      const { host, unmount } = await mount(['files'], 'c_9')
      const input = host.querySelector('input[type="file"]') as HTMLInputElement
      const pick = async (names: string[]) => {
        Object.defineProperty(input, 'files', { value: names.map((name) => new File([new Uint8Array([1])], name, { type: 'image/png' })), configurable: true })
        await act(async () => input.dispatchEvent(new Event('change', { bubbles: true })))
        await settle()
      }
      await pick(['p1.png', 'p2.png', 'p3.png', 'p4.png', 'p5.png', 'p6.png', 'p7.png', 'p8.png', 'p9.png'])
      expect(host.querySelectorAll('.guest-staged-file')).toHaveLength(9)
      // The tenth file is still being staged when the voice send is refused.
      await pick(['tenth.png'])
      await act(async () => (label(host, 'Record a voice message') as HTMLButtonElement).click())
      await settle()
      await act(async () => (label(host, 'Send voice message') as HTMLButtonElement).click())
      await settle()
      // Nine staged plus the one still staging leave no room for the recording.
      expect(host.querySelector('[role="alert"]')?.textContent).toContain('10')
      expect(unstages).toContainEqual(['i_eric', '20261219-' + 'e'.repeat(32)])
      await act(async () => finishFile!())
      await settle()
      // The tenth file lands; the recording did not come back.
      expect(host.querySelectorAll('.guest-staged-file')).toHaveLength(10)
      expect([...host.querySelectorAll('.guest-staged-file')].some((chip) => chip.textContent?.includes('voice-message-'))).toBe(false)
      unmount()
    } finally {
      restore()
      sendAnswer = async () => ({ ok: true, value: { turn: 't1', chat: 'c_1' } })
      stageAnswer = async (name) => ({ ok: true, value: { upload: '20261219-' + 'a'.repeat(32), name, size: 4, mime: 'image/png', kind: 'image' } })
    }
  })

  it('the mic stays while a reply runs mid-recording, and a denied mic says why', async () => {
    const restore = withMicrophone(true)
    try {
      const { host, unmount } = await mount(['files'])
      await act(async () => (label(host, 'Record a voice message') as HTMLButtonElement).click())
      await settle()
      const snapshot = { turn: 't_run', text: '', tools: [], prompts: [], openPrompt: null, lastContiguous: 0, state: { kind: 'arriving' } }
      await act(async () => turnListener?.({ owner: 'i_eric', chat: 'c_1', bot: 'furina', text: 'Hi', sentAt: Date.now() / 1000, retryOf: null, gone: false, snapshot }))
      await settle()
      expect(label(host, 'Send voice message')).not.toBeNull()
      unmount()
    } finally {
      restore()
    }
    const restoreDenied = withMicrophone(false)
    try {
      const { host, unmount } = await mount(['files'], 'c_2')
      await act(async () => (label(host, 'Record a voice message') as HTMLButtonElement).click())
      await settle()
      expect(host.querySelector('[role="alert"]')?.textContent).toContain("can't use the microphone")
      unmount()
    } finally {
      restoreDenied()
    }
  })
})
