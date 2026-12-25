import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { TranscriptStore } from '../src/renderer/src/state/transcriptStore'
import { lastFailureOf, lastReplyOf, readableReplyOf, revealedKey, settledReplyOf } from '../src/renderer/src/state/transcriptReads'
import { emptyTranscript, type TranscriptItem } from '../src/renderer/src/state/transcript'

describe('the open chat’s transcript store (desktop#212)', () => {
  it('tells its readers of a new state, not of the same one again', () => {
    const store = new TranscriptStore(emptyTranscript)
    const heard = vi.fn()
    const off = store.subscribe(heard)
    store.set(emptyTranscript)
    expect(heard).not.toHaveBeenCalled()
    const next = { ...emptyTranscript, running: true }
    store.set(next)
    expect(heard).toHaveBeenCalledTimes(1)
    expect(store.get()).toBe(next)
    off()
    store.set(emptyTranscript)
    expect(heard).toHaveBeenCalledTimes(1)
  })
})

describe('what the window reads from the transcript', () => {
  const items = (...rows: [string, string, string?][]) => rows.map(([kind, text, key]) => ({ kind, text, key: key ?? `${kind}-${text}` }) as TranscriptItem)

  it('the reply to your last message, once it has words', () => {
    expect(lastReplyOf(items(['user', 'hi'], ['assistant', 'Hello']))).toBe('Hello')
    expect(lastReplyOf(items(['user', 'hi'], ['assistant', 'Hello'], ['user', 'more']))).toBeNull()
    expect(lastReplyOf(items(['user', 'hi'], ['assistant', 'Hello'], ['assistant', '  ']))).toBe('Hello')
  })

  it('keeps display progress notes out of automatic reply reads, while explicit readback sees them (iOS #5109)', () => {
    const user = (key: string, text: string) => ({ kind: 'user', key, text }) as TranscriptItem
    const answer = (key: string, text: string) => ({ kind: 'assistant', key, text, streaming: false }) as TranscriptItem
    const note = (key: string, text: string, of = 'row-1') => ({ kind: 'assistant', key, text, commentaryOf: of, streaming: false }) as TranscriptItem
    const failure = (key: string, text: string) => ({ kind: 'notice', key, text, tone: 'error' }) as TranscriptItem

    // A turn that ended on a note only: explicit readback sees the note, automatic speech gets no reply.
    const noteOnly = [user('u1', 'Check'), note('n1', 'Checking')]
    expect(lastReplyOf(noteOnly)).toBe('Checking')
    expect(settledReplyOf(noteOnly)).toBeNull()
    expect(lastFailureOf(noteOnly)).toBeNull()

    // A note after the final answer doesn't hide or replace the answer.
    const afterFinal = [user('u1', 'Hi'), answer('a1', 'Hello'), note('n1', 'Checking', 'row-2')]
    expect(settledReplyOf(afterFinal)).toBe('Hello')
    expect(lastReplyOf(afterFinal)).toBe('Checking')
    expect(lastFailureOf(afterFinal)).toBeNull()

    // A note after a failure doesn't suppress the failure notice.
    const afterFailure = [user('u1', 'Hi'), failure('f1', "That request couldn't run."), note('n1', 'Checking', 'row-3')]
    expect(settledReplyOf(afterFailure)).toBeNull()
    expect(lastReplyOf(afterFailure)).toBe('Checking')
    expect(lastFailureOf(afterFailure)).toBe("That request couldn't run.")
    expect(lastFailureOf([user('u1', 'Hi'), note('n1', 'Checking'), failure('f1', "That request couldn't run.")])).toBe("That request couldn't run.")

    // A newer user message still starts a new turn.
    expect(settledReplyOf([...afterFinal, user('u2', 'Again')])).toBeNull()

    // Explicit readback keeps a completed display note, but not a display note still streaming.
    expect(readableReplyOf(afterFinal)).toBe('Checking')
    expect(readableReplyOf([user('u1', 'Hi'), answer('a1', 'Hello'), { ...note('n1', 'Checking'), streaming: true } as TranscriptItem])).toBe('Hello')
    expect(readableReplyOf([user('u1', 'Hi'), { ...note('n1', 'Checking'), streaming: true } as TranscriptItem])).toBeNull()
  })

  it('automatic Read Aloud reads the settled reply, not a display note (desktop#2227)', () => {
    const app = readFileSync(join(__dirname, '../src/renderer/src/App.tsx'), 'utf8')
    expect(app).toContain('const reply = settledReplyOf(transcriptStore.get().items)')
    expect(app).not.toContain('lastReplyOf(transcriptStore.get().items)')
  })

  it('the item of the message Show in Chat names, else the last one before it', () => {
    const rows = items(['user', 'a', 'row-3'], ['assistant', 'b', 'row-7'], ['assistant', 'c', 'live-1'])
    expect(revealedKey(rows, 7)).toBe('row-7')
    expect(revealedKey(rows, 5)).toBe('row-3')
    expect(revealedKey(rows, 2)).toBeNull()
  })
})
