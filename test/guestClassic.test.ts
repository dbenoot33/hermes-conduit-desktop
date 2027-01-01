// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { settle } from './hookHarness'
import type { GuestTurnRow } from '../src/shared/guestTypes'

async function mount(local = true, start = true, wakeOver: Record<string, unknown> = {}) {
  const path = '../src/renderer/src/components/guest/GuestClassicBar.tsx'
  const { GuestClassicBar } = await import(/* @vite-ignore */ path)
  const marker = 'b'.repeat(64)
  const grant = vi.fn(async () => ({ ok: true, value: marker }))
  const stop = vi.fn(async () => {})
  const close = vi.fn()
  const mic = vi.fn()
  const speak = vi.fn()
  const cancel = vi.fn()
  const download = vi.fn(async () => 'installed')
  const cancelDownload = vi.fn()
  const modelCopy = vi.fn(async () => 'installed' as string | null)
  const models = vi.fn(async () => ({ choices: [{ lang: 'en', label: 'English' }] }))
  const send = vi.fn(async (): Promise<string> => 'my-turn')
  let heard!: (e: { id: string; ready?: boolean; text?: string }) => void
  vi.stubGlobal('conduit', { guest: { classicGrant: grant }, wake: {
    guestListen: mic, modelCopy, models, download, cancelDownload,
    onGuestHeard: (listener: typeof heard) => { heard = listener; return () => undefined },
    ...wakeOver
  } })
  vi.stubGlobal('speechSynthesis', { getVoices: () => [{ localService: local, lang: 'en-US' }], speak, cancel })
  vi.stubGlobal('SpeechSynthesisUtterance', class { constructor(public text: string) {} })
  const host = document.createElement('div')
  const root = createRoot(host)
  const render = async (turn = 'other', kind = 'done', text = 'unrelated', code = '') => {
    const row = { snapshot: { turn, state: { kind, code }, text } } as GuestTurnRow
    await act(async () => root.render(createElement(GuestClassicBar, {
      owner: 'one', bot: 'bot', turns: new Map([[turn, row]]), send, stop, close
    })))
    await settle()
  }
  await render()
  const click = async (label: string) => {
    const button = Array.from(host.querySelectorAll('button')).find(b => b.textContent === label)!
    await act(async () => button.click())
    await settle()
  }
  if (start) await click('Call')
  const id = mic.mock.calls[0]?.[0]
  return { grant, marker, send, mic, speak, cancel, download, cancelDownload, modelCopy, models, close,
    click, render, id, stop, host,
    hear: async (text?: string) => { await act(async () => heard({ id, text, ready: !text })); await settle() },
    unmount: () => act(() => root.unmount()) }
}

afterEach(() => vi.unstubAllGlobals())

describe('guest Classic', () => {
  it('mutes, submits only final words and speaks only the bound final reply', async () => {
    const f = await mount()
    try {
      await f.hear()
      await f.click('Mute microphone')
      await f.hear('ignored')
      expect(f.send).not.toHaveBeenCalled()
      await f.click('Unmute microphone')
      await f.hear()
      await f.hear('Dinner?')
      expect(f.send).toHaveBeenCalledExactlyOnceWith('Dinner?', f.marker)
      await f.render('my-turn', 'arriving', 'fragment')
      expect(f.speak).not.toHaveBeenCalled()
      await f.render('my-turn', 'done', '**[Yes](https://example.com)**')
      expect(f.speak).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ text: 'Yes', voice: expect.objectContaining({ localService: true }) }))
      await f.click('End call')
      expect(f.cancel).toHaveBeenCalledTimes(1)
      expect(f.mic).toHaveBeenLastCalledWith(f.id, 'end')
    } finally { await f.unmount() }
  })

  it('hangs up when asked to, and sends the bot nothing', async () => {
    for (const [words, ends] of [['hang up', true], ['please end the call', true], ['hang up the laundry', false], ["don't hang up", false]] as const) {
      const f = await mount()
      try {
        await f.hear()
        await f.hear(words)
        expect(f.close).toHaveBeenCalledTimes(ends ? 1 : 0)
        expect(f.send).toHaveBeenCalledTimes(ends ? 0 : 1)
        if (ends) expect(f.mic).toHaveBeenLastCalledWith(f.id, 'end')
      } finally { await f.unmount() }
    }
  })

  it('returns to listening after the host confirms Stop', async () => {
    const f = await mount()
    try {
      await f.hear()
      await f.hear('Dinner?')
      await f.render('my-turn', 'arriving', 'fragment')
      await f.click('Stop')
      expect(f.stop).toHaveBeenCalledOnce()
      await f.render('my-turn', 'failed', 'fragment', 'stopped')
      expect(f.mic.mock.calls.map(c => c[1])).toEqual(['listen', 'listen'])
      expect(f.speak).not.toHaveBeenCalled()
    } finally { await f.unmount() }
  })

  it('points to the chat when the host refused the turn or its reply failed, and to the setup otherwise', async () => {
    for (const how of ['refused', 'failed', 'grant'] as const) {
      const f = await mount()
      try {
        await f.hear()
        if (how === 'refused') f.send.mockResolvedValueOnce(undefined as never)
        await f.hear('Dinner?')
        if (how === 'grant') f.grant.mockResolvedValue({ ok: false } as never)
        if (how !== 'refused') await f.render('my-turn', how === 'failed' ? 'failed' : 'done', 'text', 'busy')
        expect(f.host.textContent).toContain(how === 'grant' ? 'Check agent access' : 'The reason is in the chat')
        expect(f.speak).not.toHaveBeenCalled()
      } finally { await f.unmount() }
    }
  })

  it('keeps an unstarted confirmation available when hidden', async () => {
    const f = await mount(true, false)
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
    try {
      await act(async () => { document.dispatchEvent(new Event('visibilitychange')) })
      expect(f.mic).not.toHaveBeenCalled()
      expect(f.host.textContent).toContain('Classic call')
    } finally { hidden.mockRestore(); await f.unmount() }
  })

  it('discards a completed reply if the grant changed while waiting', async () => {
    const f = await mount()
    try {
      await f.hear()
      await f.hear('Dinner?')
      f.grant.mockResolvedValue({ ok: true, value: 'c'.repeat(64) })
      await f.render('my-turn', 'done', 'Do not read')
      expect(f.speak).not.toHaveBeenCalled()
      expect(f.mic).toHaveBeenLastCalledWith(f.id, 'end')
    } finally { await f.unmount() }
  })

  it('never opens the mic or submits text with only a cloud voice', async () => {
    const f = await mount(false)
    try {
      expect(f.mic.mock.calls.some(c => c[1] === 'listen')).toBe(false)
      expect(f.send).not.toHaveBeenCalled()
    } finally { await f.unmount() }
  })

  it('downloads a missing speech model, then starts listening', async () => {
    const modelCopy = vi.fn(async (): Promise<string | null> => 'installed')
    modelCopy.mockResolvedValueOnce(null)
    const f = await mount(true, true, { modelCopy })
    try {
      expect(f.download).not.toHaveBeenCalled()
      expect(f.host.textContent).toContain('Download the speech model')
      await f.click('Download')
      expect(f.download).toHaveBeenCalledExactlyOnceWith('en', expect.any(String))
      expect(f.mic).toHaveBeenCalledExactlyOnceWith(expect.any(String), 'listen')
    } finally { await f.unmount() }
  })

  it('a busy speech model download retries the download directly', async () => {
    const modelCopy = vi.fn(async (): Promise<string | null> => 'installed')
    modelCopy.mockResolvedValueOnce(null)
    const download = vi.fn().mockResolvedValueOnce('busy').mockResolvedValueOnce('installed')
    const f = await mount(true, true, { modelCopy, download })
    try {
      await f.click('Download')
      expect(f.host.textContent).toContain('Speech model busy. Try again shortly.')
      expect(f.host.textContent).not.toContain('Download the speech model')
      await f.click('Retry')
      expect(download).toHaveBeenCalledTimes(2)
      expect(f.mic).toHaveBeenCalledExactlyOnceWith(expect.any(String), 'listen')
    } finally { await f.unmount() }
  })

  it('a failed speech model download stops the call', async () => {
    const modelCopy = vi.fn(async (): Promise<string | null> => 'installed')
    modelCopy.mockResolvedValueOnce(null)
    const download = vi.fn(async () => 'failed')
    const f = await mount(true, true, { modelCopy, download })
    try {
      await f.click('Download')
      expect(download).toHaveBeenCalledExactlyOnceWith('en', expect.any(String))
      expect(f.host.textContent).toContain('Call stopped.')
      expect(f.mic).toHaveBeenLastCalledWith(expect.any(String), 'end')
    } finally { await f.unmount() }
  })

  it('Cancel during the model download cancels it before closing', async () => {
    const modelCopy = vi.fn(async (): Promise<string | null> => 'installed')
    modelCopy.mockResolvedValueOnce(null)
    let finish!: (value: 'installed') => void
    const download = vi.fn((_lang: string, _callId: string) => new Promise<'installed'>(resolve => { finish = resolve }))
    const f = await mount(true, true, { modelCopy, download })
    try {
      await f.click('Download')
      expect(download).toHaveBeenCalledExactlyOnceWith('en', expect.any(String))
      expect(f.host.textContent).toContain('Downloading speech model…')
      await f.click('Cancel')
      expect(f.cancelDownload).toHaveBeenCalledExactlyOnceWith(download.mock.calls[0]?.at(1))
      expect(f.close).toHaveBeenCalledTimes(1)
      expect(f.mic).toHaveBeenLastCalledWith(expect.any(String), 'end')
      await act(async () => finish('installed'))
      await settle()
      expect(f.mic.mock.calls.map(c => c[1])).toEqual(['end'])
    } finally { await f.unmount() }
  })

  it('unmounting during the model download cancels it', async () => {
    const modelCopy = vi.fn(async (): Promise<string | null> => 'installed')
    modelCopy.mockResolvedValueOnce(null)
    let finish!: (value: 'installed') => void
    const download = vi.fn((_lang: string, _callId: string) => new Promise<'installed'>(resolve => { finish = resolve }))
    const f = await mount(true, true, { modelCopy, download })
    await f.click('Download')
    expect(f.host.textContent).toContain('Downloading speech model…')
    await f.unmount()
    expect(f.cancelDownload).toHaveBeenCalledExactlyOnceWith(download.mock.calls[0]?.at(1))
    expect(f.mic).toHaveBeenLastCalledWith(expect.any(String), 'end')
    await act(async () => finish('installed'))
    await settle()
    expect(f.mic.mock.calls.map(c => c[1])).toEqual(['end'])
  })

  it('unmounting without a model download does not cancel one', async () => {
    const f = await mount(true, true)
    await f.unmount()
    expect(f.cancelDownload).not.toHaveBeenCalled()
  })
})
