import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { rowsFromResponse } from '../src/renderer/src/state/chats'
import { dmAuthorBot, operatorSubmitted } from '../src/renderer/src/state/inboundDMAuthor'
import { saveChatList, savedChatList } from '../src/renderer/src/state/savedChatList'
import { emptyTranscript, fromHistory, type HistoryRow, type TranscriptState } from '../src/renderer/src/state/transcript'

/**
 * A gateway DM's inbound rows take their writer's name; everything the
 * evidence doesn't cover — the operator's own rows, groups, sessions from
 * before Hermes kept an origin — stays unlabelled rather than guessed
 * (state/inboundDMAuthor, after the phone's InboundDMAuthorTests).
 */

/** A session row as the dashboard listing sends one: `origin_json` is the column's unparsed text, and the row repeats `chat_type`. */
function session(
  origin: unknown = '{"platform": "mattermost", "user_name": "cora", "chat_type": "dm", "user_id": "u1", "chat_id": "c1"}',
  chatType: string | null = 'dm',
  source = 'mattermost'
) {
  const row: Record<string, unknown> = { id: 's1', title: 'cora', source, profile: 'morgan', user_id: 'u1', display_name: 'cora' }
  if (origin !== undefined) row.origin_json = origin
  if (chatType !== null) row.chat_type = chatType
  return rowsFromResponse({ sessions: [row] })[0]
}

let rowId = 0
function userRow(metadata: unknown, content = 'the board is green', extra: Record<string, unknown> = {}): HistoryRow {
  return {
    role: 'user',
    content,
    row_id: ++rowId,
    ...(metadata !== undefined ? { display_metadata: metadata } : {}),
    ...extra
  } as HistoryRow
}

const inboundOf = (rows: HistoryRow[]) => fromHistory(rows).map(item => (item.kind === 'user' ? !!item.inbound : item.kind))

describe('who wrote a gateway DM’s rows', () => {
  it('labels a DM’s inbound rows with its writer, never the reply', () => {
    expect(session()?.inboundDMAuthor).toBe('cora')
    expect(
      inboundOf([
        userRow(null),
        userRow({}, 'and the tests pass'),
        { role: 'assistant', content: 'Good.', row_id: ++rowId, display_metadata: null } as HistoryRow
      ])
    ).toEqual([true, true, 'assistant'])
  })

  it('reads an origin sent parsed the same, its name trimmed and its shape any case', () => {
    const chat = session({ platform: 'telegram', user_name: '  Atlas ', chat_type: 'DM' }, 'dm', 'telegram')
    expect(chat?.inboundDMAuthor).toBe('Atlas')
    // The row's own shape missing is no disagreement; the origin alone proves the DM.
    expect(session('{"platform": "slack", "user_name": "cora", "chat_type": "direct_message"}', null, 'slack')?.inboundDMAuthor).toBe('cora')
  })

  it('leaves the operator’s own rows unlabelled', () => {
    expect(
      inboundOf([
        userRow({ submission_id: 'sub-1' }),
        // An older backend's unparsed metadata marks its own the same way.
        userRow('{"submission_id": "sub-2"}', 'ship it'),
        // A queued prompt was a client's too, however it was kept.
        userRow({ _queued_prompt: true }, 'then tag it'),
        // A typed row is a client's own writing even with no submission kept.
        userRow(null, 'stop', { display_kind: 'steer' }),
        userRow(null, 'refused words', { display_kind: 'refused_turn' })
      ])
    ).toEqual([false, false, false, false, false])
    // An empty id marks nothing; any other value a client wrote is its own.
    expect(operatorSubmitted({ submission_id: '  ' })).toBe(false)
    expect(operatorSubmitted({ submission_id: 7 })).toBe(true)
    expect(operatorSubmitted({ submission_id: null })).toBe(false)
  })

  it('never gives a group or channel one name', () => {
    for (const shape of ['group', 'channel', 'thread', 'private']) {
      const chat = session(`{"platform": "mattermost", "user_name": "cora", "chat_type": "${shape}"}`, shape)
      expect(chat?.inboundDMAuthor, shape).toBeUndefined()
    }
    // A DM that became a group: the origin and the row disagree, so neither is trusted with a name.
    expect(
      session('{"platform": "mattermost", "user_name": "cora", "chat_type": "dm"}', 'group')?.inboundDMAuthor
    ).toBeUndefined()
  })

  it('leaves legacy and ambiguous sessions unlabelled', () => {
    // No origin at all: a session from before Hermes kept one, or a listing that doesn't carry
    // it. `display_name` and `user_id` on the row are not a writer.
    const bare = (origin: unknown, source = 'mattermost') => {
      const row: Record<string, unknown> = { id: 's1', title: 'cora', source, chat_type: 'dm', user_id: 'u1', display_name: 'cora' }
      if (origin !== undefined) row.origin_json = origin
      return rowsFromResponse({ sessions: [row] })[0]?.inboundDMAuthor
    }
    expect(bare(undefined)).toBeUndefined()
    expect(bare(null)).toBeUndefined()
    expect(bare('not json')).toBeUndefined()
    expect(bare('{"platform": "mattermost", "chat_type": "dm", "user_id": "u1"}')).toBeUndefined()
    expect(bare('{"platform": "cli", "user_name": "cora", "chat_type": "dm"}', 'cli')).toBeUndefined()
    expect(bare('{"user_name": "cora", "chat_type": "dm"}')).toBeUndefined()
    expect(bare('{"platform": "mattermost", "user_name": "  ", "chat_type": "dm"}')).toBeUndefined()

    // And in a proven DM, a row whose payload carried no `display_metadata` to check (a resume
    // row, an older gateway) is not labelled on missing evidence, nor an unreadable one.
    expect(inboundOf([userRow(undefined), userRow('{broken', 'still here')])).toEqual([false, false])
    expect(operatorSubmitted(undefined)).toBeUndefined()
    expect(operatorSubmitted('{broken')).toBeUndefined()
    expect(operatorSubmitted([1, 2])).toBeUndefined()
  })

  it('keeps the evidence in the saved list, so a launch labels as the read will', () => {
    const kept = new Map<string, string>()
    const storage = {
      getItem: (k: string) => kept.get(k) ?? null,
      setItem: (k: string, v: string) => void kept.set(k, v),
      removeItem: (k: string) => void kept.delete(k),
      key: (i: number) => [...kept.keys()][i] ?? null,
      get length() {
        return kept.size
      }
    }
    saveChatList('host', [session()!], storage)
    expect(savedChatList('host', storage)?.[0]?.inboundDMAuthor).toBe('cora')
  })

  it('finds the writer’s bot by name or handle, else by the one title, never a shared one', () => {
    const roster = [
      { name: 'default', title: 'Hermes' },
      { name: 'cora', title: 'Cora' },
      { name: 'scout', title: 'Trip Scout' },
      { name: 'milo', title: 'Helper' },
      { name: 'wren', title: 'Helper' }
    ]
    expect(dmAuthorBot('cora', roster)?.name).toBe('cora')
    expect(dmAuthorBot('@Cora', roster)?.name).toBe('cora')
    expect(dmAuthorBot('hermes', roster)?.name).toBe('default')
    expect(dmAuthorBot('Trip Scout', roster)?.name).toBe('scout')
    expect(dmAuthorBot('Helper', roster)).toBeUndefined()
    expect(dmAuthorBot('a stranger', roster)).toBeUndefined()
  })

  it('draws the name and face over the inbound bubble alone, the bubble unchanged', async () => {
    const store = new Map<string, string>()
    vi.stubGlobal('window', { conduit: { platform: 'linux', onEvent: () => () => {} }, addEventListener() {}, removeEventListener() {} })
    vi.stubGlobal('localStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v) })
    try {
      const path = '../src/renderer/src/components/Transcript.tsx'
      const { Transcript } = await import(/* @vite-ignore */ path)
      const items = fromHistory([
        userRow(null, 'the board is green'),
        userRow({ submission_id: 'sub-1' }, 'ship it'),
        // A teammate's delivery already names its sender, folded: no second label over it.
        userRow(null, 'Message from 🤖 Atlas (@atlas): the gate passed')
      ])
      const state = { ...emptyTranscript, items } as TranscriptState
      const face = () => createElement('span', { className: 'dm-face', 'aria-hidden': true })
      const markup = renderToStaticMarkup(
        createElement(Transcript, { state, loading: false, error: null, author: 'Morgan', inboundAuthor: { name: 'Cora', face } })
      )
      expect(markup.match(/class="inbound-author"/g)).toHaveLength(1)
      expect(markup).toContain('class="dm-face"')
      expect(markup).toContain('>Cora<')
      expect(markup).toContain('the board is green')
      expect(markup).toContain('ship it')
      // The name alone: the chat list says which platform, not every row.
      expect(markup).not.toContain('mattermost')

      // No bot of that name: their initial stands for the face.
      const initial = renderToStaticMarkup(
        createElement(Transcript, { state, loading: false, error: null, author: 'Morgan', inboundAuthor: { name: 'cora' } })
      )
      expect(initial).toMatch(/class="inbound-author"><span class="reply-mark" aria-hidden="true">C<\/span>/)

      // No author handed over (a group, a pane, a window): the rows draw as they always did.
      const plain = renderToStaticMarkup(createElement(Transcript, { state, loading: false, error: null, author: 'Morgan' }))
      expect(plain).not.toContain('inbound-author')
    } finally {
      vi.unstubAllGlobals()
    }
  })
})
