import { describe, expect, it } from 'vitest'
import { delivery, inbound, teammateName, teammateReplies } from '../src/renderer/src/state/teammateMessages'
import { previewText } from '../src/renderer/src/state/text'

describe('teammate messages', () => {
  it('reads a signed delivery, and leaves an unsigned one the user’s', () => {
    expect(inbound('Message from 🤖 Atlas (@atlas): found it\n\nmore')).toEqual({ sender: 'Atlas', handle: 'atlas', body: 'found it\n\nmore' })
    expect(inbound("[Message from agent 'scout'] on my way")).toEqual({ sender: 'scout', handle: 'scout', body: 'on my way' })
    expect(inbound('Message from Atlas (v2) (@atlas): hi')?.sender).toBe('Atlas (v2)')
    expect(inbound('Message from Mom: call me')).toBeNull()
    expect(inbound('hello')).toBeNull()
    expect(inbound(`Message from 🤖 Atlas (@atlas): ${'x'.repeat(2000)}`)?.body).toHaveLength(2000)
  })

  it('reads a message_agent call and a terminal run as a delivery', () => {
    expect(delivery('message_agent', JSON.stringify({ target: '@Atlas', message: ' check the logs ' }))).toEqual({ target: 'atlas', message: 'check the logs' })
    expect(delivery('message_agent', '{}')).toBeNull()
    const command = `hermes -p scout chat --in ~ -c "Agent Chat" --create-if-missing -Q -q "Message from 🤖 Atlas (@atlas): look at \\"this\\""`
    expect(delivery('terminal', JSON.stringify({ command }))).toEqual({ target: 'scout', message: 'look at "this"' })
    expect(delivery('terminal', JSON.stringify({ command: 'ls -la' }))).toBeNull()
    expect(delivery('read_file', '{}')).toBeNull()
  })

  it('reads a delivery typed into a background terminal, from the text Hermes’ process tool sends', () => {
    const typed = (q: string) => `hermes -p atlas chat -Q -q ${q}Message from 🤖 Scout (@scout): flights?${q}\n`
    for (const name of ['process', 'process_manage']) {
      for (const action of ['write', 'submit'])
        for (const q of ['"', "'"])
          expect(delivery(name, JSON.stringify({ action, session_id: 'proc_1', data: typed(q) }, null, 2)), `${name} ${action} ${q}`).toEqual({ target: 'atlas', message: 'flights?' })
      // A note about a command, and the tool's other actions, send nothing.
      expect(delivery(name, JSON.stringify({ action: 'handoff', session_id: 'proc_1', data: typed("'") }))).toBeNull()
      expect(delivery(name, JSON.stringify({ action: 'poll', session_id: 'proc_1' }))).toBeNull()
      expect(delivery(name, JSON.stringify({ action: 'submit', session_id: 'proc_1', data: 'yes' }))).toBeNull()
    }
  })

  it('makes no delivery of a call that failed (hermes-conduit#5368)', () => {
    const args = JSON.stringify({ target: 'atlas', message: 'hi' })
    const command = JSON.stringify({ command: 'hermes -p atlas chat -Q -q "Message from 🤖 Scout (@scout): hi"' })
    for (const failed of ['{"error":"No bot named atlas"}', '{"output":"","exit_code":127,"error":null}', '{\n  "output": "usage:",\n  "exit_code": 2,\n  "more": "cut he…']) {
      expect(delivery('message_agent', args, failed), failed).toBeNull()
      expect(delivery('terminal', command, failed), failed).toBeNull()
    }
    for (const sent of [undefined, '', 'sent', '{"output":"on it","exit_code":0,"error":null}', '{"output":"{\\"exit_code\\": 2}","error":""}', '{\n  "output": "on it",\n  "exit_code": 0,\n  "more": "cut he…'])
      expect(delivery('message_agent', args, sent), sent).toEqual({ target: 'atlas', message: 'hi' })
  })

  it('names a teammate from the roster, and previews a delivery as its words', () => {
    const roster = [
      { name: 'default', title: 'Hermes' },
      { name: 'atlas', title: 'Atlas Prime' }
    ]
    expect(teammateName('atlas', roster)).toBe('Atlas Prime')
    expect(teammateName('hermes', roster)).toBe('Hermes')
    expect(teammateName('ghost', roster, 'Ghost')).toBe('Ghost')
    expect(previewText('Message from 🤖 Atlas (@atlas): found it')).toBe('Atlas: found it')
  })
})

describe('teammate replies', () => {
  const user = (key: string, text: string) => ({ kind: 'user', key, text })
  const reply = (key: string, text = 'ok', streaming = false) => ({ kind: 'assistant', key, text, streaming })
  const sent = (key: string, target: string) => ({ kind: 'tool', key, name: 'message_agent', args: JSON.stringify({ target, message: 'hi' }) })

  it('folds the bot’s replies to a delivery it didn’t ask for, until the user writes', () => {
    const items = [user('u1', 'Hi'), reply('a1'), user('u2', 'Message from 🤖 Atlas (@atlas): the build is red'), { ...reply('note'), commentaryOf: 'row-2' }, reply('a2'), reply('a3'), user('u3', 'thanks'), reply('a4')]
    expect([...teammateReplies(items)]).toEqual([
      ['a2', 'Atlas'],
      ['a3', 'Atlas']
    ])
  })

  it('leaves the report open when the bot messaged that teammate first, and a reply still streaming', () => {
    const asked = [user('u1', 'Ask Atlas'), sent('t1', 'atlas'), reply('a1'), user('u2', 'Message from 🤖 Atlas (@atlas): done'), reply('a2')]
    expect(teammateReplies(asked).size).toBe(0)
    // A message that failed asked for nothing: what Atlas writes next is unasked (hermes-conduit#5368).
    const failed = asked.map(item => (item.kind === 'tool' ? { ...item, result: '{"error":"No bot named atlas"}' } : item))
    expect([...teammateReplies(failed)]).toEqual([['a2', 'Atlas']])
    // Messaging someone else doesn't count.
    const other = [user('u1', 'Ask Iris'), sent('t1', 'iris'), user('u2', 'Message from 🤖 Atlas (@atlas): hello'), reply('a2'), reply('a3', '…', true)]
    expect([...teammateReplies(other)]).toEqual([['a2', 'Atlas']])
    // A forwarded message from a person stays the user's.
    expect(teammateReplies([user('u1', 'Message from Mom: dinner?'), reply('a1')]).size).toBe(0)
  })
})
