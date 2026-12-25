import { describe, expect, it } from 'vitest'
import {
  keepShown,
  newestReplySpeed,
  parseReplySpeeds,
  replyProviderLabel,
  replyProvidersFor,
  replySpeedFor,
  replySpeedLabel,
  replySpeedsPath
} from '../src/renderer/src/state/replySpeeds'

describe('reply speeds', () => {
  it('keeps saved replies by row and the newest unsaved turn apart', () => {
    const speeds = parseReplySpeeds({
      replies: [
        { row_id: 12, tokens_per_s: 48.6 },
        { row_id: null, tokens_per_s: 9 }, // an older turn whose reply never saved
        { row_id: 20, tokens_per_s: -1 },
        { row_id: '30', tokens_per_s: 30 },
        { row_id: null, tokens_per_s: 61.2 }
      ]
    })
    expect([...speeds.byRow]).toEqual([[12, 48.6]])
    expect(speeds.unsaved).toBe(61.2)
    expect(parseReplySpeeds(null)).toEqual({ byRow: new Map() })
  })

  it('gives a reply its own speed, and the unsaved one only to the newest reply once its turn ends', () => {
    const speeds = { byRow: new Map([[7, 42]]), unsaved: 55 }
    expect(replySpeedFor(speeds, { key: 'row-7', rowId: 7 }, 'live', false)).toBe(42)
    expect(replySpeedFor(speeds, { key: 'row-9', rowId: 9 }, 'live', false)).toBeUndefined()
    expect(replySpeedFor(speeds, { key: 'live' }, 'live', false)).toBe(55)
    expect(replySpeedFor(speeds, { key: 'live' }, 'live', true)).toBeUndefined()
    expect(replySpeedFor(speeds, { key: 'old' }, 'live', false)).toBeUndefined()
    expect(replySpeedFor(undefined, { key: 'row-7', rowId: 7 }, 'live', false)).toBeUndefined()
  })

  it('takes the newest reply’s speed: the unsaved turn’s, else the newest saved row’s', () => {
    expect(newestReplySpeed({ byRow: new Map([[7, 42], [12, 30], [9, 50]]) })).toBe(30)
    expect(newestReplySpeed({ byRow: new Map([[7, 42]]), unsaved: 55 })).toBe(55)
    expect(newestReplySpeed({ byRow: new Map() })).toBeUndefined()
    expect(newestReplySpeed(undefined)).toBeUndefined()
  })

  it('names who an aggregator sent each turn to, with or without its speed', () => {
    const speeds = parseReplySpeeds({
      replies: [
        { row_id: 12, tokens_per_s: 48.6, providers: ['DeepInfra'] },
        { row_id: 13, tokens_per_s: null, providers: [' Together ', '', 'together', 4] },
        { row_id: 14, tokens_per_s: null, providers: [] }, // neither: nothing
        { row_id: null, tokens_per_s: null, providers: ['Groq', 'Fireworks'] }
      ]
    })
    expect([...speeds.byRow]).toEqual([[12, 48.6]])
    expect([...(speeds.providersByRow ?? [])]).toEqual([
      [12, ['DeepInfra']],
      [13, ['Together']]
    ])
    expect(speeds.unsaved).toBeUndefined()
    expect(replyProvidersFor(speeds, { key: 'row-13', rowId: 13 }, 'live', false)).toBe('Together')
    expect(replyProvidersFor(speeds, { key: 'live' }, 'live', false)).toBe('Groq, Fireworks')
    expect(replyProvidersFor(speeds, { key: 'live' }, 'live', true)).toBeUndefined()
    expect(replyProvidersFor(speeds, { key: 'row-14', rowId: 14 }, 'live', false)).toBeUndefined()
    expect(replyProviderLabel('DeepInfra')).toContain('DeepInfra')
  })

  it('keeps only what a switch that is on shows', () => {
    const speeds = parseReplySpeeds({ replies: [{ row_id: 12, tokens_per_s: 48.6, providers: ['DeepInfra'] }] })
    const speedOnly = keepShown(speeds, true, false)
    expect([...speedOnly.byRow]).toEqual([[12, 48.6]])
    expect(replyProvidersFor(speedOnly, { key: 'row-12', rowId: 12 }, undefined, false)).toBeUndefined()
    const providerOnly = keepShown(speeds, false, true)
    expect(providerOnly.byRow.size).toBe(0)
    expect(replyProvidersFor(providerOnly, { key: 'row-12', rowId: 12 }, undefined, false)).toBe('DeepInfra')
  })

  it('keeps a decimal only under ten', () => {
    expect(replySpeedLabel(41.6)).toBe('42 tok/s')
    expect(replySpeedLabel(4.46)).toBe('4.5 tok/s')
    expect(replySpeedLabel(9.97)).toBe('10 tok/s')
  })

  it('names the chat and its profile', () => {
    expect(replySpeedsPath('a b')).toContain('/api/plugins/conduit_push/sessions/reply-speeds?session_id=a%20b')
  })
})
