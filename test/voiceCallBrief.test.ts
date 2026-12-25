// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { beforeAll, describe, expect, it, vi } from 'vitest'

const spoken: string[] = []
vi.mock('../src/renderer/src/state/speechOutput', () => ({ speechOutput: () => 'computer' }))
vi.mock('../src/renderer/src/state/speechServerSpeech', () => ({
  speakHere: (words: string) => {
    spoken.push(words)
    return { stop: () => undefined, done: new Promise(() => undefined) }
  }
}))
vi.mock('../src/renderer/src/state/useRecorder', () => ({
  useRecorder: () => ({ start: async () => false, stop: async () => null, cancel: () => undefined, level: 0 })
}))

import { spokenBrief } from '../src/renderer/src/state/callBrief'

let VoiceCall: (props: Record<string, unknown>) => null
beforeAll(async () => {
  const component = '../src/renderer/src/components/VoiceCall.tsx'
  ;({ VoiceCall } = (await import(/* @vite-ignore */ component)) as { VoiceCall: typeof VoiceCall })
})

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const brief = { kind: 'done', title: 'Nightly backup', reason: 'The nightly backup finished', name: 'Furina' }
const props = (over: Record<string, unknown>) => ({
  onSay: () => undefined,
  running: false,
  turnsDone: 0,
  lastReply: null,
  onStop: () => undefined,
  onEnd: () => undefined,
  brief,
  ...over
})

describe('Classic says why Hermes called (desktop issue 2040)', () => {
  it('opens with the reason', () => {
    spoken.length = 0
    const root = createRoot(document.createElement('div'))
    act(() => root.render(createElement(VoiceCall, props({}))))
    expect(spoken).toEqual([spokenBrief(brief)])
    act(() => root.unmount())
  })

  it('says it before the reply that was running as the call opened', () => {
    spoken.length = 0
    const root = createRoot(document.createElement('div'))
    act(() => root.render(createElement(VoiceCall, props({ running: true }))))
    expect(spoken).toEqual([])
    act(() => root.render(createElement(VoiceCall, props({ running: false, turnsDone: 1, lastReply: 'Two warnings, both minor.' }))))
    expect(spoken).toEqual([`${spokenBrief(brief)}\n\nTwo warnings, both minor.`])
    act(() => root.unmount())
  })
})
