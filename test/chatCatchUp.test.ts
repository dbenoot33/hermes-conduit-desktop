import { describe, expect, it } from 'vitest'
import { catchUpStep, drawFromElsewhere, messageStartingTurn, newestRowId, readOver, readUntilAnswered, startsElsewhere, tipOf } from '../src/renderer/src/state/chatCatchUp'
import { addPendingUser, applyEvent, emptyTranscript, fromHistory, olderPagesOf, prependOlder, type TranscriptState, type UserItem } from '../src/renderer/src/state/transcript'

describe('tipOf', () => {
  it('is the newest row id, whatever order the rows come in', () => {
    expect(tipOf([{ role: 'user', row_id: 4 }, { role: 'assistant', row_id: 9 }, { role: 'tool', row_id: 7 }])).toBe(9)
  })

  it('is null when no row carries an id', () => {
    expect(tipOf([{ role: 'user' }, { role: 'assistant', row_id: null }])).toBeNull()
    expect(tipOf([])).toBeNull()
    expect(tipOf(undefined)).toBeNull()
  })
})

describe('newestRowId', () => {
  it('asks for one row of the chat, in its profile, and reads the id the REST route names `id`', async () => {
    const paths: string[] = []
    const http = async (_method: 'GET', path: string) => {
      paths.push(path)
      return { messages: [{ role: 'assistant', id: 41 }] }
    }
    expect(await newestRowId(http, 'chat a', 'work')).toBe(41)
    expect(paths).toEqual(['/api/sessions/chat%20a/messages?order=latest&limit=1&include_compacted=true&inline_images=false&profile=work'])
  })

  it('names no profile for the default one, and answers null for a chat with no rows', async () => {
    const paths: string[] = []
    const http = async (_method: 'GET', path: string) => {
      paths.push(path)
      return { messages: [] }
    }
    expect(await newestRowId(http, 'c', 'default')).toBeNull()
    expect(paths[0]).not.toContain('profile=')
  })
})

describe('catchUpStep', () => {
  it('reads the chat again when a row it never drew was stored by another process', () => {
    expect(catchUpStep(12, 10, false)).toBe('reload')
  })

  it('takes the rows a turn followed here stored as drawn', () => {
    expect(catchUpStep(12, 10, true)).toBe('adopt')
  })

  it('does nothing when the newest row is one it drew', () => {
    expect(catchUpStep(10, 10, false)).toBe('none')
    expect(catchUpStep(9, 10, true)).toBe('none')
  })

  it('only learns the newest row when it knew none (a chat made here, an older Hermes)', () => {
    expect(catchUpStep(12, null, false)).toBe('adopt')
    expect(catchUpStep(null, 10, false)).toBe('none')
    expect(catchUpStep(null, null, true)).toBe('none')
  })
})

describe('readOver', () => {
  const row = (key: string, pending = false) => ({ kind: 'user' as const, key, text: key, at: 0, ...(pending ? { pending } : {}) })

  it('says a chat at rest can be read again', () => {
    expect(readOver({ ...emptyTranscript, items: [row('row-1')] })).toBe(false)
  })

  it('leaves a running turn, a message in the dock and a send on its way alone', () => {
    expect(readOver({ ...emptyTranscript, running: true })).toBe(true)
    expect(readOver({ ...emptyTranscript, held: [{ admission: 'a1', item: row('q1') }] })).toBe(true)
    expect(readOver({ ...emptyTranscript, items: [row('u1', true)] })).toBe(true)
  })
})

describe('olderPagesOf', () => {
  const note = { kind: 'notice' as const, key: 'long-chat', text: 'long', tone: 'info' as const }
  const rows = (...ids: number[]) => ids.map(id => ({ kind: 'user' as const, key: `row-${id}`, text: String(id), at: 0 }))

  it('keeps the pages read above the newest page, and lands them under the note', () => {
    const kept = { ...emptyTranscript, items: [note, ...rows(1, 2, 3, 4)] }
    const fresh = { ...emptyTranscript, items: [note, ...rows(3, 4, 5)] }
    const pages = olderPagesOf(kept, fresh)
    expect(pages.map(item => item.key)).toEqual(['row-1', 'row-2'])
    expect(prependOlder(fresh, pages).items.map(item => item.key)).toEqual(['long-chat', 'row-1', 'row-2', 'row-3', 'row-4', 'row-5'])
  })

  it('keeps nothing of a chat with no pages read, or one the new page no longer reaches', () => {
    expect(olderPagesOf({ ...emptyTranscript, items: rows(3, 4) }, { ...emptyTranscript, items: rows(3, 4, 5) })).toEqual([])
    expect(olderPagesOf({ ...emptyTranscript, items: rows(1, 2) }, { ...emptyTranscript, items: rows(8, 9) })).toEqual([])
  })
})

describe('a turn another app started (hermes-conduit 3553)', () => {
  const earlier = fromHistory([
    { role: 'user', text: 'Earlier', row_id: 1 },
    { role: 'assistant', text: 'Earlier reply', row_id: 2 }
  ])
  const chat: TranscriptState = { ...emptyTranscript, items: earlier }

  it('is a start with nothing of this window on its way', () => {
    expect(startsElsewhere(chat)).toBe(true)
    expect(startsElsewhere(addPendingUser(chat, 'mine'))).toBe(false)
    expect(startsElsewhere({ ...chat, running: true })).toBe(false)
  })

  it('reads the newest stored message, when nothing replied after it', () => {
    const rows = [
      { role: 'user', text: 'Earlier', row_id: 1 },
      { role: 'assistant', text: 'Earlier reply', row_id: 2 },
      { role: 'user', text: 'From my phone', row_id: 3 }
    ]
    expect(messageStartingTurn(rows)).toMatchObject({ kind: 'user', text: 'From my phone', key: 'row-3' })
    expect(messageStartingTurn([...rows, { role: 'tool', content: 'ok', row_id: 4 }])).toMatchObject({ key: 'row-3' })
    // Its turn's message isn't stored yet: the newest is an earlier turn's, answered.
    expect(messageStartingTurn([...rows, { role: 'assistant', row_id: 4, display_commentary: ['Checking'] }])).toMatchObject({ key: 'row-3' })
    expect(messageStartingTurn(rows.slice(0, 2))).toBeNull()
    expect(messageStartingTurn([])).toBeNull()
  })

  it('draws it where the turn began, above the reply already streaming', () => {
    const started = applyEvent(applyEvent(chat, { type: 'message.start' }), { type: 'message.delta', payload: { text: 'Sure' } })
    const item = messageStartingTurn([{ role: 'user', text: 'From my phone', row_id: 3 }]) as UserItem
    const drawn = drawFromElsewhere(started, item, 2)
    expect(drawn).not.toBe('shown')
    expect(drawn).not.toBe('notYet')
    const state = drawn as TranscriptState
    expect(state.items.map(i => i.kind)).toEqual(['user', 'assistant', 'user', 'assistant'])
    expect(state.items[2]).toMatchObject({ text: 'From my phone', key: 'row-3' })
    expect(state.turnFrom).toBe(3)
    // Once drawn, it's never drawn again.
    expect(drawFromElsewhere(state, item, 2)).toBe('shown')
  })

  it('leaves a message the chat drew before this turn, or sent itself a moment before', () => {
    const item = messageStartingTurn([{ role: 'user', text: 'Earlier', row_id: 1 }]) as UserItem
    expect(drawFromElsewhere({ ...chat, items: earlier.slice(1) }, item, 2)).toBe('notYet')
    const sent = messageStartingTurn([{ role: 'user', text: 'Call  words', row_id: 5 }]) as UserItem
    const live = applyEvent(chat, { type: 'user.message', payload: { text: 'Call words' } })
    expect(drawFromElsewhere(live, sent, 2)).toBe('shown')
    const notes = fromHistory([{ role: 'assistant', row_id: 6, display_commentary: ['Checking'] }])
    expect(drawFromElsewhere({ ...live, items: [...live.items, ...notes] }, sent, 2)).toBe('shown')
  })
})

describe('readUntilAnswered', () => {
  it('reads again after the wait a read answers, as when the turn-end read meets a catch-up read in flight', async () => {
    const answers: Array<number | null> = [1_500, 1_500, null]
    const waits: number[] = []
    let reads = 0
    const queued: Array<() => void> = []
    readUntilAnswered(
      async () => {
        reads++
        return answers.shift() ?? null
      },
      () => true,
      (again, ms) => {
        waits.push(ms)
        queued.push(again)
      }
    )
    for (let i = 0; i < 5; i++) {
      await Promise.resolve()
      await Promise.resolve()
      queued.shift()?.()
    }
    expect(reads).toBe(3)
    expect(waits).toEqual([1_500, 1_500])
  })

  it('stops once the read is no longer wanted, as when the chat closes during a wait', async () => {
    let wanted = true
    let reads = 0
    const queued: Array<() => void> = []
    readUntilAnswered(
      async () => {
        reads++
        return 1_500
      },
      () => wanted,
      again => queued.push(again)
    )
    await Promise.resolve()
    await Promise.resolve()
    expect(reads).toBe(1)
    wanted = false
    queued.shift()?.()
    await Promise.resolve()
    expect(reads).toBe(1)
    expect(queued).toEqual([])
  })

  it('stops on a read that fails, leaving no rejection unhandled', async () => {
    const waits: number[] = []
    let reads = 0
    readUntilAnswered(
      async () => {
        reads++
        throw new Error('offline')
      },
      () => true,
      (_again, ms) => waits.push(ms)
    )
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(reads).toBe(1)
    expect(waits).toEqual([])
  })

  it('reads nothing when it is not wanted to begin with', () => {
    let reads = 0
    readUntilAnswered(async () => (reads++, null), () => false)
    expect(reads).toBe(0)
  })
})
