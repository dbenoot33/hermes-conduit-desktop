import { describe, expect, it } from 'vitest'
import {
  CONFIG_UNSET_PATH,
  compatiblePreset,
  rateForAddress,
  isOwnVoiceServer,
  leaveCompatibleService,
  pickOpenAI,
  sampleRateTitle,
  usesCompatibleService,
  fieldProblem,
  rowProviderId,
  saveFields,
  saveProvider,
  selectedProvider,
  speechFields,
  speechProviders,
  withFields,
  withProvider
} from '../src/renderer/src/state/hermesSpeech'
import type { Http } from '../src/renderer/src/state/profileConfig'

const toolset = {
  providers: [
    { name: 'Microsoft Edge TTS', tts_provider: 'edge', status: 'ready', env_vars: [] },
    { name: 'OpenAI TTS', tts_provider: 'openai', status: 'needs_keys', env_vars: [{ key: 'VOICE_TOOLS_OPENAI_KEY', is_set: false, prompt: 'OpenAI API key' }] },
    { name: 'Nous Subscription', managed_nous_feature: 'tts', status: 'needs_auth', env_vars: [] },
    { name: 'ElevenLabs', status: { state: 'ready' }, env_vars: [{ key: 'ELEVENLABS_API_KEY', is_set: true }] }
  ]
}

describe("Hermes' speech providers", () => {
  it('names each row by the id Hermes writes, the managed Nous route apart from OpenAI', () => {
    expect(rowProviderId({ name: 'Nous Subscription', tts_provider: 'openai' }, 'tts')).toBe('nous')
    expect(rowProviderId({ name: 'Local Whisper' }, 'stt')).toBe('local')
    expect(rowProviderId({ name: 'xAI TTS' }, 'tts')).toBe('xai')
    expect(rowProviderId({ name: 'My Plugin Voice' }, 'tts')).toBe('my_plugin_voice')
  })

  it("lists the schema's choices, the rows and the one set now, each once, with its status and keys", () => {
    const providers = speechProviders('tts', toolset, { tts: { provider: 'kokoro' } }, { fields: { 'tts.provider': { options: ['edge', 'openai'] } } })
    expect(providers.map(p => p.id)).toEqual(['edge', 'openai', 'nous', 'elevenlabs', 'kokoro'])
    expect(providers[1]).toMatchObject({ status: 'needs_keys', row: 'OpenAI TTS', keys: [{ key: 'VOICE_TOOLS_OPENAI_KEY', isSet: false, prompt: 'OpenAI API key' }] })
    expect(providers[3]).toMatchObject({ name: 'ElevenLabs', status: 'ready' })
    expect(providers[4]).toMatchObject({ name: 'Kokoro', status: null, row: null })
  })

  it("judges an older Hermes' rows by their keys", () => {
    const [row] = speechProviders('stt', { providers: [{ name: 'Groq', stt_provider: 'groq', env_vars: [{ key: 'GROQ_API_KEY', is_set: false }] }] }, {}, null)
    expect(row).toMatchObject({ id: 'groq', status: 'needs_keys' })
  })

  it("takes Hermes' defaults when none is set", () => {
    expect(selectedProvider('stt', {})).toBe('local')
    expect(selectedProvider('tts', { tts: { provider: ' ' } })).toBe('edge')
    expect(selectedProvider('tts', { tts: { provider: ' XAI ' } })).toBe('xai')
  })

  it('edits the keys Hermes reads: Nous through OpenAI, ElevenLabs by id', () => {
    expect(speechFields('nous', 'tts').map(f => f.key)).toEqual(['tts.openai.model', 'tts.openai.language', 'tts.openai.voice', 'tts.openai.speed'])
    expect(speechFields('elevenlabs', 'tts').map(f => f.key)).toEqual(['tts.elevenlabs.voice_id', 'tts.elevenlabs.model_id', 'tts.elevenlabs.base_url'])
    expect(speechFields('elevenlabs', 'stt').map(f => f.key)).toEqual(['stt.elevenlabs.model_id', 'stt.elevenlabs.language'])
    expect(speechFields('xiaomi_mimo', 'tts').map(f => f.key)).toContain('tts.xiaomi_mimo.delivery_instructions')
    expect(speechFields('local', 'stt')[0]!.suggestions).toContain('large-v3')
  })

  it('offers each built-in voice only the keys Hermes reads: xAI, Mistral and MiniMax by voice_id', () => {
    const keys = (id: string) => speechFields(id, 'tts').map(f => f.key)
    expect(keys('xai')).toEqual(['tts.xai.voice_id', 'tts.xai.language'])
    expect(keys('mistral')).toEqual(['tts.mistral.model', 'tts.mistral.voice_id'])
    expect(keys('minimax')).toEqual(['tts.minimax.model', 'tts.minimax.voice_id'])
    for (const id of ['gemini', 'deepinfra', 'kittentts']) expect(keys(id)).toEqual([`tts.${id}.model`, `tts.${id}.voice`])
    expect(keys('neutts')).toEqual(['tts.neutts.model'])
    expect(keys('piper')).toEqual(['tts.piper.voice'])
    expect(speechFields('edge', 'tts')).toMatchObject([{ key: 'tts.edge.voice', suggestions: expect.arrayContaining(['en-US-AriaNeural']) }])
    // A plugin's provider keeps every field: which it reads is its own matter.
    expect(keys('acme')).toEqual(['tts.acme.model', 'tts.acme.language', 'tts.acme.voice', 'tts.acme.instruction'])
  })

  it("saves a command provider's settings where Hermes reads them", () => {
    const config = {
      tts: { providers: { kokoro: { type: 'command', command: 'say' }, xai: { command: 'ignored' } }, older: { command: 'say' }, plugin: { voice: 'a' } },
      stt: { providers: { mine: { command: 'hear' } } }
    }
    const keys = (id: string, kind: 'stt' | 'tts') => speechFields(id, kind, config).map(f => f.key)
    expect(keys('kokoro', 'tts')).toEqual(['tts.providers.kokoro.model', 'tts.providers.kokoro.voice'])
    expect(keys('older', 'tts')).toEqual(['tts.older.model', 'tts.older.voice'])
    expect(keys('mine', 'stt')).toEqual(['stt.providers.mine.model', 'stt.providers.mine.language'])
    expect(keys('xai', 'tts')).toEqual(['tts.xai.voice_id', 'tts.xai.language'])
    expect(keys('plugin', 'tts')).toContain('tts.plugin.voice')
  })

  it("saves typed values trimmed, a speed as a number, and a blank one taken out so Hermes' default applies", () => {
    const fields = speechFields('openai', 'tts')
    const config = { tts: { provider: 'openai', openai: { voice: 'nova', model: 'gpt-4o-mini-tts' } }, other: 1 }
    const next = withFields(config, fields, { 'tts.openai.voice': ' alloy ', 'tts.openai.model': '', 'tts.openai.speed': '1,5' })
    expect(next).toEqual({ tts: { provider: 'openai', openai: { voice: 'alloy', speed: 1.5 } }, other: 1 })
    expect(config.tts.openai.model).toBe('gpt-4o-mini-tts')
    const emptied = withFields({ stt: { groq: { model: 'x' } } }, speechFields('groq', 'stt'), { 'stt.groq.model': '' })
    expect(emptied).toEqual({})
  })

  it('refuses a speed outside what Hermes takes', () => {
    const speed = speechFields('openai', 'tts').find(f => f.key.endsWith('speed'))!
    expect(fieldProblem(speed, '5')).not.toBeNull()
    expect(fieldProblem(speed, 'fast')).not.toBeNull()
    expect(fieldProblem(speed, '0,5')).toBeNull()
    expect(fieldProblem(speed, '')).toBeNull()
  })

  it('writes a provider with no row as its section, leaving no gateway routing behind', () => {
    expect(withProvider({ stt: { provider: 'local', use_gateway: true, local: { model: 'base' } } }, 'stt', 'groq')).toEqual({ stt: { provider: 'groq', local: { model: 'base' } } })
  })
})

/** A Hermes whose PUT merges what it's sent over the file, and a plugin that takes keys out (or has no such route). */
function hermes(file: Record<string, any>, plugin = true) {
  const calls: string[] = []
  const merge = (onto: Record<string, any>, from: Record<string, any>) => {
    for (const [key, value] of Object.entries(from)) {
      if (value && typeof value === 'object' && onto[key] && typeof onto[key] === 'object') merge(onto[key], value)
      else onto[key] = structuredClone(value)
    }
  }
  const http: Http = async (method, path, body) => {
    calls.push(`${method} ${path}`)
    if (method === 'GET') return structuredClone(file)
    if (method === 'PUT') return void merge(file, (body as { config: Record<string, any> }).config)
    if (!plugin) throw Object.assign(new Error('Not Found'), { code: 404 })
    for (const key of (body as { keys: string[] }).keys) {
      const [section, ...rest] = key.split('.')
      const leaf = rest.pop()!
      const parent = rest.reduce((at, part) => at?.[part], file[section!])
      if (parent) delete parent[leaf]
    }
    return { ok: true }
  }
  return { http, calls, file }
}

describe("Speaks with's OpenAI-compatible service (hermes-conduit#3724)", () => {
  it("counts an address that isn't OpenAI's own", () => {
    expect(isOwnVoiceServer('')).toBe(false)
    expect(isOwnVoiceServer('https://api.openai.com/v1')).toBe(false)
    expect(isOwnVoiceServer('api.openai.com/v1')).toBe(false)
    expect(isOwnVoiceServer('https://api.fish.audio/compat/v1')).toBe(true)
    expect(isOwnVoiceServer('chatterbox.local:4123')).toBe(true)
  })

  it('fills in fish.audio by its host, with its 44.1 kHz stream', () => {
    expect(compatiblePreset(' api.fish.audio/compat/v1 ')?.sampleRate).toBe('44100')
    expect(compatiblePreset('https://fish.audio.example.com/v1')).toBeUndefined()
    expect(sampleRateTitle('44100')).toBe('44.1 kHz')
    expect(sampleRateTitle('24000')).toBe('24 kHz')
  })

  it("brings a preset's rate with its address, and keeps a rate picked by hand", () => {
    const fish = 'https://api.fish.audio/compat/v1'
    expect(rateForAddress('', '', fish)).toBe('44100')
    expect(rateForAddress('http://box.local:8880/v1', '', fish)).toBe('44100')
    expect(rateForAddress(fish, '44100', 'http://box.local:8880/v1')).toBe('')
    expect(rateForAddress(fish, '44100', 'https://api.fish.audio/compat/v1/')).toBeUndefined()
    expect(rateForAddress(fish, '22050', 'http://box.local:8880/v1')).toBeUndefined()
    expect(rateForAddress('http://box.local:8880/v1', '16000', fish)).toBeUndefined()
    expect(rateForAddress('http://box.local:8880/v1', '', 'http://other.local/v1')).toBeUndefined()
  })

  it("is OpenAI's speech pointed at another address", () => {
    expect(usesCompatibleService({ tts: { provider: 'openai', openai: { base_url: 'https://api.fish.audio/compat/v1' } } })).toBe(true)
    expect(usesCompatibleService({ tts: { provider: 'openai' } })).toBe(false)
    expect(usesCompatibleService({ tts: { provider: 'elevenlabs', openai: { base_url: 'https://api.fish.audio/compat/v1' } } })).toBe(false)
  })
})

describe('leaving the OpenAI-compatible service', () => {
  it("takes out what it set, so OpenAI gets neither the service's key nor its voice", async () => {
    const host = hermes({ tts: { provider: 'openai', openai: { base_url: 'https://api.fish.audio/compat/v1', pcm_sample_rate: 44100, api_key: 'fish', voice: 'v1', model: 's1', speed: 1.2 } } })
    await leaveCompatibleService(host.http, 'furina')
    expect(host.file).toEqual({ tts: { provider: 'openai', openai: { speed: 1.2 } } })
    expect(host.calls).toEqual(['GET /api/config?profile=furina', `POST ${CONFIG_UNSET_PATH}?profile=furina`])
  })

  it('says to update a plugin without the route, and leaves the service as it was', async () => {
    const service = { tts: { provider: 'openai', openai: { base_url: 'https://api.fish.audio/compat/v1', api_key: 'fish' } } }
    const host = hermes(structuredClone(service), false)
    await expect(leaveCompatibleService(host.http, 'default')).rejects.toThrow(/Update the CollaborativeIA plugin/)
    expect(host.file).toEqual(service)
  })
})

describe("picking Hermes' OpenAI speech for the service", () => {
  const host = (providers: unknown, answer: unknown = { ok: true }) => {
    const calls: string[] = []
    const file: Record<string, any> = { tts: { provider: 'edge' } }
    const http: Http = async (method, path, body) => {
      calls.push(`${method} ${path}`)
      if (method === 'GET' && path.startsWith('/api/tools/')) {
        if (providers instanceof Error) throw providers
        return { providers }
      }
      if (method === 'GET') return structuredClone(file)
      if (path.startsWith('/api/tools/')) return answer
      Object.assign(file.tts, (body as { config: { tts: object } }).config.tts)
      return undefined
    }
    return { http, calls, file }
  }

  it("picks through Hermes' provider route when it lists OpenAI's row, writing no config", async () => {
    const h = host([{ name: 'OpenAI TTS', tts_provider: 'openai' }])
    await pickOpenAI(h.http, 'furina', 'furina')
    expect(h.calls).toEqual(['GET /api/tools/toolsets/tts/config?profile=furina', 'PUT /api/tools/toolsets/tts/provider?profile=furina'])
    expect(h.file).toEqual({ tts: { provider: 'edge' } })
  })

  it('writes the provider in the config when no row lists it, or the toolset answers nothing', async () => {
    for (const providers of [[{ name: 'Microsoft Edge TTS', tts_provider: 'edge' }], new Error('down')]) {
      const h = host(providers)
      await pickOpenAI(h.http, undefined, 'default')
      expect(h.file.tts.provider).toBe('openai')
      expect(h.calls).not.toContain('PUT /api/tools/toolsets/tts/provider')
    }
  })

  it("says Hermes' error when its route refuses", async () => {
    const h = host([{ name: 'OpenAI TTS', tts_provider: 'openai' }], { error: 'OpenAI needs a key' })
    await expect(pickOpenAI(h.http, undefined, 'default')).rejects.toThrow('OpenAI needs a key')
  })
})

describe('clearing a Hermes speech setting', () => {
  const fields = speechFields('openai', 'tts')

  it("takes a blanked field out through the plugin, since Hermes' save keeps a key left out", async () => {
    const host = hermes({ tts: { provider: 'openai', openai: { voice: 'nova', model: 'tts-1' } } })
    await saveFields(host.http, 'default', fields, { 'tts.openai.voice': '', 'tts.openai.model': ' tts-1-hd ' })
    expect(host.file).toEqual({ tts: { provider: 'openai', openai: { model: 'tts-1-hd' } } })
    expect(host.calls).toEqual(['GET /api/config', `POST ${CONFIG_UNSET_PATH}`, 'PUT /api/config'])
  })

  it('leaves alone what another device saved between the read and the save (hermes-conduit#5282)', async () => {
    const host = hermes({ display: { skin: 'mono' }, tts: { provider: 'openai', openai: { voice: 'nova' } }, stt: { provider: 'local' } })
    const racing: Http = async (method, path, body) => {
      const answer = await host.http(method, path, body)
      if (method === 'GET') Object.assign(host.file, { display: { skin: 'slate' } })
      return answer
    }
    await saveFields(racing, 'default', fields, { 'tts.openai.voice': 'alloy' })
    host.file.display.skin = 'mono'
    await saveProvider(racing, 'default', 'stt', 'groq')
    expect(host.file).toEqual({ display: { skin: 'slate' }, tts: { provider: 'openai', openai: { voice: 'alloy' } }, stt: { provider: 'groq' } })
  })

  it('only asks the plugin when nothing else changed, for the profile named', async () => {
    const host = hermes({ tts: { openai: { voice: 'nova' } } })
    await saveFields(host.http, 'furina', fields, { 'tts.openai.voice': ' ' })
    expect(host.file).toEqual({ tts: { openai: {} } })
    expect(host.calls).toEqual(['GET /api/config?profile=furina', `POST ${CONFIG_UNSET_PATH}?profile=furina`])
  })

  it('says to update a plugin without the route, and saves nothing', async () => {
    const host = hermes({ tts: { openai: { voice: 'nova', model: 'tts-1' } } }, false)
    await expect(saveFields(host.http, 'default', fields, { 'tts.openai.voice': '', 'tts.openai.model': 'tts-1-hd' })).rejects.toThrow(/Update the CollaborativeIA plugin/)
    expect(host.file).toEqual({ tts: { openai: { voice: 'nova', model: 'tts-1' } } })
  })

  it("takes a pick's stale gateway routing out, and still saves the pick on a plugin without the route", async () => {
    const host = hermes({ stt: { provider: 'local', use_gateway: true } })
    await saveProvider(host.http, 'default', 'stt', 'groq')
    expect(host.file).toEqual({ stt: { provider: 'groq' } })
    const old = hermes({ stt: { provider: 'local', use_gateway: true } }, false)
    await saveProvider(old.http, 'default', 'stt', 'groq')
    expect(old.file).toEqual({ stt: { provider: 'groq', use_gateway: true } })
    const failing = hermes({ stt: { provider: 'local', use_gateway: true } })
    const refuse: Http = (method, path, body) => (method === 'POST' ? Promise.reject(Object.assign(new Error('boom'), { code: 500 })) : failing.http(method, path, body))
    await expect(saveProvider(refuse, 'default', 'stt', 'groq')).rejects.toThrow(/Saved, but the old gateway routing \(stt\.use_gateway\) couldn't be removed: boom/)
    expect(failing.file).toEqual({ stt: { provider: 'groq', use_gateway: true } })
    // Asked only after the save, so a save that fails leaves the old provider with its routing.
    const unsaved = hermes({ stt: { provider: 'local', use_gateway: true } })
    const noSave: Http = (method, path, body) => (method === 'PUT' ? Promise.reject(new Error('refused')) : unsaved.http(method, path, body))
    await expect(saveProvider(noSave, 'default', 'stt', 'groq')).rejects.toThrow('refused')
    expect(unsaved.file).toEqual({ stt: { provider: 'local', use_gateway: true } })
    const none = hermes({ stt: { provider: 'local' } })
    await saveProvider(none.http, 'default', 'stt', 'groq')
    expect(none.calls).toEqual(['GET /api/config', 'PUT /api/config'])
  })
})
