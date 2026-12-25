// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

afterEach(() => {
  document.body.innerHTML = ''
})

async function mount(needs: number, glow?: (name?: string | null) => string) {
  const path = '../src/renderer/src/components/WorkRing.tsx'
  const { WorkRing } = (await import(/* @vite-ignore */ path)) as { WorkRing: unknown }
  const glowPath = '../src/renderer/src/components/GlowColors.tsx'
  const { GlowContext } = (await import(/* @vite-ignore */ glowPath)) as { GlowContext: import('react').Context<(name?: string | null) => string> }
  const host = document.createElement('div')
  document.body.append(host)
  const ring = createElement(WorkRing as never, { needs, bot: 'furina' } as never)
  act(() => createRoot(host).render(glow ? createElement(GlowContext.Provider, { value: glow }, ring) : ring))
  return host.querySelector('.work-ring')!
}

describe('a bot at work, on its face', () => {
  it('circles a working bot, and rings one that needs you with the count', async () => {
    const working = await mount(0)
    expect(working.className).toBe('work-ring working')
    expect(working.querySelector('.work-ring-count')).toBeNull()
    expect(working.getAttribute('aria-hidden')).toBe('true')
    const needs = await mount(3)
    expect(needs.className).toBe('work-ring needs')
    expect(needs.querySelector('.work-ring-count')?.textContent).toBe('3')
  })

  it("turns in the bot's own glow color, as the phone's comet does, and needs you stays amber (app.css)", async () => {
    const ring = (await mount(0, name => (name === 'furina' ? 'rgb(90, 140, 230)' : 'gold'))) as HTMLElement
    expect(ring.style.getPropertyValue('--work-color')).toBe('rgb(90, 140, 230)')
    const css = readFileSync(join(__dirname, '../src/renderer/src/styles/app.css'), 'utf8')
    expect(css).toMatch(/\.work-ring\.working::before \{[^}]*var\(--work-color, var\(--working\)\) 45%[^}]*var\(--work-color, var\(--working\)\)\s*\);/)
    expect(css).toMatch(/\.work-ring\.needs \{\s*border: 2px solid var\(--warning\);/)
  })

  it('shows what a working bot is doing now, else Working (never its last message), after an orb of the step, and the words for needs you (BotsHome.tsx)', () => {
    const src = readFileSync(join(__dirname, '../src/renderer/src/components/BotsHome.tsx'), 'utf8')
    expect(src).toMatch(/\(tile\.own && liveDoing\?\.bot\.toLowerCase\(\) === bot\.name\.toLowerCase\(\) \? liveDoing\.text : null\) \|\| \(tile\.own \? otherChatsDoing\?\.get\(bot\.name\) : null\) \|\| botWork\?\.doing \|\| null;/)
    expect(src).toMatch(/<span className="meta bot-side-working">\s*<Orb state=\{orbForDoing\(doingNow\)\} \/>\s*<span className="bot-side-doing">\{doingNow \|\| t\("Working"\)\}<\/span>/)
    const app = readFileSync(join(__dirname, '../src/renderer/src/App.tsx'), 'utf8')
    expect(app).toMatch(/useTranscriptValue\(transcriptStore, state => \(state\.running \? liveDoing\(state\.items, state\.status\) : null\)\)/)
    expect(app).toMatch(/liveDoing: liveDoingNow \? \{ bot: selected\.profile \?\? 'default', text: liveDoingNow \} : null,/)
    expect(app).toMatch(/otherChatsDoing: answering,/)
    // The words, unless the workstream that needs you says them right under it (Eric's sidebar, 2026-12-23).
    expect(src).toMatch(/\{needs && !needsBelow \? \(\s*<span className="meta bot-side-pill needs">/)
    expect(src).toMatch(/\{needs \|\| busy \? <WorkRing needs=\{needs\} bot=\{bot\.name\} \/> : null\}/)
  })

  it('spins only with motion allowed, and pulses a needs-you ring once (app.css)', () => {
    const css = readFileSync(join(__dirname, '../src/renderer/src/styles/app.css'), 'utf8')
    expect(css).toMatch(/\.work-ring\.needs::after \{[^}]*animation: work-ring-ping 1\.1s ease-out 1;/)
    // A far bot's dashboard badge and the count never share a corner: bottom-right badge and top count in
    // the Bots list, top-right badge and bottom count on the rail.
    expect(css).toMatch(/\.bot-side-face \.bot-tile-badge \{[^}]*bottom: -4px;/)
    expect(css).toMatch(/\.bot-side-face \.work-ring-count \{[^}]*top: -5px;\s*bottom: auto;/)
    expect(css).toMatch(/\.rail-face-badge \{[^}]*top: 1px;/)
    expect(css).toMatch(/\.work-ring-count \{[^}]*bottom: -5px;/)
    expect(css).toMatch(/@media \(prefers-reduced-motion: reduce\) \{\s*\.work-ring\.working::before,\s*\.work-ring\.needs::after \{\s*animation: none;/)
    // The ring keeps the face's shape and never turns (a turning squircle tumbles): only the conic light
    // behind its band-shaped mask spins, as the phone turns an AngularGradient in a still BotFaceShape.
    const working = css.match(/\n\.work-ring\.working \{([^}]*)\}/)![1]
    expect(working).not.toMatch(/animation|overflow/)
    expect(working).toMatch(/mask: linear-gradient\(#000 0 0\) padding-box exclude, linear-gradient\(#000 0 0\) border-box;/)
    expect(css).toMatch(/\.work-ring\.working::before \{[^}]*conic-gradient\([\s\S]*animation: work-ring-spin 1\.4s steps\(42\) infinite;/)
    expect(css).toMatch(/\n\.work-ring \{[^}]*border-radius: calc\(var\(--face-radius\) \+ 1\.29px\);/)
    // The line under a busy bot's name is steady text after its orb, no sweep.
    expect(css).not.toMatch(/work-line-sweep/)
  })
})

describe('what a bot is doing now', () => {
  it("is its newest running workstream's step, and nothing when none runs", async () => {
    const { botDoing } = await import('../src/renderer/src/state/work')
    const item = (ref: string, status: string, updatedAt: number, checklist: { text: string; state: string }[], step = '') =>
      ({ ref, status, updatedAt, checklist, step, agents: 0 }) as never
    expect(botDoing({ items: [] })).toBeNull()
    expect(
      botDoing({
        items: [
          item('W1', 'running', 1, [{ text: 'Add tests', state: 'doing' }]),
          item('W2', 'running', 5, [{ text: 'Run the full suite', state: 'doing' }]),
          item('W3', 'done', 9, [{ text: 'Old', state: 'doing' }])
        ]
      })
    ).toBe('Run the full suite')
    // No checklist step in progress: the tool step it's on.
    expect(botDoing({ items: [item('W4', 'running', 1, [], 'Running a command')] })).toBe('Running a command')
  })
})

describe('what the open reply is doing now', () => {
  it('names the running step, Thinking… while it reasons or before it starts, and nothing for the words', async () => {
    const { liveDoing } = await import('../src/renderer/src/state/liveDoing')
    const user = { kind: 'user', key: 'u', text: 'Run the tests' } as const
    const tool = (name: string, status: 'running' | 'done') => ({ kind: 'tool', key: `t-${name}`, toolId: name, name, status }) as const
    expect(liveDoing([user, tool('terminal', 'running')])).toBe('Running a command')
    expect(liveDoing([user, tool('read_file', 'done'), tool('patch', 'running')])).toBe('Editing a file')
    expect(liveDoing([user, tool('terminal', 'done'), { kind: 'thinking', key: 'r', text: '…', streaming: true }])).toBe('Thinking…')
    expect(liveDoing([user, { kind: 'assistant', key: 'a', text: 'Done', streaming: true }])).toBeNull()
    // Sent and waiting, as the chat's own line says (an earlier turn's step that never closed isn't this one's).
    expect(liveDoing([user])).toBe('Thinking…')
    expect(liveDoing([tool('terminal', 'running'), user])).toBe('Thinking…')
    // Hermes' status, as the chat's line shows it.
    expect(liveDoing([user, tool('terminal', 'running')], 'Compressing context…')).toBe('Compressing context…')
  })

  it("draws the chat's status line with the Bots line's words and orb", async () => {
    const src = readFileSync(join(__dirname, '../src/renderer/src/components/Transcript.tsx'), 'utf8')
    // The same call as the Bots line's, so a change to its rules reaches both.
    expect(src).toContain('<Orb state={orbForDoing(liveDoing(state.items, state.status))} />')
    expect(src).toContain("{liveDoing(state.items, state.status) ?? t('Working…')}")
    const { orbForDoing } = await import('../src/renderer/src/state/liveDoing')
    expect(orbForDoing('Thinking…')).toBe('composing')
  })
})
