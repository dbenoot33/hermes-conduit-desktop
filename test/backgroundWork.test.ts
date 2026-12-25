// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest'
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { backgroundWorkLine } from '../src/renderer/src/state/backgroundWork'
import { seenRunningProcesses } from '../src/renderer/src/state/processes'
import type { ChatTask } from '../src/renderer/src/state/chatTasks'

// A chat still working in the background says so on one line (desktop issue 779, Eric 2026-11-29).
const task = (id: string, status: string): ChatTask => ({ id, title: id, status, board: 'default', boardName: 'Default' })
const none = { agents: 0, turnRunning: false, processes: 0, tasks: [] as ChatTask[] }

describe('The background work line', () => {
  it('counts each kind still running beside "Working in the background"', () => {
    const line = backgroundWorkLine({ ...none, processes: 1, tasks: [task('a', 'running'), task('b', 'todo'), task('c', 'done')] })
    expect(line.headline).toBe('Working in the background')
    expect(line.details).toEqual(['Kanban · 1 of 3 running', 'Processes: 1'])
    expect(line).toMatchObject({ working: true, blocked: false, settled: false })
  })

  it('a process alone keeps the chat working', () => {
    const line = backgroundWorkLine({ ...none, processes: 1 })
    expect(line.headline).toBe('Working in the background')
    expect(line.details).toEqual(['Processes: 1'])
    expect(line.working).toBe(true)
  })

  it('waits for its agents once the turn has ended, and counts them while it runs', () => {
    const waiting = backgroundWorkLine({ ...none, agents: 2, tasks: [task('a', 'running')] })
    expect(waiting.headline).toBe('Waiting for 2 background agents')
    expect(waiting.details).toEqual(['Kanban · 1 of 1 running'])
    const running = backgroundWorkLine({ ...none, agents: 2, turnRunning: true })
    expect(running.headline).toBe('Working in the background')
    expect(running.details).toEqual(['Agents: 2'])
  })

  it('a blocked task alone is red and named, and still can’t be hidden', () => {
    const line = backgroundWorkLine({ ...none, tasks: [task('a', 'blocked')] })
    expect(line.headline).toBe('Kanban: 1 blocked')
    expect(line.details).toEqual([])
    expect(line).toMatchObject({ working: false, blocked: true, settled: false })
    const mixed = backgroundWorkLine({ ...none, tasks: [task('a', 'blocked'), task('b', 'running')] })
    expect(mixed.headline).toBe('Working in the background')
    expect(mixed.details).toEqual(['Kanban · 1 of 2 running · 1 blocked'])
    expect(mixed.blocked).toBe(true)
  })

  it('says it finished once nothing is open', () => {
    const line = backgroundWorkLine({ ...none, tasks: [task('a', 'done')] })
    expect(line.headline).toBe('Background work finished')
    expect(line).toMatchObject({ working: false, settled: true, details: [] })
  })
})

describe('The background work dock', () => {
  const props = { agents: [], running: false, processes: [], tasks: [], chatKey: 'c1', steer: async () => true, stop: async () => undefined, tail: async () => null, kill: async () => null }
  async function draw(extra: Record<string, unknown>) {
    const path = '../src/renderer/src/components/BackgroundWorkDock.tsx'
    const { BackgroundWorkDock } = (await import(/* @vite-ignore */ path)) as { BackgroundWorkDock: unknown }
    const box = document.createElement('div')
    document.body.append(box)
    const root = createRoot(box)
    const render = (more: Record<string, unknown>) => act(() => root.render(createElement(BackgroundWorkDock as never, { ...props, ...more })))
    render(extra)
    return { box, root, render }
  }

  it('draws nothing for a chat with no background work', async () => {
    const { box, root } = await draw({})
    expect(box.querySelector('.background-work-dock')).toBeNull()
    act(() => root.unmount())
  })

  it('is one working line for processes and tasks, opening to both, with no ×', async () => {
    const { box, root } = await draw({
      processes: [{ id: 'p1', command: 'npm run dev', status: 'running' }],
      tasks: [task('a', 'running')]
    })
    expect(box.querySelectorAll('.background-work-dock')).toHaveLength(1)
    expect(box.querySelector('.plan-toggle canvas.orb[data-state="working"]')).not.toBeNull()
    expect(box.querySelector('.plan-toggle')?.textContent).toContain('Working in the background')
    expect(box.querySelector('.background-work-details')?.textContent).toBe('Kanban · 1 of 1 running · Processes: 1')
    expect(box.querySelector('.staged-remove')).toBeNull()
    act(() => (box.querySelector('.plan-toggle') as HTMLElement).click())
    const sections = [...box.querySelectorAll('.agent-section')].map(el => el.textContent)
    expect(sections).toEqual(['Background processes', 'Kanban tasks'])
    expect(box.querySelector('.process-command')?.textContent).toBe('npm run dev')
    expect(box.querySelector('.chat-task-open')).not.toBeNull()
    act(() => root.unmount())
  })

  it('stops spinning once the work is done, and × hides it until new work starts', async () => {
    const { box, root, render } = await draw({ tasks: [task('a', 'done')] })
    expect(box.querySelector('.plan-toggle canvas.orb')).toBeNull()
    expect(box.querySelector('.plan-toggle')?.textContent).toContain('Background work finished')
    act(() => (box.querySelector('.plan-toggle') as HTMLElement).click())
    act(() => (box.querySelector('.chat-task-open') as HTMLElement).click())
    act(() => (box.querySelector('.staged-remove') as HTMLElement).click())
    expect(box.querySelector('.background-work-dock')).toBeNull()
    render({ tasks: [task('a', 'done'), task('b', 'running')] })
    expect(box.querySelector('.background-work-dock')).not.toBeNull()
    // Back collapsed, without the finished task's panel.
    expect(box.querySelector('.plan-items')).toBeNull()
    expect(box.querySelector('.task-panel')).toBeNull()
    act(() => root.unmount())
  })

  it('leaves out a process that had already exited, but keeps one it saw running', async () => {
    const exited = { id: 'p0', command: 'old build', status: 'exited', output: '' }
    // The chat's seen-running gate lives in useAgents now; the dock receives its result.
    const seen = new Set<string>()
    const gated = (list: typeof exited[]) => seenRunningProcesses(seen, list as never) as typeof exited[]
    const { box, root, render } = await draw({ processes: gated([exited]) })
    expect(box.querySelector('.background-work-dock')).toBeNull()
    render({ processes: gated([exited, { id: 'p1', command: 'npm run dev', status: 'running', output: '' }]) })
    expect(box.querySelector('.plan-toggle')?.textContent).toContain('Working in the background')
    render({ processes: gated([exited, { id: 'p1', command: 'npm run dev', status: 'exited', output: '' }]) })
    expect(box.querySelector('.plan-toggle')?.textContent).toContain('Background work finished')
    act(() => (box.querySelector('.plan-toggle') as HTMLElement).click())
    expect([...box.querySelectorAll('.process-command')].map(el => el.textContent)).toEqual(['npm run dev'])
    act(() => root.unmount())
  })
})

describe('a process the chat saw running', () => {
  const running = { id: 'p1', title: 'build', status: 'running', startedAt: 1 } as never
  const exited = { id: 'p1', title: 'build', status: 'exited', startedAt: 1 } as never
  it('shows its exit in this chat but not in another', () => {
    const first = new Set<string>()
    expect(seenRunningProcesses(first, [running])).toEqual([running])
    expect(seenRunningProcesses(first, [exited])).toEqual([exited])
    const other = new Set<string>()
    expect(seenRunningProcesses(other, [exited])).toEqual([])
  })
})

describe("an agent's Live output (issue 4544)", () => {
  it('draws tool calls as compact rows that open to what they were given and returned', async () => {
    const path = '../src/renderer/src/components/BackgroundWorkCards.tsx'
    const { AgentCard } = (await import(/* @vite-ignore */ path)) as { AgentCard: unknown }
    const box = document.createElement('div')
    document.body.append(box)
    const root = createRoot(box)
    const tail = async () => ({
      text: 'Running the tests.\n\n› terminal\n\n› memory\n\n› read_file',
      truncated: true,
      entries: [
        { kind: 'said', key: 'a', text: 'Running the tests.' },
        { kind: 'tool', key: 'b', name: 'terminal', preview: 'pytest tests/unit', result: '3 passed\n1 failed' },
        { kind: 'tool', key: 'c', name: 'memory' },
        { kind: 'tool', key: 'd', name: 'read_file', preview: 'a.txt' }
      ]
    })
    const agent = { id: 'sa1', goal: 'Check', status: 'running', depth: 0 }
    act(() => root.render(createElement('ul', null, createElement(AgentCard as never, { agent, now: 0, steer: async () => true, stop: async () => undefined, tail }))))
    const button = [...box.querySelectorAll('button')].find(b => b.textContent === 'Live output') as HTMLElement
    await act(async () => button.click())
    expect(box.querySelector('pre.agent-output')).toBeNull()
    expect(box.querySelector('.agent-said')?.textContent).toBe('Running the tests.')
    const rows = [...box.querySelectorAll('.agent-tool')]
    expect(rows.map(r => r.querySelector('.agent-tool-title')?.textContent)).toEqual(['Ran a command', 'Updated memory', 'Read a file'])
    expect(rows[0].tagName).toBe('DETAILS')
    expect(rows[0].querySelector('.agent-tool-about')?.textContent).toBe('pytest tests/unit')
    expect([...rows[0].querySelectorAll('.agent-tool-result')].map(r => r.textContent)).toEqual(['pytest tests/unit', '3 passed\n1 failed'])
    expect(rows[2].querySelector('.agent-tool-result')?.textContent).toBe('a.txt')
    expect(rows[1].tagName).toBe('DIV')
    expect(box.querySelector('.agent-output-rows > .meta')?.textContent).toBe('…')
    act(() => root.unmount())
  })

  it('keeps the plain text of the live log', async () => {
    const path = '../src/renderer/src/components/BackgroundWorkCards.tsx'
    const { AgentCard } = (await import(/* @vite-ignore */ path)) as { AgentCard: unknown }
    const box = document.createElement('div')
    document.body.append(box)
    const root = createRoot(box)
    const tail = async () => ({ text: 'Live text from the tail', truncated: false })
    const agent = { id: 'sa1', goal: 'Check', status: 'running', depth: 0 }
    act(() => root.render(createElement('ul', null, createElement(AgentCard as never, { agent, now: 0, steer: async () => true, stop: async () => undefined, tail }))))
    const button = [...box.querySelectorAll('button')].find(b => b.textContent === 'Live output') as HTMLElement
    await act(async () => button.click())
    expect(box.querySelector('pre.agent-output')?.textContent).toBe('Live text from the tail')
    expect(box.querySelector('.agent-tool')).toBeNull()
    act(() => root.unmount())
  })

  it('gives two calls with one id a key each, by what they show, so an opened one never passes to the other (hermes-conduit#5357)', async () => {
    const path = '../src/renderer/src/components/BackgroundWorkCards.tsx'
    const { TailRows } = (await import(/* @vite-ignore */ path)) as { TailRows: unknown }
    const box = document.createElement('div')
    const root = createRoot(box)
    const said = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const call = (preview: string) => ({ kind: 'tool', key: 'call-c1', name: 'terminal', preview })
    const draw = (entries: unknown[]) => act(() => root.render(createElement(TailRows as never, { entries, older: false } as never)))
    try {
      draw([call('make a'), call('make b'), call('make b')])
      const rows = [...box.querySelectorAll('details')]
      expect(rows).toHaveLength(3)
      rows[1]!.open = true
      // The first leaves as the window moves on: the opened one is still the call it was.
      draw([call('make b'), call('make c'), call('make b')])
      expect([...box.querySelectorAll('details')].map(row => [row.textContent?.includes('make b'), row.open])).toEqual([
        [true, true],
        [false, false],
        [true, false]
      ])
      expect(said.mock.calls.filter(([line]) => String(line).includes('same key'))).toEqual([])
    } finally {
      said.mockRestore()
      act(() => root.unmount())
    }
  })

  it("keys a row Hermes kept without an id by what it shows, so an opened row never passes to a neighbour", async () => {
    const path = '../src/renderer/src/components/BackgroundWorkCards.tsx'
    const { tailRowKey } = (await import(/* @vite-ignore */ path)) as { tailRowKey: (e: unknown) => string }
    expect(tailRowKey({ kind: 'tool', key: 'call-c1', name: 'terminal', preview: 'x' })).toBe('call-c1')
    const before = tailRowKey({ kind: 'tool', key: 'index-1', name: 'terminal', preview: '3 passed' })
    const after = tailRowKey({ kind: 'tool', key: 'index-1', name: 'web_search', preview: 'results' })
    expect(before).not.toBe(after)
    expect(tailRowKey({ kind: 'tool', key: 'index-1', name: 'terminal', preview: '3 passed' })).toBe(before)
  })
})
