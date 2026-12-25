import { describe, expect, it, vi } from 'vitest'
import { createTalkCapture } from '../src/renderer/src/state/talkCapture'
import { canRunTalkPreview } from '../src/renderer/src/state/talkPreview'

const clip = { blob: new Blob(['test']), mime: 'audio/webm', duration: 1 }
function setup() {
  const deps = {
    start: vi.fn<() => Promise<boolean>>().mockResolvedValue(true),
    stop: vi.fn().mockResolvedValue(clip),
    cancel: vi.fn(),
    transcribe: vi.fn<(input: typeof clip, signal: AbortSignal) => Promise<string>>().mockResolvedValue(' scroll down '),
    onPhase: vi.fn(),
    onWords: vi.fn(),
    onError: vi.fn()
  }
  return { deps, capture: createTalkCapture(deps) }
}
describe('Talk command capture', () => {
  it('records only for the hold and delivers transcript as a draft after release', async () => {
    const { capture, deps } = setup()
    await capture.press()
    expect(deps.stop).not.toHaveBeenCalled()
    const release = capture.release()
    capture.cancelHold()
    await release
    expect(deps.transcribe).toHaveBeenCalledTimes(1)
    expect(deps.onWords).toHaveBeenCalledWith('scroll down')
    expect(deps.onPhase.mock.calls.flat()).toEqual(['opening', 'listening', 'transcribing', 'idle'])
  })

  it('cancels a hold released before microphone permission returns', async () => {
    const { capture, deps } = setup()
    let open!: (allow: boolean) => void
    deps.start.mockReturnValue(new Promise(resolve => { open = resolve }))
    const press = capture.press()
    await capture.release()
    open(true)
    await press
    expect(deps.cancel).toHaveBeenCalledOnce()
    expect(deps.transcribe).not.toHaveBeenCalled()
    expect(deps.onPhase).toHaveBeenLastCalledWith('idle')
  })

  it('ignores a late transcript after cancellation', async () => {
    const { capture, deps } = setup()
    let resolveTranscript!: (words: string) => void
    deps.transcribe.mockReturnValue(new Promise(resolve => { resolveTranscript = resolve }))
    await capture.press()
    const release = capture.release()
    await Promise.resolve()
    capture.cancel()
    expect(deps.transcribe.mock.calls[0]?.[1].aborted).toBe(true)
    resolveTranscript('scroll down')
    await release
    expect(deps.onWords).not.toHaveBeenCalled()
  })

  it('ends a stuck hold without transcribing it', async () => {
    vi.useFakeTimers()
    try {
      const { capture, deps } = setup()
      await capture.press()
      await vi.advanceTimersByTimeAsync(20_000)
      expect(deps.cancel).toHaveBeenCalledOnce()
      expect(deps.transcribe).not.toHaveBeenCalled()
    } finally { vi.useRealTimers() }
  })

  it('allows a successful safe preview, not destructive, pointer, model, or failed plans', () => {
    const preview = { route: 'instant', mode: 'dry-run', ok: true, steps: [{ verdict: 'allow', action: { action: 'scroll' } }] }
    expect(canRunTalkPreview(preview)).toBe(true)
    expect(canRunTalkPreview({ ...preview, route: 'hermes' })).toBe(false)
    expect(canRunTalkPreview({ ...preview, ok: false })).toBe(false)
    expect(canRunTalkPreview({ ...preview, steps: [{ verdict: 'confirm', action: { action: 'press_key' } }] })).toBe(true)
    expect(canRunTalkPreview({ ...preview, steps: [{ verdict: 'deny', action: { action: 'press_key' } }] })).toBe(false)
    expect(canRunTalkPreview({ ...preview, steps: [{ verdict: 'allow', action: { action: 'click' } }] })).toBe(false)
    expect(canRunTalkPreview({ ...preview, steps: [] })).toBe(false)
  })
})
