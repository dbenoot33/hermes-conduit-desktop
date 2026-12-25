import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import catalog from '../src/shared/strings.json'
import { DESKTOP_OWN, mergeTranslations } from '../scripts/ios-strings-merge.mjs'
import { LANGUAGES, pickLanguage, setLanguage, t } from '../src/shared/i18n'

const strings = catalog as Record<string, Record<string, string>>

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap(name => {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) return name === 'vendor' ? [] : sources(path)
    return /\.(ts|tsx)$/.test(name) ? [path] : []
  })
}

/** Every t('…') key in the code, with where it is. */
function keysInCode(): Map<string, string> {
  const keys = new Map<string, string>()
  const call = /\bt\(\s*(['"`])((?:\\.|(?!\1).)*)\1/g
  for (const file of sources(join(__dirname, '../src'))) {
    const text = readFileSync(file, 'utf8')
    for (const match of text.matchAll(call)) {
      if (match[1] === '`' && match[2]!.includes('${')) throw new Error(`${file}: t() takes a fixed key, with {placeholders}: ${match[2]}`)
      keys.set(match[2]!.replace(/\\n/g, '\n').replace(/\\(['"`\\])/g, '$1'), file)
    }
  }
  return keys
}

const placeholders = (text: string) => [...text.matchAll(/\{(\w+)\}/g)].map(m => m[1]).sort()

describe('strings', () => {
  it('has every key in every language, with the same placeholders', () => {
    const missing: string[] = []
    for (const [key, file] of keysInCode()) {
      const entry = strings[key]
      for (const language of LANGUAGES.filter(l => l !== 'en')) {
        const value = entry?.[language]
        if (!value) missing.push(`${language}: ${JSON.stringify(key)} (${file})`)
        else expect(placeholders(value), `${language}: ${key}`).toEqual(placeholders(key))
      }
    }
    expect(missing).toEqual([])
  })

  it('keeps no key the code no longer uses', () => {
    const used = keysInCode()
    expect(Object.keys(strings).filter(key => !used.has(key))).toEqual([])
  })

  it('keeps Work meaning the Work panel, not a workplace, in every language that had it wrong', () => {
    // The iPhone app's 'Work' is the saved-place category (職場, 직장, Kantor, 公司). The desktop's is the Work panel tab
    // and Edit Bot > Work, the bot's workstreams (#1429), so its English stays 'Work' and these four are pinned.
    const expected = { ko: '작업', ja: '作業', id: 'Kerja', 'zh-Hant': '工作' } as const
    for (const [language, text] of Object.entries(expected)) {
      setLanguage(language as keyof typeof expected)
      expect(t('Work')).toBe(text)
    }
    setLanguage('en')
    expect(t('Work')).toBe('Work')
    for (const file of ['BotWorkSettings.tsx', 'PanelTabs.tsx']) expect(readFileSync(join(__dirname, '../src/renderer/src/components', file), 'utf8')).toContain("t('Work')")
    expect(['직장', '職場', 'Kantor', '公司'].filter(word => Object.values(strings['Work']!).includes(word))).toEqual([])
  })

  it('leaves a DESKTOP_OWN key alone when the iPhone import runs, and still copies the others', () => {
    expect(DESKTOP_OWN.has('Work')).toBe(true)
    const own = { ko: '작업', ja: '作業', id: 'Kerja', 'zh-Hant': '工作' }
    const state: Record<string, Record<string, string>> = { Work: { ...own }, Files: { ko: '파일들' } }
    const copied = mergeTranslations(state, { Work: { ko: '직장', ja: '職場', id: 'Kantor', 'zh-Hant': '公司' }, Files: { ko: '파일' } })
    expect(state['Work']).toEqual(own)
    expect(state['Files']).toEqual({ ko: '파일' })
    expect(copied).toBe(1)
  })

  it('picks the language for a locale', () => {
    expect(pickLanguage('de-AT')).toBe('de')
    expect(pickLanguage('zh-TW')).toBe('zh-Hant')
    expect(pickLanguage('zh-CN')).toBe('zh-Hans')
    expect(pickLanguage('zh-Hant-HK')).toBe('zh-Hant')
    expect(pickLanguage('pt-PT')).toBe('pt-BR')
    expect(pickLanguage('nl-NL')).toBe('en')
    expect(pickLanguage(undefined)).toBe('en')
  })

  it('fills placeholders, and falls back to English', () => {
    setLanguage('de')
    expect(t('A key nobody translated {x}', { x: 1 })).toBe('A key nobody translated 1')
    setLanguage('en')
  })
})

describe('the Compact chat-row word', () => {
  it('uses the usual UI word in Turkish and a setting-style word in Korean', () => {
    expect([strings.Compact!.tr, strings.Compact!.ko]).toEqual(['Kompakt', '컴팩트'])
  })
})
