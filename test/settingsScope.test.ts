// @vitest-environment happy-dom
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createElement, type Context, type FunctionComponent } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { settingsIndex, SETTINGS_PAGES } from '../src/renderer/src/state/settingsIndex'
import { isMixed, PAGE_SCOPES, scopeLabel, settingScope, SETTING_SCOPES, speaksWithScope } from '../src/renderer/src/state/settingsScope'
import { setSpeechOutput } from '../src/renderer/src/state/speechOutput'

const { PageScope, ScopeNote, SettingsProfileName } = (await import('../src/renderer/src/components/SettingsScope' as string)) as {
  PageScope: FunctionComponent<{ page: string; name?: string }>
  ScopeNote: FunctionComponent<{ setting: string; name?: string }>
  SettingsProfileName: Context<string>
}

const renderer = join(__dirname, '../src/renderer/src')
const code = [join(renderer, 'App.tsx'), ...readdirSync(join(renderer, 'components')).filter(name => name.endsWith('.tsx')).map(name => join(renderer, 'components', name))]
  .map(path => readFileSync(path, 'utf8'))
  .join('\n')

describe('Settings scope (hermes-conduit issue 5553)', () => {
  const index = settingsIndex()
  const entry = (id: string) => index.find(e => e.id === id)!

  it('has an answer for every page, said on the page', () => {
    expect(Object.keys(PAGE_SCOPES).sort()).toEqual(Object.keys(SETTINGS_PAGES).sort())
    // Chat, Approvals & safety and Advanced say it in ConfigPage.
    const shared = new Set(['chat', 'workspace', 'advanced'])
    const silent = Object.entries(PAGE_SCOPES).filter(([page, scope]) => scope && !shared.has(page) && !code.includes(`<PageScope page="${page}"`))
    expect(silent.map(([page]) => page)).toEqual([])
    expect(code).toContain('<PageScope page={page}')
  })

  it('names settings the index has, that differ from their page and say so', () => {
    for (const [id, scope] of Object.entries(SETTING_SCOPES)) {
      expect(entry(id), id).toBeTruthy()
      expect(PAGE_SCOPES[entry(id).page as keyof typeof PAGE_SCOPES], id).not.toBe(scope)
      expect(code, `${id} never says its scope`).toContain(`<ScopeNote setting="${id}"`)
    }
    const noted = [...code.matchAll(/<ScopeNote setting="([^"]+)"/g)].map(m => m[1]!)
    expect(noted.filter(id => !SETTING_SCOPES[id])).toEqual([])
  })

  it("gives a result its own setting's scope, and a mixed page none", () => {
    expect(settingScope(entry('voice.wake'))).toBe('profileComputer')
    expect(settingScope(entry('voice.speed'))).toBe('computer')
    expect(settingScope(entry('chat.textSize'))).toBe('computer')
    expect(settingScope(index.find(e => e.id.startsWith('config.') && e.page === 'chat')!)).toBe('profile')
    expect(settingScope(entry('page.chat'))).toBeNull()
    expect(settingScope(entry('page.usage'))).toBeNull()
    expect(isMixed('models')).toBe(false)
    expect(settingScope(entry('page.models'))).toBe('profile')
  })

  it("follows Speaks with's pick: Hermes' speech is on Hermes, this computer's voices are kept here", () => {
    localStorage.clear()
    expect(speaksWithScope('furina')).toBe('profile')
    setSpeechOutput('furina', 'computer')
    expect(speaksWithScope('furina')).toBe('profileComputer')
    localStorage.clear()
  })

  it('says who a page and a setting are for, by the profile in use', () => {
    const draw = (node: ReturnType<typeof createElement>) => renderToStaticMarkup(createElement(SettingsProfileName.Provider, { value: 'Furina' }, node))
    expect(draw(createElement(PageScope, { page: 'calls' }))).toContain('This profile · Furina')
    expect(draw(createElement(PageScope, { page: 'models', name: 'Tribbie' }))).toContain('This profile · Tribbie')
    expect(draw(createElement(PageScope, { page: 'models' }))).not.toContain('Settings that differ say so.')
    expect(draw(createElement(PageScope, { page: 'voice' }))).toContain('Settings that differ say so.')
    expect(draw(createElement(PageScope, { page: 'usage' }))).toBe('')
    expect(draw(createElement(ScopeNote, { setting: 'memory.pauseDelegation' }))).toContain(scopeLabel('host', ''))
  })
})
