import { describe, expect, it } from 'vitest'
import { noteDashboardProfiles, setDashboardProfilesHost } from '../src/renderer/src/state/dashboardProfile'
import { cacheHitPercent, contextBaselinePath, contextFromUsage, money, normalizedPercent, parseBreakdown, parseLastTurn, parseSessionUsage, sessionUsagePath } from '../src/renderer/src/state/context'

describe('the Context panel', () => {
  it('reads the window from a usage tick, and an unknown window as no reading', () => {
    expect(contextFromUsage({ context_used: 50_000, context_max: 200_000, context_percent: 25 })).toEqual({ used: 50_000, max: 200_000, percent: 25 })
    expect(contextFromUsage({ context_used: 0, context_max: 0 })).toBeNull()
    expect(contextFromUsage({ input: 5 })).toBeNull()
    expect(contextFromUsage(null)).toBeNull()
  })

  it('takes a percent sent as 0…1 or 0…100, the counts first', () => {
    expect(normalizedPercent(0.4, 0, 100)).toBe(40)
    expect(normalizedPercent(40, 0, 100)).toBe(40)
    expect(normalizedPercent(99, 10, 100)).toBe(10)
    expect(normalizedPercent(150, 0, 0)).toBe(100)
  })

  it('colors the breakdown by Hermes’ names only when they tell the categories apart', () => {
    const distinct = parseBreakdown({ categories: [{ id: 'a', label: 'System', tokens: 10, color: 'blue' }, { id: 'b', label: 'Chat', tokens: 20, color: 'green' }], context_max: 100, context_used: 30 })
    expect(distinct.categories.map(c => c.color)).toEqual(['#60a5fa', '#34d399'])
    expect(distinct.window).toEqual({ used: 30, max: 100, percent: 30 })
    const same = parseBreakdown({ categories: [{ id: 'a', label: 'A', tokens: 1, color: 'amber' }, { id: 'b', label: 'B', tokens: 1, color: 'amber' }] })
    expect(same.categories.map(c => c.color)).toEqual(['#e0ab47', '#6194fa'])
    expect(same.window).toBeNull()
  })

  it('reads the chat’s usage, never showing an unpriced cost as $0', () => {
    expect(parseSessionUsage({ input_tokens: 1200, output_tokens: 300, api_call_count: 4, cost_usd: 0.42, cost_status: 'actual' })).toMatchObject({ input: 1200, output: 300, apiCalls: 4, costUSD: 0.42, costStatus: 'actual' })
    expect(parseSessionUsage({ cost_usd: 0, cost_status: 'unknown' })).toMatchObject({ costUSD: null, costStatus: 'unknown' })
    expect(parseSessionUsage({ cost_status: 'weird' }).costStatus).toBe('unknown')
    expect(money(0.42, 'en-US')).toBe('$0.42')
    expect(money(0.0031, 'en-US')).toBe('$0.0031')
  })

  it('keeps independent last-reply fields without borrowing chat totals or live speed', () => {
    const last = (last_turn: unknown) => parseSessionUsage({ input_tokens: 15, avg_tps: 80, last_turn }).lastTurn
    expect(last({ output_tokens: 85 })).toMatchObject({ output: 85, cacheHitPercent: null, tokensPerSecond: null })
    expect(last({ reasoning_tokens: 9 })).toMatchObject({ reasoning: 9, output: 0 })
    expect(last({ ttft_s: 0.025 })).toMatchObject({ ttftSeconds: 0.025 })
    expect(last({ cache_read_tokens: 6, cache_write_tokens: 4, input_tokens: 2 })).toMatchObject({ cacheHitPercent: 50 })
    expect(last({ tokens_per_s: true, ttft_s: -1, input_tokens: false, reasoning_tokens: NaN })).toBeNull()
  })

  it('reads its last turn: speed, first-token wait and the prompt cache split', () => {
    const usage = parseSessionUsage({
      input_tokens: 1700, output_tokens: 170, cache_read_tokens: 3900, cache_write_tokens: 250,
      reasoning_tokens: 12, api_call_count: 9, cost_status: 'unknown',
      last_turn: { tokens_per_s: 42.5, ttft_s: 0.4, input_tokens: 100, output_tokens: 85, cache_read_tokens: 1900, cache_write_tokens: 0, calls: 2 }
    })
    expect(usage).toMatchObject({ cacheWrite: 250, reasoning: 12 })
    expect(usage.lastTurn).toEqual({
      tokensPerSecond: 42.5, ttftSeconds: 0.4, input: 100, output: 85, cacheRead: 1900, cacheWrite: 0,
      reasoning: 0, prompt: 2000, inputReported: true, cacheHitPercent: 95
    })
    // No kept turn, or nothing measured in it: no last turn to show.
    expect(parseSessionUsage({ input_tokens: 1 }).lastTurn).toBeNull()
    expect(parseSessionUsage({ last_turn: null }).lastTurn).toBeNull()
    expect(parseSessionUsage({ last_turn: { tokens_per_s: 0, ttft_s: 0 } }).lastTurn).toBeNull()
  })

  it('rounds a cache hit share half up and never past 100, for the chat and the reply alike', () => {
    // 23 of 40 is 57.5%: (23 / 40) * 100 is 57.4999…, which would round down.
    expect(cacheHitPercent(23, 40)).toBe(58)
    expect(cacheHitPercent(1, 2)).toBe(50)
    expect(cacheHitPercent(1, 3)).toBe(33)
    expect(cacheHitPercent(2, 3)).toBe(67)
    expect(cacheHitPercent(1900, 2000)).toBe(95)
    // Counts that don't add up never show more than every token cached; large ones keep their share.
    expect(cacheHitPercent(200, 100)).toBe(100)
    expect(cacheHitPercent(10 ** 12, 2 * 10 ** 12)).toBe(50)
    expect(cacheHitPercent(0, 40)).toBeNull()
    expect(cacheHitPercent(23, 0)).toBeNull()
    expect(parseLastTurn({ cache_read_tokens: 23, input_tokens: 17 })?.cacheHitPercent).toBe(58)
  })

  it('tells a reported zero uncached input on a fully cached reply from a missing count', () => {
    // Fully cached: the provider reported 0 uncached input beside its cache reads.
    expect(parseLastTurn({ input_tokens: 0, cache_read_tokens: 2000, output_tokens: 50 })).toMatchObject({
      input: 0, inputReported: true, cacheHitPercent: 100
    })
    expect(parseLastTurn({ input_tokens: 0, cache_write_tokens: 30 })).toMatchObject({ inputReported: true })
    expect(parseLastTurn({ input_tokens: 2, output_tokens: 5 })).toMatchObject({ input: 2, inputReported: true })
    // An old store kept no prompt split: its zero is a missing count, never a measured zero.
    expect(parseLastTurn({ output_tokens: 85 })).toMatchObject({ input: 0, inputReported: false, cacheHitPercent: null })
    expect(parseLastTurn({ input_tokens: 0, output_tokens: 5 })).toMatchObject({ input: 0, inputReported: false })
  })

  it('names a non-default profile on the usage route', () => {
    // A plugin that reads ?conduit_profile=; until it answers, ?profile= goes.
    setDashboardProfilesHost('https://usage-test')
    noteDashboardProfiles('https://usage-test', ['dashboard-profiles'])
    expect(sessionUsagePath('abc', 'default')).toBe('/api/plugins/conduit_push/sessions/usage?session_id=abc')
    expect(sessionUsagePath('a b', 'work')).toBe('/api/plugins/conduit_push/sessions/usage?session_id=a%20b&conduit_profile=work')
  })
})

describe("a new chat's context baseline", () => {
  it('names the picked model and route, and the profile as the dashboard does', () => {
    expect(contextBaselinePath()).toBe('/api/plugins/conduit_push/context/baseline')
    expect(contextBaselinePath(undefined, 'claude-opus', 'anthropic')).toBe('/api/plugins/conduit_push/context/baseline?model=claude-opus&provider=anthropic')
    expect(contextBaselinePath('work', 'a/b c')).toMatch(/^\/api\/plugins\/conduit_push\/context\/baseline\?model=a%2Fb\+c&[a-z_]+=work$/)
  })

  it("reads the plugin's answer as a breakdown", () => {
    const raw = { categories: [{ id: 'system_prompt', label: 'System prompt', tokens: 6400 }, { id: 'tool_definitions', label: 'Tool definitions', tokens: 15000 }], context_used: 21400, context_max: 200000, context_percent: 11, estimated_total: 21400 }
    const read = parseBreakdown(raw)
    expect(read.window).toEqual({ used: 21400, max: 200000, percent: 10.7 })
    expect(read.categories.map(c => c.tokens)).toEqual([6400, 15000])
  })
})
