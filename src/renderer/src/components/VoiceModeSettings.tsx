import { gptLiveMemory } from '../state/gptLiveMemory'
import { useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { useKeptStatus } from '../state/useKeptStatus'
import { modesWithCurrent, useVoiceModeChoices, voiceModeCheckMessage } from '../state/voiceModeAvailability'
import { locale, t } from '@shared/i18n'
import {
  API_VOICES,
  LIMIT_CHOICES,
  PLAN_VOICES,
  STATUS_PATH,
  apiLimitMinutes,
  gptLiveVoice,
  isCustomVoice,
  limitTitle,
  setApiLimitMinutes,
  setGptLiveVoice,
  voiceName,
  availability,
  billingBadge,
  gptLiveBilling,
  isMetered,
  setGptLiveBilling,
  setSendsPersona,
  setVoiceMode,
  VOICE_MODE_EVENT,
  VOICE_MODES,
  sendsPersona,
  voiceMode,
  voiceModeTitle,
  withProfile,
  type Availability,
  type Billing,
  type VoiceMode
} from '../state/gptLive'
import {
  STATUS_PATH as GROK_STATUS_PATH,
  availability as grokAvailability,
  grokSendsMemory,
  grokSendsPersona,
  setGrokSendsMemory,
  setGrokSendsPersona,
  packGrokLine,
  unpackGrokLine,
  via,
  type Availability as GrokAvailability
} from '../state/grokLive'
import { savesCalls, setSavesCalls } from '../state/voiceSave'
import { isLive } from '../state/consent'
import { ProviderConsentRow } from './ProviderConsent'
import { LocalLiveSettings } from './LocalLiveSettings'
import {
  DEFAULT_VOICE as QWEN_DEFAULT_VOICE,
  TOKEN_PLAN_VOICE as QWEN_TOKEN_PLAN_VOICE,
  STATUS_PATH as QWEN_STATUS_PATH,
  availability as qwenAvailability,
  qwenSendsMemory,
  qwenSendsPersona,
  qwenVoice,
  setQwenSendsMemory,
  setQwenSendsPersona,
  setQwenVoice,
  validVoice,
  type Availability as QwenAvailability
} from '../state/qwenLive'
import {
  searchMode,
  setSearchMode,
  type SearchMode,
  STATUS_PATH as GEMINI_STATUS_PATH,
  VOICES as GEMINI_VOICES,
  availability as geminiAvailability,
  geminiSendsMemory,
  geminiSendsPersona,
  geminiThinkingChoice,
  geminiVoice,
  setGeminiSendsMemory,
  setGeminiSendsPersona,
  setGeminiThinking,
  setGeminiVoice,
  type ThinkingChoice,
  type Availability as GeminiAvailability
} from '../state/geminiLive'
import { ask } from '../state/dialogs'
import { Select } from './Select'
import { LiveCallStyleSettings } from './LiveCallStyleSettings'
import { Icon } from './icons'
import { continuousConversation, pushToTalk, setContinuousConversation, setPushToTalk, setTurnPause, turnPause, type TurnPause } from '../state/classicVoice'
import { ScopeNote } from './SettingsScope'
import { speaksWithScope } from '../state/settingsScope'

/** A row that opens a page under Voice (Listens with, Speaks with), naming what it's set to. */
export function VoiceLink({ label, detail, setting, onOpen }: { label: string; detail: string; setting: string; onOpen: () => void }) {
  return (
    <button className="voice-link" data-setting={setting} onClick={onOpen}>
      <span>{label}</span>
      <span className="voice-link-detail">
        <span className="meta">{detail}</span>
        <Icon name="chevron" />
      </span>
    </button>
  )
}

/** The voice picker's last choice, which opens a field for the voice's ID. */
const CUSTOM_VOICE = 'custom'
const customVoiceTyped = (voice: string): string | null => (isCustomVoice(voice) ? voice : null)

/**
 * Settings > Voice's mode and its own settings, after the phone's (layout A,
 * hermes-conduit#3724): in Classic, Listens with and Speaks with each open a
 * page of their own.
 */
export function VoiceModeSettings({
  host,
  profile,
  speaksWith,
  onOpen
}: {
  host?: string
  profile?: string
  /** What Speaks with is set to, in a word or two. */
  speaksWith: string
  onOpen: (page: 'listens' | 'speaks') => void
}) {
  const [selectedMode, setSelectedMode] = useState<VoiceMode>(voiceMode)
  const [setupMode, setSetupMode] = useState<VoiceMode | null>(null)
  const mode = setupMode ?? selectedMode
  const [geminiSearch, setGeminiSearch] = useState<SearchMode>(() => searchMode('gemini'))
  const [qwenSearch, setQwenSearch] = useState<SearchMode>(() => searchMode('qwen'))
  const [billing, setBilling] = useState<Billing>(gptLiveBilling)
  const choices = useVoiceModeChoices(host, profile, billing)
  const shownModes = modesWithCurrent(choices.modes, selectedMode)
  // While the first check runs every engine would read as "to set up".
  const otherModes = choices.checking ? [] : VOICE_MODES.filter(choice => !shownModes.includes(choice))
  const check = voiceModeCheckMessage(choices)
  const status = useKeptStatus<Availability>(mode === 'gpt', withProfile(STATUS_PATH, profile), body => availability(body, billing), { timeout: 12_000, variant: billing })
  const [voice, setVoice] = useState(() => gptLiveVoice(gptLiveBilling()))
  /** The custom voice's ID as typed; null while a listed voice is picked. */
  const [typedVoice, setTypedVoice] = useState(() => customVoiceTyped(gptLiveVoice(gptLiveBilling())))
  const [limit, setLimit] = useState(apiLimitMinutes)
  const sharing = useMemo(() => gptLiveMemory(host ?? '', profile), [host, profile])
  const memory = useSyncExternalStore(sharing.subscribe, sharing.read)
  const [persona, setPersona] = useState(sendsPersona)
  const [saveCalls, setSaveCalls] = useState(savesCalls)
  const [holdToTalk, setHoldToTalk] = useState(pushToTalk)
  const [pause, setPause] = useState(turnPause)
  const [continuous, setContinuous] = useState(continuousConversation)
  const [geminiMemory, setGeminiMemory] = useState(geminiSendsMemory)
  const [geminiPersona, setGeminiPersona] = useState(geminiSendsPersona)
  const [geminiPick, setGeminiPick] = useState(geminiVoice)
  const [geminiThinks, setGeminiThinks] = useState(geminiThinkingChoice)
  const geminiStatus = useKeptStatus<GeminiAvailability>(mode === 'gemini', withProfile(GEMINI_STATUS_PATH, profile), geminiAvailability, { timeout: 12_000 })

  const [qwenMemory, setQwenMemory] = useState(qwenSendsMemory)
  const [qwenPersona, setQwenPersona] = useState(qwenSendsPersona)
  const [qwenPick, setQwenPick] = useState(qwenVoice)
  const qwenStatus = useKeptStatus<QwenAvailability>(mode === 'qwen', withProfile(QWEN_STATUS_PATH, profile), qwenAvailability, { timeout: 12_000 })

  const [grokMemory, setGrokMemory] = useState(grokSendsMemory)
  const [grokPersona, setGrokPersona] = useState(grokSendsPersona)
  const grokStatus = useKeptStatus<GrokAvailability>(mode === 'grok', withProfile(GROK_STATUS_PATH, profile), grokAvailability, {
    timeout: 30_000,
    pack: packGrokLine,
    unpack: unpackGrokLine
  })



  useEffect(() => {
    const changed = () => {
      setSelectedMode(voiceMode())
      setSetupMode(null)
    }
    window.addEventListener(VOICE_MODE_EVENT, changed)
    return () => window.removeEventListener(VOICE_MODE_EVENT, changed)
  }, [])
  const choose = (next: VoiceMode) => {
    setSetupMode(null)
    setSelectedMode(next)
    setVoiceMode(next)
  }
  const pay = async (next: Billing) => {
    // As on the phone: the API key and Nous credits are billed by call time, so each is asked first.
    if (
      next === 'api' &&
      !(await ask(
        `${t('Bill GPT-Live to the API key?')}\n\n${t("GPT-Live calls will use your Hermes server's OpenAI API key, which OpenAI bills per minute of call time, separately from any ChatGPT plan. Your Hermes server has to allow it too (voice.gpt_live.conduit_api_billing in the profile's config).")}`
      ))
    )
      return
    if (
      next === 'nous' &&
      !(await ask(
        `${t('Bill GPT-Live to Nous credits?')}\n\n${t("GPT-Live calls will use the Nous credits of the account your Hermes server is signed in to, billed per second of call time, separately from any ChatGPT plan. Your Hermes server has to allow it too (voice.gpt_live.conduit_nous_billing in the profile's config).")}`
      ))
    )
      return
    setBilling(next)
    setVoice(gptLiveVoice(next))
    setTypedVoice(customVoiceTyped(gptLiveVoice(next)))
    setGptLiveBilling(next)
  }

  return (
    <div className="voice-mode-settings">
      <span className="meta">{t('Voice mode')}</span>
      <div className="segmented" data-setting="voice.mode" role="group" aria-label={t('Voice mode')}>
        {shownModes.map(choice => (
          <button key={choice} aria-pressed={selectedMode === choice} onClick={() => choose(choice)}>
            {voiceModeTitle(choice)}
          </button>
        ))}
      </div>
      {check ? <p className="meta settings-caption" role="status">{check}</p> : null}
      {otherModes.length ? (
        <details>
          <summary>{t('Set up')}</summary>
          <div className="segmented" role="group" aria-label={t('Set up')}>
            {otherModes.map(choice => (
              <button key={choice} aria-pressed={setupMode === choice} onClick={() => setSetupMode(choice)}>
                {voiceModeTitle(choice)}
              </button>
            ))}
          </div>
        </details>
      ) : null}
      {mode === 'gemini' ? (
        <>
          <p
            className={`meta settings-caption${geminiStatus && geminiStatus !== 'checking' && (geminiStatus === 'missing' || !geminiStatus.ok) ? ' voice-call-problem' : ''}`}
          >
            {geminiStatus === 'checking'
              ? t('Checking…')
              : geminiStatus === 'missing'
                ? t('Install or update the Hermes notifier plugin on your Hermes server.')
                : geminiStatus?.ok
                  ? t('Available ({model})', { model: geminiStatus.model.replace(/^models\//, '') })
                  : geminiStatus
                    ? geminiStatus.reason === 'no_api_key'
                      ? t('Add a Gemini API key on your Hermes server.')
                      : geminiStatus.reason
                        ? t('Gemini Live is not available on this Hermes server: {reason}', { reason: geminiStatus.reason })
                        : t('Gemini Live is not available on this Hermes server.')
                    : null}
          </p>
          <label className="voice-mode-pick" data-setting="voice.liveVoice">
            <span className="meta">{t('Voice')}</span>
            <Select
              value={geminiPick}
              onChange={picked => {
                setGeminiPick(picked)
                setGeminiVoice(picked)
              }}
            >
              <option value="">{t('Gemini default')}</option>
              {GEMINI_VOICES.map(([name, style]) => (
                <option key={name} value={name}>
                  {`${name} · ${style()}`}
                </option>
              ))}
              {geminiPick && !GEMINI_VOICES.some(([name]) => name === geminiPick) ? <option value={geminiPick}>{geminiPick}</option> : null}
            </Select>
          </label>
          <p className="meta settings-caption">{t('The voice Gemini speaks with. Applies to the next conversation.')}</p>
          <label className="voice-mode-pick" data-setting="voice.geminiThinking">
            <span className="meta">{t('Thinking')}</span>
            <Select
              value={geminiThinks}
              onChange={picked => {
                const next = picked as ThinkingChoice
                setGeminiThinks(next)
                setGeminiThinking(next)
              }}
            >
              <option value="OFF">{t('Off')}</option>
              <option value="LOW">{t('Low')}</option>
              <option value="MEDIUM">{t('Medium')}</option>
              <option value="HIGH">{t('High')}</option>
            </Select>
          </label>
          <p className="meta settings-caption">
            {t(
              'Lets Gemini think before it answers, so it hands more of your requests to Hermes and does better at tasks with several steps. Higher levels think longer, so replies take a little longer to start. Off answers fastest. Applies to the next conversation.'
            )}
          </p>
          <label className="voice-mode-pick" data-setting="voice.webLookups">
            <span className="meta">{t('Web lookups')}</span>
            <Select
              value={geminiSearch}
              onChange={picked => {
                const next = picked as SearchMode
                setGeminiSearch(next)
                setSearchMode('gemini', next)
              }}
            >
              <option value="automatic">{t('Automatic')}</option>
              <option value="hermes">{t('Hermes web search')}</option>
              <option value="google">{t('Google Search')}</option>
              <option value="off">{t('Off')}</option>
            </Select>
          </label>
          <p className="meta settings-caption">
            {t(
              'How Gemini answers quick questions like weather or news. Hermes web search uses the search your Hermes server is set up with (SearXNG, Firecrawl…). Google Search has its own quota on your Gemini key. Automatic uses Hermes when it has a search set up, otherwise Google. Applies to the next conversation.'
            )}
          </p>
          <label className="toggle" data-setting="voice.liveMemory">
            <input
              type="checkbox" role="switch"
              checked={geminiMemory}
              onChange={e => {
                setGeminiMemory(e.target.checked)
                setGeminiSendsMemory(e.target.checked)
              }}
            />
            {t('Use Hermes memory')}
          </label>
          <p className="meta settings-caption">
            {t(
              'Gemini gets what your Hermes agent remembers about you, from whichever memory Hermes is set up with, and can search it for more. That memory is sent to Google with the conversation. Applies to the next conversation.'
            )}
          </p>
          <label className="toggle" data-setting="voice.livePersonality">
            <input
              type="checkbox" role="switch"
              checked={geminiPersona}
              onChange={e => {
                setGeminiPersona(e.target.checked)
                setGeminiSendsPersona(e.target.checked)
              }}
            />
            {t('Use Hermes personality')}
          </label>
          <p className="meta settings-caption">
            {t(
              "Gemini talks with the personality in this profile's SOUL.md, without reading out actions or emoji. SOUL.md is sent to Google with the conversation. Applies to the next conversation."
            )}
          </p>
        </>
      ) : null}
      {mode === 'qwen' ? (
        <>
          <p
            className={`meta settings-caption${qwenStatus && qwenStatus !== 'checking' && (qwenStatus === 'missing' || !qwenStatus.ok) ? ' voice-call-problem' : ''}`}
          >
            {qwenStatus === 'checking'
              ? t('Checking…')
              : qwenStatus === 'missing'
                ? t('Install or update the Hermes notifier plugin on your Hermes server.')
                : qwenStatus?.ok
                  ? t('Available ({model})', { model: qwenStatus.model })
                  : qwenStatus
                    ? qwenStatus.reason === 'no_api_key'
                      ? t('Add a Qwen API key')
                      : qwenStatus.reason
                        ? t('Qwen Live is not available on this Hermes server: {reason}', { reason: qwenStatus.reason })
                        : t('Qwen Live is not available on this Hermes server.')
                    : null}
          </p>
          <label className="voice-mode-pick" data-setting="voice.liveVoice">
            <span className="meta">{t('Voice')}</span>
            <input
              type="text"
              value={qwenPick}
              placeholder={qwenStatus && qwenStatus !== 'checking' && qwenStatus !== 'missing' && qwenStatus.ok && qwenStatus.tokenPlan ? QWEN_TOKEN_PLAN_VOICE : QWEN_DEFAULT_VOICE}
              spellCheck={false}
              aria-invalid={!!qwenPick.trim() && !validVoice(qwenPick.trim())}
              onChange={e => {
                setQwenPick(e.target.value)
                const typed = e.target.value.trim()
                if (!typed || validVoice(typed)) setQwenVoice(typed)
              }}
            />
          </label>
          <p className="meta settings-caption">
            {t('The voice Qwen speaks with. Applies to the next conversation.')}{' '}
            {t("On a Bailian (百炼) Token Plan, Qwen speaks the plan's own voices (longanqian unless your Hermes server sets another) and sees no pictures. If the plan can't give a short-lived credential, this computer uses the plan key for the call.")}
          </p>
          <div className="voice-mode-pick" data-setting="voice.webLookups">
            <span className="meta">{t('Web lookups')}</span>
            <Select segments aria-label={t('Web lookups')}
              value={qwenSearch}
              onChange={picked => {
                const next = picked as SearchMode
                setQwenSearch(next)
                setSearchMode('qwen', next)
              }}
            >
              <option value="automatic">{t('Automatic')}</option>
              <option value="hermes">{t('Hermes web search')}</option>
              <option value="off">{t('Off')}</option>
            </Select>
          </div>
          <p className="meta settings-caption">{t('Qwen uses Hermes web search. Native search is disabled while function tools are enabled.')}</p>
          <label className="toggle" data-setting="voice.liveMemory">
            <input
              type="checkbox" role="switch"
              checked={qwenMemory}
              onChange={e => {
                setQwenMemory(e.target.checked)
                setQwenSendsMemory(e.target.checked)
              }}
            />
            {t('Use Hermes memory')}
          </label>
          <p className="meta settings-caption">
            {t(
              'Qwen gets what your Hermes agent remembers about you, from whichever memory Hermes is set up with, and can search it for more. That memory is sent to Alibaba Cloud with the conversation. Applies to the next conversation.'
            )}
          </p>
          <label className="toggle" data-setting="voice.livePersonality">
            <input
              type="checkbox" role="switch"
              checked={qwenPersona}
              onChange={e => {
                setQwenPersona(e.target.checked)
                setQwenSendsPersona(e.target.checked)
              }}
            />
            {t('Use Hermes personality')}
          </label>
          <p className="meta settings-caption">
            {t(
              "Qwen talks with the personality in this profile's SOUL.md, without reading out actions or emoji. SOUL.md is sent to Alibaba Cloud with the conversation. Applies to the next conversation."
            )}
          </p>
        </>
      ) : null}
      {mode === 'grok' ? (
        <>
          <p
            className={`meta settings-caption${grokStatus && grokStatus !== 'checking' && (grokStatus === 'missing' || !grokStatus.ok) ? ' voice-call-problem' : ''}`}
          >
            {grokStatus === 'checking'
              ? t('Checking…')
              : grokStatus === 'missing'
                ? t('Install or update the Hermes notifier plugin on your Hermes server.')
                : grokStatus?.ok
                  ? grokStatus.voice
                    ? t('Available ({model}, voice {voice}, via {via})', { model: grokStatus.model, voice: grokStatus.voice, via: via(grokStatus.auth) })
                    : t('Available ({model}, via {via})', { model: grokStatus.model, via: via(grokStatus.auth) })
                  : grokStatus
                    ? grokStatus.reason
                      ? t('Grok Live is not available on this Hermes server: {reason}', { reason: grokStatus.reason })
                      : t('Grok Live is not available on this Hermes server.')
                    : null}
          </p>
          <p className="meta settings-caption">{t("The voice and model are set on your Hermes server (voice.grok_live in the profile's config).")}</p>
          <label className="toggle" data-setting="voice.liveMemory">
            <input
              type="checkbox" role="switch"
              checked={grokMemory}
              onChange={e => {
                setGrokMemory(e.target.checked)
                setGrokSendsMemory(e.target.checked)
              }}
            />
            {t('Use Hermes memory')}
          </label>
          <p className="meta settings-caption">
            {t(
              'Grok Live gets what your Hermes agent remembers about you. That memory is sent to xAI with the conversation. Applies to the next conversation.'
            )}
          </p>
          <label className="toggle" data-setting="voice.livePersonality">
            <input
              type="checkbox" role="switch"
              checked={grokPersona}
              onChange={e => {
                setGrokPersona(e.target.checked)
                setGrokSendsPersona(e.target.checked)
              }}
            />
            {t('Use Hermes personality')}
          </label>
          <p className="meta settings-caption">
            {t(
              "Grok Live talks with the personality in this profile's SOUL.md. SOUL.md is sent to xAI with the conversation. Applies to the next conversation."
            )}
          </p>
        </>
      ) : null}
      {mode === 'gpt' ? (
        <>
          <span className="meta">{t('Billing')}</span>
          <div className="segmented" data-setting="voice.gptBilling" role="group" aria-label={t('Billing')}>
            {(['subscription', 'api', 'nous'] as const).map(choice => (
              <button key={choice} aria-pressed={billing === choice} onClick={() => pay(choice)}>
                {billingBadge(choice)}
              </button>
            ))}
          </div>
          <p className="meta settings-caption">
            {billing === 'api'
              ? t(
                  "Bills your Hermes server's OpenAI API key per minute of call time, separately from any ChatGPT plan. The call screen shows which one a call is on."
                )
              : billing === 'nous'
                ? t('Bills the Nous credits of the account your Hermes server is signed in to, per second of call time, for every GPT-Live call on this computer, calls from Hermes included. The call screen shows what a call is billed to. A failed call never moves to another billing.')
                : t('Bills the ChatGPT subscription your Hermes server is signed in to. A call never moves to the API key on its own.')}
          </p>
          <label className="voice-mode-pick" data-setting="voice.liveVoice">
            <span className="meta">{t('Voice')}</span>
            <Select
              value={typedVoice === null ? voice : CUSTOM_VOICE}
              onChange={picked => {
                // Its voice changes once an ID is typed.
                if (picked === CUSTOM_VOICE) return setTypedVoice(customVoiceTyped(voice) ?? '')
                setTypedVoice(null)
                setVoice(picked)
                setGptLiveVoice(billing, picked)
              }}
            >
              <option value="">{t('Server default')}</option>
              {isMetered(billing)
                ? API_VOICES.map(name => (
                    <option key={name} value={name}>
                      {voiceName(name)}
                    </option>
                  ))
                : PLAN_VOICES.map(v => (
                    <option key={v.name} value={v.name}>
                      {`${voiceName(v.name)} · ${v.style()}`}
                    </option>
                  ))}
              {voice && !isCustomVoice(voice) && !(isMetered(billing) ? API_VOICES.includes(voice) : PLAN_VOICES.some(v => v.name === voice)) ? (
                <option value={voice}>{voice}</option>
              ) : null}
              {/* Custom voices belong to an OpenAI account, which Nous credits don't use. */}
              {billing === 'nous' ? null : <option value={CUSTOM_VOICE}>{t('Custom voice…')}</option>}
            </Select>
          </label>
          {typedVoice !== null ? (
            <>
              <label className="voice-mode-pick">
                <span className="meta">{t('Voice ID')}</span>
                <input
                  type="text"
                  value={typedVoice}
                  placeholder="voice_…"
                  spellCheck={false}
                  aria-invalid={!!typedVoice.trim() && !isCustomVoice(typedVoice.trim())}
                  onChange={e => {
                    setTypedVoice(e.target.value)
                    const typed = e.target.value.trim()
                    if (typed && !isCustomVoice(typed)) return
                    setVoice(typed)
                    setGptLiveVoice(billing, typed)
                  }}
                />
              </label>
              <p className="meta settings-caption">
                {t('The ID of a voice you made in your OpenAI account, which starts with voice_. Your ChatGPT plan may not offer it: use the API key then. Needs the latest CollaborativeIA plugin on your Hermes server.')}
              </p>
            </>
          ) : null}
          <p className="meta settings-caption">
            {billing === 'api'
              ? t(
                  "The voice GPT-Live speaks with on the API key. Server default uses voice.gpt_live.voice in the profile's config. Applies to the next conversation."
                )
              : billing === 'nous'
                ? t(
                    "The voice GPT-Live speaks with on Nous credits. Server default uses voice.gpt_live.voice in the profile's config. Applies to the next conversation."
                  )
                : t(
                  "The voice GPT-Live speaks with. Server default uses the voice set on your Hermes server (voice.gpt_live in the profile's config). The model is set there too. Applies to the next conversation."
                )}
          </p>
          {isMetered(billing) ? (
            <>
              <label className="voice-mode-pick" data-setting="voice.gptLimit">
                <span className="meta">{t('Time limit per call')}</span>
                <Select
                  value={limit}
                  onChange={picked => {
                    setLimit(Number(picked))
                    setApiLimitMinutes(Number(picked))
                  }}
                >
                  {(LIMIT_CHOICES.includes(limit) ? LIMIT_CHOICES : [limit, ...LIMIT_CHOICES]).map(minutes => (
                    <option key={minutes} value={minutes}>
                      {limitTitle(minutes, locale())}
                    </option>
                  ))}
                </Select>
              </label>
              <p className="meta settings-caption">{billing === 'nous' ? t('A call on Nous credits says goodbye and ends when it reaches this limit.') : t('An API-key call says goodbye and ends when it reaches this limit.')}</p>
            </>
          ) : null}
          <p className={`meta settings-caption${status && status !== 'checking' && (status === 'missing' || !status.ok) ? ' voice-call-problem' : ''}`}>
            {status === 'checking'
              ? t('Checking…')
              : status === 'missing'
                ? t('Install or update the Hermes notifier plugin on your Hermes server.')
                : status?.ok
                  ? `${t('Ready')} · ${status.model}`
                  : status
                    ? status.reason
                      ? status.whole ? status.reason : t('GPT-Live is not available on this Hermes server: {reason}', { reason: status.reason })
                      : t('GPT-Live is not available on this Hermes server.')
                    : null}
          </p>
          <label className="voice-mode-pick" data-setting="voice.liveMemory">
            <span className="meta">{t('Use Hermes memory')}</span>
            <Select disabled={!host} value={memory} onChange={value => sharing.set(value === 'automatic' || value === 'startup' ? value : 'off')}>
              <option value="off">{t('Off')}</option>
              <option value="startup">{t('At start only')}</option>
              <option value="automatic">{t('Automatic')}</option>
            </Select>
          </label>
          <p className="meta settings-caption">
            {t('GPT-Live shares this profile’s memory with OpenAI at call start. Automatic also searches Hermes memory using your speech and shares matches with OpenAI. Turning on searches takes effect on the next new call, not on reconnect. Turning them off stops them immediately.')}
          </p>
          <label className="toggle" data-setting="voice.livePersonality">
            <input
              type="checkbox" role="switch"
              checked={persona}
              onChange={e => {
                setPersona(e.target.checked)
                setSendsPersona(e.target.checked)
              }}
            />
            {t('Use Hermes personality')}
          </label>
          <p className="meta settings-caption">
            {t(
              "GPT-Live talks with the personality in this profile's SOUL.md. SOUL.md is sent to OpenAI with the conversation. Applies to the next conversation."
            )}
          </p>
        </>
      ) : null}
      {mode === 'classic' ? (
        <>
          <VoiceLink label={t('Listens with')} detail={t('Hermes’ speech providers')} setting="voice.listensWith" onOpen={() => onOpen('listens')} />
          <ScopeNote setting="voice.listensWith" />
          <VoiceLink label={t('Speaks with')} detail={speaksWith} setting="voice.speaksWith" onOpen={() => onOpen('speaks')} />
          <ScopeNote setting="voice.speaksWith" scope={speaksWithScope(profile)} />
          <label className="toggle" data-setting="voice.pushToTalk">
            <input
              type="checkbox" role="switch"
              checked={holdToTalk}
              onChange={e => {
                setHoldToTalk(e.target.checked)
                setPushToTalk(e.target.checked)
              }}
            />
            {t('Push to talk')}
          </label>
          <p className="meta settings-caption">
            {t('Hold the microphone button while you speak and let go to send, so pauses never end your turn. Slide off before letting go to cancel. Pressing while Hermes speaks stops the reply. Applies to the next call, on this computer.')}
          </p>
          <div className="voice-mode-pick" data-setting="voice.turnPause">
            <span className="meta">{t('Pause before sending')}</span>
            <Select segments aria-label={t('Pause before sending')}
              value={pause}
              disabled={holdToTalk}
              onChange={picked => {
                const next = picked as TurnPause
                setPause(next)
                setTurnPause(next)
              }}
            >
              <option value="standard">{t('Standard')}</option>
              <option value="longer">{t('Longer')}</option>
              <option value="longest">{t('Longest')}</option>
            </Select>
          </div>
          <p className="meta settings-caption">
            {holdToTalk
              ? t('Not used while push to talk is on: letting go of the button sends.')
              : t('How long you can pause to think before CollaborativeIA sends what you said: about 1 second, 3.5 or 5. Applies to the next call, on this computer.')}
          </p>
          <label className="toggle" data-setting="voice.continuous">
            <input
              type="checkbox" role="switch"
              checked={continuous}
              disabled={holdToTalk}
              onChange={e => {
                setContinuous(e.target.checked)
                setContinuousConversation(e.target.checked)
              }}
            />
            {t('Continuous Conversation')}
          </label>
          <p className="meta settings-caption">
            {holdToTalk
              ? t('Not used while push to talk is on: each turn starts when you hold the button.')
              : t('CollaborativeIA listens again after each reply. When off, the call stays open and you press Listen to start your next turn. Applies to the next call, on this computer.')}
          </p>
        </>
      ) : null}
      {mode === 'local' ? <LocalLiveSettings profile={profile} /> : null}
      {isLive(mode) ? <ProviderConsentRow mode={mode} /> : null}
      {mode !== 'classic' ? (
        <>
          <label className="toggle" data-setting="voice.saveCalls">
            <input
              type="checkbox" role="switch"
              checked={saveCalls}
              onChange={e => {
                setSaveCalls(e.target.checked)
                setSavesCalls(e.target.checked)
              }}
            />
            {t('Save calls to Sessions')}
          </label>
          <p className="meta settings-caption">
            {t(
              "Each call's transcript is saved to your Hermes server's history and shows under Voice in Sessions, where you can read it or resume the call. When a chat called you, or a call from a long chat ran in a side chat, the save also hands that chat what you said after its last request. Off: no transcript is saved and the chat gets no recap after you hang up, though requests and answers sent during the call still go through. Needs an up-to-date Hermes notifier plugin. Shared by every live voice mode. Applies to the next conversation."
            )}
          </p>
          <LiveCallStyleSettings mode={mode} profile={profile} />
        </>
      ) : null}
    </div>
  )
}
