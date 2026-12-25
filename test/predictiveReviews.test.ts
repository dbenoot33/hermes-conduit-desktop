// @vitest-environment happy-dom
import { act } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { renderHook, settle } from './hookHarness'
import { applyEvent, fromHistory, type AssistantItem } from '../src/renderer/src/state/transcript'
import { TranscriptStore } from '../src/renderer/src/state/transcriptStore'
import { followedUpKeys, setFollowUpEnabled, setRepliesEnabled } from '../src/renderer/src/state/predictive'
import { forgetCapabilityAnswers, useFollowUps, usePredictions } from '../src/renderer/src/state/usePredictions'

const { http, rpc } = vi.hoisted(() => ({ http: vi.fn(), rpc: vi.fn() }))
vi.mock('../src/renderer/src/gateway', () => ({ gateway: { http, rpc } }))
vi.mock('../src/renderer/src/state/plugin', () => ({ askPluginStatus: async () => ({ state: 'ready' }), serves: () => true }))

afterEach(() => {
  http.mockReset()
  rpc.mockReset()
  forgetCapabilityAnswers()
  vi.restoreAllMocks()
  vi.useRealTimers()
  localStorage.clear()
})

it('keeps guesses and the original follow-up deadline, tagging only the new identical answer behind reviews', async () => {
  vi.useFakeTimers()
  vi.spyOn(document, 'hasFocus').mockReturnValue(true)
  setRepliesEnabled(true)
  setFollowUpEnabled(true)
  http.mockResolvedValueOnce({ replies: [{ text: 'Yes' }] }).mockResolvedValueOnce({ take_turn: true, nudge: 'One more thing' })
  const answer: AssistantItem = { kind: 'assistant', key: 'a', text: 'Ready?', streaming: false }
  const store = new TranscriptStore({ items: [answer], running: false })
  const review = { type: 'review.summary', payload: { text: 'Memory updated' } }
  const hook = renderHook(() => ({ replies: usePredictions(store, 'chat').replies, tags: useFollowUps(store, 'chat', undefined, true) }), null)
  try {
    await settle()
    expect(hook.result().replies).toEqual(['Yes'])
    act(() => vi.advanceTimersByTime(40_000))
    act(() => store.set(applyEvent(store.get(), review)))
    act(() => store.set(applyEvent(store.get(), review)))
    expect(store.get().items.map(i => i.kind)).toEqual(['assistant', 'review', 'review'])
    expect(hook.result().replies).toEqual(['Yes'])
    expect(http).toHaveBeenCalledTimes(1)
    await act(async () => { await vi.advanceTimersByTimeAsync(20_000) })
    expect(rpc).toHaveBeenCalledWith('prompt.submit', { session_id: 'chat', display_kind: 'hidden', text: 'One more thing' })
    act(() => store.set(applyEvent(store.get(), review)))
    await settle()
    expect(hook.result().tags.size).toBe(0)
    act(() => store.set(applyEvent({ ...store.get(), items: [...store.get().items, { ...answer, key: 'b' }] }, review)))
    await settle()
    expect([...followedUpKeys(store.get().items, hook.result().tags)]).toEqual(['b'])
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000) })
    expect(rpc).toHaveBeenCalledTimes(1)
    expect(http).toHaveBeenCalledTimes(2)
  } finally {
    hook.unmount()
  }
})

it.each(['silent', 'no start', 'error', 'interrupted'])('does not tag an old or unrelated answer after a %s follow-up', async outcome => {
  vi.useFakeTimers()
  vi.spyOn(document, 'hasFocus').mockReturnValue(true)
  setFollowUpEnabled(true)
  http.mockResolvedValueOnce({ take_turn: true, nudge: 'More' })
  const answer: AssistantItem = { kind: 'assistant', key: 'a', text: 'Ready?', streaming: false }
  const store = new TranscriptStore({ items: [answer], running: false })
  const emit = (type: string, payload?: unknown) => act(() => store.set(applyEvent(store.get(), { type, payload })))
  const hook = renderHook(() => useFollowUps(store, 'chat', undefined, true), null)
  try {
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000) })
    expect(rpc).toHaveBeenCalledTimes(1)
    emit('review.summary', { text: 'Memory updated' })
    if (outcome !== 'no start') emit('message.start')
    if (outcome === 'interrupted') emit('message.interrupted')
    else emit('message.complete', outcome === 'error' ? { status: 'error' } : { text: '[SILENT]' })
    await settle()
    expect(hook.result().size).toBe(0)
    if (outcome === 'no start') {
      // Reopening history can give the same live answer a persisted key.
      const items = fromHistory([
        { role: 'assistant', row_id: 5, content: answer.text },
        { role: 'system', row_id: 6, content: '💾 Self-improvement review: Memory ➕ tea' }
      ])
      expect(items.map(i => i.kind)).toEqual(['assistant', 'review'])
      act(() => store.set({ items, running: false }))
      await settle()
      expect(hook.result().size).toBe(0)
    }
    act(() => store.set({ ...store.get(), items: [...store.get().items, { kind: 'user', key: 'u', text: 'Next' }] }))
    emit('message.start')
    emit('message.complete', { text: 'Next answer' })
    await settle()
    expect(hook.result().size).toBe(0)
  } finally {
    hook.unmount()
  }
})
