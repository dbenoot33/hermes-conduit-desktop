import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import catalog from '../src/shared/strings.json'
import { LANGUAGES, setLanguage, t } from '../src/shared/i18n'
import {
  WATCH_BUDGET_LIMITS,
  WATCH_BUDGET_PRESETS,
  modelBody,
  parseWatchBudget,
  parseWorkSettings,
  policyChoices,
  quickStepsChoices,
  watchBudgetBody,
  watchBudgetChoice,
  watchBudgetFromInput,
  watchBudgetInBounds
} from '../src/renderer/src/state/workSettings'

const strings = catalog as Record<string, Partial<Record<string, string>>>

/** The numbers a sentence names, in the order it names them. */
const numbersIn = (text: string) => [...text.matchAll(/\d+/g)].map(match => Number(match[0]))

/** Whether `wanted` appears in `actual`, in order (a translation may spell a time unit in digits too, like ja's 1時間). */
function namesInOrder(actual: number[], wanted: number[]): boolean {
  let at = 0
  for (const number of actual) if (at < wanted.length && number === wanted[at]) at += 1
  return at === wanted.length
}

describe('work settings', () => {
  it('reads what the plugin sends, with safe defaults', () => {
    const s = parseWorkSettings({
      policy: 'strict',
      policies: ['off', 'strict', 'lookups'],
      quick_steps: 7,
      quick_steps_choices: [3, 5, 10, 0],
      coordination: 'ask',
      max_running: 2,
      max_running_limit: 6,
      after_restart: 'ask',
      workstream_approvals: 'off',
      workstream_model: { model: 'x/y', provider: 'openrouter' }
    })
    expect(s).toMatchObject({ policy: 'strict', maxRunning: 2, maxRunningLimit: 6, afterRestart: 'ask', approvals: 'off', coordination: 'ask' })
    expect(s.model).toEqual({ model: 'x/y', provider: 'openrouter', reasoningEffort: undefined })
    // Everything Here only where the plugin takes it.
    expect(policyChoices(s).map(c => c.id)).toEqual(['lookups', 'strict'])
    expect(quickStepsChoices(s)).toEqual([3, 5, 7, 10])
    const bare = parseWorkSettings({})
    expect(bare).toMatchObject({ policy: 'lookups', approvals: 'chats', afterRestart: 'continue', model: null, coordination: undefined })
  })

  it('shows the new way of working only where the plugin has the choice', () => {
    expect(['on', 'off', undefined, 'auto', true].map(managed_work => parseWorkSettings({ managed_work }).managedWork)).toEqual([true, false, undefined, undefined, undefined])
  })

  it("saves the Bot Chat's own model as null", () => {
    expect(modelBody(null)).toBeNull()
    expect(modelBody({ model: 'm' })).toEqual({ model: 'm' })
  })

  it('reads a valid watch budget and treats a missing or invalid pair as a legacy host', () => {
    expect(parseWorkSettings({ coordination: 'ask', watch_budget: { reads: 30, wakeups: 12 } }).watchBudget).toEqual({
      reads: 30,
      wakeups: 12
    })
    for (const legacy of [
      undefined,
      null,
      {},
      { reads: 30 },
      { wakeups: 12 },
      { reads: 0, wakeups: 12 },
      { reads: 241, wakeups: 12 },
      { reads: 30, wakeups: 0 },
      { reads: 30, wakeups: 121 },
      { reads: 30.5, wakeups: 12 },
      { reads: '30', wakeups: 12 },
      { reads: 30, wakeups: true },
      [30, 12]
    ]) {
      expect(parseWatchBudget(legacy)).toBeNull()
      expect(parseWorkSettings({ watch_budget: legacy }).watchBudget).toBeUndefined()
    }
  })

  it('accepts both limits independently at their bounds', () => {
    expect(watchBudgetInBounds(1, 1)).toBe(true)
    expect(watchBudgetInBounds(240, 120)).toBe(true)
    expect(watchBudgetInBounds(1, 120)).toBe(true)
    expect(watchBudgetInBounds(240, 1)).toBe(true)
    expect(watchBudgetInBounds(0, 1)).toBe(false)
    expect(watchBudgetInBounds(241, 120)).toBe(false)
    expect(watchBudgetInBounds(30, 0)).toBe(false)
    expect(watchBudgetInBounds(30, 121)).toBe(false)
    expect(watchBudgetInBounds(30.5, 12)).toBe(false)
    expect(watchBudgetInBounds(30, 12.5)).toBe(false)
  })

  it('maps presets and custom pairs, and roundtrips the exact full pair', () => {
    expect(WATCH_BUDGET_PRESETS).toEqual({
      economy: { reads: 10, wakeups: 4 },
      standard: { reads: 30, wakeups: 12 },
      high: { reads: 120, wakeups: 48 }
    })
    expect(watchBudgetChoice({ reads: 10, wakeups: 4 })).toBe('economy')
    expect(watchBudgetChoice({ reads: 30, wakeups: 12 })).toBe('standard')
    expect(watchBudgetChoice({ reads: 120, wakeups: 48 })).toBe('high')
    expect(watchBudgetChoice({ reads: 45, wakeups: 9 })).toBe('custom')
    const parsed = parseWorkSettings({ watch_budget: { reads: 45, wakeups: 9 } })
    expect(watchBudgetBody(parsed.watchBudget!)).toEqual({ watch_budget: { reads: 45, wakeups: 9 } })
    expect(Object.keys(watchBudgetBody(parsed.watchBudget!))).toEqual(['watch_budget'])
    expect(Object.keys((watchBudgetBody(parsed.watchBudget!).watch_budget as object))).toEqual(['reads', 'wakeups'])
  })

  it('keeps the watch-budget wording in step with the limits and presets in every language', () => {
    const source = readFileSync(join(__dirname, '../src/renderer/src/components/BotWorkSettings.tsx'), 'utf8')
    const key = (pattern: RegExp) => {
      const found = source.match(pattern)?.[1]
      expect(found, `key ${String(pattern)}`).toBeTruthy()
      return found as string
    }
    const boundsKey = key(/t\('(Reads must be [^']*)'\)/)
    const presetsKey = key(/t\('(Each rolling hour: [^']*)'\)/)
    const bounds = [
      WATCH_BUDGET_LIMITS.reads.min,
      WATCH_BUDGET_LIMITS.reads.max,
      WATCH_BUDGET_LIMITS.wakeups.min,
      WATCH_BUDGET_LIMITS.wakeups.max
    ]
    const presets = [
      WATCH_BUDGET_PRESETS.economy.reads,
      WATCH_BUDGET_PRESETS.economy.wakeups,
      WATCH_BUDGET_PRESETS.standard.reads,
      WATCH_BUDGET_PRESETS.standard.wakeups,
      WATCH_BUDGET_PRESETS.high.reads,
      WATCH_BUDGET_PRESETS.high.wakeups
    ]
    try {
      for (const language of LANGUAGES) {
        setLanguage(language)
        if (language !== 'en') {
          expect(strings[boundsKey]?.[language], `${language}: ${boundsKey}`).toBeTruthy()
          expect(strings[presetsKey]?.[language], `${language}: ${presetsKey}`).toBeTruthy()
        }
        for (const [text, wanted] of [
          [t(boundsKey), bounds],
          [t(presetsKey), presets]
        ] as const) {
          expect(namesInOrder(numbersIn(text), [...wanted]), `${language}: ${text}`).toBe(true)
        }
      }
    } finally {
      setLanguage('en')
    }
  })

  it('reads custom inputs only while both are whole numbers in bounds', () => {
    expect(watchBudgetFromInput('45', '9')).toEqual({ reads: 45, wakeups: 9 })
    expect(watchBudgetFromInput(' 1 ', ' 120 ')).toEqual({ reads: 1, wakeups: 120 })
    expect(watchBudgetFromInput('240', '1')).toEqual({ reads: 240, wakeups: 1 })
    for (const bad of [
      ['', '12'],
      ['30', ''],
      ['0', '12'],
      ['241', '12'],
      ['30', '0'],
      ['30', '121'],
      ['30.5', '12'],
      ['-1', '12'],
      ['30', 'abc']
    ]) {
      expect(watchBudgetFromInput(bad[0], bad[1])).toBeNull()
    }
  })
})
