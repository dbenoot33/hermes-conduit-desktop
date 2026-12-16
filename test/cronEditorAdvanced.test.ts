// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { beforeAll, describe, expect, it } from 'vitest'
import { settle } from './hookHarness'
import type { CronJob } from '../src/renderer/src/state/cron'

beforeAll(() => {
  const anything: unknown = new Proxy(() => new Promise(() => undefined), { get: () => anything })
  Object.assign(window, { conduit: new Proxy({ platform: 'linux' } as Record<string, unknown>, { get: (t, k: string) => (k in t ? t[k] : anything) }) })
})

const watch: CronJob = {
  id: 'watch',
  enabled: true,
  name: 'Watch',
  prompt: 'Go',
  schedule: { kind: 'cron', expr: '0 8 * * *' },
  script: 'pre.sh',
  skills: ['email', 'gone'],
  contextFrom: ['other-job', 'self'],
  monitorScript: 'changes.sh'
}

const skill = (name: string, category = '', description = '') => ({ name, description, category, enabled: true, provenance: '', usage: 0, locked: null })

async function draw(job: CronJob | null, keepsMonitors: boolean, installedSkills: ReturnType<typeof skill>[] | null = [skill('email'), skill('docs')]) {
  let skillReads = 0
  const path = '../src/renderer/src/components/ScheduledJobs.tsx'
  const { JobEditor } = (await import(/* @vite-ignore */ path)) as { JobEditor: unknown }
  const host = document.createElement('div')
  document.body.append(host)
  const saves: unknown[][] = []
  const root = createRoot(host)
  act(() =>
    root.render(
      createElement(JobEditor as never, {
        job,
        bots: null,
        profile: null,
        host: null,
        loadTargets: async () => [],
        loadSkills: async () => {
          skillReads += 1
          return installedSkills
        },
        supportsAdvanced: async () => keepsMonitors,
        onCancel: () => undefined,
        onSave: async (...args: unknown[]) => void saves.push(args)
      } as never)
    )
  )
  await settle()
  const retry = () => act(() => [...host.querySelectorAll<HTMLButtonElement>('.job-skills ~ button')].find(button => button.textContent === 'Try Again')!.click())
  return { host, saves, skillReads: () => skillReads, retry, close: () => act(() => root.unmount()) }
}

const text = (host: HTMLElement) => host.textContent ?? ''
/** The run and change-monitor pickers show their pick; their other choices open only in the menu. */
const picks = (host: HTMLElement) => [...host.querySelectorAll('.job-advanced > .job-advanced-body label')].map(label => label.textContent ?? '')
const scripts = (host: HTMLElement) => [...host.querySelectorAll<HTMLInputElement>('.job-advanced input[placeholder="check.py"]')].map(input => input.value)
const monitorToggle = (host: HTMLElement) => host.querySelector<HTMLInputElement>('.job-advanced input[role="switch"]')!

describe('the scheduled-job editor’s Advanced section (desktop#1406)', () => {
  it('is open on a job that has advanced settings, with its script, monitor, continuity and skills', async () => {
    const { host, close } = await draw(watch, true)
    const fold = host.querySelector<HTMLDetailsElement>('details.job-advanced')!
    expect(fold.open).toBe(true)
    expect(fold.querySelector('summary')!.textContent).toBe('AdvancedScript · Skills · Monitor · Continuity')
    expect(picks(host)[0]).toBe('RunAgent with a pre-run script')
    expect(picks(host)[2]).toBe('Change monitorScript')
    expect(scripts(host)).toEqual(['pre.sh', 'changes.sh'])
    expect(host.querySelector<HTMLInputElement>('.job-advanced input[placeholder="https://"]')).toBeNull()
    expect(text(host)).toContain('The monitor runs first, and the agent runs only when its output changes.')
    expect(monitorToggle(host).checked).toBe(true)
    // The profile's skills, with the job's own that the list doesn't have kept.
    expect([...host.querySelectorAll('.job-skills label')].map(label => label.textContent)).toEqual(['docs', 'email', 'gone'])
    expect([...host.querySelectorAll<HTMLInputElement>('.job-skills input')].map(input => input.checked)).toEqual([false, true, true])
    expect(text(host)).not.toContain('need Hermes 0.21.6')
    close()
  })

  it('saves a changed toggle with the rest untouched', async () => {
    const { host, saves, close } = await draw(watch, true)
    // A person's click flips the box under React, past the value it tracks itself.
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'checked')!.set!.call(monitorToggle(host), false)
      monitorToggle(host).dispatchEvent(new Event('click', { bubbles: true }))
    })
    await settle()
    expect(monitorToggle(host).checked).toBe(false)
    act(() => host.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })))
    await settle()
    expect(saves).toHaveLength(1)
    const draft = saves[0]![0] as { continuity: boolean; script: string; skills: string[] }
    expect(draft).toMatchObject({ continuity: false, script: 'pre.sh', skills: ['email', 'gone'] })
    expect(saves[0]![2]).toBe('default')
    close()
  })

  it('folds a plain new job, and names the run modes', async () => {
    const { host, close } = await draw(null, true)
    const fold = host.querySelector<HTMLDetailsElement>('details.job-advanced')!
    expect(fold.open).toBe(false)
    expect(fold.querySelector('summary')!.textContent).toBe('Advanced')
    expect(picks(host)[0]).toBe('RunAgent with a pre-run script')
    expect(picks(host)[2]).toBe('Change monitorNone')
    expect(host.querySelectorAll('.job-skills label').length).toBe(2)
    close()
  })

  it('keeps change monitors and continuity off an older Hermes, and says why', async () => {
    const { host, close } = await draw(watch, false)
    expect(picks(host).slice(0, 2)).toEqual(['RunAgent with a pre-run script', 'Script'])
    expect(text(host)).not.toContain("Use the previous run's output")
    expect(text(host)).toContain("Change monitors and using the previous run's output need Hermes 0.21.6 or later.")
    // The script and the skills stay.
    expect(scripts(host)).toEqual(['pre.sh'])
    expect(host.querySelectorAll('.job-skills label').length).toBe(3)
    close()
  })

  it('keeps a detached skill’s row to switch back on, and a list that didn’t load says nothing', async () => {
    const withJob = await draw(watch, true)
    const gone = [...withJob.host.querySelectorAll<HTMLInputElement>('.job-skills label')].find(label => label.textContent === 'gone')!.querySelector('input')!
    // Flipped as a person's click does, under React (as the switch above).
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'checked')!.set!.call(gone, false)
      gone.dispatchEvent(new Event('click', { bubbles: true }))
    })
    await settle()
    // Off, but still a row: the job named it when the editor opened.
    expect([...withJob.host.querySelectorAll('.job-skills label')].map(label => label.textContent)).toEqual(['docs', 'email', 'gone'])
    expect(gone.checked).toBe(false)
    withJob.close()
    // The skills read failed: not "no skills yet", and nothing to pick.
    const failed = await draw(null, true, null)
    expect(failed.host.querySelector('.job-skills')).toBeNull()
    expect(text(failed.host)).not.toContain('No skills yet')
    failed.close()
    const none = await draw(null, true, [])
    expect(text(none.host)).toContain('No skills yet')
    none.close()
  })

  it('folds a long list by category, names what’s picked, and opens what a search finds', async () => {
    const installed = [skill('email', 'productivity', 'Mail triage'), skill('docs', 'productivity'), skill('comfyui', 'creative'), skill('pixel-art', 'creative')]
    const { host, close } = await draw({ ...watch, skills: ['email'] }, true, installed)
    const folds = () => [...host.querySelectorAll<HTMLButtonElement>('.job-skills .pset-link')]
    const rows = () => [...host.querySelectorAll('.job-skills label')].map(label => label.querySelector('.job-skill-text > span')!.textContent)
    // Folded: each category says how many of its skills the job has, and the picked ones are named above.
    expect(folds().map(fold => fold.textContent)).toEqual(['Creative0 of 2 on', 'Productivity1 of 2 on'])
    expect(rows()).toEqual([])
    expect(host.querySelector('.job-skills-chosen')!.textContent).toBe('email')
    act(() => folds()[1]!.click())
    expect(rows()).toEqual(['docs', 'email'])
    expect(host.querySelector('.job-skills label')!.parentElement!.textContent).toContain('Mail triage')
    // Each box sits in its own row, beside its name.
    expect(host.querySelector('.job-skills label > input[type="checkbox"] + .job-skill-text')).not.toBeNull()
    // A search opens every category it matches, a description included.
    const search = host.querySelector<HTMLInputElement>('.job-advanced input[type="search"]')!
    const type = (value: string) =>
      act(() => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(search, value)
        search.dispatchEvent(new Event('input', { bubbles: true }))
      })
    type('art')
    expect(folds()).toEqual([])
    expect(rows()).toEqual(['pixel-art'])
    // One category found still says which.
    expect(host.querySelector('.job-skill-heading')!.textContent).toBe('Creative')
    // Enter filters nothing more and doesn't save the job.
    const enter = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })
    act(() => void search.dispatchEvent(enter))
    expect(enter.defaultPrevented).toBe(true)
    type('triage')
    expect(rows()).toEqual(['email'])
    type('nothing like it')
    expect(text(host)).toContain('No matching skills')
    close()
  })

  it('drops the last bot’s skills, picked or listed, when a new job’s bot changes', async () => {
    const path = '../src/renderer/src/components/ScheduledJobs.tsx'
    const { JobEditor } = (await import(/* @vite-ignore */ path)) as { JobEditor: unknown }
    const bot = (name: string) => ({ name, title: name, pinned: false, hidden: false, isDefault: false, hasAvatar: false, face: 0 })
    let answerB: (list: unknown) => void = () => undefined
    const host = document.createElement('div')
    document.body.append(host)
    const saves: unknown[][] = []
    const root = createRoot(host)
    act(() =>
      root.render(
        createElement(JobEditor as never, {
          job: null,
          bots: [bot('ayaka'), bot('zhongli')],
          profile: null,
          host: null,
          loadTargets: async () => [],
          loadSkills: (owner: string) =>
            owner === 'zhongli' ? new Promise(resolve => (answerB = resolve)) : Promise.resolve([skill('email'), skill('docs')]),
          supportsAdvanced: async () => true,
          onCancel: () => undefined,
          onSave: async (...args: unknown[]) => void saves.push(args)
        } as never)
      )
    )
    await settle()
    const names = () => [...host.querySelectorAll('.job-skills label')].map(label => label.textContent)
    expect(names()).toEqual(['docs', 'email'])
    const email = [...host.querySelectorAll<HTMLInputElement>('.job-skills label')].find(label => label.textContent === 'email')!.querySelector('input')!
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'checked')!.set!.call(email, true)
      email.dispatchEvent(new Event('click', { bubbles: true }))
    })
    expect(host.querySelector('.job-skills-chosen')!.textContent).toBe('email')
    act(() => host.querySelector<HTMLButtonElement>('.conduit-select')!.click())
    act(() => [...document.querySelectorAll<HTMLButtonElement>('[role="option"]')].find(option => option.textContent === 'zhongli')!.click())
    await settle()
    // While zhongli's list loads, none of ayaka's shows, and the pick under ayaka is gone.
    expect(host.querySelector('.job-skills')).toBeNull()
    expect(host.querySelector('.job-skills-chosen')).toBeNull()
    act(() => answerB([skill('maps')]))
    await settle()
    expect(names()).toEqual(['maps'])
    act(() => root.unmount())
  })

  it('opens on a job that reads another job’s output, which the editor keeps but cannot change', async () => {
    const { host, close } = await draw({ id: 'join', enabled: true, name: 'Join', prompt: 'Go', schedule: { kind: 'cron', expr: '0 8 * * *' }, contextFrom: ['other-job'] }, true)
    expect(host.querySelector<HTMLDetailsElement>('details.job-advanced')!.open).toBe(true)
    expect(host.querySelector('summary')!.textContent).toBe('Advanced')
    expect(scripts(host)).toEqual([''])
    close()
  })

  it('offers Try Again beside a job’s own skills when the installed list didn’t load', async () => {
    const { host, skillReads, retry, close } = await draw(watch, true, null)
    expect([...host.querySelectorAll('.job-skills label')].map(label => label.textContent)).toEqual(['email', 'gone'])
    expect(host.textContent).toContain('Try Again')
    expect(skillReads()).toBe(1)
    retry()
    await settle()
    expect(skillReads()).toBe(2)
    close()
    const loaded = await draw(watch, true)
    expect(loaded.host.textContent).not.toContain('Try Again')
    loaded.close()
  })

  it('owes a script-only job no word about monitors on an older Hermes', async () => {
    const { host, close } = await draw({ id: 'run', enabled: true, name: 'Run', noAgent: true, script: 'run.sh', schedule: { kind: 'cron', expr: '0 8 * * *' } }, false)
    expect(text(host)).not.toContain('Change monitors and using')
    expect(scripts(host)).toEqual(['run.sh'])
    close()
  })

  it('shows a script-only job with no monitor, skills or model', async () => {
    const { host, close } = await draw({ id: 'ping', enabled: true, name: 'Ping', noAgent: true, script: 'run.sh', schedule: { kind: 'cron', expr: '0 8 * * *' }, monitorURL: 'https://example.com/x' }, true)
    expect(host.querySelector<HTMLDetailsElement>('details.job-advanced')!.open).toBe(true)
    expect(host.querySelector('summary')!.textContent).toBe('AdvancedScript only')
    expect(picks(host)).toEqual(['RunScript only', 'Script'])
    expect(host.querySelector('.job-skills')).toBeNull()
    expect(host.querySelector('.job-advanced input[role="switch"]')).toBeNull()
    expect(host.querySelector('.job-model-field')).toBeNull()
    close()
  })
})
