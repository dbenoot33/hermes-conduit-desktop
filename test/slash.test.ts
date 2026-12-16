import { describe, expect, it } from 'vitest'
import { question } from '../src/renderer/src/state/stepSummaries'
import {
  botChatResetRefused,
  composerSlash,
  helpText,
  isResetCommand,
  looksLikeSlashCommand,
  normalizeCatalog,
  parseSlashCommand,
  parseSlashResult,
  sideAgentNote,
  SEND_REFUSED,
  sendDidNotGo,
  suggestCommands,
  wantsDispatch
} from '../src/renderer/src/state/slash'
import { addOutput, applyEvent, emptyTranscript } from '../src/renderer/src/state/transcript'

describe('a typed slash command', () => {
  it('is a / and a bare name at the start, as Hermes reads it', () => {
    expect(looksLikeSlashCommand('/undo')).toBe(true)
    expect(looksLikeSlashCommand('/goal ship it\nand test')).toBe(true)
    expect(looksLikeSlashCommand('/usr/local is full')).toBe(false)
    expect(looksLikeSlashCommand('run /clean')).toBe(false)
    expect(parseSlashCommand('/Goal  ship it\n  and test ')).toEqual({ name: 'goal', arg: 'ship it\n  and test' })
    expect(parseSlashCommand('/')).toEqual({ name: '', arg: '' })
  })

  it('knows /new by any of its names, whatever follows it, so a Bot Chat compacts instead', () => {
    expect(isResetCommand('/new')).toBe(true)
    expect(isResetCommand('  /Reset fresh start')).toBe(true)
    expect(isResetCommand('/clear')).toBe(true)
    expect(isResetCommand('/news')).toBe(false)
    expect(isResetCommand('start /new')).toBe(false)
  })
})

describe('the suggestions', () => {
  const catalog = normalizeCatalog({
    categories: [{ name: 'Session', pairs: [['/new', 'Start a new session (usage: /new [name])'], ['/reset', 'alias'], ['/history', 'Show history']] }],
    pairs: [['/work', 'A skill']],
    canon: { '/reset': '/new' }
  })

  it('are Hermes’ catalog with aliases folded in, without what an app chat can’t run', () => {
    const neu = catalog.find(c => c.name === 'new')!
    expect(neu).toEqual({ name: 'new', aliases: ['reset'], description: 'Start a new session' })
    expect(catalog.some(c => c.name === 'reset' || c.name === 'history')).toBe(false)
    expect(catalog.some(c => c.name === 'work')).toBe(true)
    // Conduit's own fill in what an older Hermes doesn't list.
    expect(catalog.some(c => c.name === 'btw' && c.description)).toBe(true)
  })

  it('list the user’s own quick commands, first when nothing is typed, even one named like a hidden built-in (issue 1430)', () => {
    // Shaped as tui_gateway's command_catalog returns it: quick commands in the "User commands" category and in `pairs`.
    const raw = {
      categories: [
        { name: 'Session', pairs: [['/new', 'Start a new session']] },
        { name: 'User commands', pairs: [['/zz-deploy-check', 'Run the deploy check'], ['/update', 'alias → /zz-deploy-check']] }
      ],
      pairs: [['/new', 'Start a new session'], ['/zz-deploy-check', 'Run the deploy check'], ['/update', 'alias → /zz-deploy-check'], ...Array.from({ length: 30 }, (_, i) => [`/skill-${i}`, 'A skill'])],
      canon: { '/zz-deploy-check': '/zz-deploy-check', '/update': '/update' }
    }
    const list = normalizeCatalog(raw)
    expect(list.find(c => c.name === 'zz-deploy-check')).toMatchObject({ description: 'Run the deploy check', custom: true })
    expect(list.find(c => c.name === 'update')).toMatchObject({ custom: true })
    expect(suggestCommands(list, '/').slice(0, 2).map(c => c.name)).toEqual(['update', 'zz-deploy-check'])
    expect(suggestCommands(list, '/zz').map(c => c.name)).toEqual(['zz-deploy-check'])
    // Without the catalog's category, a hidden name stays hidden.
    expect(normalizeCatalog({ pairs: [['/update', 'Update Hermes']] }).some(c => c.name === 'update')).toBe(false)
  })

  it('offer /restart, which Conduit runs as Restart Gateway (hermes-conduit issue 4292)', () => {
    expect(normalizeCatalog({ pairs: [['/restart', 'Restart the gateway']] }).some(c => c.name === 'restart')).toBe(true)
    expect(normalizeCatalog({}).some(c => c.name === 'restart')).toBe(true)
  })

  it('hide /backup and /mute, which Hermes refuses for an app chat, and show /pause, which it runs (issue 3633)', () => {
    const names = normalizeCatalog({
      categories: [{ name: 'Session', pairs: [['/pause', 'Pause new work'], ['/mute', 'Silence this chat'], ['/backup', 'Snapshots']] }],
      pairs: [['/snapshot', 'Retired']]
    }).map(c => c.name)
    expect(names).toContain('pause')
    expect(names.some(n => n === 'mute' || n === 'backup' || n === 'snapshot')).toBe(false)
  })

  it('hide /mcp, which Hermes refuses for an app chat (issue 4156)', () => {
    const names = normalizeCatalog({
      categories: [{ name: 'Tools & Skills', pairs: [['/mcp', 'Manage MCP servers and tools interactively']] }]
    }).map(c => c.name)
    expect(names).not.toContain('mcp')
  })

  it('put names that start with what’s typed first, then aliases, then the rest', () => {
    const names = suggestCommands(catalog, '/re').map(c => c.name)
    expect(names.slice(0, 4)).toEqual(['reload-mcp', 'reload-skills', 'restart', 'retry'])
    expect(names.indexOf('new')).toBeGreaterThan(names.indexOf('retry'))
    expect(suggestCommands(catalog, '/').length).toBe(8)
    expect(suggestCommands(catalog, '/zzz')).toEqual([])
  })

  it('make /help a list', () => {
    expect(helpText([{ name: 'new', aliases: ['reset'], description: 'Start' }])).toContain('- `/new` (/reset) — Start')
  })
})

describe('what Hermes answers', () => {
  it('is output, words to send, words for the composer, or another command', () => {
    expect(parseSlashResult({ output: 'Hermes v0.23', warning: 'careful' })).toEqual({ type: 'output', output: 'Hermes v0.23\n\ncareful' })
    expect(parseSlashResult({ output: '(no output)' })).toEqual({ type: 'output', output: '' })
    expect(parseSlashResult({ type: 'send', message: 'second question' })).toEqual({ type: 'send', message: 'second question' })
    expect(parseSlashResult({ type: 'skill', name: 'work', message: 'BODY', display: '/work fix' })).toEqual({ type: 'send', message: 'BODY', display: '/work fix' })
    expect(parseSlashResult({ type: 'prefill', message: 'first', notice: 'Undid 1 turn' })).toEqual({ type: 'prefill', message: 'first', notice: 'Undid 1 turn' })
    expect(parseSlashResult({ type: 'alias', target: '/new' })).toEqual({ type: 'alias', target: '/new' })
    expect(parseSlashResult(null)).toBeNull()
  })

  it('sends a turned-down command to command.dispatch', () => {
    expect(wantsDispatch(Object.assign(new Error('skill command'), { code: 4018 }))).toBe(true)
    expect(wantsDispatch(new Error('skill command: use command.dispatch for /work'))).toBe(true)
    expect(wantsDispatch(new Error('no user messages to undo'))).toBe(false)
  })
})

describe('a side agent’s answer', () => {
  it('lands in the chat as a note beside the turn', () => {
    expect(sideAgentNote('btw', 't1', 'Yes.', 'is it done?')).toBe('[btw "is it done?"]\nYes.')
    expect(sideAgentNote('background', 't2', 'Done.')).toBe('[bg t2]\nDone.')
    const state = applyEvent(emptyTranscript, { type: 'btw.complete', payload: { task_id: 't1', text: 'Yes.', question: 'q' } })
    expect(state.items.at(-1)).toMatchObject({ kind: 'output', text: '[btw "q"]\nYes.', format: 'markdown' })
    const summary = applyEvent(emptyTranscript, { type: 'btw.complete', payload: { task_id: 't3', text: 'I first…', question: question('English', 18) } })
    expect(summary.items).toHaveLength(0)
    expect(addOutput(emptyTranscript, { command: '/version', text: 'v1', format: 'plain' }).items[0]).toMatchObject({ kind: 'output', command: '/version' })
  })
})

describe('off-screen call send outcomes (issue 806)', () => {
  it('shares one refusal rule for a bot chat reset with attachments', () => {
    expect(botChatResetRefused(true, [{}], '/new')).toBe(true)
    expect(botChatResetRefused(false, [{}], '/new')).toBe(false)
    expect(botChatResetRefused(true, [], '/new')).toBe(false)
    expect(botChatResetRefused(true, [{}], 'hello')).toBe(false)
    expect(SEND_REFUSED).not.toBe(false)
  })

  it('counts a refused send as one that didn’t go, so the composer gives the draft back', () => {
    expect(sendDidNotGo(SEND_REFUSED)).toBe(true)
    expect(sendDidNotGo(false)).toBe(true)
    expect(sendDidNotGo(true)).toBe(false)
    expect(sendDidNotGo('chat-id')).toBe(false)
    expect(sendDidNotGo(undefined)).toBe(false)
  })
})

describe("a call's send while its chat is off screen (desktop#804)", () => {
  it('refuses a slash command with a line saying where it works, and a bot chat reset with attachments', async () => {
    const { offScreenCallRefusal } = await import('../src/renderer/src/state/slash')
    expect(offScreenCallRefusal(false, [], '/model')).toBe("Open the call's chat to use a slash command.")
    expect(offScreenCallRefusal(true, [{}], '/new')).toBe('This agent chat never resets. Remove the attachments to compact it instead.')
    expect(offScreenCallRefusal(false, [], 'What is /etc for?')).toBeNull()
    expect(offScreenCallRefusal(false, [], 'Hello')).toBeNull()
  })
})

describe('a typed /queue or /steer (desktop issue 1694)', () => {
  it('sends the message with that one send’s mode, never as a command', () => {
    expect(composerSlash('queue', 'Summarize the previous reply')).toEqual({ type: 'message', text: 'Summarize the previous reply', mode: 'queue' })
    expect(composerSlash('q', 'Summarize the previous reply')).toEqual({ type: 'message', text: 'Summarize the previous reply', mode: 'queue' })
    expect(composerSlash('steer', 'keep it short')).toEqual({ type: 'message', text: 'keep it short', mode: 'steer' })
    expect(composerSlash('s', 'keep it short')).toEqual({ type: 'message', text: 'keep it short', mode: 'steer' })
    // The words go as typed: a command in them is queued, not run.
    expect(composerSlash('queue', '/compact')).toEqual({ type: 'message', text: '/compact', mode: 'queue' })
    // `/queue add <message>` adds the message, as the phone reads it.
    expect(composerSlash('queue', 'add the files')).toEqual({ type: 'message', text: 'the files', mode: 'queue' })
    expect(composerSlash('queue', 'list the files')).toEqual({ type: 'message', text: 'list the files', mode: 'queue' })
  })

  it('answers with its usage when it has no message, and runs Hermes’ queue words on the queue', () => {
    const emptySteer = composerSlash('steer', '')
    expect(emptySteer?.type === 'note' ? emptySteer.text : '').toContain('Usage: /steer <message>')
    const add = composerSlash('queue', 'add ')
    expect(add?.type === 'queue' && add.plan.kind === 'usage' ? add.plan.text : '').toContain('Usage: /queue [add] <message>')
    // A bare `/queue` lists the queue, as Hermes' own clients do.
    expect(composerSlash('queue', '  ')).toEqual({ type: 'queue', plan: { kind: 'list' } })
    expect(composerSlash('q', 'list')).toEqual({ type: 'queue', plan: { kind: 'list' } })
    expect(composerSlash('queue', 'rm 2')).toEqual({ type: 'queue', plan: { kind: 'remove', index: 2 } })
    expect(composerSlash('queue', 'clear')).toEqual({ type: 'queue', plan: { kind: 'clear' } })
    expect(composerSlash('queue', 'Clear the backlog')).toEqual({ type: 'message', text: 'Clear the backlog', mode: 'queue' })
  })

  it('leaves every other command to Hermes', () => {
    expect(composerSlash('undo', '')).toBeNull()
    expect(composerSlash('model', 'glm-5')).toBeNull()
    expect(composerSlash('', '')).toBeNull()
  })
})
