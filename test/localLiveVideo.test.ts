// @vitest-environment happy-dom
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { accessibilityViolations } from './axe'
import { speechServerPresets, speechServerStatus, speechServerTest, withSpeechServer } from '../src/renderer/src/state/speechServer'
import {
  FREEZE_SNAPSHOT_PROMPT,
  photoSent,
  REQUEST_PHOTO,
  REQUEST_PHOTO_TOOL,
  agentNote,
  formatAskThreadStatus,
  localStatus,
  outOfBandChatNote,
  videoDataFrame,
  videoStateFrame,
  withLocalLiveOmni
} from '../src/renderer/src/state/localLive'
import { LocalLiveVideoSession, base64ByteLength, scaledDimensions } from '../src/renderer/src/state/localLiveVideo'
import { VoiceJobs, listResult, progressStepLabel } from '../src/renderer/src/state/voiceJobs'

describe('MiniCPM Local Live settings, video capture and background sync', () => {
  it('parses MiniCPM map.realtime preset, status and explicit merge-safe config writes', () => {
    const presets = speechServerPresets({
      presets: [
        {
          id: 'minicpm-o-realtime',
          name: 'MiniCPM-o 5.5 Realtime',
          url_hint: 'ws://192.168.1.20:8000/v1/realtime',
          model: 'minicpm-o5-5-realtime',
          needs_key: false,
          drive_turns: false,
          own_model: true,
          protocol: 'map.realtime',
          video: true
        }
      ]
    })
    expect(presets).toHaveLength(1)
    expect(presets[0]).toMatchObject({
      id: 'minicpm-o-realtime',
      ownModel: true,
      protocol: 'map.realtime',
      video: true
    })

    const server = speechServerStatus({
      configured: true,
      available: true,
      url: 'ws://192.168.1.20:8000/v1/realtime',
      own_model: true,
      protocol: 'map.realtime',
      video: true,
      model: 'minicpm-o5-5-realtime'
    })
    expect(server.protocol).toBe('map.realtime')
    expect(server.video).toBe(true)

    const probe = speechServerTest({
      connected: true,
      latency_ms: 14,
      abilities: { model: 'minicpm-o5-5-realtime', answers_alone: true, protocol: 'map.realtime', video: true }
    })
    expect(probe.protocol).toBe('map.realtime')
    expect(probe.video).toBe(true)

    const updatedSpeech = withSpeechServer({}, { ownModel: true, protocol: 'map.realtime', video: true })
    expect(updatedSpeech).toEqual({
      voice: { speech_server: { own_model: true, protocol: 'map.realtime', video: true } }
    })

    // Clearing omni options writes explicit false and "" for Hermes PUT merge safety (issue 3153).
    const clearedOmni = withLocalLiveOmni(
      { voice: { local_live: { front_model: { audio_input: true, vision: true, speech_url: 'http://10.0.0.2:8011/v1' } } } },
      { audioInput: false, vision: false, speechUrl: '   ' }
    )
    expect(clearedOmni).toEqual({
      voice: { local_live: { front_model: { audio_input: false, vision: false, speech_url: '' } } }
    })
  })

  it('parses omni_direct and video from /local-live/status and formats conduit.video.* frames', () => {
    const status = localStatus(
      {
        available: true,
        omni_direct: true,
        video: true,
        omni: {
          audio_input: true,
          vision: true,
          speech_url: 'http://192.168.1.20:8011/v1',
          speech_model: 'minicpm-o-5.5-speech',
          speech_voice: 'default',
          speech_available: true
        },
        front_model: { configured: true, available: true, base_url: 'http://192.168.1.20:8010/v1', model: 'minicpm-o-5.5' }
      },
      'https://hermes.local'
    )
    expect(status.omniDirect).toBe(true)
    expect(status.video).toBe(true)
    expect(status.omni?.audioInput).toBe(true)
    expect(status.omni?.vision).toBe(true)

    expect(videoStateFrame(true, 'screen')).toEqual({ type: 'conduit.video.state', active: true, source: 'screen' })
    expect(videoDataFrame('AAAA', 'photo', true)).toEqual({
      type: 'conduit.video.frame',
      data: 'AAAA',
      mime_type: 'image/jpeg',
      pinned: true,
      source: 'photo'
    })
    expect(agentNote('hello')).toEqual({ type: 'conduit.agent.note', text: 'hello' })
  })

  it('streams 1 fps frames in LocalLiveVideoSession and stops when the media track ends', async () => {
    expect(scaledDimensions(2560, 1440, 1280)).toEqual({ width: 1280, height: 720 })
    expect(base64ByteLength('QUJDRA==')).toBe(4)

    let endedListener: (() => void) | null = null
    let stopped = false
    const fakeTrack = {
      stop: () => {
        stopped = true
      },
      addEventListener: (name: string, fn: () => void) => {
        if (name === 'ended') endedListener = fn
      }
    } as unknown as MediaStreamTrack
    const fakeStream = {
      getTracks: () => [fakeTrack],
      getVideoTracks: () => [fakeTrack]
    } as unknown as MediaStream

    const states: Array<[boolean, string]> = []
    const frames: Array<[string, string]> = []
    const session = new LocalLiveVideoSession(
      (active, source) => states.push([active, source]),
      (jpeg, source) => frames.push([jpeg, source]),
      undefined,
      {
        getScreenStream: async () => fakeStream,
        encodeElement: () => 'ZmFrZWpwZWc=',
        intervalMs: 25
      }
    )

    const started = await session.start('screen')
    expect(started).toBe(true)
    expect(session.active).toBe(true)
    expect(frames.length).toBeGreaterThanOrEqual(1)
    expect(frames[0]).toEqual(['ZmFrZWpwZWc=', 'screen'])

    // OS "Stop sharing" fires track ended -> session stops cleanly and emits active=false.
    expect(endedListener).not.toBeNull()
    endedListener!()
    expect(session.active).toBe(false)
    expect(stopped).toBe(true)
    expect(states).toEqual([
      [true, 'screen'],
      [false, 'screen']
    ])

    // Stopping while videoElement.play() is pending must never emit active=true or leak an interval timer.
    let resolvePlay: (() => void) | null = null
    const originalCreateElement = document.createElement.bind(document)
    const createSpy = vi.spyOn(document, 'createElement').mockImplementation(((tagName: string) => {
      const el = originalCreateElement(tagName)
      if (tagName === 'video') {
        ;(el as HTMLVideoElement).play = () =>
          new Promise<void>(resolve => {
            resolvePlay = resolve
          })
      }
      return el
    }) as typeof document.createElement)
    try {
      const raceStates: Array<[boolean, string]> = []
      const raceFrames: Array<[string, string]> = []
      const raceSession = new LocalLiveVideoSession(
        (active, source) => raceStates.push([active, source]),
        (jpeg, source) => raceFrames.push([jpeg, source]),
        undefined,
        {
          getCameraStream: async () => fakeStream,
          encodeElement: () => 'ZmFrZWpwZWc=',
          intervalMs: 15
        }
      )
      const pendingStart = raceSession.start('camera')
      await Promise.resolve()
      raceSession.stop()
      ;(resolvePlay as (() => void) | null)?.()
      expect(await pendingStart).toBe(false)
      await new Promise(resolve => setTimeout(resolve, 35))
      expect(raceStates.filter(([active]) => active)).toEqual([])
      expect(raceFrames).toEqual([])
    } finally {
      createSpy.mockRestore()
    }

    // Errors from media acquisition report via onError and return false.
    const errors: unknown[] = []
    const errSession = new LocalLiveVideoSession(
      () => undefined,
      () => undefined,
      err => errors.push(err),
      {
        getCameraStream: async () => {
          throw new DOMException('Denied', 'NotAllowedError')
        }
      }
    )
    expect(await errSession.start('camera')).toBe(false)
    expect(errors).toHaveLength(1)
  })

  it('does not tell a denied command when settlement beats the receipt or a wrapper ends without an id', async () => {
    vi.useFakeTimers()
    const listeners: Array<(ev: { type: string; session_id?: string; payload?: unknown }) => void> = []
    const progressNotes: string[] = []
    const jobs = new VoiceJobs(
      'default',
      () => undefined,
      () => true,
      vi.fn(async (method: string) => (method === 'session.create' ? { session_id: 'sid-1', stored_session_id: 'sid-1' } : { admission_id: 'adm-1' })),
      handler => {
        listeners.push(handler)
        return () => undefined
      },
      vi.fn(async () => 'redirected' as const),
      async () => true,
      async () => undefined,
      { report: async () => null, discard: () => undefined },
      note => progressNotes.push(note)
    )

    await jobs.start('Inspect logs')
    const emit = (type: string, payload: Record<string, unknown>) => listeners[0]!({ type, session_id: 'sid-1', payload })
    try {
      emit('tool.start', { name: 'terminal', tool_id: 'a' })
      emit('approval.request', { prompt_id: 'p' })
      vi.advanceTimersByTime(13_000)
      emit('conduit.approval.denial', { id: 'p', state: 'sending' })
      emit('approval.settled', { prompt_id: 'p' })
      vi.advanceTimersByTime(3_000)
      emit('conduit.approval.denial', { id: 'p', state: 'sent' })
      vi.advanceTimersByTime(3_000)
      expect(progressNotes).toEqual([])
      emit('tool.complete', { name: 'terminal', tool_id: 'a' })
      emit('tool.start', { name: 'web_search', tool_id: 'b' })
      expect(progressNotes).toHaveLength(1)
      emit('tool.start', { name: 'terminal', tool_id: 'c' })
      emit('tool.complete', { name: 'tool_call' })
      vi.advanceTimersByTime(21_000)
      expect(progressNotes).toHaveLength(1)
      emit('tool.start', { name: 'terminal', tool_id: 'd' })
      const started = { type: 'tool.start', session_id: 'sid-1', payload: { name: 'read_file', tool_id: 'e' }, seq: 8 }
      listeners[0]!(started)
      const replay = { ...started, payload: { name: 'terminal', tool_id: 'd' }, seq: 7, replayed: true }
      listeners[0]!(replay)
      expect(jobs.jobs[0]!.step).toBe('inspecting files')
      emit('approval.request', { prompt_id: 'q' })
      emit('conduit.approval.denial', { id: 'q', state: 'sending' })
      emit('conduit.approval.denial', { id: 'q', state: 'sent' })
      emit('tool.complete', { name: 'terminal', tool_id: 'd' })
      vi.advanceTimersByTime(21_000)
      expect(progressNotes.at(-1)).toContain('inspecting files')
    } finally {
      jobs.dispose()
      vi.useRealTimers()
    }
  })

  it.each(['approval', 'clarify'])('restores one held step after %s settlement, not a stale or finished step', async kind => {
    vi.useFakeTimers()
    let requests!: (list: { id: string; sessionId: string; method: string }[]) => void
    vi.stubGlobal('conduit', { onRequests: (take: typeof requests) => { requests = take } })
    const listeners: Array<(ev: { type: string; session_id?: string; payload?: unknown }) => void> = []
    const progressNotes: string[] = []
    const jobs = new VoiceJobs(
      'default',
      () => undefined,
      () => true,
      vi.fn(async (method: string) => (method === 'session.create' ? { session_id: 'sid-1', stored_session_id: 'sid-1' } : { admission_id: 'adm-1' })),
      handler => {
        listeners.push(handler)
        return () => undefined
      },
      vi.fn(async () => 'redirected' as const),
      async () => true,
      async () => undefined,
      { report: async () => null, discard: () => undefined },
      note => progressNotes.push(note)
    )

    await jobs.start('Inspect logs')
    const emit = (type: string, payload: Record<string, unknown>) => listeners[0]!({ type, session_id: 'sid-1', payload })
    try {
      emit('tool.start', { name: 'terminal', tool_id: 'a' })
      emit(`${kind}.request`, { prompt_id: 'p', execution_generation: 1 })
      vi.advanceTimersByTime(13_000)
      emit(`${kind}.settled`, { prompt_id: 'old', execution_generation: 1 })
      emit('tool.complete', { name: 'read_file' })
      vi.advanceTimersByTime(1_000)
      expect(progressNotes).toEqual([])
      emit(`${kind}.settled`, { prompt_id: 'p', execution_generation: 1 })
      vi.advanceTimersByTime(1_000)
      expect(progressNotes).toHaveLength(1)
      expect(progressNotes[0]).toContain('running terminal commands')
      emit(`${kind}.request`, { prompt_id: 'p', execution_generation: 1 })
      emit('tool.start', { name: 'web_search', tool_id: 'b' })
      vi.advanceTimersByTime(21_000)
      expect(progressNotes).toHaveLength(2)
      expect(progressNotes[1]).toContain('searching and browsing')
      emit('tool.start', { name: 'read_file', tool_id: 'c' })
      emit(`${kind}.request`, { prompt_id: 'q' })
      vi.advanceTimersByTime(21_000)
      emit('tool.complete', { name: 'read_file' })
      emit(`${kind}.settled`, { prompt_id: 'q' })
      vi.advanceTimersByTime(1_000)
      expect(progressNotes).toHaveLength(2)
      emit('tool.start', { name: 'terminal', tool_id: 'd' })
      expect(progressNotes).toHaveLength(3)
      emit('tool.start', { name: 'read_file', tool_id: 'e' })
      requests([{ id: 'legacy', sessionId: 'sid-1', method: kind }])
      vi.advanceTimersByTime(21_000)
      expect(progressNotes).toHaveLength(3)
      requests([])
      vi.advanceTimersByTime(1_000)
      expect(progressNotes).toHaveLength(4)
      emit('tool.start', { name: 'terminal', tool_id: 'f' })
      jobs.dispose()
      vi.advanceTimersByTime(21_000)
      expect(progressNotes).toHaveLength(4)
    } finally {
      jobs.dispose()
      vi.unstubAllGlobals()
      vi.useRealTimers()
    }
  })

  it('enriches list_jobs with live step and elapsed time and emits rate-limited quiet progress notes', async () => {
    expect(progressStepLabel('terminal')).toBe('running terminal commands')
    expect(progressStepLabel('read_file')).toBe('inspecting files')

    const listed = listResult(
      [{ id: 'job-1', title: 'Check cluster', status: 'running', step: 'running terminal commands', sentAt: 10_000 }],
      25_000
    )
    expect(listed.job_1).toContain('step=running terminal commands')
    expect(listed.job_1).toContain('elapsed=15s')

    const listeners: Array<(ev: { type: string; session_id?: string; payload?: unknown }) => void> = []
    const progressNotes: string[] = []
    const jobs = new VoiceJobs(
      'default',
      () => undefined,
      () => true,
      vi.fn(async (method: string) => (method === 'session.create' ? { session_id: 'sid-1', stored_session_id: 'sid-1' } : { admission_id: 'adm-1' })),
      handler => {
        listeners.push(handler)
        return () => undefined
      },
      vi.fn(async () => 'redirected' as const),
      async () => true,
      async () => undefined,
      { report: async () => null, discard: () => undefined },
      note => progressNotes.push(note)
    )

    await jobs.start('Inspect logs')
    const baseNow = 1_000_000
    const nowSpy = vi.spyOn(Date, 'now')
    try {
      jobs.jobs[0]!.sentAt = baseNow
      // Early (< 12s) terminal step updates the step without sending a progress note.
      nowSpy.mockReturnValue(baseNow + 3_000)
      listeners[0]?.({ type: 'tool.start', session_id: 'sid-1', payload: { tool_name: 'terminal' } })
      expect(jobs.jobs[0]!.step).toBe('running terminal commands')
      expect(progressNotes).toHaveLength(0)

      // Steady work in the same category crossing 12s emits the first progress note!
      nowSpy.mockReturnValue(baseNow + 12_500)
      listeners[0]?.({ type: 'tool.start', session_id: 'sid-1', payload: { tool_name: 'terminal' } })
      expect(progressNotes).toHaveLength(1)
      expect(progressNotes[0]).toContain('Background progress only')
      expect(progressNotes[0]).toContain('running terminal commands')

      // Within the 20s cooldown (+13s after first note), even a different tool category stays quiet.
      nowSpy.mockReturnValue(baseNow + 25_500)
      listeners[0]?.({ type: 'tool.start', session_id: 'sid-1', payload: { tool_name: 'read_file' } })
      expect(jobs.jobs[0]!.step).toBe('inspecting files')
      expect(progressNotes).toHaveLength(1)

      // After the 20s cooldown (+20.5s after first note), ongoing steady work emits another update.
      nowSpy.mockReturnValue(baseNow + 33_000)
      listeners[0]?.({ type: 'tool.start', session_id: 'sid-1', payload: { tool_name: 'read_file' } })
      expect(progressNotes).toHaveLength(2)
      expect(progressNotes[1]).toContain('inspecting files')
    } finally {
      nowSpy.mockRestore()
    }
    jobs.dispose()
  })

  it('relocates focus to the round video button when stopping from the preview', async () => {
    const controlsPath = '../src/renderer/src/components/CallVideoControls.tsx'
    const { CallVideoButton, CallVideoPreview } = await import(controlsPath)
    const { createRoot } = await import('react-dom/client')
    const fakeStream = { getTracks: () => [], getVideoTracks: () => [] } as unknown as MediaStream
    const host = document.createElement('div')
    document.body.appendChild(host)
    const root = createRoot(host)
    try {
      function Harness() {
        const [active, setActive] = React.useState(true)
        const triggerRef = React.useRef<HTMLButtonElement | null>(null)
        return React.createElement(
          'div',
          null,
          React.createElement(CallVideoPreview, {
            stream: active ? fakeStream : null,
            source: active ? 'camera' : null,
            focusTargetRef: triggerRef,
            onStop: () => setActive(false)
          }),
          React.createElement(CallVideoButton, {
            activeSource: active ? 'camera' : null,
            buttonRef: triggerRef,
            onStart: () => setActive(true),
            onStop: () => setActive(false)
          })
        )
      }
      await React.act(async () => {
        root.render(React.createElement(Harness))
      })
      const previewStop = host.querySelector('.call-video-preview button') as HTMLButtonElement | null
      expect(previewStop).not.toBeNull()
      previewStop!.focus()
      await React.act(async () => {
        previewStop!.click()
        await Promise.resolve()
      })
      const roundButton = host.querySelector('.voice-call-round') as HTMLButtonElement | null
      expect(host.querySelector('.call-video-preview')).toBeNull()
      expect(document.activeElement).toBe(roundButton)
    } finally {
      await React.act(async () => {
        root.unmount()
      })
      host.remove()
    }
  })

  it('draws accessible video call controls and preview without axe violations', async () => {
    const controlsPath = '../src/renderer/src/components/CallVideoControls.tsx'
    const { CallVideoButton, CallVideoPreview } = await import(controlsPath)
    const fakeStream = { getTracks: () => [], getVideoTracks: () => [] } as unknown as MediaStream
    const host = document.createElement('div')
    host.innerHTML =
      renderToStaticMarkup(
        React.createElement(
          'div',
          null,
          React.createElement(CallVideoButton, { activeSource: null, onStart: () => undefined, onStop: () => undefined }),
          React.createElement(CallVideoButton, { activeSource: 'camera', onStart: () => undefined, onStop: () => undefined }),
          React.createElement(CallVideoButton, { activeSource: 'screen', onStart: () => undefined, onStop: () => undefined }),
          React.createElement(CallVideoPreview, { stream: fakeStream, source: 'screen', onStop: () => undefined })
        )
      )
    expect(await accessibilityViolations(host)).toEqual([])
  })

  it('keeps the active Share screen menu item a no-op and shows the fast-model switch locked on for omniDirect hosts', async () => {
    const controlsPath = '../src/renderer/src/components/CallVideoControls.tsx'
    const agentSettingsPath = '../src/renderer/src/components/LocalLiveAgentSettings.tsx'
    const { CallVideoButton } = await import(controlsPath)
    const { LocalLiveAgentSettings } = await import(agentSettingsPath)
    const { createRoot } = await import('react-dom/client')
    const onStart = vi.fn()
    const host = document.createElement('div')
    document.body.appendChild(host)
    const root = createRoot(host)
    try {
      await React.act(async () => {
        root.render(
          React.createElement(CallVideoButton, {
            activeSource: 'screen',
            canShareScreen: true,
            onStart,
            onStop: () => undefined
          })
        )
      })
      const trigger = host.querySelector('.voice-call-round') as HTMLButtonElement | null
      expect(trigger).not.toBeNull()
      await React.act(async () => {
        trigger!.click()
      })
      const items = [...host.querySelectorAll('[role="menuitem"]')] as HTMLButtonElement[]
      const screenItem = items.find(el => el.textContent?.includes('Share screen'))
      expect(screenItem).toBeDefined()
      await React.act(async () => {
        screenItem!.click()
      })
      expect(onStart).not.toHaveBeenCalled()
    } finally {
      await React.act(async () => {
        root.unmount()
      })
      host.remove()
    }

    const agentHost = document.createElement('div')
    agentHost.innerHTML = renderToStaticMarkup(
      React.createElement(LocalLiveAgentSettings, {
        front: { available: true, baseUrl: 'http://192.168.1.20:8010/v1', model: 'minicpm-o-5.5', hasKey: false, reasoningEffort: null, reason: null },
        omni: { audioInput: true, vision: true, speechUrl: 'http://192.168.1.20:8011/v1', speechModel: '', speechVoice: '', speechAvailable: true },
        omniDirect: true,
        ownModel: null,
        onSaved: () => undefined
      })
    )
    const disabledSwitch = agentHost.querySelector('input[role="switch"]:disabled') as HTMLInputElement | null
    expect(disabledSwitch).not.toBeNull()
    expect(disabledSwitch!.hasAttribute('checked')).toBe(true)
    expect(agentHost.textContent).toContain('This server always answers with your fast model first and hands real work to Hermes.')
  })

  it('captures a high-res freeze snapshot, formats out-of-band chat notes, and renders CallPhotoRequestCard', async () => {
    const fakeTrack = { stop: () => undefined, addEventListener: () => undefined } as unknown as MediaStreamTrack
    const fakeStream = { getTracks: () => [fakeTrack], getVideoTracks: () => [fakeTrack] } as unknown as MediaStream
    const session = new LocalLiveVideoSession(
      () => undefined,
      () => undefined,
      undefined,
      {
        getCameraStream: async () => fakeStream,
        encodeElement: () => 'bG93cmVz',
        encodeHighResElement: () => ({ dataUrl: 'data:image/jpeg;base64,aGlnaHJlcw==', relayBase64: 'cmVsYXk=', width: 1920, height: 1080 }),
        intervalMs: 10_000
      }
    )
    expect(await session.start('camera')).toBe(true)
    const snap = session.captureHighResSnapshot()
    expect(snap).toEqual({
      dataUrl: 'data:image/jpeg;base64,aGlnaHJlcw==',
      relayBase64: 'cmVsYXk=',
      width: 1920,
      height: 1080,
      source: 'camera'
    })
    session.stop()
    expect(session.captureHighResSnapshot()).toBeNull()

    expect(REQUEST_PHOTO_TOOL.name).toBe(REQUEST_PHOTO)
    expect(FREEZE_SNAPSHOT_PROMPT).toContain('[SILENT]')
    expect(photoSent(true).message).not.toContain('not shown')
    expect(photoSent(false)).toMatchObject({ status: 'sent', message: expect.stringContaining('You were not shown it') })
    expect(formatAskThreadStatus(10_000, 25_000)).toBe('running (elapsed=15s)')
    const oob = outOfBandChatNote('Check cluster', 'All 5 workers are healthy.')
    expect(oob).toContain('Background only')
    expect(oob).toContain('Check cluster')
    expect(oob).toContain('All 5 workers are healthy.')

    const controlsPath = '../src/renderer/src/components/CallVideoControls.tsx'
    const { CallPhotoRequestCard, CallVideoPreview } = await import(controlsPath)
    const host = document.createElement('div')
    host.innerHTML = renderToStaticMarkup(
      React.createElement(
        'div',
        null,
        React.createElement(CallVideoPreview, {
          stream: fakeStream,
          source: 'camera',
          onFreeze: () => undefined,
          onStop: () => undefined
        }),
        React.createElement(CallPhotoRequestCard, {
          reason: 'to read the serial number clearly',
          hasLiveVideo: true,
          onSnap: () => undefined,
          onDismiss: () => undefined
        })
      )
    )
    expect(host.textContent).toContain('Freeze')
    expect(host.textContent).toContain('Hermes wants a closer look')
    expect(host.textContent).toContain('Snap & send')
    expect(await accessibilityViolations(host)).toEqual([])
  })
})
