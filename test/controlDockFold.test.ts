// @vitest-environment happy-dom
import { act, createElement, type ComponentType } from 'react'
import { createRoot } from 'react-dom/client'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { settle } from './hookHarness'

vi.mock('../src/renderer/src/gateway', () => ({ gateway: { http: vi.fn(), rpc: vi.fn() } }))
const { gateway } = await import('../src/renderer/src/gateway')

type DockProps = { liveId: string | null; profile?: string; connected: boolean; pulse: number; onGoalActive?: (active: boolean) => void }
let ControlDock: ComponentType<DockProps>

const rpc = gateway.rpc as unknown as ReturnType<typeof vi.fn>

/** The goal's title is long and it carries criteria, the state that used to take the transcript's room. */
const snapshot = (sessionId: string, goal: Record<string, unknown> = {}) => ({
  control: {
    revision: `r-${sessionId}`,
    goal: {
      title: 'Ship the whole feature by Friday, with the tests and the docs',
      status: 'active',
      turns_used: 2,
      max_turns: 10,
      subgoals: ['Tests pass', 'Docs updated'],
      ...goal
    },
    loop: { prompt: 'Check CI', status: 'active', interval_seconds: 300, until: 'Friday 5 pm' },
    heartbeat: { prompt: 'Any news?', status: 'active', interval_seconds: 3600 }
  }
})

beforeAll(async () => {
  Object.assign(window, {
    conduit: new Proxy({ platform: 'linux' } as Record<string, unknown>, { get: (t, k: string) => (k in t ? t[k] : () => () => {}) })
  })
  // A path the node typecheck doesn't follow: the component is the renderer's, checked by tsconfig.web.json.
  const path = '../src/renderer/src/components/ControlDock'
  ;({ ControlDock } = (await import(/* @vite-ignore */ path)) as { ControlDock: ComponentType<DockProps> })
})

function mount(liveId: string) {
  const host = document.createElement('div')
  const root = createRoot(host)
  act(() => root.render(createElement(ControlDock, { liveId, connected: true, pulse: 0 })))
  return { host, root }
}

const toggles = (host: HTMLElement) => [...host.querySelectorAll<HTMLButtonElement>('button.control-toggle')]

describe('the control dock folds its rows', () => {
  beforeEach(() => {
    rpc.mockReset()
    rpc.mockImplementation(async (_method: string, params: Record<string, unknown>) => snapshot(String(params.session_id)))
  })

  it('keeps a long goal to one line, opening to its criteria', async () => {
    const { host, root } = mount('live-1')
    await settle()

    const rows = toggles(host)
    expect(rows).toHaveLength(3)
    expect(host.textContent).toContain('Goal · turn 2 of 10')
    expect(host.textContent).toContain('Ship the whole feature by Friday')
    // The folded goal shows no criteria, and the loop's Until waits in its body.
    expect(host.textContent).not.toContain('Tests pass')
    expect(host.textContent).not.toContain('Until Friday 5 pm')
    expect(rows.map(row => row.getAttribute('aria-expanded'))).toEqual(['false', 'false', 'false'])

    act(() => rows[0]!.click())
    expect(host.textContent).toContain('Tests pass')
    expect(host.textContent).toContain('Docs updated')
    expect(rows[0]!.getAttribute('aria-expanded')).toBe('true')
    expect(toggles(host)[1]!.getAttribute('aria-expanded')).toBe('false')

    act(() => toggles(host)[0]!.click())
    expect(host.textContent).not.toContain('Tests pass')
    expect(toggles(host)[0]!.getAttribute('aria-expanded')).toBe('false')

    act(() => toggles(host)[1]!.click())
    expect(host.textContent).toContain('Until Friday 5 pm')

    act(() => root.unmount())
  })

  it("shows a paused goal's reason only once its row opens", async () => {
    rpc.mockImplementation(async (_method: string, params: Record<string, unknown>) =>
      snapshot(String(params.session_id), {
        status: 'paused',
        paused_reason: 'Waiting for the release manager to sign off before continuing'
      })
    )
    const { host, root } = mount('live-1')
    await settle()

    expect(host.textContent).toContain('Goal · paused')
    expect(host.textContent).not.toContain('release manager')

    act(() => toggles(host)[0]!.click())
    expect(host.textContent).toContain('Waiting for the release manager to sign off before continuing')

    act(() => toggles(host)[0]!.click())
    expect(host.textContent).not.toContain('release manager')

    act(() => root.unmount())
  })

  it("folds again when another chat opens, keeping the same chat's rows where they were left", async () => {
    const { host, root } = mount('live-1')
    await settle()

    act(() => toggles(host)[0]!.click())
    expect(toggles(host)[0]!.getAttribute('aria-expanded')).toBe('true')

    // Hermes' next read for the same chat keeps the row open.
    act(() => root.render(createElement(ControlDock, { liveId: 'live-1', connected: true, pulse: 1 })))
    await settle()
    expect(toggles(host)[0]!.getAttribute('aria-expanded')).toBe('true')

    act(() => root.render(createElement(ControlDock, { liveId: 'live-2', connected: true, pulse: 0 })))
    await settle()
    expect(toggles(host)[0]!.getAttribute('aria-expanded')).toBe('false')
    expect(host.textContent).not.toContain('Tests pass')

    act(() => root.unmount())
  })

  it('says when the goal paused because the user stepped in, and tells the composer whether it runs', async () => {
    const told: boolean[] = []
    const host = document.createElement('div')
    const root = createRoot(host)
    const draw = (pulse: number) =>
      act(() => root.render(createElement(ControlDock, { liveId: 'live-1', connected: true, pulse, onGoalActive })))
    const onGoalActive = (active: boolean) => void told.push(active)
    draw(0)
    await settle()
    expect(told.at(-1)).toBe(true)

    rpc.mockImplementation(async (_method: string, params: Record<string, unknown>) =>
      snapshot(String(params.session_id), { status: 'paused', paused_reason: 'Interrupted by user. Use /goal resume to continue.' })
    )
    draw(1)
    await settle()
    expect(host.textContent).toContain('Goal · paused when you stepped in')
    expect(host.textContent).toContain('Resume Goal')
    expect(told.at(-1)).toBe(false)

    act(() => root.unmount())
  })
})
