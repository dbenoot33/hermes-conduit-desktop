// @vitest-environment happy-dom
import { act } from 'react'
import { beforeEach, describe, expect, it } from 'vitest'
import { renderHook, settle } from './hookHarness'
import { useChat } from '../src/renderer/src/state/useChat'
import { addChatNote } from '../src/renderer/src/state/chatNotes'
import { memoryLargeStore } from '../src/renderer/src/state/keptLarge'
import { saveTranscript, savedTranscript, setSavedChatStore } from '../src/renderer/src/state/savedTranscripts'
import { forgetTranscripts, keyOf } from '../src/renderer/src/state/transcriptCache'
import type { TranscriptItem } from '../src/renderer/src/state/transcript'

const HOST = 'https://h'
type Outcome = { ok: true; result: unknown } | { ok: false; error: string; code?: number; reason?: string }
let resume: (id: string) => Outcome | Promise<Outcome>
const chat = (id: string, text = `words of ${id}`): Outcome => ({
  ok: true,
  result: { session_id: `live-${id}`, stored_session_id: id, running: false, messages: [{ role: 'user', text, row_id: 1 }] }
})

beforeEach(() => {
  forgetTranscripts(HOST)
  setSavedChatStore(memoryLargeStore())
  resume = id => chat(id)
  ;(window as unknown as { conduit: unknown }).conduit = {
    platform: 'win32',
    rpcOutcome: async (method: string, params?: Record<string, unknown>) =>
      method === 'session.resume' ? resume(String(params?.session_id)) : { ok: false, error: 'not here', code: 404 },
    httpOutcome: async () => ({ ok: false, error: 'not here', code: 404 }),
    onEvent: () => () => undefined
  }
})

type Props = { id: string | null; connected: boolean }
const open = (props: Props) => renderHook(({ id, connected }: Props) => useChat(id, undefined, false, connected, false, undefined, HOST), props)
const texts = (hook: ReturnType<typeof open>) => hook.result().transcriptStore.get().items.map(i => ('text' in i ? i.text : i.kind))
async function until(done: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 400 && !done(); i++) await act(async () => new Promise(resolve => setTimeout(resolve, 10)))
  if (!done()) throw new Error(`never happened: ${what}`)
}
const saved = (text: string) => ({ items: [{ kind: 'user', key: 'row-1', text } as TranscriptItem], running: false })

describe('chats while Hermes can’t be reached (mcchung52, 2026-12-22)', () => {
  it('draw what this window had of them, and read again once it is back', async () => {
    const hook = open({ id: 's1', connected: true })
    await until(() => texts(hook).length === 1, 'the first chat')
    hook.rerender({ id: 's2', connected: true })
    await until(() => texts(hook)[0] === 'words of s2', 'the second chat')
    hook.rerender({ id: 's2', connected: false })
    expect(texts(hook)).toEqual(['words of s2'])
    hook.rerender({ id: 's1', connected: false })
    expect(texts(hook)).toEqual(['words of s1'])
    hook.rerender({ id: 's2', connected: false })
    expect(texts(hook)).toEqual(['words of s2'])
    resume = id => chat(id, 'newer words')
    hook.rerender({ id: 's2', connected: true })
    expect(texts(hook)).toEqual(['words of s2'])
    await until(() => texts(hook)[0] === 'newer words', 'the read after the drop')
    hook.unmount()
  })

  it('draw a note that came after the chat was left', async () => {
    const hook = open({ id: 'n1', connected: true })
    await until(() => texts(hook).length === 1, 'the first chat')
    hook.rerender({ id: 'n2', connected: true })
    await until(() => texts(hook)[0] === 'words of n2', 'the second chat')
    addChatNote(keyOf('n1', undefined, HOST), { text: 'the background answer', format: 'markdown' })
    hook.rerender({ id: 'n1', connected: false })
    expect(texts(hook)).toEqual(['words of n1', 'the background answer'])
    hook.unmount()
  })

  it('draw the saved copy when the app just started, and say so when there is none', async () => {
    await saveTranscript('s1', undefined, saved('from the last launch'), HOST)
    const hook = open({ id: 's1', connected: false })
    await until(() => texts(hook).length === 1, 'the saved copy')
    expect(texts(hook)).toEqual(['from the last launch'])
    expect(hook.result().error).toBeNull()
    hook.rerender({ id: 's9', connected: false })
    expect(texts(hook)).toEqual([])
    expect(hook.result().error).toBeNull()
    await until(() => hook.result().error !== null, 'the line that there is no connection')
    expect(hook.result().error).toBe('Not connected to Hermes.')
    hook.rerender({ id: 's9', connected: true })
    await until(() => texts(hook)[0] === 'words of s9', 'the chat once connected')
    expect(hook.result().error).toBeNull()
    hook.unmount()
  })

  it('are saved as they come to rest, without being left', async () => {
    const hook = open({ id: 's1', connected: true })
    await until(() => texts(hook).length === 1, 'the chat')
    let copy: string[] | undefined
    for (let i = 0; i < 40 && !copy; i++) {
      await act(async () => new Promise(resolve => setTimeout(resolve, 100)))
      copy = (await savedTranscript('s1', undefined, HOST))?.items.map(i => ('text' in i ? (i.text as string) : i.kind))
    }
    expect(copy).toEqual(['words of s1'])
    hook.unmount()
  }, 10_000)

  it('stay up when the connection goes as they open, and go when Hermes says the chat is gone', async () => {
    await saveTranscript('s1', undefined, saved('kept words'), HOST)
    const hook = open({ id: 's1', connected: false })
    await until(() => texts(hook).length === 1, 'the saved copy')
    resume = () => ({ ok: false, error: 'Not connected to Hermes.', reason: 'not_connected' })
    hook.rerender({ id: 's1', connected: true })
    await until(() => hook.result().error !== null, 'the failed read')
    expect(texts(hook)).toEqual(['kept words'])
    hook.rerender({ id: 's1', connected: false })
    await settle()
    expect(texts(hook)).toEqual(['kept words'])
    resume = () => ({ ok: false, error: 'session not found', code: 4001 })
    hook.rerender({ id: 's1', connected: true })
    await until(() => hook.result().chatGone, 'Hermes saying it is gone')
    expect(texts(hook)).toEqual([])
    hook.unmount()
    expect(await savedTranscript('s1', undefined, HOST)).toBeNull()
  })
})
