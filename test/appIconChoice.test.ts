import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'

const home = mkdtempSync(join(tmpdir(), 'conduit-app-icon-'))
vi.mock('electron', () => ({
  app: { getPath: () => home, getLocale: () => 'en-US', getPreferredSystemLanguages: () => ['en-US'] },
  nativeTheme: { themeSource: 'system' }
}))

const settingsPath = join(home, 'settings.json')
const saved = () => JSON.parse(readFileSync(settingsPath, 'utf8'))

describe('the saved app icon choice', () => {
  beforeEach(() => writeFileSync(settingsPath, '{}'))
  afterAll(() => rmSync(home, { recursive: true, force: true }))

  it('keeps Mark as the default and remembers CollaborativeIA Mark beside the other settings', async () => {
    const settings = await import('../src/main/settings')
    expect(settings.appIconChoice()).toBe('mark')

    writeFileSync(settingsPath, JSON.stringify({ theme: 'light', language: 'de', lock: true }))
    expect(settings.chooseAppIcon('mark')).toBe('mark')
    expect(settings.appIconChoice()).toBe('mark')
    expect(saved()).toEqual({ theme: 'light', language: 'de', lock: true, appIcon: 'mark' })
  })

  it('keeps Dark and Light and falls back to Mark for an unknown or missing choice', async () => {
    const settings = await import('../src/main/settings')
    settings.chooseAppIcon('dark')
    expect(settings.appIconChoice()).toBe('dark')
    settings.chooseAppIcon('light')
    expect(settings.appIconChoice()).toBe('light')
    writeFileSync(settingsPath, JSON.stringify({ appIcon: 'unknown' }))
    expect(settings.appIconChoice()).toBe('mark')
    expect(settings.chooseAppIcon('other' as never)).toBe('mark')
    expect(saved().appIcon).toBe('mark')
  })
})