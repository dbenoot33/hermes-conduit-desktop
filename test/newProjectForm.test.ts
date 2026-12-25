// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const testGlobals = globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
testGlobals.IS_REACT_ACT_ENVIRONMENT = true

const listed: Record<string, { name: string; path: string; isDirectory: boolean }[]> = {
  '/home/eric': [
    { name: 'projects', path: '/home/eric/projects', isDirectory: true },
    { name: 'notes.md', path: '/home/eric/notes.md', isDirectory: false }
  ],
  '/home/eric/projects': [{ name: 'site', path: '/home/eric/projects/site', isDirectory: true }],
  '/home/eric/projects/site': [],
  '/Users/ruan/dev': []
}
const created: unknown[] = []
/** Each profile's config, and the PUTs made to it. */
const configs: Record<string, Record<string, unknown>> = {}
const configPuts: { profile: string; config: Record<string, unknown> }[] = []
let configGate: Promise<void> | null = null
vi.mock('../src/renderer/src/gateway', () => ({
  gateway: {
    http: async (method: string, path: string, body?: { config: Record<string, unknown>; profile: string }) => {
      const url = new URL(path, 'http://x')
      if (url.pathname === '/api/config') {
        const profile = url.searchParams.get('profile') ?? 'default'
        if (method === 'PUT' && body) {
          configPuts.push({ profile, config: body.config })
          configs[profile] = body.config
          return {}
        }
        const gate = configGate
        const answer = configs[profile] ?? {}
        if (gate) await gate
        return answer
      }
      if (url.pathname === '/api/fs/list') {
        const entries = listed[url.searchParams.get('path') ?? '']
        if (!entries) return { error: 'ENOENT' }
        return { entries }
      }
      return {}
    },
    rpc: async (method: string, params: Record<string, unknown>) => {
      created.push({ method, params })
      return { project: { id: 'p_new', label: params.name, primary_path: params.primary_path } }
    }
  },
  GatewayError: class extends Error {}
}))

let local = false
let picked: string[] | null = null
let picks = 0
beforeEach(() => {
  created.length = 0
  picks = 0
  local = false
  picked = null
  configPuts.length = 0
  configGate = null
  for (const key of Object.keys(configs)) delete configs[key]
  ;(window as unknown as { conduit: unknown }).conduit = {
    platform: 'darwin',
    hostIsThisComputer: async () => local,
    pickLocalFolder: async () => {
      picks++
      return picked
    }
  }
})

const settle = () =>
  act(async () => {
    for (let i = 0; i < 5; i++) await new Promise(resolve => setTimeout(resolve, 0))
  })

async function renderForm(onDone = vi.fn(), start = '/home/eric') {
  const path = '../src/renderer/src/components/NewProjectForm.tsx'
  const { ProjectForm } = (await import(/* @vite-ignore */ path)) as { ProjectForm: unknown }
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  act(() => root.render(createElement(ProjectForm as never, { withProfile: (p: object) => ({ ...p, profile: 'atlas' }), profile: 'atlas', start, onDone } as never)))
  await settle()
  const button = (label: string) => [...host.querySelectorAll('button')].find(b => b.textContent?.includes(label)) as HTMLButtonElement
  const folder = () => (host.querySelector('input[aria-label="Folder on the Hermes host"]') as HTMLInputElement).value
  return { host, button, folder, onDone }
}

describe('New Project’s Browse (desktop#605)', () => {
  it('shows the host’s folders when Hermes is elsewhere, and uses the one gone into', async () => {
    local = false
    const { host, button, folder } = await renderForm()
    act(() => button('Browse…').click())
    await settle()
    expect([...host.querySelectorAll('.host-folder')].map(b => b.textContent?.trim())).toEqual(['Back', 'projects'])
    act(() => button('projects').click())
    await settle()
    act(() => button('site').click())
    await settle()
    expect(host.querySelector('.host-folders-path')?.textContent).toBe('/home/eric/projects/site')
    act(() => button('Use This Folder').click())
    await settle()
    expect(folder()).toBe('/home/eric/projects/site')
    expect(host.querySelector('.host-folders')).toBeNull()
  })

  it('opens Finder when Hermes is on this computer, and keeps the spelling Hermes lists', async () => {
    local = true
    picked = ['C:\\Users\\ruan\\dev', '/Users/ruan/dev']
    const { host, button, folder } = await renderForm()
    act(() => button('Browse…').click())
    await settle()
    expect(folder()).toBe('/Users/ruan/dev')
    expect(host.querySelector('.host-folders')).toBeNull()
  })

  it('falls back to the host’s folders when Hermes can’t see the folder picked', async () => {
    local = true
    picked = ['/Volumes/elsewhere']
    const { host, button, folder } = await renderForm()
    act(() => button('Browse…').click())
    await settle()
    expect(folder()).toBe('')
    expect(host.querySelector('.project-error')?.textContent).toContain('Hermes can’t see that folder')
    expect(host.querySelector('.host-folders')).not.toBeNull()
    act(() => button('Use This Folder').click())
    await settle()
    expect(folder()).toBe('/home/eric')
    expect(host.querySelector('.project-error')).toBeNull()
  })

  it('makes the project in the profile, with the folder chosen', async () => {
    local = true
    picked = ['/Users/ruan/dev']
    const { host, button, onDone } = await renderForm()
    const name = host.querySelector('input[aria-label="Project name"]') as HTMLInputElement
    act(() => {
      const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
      set.call(name, 'Site')
      name.dispatchEvent(new Event('input', { bubbles: true }))
    })
    act(() => button('Browse…').click())
    await settle()
    act(() => button('Create').click())
    await settle()
    expect(created).toEqual([{ method: 'projects.create', params: { name: 'Site', folders: ['/Users/ruan/dev'], primary_path: '/Users/ruan/dev', use: true, profile: 'atlas' } }])
    expect(onDone).toHaveBeenCalledWith(expect.objectContaining({ id: 'p_new', path: '/Users/ruan/dev' }))
  })

  it('asks whether Hermes is here at the click, so a lookup that finished after the form opened still opens Finder (desktop issue 763)', async () => {
    local = false
    picked = ['/Users/ruan/dev']
    const { host, button, folder } = await renderForm()
    local = true
    act(() => button('Browse…').click())
    await settle()
    expect(folder()).toBe('/Users/ruan/dev')
    expect(host.querySelector('.host-folders')).toBeNull()
  })

  it('opens one Finder for two quick clicks', async () => {
    local = true
    picked = ['/Users/ruan/dev']
    const { button } = await renderForm()
    act(() => {
      button('Browse…').click()
      button('Browse…').click()
    })
    await settle()
    expect(picks).toBe(1)
  })

  it('opens the host’s folders at its home when nothing names a folder, and offers it only once Hermes names its path (desktop issue 763)', async () => {
    local = false
    listed['~'] = [{ name: 'projects', path: '/home/eric/projects', isDirectory: true }]
    const { host, button, folder } = await renderForm(vi.fn(), '~')
    act(() => button('Browse…').click())
    await settle()
    expect(host.querySelector('.host-folders-path')?.textContent).toBe('/home/eric')
    expect(button('Use This Folder').disabled).toBe(false)
    act(() => button('Use This Folder').click())
    await settle()
    expect(folder()).toBe('/home/eric')
    listed['~'] = []
    const empty = await renderForm(vi.fn(), '~')
    act(() => empty.button('Browse…').click())
    await settle()
    expect(empty.host.querySelector('.host-folders-path')?.textContent).toBe('~')
    expect(empty.button('Use This Folder').disabled).toBe(true)
    expect(empty.button('New Folder').disabled).toBe(true)
    // It says why nothing here can be chosen (hermes-conduit#3473).
    expect(empty.host.textContent).toContain("Your Hermes host's home folder has no folders. Type a folder's path instead.")
    expect(empty.button('Use This Folder').getAttribute('aria-describedby')).toBe('host-folders-home-empty')
    delete listed['~']
  })
})

async function renderChooser(onPick: (path: string) => Promise<void>, current = '/home/eric') {
  const path = '../src/renderer/src/components/NewProjectForm.tsx'
  const { ChooseFolder } = (await import(/* @vite-ignore */ path)) as { ChooseFolder: unknown }
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  const onDone = vi.fn()
  act(() => root.render(createElement(ChooseFolder as never, { profile: 'atlas', current, start: current, onPick, onDone } as never)))
  await settle()
  const button = (label: string) => [...host.querySelectorAll('button')].find(b => b.textContent?.includes(label)) as HTMLButtonElement
  const input = () => host.querySelector('input[aria-label="Folder on the Hermes host"]') as HTMLInputElement
  const type = (value: string) =>
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
      setter.call(input(), value)
      input().dispatchEvent(new Event('input', { bubbles: true }))
    })
  return { host, button, input, type, onDone }
}

describe('Change Folder (the composer’s folder chip, Edit Bot’s Default working directory)', () => {
  it('opens on the chat’s folder and moves only once another folder is picked', async () => {
    local = false
    const onPick = vi.fn(async () => {})
    const { button, input, onDone } = await renderChooser(onPick)
    expect(input().value).toBe('/home/eric')
    expect(button('Use This Folder').disabled).toBe(true)
    act(() => button('Browse…').click())
    await settle()
    act(() => button('projects').click())
    await settle()
    // The host's folders' own Use This Folder comes first, inside the list.
    act(() => button('Use This Folder').click())
    await settle()
    expect(input().value).toBe('/home/eric/projects')
    act(() => button('Use This Folder').click())
    await settle()
    expect(onPick).toHaveBeenCalledWith('/home/eric/projects')
    expect(onDone).toHaveBeenCalledWith(true)
  })

  it('says so when Hermes can’t see a typed folder, and doesn’t move', async () => {
    const onPick = vi.fn(async () => {})
    const { host, button, type, onDone } = await renderChooser(onPick)
    type('/nowhere')
    act(() => button('Use This Folder').click())
    await settle()
    expect(onPick).not.toHaveBeenCalled()
    expect(onDone).not.toHaveBeenCalled()
    expect(host.querySelector('.project-error')?.textContent).toContain('Hermes can’t see that folder')
  })

  it('shows Hermes’ refusal and stays open', async () => {
    const onPick = vi.fn(async () => {
      throw new Error('session busy')
    })
    const { host, button, type, onDone } = await renderChooser(onPick)
    type('/home/eric/projects/site')
    act(() => button('Use This Folder').click())
    await settle()
    expect(onPick).toHaveBeenCalledWith('/home/eric/projects/site')
    expect(onDone).not.toHaveBeenCalled()
    expect(host.querySelector('.project-error')?.textContent).toBe('session busy')
  })
})

async function renderDefaultFolder(bot: string) {
  const path = '../src/renderer/src/components/BotDefaultFolder.tsx'
  const { BotDefaultFolder } = (await import(/* @vite-ignore */ path)) as { BotDefaultFolder: unknown }
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  const render = (name: string) => act(() => root.render(createElement(BotDefaultFolder as never, { bot: name, botName: name } as never)))
  render(bot)
  await settle()
  const shown = () => host.querySelector('.bot-default-folder')?.textContent
  const button = (label: string) => [...host.querySelectorAll('button')].filter(b => b.textContent?.includes(label)).at(-1) as HTMLButtonElement
  return { host, shown, button, render }
}

describe('Edit Bot’s Default working directory', () => {
  it('shows Where Hermes runs for `.`, and writes the picked folder to the bot’s terminal.cwd', async () => {
    configs.atlas = { terminal: { cwd: '.', backend: 'local' } }
    const { shown, button, host } = await renderDefaultFolder('atlas')
    expect(shown()).toBe('Where Hermes runs')
    expect(host.textContent).toContain('atlas’s new chats and workstreams work here')
    act(() => button('Change Folder…').click())
    await settle()
    const input = host.querySelector('input[aria-label="Folder on the Hermes host"]') as HTMLInputElement
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, '/home/eric/projects')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    act(() => button('Use This Folder').click())
    await settle()
    expect(configPuts).toEqual([{ profile: 'atlas', config: { terminal: { cwd: '/home/eric/projects' } } }])
    expect(shown()).toBe('/home/eric/projects')
  })

  it('shows the bot it’s on when an earlier bot’s read answers late', async () => {
    configs.atlas = { terminal: { cwd: '/srv/atlas' } }
    configs.nova = { terminal: { cwd: '/srv/nova' } }
    let open = () => {}
    configGate = new Promise(resolve => (open = resolve))
    const { shown, render } = await renderDefaultFolder('atlas')
    configGate = null
    render('nova')
    await settle()
    expect(shown()).toBe('/srv/nova')
    open()
    await settle()
    expect(shown()).toBe('/srv/nova')
  })
})
