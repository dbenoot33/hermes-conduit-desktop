// @vitest-environment happy-dom
/**
 * Plan limits beside the chat (hermes-conduit issue 3847, desktop 456): the
 * chat's provider first in the Context panel, a dot on the ring when it's
 * under a fifth left or limited, read from the same kept `model.options`
 * answer Settings > Usage keeps, no more often than the ring allows.
 */
import { act } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { renderHook } from './hookHarness'
import { setLanguage } from '../src/shared/i18n'
import { keptAnswer, setKeptAnswersHost } from '../src/renderer/src/state/keptAnswers'

const rpc = vi.fn((_method: string, _params?: unknown): Promise<unknown> => Promise.resolve(options))

vi.mock('../src/renderer/src/gateway', () => ({
  gateway: { rpc: (...args: unknown[]) => rpc(args[0] as string, args[1]), http: vi.fn() },
  GatewayError: class extends Error {}
}))

const { usePlanLimits, keptQuotas, planAlert, planLimitsFor, quotasKey, readPlanLimits, RING_FRESH_MS, PANEL_FRESH_MS, quotasParams, quotaResetDelay, MAX_QUOTA_TIMER_MS, useRefreshAtQuotaReset } = await import('../src/renderer/src/state/planLimits')
const { nextQuotaReset, parseQuotas } = await import('../src/renderer/src/state/usage')

const soon = new Date(Date.now() + 3 * 3600_000).toISOString()
let options: unknown = {
  providers: [
    { slug: 'openai-codex', name: 'OpenAI Codex', usage: { windows: [{ label: 'Session', used_percent: 28, resets_at: soon }] } },
    { slug: 'anthropic', name: 'Anthropic', usage: { windows: [{ label: 'Session', used_percent: 84, resets_at: soon }, { label: 'Weekly', used_percent: 41 }] } },
    { slug: 'openrouter', name: 'OpenRouter', models: ['x'] }
  ]
}

let hosts = 0
beforeEach(() => {
  setLanguage('en')
  setKeptAnswersHost(`http://plan.test/${++hosts}`)
  localStorage.clear()
  rpc.mockClear()
})

describe('plan limits', () => {
  it("puts the chat's provider first and lists only providers that report a quota", () => {
    const { inUse, others } = planLimitsFor(parseQuotas(options), 'Anthropic')
    expect(inUse?.slug).toBe('anthropic')
    expect(inUse?.windows.map(w => w.label)).toEqual(['Session', 'Weekly'])
    expect(others.map(q => q.slug)).toEqual(['openai-codex'])
  })

  it('has no provider in use when the chat is on one that reports none', () => {
    const { inUse, others } = planLimitsFor(parseQuotas(options), 'openrouter')
    expect(inUse).toBeNull()
    expect(others.map(q => q.slug)).toEqual(['openai-codex', 'anthropic'])
  })

  it('dots the ring under a fifth left, red when limited, and not otherwise', () => {
    const quotas = parseQuotas(options)
    expect(planAlert(planLimitsFor(quotas, 'anthropic').inUse)).toMatchObject({ tone: 'low' })
    expect(planAlert(planLimitsFor(quotas, 'anthropic').inUse)?.text).toMatch(/^Anthropic: 16% left/)
    expect(planAlert(planLimitsFor(quotas, 'openai-codex').inUse)).toBeNull()
    expect(planAlert(null)).toBeNull()
    const limited = parseQuotas({ providers: [{ slug: 'anthropic', name: 'Anthropic', limit: { scope: 'account' } }] })
    expect(planAlert(limited[0]!)).toMatchObject({ tone: 'out', text: 'Anthropic: Limited' })
  })

  it("reads with Settings > Usage's params and keeps the answer where it does", async () => {
    await readPlanLimits('coder', RING_FRESH_MS)
    expect(rpc).toHaveBeenCalledWith('model.options', { explicit_only: true, profile: 'coder' })
    expect(quotasParams('default')).toEqual({ explicit_only: true })
    expect(keptAnswer(quotasKey('coder'))).toBeTruthy()
    expect(keptQuotas('coder')?.map(q => q.slug)).toEqual(['openai-codex', 'anthropic'])
  })

  it('reads no more often than asked, and once for two asks at a time', async () => {
    await Promise.all([readPlanLimits(undefined, RING_FRESH_MS), readPlanLimits(undefined, RING_FRESH_MS)])
    expect(rpc).toHaveBeenCalledTimes(1)
    await readPlanLimits(undefined, RING_FRESH_MS)
    expect(rpc).toHaveBeenCalledTimes(1)
    // The panel reads one older than half a minute.
    vi.useFakeTimers({ now: Date.now() + PANEL_FRESH_MS + 1000, toFake: ['Date'] })
    await readPlanLimits(undefined, PANEL_FRESH_MS)
    expect(rpc).toHaveBeenCalledTimes(2)
    vi.useRealTimers()
  })

  it("the ring waits while the chat on screen is read back (phone 2026-12-17: model.options held a return's resume)", async () => {
    type Props = { opening: boolean }
    const hook = renderHook((p: Props) => usePlanLimits('coder', 'anthropic', false, RING_FRESH_MS, true, p.opening), { opening: true })
    await act(async () => {})
    expect(rpc).not.toHaveBeenCalled()
    hook.rerender({ opening: false })
    await act(async () => {})
    expect(rpc).toHaveBeenCalledWith('model.options', { explicit_only: true, profile: 'coder' })
    hook.unmount()
  })

  it('asks nothing with no dashboard to keep the answer for, as a window before it knows its host', async () => {
    setKeptAnswersHost('')
    await readPlanLimits(undefined, 0)
    expect(rpc).not.toHaveBeenCalled()
  })

  it('keeps the last answer when a read fails', async () => {
    await readPlanLimits(undefined, 0)
    rpc.mockImplementationOnce(() => Promise.reject(new Error('rate limited')))
    await readPlanLimits(undefined, 0)
    expect(keptQuotas()?.length).toBe(2)
  })

  it('redraws at the soonest reset still ahead and clamps a delay setTimeout would fire at once', () => {
    const now = 1_700_000_000_000
    const quotas = parseQuotas({
      providers: [{
        slug: 'openai-codex',
        name: 'ChatGPT',
        usage: {
          windows: [
            { label: 'Session', used_percent: 100, resets_at: new Date(now - 1000).toISOString() },
            { label: 'Weekly', used_percent: 10, resets_at: new Date(now + 5000).toISOString() }
          ]
        },
        limit: { scope: 'account', resets_at: new Date(now + 2000).toISOString() }
      }]
    })
    expect(nextQuotaReset(quotas, now)).toBe(now + 2000)
    expect(nextQuotaReset(quotas, now + 3000)).toBe(now + 5000)
    expect(nextQuotaReset(quotas, now + 6000)).toBeUndefined()
    expect(quotaResetDelay(now + 10, now)).toBe(11)
    expect(quotaResetDelay(now + 3_000_000_000, now)).toBe(MAX_QUOTA_TIMER_MS)
    const expired = parseQuotas({ providers: [{ slug: 'anthropic', name: 'Anthropic', limit: { scope: 'account', resets_at: new Date(now - 1000).toISOString() } }] })
    expect(planAlert(expired[0]!, now)).toBeNull()
  })

  it('redraws when a read brings a reset that is already past the wall clock', () => {
    vi.useFakeTimers()
    try {
      const start = Date.parse('2026-12-06T12:00:00Z')
      vi.setSystemTime(start)
      const hook = renderHook((quotas: ReturnType<typeof parseQuotas> | null) => useRefreshAtQuotaReset(quotas), null)
      const opened = hook.result()
      vi.setSystemTime(start + 10_000)
      hook.rerender(parseQuotas({
        providers: [{ slug: 'openai-codex', name: 'ChatGPT', limit: { scope: 'account', resets_at: new Date(start + 5_000).toISOString() } }]
      }))
      expect(hook.result()).toBe(opened)
      act(() => { vi.advanceTimersByTime(5) })
      expect(hook.result()).toBeGreaterThanOrEqual(start + 10_000)
      hook.unmount()
    } finally {
      vi.useRealTimers()
    }
  })
})
