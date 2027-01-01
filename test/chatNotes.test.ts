// @vitest-environment happy-dom
import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { renderHook, settle } from './hookHarness'
import { useChat } from '../src/renderer/src/state/useChat'
import { forgetTranscripts } from '../src/renderer/src/state/transcriptCache'
import { forgetChatLengths } from '../src/renderer/src/state/chatLength'
import { useTranscript } from '../src/renderer/src/state/transcriptStore'
import { addChatNote, chatNotes, forgetChatNote, forgetChatNotes, MAX_CHAT_NOTES, placeChatNotes, rememberChatNotes, withChatNotes, withoutChatNote, type ChatNote } from '../src/renderer/src/state/chatNotes'
import type { TranscriptItem, TranscriptState } from '../src/renderer/src/state/transcript'

type Event = { type: string; session_id?: string; payload?: unknown }
let listeners: ((event: Event) => void)[] = []
let resumes: Record<string, unknown[]> = {}
let heldBtw: (() => void) | null = null
/** Added to the live session a resume hands back, so a chat can come back under another one. */
let liveSuffix = ''

beforeEach(() => {
  forgetTranscripts()
  forgetChatLengths()
  forgetChatNotes()
  listeners = []
  resumes = {}
  heldBtw = null
  liveSuffix = ''
  ;(window as unknown as { conduit: unknown }).conduit = {
    rpcOutcome: (method: string, params: Record<string, unknown>) => {
      if (method === 'session.resume') {
        const id = String(params.session_id)
        return Promise.resolve({ ok: true, result: { session_id: `live-${id}${liveSuffix}`, stored_session_id: id, messages: resumes[id] ?? [] } })
      }
      if (method === 'prompt.btw') return new Promise(resolve => (heldBtw = () => resolve({ ok: true, result: {} })))
      return Promise.resolve({ ok: true, result: {} })
    },
    httpOutcome: async () => ({ ok: false, error: 'none', code: 404 }),
    onEvent: (listener: (event: Event) => void) => {
      listeners.push(listener)
      return () => (listeners = listeners.filter(l => l !== listener))
    }
  }
})

let mounted: { unmount: () => void }[] = []
afterEach(() => {
  mounted.forEach(hook => hook.unmount())
  mounted = []
})

/** Stored rows as Hermes sends them, each with its row id. */
const rows = (from: number, ...texts: string[]) =>
  texts.flatMap((text, i) => [
    { role: 'user', content: text, row_id: from + 2 * i },
    { role: 'assistant', content: `re: ${text}`, row_id: from + 2 * i + 1 }
  ])
const words = (state: { items: { kind: string; text?: string }[] }) => state.items.map(i => i.text ?? i.kind)
type Props = { storedId: string | null }
const chatInApp = ({ storedId }: Props) => {
  const chat = useChat(storedId, undefined, false, true, false, undefined, 'h1')
  return { ...chat, transcript: useTranscript(chat.transcriptStore) }
}
const mount = (props: Props) => {
  const rendered = renderHook(chatInApp, props)
  mounted.push(rendered)
  return rendered
}
const emit = (event: Event) => act(() => listeners.forEach(l => l(event)))

describe("a chat's own notes (issue 3394)", () => {
  it('come back when the chat is opened again, after the row they followed', async () => {
    resumes.a = rows(1, 'one')
    const hook = mount({ storedId: 'a' })
    await settle()
    await act(async () => {
      await hook.result().command('/help', [])
    })
    emit({ type: 'background.complete', session_id: 'live-a', payload: { task_id: 'bg_1', text: 'Logs are clean.' } })
    expect(words(hook.result().transcript).length).toBe(4)
    // Hermes' rows have moved on meanwhile: a new turn after the notes.
    resumes.a = [...rows(1, 'one'), ...rows(3, 'two')]
    hook.rerender({ storedId: 'b' })
    await settle()
    expect(hook.result().transcript.items.some(item => item.kind === 'output')).toBe(false)
    hook.rerender({ storedId: 'a' })
    await settle()
    const kinds = hook.result().transcript.items.map(item => item.kind)
    expect(kinds).toEqual(['user', 'assistant', 'output', 'output', 'user', 'assistant'])
    expect(words(hook.result().transcript)[3]).toBe('[bg bg_1]\nLogs are clean.')
  })

  it('stay through a re-read of the open chat', async () => {
    resumes.a = rows(1, 'one')
    const hook = mount({ storedId: 'a' })
    await settle()
    await act(async () => {
      await hook.result().command('/help', [])
    })
    await act(async () => {
      await hook.result().command('/compress', [])
    })
    // /help's note, then the compression's own.
    expect(words({ items: hook.result().transcript.items.filter(item => item.kind === 'output') })).toEqual([expect.stringContaining('Slash commands'), 'Nothing to compress.'])
  })

  it("from a command that ends after its chat was left go to that chat, not the one shown", async () => {
    resumes.a = rows(1, 'one')
    resumes.b = rows(1, 'other')
    const hook = mount({ storedId: 'a' })
    await settle()
    let running: Promise<unknown> = Promise.resolve()
    act(() => {
      running = hook.result().command('/btw what did we decide?', [])
    })
    await settle()
    hook.rerender({ storedId: 'b' })
    await settle()
    await act(async () => {
      heldBtw?.()
      await running
    })
    expect(hook.result().transcript.items.some(item => item.kind === 'output')).toBe(false)
    hook.rerender({ storedId: 'a' })
    await settle()
    expect(hook.result().transcript.items.map(item => item.kind)).toEqual(['user', 'assistant', 'output'])
  })

  it('from a command that ends after its chat was left and opened again are drawn there', async () => {
    resumes.a = rows(1, 'one')
    resumes.b = rows(1, 'other')
    const hook = mount({ storedId: 'a' })
    await settle()
    let running: Promise<unknown> = Promise.resolve()
    act(() => {
      running = hook.result().command('/btw what did we decide?', [])
    })
    await settle()
    hook.rerender({ storedId: 'b' })
    await settle()
    hook.rerender({ storedId: 'a' })
    await settle()
    await act(async () => {
      heldBtw?.()
      await running
    })
    expect(hook.result().transcript.items.map(item => item.kind)).toEqual(['user', 'assistant', 'output'])
  })

  it("from a /btw whose answer comes after its chat was left are kept for that chat", async () => {
    resumes.a = rows(1, 'one')
    resumes.b = rows(1, 'other')
    const hook = mount({ storedId: 'a' })
    await settle()
    await act(async () => {
      const running = hook.result().command('/btw what did we decide?', [])
      heldBtw?.()
      await running
    })
    hook.rerender({ storedId: 'b' })
    await settle()
    emit({ type: 'btw.complete', session_id: 'live-a', payload: { task_id: 'btw_1', text: 'Ship on Friday.' } })
    expect(hook.result().transcript.items.some(item => item.kind === 'output')).toBe(false)
    hook.rerender({ storedId: 'a' })
    await settle()
    expect(hook.result().transcript.items.map(item => item.kind)).toEqual(['user', 'assistant', 'output', 'output'])
    expect(words(hook.result().transcript)[3]).toContain('Ship on Friday.')
  })

  it('from a /btw whose answer comes under an earlier live session are drawn while its chat is on screen', async () => {
    resumes.a = rows(1, 'one')
    resumes.b = rows(1, 'other')
    const hook = mount({ storedId: 'a' })
    await settle()
    await act(async () => {
      const running = hook.result().command('/btw what did we decide?', [])
      heldBtw?.()
      await running
    })
    // Back in the chat under another live session (a reaped runtime, say) before the answer comes.
    liveSuffix = '-2'
    hook.rerender({ storedId: 'b' })
    await settle()
    hook.rerender({ storedId: 'a' })
    await settle()
    emit({ type: 'btw.complete', session_id: 'live-a', payload: { task_id: 'btw_2', text: 'Never.' } })
    expect(words(hook.result().transcript).at(-1)).toContain('Never.')
    // A second answer under that session is drawn too.
    emit({ type: 'background.complete', session_id: 'live-a', payload: { task_id: 'bg_3', text: 'Also never.' } })
    expect(words(hook.result().transcript).at(-1)).toContain('Also never.')
  })
})

describe('a /compress note stays where it ran (notifier issue 2171)', () => {
  const said = (id: number, kind: 'user' | 'assistant', text: string, at?: number) => ({ kind, key: `row-${id}`, text, ...(at === undefined ? {} : { at }) }) as TranscriptItem
  const state = (...items: TranscriptItem[]): TranscriptState => ({ items, running: false })

  it('after a quit, when it came while another chat was on screen', async () => {
    resumes.a = rows(1, 'one')
    addChatNote('h1\ndefault\na', { command: '/compress', text: 'Compressed: 144 → 35 messages', format: 'plain' })
    mount({ storedId: 'a' })
    await settle()
    expect(chatNotes('h1\ndefault\na')[0]).toMatchObject({ after: 'row-2' })
    // The app quits (no chat is left) and two turns come before the next launch.
    const saved = localStorage.getItem('conduit.chatNotes.v1')!
    mounted.forEach(hook => hook.unmount())
    mounted = []
    forgetTranscripts()
    localStorage.setItem('conduit.chatNotes.v1', saved)
    resumes.a = [...rows(1, 'one'), ...rows(3, 'two', 'three')]
    const again = mount({ storedId: 'a' })
    await settle()
    expect(again.result().transcript.items.map(item => item.kind)).toEqual(['user', 'assistant', 'output', 'user', 'assistant', 'user', 'assistant'])
  })

  it('above the turns since, when the chat is first opened again after them', async () => {
    const now = Date.now() / 1000
    const at = (from: number, seconds: number, ...texts: string[]) => rows(from, ...texts).map(row => ({ ...row, timestamp: now + seconds }))
    resumes.a = [...at(1, -60, 'one'), ...at(3, 60, 'two')]
    addChatNote('h1\ndefault\na', { command: '/compress', text: 'c', format: 'plain' })
    // A copy saved before the newer turn draws first: it doesn't change where the note goes.
    const copy = withChatNotes(state(said(1, 'user', 'one', (now - 60) * 1000)), chatNotes('h1\ndefault\na'))
    expect(copy.items.map(i => i.kind)).toEqual(['user', 'output'])
    const hook = mount({ storedId: 'a' })
    await settle()
    expect(hook.result().transcript.items.map(item => item.kind)).toEqual(['user', 'assistant', 'output', 'user', 'assistant'])
    expect(chatNotes('h1\ndefault\na')[0]).toMatchObject({ after: 'row-2' })
  })

  it('leaves a note its chat has a place for, and one with no stored row to follow', () => {
    addChatNote('x', { text: 'late', format: 'plain' })
    const pending = { kind: 'user', key: 'u-1', text: 'on its way' } as TranscriptItem
    placeChatNotes('x', withChatNotes(state(said(1, 'user', 'one'), pending), chatNotes('x')))
    expect(chatNotes('x')[0]!.after).toBeUndefined()
    placeChatNotes('x', withChatNotes(state(said(1, 'user', 'one')), chatNotes('x')))
    placeChatNotes('x', withChatNotes(state(said(1, 'user', 'one'), said(2, 'assistant', 'two')), []))
    expect(chatNotes('x')).toMatchObject([{ after: 'row-1' }])
  })

  it('when the reply it followed is said again later', () => {
    const before = state(said(3, 'user', 'Q1', 100), said(4, 'assistant', 'Done.', 200), { kind: 'output', key: 'note-1', command: '/compress', text: 'c', format: 'plain' })
    rememberChatNotes('x', before)
    // The compaction stored the kept rows again under new ids; the chat said "Done." before and since.
    const after = state(
      said(2, 'assistant', 'Done.', 50),
      said(20, 'user', 'Q1', 100),
      said(21, 'assistant', 'Done.', 200),
      said(22, 'user', 'Q2', 300),
      said(23, 'assistant', 'Done.', 400)
    )
    expect(withChatNotes(after, chatNotes('x')).items.map(i => i.key)).toEqual(['row-2', 'row-20', 'row-21', 'note-1', 'row-22', 'row-23'])
    // A note kept before times were goes by the nearest id, not to the end.
    const old: ChatNote = { key: 'note-2', after: 'row-19', afterSays: 'assistant\tDone.', text: 'c', format: 'plain' }
    expect(withChatNotes(after, [old]).items.map(i => i.key)).toEqual(['row-2', 'row-20', 'row-21', 'note-2', 'row-22', 'row-23'])
  })
})

describe("removing a chat's own note (issue 3696)", () => {
  it('takes it off the chat and this computer, so an open doesn\'t draw it again', async () => {
    resumes.a = rows(1, 'one')
    const hook = mount({ storedId: 'a' })
    await settle()
    await act(async () => {
      await hook.result().command('/help', [])
    })
    emit({ type: 'background.complete', session_id: 'live-a', payload: { task_id: 'bg_1', text: 'Logs are clean.' } })
    const notes = () => hook.result().transcript.items.filter(item => item.kind === 'output')
    const help = notes()[0]!.key
    act(() => hook.result().removeNote(help))
    expect(notes().map(note => note.text)).toEqual(['[bg bg_1]\nLogs are clean.'])
    expect(chatNotes('h1\ndefault\na').map(note => note.key)).not.toContain(help)

    hook.rerender({ storedId: 'b' })
    await settle()
    hook.rerender({ storedId: 'a' })
    await settle()
    expect(notes().map(note => note.text)).toEqual(['[bg bg_1]\nLogs are clean.'])
  })

  it('leaves the other chats\' notes and a chat with none left is dropped', () => {
    addChatNote('x', { text: 'one', format: 'plain' })
    addChatNote('y', { text: 'two', format: 'plain' })
    forgetChatNote(chatNotes('x')[0]!.key)
    expect(chatNotes('x')).toEqual([])
    expect(chatNotes('y').map(note => note.text)).toEqual(['two'])
  })
})

describe('withChatNotes', () => {
  const row = (key: string): TranscriptItem => ({ kind: 'user', key, text: key }) as TranscriptItem
  const state = (...items: TranscriptItem[]): TranscriptState => ({ items, running: false })
  const note = (key: string, after: string | null | undefined): ChatNote => ({ key, ...(after === undefined ? {} : { after }), text: key, format: 'plain' })

  it('puts each note after its row, at the end when the row is gone, never above an earlier note', () => {
    const placed = withChatNotes(state(row('row-1'), row('row-2'), row('row-3')), [note('n1', 'row-2'), note('n2', 'row-9'), note('n3', 'row-1'), note('n0', null)])
    expect(placed.items.map(i => i.key)).toEqual(['row-1', 'row-2', 'n1', 'row-3', 'n2', 'n3', 'n0'])
    expect(withChatNotes(state(row('row-1')), [note('n0', null)]).items.map(i => i.key)).toEqual(['n0', 'row-1'])
    expect(withChatNotes(state(row('row-1')), [note('late', undefined)]).items.map(i => i.key)).toEqual(['row-1', 'late'])
  })

  it('keeps a note above newer turns when a compaction re-ided the row it followed', () => {
    const note = (key: string, after: string): ChatNote => ({ key, after, text: key, format: 'plain' })
    // The note followed row-4 before the compaction; the kept tail is stored under 10.. again.
    const first = withChatNotes(state(row('row-10'), row('row-11'), row('row-12')), [note('note-1', 'row-4')])
    expect(first.items.map(i => i.key)).toEqual(['note-1', 'row-10', 'row-11', 'row-12'])
    // Two more turns, re-read: it stays above them.
    const reread = withChatNotes(state(row('row-10'), row('row-16')), [note('note-1', 'row-4')])
    expect(reread.items.map(i => i.key)).toEqual(['note-1', 'row-10', 'row-16'])
    // A second compression: both notes stay above its summary, in their order.
    const second = withChatNotes(state(row('row-20'), row('row-21'), row('row-22')), [note('note-1', 'row-4'), note('note-2', 'row-16')])
    expect(second.items.map(i => i.key)).toEqual(['note-1', 'note-2', 'row-20', 'row-21', 'row-22'])
    // A missing row with drawn rows on both sides: after the last older one.
    expect(withChatNotes(state(row('row-10'), row('row-12')), [note('note-3', 'row-11')]).items.map(i => i.key)).toEqual([
      'row-10',
      'note-3',
      'row-12'
    ])
  })

  it('still puts a note at the end when its anchor is not a stored row', () => {
    expect(withChatNotes(state(row('row-10')), [note('note-4', 'live-7')]).items.map(i => i.key)).toEqual(['row-10', 'note-4'])
  })

  it('puts a note above the drawn window when its anchor is older than it (desktop#1325)', () => {
    // A long chat's newest page, older pages still unread: the anchor row is not drawn.
    expect(withChatNotes(state(row('row-10'), row('row-12')), [note('note-5', 'row-4')]).items.map(i => i.key)).toEqual([
      'note-5',
      'row-10',
      'row-12'
    ])
    // A gap between two drawn rows: after the last older one, never at the end.
    expect(withChatNotes(state(row('row-10'), row('row-12'), row('row-14')), [note('note-8', 'row-11')]).items.map(i => i.key)).toEqual([
      'row-10',
      'note-8',
      'row-12',
      'row-14'
    ])
  })

  it('keeps old notes above a compaction summary, in order, never at the end (desktop#1325)', () => {
    const said = (id: number, kind: 'user' | 'assistant', text: string) => ({ kind, key: `row-${id}`, text }) as TranscriptItem
    // Two notes followed rows 4 and 6, which the summary folded in; the kept tail is re-stored under 10 and up.
    const drawn = withChatNotes(state(said(10, 'user', '[summary #1]'), said(11, 'user', 'Q2'), said(12, 'assistant', 'A2')), [
      note('note-a', 'row-4'),
      note('note-b', 'row-6')
    ])
    expect(drawn.items.map(i => i.key)).toEqual(['note-a', 'note-b', 'row-10', 'row-11', 'row-12'])
    // Read again with two more turns: they stay above the summary, not at the bottom beside the newest row.
    const reread = withChatNotes(state(said(10, 'user', '[summary #1]'), said(13, 'user', 'Q3'), said(14, 'assistant', 'A3')), [
      note('note-a', 'row-4'),
      note('note-b', 'row-6')
    ])
    expect(reread.items.map(i => i.key)).toEqual(['note-a', 'note-b', 'row-10', 'row-13', 'row-14'])
  })

  it('still puts a note at the end when its anchor is newer than every drawn row', () => {
    expect(withChatNotes(state(row('row-10'), row('row-12')), [note('note-9', 'row-20')]).items.map(i => i.key)).toEqual([
      'row-10',
      'row-12',
      'note-9'
    ])
  })

  it('moves a running turn\'s boundary down by the notes it puts above it (desktop#1325 review)', () => {
    const running = (turnFrom: number): TranscriptState => ({ ...state(row('row-10'), row('row-12')), running: true, turnFrom })
    // A note above the window, as the resume sets the boundary past its rows: each row moves down by one.
    const top = withChatNotes(running(2), [note('note-5', 'row-4')])
    expect(top.items.map(i => i.key)).toEqual(['note-5', 'row-10', 'row-12'])
    expect(top.turnFrom).toBe(3)
    // A note placed before the turn's first row moves it down too; one after that row leaves it be.
    expect(withChatNotes(running(1), [note('note-8', 'row-11')]).turnFrom).toBe(2)
    expect(withChatNotes(running(1), [note('note-9', 'row-12')]).turnFrom).toBe(1)
    // With no turn running there is no boundary to move.
    expect(withChatNotes(state(row('row-10')), [note('note-5', 'row-4')]).turnFrom).toBeUndefined()
  })

  it('moves a running turn\'s boundary up when a note above it is removed (desktop#1325 review)', () => {
    const output = (key: string): TranscriptItem => ({ kind: 'output', key, text: key, format: 'plain' }) as TranscriptItem
    const running = { items: [output('note-a'), row('row-1'), row('row-2')], running: true, turnFrom: 2 } as TranscriptState
    const gone = withoutChatNote(running, 'note-a')
    expect(gone.items.map(i => i.key)).toEqual(['row-1', 'row-2'])
    expect(gone.turnFrom).toBe(1)
    // A note below the boundary leaves it be.
    const below = withoutChatNote({ items: [row('row-1'), output('note-b')], running: true, turnFrom: 1 } as TranscriptState, 'note-b')
    expect(below.items.map(i => i.key)).toEqual(['row-1'])
    expect(below.turnFrom).toBe(1)
    // A key that isn't drawn hands the state back as it was.
    expect(withoutChatNote(running, 'note-z')).toBe(running)
  })

  it('keeps a long-chat notice above a note that goes to the top', () => {
    const notice = { kind: 'notice', key: 'long-chat', text: 'long', tone: 'info' } as TranscriptItem
    expect(withChatNotes(state(notice, row('row-10')), [note('note-6', 'row-4')]).items.map(i => i.key)).toEqual([
      'long-chat',
      'note-6',
      'row-10'
    ])
  })

  it('finds the row a note followed under the new id a compaction stored it under (desktop#934)', () => {
    const said = (id: number, kind: 'user' | 'assistant', text: string) => ({ kind, key: `row-${id}`, text }) as TranscriptItem
    const output = (key: string, text: string) => ({ kind: 'output', key, command: '/compress', text, format: 'plain' }) as TranscriptItem
    rememberChatNotes('chat', {
      items: [said(1, 'user', 'Q1'), said(2, 'assistant', 'A1'), said(3, 'user', 'Q2'), said(4, 'assistant', 'A2'), output('note-1', 'Compressed #1')]
    } as TranscriptState)
    // The summary and the kept tail under new ids, then two more turns: the note stays after A2.
    const after = withChatNotes(
      { items: [said(10, 'user', '[summary #1]'), said(11, 'user', 'Q2'), said(12, 'assistant', 'A2'), said(13, 'user', 'Q3'), said(14, 'assistant', 'A3')] } as TranscriptState,
      chatNotes('chat')
    )
    expect(after.items.map(item => item.key)).toEqual(['row-10', 'row-11', 'row-12', 'note-1', 'row-13', 'row-14'])
  })

  it('finds a row by its id order when its words are gone', () => {
    const text = (key: string, value: string): TranscriptItem => ({ kind: 'user', key, text: value }) as TranscriptItem
    const followed = { key: 'note-7', after: 'row-4', afterSays: 'user\tgone', text: 'n7', format: 'plain' } as ChatNote
    expect(withChatNotes(state(text('row-10', 'new'), text('row-12', 'new')), [followed]).items.map(i => i.key)).toEqual([
      'note-7',
      'row-10',
      'row-12'
    ])
  })

  it("doesn't draw a note twice", () => {
    const drawn = withChatNotes(state(row('row-1')), [note('n1', 'row-1')])
    expect(withChatNotes(drawn, [note('n1', 'row-1')])).toBe(drawn)
  })

  it('keeps the newest notes past the limit', () => {
    for (let i = 0; i < MAX_CHAT_NOTES + 3; i++) addChatNote('c', { text: `n${i}`, format: 'plain' })
    const kept = chatNotes('c')
    expect(kept).toHaveLength(MAX_CHAT_NOTES)
    expect(kept.at(-1)?.text).toBe(`n${MAX_CHAT_NOTES + 2}`)
    rememberChatNotes('d', state(row('row-1'), { kind: 'output', key: 'note-x', text: 'x', format: 'plain' }))
    expect(chatNotes('d')).toEqual([{ key: 'note-x', after: 'row-1', afterSays: 'user\trow-1', text: 'x', format: 'plain' }])
    expect(chatNotes('c')).toHaveLength(MAX_CHAT_NOTES - 1)
  })

  it("keeps the notes another chat window saved meanwhile", () => {
    rememberChatNotes('a', state(row('row-1'), { kind: 'output', key: 'note-a', text: 'a', format: 'plain' }))
    // Another window (a renderer of its own) saves a note for its chat.
    const shared = JSON.parse(localStorage.getItem('conduit.chatNotes.v1') ?? '[]') as unknown[]
    localStorage.setItem('conduit.chatNotes.v1', JSON.stringify([...shared, ['b', [{ key: 'note-b', after: null, text: 'b', format: 'plain' }]]]))
    addChatNote('a', { text: 'late', format: 'plain' })
    expect(chatNotes('b').map(n => n.key)).toEqual(['note-b'])
    expect(chatNotes('a').map(n => n.text)).toEqual(['a', 'late'])
  })

  it('puts a note drawn after a message Hermes had not stored yet at the end, not above it', () => {
    const live = { kind: 'assistant', key: 'a-7', text: 'live reply' } as TranscriptItem
    rememberChatNotes('e', state(row('row-1'), live, { kind: 'output', key: 'note-e', text: 'e', format: 'plain' }))
    expect(chatNotes('e')).toEqual([{ key: 'note-e', text: 'e', format: 'plain' }])
    expect(withChatNotes(state(row('row-1'), row('row-2')), chatNotes('e')).items.map(i => i.key)).toEqual(['row-1', 'row-2', 'note-e'])
  })

  it('keeps a note run after a finished live reply after that reply, through a compaction (desktop#1758)', () => {
    // The turn ended and named the reply's stored row; the reply is still drawn under its live key.
    const reply = { kind: 'assistant', key: 'a-7', text: 'Approved call 42, but dialing failed', rowId: 8 } as TranscriptItem
    rememberChatNotes('p', state(row('row-1'), reply, { kind: 'output', key: 'note-p', command: '/phone status 42', text: 'approved', format: 'plain' }))
    expect(chatNotes('p')).toEqual([
      { key: 'note-p', after: 'row-8', afterSays: 'assistant\tApproved call 42, but dialing failed', command: '/phone status 42', text: 'approved', format: 'plain' }
    ])
    // Three days of turns later, a compaction folds row 8 in: the note goes above the summary, not to the end.
    const compacted = withChatNotes(state(row('row-30'), row('row-31'), row('row-32')), chatNotes('p'))
    expect(compacted.items.map(i => i.key)).toEqual(['note-p', 'row-30', 'row-31', 'row-32'])
  })

  it('gives a kept note with no place the place it is drawn in once it has one (desktop#1758)', () => {
    const live = { kind: 'assistant', key: 'a-9', text: 'live reply' } as TranscriptItem
    const output = { kind: 'output', key: 'note-q', text: 'q', format: 'plain' } as TranscriptItem
    rememberChatNotes('q', state(row('row-1'), live, output))
    expect(chatNotes('q')[0]).not.toHaveProperty('after')
    // Read again: the reply is stored now and the note is drawn after it.
    rememberChatNotes('q', state(row('row-1'), { ...row('row-2'), text: 'stored reply' } as TranscriptItem, output))
    expect(chatNotes('q')).toEqual([{ key: 'note-q', after: 'row-2', afterSays: 'user\tstored reply', text: 'q', format: 'plain' }])
    // Two more turns: it stays after that row instead of dropping below them.
    expect(withChatNotes(state(row('row-1'), row('row-2'), row('row-3'), row('row-4')), chatNotes('q')).items.map(i => i.key)).toEqual([
      'row-1',
      'row-2',
      'note-q',
      'row-3',
      'row-4'
    ])
    // A note that has a place keeps it, wherever a later draw shows it.
    rememberChatNotes('q', state(row('row-5'), output))
    expect(chatNotes('q')[0]).toMatchObject({ after: 'row-2' })
  })

  it('skips a kept note that is missing what it draws', () => {
    localStorage.setItem('conduit.chatNotes.v1', JSON.stringify([['f', [{ key: 'note-f' }, { key: 'note-g', text: 'g', format: 'plain' }]]]))
    expect(chatNotes('f').map(n => n.key)).toEqual(['note-g'])
    localStorage.setItem('conduit.chatNotes.v1', JSON.stringify([['h', [{ key: 'note-h', after: 7, text: 'h', format: 'plain' }]]]))
    expect(chatNotes('h')).toEqual([])
  })

  it("keeps a note for this launch when storage can't take it", () => {
    addChatNote('i', { text: 'first', format: 'plain' })
    const setItem = Storage.prototype.setItem
    Storage.prototype.setItem = () => {
      throw new Error('quota')
    }
    try {
      addChatNote('i', { text: 'second', format: 'plain' })
      expect(chatNotes('i').map(n => n.text)).toEqual(['first', 'second'])
    } finally {
      Storage.prototype.setItem = setItem
    }
  })
})
