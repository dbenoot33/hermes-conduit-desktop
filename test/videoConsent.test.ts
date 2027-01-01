// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { fakeLiveCalls, MODES, sent, mic, hear, frame } from './liveCallScreens'
import { settle } from './hookHarness'
import { LocalLiveVideoSession, savingVideoSetting, watchVideoSetting } from '../src/renderer/src/state/localLiveVideo'
const host = vi.hoisted(() => ({ video: true, writes: 0, legacy: false }))
vi.mock('../src/renderer/src/gateway', () => ({
  gateway: {
    http: async (method: string, path: string, body: any) => {
      if (path.includes('/local-live/status'))
        return {
          available: true,
          video: host.video,
          ...(host.legacy
            ? { speech_server: { protocol: 'map.realtime', video: host.video, available: true, url: 'ws://localhost/realtime' } }
            : {}),
          front_model: { configured: true, available: true },
          omni: { vision: host.video }
        }
      if (method === 'PUT') {
        host.video = body.config.voice.local_live.front_model.vision
        host.writes++
      }
      return { voice: { local_live: { front_model: { vision: host.video } } } }
    },
    rpc: async () => ({})
  },
  keptGateway: () => ({ http: async () => ({}) }),
  dashboardHttp: () => async () => ({}),
  GatewayError: class extends Error {}
}))
vi.mock('../src/renderer/src/state/voiceSave', async (original) => ({
  ...(await original<object>()),
  saveCall: async () => undefined
}))
it('stops an active camera and refuses a late frame on saved Off', async () => {
  fakeLiveCalls()
  const videoGrant = { current: null as symbol | null }
  localStorage.setItem('conduit.localLiveAgent', '1')
  const load = async (name: string) => (await import(/* @vite-ignore */ `../src/renderer/src/components/${name}.tsx`))[name]
  const Call = await load('LocalLiveCall'),
    Settings = await load('LocalLiveAgentSettings')
  let emit = () => {}
  let stopped = false
  let starts = 0
  vi.spyOn(LocalLiveVideoSession.prototype, 'start').mockImplementation(async function (this: any) {
    starts++
    stopped = false
    this.onState(true, 'camera', null)
    emit = () => this.onFrame('QUJD', 'camera')
    return true
  })
  vi.spyOn(LocalLiveVideoSession.prototype, 'stop').mockImplementation(function (this: any) {
    stopped = true
    this.onState(false, 'camera', null)
  })
  vi.spyOn(LocalLiveVideoSession.prototype, 'active', 'get').mockImplementation(() => starts > 0 && !stopped)
  const div = document.createElement('div')
  document.body.append(div)
  const root = createRoot(div)
  const draw = (pictureNote?: object) =>
    act(() =>
      root.render(
        createElement(
          'div',
          {},
          createElement(Call, {
            chatId: 'c1',
            liveId: 's',
            items: [],
            onSay: () => {},
            running: false,
            turnsDone: 0,
            lastReply: '',
            onEnd: () => {},
            requests: [],
            videoGrant,
            pictureNote
          }),
          createElement(Settings, {
            front: { available: true, reasoningEffort: null },
            omniDirect: true,
            omni: { vision: host.video, audioInput: false },
            ownModel: null,
            onSaved: () => {}
          })
        )
      )
    )
  const flush = async () => {
    for (let i = 0; i < 8; i++) await settle()
  }
  try {
    draw()
    await flush()
    await MODES.find((x) => x.component === 'LocalLiveCall')!.up()
    const click = (el: any) => act(() => el.click())
    click(div.querySelector('[aria-label="Start live video"]'))
    click([...div.querySelectorAll('button')].find((el) => el.textContent === 'Share camera'))
    await flush()
    emit()
    expect(sent.join('')).toContain('conduit.video.frame')
    const originalGrant = videoGrant.current
    sent.length = 0
    click([...div.querySelectorAll('label')].find((el) => el.textContent?.includes('See live video'))!.querySelector('input'))
    click(div.querySelector('.local-live-buttons .primary'))
    await flush()
    expect(host.writes).toBe(1)
    expect(host.video).toBe(false)
    emit()
    draw({ id: 'still', change: 'shown', kind: 'photo', frame: 'REVG' })
    await flush()

    expect(mic.stopped).toBe(0)
    expect(stopped).toBe(true)
    expect(div.querySelector('[role="alert"]')?.textContent).toContain('Live video stopped')
    expect.soft(sent.join('')).not.toContain('conduit.video.frame')
    expect(div.querySelector('[aria-label="Start live video"]')).toBeNull()
    expect(sent.some((text) => JSON.parse(text).revoked === true)).toBe(true)
    click([...div.querySelectorAll('label')].find((el) => el.textContent?.includes('See live video'))!.querySelector('input'))
    click(div.querySelector('.local-live-buttons .primary'))
    await flush()
    expect(host.video).toBe(true)
    draw({ id: 'delayed', change: 'shown', kind: 'photo', frame: 'REVG', videoGrant: originalGrant })
    await flush()
    expect(starts).toBe(1)
    emit()
    expect.soft(sent.join('')).not.toContain('conduit.video.frame')
    click(div.querySelector('[aria-label="Start live video"]'))
    click([...div.querySelectorAll('button')].find((el) => el.textContent === 'Share camera'))
    await flush()
    emit()
    expect(starts).toBe(2)
    expect(sent.join('')).toContain('conduit.video.frame')
    sent.length = 0
    stopped = false
    const focused = div.querySelector<HTMLButtonElement>('[aria-label="Live video options"]')!
    focused.focus()
    expect(document.activeElement).toBe(focused)
    host.video = false
    host.legacy = true
    await act(async () => {
      await savingVideoSetting('default', async () => {})
    })
    expect.soft(document.activeElement === div.querySelector('[aria-label="Mute microphone"]')).toBe(true)
    sent.length = 0
    await hear({ type: 'close', id: 'live-1', code: 1006, reason: '' })
    await flush()
    expect(stopped).toBe(true)
    await hear({ type: 'open', id: 'live-2' })
    await hear(frame({ type: 'session.updated' }, 'live-2'))
    const marker = sent.map((s) => JSON.parse(s)).find((f) => f.type === 'response.create').response.input[0].content[0].text
    await hear(frame({ type: 'conduit.turn', turn_id: 'check', text: marker }, 'live-2'))
    await hear(frame({ type: 'response.done' }, 'live-2'))
    emit()
    await flush()
    expect(div.querySelector('[aria-label="Start live video"]')).toBeNull()
    expect(sent.join('')).not.toContain('conduit.video.')
    host.video = true
    await act(async () => {
      await savingVideoSetting('default', async () => {})
    })
    await flush()
    expect(div.querySelector('[aria-label="Start live video"]') === null).toBe(true)
    expect(mic.stopped).toBe(0)
  } finally {
    act(() => root.unmount())
    div.remove()
    vi.restoreAllMocks()
  }
})

it('ignores an old host answer during a save and observes remote Off without touching another profile', async () => {
  vi.useFakeTimers()
  let resolve!: (value: boolean) => void
  let enabled = false
  const read = vi
    .fn(async () => enabled)
    .mockImplementationOnce(
      () =>
        new Promise<boolean>((done) => {
          resolve = done
        })
    )
  const states: boolean[] = []
  const stop = watchVideoSetting('work', read, (value) => states.push(value))
  try {
    await savingVideoSetting('other', async () => {})
    expect(states).toEqual([])
    await savingVideoSetting('work', async () => {
      resolve(true)
      await Promise.resolve()
      expect(states).toEqual([false])
      enabled = true
    })
    await vi.advanceTimersByTimeAsync(0)
    expect(states).toEqual([false, true])
    enabled = false
    await vi.advanceTimersByTimeAsync(1000)
    expect(states).toEqual([false, true, false])
    stop()
    await vi.advanceTimersByTimeAsync(6000)
    expect(read).toHaveBeenCalledTimes(3)
  } finally {
    stop()
    vi.useRealTimers()
  }
})
