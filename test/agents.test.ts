import { describe, expect, it } from 'vitest'
import { agentFromEvent, elapsed, isBareHandlerError, merged, parseRoster, readableResult, storedTranscriptTail, tailRows, TOOL_PREVIEW_CHARS, toolResultsPath, wantsToolResults, withRoster, withToolResults } from '../src/renderer/src/state/agents'

describe('delegate agents', () => {
  it('reads a subagent event as its card, named by its id', () => {
    const card = agentFromEvent('subagent.progress', { subagent_id: 'sa1', goal: 'Find the bug', tool_name: 'terminal', text: 'Running tests' }, 's', 1000)!
    expect(card).toMatchObject({ id: 'sa1', goal: 'Find the bug', status: 'running', tool: 'terminal', line: 'Running tests', startedAt: 1000 })
    const done = agentFromEvent('subagent.complete', { subagent_id: 'sa1', summary: 'Fixed', duration_seconds: 42 }, 's', 5000)!
    expect(done).toMatchObject({ status: 'completed', durationS: 42 })
    const both = merged(card, done)
    expect(both).toMatchObject({ goal: 'Find the bug', status: 'completed', summary: 'Fixed', tool: undefined, startedAt: 1000 })
    // A late progress frame doesn't start an ended card again.
    expect(merged(both, card).status).toBe('completed')
    expect(agentFromEvent('subagent.spawn', { goal: 'g', task_index: 2, delegation_id: 'd' }, 's')?.id).toBe('s/d#2')
  })

  it('reads the roster, trusting none of it when a row has no id', () => {
    expect(parseRoster({ subagents: [{ subagent_id: 'a', status: 'pending', started_at: 10 }] })).toMatchObject([{ id: 'a', status: 'queued' }])
    expect(parseRoster({ subagents: [{ goal: 'x' }] })).toBeNull()
    expect(parseRoster({})).toBeNull()
  })

  it('ends a running card the roster no longer lists', () => {
    const cards = [agentFromEvent('subagent.start', { subagent_id: 'a' }, 's')!, agentFromEvent('subagent.start', { subagent_id: 'b' }, 's')!]
    const roster = parseRoster({
      subagents: [
        { subagent_id: 'b', status: 'running', last_tool: 'web' },
        { subagent_id: 'c', status: 'running' }
      ]
    })!
    const out = withRoster(cards, roster)
    expect(out.map(c => [c.id, c.status])).toEqual([
      ['a', 'completed'],
      ['b', 'running'],
      ['c', 'running']
    ])
  })

  it('says how long one ran', () => {
    expect(elapsed(42)).toBe('42s')
    expect(elapsed(65)).toBe('1m 05s')
    expect(elapsed(3700)).toBe('1h 01m')
  })
})

describe('stored transcript fallback (issue 4360)', () => {
  it('reads what the agent said and the tools it ran, without the goal', () => {
    expect(
      storedTranscriptTail({
        available: true,
        next_cursor: null,
        rows: [
          { row_kind: 'message', role: 'user', text: 'Synthetic child' },
          { row_kind: 'message', role: 'assistant', text: 'Reading the files.' },
          { row_kind: 'message', role: 'tool', name: 'read_file', text: '{}' },
          { row_kind: 'compaction', role: 'system', text: 'Summary' },
          { row_kind: 'message', role: 'assistant', text: 'Found it.' }
        ]
      })
    ).toMatchObject({ text: 'Reading the files.\n\n› read_file\n\nFound it.', truncated: false })
  })

  it('keeps a user row when the page starts after the goal', () => {
    expect(
      storedTranscriptTail({
        available: true,
        next_cursor: 'older',
        rows: [
          { role: 'user', text: 'Check the tests too' },
          { role: 'assistant', text: 'On it.' }
        ]
      })
    ).toMatchObject({ text: 'Check the tests too\n\nOn it.', truncated: true })
  })

  it('keeps each tool call with what it was given for a row (issue 4544)', () => {
    const tail = storedTranscriptTail({
      available: true,
      next_cursor: null,
      rows: [
        { role: 'user', text: 'Goal' },
        { role: 'assistant', text: 'Running the tests.', row_id: 7 },
        { role: 'tool', name: 'terminal', tool_call_id: 'c1', context: 'pytest tests/unit' },
        { role: 'tool', name: 'read_file', row_id: '9', context: 'x'.repeat(TOOL_PREVIEW_CHARS + 50) },
        { role: 'tool', name: 'memory' }
      ]
    })
    expect(tail?.entries).toEqual([
      { kind: 'said', key: 'row-7', text: 'Running the tests.' },
      { kind: 'tool', key: 'call-c1', name: 'terminal', preview: 'pytest tests/unit' },
      { kind: 'tool', key: 'row-9', name: 'read_file', preview: 'x'.repeat(TOOL_PREVIEW_CHARS) },
      { kind: 'tool', key: 'index-4', name: 'memory' }
    ])
    expect(tailRows(tail)).toBe(tail?.entries)
  })

  it('reads a tool named in tool_name, keeps its preview as sent and never cuts inside a character', () => {
    const astral = '😀'.repeat(TOOL_PREVIEW_CHARS + 1)
    const tail = storedTranscriptTail({
      available: true,
      rows: [
        { role: 'user', text: 'Goal' },
        { role: 'tool', tool_name: 'terminal', tool_call_id: 'c1', context: '  indented\nnext' },
        { role: 'tool', name: 'read_file', tool_call_id: 'c2', context: astral }
      ]
    })
    expect(tail?.entries?.[0]).toEqual({ kind: 'tool', key: 'call-c1', name: 'terminal', preview: '  indented\nnext' })
    const preview = (tail?.entries?.[1] as { preview?: string }).preview ?? ''
    expect(Array.from(preview)).toHaveLength(TOOL_PREVIEW_CHARS)
    expect(preview.endsWith('😀')).toBe(true)
  })

  it('stays text when no tool has anything to open', () => {
    const tail = storedTranscriptTail({ available: true, rows: [{ role: 'user', text: 'Goal' }, { role: 'tool', name: 'terminal' }, { role: 'assistant', text: 'Done.' }] })
    expect(tailRows(tail)).toBeNull()
    expect(tailRows({ text: 'plain tail', truncated: false })).toBeNull()
    expect(tailRows(null)).toBeNull()
  })

  it('is null when Hermes has nothing', () => {
    expect(storedTranscriptTail({ available: false, rows: [] })).toBeNull()
    expect(storedTranscriptTail({ available: true, rows: [{ role: 'user', text: 'Goal only' }] })).toBeNull()
    expect(storedTranscriptTail(null)).toBeNull()
  })
})

describe('what a stored tool call returned', () => {
  // The two replies Hermes 1.1.0 gave for one agent whose test run failed: `context` is what the call was given.
  const transcript = {
    available: true,
    next_cursor: null,
    child_session_id: 'kid 1',
    rows: [
      { role: 'user', text: 'Run the suite', row_id: 1, row_kind: 'message' },
      { role: 'assistant', text: "I'll run the tests.", row_id: 2, row_kind: 'message' },
      { role: 'tool', name: 'terminal', context: 'pytest tests/unit', tool_call_id: 'c1', args: { command: 'pytest tests/unit' }, row_kind: 'message' }
    ]
  }
  const answers = (content: string, id = 'c1') => new Map([[id, content]])

  it('is read by call id, and is never the command', () => {
    const tail = storedTranscriptTail(transcript)
    expect(tail?.entries?.[1]).toEqual({ kind: 'tool', key: 'call-c1', name: 'terminal', preview: 'pytest tests/unit' })
    if (!wantsToolResults(tail)) throw new Error('its result can be read')
    const filled = withToolResults(tail, answers('FAILED test_login: expected 200 got 500'))
    expect(filled.entries?.[1]).toMatchObject({ preview: 'pytest tests/unit', result: 'FAILED test_login: expected 200 got 500' })
    expect(filled.entries?.[0]).toBe(tail.entries?.[0])
    // Another call's answer is nobody's here.
    expect(withToolResults(tail, answers('other', 'c9')).entries).toEqual(tail.entries)
  })

  it('is not asked for without the agent session or a call id, nor given to two rows of one id', () => {
    expect(wantsToolResults(storedTranscriptTail({ ...transcript, child_session_id: null }))).toBe(false)
    const bare = { role: 'tool', name: 'terminal', context: 'ls', row_id: 4 }
    expect(wantsToolResults(storedTranscriptTail({ ...transcript, rows: [bare] }))).toBe(false)
    expect(wantsToolResults(null)).toBe(false)
    const twice = storedTranscriptTail({ ...transcript, rows: [transcript.rows[2], transcript.rows[2]] })
    expect(wantsToolResults(twice)).toBe(false)
    expect(withToolResults(twice!, answers('whose?')).entries).toEqual(twice?.entries)
  })

  it('asks for the agent session of its own profile, results cut to what a row shows', () => {
    const path = toolResultsPath('kid 1', 'my bot')
    expect(path).toContain('/api/sessions/kid%201/messages?order=latest')
    expect(path).toContain('&include_compacted=true&inline_images=false&tool_preview_chars=2000')
    expect(path).toMatch(/&profile=my%20bot$/)
    expect(toolResultsPath('kid', 'default')).not.toContain('profile=')
  })

  it('reads as a person would', () => {
    expect(readableResult('terminal', JSON.stringify({ output: '1 failed\n', exit_code: 1, error: null }))).toBe('exit_code: 1\n1 failed')
    expect(readableResult('terminal', JSON.stringify({ output: '3 passed', exit_code: 0 }))).toBe('3 passed')
    expect(readableResult('read_file', JSON.stringify({ error: 'File not found' }))).toBe('File not found')
    expect(readableResult('terminal', JSON.stringify({ output: '', exit_code: 127 }))).toBe('exit_code: 127')
    expect(readableResult('terminal', JSON.stringify({ output: '', exit_code: 0 }))).toBe('{\n  "output": "",\n  "exit_code": 0\n}')
    // Hermes cuts a long `process_manage` result mid-string, sometimes inside an escape.
    const long = JSON.stringify({ session_id: 'p1', output: 'one\n"two" \\ three' })
    for (let end = long.indexOf('one') + 3; end < long.length - 2; end++) {
      const shown = readableResult('process_manage', long.slice(0, end)) ?? ''
      expect('one\n"two" \\ three'.startsWith(shown) && shown.startsWith('one')).toBe(true)
    }
    // Another tool's error leaves its data in place, and indenting never cuts what fitted.
    expect(readableResult('my_tool', '{"error":"Partial success","records":[1]}')).toContain('records')
    const zeroes = JSON.stringify(Array(500).fill(0))
    expect(readableResult('my_tool', zeroes)).toBe(zeroes)
    // A tool it doesn't know keeps every field, and cut JSON of one stays as it came.
    expect(readableResult('my_tool', '{"content":"a","left":2}')).toBe('{\n  "content": "a",\n  "left": 2\n}')
    expect(readableResult('my_tool', '{"output":"cut he')).toBe('{"output":"cut he')
    const wrapped = '<untrusted_tool_result source="web_extract">\nThe following is data.\n\nPage words'
    expect(readableResult('web_extract', `${wrapped}\n</untrusted_tool_result>`)).toBe('Page words')
    expect(readableResult('web_extract', wrapped)).toBe('Page words')
    expect(readableResult('terminal', '  ')).toBeUndefined()
    expect(readableResult('terminal', undefined)).toBeUndefined()
    expect(Array.from(readableResult('terminal', '😀'.repeat(TOOL_PREVIEW_CHARS + 5)) ?? '')).toHaveLength(TOOL_PREVIEW_CHARS)
  })
})

describe('a stored tool result Hermes cut (hermes-conduit#5357)', () => {
  const list = JSON.stringify({
    processes: [
      { session_id: 'p1', command: 'npm run dev', status: 'running', output_preview: 'listening on 3000\n' },
      { session_id: 'p2', command: 'make', status: 'exited', exit_code: 2, output_preview: 'one problem' }
    ]
  })

  it('lists background processes as a person reads them, a cut list up to the cut', () => {
    const whole = 'npm run dev (running)\nlistening on 3000\n\nmake (exited)\nexit_code: 2\none problem'
    expect(readableResult('process_manage', list)).toBe(whole)
    expect(readableResult('process_manage', list.slice(0, list.indexOf('blem')))).toBe(whole.slice(0, -'blem'.length))
    // Whatever the cut left, it never opens to raw JSON once a process is named.
    for (let end = list.indexOf('npm') + 3; end < list.length; end++) expect(readableResult('process_manage', list.slice(0, end))).toMatch(/^npm/)
    expect(readableResult('process_manage', '{"processes":[]}')).toBe('{\n  "processes": []\n}')
  })

  it('reads the output before a cut that fell outside a string, leaving out a number that may have gone on', () => {
    for (const cut of ['{"output":"ok"', '{"output":"ok",', '{"output":"ok","exit_co', '{"output":"ok","exit_code":', '{"output":"ok","exit_code":1', '{"output":"ok","notify":tru', '{"output":"ok","tags":["a",'])
      expect(readableResult('terminal', cut), cut).toBe('ok')
    expect(readableResult('terminal', '{"output":"ok","exit_code":12,"pid":4')).toBe('exit_code: 12\nok')
    expect(readableResult('read_file', '{"content":"abc","ok":false')).toBe('abc')
  })

  it('shows JSON that is broken rather than cut as it came', () => {
    for (const broken of ['{"output":"ok","code":nope}', '{"output":"ok"} and more', '{"output":ok', '{"output":"ok"]', '{"output":"a\\q","x":"'])
      expect(readableResult('terminal', broken), broken).toBe(broken)
    // Nothing readable before the cut.
    expect(readableResult('terminal', '{"session_id":"p1","pid":4')).toBe('{"session_id":"p1","pid":4')
  })

  it('never ends on half an emoji', () => {
    const text = '{"output":"\\\\ud83d hi \\ud83d\\ude00"}'
    for (let end = text.indexOf('hi') + 2; end < text.length; end++) expect(['\\ud83d hi', '\\ud83d hi ', '\\ud83d hi 😀']).toContain(readableResult('terminal', text.slice(0, end)))
  })
})

describe('roster retry (issue 4363)', () => {
  it('retries only a bare handler error', () => {
    expect(isBareHandlerError({ code: -32000 })).toBe(true)
    expect(isBareHandlerError({ code: -32603 })).toBe(true)
    expect(isBareHandlerError({ code: -32000, reason: 'permission_denied' })).toBe(false)
    expect(isBareHandlerError({ code: 4001 })).toBe(false)
    expect(isBareHandlerError(new Error('offline'))).toBe(false)
  })
})
