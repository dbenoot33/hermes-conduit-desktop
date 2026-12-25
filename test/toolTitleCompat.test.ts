import { describe, expect, it } from 'vitest'
import { applyEvent, emptyTranscript, fromHistory } from '../src/renderer/src/state/transcript'
import { liveDoing, toolTitle } from '../src/renderer/src/state/liveDoing'

const start = (payload: unknown) => {
  const state = applyEvent(emptyTranscript, { type: 'tool.start', payload })
  const item = state.items[0]
  if (item?.kind !== 'tool') throw Error('Expected a tool row')
  return { state, item, title: liveDoing(state.items) }
}

describe('live tool titles', () => {
  it('names the task list tool the same under the name newer Hermes gives it', () => {
    for (const name of ['todo', 'todo_list']) {
      expect([toolTitle(name, false), toolTitle(name, true)]).toEqual(['Updating the plan', 'Updated the plan'])
      expect(start({ tool_id: 'a', name }).title).toBe('Updating the plan')
    }
    expect(toolTitle('todo_lists', true)).toBe('Todo lists')
  })

  it('uses the gateway’s legacy tool_name when the current name is missing', () => {
    expect(start({ tool_call_id: 'a', tool_name: 'terminal' }).title).toBe('Running a command')
  })

  it('uses the current name when available and retains a fallback without a name', () => {
    expect(start({ tool_id: 'a', name: 'terminal', tool_name: 'ignored' }).title).toBe('Running a command')
    expect(start({ tool_id: 'b', name: ' ', tool_name: 'read_file' }).title).toBe('Reading a file')
    expect(start({ tool_id: 'c' }).title).toBe('Tool…')
    expect(start({ tool_id: 'c', tool_name: '  ' }).title).toBe('Tool…')
    expect(start({ tool_id: 'c', name: 'tool', tool_name: 'terminal' }).title).toBe('Tool…')
    const padded = start({ tool_id: 'd', name: ' terminal ', tool_name: 'read_file' })
    expect(padded.item.name).toBe(' terminal ')
    expect(padded.title).toBe('Terminal…')
  })

  it('does not add a legacy input or result to the displayed details', () => {
    const legacy = { tool_call_id: 'a', tool_name: 'terminal', args: { fixture: 'input' } }
    const { state, item } = start(legacy)
    expect(item.args).toBeUndefined()
    const complete = applyEvent(state, { type: 'tool.complete', payload: { ...legacy, result: 'fixture output' } })
    expect(complete.items[0]).toMatchObject({ name: 'tool' })
    expect(complete.items[0]).not.toHaveProperty('result')
  })

  it('shows the same tool name for an ordinary call and an already-resolved deferred call after resume', () => {
    const rows = fromHistory([
      { role: 'tool', name: 'terminal', tool_call_id: 'a' },
      { role: 'tool', name: 'tool_call', tool_call_id: 'b', args: { name: 'read_file', arguments: {} } },
      { role: 'tool', tool_call_id: 'c' }
    ])
    expect(rows.map(row => row.kind === 'tool' ? toolTitle(row.name, true) : null)).toEqual(['Ran a command', 'Read a file', 'Tool'])
    expect(start({ tool_id: 'b', name: 'read_file' }).item.name).toBe('read_file')
  })
})
