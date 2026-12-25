import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'

const home = mkdtempSync(join(tmpdir(), 'conduit-studio-encoder-'))
vi.mock('electron', () => ({
  app: { getPath: () => home, getLocale: () => 'en-US', getPreferredSystemLanguages: () => ['en-US'] },
  nativeTheme: { themeSource: 'system' }
}))

describe('Studio video encoder choice', () => {
  it('defaults to auto, keeps GPU/CPU choices and other settings, and treats an unknown value as auto', async () => {
    const settings = await import('../src/main/settings')
    expect(settings.studioEncoderChoice()).toBe('auto')
    writeFileSync(join(home, 'settings.json'), JSON.stringify({ studio: true }))
    expect(settings.chooseStudioEncoder('gpu')).toBe('gpu')
    expect(settings.studioEncoderChoice()).toBe('gpu')
    expect(JSON.parse(readFileSync(join(home, 'settings.json'), 'utf8'))).toEqual({ studio: true, studioEncoder: 'gpu' })
    expect(settings.chooseStudioEncoder('cpu')).toBe('cpu')
    expect(settings.studioEncoderChoice()).toBe('cpu')
    expect(settings.chooseStudioEncoder('bogus' as never)).toBe('auto')
    expect(settings.studioEncoderChoice()).toBe('auto')
    expect(settings.studioOn()).toBe(true)
  })
})

describe('Studio video encoder wiring', () => {
  it('exposes the choice through IPC, shows it in Settings and names the encoder in Studio', () => {
    const main = readFileSync(join(__dirname, '../src/main/index.ts'), 'utf8')
    const preload = readFileSync(join(__dirname, '../src/preload/index.ts'), 'utf8')
    const setting = readFileSync(join(__dirname, '../src/renderer/src/components/StudioSetting.tsx'), 'utf8')
    const studio = readFileSync(join(__dirname, '../src/renderer/src/studio/Studio.tsx'), 'utf8')
    expect(main).toContain('ipcMain.handle(IPC.studioEncoder, () => studioEncoding())')
    expect(main).toContain('ipcMain.handle(IPC.setStudioEncoder, (_event, preference: unknown) => setStudioEncoder(preference))')
    expect(preload).toContain('studioEncoder: () => ipcRenderer.invoke(IPC.studioEncoder)')
    expect(preload).toContain('setStudioEncoder: preference => ipcRenderer.invoke(IPC.setStudioEncoder, preference)')
    expect(setting).toContain('window.conduit.setStudioEncoder(preference)')
    expect(setting).toContain("value=\"gpu\"")
    expect(setting).toContain("value=\"cpu\"")
    expect(studio).toContain('v.encoding')
  })
})
