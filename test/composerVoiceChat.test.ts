// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { settle } from './hookHarness'
import { clearComposerHistory, recallStep } from '../src/renderer/src/state/composerHistory'
import { composerDrafts, draftStoreKey } from '../src/renderer/src/state/composerDrafts'

// A voice message goes to the chat Send was clicked in (Darren Mitchell's report, 2026-12-10): it was handed to the
// composer's chat only once Hermes had transcribed it, by when another chat could be shown in the same composer.
const recording = { blob: new Blob([new Uint8Array([1, 2, 3])], { type: 'audio/webm' }), mime: 'audio/webm', duration: 3 }
// Hermes' live words for the next recording (liveDictation.ts), or none: the upload's then.
let liveNext: Promise<string | null> | undefined
let uploads = 0
vi.mock('../src/renderer/src/state/useRecorder', () => ({
  useRecorder: () => ({
    recording: true,
    elapsed: 0,
    onLevel: () => () => undefined,
    error: null,
    start: async () => undefined,
    stop: async () => ({ ...recording, live: liveNext }),
    cancel: () => undefined,
    clearError: () => undefined
  })
}))
let hear: (words: string) => void = () => undefined
vi.mock('../src/renderer/src/state/voice', async original => ({
  ...(await original<typeof import('../src/renderer/src/state/voice')>()),
  transcribe: () => {
    uploads++
    return new Promise<string>(resolve => (hear = resolve))
  }
}))

// A limit a test lowers to see a recording over it; null keeps the real one.
let limitBytes: number | null = null
vi.mock('../src/renderer/src/state/attachments', async original => {
  const real = await original<typeof import('../src/renderer/src/state/attachments')>()
  return { ...real, attachmentLimitBytes: (megabytes?: number) => limitBytes ?? real.attachmentLimitBytes(megabytes) }
})

let roots: Root[] = []
beforeEach(() => {
  localStorage.clear()
  clearComposerHistory()
  ;(window as unknown as { conduit: unknown }).conduit = { platform: 'linux' }
})
afterEach(() => {
  limitBytes = null
  liveNext = undefined
  uploads = 0
  act(() => roots.forEach(root => root.unmount()))
  roots = []
  document.body.innerHTML = ''
  delete (window as unknown as { conduit?: unknown }).conduit
})

/** A send on a dashboard that doesn't write voice messages out itself: it has the composer transcribe the recording. */
const asks = (outcome: unknown) =>
  (...args: unknown[]) => {
    ;(args[2] as { voiceWords?: { arrival?: { hear: () => void } } } | undefined)?.voiceWords?.arrival?.hear()
    return outcome
  }

async function sendVoiceIn(chat: string, onSend: (...args: unknown[]) => unknown) {
  const path = '../src/renderer/src/components/Composer'
  const { Composer } = (await import(/* @vite-ignore */ path)) as { Composer: unknown }
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  roots.push(root)
  act(() =>
    root.render(
      createElement(Composer as never, {
        placeholder: 'Message',
        running: false,
        disabled: false,
        onSend,
        onStop: () => undefined,
        focusKey: chat,
        canAttach: true,
        voice: {}
      } as never)
    )
  )
  await settle()
  act(() => {
    host.querySelector('textarea')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true, cancelable: true }))
  })
  await settle()
  await new Promise(resolve => setTimeout(resolve, 20))
  await settle()
}

const recalled = (chat: string) => recallStep(draftStoreKey('', chat), '', -1, { start: 0, end: 0 })

describe('a voice message sent', () => {
  it('is offered again by Up once its words are heard, unless its send did not go', async () => {
    await sendVoiceIn('chat-a', asks(undefined))
    hear('meet at noon')
    await new Promise(resolve => setTimeout(resolve, 0))
    await settle()
    expect(recalled('chat-a')).toBe('meet at noon')

    await sendVoiceIn('chat-b', asks(Promise.resolve(false)))
    hear('cancel the order')
    await new Promise(resolve => setTimeout(resolve, 0))
    await settle()
    expect(recalled('chat-b')).toBeNull()
  })

  it('comes back to its chat\'s draft, recording and words, when its send did not go (desktop issue 1589)', async () => {
    // Chat C's composer is gone by the time the send is refused (a dashboard switch remounts the window's chats), so the
    // draft is kept for it, to meet again when it opens.
    await sendVoiceIn('chat-c', asks(Promise.resolve(false)))
    act(() => roots.forEach(root => root.unmount()))
    roots = []
    hear('call the plumber')
    await new Promise(resolve => setTimeout(resolve, 0))
    await settle()
    const kept = composerDrafts.peek(draftStoreKey('', 'chat-c'))
    expect(kept?.text).toBe('call the plumber')
    expect(kept?.attachments.map(a => ({ kind: a.kind, mime: a.mime }))).toEqual([{ kind: 'file', mime: 'audio/webm' }])

    // One that went leaves its chat's draft empty.
    await sendVoiceIn('chat-d', asks(Promise.resolve(true)))
    hear('all done')
    await new Promise(resolve => setTimeout(resolve, 0))
    await settle()
    expect(composerDrafts.peek(draftStoreKey('', 'chat-d'))).toBeNull()
  })

  it('takes the files attached here with it, and brings them back when it did not go (hermes-conduit 5631)', async () => {
    const receipt = { id: 'f-1', name: 'receipt.jpg', kind: 'image' as const, mime: 'image/jpeg', size: 3, base64: 'AAAA' }
    for (const went of [true, false]) {
      const key = draftStoreKey('', `chat-files-${went}`)
      composerDrafts.save(key, { text: '', attachments: [receipt], quotes: [] })
      const sent: { name: string }[][] = []
      await sendVoiceIn(`chat-files-${went}`, (...args) => {
        sent.push(args[1] as { name: string }[])
        return asks(Promise.resolve(went ? undefined : false))(...args)
      })
      hear('what is this')
      await new Promise(resolve => setTimeout(resolve, 0))
      await settle()
      act(() => roots.forEach(root => root.unmount()))
      roots = []
      expect(sent.map(files => files.length)).toEqual([2])
      expect(sent[0]![1]!.name).toBe('receipt.jpg')
      const kept = composerDrafts.peek(key)?.attachments ?? []
      expect(kept.filter(a => a.name === 'receipt.jpg')).toHaveLength(went ? 0 : 1)
    }
  })

  it('waits in its chat\'s draft when another chat opens while its audio is read, never lost', async () => {
    const path = '../src/renderer/src/components/Composer'
    const { Composer } = (await import(/* @vite-ignore */ path)) as { Composer: unknown }
    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    roots.push(root)
    const sendE = vi.fn((..._args: unknown[]) => undefined)
    const sendF = vi.fn((..._args: unknown[]) => undefined)
    const draw = (chat: string, onSend: typeof sendE) =>
      act(() =>
        root.render(
          createElement(Composer as never, {
            placeholder: 'Message',
            running: false,
            disabled: false,
            onSend,
            onStop: () => undefined,
            focusKey: chat,
            canAttach: true,
            voice: {}
          } as never)
        )
      )
    draw('chat-e', sendE)
    await settle()
    act(() => {
      host.querySelector('textarea')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true, cancelable: true }))
    })
    // Chat F opens before the recording has been read.
    draw('chat-f', sendF)
    await settle()
    await new Promise(resolve => setTimeout(resolve, 20))
    await settle()
    expect(sendE).not.toHaveBeenCalled()
    expect(sendF).not.toHaveBeenCalled()
    const kept = composerDrafts.peek(draftStoreKey('', 'chat-e'))
    expect(kept?.attachments.map(a => ({ kind: a.kind, mime: a.mime }))).toEqual([{ kind: 'file', mime: 'audio/webm' }])
    expect(composerDrafts.peek(draftStoreKey('', 'chat-f'))).toBeNull()
  })

  it('waits in its chat\'s draft over the limit too, saying it\'s too large, when another chat opens while its audio is read', async () => {
    limitBytes = 1
    const path = '../src/renderer/src/components/Composer'
    const { Composer } = (await import(/* @vite-ignore */ path)) as { Composer: unknown }
    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    roots.push(root)
    const sendE = vi.fn((..._args: unknown[]) => undefined)
    const sendF = vi.fn((..._args: unknown[]) => undefined)
    const draw = (chat: string, onSend: typeof sendE) =>
      act(() =>
        root.render(
          createElement(Composer as never, {
            placeholder: 'Message',
            running: false,
            disabled: false,
            onSend,
            onStop: () => undefined,
            focusKey: chat,
            canAttach: true,
            voice: {}
          } as never)
        )
      )
    draw('chat-g', sendE)
    await settle()
    act(() => {
      host.querySelector('textarea')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true, cancelable: true }))
    })
    // Chat F opens before the recording has been read.
    draw('chat-h', sendF)
    await settle()
    await new Promise(resolve => setTimeout(resolve, 20))
    await settle()
    expect(sendE).not.toHaveBeenCalled()
    expect(sendF).not.toHaveBeenCalled()
    const kept = composerDrafts.peek(draftStoreKey('', 'chat-g'))
    expect(kept?.attachments.map(a => ({ kind: a.kind, mime: a.mime }))).toEqual([{ kind: 'file', mime: 'audio/webm' }])
    expect(composerDrafts.peek(draftStoreKey('', 'chat-h'))).toBeNull()
    expect(host.textContent).toContain('This voice message is larger than')
  })

  it('is handed to its chat as Send is clicked, with its words following, never to a chat shown after', async () => {
    const path = '../src/renderer/src/components/Composer'
    const { Composer } = (await import(/* @vite-ignore */ path)) as { Composer: unknown }
    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    roots.push(root)
    const sendA = vi.fn(asks(undefined))
    const sendB = vi.fn((..._args: unknown[]) => undefined)
    const draw = (chat: string, onSend: (...args: unknown[]) => unknown) =>
      act(() =>
        root.render(
          createElement(Composer as never, {
            placeholder: 'Message',
            running: false,
            disabled: false,
            onSend,
            onStop: () => undefined,
            focusKey: chat,
            canAttach: true,
            voice: {}
          } as never)
        )
      )
    draw('chat-a', sendA)
    await settle()

    act(() => {
      host.querySelector('textarea')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true, cancelable: true }))
    })
    await settle()
    await new Promise(resolve => setTimeout(resolve, 20))
    await settle()

    // Handed to chat A before Hermes has heard it.
    expect(sendA).toHaveBeenCalledTimes(1)
    const [text, files, extras] = sendA.mock.calls[0] as [string, { kind: string }[], { voiceWords?: { seconds: number; words: Promise<string> } }]
    expect(text).toMatch(/^\[Voice message, 0:03\./)
    expect(files[0]?.kind).toBe('file')
    expect(extras.voiceWords?.seconds).toBe(3)

    // Chat B shown in the same composer, then the words come: they belong to chat A's send.
    draw('chat-b', sendB)
    await settle()
    hear('meet at noon')
    await expect(extras.voiceWords!.words).resolves.toBe('meet at noon')
    await settle()
    expect(sendB).not.toHaveBeenCalled()
    expect(sendA).toHaveBeenCalledTimes(1)
  })
})

describe('live words', () => {
  it('a voice message takes the words Hermes heard live, with no upload', async () => {
    liveNext = Promise.resolve('heard live')
    await sendVoiceIn('chat-live', asks(undefined))
    await new Promise(resolve => setTimeout(resolve, 0))
    await settle()
    expect(recalled('chat-live')).toBe('heard live')
    expect(uploads).toBe(0)
  })

  it('with no live words, the voice message sends the recording up', async () => {
    liveNext = Promise.resolve(null)
    await sendVoiceIn('chat-up', asks(undefined))
    expect(uploads).toBe(1)
    hear('uploaded words')
    await new Promise(resolve => setTimeout(resolve, 0))
    await settle()
    expect(recalled('chat-up')).toBe('uploaded words')
  })

  it('Dictate types the live words into its chat’s draft, with no upload', async () => {
    liveNext = Promise.resolve('typed live')
    const path = '../src/renderer/src/components/Composer'
    const { Composer } = (await import(/* @vite-ignore */ path)) as { Composer: unknown }
    const host = document.createElement('div')
    document.body.append(host)
    const root = createRoot(host)
    roots.push(root)
    act(() =>
      root.render(
        createElement(Composer as never, {
          placeholder: 'Message',
          running: false,
          disabled: false,
          onSend: () => undefined,
          onStop: () => undefined,
          focusKey: 'chat-dictate',
          canAttach: true,
          voice: {}
        } as never)
      )
    )
    await settle()
    act(() => {
      ;[...host.querySelectorAll('button')].find(button => button.textContent === 'Dictate')!.click()
    })
    await settle()
    await new Promise(resolve => setTimeout(resolve, 20))
    await settle()
    expect(uploads).toBe(0)
    expect(host.querySelector('textarea')!.value).toContain('typed live')
  })
})

describe('words Hermes writes as the message arrives', () => {
  it('are noted for recall, with no upload for them', async () => {
    await sendVoiceIn('chat-arrives', async (...args: unknown[]) => {
      const { arrival } = (args[2] as { voiceWords: { arrival: { live: Promise<string>; wrote: (words: string) => void } } }).voiceWords
      expect(await arrival.live).toBe('')
      arrival.wrote('written there')
      return true
    })
    await new Promise(resolve => setTimeout(resolve, 0))
    await settle()
    expect(recalled('chat-arrives')).toBe('written there')
    expect(uploads).toBe(0)
  })

  it('that never came leave the recording in its draft, with no words', async () => {
    await sendVoiceIn('chat-lost', async () => false)
    await new Promise(resolve => setTimeout(resolve, 0))
    await settle()
    expect(composerDrafts.peek(draftStoreKey('', 'chat-lost'))).toMatchObject({ text: '', attachments: [{ kind: 'file', mime: 'audio/webm' }] })
    expect(uploads).toBe(0)
  })
})
