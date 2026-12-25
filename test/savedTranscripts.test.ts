import { beforeEach, describe, expect, it } from 'vitest'
import { memoryLargeStore, type LargeStore } from '../src/renderer/src/state/keptLarge'
import {
  SAVED_CHATS,
  SAVED_CHAT_CHARS,
  chatToSave,
  forgetSavedTranscript,
  forgetSavedTranscriptHosts,
  saveTranscript,
  savedTranscript,
  setSavedChatStore
} from '../src/renderer/src/state/savedTranscripts'
import type { TranscriptItem, TranscriptState } from '../src/renderer/src/state/transcript'

const A = 'https://a.example'
const B = 'https://b.example'
const reply = (text: string, key = text) => ({ kind: 'assistant', key, text, at: 1 }) as TranscriptItem
const state = (...texts: string[]): TranscriptState => ({ items: texts.map(t => reply(t)), running: false })
const texts = (s: TranscriptState | null) => s?.items.map(i => ('text' in i ? i.text : i.kind)) ?? null

let store: LargeStore
beforeEach(() => {
  store = memoryLargeStore()
  setSavedChatStore(store)
})

describe('chats saved on this computer', () => {
  it('open again after a restart, each dashboard and profile its own', async () => {
    await saveTranscript('s1', undefined, state('here'), A)
    await saveTranscript('s1', undefined, state('there'), B)
    // The app started again on the same storage.
    setSavedChatStore(store)
    expect(texts(await savedTranscript('s1', 'default', A))).toEqual(['here'])
    expect(texts(await savedTranscript('s1', undefined, B))).toEqual(['there'])
    expect(await savedTranscript('s1', 'zhongli', A)).toBeNull()
  })

  it('keep nothing running, no bytes, and what was saved when there is nothing to draw', async () => {
    await saveTranscript(
      's1',
      undefined,
      {
        running: true,
        items: [
          { kind: 'user', key: 'u', text: 'look', attachments: [{ kind: 'image', value: '/tmp/a.png', preview: 'data:image/png;base64,AAAA' }] } as TranscriptItem,
          { kind: 'assistant', key: 'a', text: 'Looking', at: 1, streaming: true } as TranscriptItem
        ]
      },
      A
    )
    await saveTranscript('s1', undefined, { items: [], running: false }, A)
    const saved = await savedTranscript('s1', undefined, A)
    expect(saved?.running).toBe(false)
    expect(saved?.items).toEqual([
      { kind: 'user', key: 'u', text: 'look', attachments: [{ kind: 'image', value: '/tmp/a.png' }] },
      { kind: 'assistant', key: 'a', text: 'Looking', at: 1, streaming: false }
    ])
  })

  it('keep a long chat’s newest rows', () => {
    const third = 'x'.repeat(SAVED_CHAT_CHARS / 3)
    const kept = chatToSave({ running: false, items: ['a', 'b', 'c', 'd'].map(k => reply(third, k)) })
    expect(kept?.items.map(i => i.key)).toEqual(['c', 'd'])
  })

  it('leave out a row too long on its own, and keep the rest', () => {
    const kept = chatToSave({ running: false, items: [reply('one', 'a'), reply('x'.repeat(SAVED_CHAT_CHARS), 'b')] })
    expect(kept?.items.map(i => i.key)).toEqual(['a'])
  })

  it('let the chat saved longest ago go past the limit, on its own dashboard only', async () => {
    await saveTranscript('there', undefined, state('there'), B)
    for (let i = 0; i <= SAVED_CHATS; i++) {
      await saveTranscript(`s${i}`, undefined, state(String(i)), A)
      await store.put(`${A}\ndefault\ns${i}\nat`, i)
    }
    // Past the limit once more: s0 went with the save above it, s1 goes now.
    await saveTranscript('new', undefined, state('new'), A)
    expect(await savedTranscript('s1', undefined, A)).toBeNull()
    expect(texts(await savedTranscript('s2', undefined, A))).toEqual(['2'])
    expect(texts(await savedTranscript('new', undefined, A))).toEqual(['new'])
    expect(texts(await savedTranscript('there', undefined, B))).toEqual(['there'])
    expect((await store.keys()).filter(k => k.startsWith(`${A}\n`))).toHaveLength(SAVED_CHATS * 2)
  })

  it('go with a deleted chat, and with a dashboard no longer saved', async () => {
    void saveTranscript('s1', undefined, state('one'), A)
    await forgetSavedTranscript('s1', undefined, A)
    expect(await savedTranscript('s1', undefined, A)).toBeNull()
    await saveTranscript('s2', undefined, state('two'), A)
    await saveTranscript('s3', undefined, state('three'), B)
    await forgetSavedTranscriptHosts([A, B])
    await forgetSavedTranscriptHosts([A])
    // Its chat was still on screen.
    await saveTranscript('s3', undefined, state('three'), B)
    expect(await savedTranscript('s3', undefined, B)).toBeNull()
    expect(texts(await savedTranscript('s2', undefined, A))).toEqual(['two'])
  })
})
