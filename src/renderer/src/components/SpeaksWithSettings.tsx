import { useCallback, useEffect, useRef, useState } from 'react'
import { language, t } from '@shared/i18n'
import { gateway } from '../gateway'
import { readConfig, type Http } from '../state/profileConfig'
import {
  COMPATIBLE_KEYS,
  COMPATIBLE_PRESETS,
  OTHER_PRESET,
  SAMPLE_RATES,
  compatibleFields,
  compatiblePreset,
  fieldText,
  isOwnVoiceServer,
  sampleRateTitle,
  leaveCompatibleService,
  rateForAddress,
  pickOpenAI,
  saveFields,
  usesCompatibleService,
  type SpeechField
} from '../state/hermesSpeech'
import { chooseVoice, computerCanSpeak, computerVoicePick, setComputerVoicePick, setSpeechOutput, speakOnComputer, speechOutput, voicesFor, type SpeechOutput } from '../state/speechOutput'
import { stopReading } from '../state/readAloud'
import { readAloudSpeed } from '../state/classicVoice'
import { HermesSpeechSettings } from './HermesSpeechSettings'
import { Select } from './Select'

const http: Http = (method, path, body) => gateway.http(method, path, body)
const message = (e: unknown) => (e instanceof Error ? e.message : String(e))

/** Speaks with's choices: what Read Aloud and Classic voice speak with. */
export type SpeaksWith = SpeechOutput | 'compatible'

/** What Speaks with is set to, in a word or two, for the rows that open it. */
export function speaksWithTitle(choice: SpeaksWith): string {
  switch (choice) {
    case 'computer':
      return t('On this computer')
    case 'server':
      return t('Your speech server')
    case 'compatible':
      return t('OpenAI-compatible service')
    default:
      return t('Hermes’ speech providers')
  }
}

/** The choice shown: Hermes' OpenAI speech aimed at another address is the OpenAI-compatible service. */
export const speaksWith = (output: SpeechOutput, config: unknown): SpeaksWith => (output === 'hermes' && config && usesCompatibleService(config) ? 'compatible' : output)

/**
 * Settings > Voice > Speaks with, after the phone's (hermes-conduit#3724):
 * every choice by where it runs, then the chosen one's setup. Read Aloud
 * and Classic voice speak with it; the live modes use their own voices.
 */
export function SpeaksWithSettings({ profile }: { profile?: string }) {
  const name = profile || 'default'
  const [output, setOutput] = useState<SpeechOutput>(() => speechOutput(profile))
  const [config, setConfig] = useState<Record<string, unknown> | null>(null)
  const [drafting, setDrafting] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const live = useRef(true)
  useEffect(() => {
    live.current = true
    return () => {
      live.current = false
    }
  }, [])
  const read = useCallback(async () => {
    try {
      const loaded = await readConfig(http, name)
      if (live.current) {
        setConfig(loaded)
        setError(null)
      }
    } catch (e) {
      if (live.current) setError(t("Hermes didn't answer: {error}", { error: message(e) }))
    }
  }, [name])
  useEffect(() => {
    setOutput(speechOutput(profile))
    setConfig(null)
    void read()
  }, [profile, read])

  const choice: SpeaksWith = drafting ? 'compatible' : speaksWith(output, config)
  // Hermes' speech may be aimed at a service: until its config answers, the choice isn't known yet.
  const checking = output === 'hermes' && !config && !error
  const use = (next: SpeechOutput) => {
    stopReading()
    setSpeechOutput(profile, next)
    setOutput(next)
  }
  const choose = async (next: SpeaksWith) => {
    if (busy || next === choice) return
    setError(null)
    setDrafting(false)
    if (next === 'compatible') {
      // Until Hermes' config answers, whether a service is set up isn't known.
      if (!config && !error) return
      // OpenAI speech is picked only once a service's address is saved, so no reply goes to OpenAI on the way.
      if (config && usesCompatibleService(config)) use('hermes')
      else setDrafting(true)
      return
    }
    if (next === 'hermes' && config && usesCompatibleService(config)) {
      // Back to Hermes' own providers: what the service set comes out, so OpenAI is OpenAI's own API with the profile's OpenAI key and Hermes' default voice.
      setBusy(true)
      try {
        await leaveCompatibleService(http, name)
      } catch (e) {
        if (live.current) setError(message(e))
        setBusy(false)
        return
      }
      await read()
      if (live.current) setBusy(false)
    }
    use(next)
  }

  const groups: { title: string; choices: { id: SpeaksWith; title: string; detail: string }[] }[] = [
    ...(computerCanSpeak() ? [{ title: t('On this computer'), choices: [{ id: 'computer' as const, title: t('On this computer'), detail: t('Your computer’s own voices. Free.') }] }] : []),
    { title: t('On Hermes'), choices: [{ id: 'hermes', title: t('Hermes’ speech providers'), detail: t('OpenAI, ElevenLabs, Edge and the other providers on your Hermes server.') }] },
    {
      title: t('Your own service'),
      choices: [
        { id: 'compatible', title: t('OpenAI-compatible service'), detail: t("fish.audio, Chatterbox, Kokoro and other servers that speak OpenAI's speech API.") },
        { id: 'server', title: t('Your speech server'), detail: t('The speech server Local Live talks to, set up under Local Live.') }
      ]
    }
  ]

  return (
    <>
      <div className="voice-choices" role="radiogroup" aria-label={t('Speaks with')}>
        {groups.map(group => (
          <div key={group.title} className="voice-choice-group">
            <span className="meta voice-choice-heading">{group.title}</span>
            {group.choices.map(c => (
              <label key={c.id} className="voice-choice">
                <input type="radio" name="speaks-with" checked={!checking && choice === c.id} disabled={busy || checking} onChange={() => void choose(c.id)} />
                <span>
                  <span className="voice-choice-title">{c.title}</span>
                  <span className="meta">{c.detail}</span>
                </span>
              </label>
            ))}
          </div>
        ))}
      </div>
      {error ? <p className="meta settings-caption voice-call-problem">{error}</p> : null}
      {checking ? (
        <p className="meta settings-caption">{t('Checking…')}</p>
      ) : choice === 'computer' ? (
        <ComputerVoicePick />
      ) : choice === 'hermes' ? (
        <HermesSpeechSettings key={profile ?? ''} kind="tts" profile={profile} />
      ) : choice === 'compatible' ? (
        <CompatibleServiceSettings
          profile={profile}
          config={config}
          inUse={!drafting && !!config && usesCompatibleService(config)}
          onCancel={() => setDrafting(false)}
          onSaved={async () => {
            await read()
            if (!live.current) return
            setDrafting(false)
            use('hermes')
          }}
        />
      ) : (
        <p className="meta settings-caption">
          {t('Replies are read by your own speech server, the one Local Live talks to, set up under Local Live. A reply it can’t read is read with your computer’s voice. Classic voice speaks with it too; the live modes use their own voices.')}
        </p>
      )}
    </>
  )
}


/** The service: which one, its address, voice, model, key and sample rate. */
function CompatibleServiceSettings({
  profile,
  config,
  inUse,
  onCancel,
  onSaved
}: {
  profile?: string
  config: Record<string, unknown> | null
  inUse: boolean
  onCancel: () => void
  onSaved: () => Promise<void>
}) {
  const name = profile || 'default'
  const saved = (key: string) => (config ? fieldText(config, key) : '')
  const [address, setAddress] = useState(() => (inUse ? saved(COMPATIBLE_KEYS.address) : ''))
  const [values, setValues] = useState<Record<string, string>>({})
  const [key, setKey] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [other, setOther] = useState(false)
  // The address decides, unless Other was picked to type one.
  const preset = other ? undefined : compatiblePreset(address)
  const run = async (write: () => Promise<unknown>) => {
    setBusy(true)
    setError(null)
    try {
      await write()
      await onSaved()
    } catch (e) {
      setError(message(e))
    } finally {
      setBusy(false)
    }
  }
  const addressField: SpeechField = { key: COMPATIBLE_KEYS.address, label: t('Address'), help: '' }
  const rateField: SpeechField = { key: COMPATIBLE_KEYS.rate, label: t('Sample rate'), help: '' }
  const keyField: SpeechField = { key: COMPATIBLE_KEYS.key, label: t('API key'), help: '' }
  const saveAddress = (next: string) =>
    run(async () => {
      const rate = rateForAddress(saved(COMPATIBLE_KEYS.address), saved(COMPATIBLE_KEYS.rate), next)
      // Setting up takes the key in the same save, so the address never stands without one: Hermes would send the profile's OpenAI key to the service.
      const withKey = !inUse
      const fieldsToSave = [addressField, ...(rate !== undefined ? [rateField] : []), ...(withKey ? [keyField] : [])]
      await saveFields(http, name, fieldsToSave, {
        [addressField.key]: next.trim(),
        ...(rate !== undefined ? { [rateField.key]: rate } : {}),
        ...(withKey ? { [keyField.key]: key.trim() } : {})
      })
      if (withKey) setKey('')
      if (!inUse) await pickOpenAI(http, profile, name)
    })
  const fields = compatibleFields()
  const shown = (k: string) => values[k] ?? saved(k)
  const changed = fields.filter(f => f.key in values && values[f.key]!.trim() !== saved(f.key).trim())
  const rate = saved(COMPATIBLE_KEYS.rate)
  const keySet = !!saved(COMPATIBLE_KEYS.key)
  const addressOk = isOwnVoiceServer(address)
  return (
    <div className="local-live-agent hermes-speech-settings">
      <label className="local-live-field">
        <span className="meta">{t('Service')}</span>
        <Select
          value={preset?.id ?? OTHER_PRESET}
          disabled={busy}
          aria-label={t('Service')}
          onChange={id => {
            const picked = COMPATIBLE_PRESETS.find(p => p.id === id)
            setOther(!picked)
            if (!picked) return
            setAddress(picked.address)
            if (inUse) void saveAddress(picked.address)
          }}
        >
          {COMPATIBLE_PRESETS.map(p => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
          <option value={OTHER_PRESET}>{t('Other')}</option>
        </Select>
      </label>
      <label className="local-live-field">
        <span className="meta">{t('Address')}</span>
        <input value={address} placeholder="https://api.fish.audio/compat/v1" spellCheck={false} onChange={e => setAddress(e.target.value)} />
        <span className={`meta settings-caption${address.trim() && !addressOk ? ' voice-call-problem' : ''}`}>
          {address.trim() && !addressOk
            ? t('For OpenAI itself, pick OpenAI under On Hermes.')
            : inUse
              ? t('Where the service answers, usually ending in /v1.')
              : t('Where the service answers, usually ending in /v1.')}
        </span>
      </label>
      {inUse ? null : (
        <label className="local-live-field">
          <span className="meta">{t('API key')}</span>
          <input type="password" value={key} placeholder={t("Paste the service's key")} spellCheck={false} onChange={e => setKey(e.target.value)} />
          <span className="meta settings-caption">{t('Used only for this service. Going back to OpenAI takes it out.')}</span>
        </label>
      )}
      <div className="local-live-buttons">
        {inUse ? (
          <button className="secondary" disabled={busy || !addressOk || address.trim() === saved(COMPATIBLE_KEYS.address).trim()} onClick={() => void saveAddress(address)}>
            {t('Save')}
          </button>
        ) : (
          <>
            <button className="primary" disabled={busy || !addressOk || !key.trim()} onClick={() => void saveAddress(address)}>
              {t('Save and use')}
            </button>
            <button className="secondary" disabled={busy} onClick={onCancel}>
              {t('Cancel')}
            </button>
          </>
        )}
      </div>
      {inUse ? (
        <>
          {fields.map(field => (
            <label key={field.key} className="local-live-field">
              <span className="meta">{field.label}</span>
              <input value={shown(field.key)} spellCheck={false} onChange={e => setValues(v => ({ ...v, [field.key]: e.target.value }))} />
              <span className="meta settings-caption">{field.help}</span>
            </label>
          ))}
          {fields.length ? (
            <div className="local-live-buttons">
              <button
                className="primary"
                disabled={busy || !changed.length}
                onClick={() =>
                  void run(async () => {
                    await saveFields(http, name, changed, values)
                    setValues({})
                  })
                }
              >
                {t('Save')}
              </button>
            </div>
          ) : null}
          <label className="local-live-field">
            <span className="meta">
              {t('API key')} · {keySet ? t('Set') : t('Not set')}
            </span>
            <span className="hermes-speech-key">
              <input type="password" value={key} placeholder={keySet ? t('Replace key') : t("Paste the service's key")} spellCheck={false} onChange={e => setKey(e.target.value)} />
              <button
                className="secondary"
                disabled={busy || !key.trim()}
                onClick={() =>
                  void run(async () => {
                    await saveFields(http, name, [keyField], { [keyField.key]: key.trim() })
                    setKey('')
                  })
                }
              >
                {t('Save Key')}
              </button>
            </span>
            <span className="meta settings-caption">{t('Used only for this service. Going back to OpenAI takes it out.')}</span>
          </label>
          <label className="local-live-field">
            <span className="meta">{t('Sample rate')}</span>
            <Select
              value={rate}
              disabled={busy}
              aria-label={t('Sample rate')}
              onChange={picked => void run(() => saveFields(http, name, [rateField], { [rateField.key]: picked }))}
            >
              {/* A rate saved outside the list shows as itself. */}
              {(SAMPLE_RATES.includes(rate) ? SAMPLE_RATES : [...SAMPLE_RATES, rate]).map(r => (
                <option key={r} value={r}>
                  {sampleRateTitle(r)}
                </option>
              ))}
            </Select>
            <span className="meta settings-caption">{t("The rate the service streams speech at. If replies sound slow and deep, or fast and high, it doesn't match.")}</span>
          </label>
          {preset?.id === 'fish' ? <p className="meta settings-caption">{t("Your voice's ID is on its page on fish.audio. Your key is under API Keys there.")}</p> : null}
        </>
      ) : null}
      {error ? <p className="meta settings-caption voice-call-problem">{error}</p> : null}
    </div>
  )
}

/**
 * The voice this computer speaks the app's language with: automatic (the
 * system's default for it) or one of its installed voices, with a preview.
 * Kept per language on this computer, as the phone's iPhone voice pick.
 */
function ComputerVoicePick() {
  const lang = language()
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>(() => window.speechSynthesis.getVoices())
  const [pick, setPick] = useState(() => computerVoicePick(lang))
  const [playing, setPlaying] = useState(false)
  const stop = useRef<(() => void) | null>(null)
  useEffect(() => {
    // The system lists its voices late, and again when one is installed.
    const changed = () => setVoices(window.speechSynthesis.getVoices())
    window.speechSynthesis.addEventListener('voiceschanged', changed)
    return () => {
      window.speechSynthesis.removeEventListener('voiceschanged', changed)
      stop.current?.()
    }
  }, [])
  useEffect(() => setPick(computerVoicePick(lang)), [lang])
  const listed = voicesFor(voices, lang)
  const automatic = chooseVoice(voices, lang, '')
  // A picked voice that's gone (uninstalled) shows as automatic.
  const shown = listed.some(v => v.voiceURI === pick) ? pick : ''
  const preview = () => {
    if (playing) {
      stop.current?.()
      return
    }
    stopReading()
    const spoken = speakOnComputer(t('Hi, this is how I sound when I read your replies.'), shown || undefined, readAloudSpeed())
    stop.current = spoken.stop
    setPlaying(true)
    void spoken.done.catch(() => undefined).finally(() => {
      stop.current = null
      setPlaying(false)
    })
  }
  return (
    <>
      <label className="voice-mode-pick">
        <span className="meta">{t('Voice')}</span>
        <Select
          className="language-select"
          value={shown}
          aria-label={t('Voice')}
          onChange={picked => {
            stop.current?.()
            setComputerVoicePick(lang, picked)
            setPick(picked)
          }}
        >
          <option value="">{automatic ? t('Automatic ({voice})', { voice: automatic.name }) : t('Automatic')}</option>
          {listed.map(v => (
            <option key={v.voiceURI} value={v.voiceURI}>
              {listed.some(o => o !== v && o.name === v.name) ? `${v.name} (${v.lang})` : v.name}
            </option>
          ))}
        </Select>
      </label>
      <div className="local-live-buttons">
        <button className="secondary" disabled={!voices.length} onClick={preview}>
          {playing ? t('Stop') : t('Preview')}
        </button>
      </div>
      <p className="meta settings-caption">
        {listed.length
          ? t('The voices this computer shares with apps for the app’s language. To add better ones: on a Mac, System Settings › Accessibility › Spoken Content › System voice › Manage Voices; on Windows, Settings › Time & language › Speech, then restart CollaborativeIA.')
          : t('This computer shares no voice for the app’s language, so the system’s default speaks. Add one: on a Mac, System Settings › Accessibility › Spoken Content › System voice › Manage Voices; on Windows, Settings › Time & language › Speech, then restart CollaborativeIA.')}
      </p>
    </>
  )
}

/** What Speaks with is set to now, for the rows that open it; asks Hermes again when `version` changes. */
export function useSpeaksWithTitle(profile: string | undefined, version: unknown): string {
  const [config, setConfig] = useState<Record<string, unknown> | null>(null)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    let live = true
    setConfig(null)
    setFailed(false)
    readConfig(http, profile || 'default').then(
      loaded => live && setConfig(loaded),
      () => live && setFailed(true)
    )
    return () => {
      live = false
    }
  }, [profile, version])
  const output = speechOutput(profile)
  // Hermes' speech may be aimed at a service: until its config answers, the row doesn't guess.
  if (output === 'hermes' && !config && !failed) return t('Checking…')
  return speaksWithTitle(speaksWith(output, config))
}
