import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'

const home = mkdtempSync(join(tmpdir(), 'conduit-workbench-'))
vi.mock('electron', () => ({
  app: { getPath: () => home, getLocale: () => 'en-US', getPreferredSystemLanguages: () => ['en-US'] },
  nativeTheme: { themeSource: 'system' }
}))

describe('the Workbench switch (Eric 2026-12-15: like Studio, it can be turned off)', () => {
  it('is on unless turned off, and keeps the other settings when it changes', async () => {
    const settings = await import('../src/main/settings')
    expect(settings.workbenchOn()).toBe(true)
    writeFileSync(join(home, 'settings.json'), JSON.stringify({ studio: false }))
    expect(settings.chooseWorkbench(false)).toBe(true)
    expect(settings.workbenchOn()).toBe(false)
    expect(JSON.parse(readFileSync(join(home, 'settings.json'), 'utf8'))).toEqual({ studio: false, workbench: false })
    expect(settings.studioOn()).toBe(false)
    settings.chooseWorkbench(true)
    expect(settings.workbenchOn()).toBe(true)
  })
})
