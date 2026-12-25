import { describe, expect, it } from 'vitest'
import { PET_REPLY_CHARS, PET_REPLY_MS, isWorkstream, petLines, replyLine, replyRowsPath, stoppedAnswering } from '../src/renderer/src/state/petReplies'

describe('a bot’s reply in its desktop pet’s bubble', () => {
  it('says the first words of the turn’s reply, from its chat’s newest rows', () => {
    const answer = {
      messages: [
        { role: 'user', content: 'Check the build', row_id: 7 },
        { role: 'assistant', content: 'The build is **green** on all three.', row_id: 9 }
      ]
    }
    expect(replyLine(answer, 'stored-1', 'furina', 1000)).toEqual({
      id: 'reply\nstored-1\n9',
      text: 'The build is green on all three.',
      until: 1000 + PET_REPLY_MS,
      chat: { id: 'stored-1', profile: 'furina' }
    })
  })

  it('says nothing for a turn that ended on no words of the bot’s', () => {
    expect(replyLine({ messages: [{ role: 'user', content: 'Hi', row_id: 3 }] }, 's', 'furina', 0)).toBeNull()
    expect(replyLine({ messages: [] }, 's', 'furina', 0)).toBeNull()
    expect(replyLine({ messages: [{ role: 'assistant', content: 'NO_REPLY', display_commentary: ['Checking'] }] }, 's', 'furina', 0)).toBeNull()
    expect(replyLine(null, 's', 'furina', 0)).toBeNull()
  })

  it('cuts a long reply short', () => {
    const long = 'word '.repeat(80)
    const line = replyLine({ messages: [{ role: 'assistant', content: long, row_id: 1 }] }, 's', 'furina', 0)!
    expect([...line.text].length).toBeLessThanOrEqual(PET_REPLY_CHARS)
    expect(line.text.endsWith('…')).toBe(true)
  })

  it('reads the bot’s own profile’s rows', () => {
    expect(replyRowsPath('a b', 'furina')).toBe('/api/sessions/a%20b/messages?order=latest&limit=12&inline_images=false&profile=furina')
    expect(replyRowsPath('a', 'default')).toBe('/api/sessions/a/messages?order=latest&limit=12&inline_images=false')
  })

  it('lets what the bot says through its pet come first', () => {
    const said = new Map([['furina', { id: 's', text: 'On it', until: 1 }]])
    const replies = new Map([
      ['furina', { id: 'r', text: 'Reply', until: 1 }],
      ['nahida', { id: 'r2', text: 'Other', until: 1 }]
    ])
    expect([...petLines(said, replies)].map(([k, v]) => [k, v.text])).toEqual([
      ['furina', 'On it'],
      ['nahida', 'Other']
    ])
  })

  it('tells who stopped answering, and not from a read that says nothing', () => {
    const working = { sessions: [{ id: 'rt', session_key: 'st', status: 'working', source: 'tui' }] }
    const idle = { sessions: [{ id: 'rt', status: 'idle', source: 'tui' }] }
    const legacy = { sessions: [{ id: 'rt', status: 'idle' }] }
    const first = stoppedAnswering(new Map(), [['furina', working], ['nahida', idle]])
    expect([...first.now]).toEqual([['furina', [['rt', 'st']]]])
    expect(first.stopped).toEqual([])
    expect(stoppedAnswering(first.now, [['furina', null]]).stopped).toEqual([])
    expect(stoppedAnswering(first.now, [['furina', legacy]]).stopped).toEqual([])
    expect(stoppedAnswering(first.now, [['furina', idle]]).stopped).toEqual([['furina', ['rt', 'st']]])
  })

  it('tells a chat’s turn ended while the bot’s other chats still answer', () => {
    const row = (id: string, key: string) => ({ id, session_key: key, status: 'working', source: 'desktop' })
    const both = { sessions: [row('rt-chat', 'bot-chat'), row('rt-work', 'workstream')] }
    const first = stoppedAnswering(new Map(), [['yae', both]])
    const next = stoppedAnswering(first.now, [['yae', { sessions: [row('rt-work', 'workstream')] }]])
    expect(next.stopped).toEqual([['yae', ['rt-chat', 'bot-chat']]])
    expect([...next.now]).toEqual([['yae', [['rt-work', 'workstream']]]])
  })

  it('leaves a workstream’s end unsaid', async () => {
    const http = async () => ({ workstream_sessions: ['workstream'] })
    expect(await isWorkstream(http, 'yae', ['rt-work', 'workstream'])).toBe(true)
    expect(await isWorkstream(http, 'yae', ['rt-chat', 'bot-chat'])).toBe(false)
    expect(await isWorkstream(async () => Promise.reject(new Error('down')), 'yae', ['workstream'])).toBe(false)
  })
})
