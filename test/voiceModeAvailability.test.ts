// @vitest-environment happy-dom
import { act, createElement, type ComponentType } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import './hookHarness'
import { noteDashboardProfiles, setDashboardProfilesHost } from '../src/renderer/src/state/dashboardProfile'
import { API_VOICES, gptLiveBilling, gptLiveVoice, setGptLiveVoice, voiceMode, voiceName, VOICE_MODE_STORAGE_KEY, type Billing } from '../src/renderer/src/state/gptLive'
import { modesWithCurrent, useVoiceModeChoices, type VoiceModeChoices } from '../src/renderer/src/state/voiceModeAvailability'

const asked = vi.hoisted(() => ({ questions: [] as string[], answer: false }))
vi.mock('../src/renderer/src/state/dialogs', async original => ({
  ...(await original<typeof import('../src/renderer/src/state/dialogs')>()),
  ask: async (question: string) => {
    asked.questions.push(question)
    return asked.answer
  }
}))

let ChatHeader: ComponentType<Record<string, unknown>>
let VoiceModeCapsule: ComponentType<Record<string, unknown>>
let VoiceModeSettings: ComponentType<Record<string, unknown>>
const roots: ReturnType<typeof createRoot>[] = []

beforeAll(async () => {
  const headerPath = '../src/renderer/src/components/ChatHeader.tsx'
  const capsulePath = '../src/renderer/src/components/VoiceModeCapsule.tsx'
  const settingsPath = '../src/renderer/src/components/VoiceModeSettings.tsx'
  ;({ ChatHeader } = await import(/* @vite-ignore */ headerPath))
  ;({ VoiceModeCapsule } = await import(/* @vite-ignore */ capsulePath))
  ;({ VoiceModeSettings } = await import(/* @vite-ignore */ settingsPath))
})

afterEach(() => {
  act(() => roots.splice(0).forEach(root => root.unmount()))
  document.body.replaceChildren()
  localStorage.clear()
  vi.unstubAllGlobals()
  setDashboardProfilesHost('')
})

function render(component: ComponentType<Record<string, unknown>>, props: Record<string, unknown>) {
  const element = document.createElement('div')
  document.body.append(element)
  const root = createRoot(element)
  roots.push(root)
  act(() => root.render(createElement(component, props)))
  return element
}

const choices = { modes: ['classic', 'gemini', 'gpt'], checking: false, failed: false, refresh: () => undefined }

describe('voice mode pickers', () => {
  it('offers only Classic, Gemini Live and GPT-Live in the header when those are available', () => {
    const header = render(ChatHeader, {
      title: 'Chat',
      call: {
        calling: false,
        mode: 'gpt',
        disabled: false,
        choices,
        onToggle: () => undefined,
        onMode: () => undefined
      }
    })
    const trigger = header.querySelector<HTMLButtonElement>('[aria-label="Voice mode"]')
    expect(trigger).not.toBeNull()
    act(() => trigger?.click())
    expect([...document.querySelectorAll('[role="option"]')].map(row => row.textContent?.trim())).toEqual(['Classic', 'Gemini Live', 'GPT-Live'])
  })

  it('offers the same choices in an active call', () => {
    const capsule = render(VoiceModeCapsule, { mode: 'gpt', choices, onPick: () => undefined })
    act(() => capsule.querySelector('button')?.click())
    expect([...capsule.querySelectorAll('[role="menuitemradio"]')].map(row => row.textContent?.trim())).toEqual(['Classic', 'Gemini Live', 'GPT-Live'])
  })

  it('keeps the current mode listed and ticked when the host check hid it', () => {
    const header = render(ChatHeader, {
      title: 'Chat',
      call: { calling: false, mode: 'grok', disabled: false, choices, onToggle: () => undefined, onMode: () => undefined }
    })
    const trigger = header.querySelector<HTMLButtonElement>('[aria-label="Voice mode"]')
    expect(trigger?.textContent).toContain('Grok Live')
    act(() => trigger?.click())
    expect([...document.querySelectorAll('[role="option"]')].map(row => row.textContent?.trim())).toEqual(['Classic', 'Gemini Live', 'GPT-Live', 'Grok Live'])
    const capsule = render(VoiceModeCapsule, { mode: 'grok', choices, onPick: () => undefined })
    act(() => capsule.querySelector('button')?.click())
    expect(capsule.querySelector('[role="menuitemradio"][aria-checked="true"]')?.textContent?.trim()).toBe('Grok Live')
  })

  it('keeps unconfigured setup in Settings without selecting it for calls', async () => {
    vi.stubGlobal('conduit', {
      httpOutcome: vi.fn(async (_method: string, path: string) => {
        const available = path.includes('gemini-live') || path.includes('gpt-live')
        return { ok: true, result: { ok: true, available, auth: 'subscription' } }
      })
    })
    const settings = render(VoiceModeSettings, { host: 'https://voice-settings.example', speaksWith: '', onOpen: () => undefined })
    await act(async () => undefined)
    const modes = settings.querySelector('[data-setting="voice.mode"]')
    expect([...modes!.querySelectorAll('button')].map(button => button.textContent)).toEqual(['Classic', 'Gemini Live', 'GPT-Live'])
    const qwen = [...settings.querySelectorAll('details button')].find(button => button.textContent === 'Qwen Live') as HTMLButtonElement
    expect(qwen).toBeDefined()
    await act(async () => qwen.click())
    expect(voiceMode()).toBe('classic')
    expect(settings.textContent).toContain('Qwen Live is not available on this Hermes server.')
  })

  it('takes a custom GPT-Live voice by its ID, for the billing it was typed on (desktop issue 2301)', async () => {
    localStorage.setItem(VOICE_MODE_STORAGE_KEY, 'gpt')
    vi.stubGlobal('conduit', { httpOutcome: vi.fn(async () => ({ ok: true, result: { ok: true, available: true, auth: 'subscription' } })) })
    const settings = render(VoiceModeSettings, { host: 'https://custom-voice.example', speaksWith: '', onOpen: () => undefined })
    await act(async () => undefined)
    act(() => settings.querySelector<HTMLButtonElement>('[data-setting="voice.liveVoice"] button')!.click())
    act(() => [...document.querySelectorAll<HTMLElement>('[role="option"]')].find(row => row.textContent?.includes('Custom voice…'))!.click())
    const field = settings.querySelector<HTMLInputElement>('input[placeholder="voice_…"]')!
    const type = (value: string) =>
      act(() => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, value)
        field.dispatchEvent(new Event('input', { bubbles: true }))
      })
    type('my voice')
    expect(gptLiveVoice('subscription')).toBe('')
    expect(field.getAttribute('aria-invalid')).toBe('true')
    type(' voice_6b28b29734788191a58d43cbf8348781 ')
    expect(gptLiveVoice('subscription')).toBe('voice_6b28b29734788191a58d43cbf8348781')
    expect(gptLiveVoice('api')).toBe('')
  })

  it('bills Nous credits only after a yes, with their own voice and no custom ones', async () => {
    localStorage.setItem(VOICE_MODE_STORAGE_KEY, 'gpt')
    setGptLiveVoice('subscription', 'ember')
    vi.stubGlobal('conduit', { httpOutcome: vi.fn(async () => ({ ok: true, result: { ok: true, available: true, auth: 'subscription' } })) })
    const settings = render(VoiceModeSettings, { host: 'https://nous.example', speaksWith: '', onOpen: () => undefined })
    await act(async () => undefined)
    const pick = () =>
      act(async () => [...settings.querySelectorAll<HTMLButtonElement>('[data-setting="voice.gptBilling"] button')].find(b => b.textContent?.includes('Nous credits'))!.click())

    asked.answer = false
    await pick()
    expect(asked.questions.at(-1)).toContain('billed per second of call time')
    expect(gptLiveBilling()).toBe('subscription')

    asked.answer = true
    await pick()
    expect(gptLiveBilling()).toBe('nous')
    act(() => settings.querySelector<HTMLButtonElement>('[data-setting="voice.liveVoice"] button')!.click())
    const options = [...document.querySelectorAll<HTMLElement>('[role="option"]')]
    expect(options.map(row => row.textContent?.trim())).toEqual(['Server default', ...API_VOICES.map(voiceName)])
    act(() => options[1]!.click())
    expect([gptLiveVoice('nous'), gptLiveVoice('api'), gptLiveVoice('subscription')]).toEqual([API_VOICES[0], '', 'ember'])
  })

  it('keeps a saved mode the host hid in VOICE_MODES order and hides Set up while the first check runs', async () => {
    localStorage.setItem(VOICE_MODE_STORAGE_KEY, 'qwen')
    const pending: { path: string; release: (value: unknown) => void }[] = []
    vi.stubGlobal('conduit', {
      httpOutcome: vi.fn(
        (_method: string, path: string) => new Promise(resolve => pending.push({ path, release: resolve }))
      )
    })
    const settings = render(VoiceModeSettings, { host: 'https://voice-order.example', speaksWith: '', onOpen: () => undefined })

    // While the first check runs, only Classic and the saved mode are offered, and Set up stays closed.
    const picker = settings.querySelector('[data-setting="voice.mode"]')!
    expect([...picker.querySelectorAll('button')].map(button => button.textContent)).toEqual(['Classic', 'Qwen Live'])
    expect(picker.querySelector('button[aria-pressed="true"]')?.textContent).toBe('Qwen Live')
    expect(settings.querySelector('details')).toBeNull()

    await act(async () => {
      for (const { path, release } of pending) {
        release({ ok: true, result: { ok: true, available: path.includes('gemini-live') || path.includes('gpt-live'), auth: 'subscription' } })
      }
      await Promise.resolve()
    })

    // The saved mode keeps its place between the host's modes: not appended to the end, not dropped.
    expect([...picker.querySelectorAll('button')].map(button => button.textContent)).toEqual(['Classic', 'Gemini Live', 'Qwen Live', 'GPT-Live'])
    expect(picker.querySelector('button[aria-pressed="true"]')?.textContent).toBe('Qwen Live')
    expect([...settings.querySelectorAll('details button')].map(button => button.textContent)).toEqual(['Grok Live', 'Local Live'])
  })
})

describe('voice mode order', () => {
  it('puts a mid-list current mode back in its VOICE_MODES place', () => {
    expect(modesWithCurrent(['classic', 'gemini', 'gpt'], 'qwen')).toEqual(['classic', 'gemini', 'qwen', 'gpt'])
  })
})

function mountChecks(host: string | undefined, profile: string, billing: Billing = 'subscription') {
  let choices: VoiceModeChoices
  const Probe = ({ dashboard, activeProfile }: { dashboard?: string; activeProfile: string }) => {
    choices = useVoiceModeChoices(dashboard, activeProfile, billing)
    return null
  }
  const root = createRoot(document.createElement('div'))
  roots.push(root)
  const draw = (dashboard: string | undefined, activeProfile = profile) => root.render(createElement(Probe, { dashboard, activeProfile }))
  act(() => draw(host))
  return { choices: () => choices, draw }
}

describe('voice readiness checks', () => {
  const host = 'https://voice.example'
  const profile = 'work'

  it('offers GPT-Live on API billing from its api answer, which has no top-level available', async () => {
    const dashboard = 'https://gpt-api.example'
    vi.stubGlobal('conduit', {
      httpOutcome: vi.fn(async (_method: string, path: string) =>
        path.includes('/gpt-live/')
          ? { ok: true, result: { ok: true, api: { available: true, auth: 'api' } } }
          : { ok: true, result: { ok: true, available: false } })
    })
    const { choices } = mountChecks(dashboard, 'default', 'api')
    await act(async () => undefined)
    expect(choices().modes).toEqual(['classic', 'gpt'])
    expect(choices().failed).toBe(false)
  })

  it('prefetches on connection and profile changes before either picker opens', async () => {
    const dashboard = 'https://prefetch.example'
    const http = vi.fn(async (_method: string, path: string) => {
      const route = new URL(path, dashboard)
      const mode = route.searchParams.get('profile') === 'work' ? 'gemini' : 'qwen'
      return { ok: true, result: { ok: true, available: route.pathname.includes(`/${mode}-live/`) } }
    })
    vi.stubGlobal('conduit', { httpOutcome: http })
    const { choices, draw } = mountChecks(undefined, 'work')
    expect(http).not.toHaveBeenCalled()

    await act(async () => draw(dashboard))
    expect(http).toHaveBeenCalledTimes(5)
    expect(choices().modes).toEqual(['classic', 'gemini'])

    await act(async () => draw(dashboard, 'personal'))
    expect(http).toHaveBeenCalledTimes(10)
    expect(choices().modes).toEqual(['classic', 'qwen'])

    // Opening the picker after a successful prefetch uses the fresh result.
    await act(async () => choices().refresh())
    expect(http).toHaveBeenCalledTimes(10)
  })

  it('keeps prefetched choices visible while rechecking the same profile on open', async () => {
    const dashboard = 'https://recheck.example'
    const outcome = { ok: true, result: { ok: true, available: true } }
    const http = vi.fn(async (_method: string, path: string) => ({
      ok: true,
      result: { ok: true, available: path.includes('gemini-live') }
    }))
    vi.stubGlobal('conduit', { httpOutcome: http })
    const now = vi.spyOn(Date, 'now')
    const connectedAt = Date.now()
    now.mockReturnValue(connectedAt)
    try {
      const { choices } = mountChecks(dashboard, 'work')
      await act(async () => undefined)
      expect(choices().modes).toEqual(['classic', 'gemini'])

      now.mockReturnValue(connectedAt + 31_000)
      let release: (value: typeof outcome) => void = () => undefined
      http.mockImplementationOnce(() => new Promise(resolve => { release = resolve }))
      await act(async () => choices().refresh())
      expect(http).toHaveBeenCalledTimes(10)
      expect(choices().modes).toEqual(['classic', 'gemini'])
      expect(choices().checking).toBe(true)

      await act(async () => release(outcome))
      expect(choices().modes).toEqual(['classic', 'gemini'])
      expect(choices().checking).toBe(false)
    } finally {
      now.mockRestore()
    }
  })

  it('uses the selected profile and billing and shares probes between pickers', async () => {
    const http = vi.fn(async (_method: string, path: string) => {
      const available = /\/(gemini|gpt)-live\//.test(path)
      return { ok: true, result: { ok: true, available, auth: 'subscription', api: { available: false } } }
    })
    vi.stubGlobal('conduit', { httpOutcome: http })
    setDashboardProfilesHost(host)
    noteDashboardProfiles(host, ['dashboard-profiles'])

    const a = mountChecks(host, profile)
    const b = mountChecks(host, profile)
    await act(async () => undefined)

    expect(http).toHaveBeenCalledTimes(5)
    expect(http).toHaveBeenCalledWith('GET', '/api/plugins/conduit_push/local-live/status?conduit_profile=work', undefined, 30_000, host)
    expect(http).toHaveBeenCalledWith('GET', '/api/plugins/conduit_push/gpt-live/status?profile=work', undefined, 12_000, host)
    expect(a.choices().modes).toEqual(['classic', 'gemini', 'gpt'])
    expect(b.choices().modes).toEqual(a.choices().modes)
    expect(a.choices().failed).toBe(false)

    const api = mountChecks(host, profile, 'api')
    await act(async () => undefined)
    expect(api.choices().modes).toEqual(['classic', 'gemini'])
  })

  it('keeps available engines when another probe fails, and scopes results to the dashboard', async () => {
    const otherHost = 'https://other.example'
    vi.stubGlobal('conduit', {
      httpOutcome: vi.fn(async (_method: string, path: string, _body: unknown, _timeout: number, dashboard: string) => {
        if (path.includes('grok-live')) return { ok: false, code: 503, error: 'gateway restarting' }
        if (path.includes('local-live')) return { ok: false, code: 404, error: 'missing' }
        const available = dashboard === otherHost && path.includes('qwen-live')
        return { ok: true, result: { ok: true, available } }
      })
    })
    const { choices, draw } = mountChecks(host, 'another-profile')
    await act(async () => undefined)
    expect(choices().modes).toEqual(['classic'])
    expect(choices().failed).toBe(true)
    await act(async () => draw(otherHost))
    expect(choices().modes).toEqual(['classic', 'qwen'])
    expect(choices().failed).toBe(true)
  })

  it('treats an array body as a failed check, not an engine the host ruled out', async () => {
    vi.stubGlobal('conduit', { httpOutcome: vi.fn(async () => ({ ok: true, result: [] })) })
    const { choices } = mountChecks('https://array-body.example', 'default')
    await act(async () => undefined)
    expect(choices().modes).toEqual(['classic'])
    expect(choices().failed).toBe(true)
  })
})
