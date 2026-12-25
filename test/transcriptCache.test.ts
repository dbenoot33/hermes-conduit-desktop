import { beforeEach, describe, expect, it } from 'vitest'
import { forgetOlderPages, forgetTranscript, forgetTranscriptHosts, forgetTranscripts, hasKeptTranscript, keepReadAhead, keepTranscript, keptOlderAt, keptTranscript, TRANSCRIPT_CACHE_SIZE } from '../src/renderer/src/state/transcriptCache'
import type { TranscriptState } from '../src/renderer/src/state/transcript'

const state = (text: string, extra: Partial<TranscriptState> = {}): TranscriptState => ({
  items: [{ kind: 'assistant', key: text, text, at: 1 } as TranscriptState['items'][number]],
  running: false,
  ...extra
})

const A = 'https://a.example'
const B = 'https://b.example'
beforeEach(() => [undefined, A, B].forEach(host => forgetTranscripts(host)))

describe('the transcripts kept for coming back', () => {
  it('keeps each dashboard’s chats apart, so switching back draws its chat at once', () => {
    const here = state('here')
    const there = state('there')
    keepTranscript('s1', 'zhongli', here, 'https://a.example')
    keepTranscript('s1', 'zhongli', there, 'https://b.example')
    expect(keptTranscript('s1', 'zhongli', 'https://a.example')).toBe(here)
    expect(keptTranscript('s1', 'zhongli', 'https://b.example')).toBe(there)
    expect(keptTranscript('s1', 'zhongli')).toBeNull()
  })

  it('forgets only one dashboard’s chats, and keeps six for each', () => {
    const there = state('there')
    keepTranscript('s1', undefined, state('here'), A)
    keepTranscript('s1', undefined, there, B)
    forgetTranscripts(A)
    expect(keptTranscript('s1', undefined, A)).toBeNull()
    expect(keptTranscript('s1', undefined, B)).toBe(there)
    for (let i = 0; i < TRANSCRIPT_CACHE_SIZE + 2; i++) keepTranscript(`a${i}`, undefined, state(String(i)), A)
    expect(keptTranscript('s1', undefined, B)).toBe(there)
    expect(keptTranscript('a0', undefined, A)).toBeNull()
    expect(keptTranscript('a2', undefined, A)).not.toBeNull()
  })

  it('keeps a dropped dashboard’s chats without the pages read back in them, and lets a deleted one go', () => {
    const here = state('here')
    keepTranscript('s1', undefined, here, A, { offset: 40, more: true })
    keepTranscript('s1', undefined, state('there'), B, { offset: 40, more: true })
    forgetOlderPages(A)
    expect(keptTranscript('s1', undefined, A)).toBe(here)
    expect(keptOlderAt('s1', undefined, A)).toBeNull()
    expect(keptOlderAt('s1', undefined, B)).toEqual({ offset: 40, more: true })
    forgetTranscript('s1', undefined, A)
    expect(hasKeptTranscript('s1', undefined, A)).toBe(false)
    expect(hasKeptTranscript('s1', undefined, B)).toBe(true)
  })

  it('lets a dashboard no longer saved take its chats with it', () => {
    const kept = state('kept')
    keepTranscript('s1', undefined, kept, A)
    keepTranscript('s1', undefined, state('gone'), B)
    keepReadAhead('s2', undefined, state('ahead kept'), A)
    keepReadAhead('s2', undefined, state('ahead gone'), B)
    forgetTranscriptHosts([A])
    expect(keptTranscript('s1', undefined, A)).toBe(kept)
    expect(keptTranscript('s1', undefined, B)).toBeNull()
    expect(hasKeptTranscript('s2', undefined, A)).toBe(true)
    expect(hasKeptTranscript('s2', undefined, B)).toBe(false)
  })

  it('moves a read-ahead copy to the chats left when it is opened (#634)', () => {
    const early = state('early')
    keepReadAhead('s1', undefined, early, A)
    expect(keptTranscript('s1', undefined, A)).toBe(early)
    // Kept as a chat opened now, so more reads ahead can't push it out.
    for (let i = 0; i < 10; i++) keepReadAhead(`r${i}`, undefined, state(`r${i}`), A)
    expect(keptTranscript('s1', undefined, A)).toBe(early)
  })

  it('gives back a chat as it was left, per profile', () => {
    const a = state('a')
    keepTranscript('s1', undefined, a)
    expect(keptTranscript('s1', 'default')).toBe(a)
    expect(keptTranscript('s1', 'work')).toBeNull()
  })

  it('keeps a chat left mid-turn as its rows, not running, and nothing with no rows to draw (desktop#612)', () => {
    keepTranscript('s1', undefined, state('a', { running: true }))
    expect(keptTranscript('s1', undefined)?.running).toBe(false)
    keepTranscript('s2', undefined, state('b'))
    keepTranscript('s2', undefined, state('c', { running: true }))
    expect(keptTranscript('s2', undefined)?.items.map(i => i.key)).toEqual(['c'])
    keepTranscript('s3', undefined, { items: [{ kind: 'user', key: 'u', text: 'hi', pending: true } as TranscriptState['items'][number]], running: false })
    expect(keptTranscript('s3', undefined)).toBeNull()
    keepTranscript('s4', undefined, { items: [], running: false })
    expect(keptTranscript('s4', undefined)).toBeNull()
  })

  it('lets the least recently opened go past its size', () => {
    for (let i = 0; i <= TRANSCRIPT_CACHE_SIZE; i++) keepTranscript(`s${i}`, undefined, state(String(i)))
    expect(keptTranscript('s0', undefined)).toBeNull()
    expect(keptTranscript('s1', undefined)).not.toBeNull()
    keepTranscript('new', undefined, state('n'))
    expect(keptTranscript('s1', undefined)).not.toBeNull()
    expect(keptTranscript('s2', undefined)).toBeNull()
  })
})

describe('pages read back before a chat was left (desktop#540)', () => {
  it('keeps where they reached with the transcript, and lets it go with it', () => {
    keepTranscript('long', undefined, state('paged'), A, { offset: 1500, more: true })
    expect(keptOlderAt('long', undefined, A)).toEqual({ offset: 1500, more: true })
    expect(keptOlderAt('long', undefined, B)).toBeNull()
    keepTranscript('long', undefined, state('read again'), A)
    expect(keptOlderAt('long', undefined, A)).toBeNull()
    keepTranscript('long', undefined, state('paged'), A, { offset: 1500, more: false })
    keepTranscript('long', undefined, state('running', { running: true }), A, { offset: 2000, more: true })
    expect(keptOlderAt('long', undefined, A)).toBeNull()
    keepTranscript('long', undefined, state('paged'), A, { offset: 1500, more: false })
    forgetTranscripts(A)
    expect(keptOlderAt('long', undefined, A)).toBeNull()
  })
})
