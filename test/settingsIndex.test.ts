// @vitest-environment happy-dom
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { FunctionComponent } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { configSettingId, searchSettings, settingAvailable, settingsIndex, SETTINGS_GROUPS, SETTINGS_PAGES, type IndexedSetting } from '../src/renderer/src/state/settingsIndex'
import { revealSetting } from '../src/renderer/src/state/revealSetting'

const renderer = join(__dirname, '../src/renderer/src')
const components = join(renderer, 'components')
const read = (path: string) => readFileSync(path, 'utf8')

/** Every renderer source but the index itself, with its path. */
function sources(dir = renderer): [string, string][] {
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) return entry.name === 'vendor' ? [] : sources(path)
    return /\.tsx?$/.test(entry.name) && !path.endsWith('settingsIndex.ts') ? [[path, read(path)] as [string, string]] : []
  })
}

/**
 * The files Settings draws its pages from: Settings in App.tsx, every
 * `*Setting.tsx` and `*Settings.tsx` it shows, and its pages. A new page
 * goes in this list.
 */
const NOT_IN_SETTINGS = new Set(['BotWorkSettings.tsx', 'DecisionModelSettings.tsx', 'RoomSettings.tsx', 'PluginSettingsForm.tsx', 'LocalLiveAgentSettings.tsx'])
const SETTINGS_PAGE_FILES = [
  'AppearancePage.tsx',
  'AppLock.tsx',
  'AskDashboard.tsx',
  'BotDirectoryPage.tsx',
  'CapabilitiesPage.tsx',
  'CombinedDashboards.tsx',
  'ConduitPluginPage.tsx',
  'ConfigPage.tsx',
  'HostActions.tsx',
  'MemoryPage.tsx',
  'ModelsPage.tsx',
  'MultiplayerPage.tsx',
  'SettingsProfile.tsx',
  'UsagePage.tsx',
  'VaultPage.tsx'
]
function settingsFiles(): [string, string][] {
  const app = read(join(renderer, 'App.tsx'))
  const own = readdirSync(components).filter(name => /Settings?\.tsx$/.test(name) && !NOT_IN_SETTINGS.has(name))
  return [
    ['App.tsx', app.slice(app.indexOf('function SettingsSubpage('))],
    ...[...own, ...SETTINGS_PAGE_FILES].map(name => [name, read(join(components, name))] as [string, string])
  ]
}

/**
 * Rows on a Settings page that aren't settings: what they show can't be
 * changed there (counts, status, a version), or the row is one of many
 * drawn from a list. Everything else needs an entry.
 */
const NOT_SETTINGS = new Set([
  // Pulse's Behind the scenes: what it has done.
  'Time zone',
  'Next look',
  'Tokens today',
  'Follow-up tokens today',
  // Rows a setting draws once it's on: found by that setting.
  'Back on',
  'Night starts',
  'Night ends',
  'Show reply speed in the composer',
  'Skip runs over {count} steps',
  'Predictions today',
  // A model page's status and its sub-rows.
  'New chats',
  'Model',
  'Kind',
  'Version',
  "This Hermes can't pause delegation, or CollaborativeIA isn't connected.",
  // A list's rows: each skill's or connector's switch, an invite's details, a quota's.
  'On',
  'From',
  'Mailbox',
  'Works until',
  '{percent} used',
  'Account {number}',
  // A page that couldn't read Hermes.
  'Could not load profile settings: {error}'
])

/** The labels a page's rows show: a `<dt>`, a `.pset-row`'s first words, a switch's own words. */
function rowLabels(text: string): string[] {
  const lines = text.split('\n')
  const labels: string[] = []
  const firstT = (from: number, span: number) => {
    for (let i = from; i < Math.min(lines.length, from + span); i++) {
      const m = lines[i]!.match(/\bt\((['"])((?:\\.|(?!\1).)*)\1/)
      if (m) return m[2]!.replace(/\\(['"])/g, '$1')
      // The next row: this one has no words of its own here.
      if (i > from && /<(dt|label|div)\b/.test(lines[i]!)) return null
    }
    return null
  }
  lines.forEach((line, i) => {
    let label: string | null = null
    if (/<dt\b/.test(line)) label = firstT(i, 1)
    else if (/className="pset-row\b/.test(line)) label = firstT(i, 3)
    else if (/<label className="toggle"/.test(line)) label = firstT(i, 12)
    if (label) labels.push(label)
  })
  return labels
}

describe('Settings search index', () => {
  const index = settingsIndex()
  const ids = new Set(index.map(e => e.id))

  it('has one entry per anchor, each on a real page, falling back to entries it has', () => {
    expect(index.length).toBe(ids.size)
    for (const entry of index) {
      expect(entry.page === 'main' || entry.page in SETTINGS_PAGES, entry.id).toBe(true)
      if (entry.fallback) expect(ids.has(entry.fallback), `${entry.id} falls back to ${entry.fallback}`).toBe(true)
    }
  })

  it("finds every entry's row in the code, and an entry for every row that carries an anchor", () => {
    const code = sources()
    const all = code.map(([, text]) => text).join('\n')
    const drawnByHand = index.filter(e => !e.id.startsWith('page.') && !e.id.startsWith('config.'))
    const missing = drawnByHand.filter(e => !all.includes(`"${e.id}"`) && !all.includes(`'${e.id}'`)).map(e => e.id)
    expect(missing, 'entries whose data-setting anchor is on no row').toEqual([])
    const anchors = new Set<string>()
    for (const [, text] of code) {
      for (const m of text.matchAll(/data-setting="([a-z]+\.[A-Za-z]+)"/g)) anchors.add(m[1]!)
      // A row's anchor passed in: HotkeySetting's rows, Calls from Hermes' toggle() and count(), Capabilities' tabs.
      for (const m of text.matchAll(/\bsetting: '([a-z]+\.[A-Za-z]+)'/g)) anchors.add(m[1]!)
      for (const m of text.matchAll(/\b(?:toggle|count)\('([a-z]+\.[A-Za-z]+)'/g)) anchors.add(m[1]!)
      for (const m of text.matchAll(/TAB_SETTINGS[^{]*\{([^}]*)\}/g)) for (const v of m[1]!.matchAll(/'([^']+)'/g)) anchors.add(v[1]!)
    }
    expect([...anchors].filter(a => !ids.has(a)), 'anchors with no entry in settingsIndex.ts').toEqual([])
  })

  it("has an entry for every row on Settings' pages, by the words it shows", () => {
    const words = new Set(index.flatMap(e => [e.label, ...(e.terms ?? [])]))
    const unlisted: string[] = []
    for (const [file, text] of settingsFiles()) {
      for (const label of rowLabels(text)) {
        if (!words.has(label) && !NOT_SETTINGS.has(label)) unlisted.push(`${file}: ${label}`)
      }
    }
    expect(unlisted, 'add these to settingsIndex.ts (or to NOT_SETTINGS here, when the row changes nothing)').toEqual([])
  })

  it("takes a config page's rows from its sections, with their captions", () => {
    const personality = index.find(e => e.id === configSettingId('display.personality'))
    expect(personality).toMatchObject({ page: 'chat', label: 'Personality', needs: 'connected' })
    expect(personality?.terms).toContain('Default response style for new conversations.')
  })
})

describe('the update rows, moved to the Updates page (#1236)', () => {
  const index = settingsIndex()
  const land = (query: string) => searchSettings(index, query).map(e => `${e.page}/${e.id}`)

  it('has no entry for the two ids that lived on Windows & startup and Connection', () => {
    const ids = index.map(e => e.id)
    expect(ids).not.toContain('windows.updates')
    expect(ids).not.toContain('connection.version')
  })

  it('lands a search for what the old rows said on the Updates page', () => {
    expect(land('update hermes')).toContain('updates/updates.hermes')
    expect(land('version')).toContain('updates/updates.hermes')
    expect(land('install updates automatically')).toEqual(['updates/updates.app'])
    expect(land('restart to update')).toEqual(['updates/updates.app'])
    expect(land('check for updates').filter(r => r.startsWith('connection/') || r.startsWith('windows/'))).toEqual([])
  })

  it('answers every word the old Windows & startup and Connection rows, and the update buttons, said', () => {
    for (const [query, id] of [
      ['updates', 'updates.app'],
      ['install updates automatically', 'updates.app'],
      ['update hermes', 'updates.hermes'],
      ['version', 'updates.hermes'],
      ['check for updates', 'updates.app'],
      ['check for updates', 'updates.hermes'],
      ['download', 'updates.app'],
      ['what\'s new', 'updates.hermes']
    ]) {
      expect(land(query), query).toContain(`updates/${id}`)
    }
    expect(land('check for updates').filter(r => !r.startsWith('updates/'))).toEqual([])
  })

  it('offers Hermes’ rows only with a host, and names the page in This app after Windows & startup', () => {
    expect(index.find(e => e.id === 'updates.hermes')?.needs).toBe('host')
    expect(index.find(e => e.id === 'updates.app')?.needs).toBeUndefined()
    const group = SETTINGS_GROUPS.find(g => g.title() === 'This app')!
    expect(group.pages).toEqual(['appearance', 'notifications', 'windows', 'updates'])
    expect(SETTINGS_PAGES.updates.title()).toBe('Updates')
    expect(SETTINGS_PAGES.windows.detail()).not.toMatch(/update/i)
  })
})

describe('searchSettings', () => {
  const entries: IndexedSetting[] = [
    { id: 'a', label: 'Read Aloud', page: 'voice', terms: ['Read replies aloud'] },
    { id: 'b', label: 'Speed', page: 'voice', section: 'Read Aloud' },
    { id: 'c', label: 'Push to talk', page: 'voice', section: 'Classic' },
    { id: 'd', label: 'Zeitzone', page: 'chat' },
    { id: 'e', label: 'Résumé', page: 'chat' },
    { id: 'f', label: 'Allow terminals', page: 'workspace', section: 'Terminals' }
  ]
  const found = (query: string) => searchSettings(entries, query).map(e => e.id)

  it('finds nothing for nothing typed', () => {
    expect(found('')).toEqual([])
    expect(found('   ')).toEqual([])
  })

  it('needs every word, in the label, its place or its other words', () => {
    expect(found('read speed')).toEqual(['b'])
    expect(found('classic')).toEqual(['c'])
    expect(found('replies')).toEqual(['a'])
    expect(found('read nothing')).toEqual([])
  })

  it('puts a label that starts with the words first, then a word in it that does', () => {
    expect(found('read')).toEqual(['a', 'b'])
    expect(found('term')).toEqual(['f'])
    expect(found('talk')).toEqual(['c'])
  })

  it('ends a label word at a quote mark', () => {
    const quoted: IndexedSetting[] = [
      { id: 'u', label: 'Undo items', page: 'chat' },
      { id: 'q', label: 'Where "Do it" opens', page: 'chat' }
    ]
    expect(searchSettings(quoted, 'do').map(e => e.id)).toEqual(['q', 'u'])
  })

  it('ignores case and accents', () => {
    expect(found('ZEIT')).toEqual(['d'])
    expect(found('resume')).toEqual(['e'])
  })
})

describe('revealSetting', () => {
  afterEach(() => {
    vi.useRealTimers()
    document.body.innerHTML = ''
  })

  const page = (html: string) => {
    const pane = document.createElement('main')
    pane.innerHTML = html
    document.body.append(pane)
    return pane
  }

  it("marks a drawn row and puts focus on its control, a <dt>'s beside it", () => {
    vi.useFakeTimers()
    const pane = page('<h1>Settings</h1><dl><dt data-setting="main.lock">Lock</dt><dd><input type="checkbox" id="lock"></dd></dl>')
    revealSetting(pane, ['main.lock'])
    const dt = pane.querySelector('dt')!
    expect(dt.classList.contains('setting-found')).toBe(true)
    expect(dt.nextElementSibling!.classList.contains('setting-found')).toBe(true)
    expect(document.activeElement?.id).toBe('lock')
    vi.advanceTimersByTime(3000)
    expect(dt.classList.contains('setting-found')).toBe(false)
  })

  it("reads a heading itself, and a page's title when no setting is asked for", () => {
    const pane = page('<h1>Models &amp; providers</h1><h2 data-setting="models.helpers">Helper models</h2><select></select>')
    revealSetting(pane, ['models.helpers'])
    expect(document.activeElement?.textContent).toBe('Helper models')
    revealSetting(pane, [])
    expect(document.activeElement?.textContent).toBe('Models & providers')
  })

  it('waits for a row its page draws later', async () => {
    const pane = page('<h1>Chat</h1><p>Loading…</p>')
    revealSetting(pane, ['config.timezone'])
    pane.insertAdjacentHTML('beforeend', '<div data-setting="config.timezone"><input id="zone"></div>')
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(document.activeElement?.id).toBe('zone')
  })

  it("lands on its fallback once the page stops drawing without it (another voice mode's row)", () => {
    vi.useFakeTimers()
    const pane = page('<h1>Voice</h1><div data-setting="voice.mode"><button id="classic">Classic</button></div>')
    revealSetting(pane, ['voice.pushToTalk', 'voice.mode'])
    expect(document.activeElement?.id).not.toBe('classic')
    vi.advanceTimersByTime(400)
    expect(document.activeElement?.id).toBe('classic')
  })

  it("takes the setting when Hermes' answer brings it after its fallback was landed on", async () => {
    vi.useFakeTimers()
    const pane = page('<h1>Chat</h1><div data-setting="chat.suggest"><input id="suggest"></div>')
    revealSetting(pane, ['chat.suggestCount', 'chat.suggest'])
    vi.advanceTimersByTime(400)
    expect(document.activeElement?.id).toBe('suggest')
    pane.insertAdjacentHTML('beforeend', '<div data-setting="chat.suggestCount"><input id="count"></div>')
    await vi.advanceTimersByTimeAsync(0)
    expect(document.activeElement?.id).toBe('count')
    expect(pane.querySelector('[data-setting="chat.suggest"]')!.classList.contains('setting-found')).toBe(false)
  })

  it('opens a found tab', () => {
    const pane = page('<h1>Capabilities</h1><button role="tab" aria-selected="false" data-setting="capabilities.tools">Tools</button>')
    const tab = pane.querySelector('button')!
    const click = vi.fn()
    tab.addEventListener('click', click)
    revealSetting(pane, ['capabilities.tools'])
    expect(click).toHaveBeenCalledOnce()
  })
})

describe('Settings search field and results', () => {
  afterEach(() => {
    document.body.innerHTML = ''
  })

  async function draw(onOpen: (entry: IndexedSetting) => void) {
    const { act, createElement, useRef, useState } = await import('react')
    const { createRoot } = await import('react-dom/client')
    // By path, as the other renderer tests draw a component: the node project has no JSX.
    const path = '../src/renderer/src/components/SettingsSearch.tsx'
    const { SettingsSearchField, SettingsSearchResults } = (await import(/* @vite-ignore */ path)) as {
      SettingsSearchField: FunctionComponent<Record<string, unknown>>
      SettingsSearchResults: FunctionComponent<Record<string, unknown>>
    }
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    const entries: IndexedSetting[] = [
      { id: 'voice.pushToTalk', label: 'Push to talk', page: 'voice', section: 'Classic' },
      { id: 'config.timezone', label: 'Timezone', page: 'chat', needs: 'connected' },
      { id: 'voice.talkOver', label: 'Talk over it on the speaker', page: 'voice' }
    ]
    const Search = () => {
      const [query, setQuery] = useState('')
      const field = useRef<HTMLInputElement>(null)
      const list = useRef<HTMLUListElement>(null)
      const results = searchSettings(entries, query)
      return createElement(
        'div',
        null,
        createElement(SettingsSearchField, { query, onQuery: setQuery, field, onFirst: (open: boolean) => (open ? onOpen(results[0]!) : list.current?.querySelector('button')?.focus()) }),
        query.trim()
          ? createElement(SettingsSearchResults, {
              results,
              query,
              field,
              list,
              onOpen,
              onClear: () => setQuery(''),
              unavailable: (entry: IndexedSetting) => (entry.needs === 'connected' ? 'Not connected to Hermes.' : null),
              scopeOf: (entry: IndexedSetting) => (entry.id === 'voice.talkOver' ? 'This computer only' : null)
            })
          : null
      )
    }
    const host = document.createElement('div')
    document.body.append(host)
    act(() => createRoot(host).render(createElement(Search)))
    const input = host.querySelector('input')!
    const type = (text: string) =>
      act(() => {
        const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
        set.call(input, text)
        input.dispatchEvent(new Event('input', { bubbles: true }))
      })
    const press = (el: Element, key: string) => act(() => void el.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true })))
    return { host, input, type, press }
  }

  it('says how many it found, where each is, and why one can’t open now', async () => {
    const { host, type } = await draw(() => undefined)
    type('t')
    expect(host.querySelector('[role="status"]')?.textContent).toBe('Matching settings: 3')
    const rows = [...host.querySelectorAll<HTMLButtonElement>('#settings-search-results button')]
    expect(rows.map(b => b.textContent)).toEqual(['TimezoneNot connected to Hermes.', 'Talk over it on the speakerVoiceThis computer only', 'Push to talkVoice › Classic'])
    expect(rows[0]!.disabled).toBe(true)
    type('zzz')
    expect(host.querySelector('[role="status"]')?.textContent).toBe('No matching settings for “zzz”')
  })

  it('opens the first with Enter, walks the list with the arrows, and clears with Escape', async () => {
    const opened: string[] = []
    const { host, input, type, press } = await draw(entry => opened.push(entry.id))
    type('talk')
    press(input, 'Enter')
    expect(opened).toEqual(['voice.talkOver'])
    press(input, 'ArrowDown')
    const rows = [...host.querySelectorAll<HTMLButtonElement>('#settings-search-results button')]
    expect(document.activeElement).toBe(rows[0])
    press(rows[0]!, 'ArrowDown')
    expect(document.activeElement).toBe(rows[1])
    press(rows[1]!, 'ArrowUp')
    press(rows[0]!, 'ArrowUp')
    expect(document.activeElement).toBe(input)
    press(input, 'Escape')
    expect(input.value).toBe('')
    expect(host.querySelector('#settings-search-results')).toBeNull()
  })

  it('clears with Escape from the list too, back in the field', async () => {
    const { host, input, type, press } = await draw(() => undefined)
    type('talk')
    press(input, 'ArrowDown')
    press(host.querySelector('#settings-search-results button')!, 'Escape')
    expect(input.value).toBe('')
    expect(document.activeElement).toBe(input)
  })
})


describe('settingAvailable', () => {
  const at = { url: true, hosts: 2, links: true, directory: true, mac: true }
  const need = (needs?: IndexedSetting['needs']): IndexedSetting => ({ id: 'x', label: 'X', page: 'chat', needs })

  it('offers a setting by what the host and app provide', () => {
    expect(settingAvailable(need('links'), at)).toBe(true)
    expect(settingAvailable(need('links'), { ...at, links: false })).toBe(false)
    expect(settingAvailable(need('links'), { ...at, url: false })).toBe(false)
    expect(settingAvailable(need('directory'), at)).toBe(true)
    expect(settingAvailable(need('directory'), { ...at, directory: false })).toBe(false)
    expect(settingAvailable(need('host'), at)).toBe(true)
    expect(settingAvailable(need('host'), { ...at, url: false })).toBe(false)
    expect(settingAvailable(need('mac'), at)).toBe(true)
    expect(settingAvailable(need('mac'), { ...at, mac: false })).toBe(false)
    expect(settingAvailable(need('dashboards'), at)).toBe(true)
    expect(settingAvailable(need('dashboards'), { ...at, hosts: 1 })).toBe(false)
    expect(settingAvailable(need('connected'), { url: false, hosts: 0, links: false, directory: false, mac: false })).toBe(true)
    expect(settingAvailable(need(undefined), { url: false, hosts: 0, links: false, directory: false, mac: false })).toBe(true)
  })
})
