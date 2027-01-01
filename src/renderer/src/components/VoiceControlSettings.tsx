import { useState } from 'react'
import { t } from '@shared/i18n'
import type { PcControlState } from '@shared/ipc'
import { keepVoiceAnswers, keepVoiceSpeech, voiceAnswers, voiceSpeech, type VoiceAnswers, type VoiceSpeech } from '../state/voiceControlPrefs'
import { HotkeySetting } from './HotkeySetting'
import { Select } from './Select'
import { SpeechModel } from './SpeechModel'

/** Settings › Keys & Quick Ask › Voice Control: its key, who turns speech into words, and what it says back. */
export function VoiceControlSettings({ pc }: { pc: PcControlState | null }) {
  const [speech, setSpeech] = useState(voiceSpeech)
  const [answers, setAnswers] = useState(voiceAnswers)
  return (
    <section className="settings-group">
      <h2>{t('Voice Control')}</h2>
      <dl className="settings-card voice-control-settings">
        <HotkeySetting which="voiceControl" />
        {pc && !(pc.on && pc.driver === 'ready') ? (
          <>
            <dt>{t('Scrolling')}</dt>
            <dd>
              <p className="meta">
                {pc.driver === 'unsupported'
                  ? t('Control from Hermes isn’t available on this computer.')
                  : t('Scrolling other apps needs Control from Hermes, under Browser & this computer. You don’t need to allow any agents.')}
              </p>
            </dd>
          </>
        ) : null}
        <dt data-setting="keys.voiceSpeech">{t('Speech recognition')}</dt>
        <dd>
          <Select
            value={speech}
            onChange={value => {
              keepVoiceSpeech(value as VoiceSpeech)
              setSpeech(value as VoiceSpeech)
            }}
            aria-label={t('Speech recognition')}
          >
            <option value="hermes">{t('Hermes dictation')}</option>
            <option value="local">{t('Only on this computer')}</option>
          </Select>
          <p className="meta">
            {speech === 'local'
              ? t('Your voice never leaves this computer. If offline speech can’t run, nothing is sent instead.')
              : t('Your Hermes turns speech into words, as in every dictation. Audio goes to it while CollaborativeIA listens.')}
          </p>
          {speech === 'local' ? (
            <div className="voice-mode-settings">
              <SpeechModel />
            </div>
          ) : null}
        </dd>
        <dt data-setting="keys.voiceAnswers">{t('Spoken answers')}</dt>
        <dd>
          <Select
            value={answers}
            onChange={value => {
              keepVoiceAnswers(value as VoiceAnswers)
              setAnswers(value as VoiceAnswers)
            }}
            aria-label={t('Spoken answers')}
          >
            <option value="reader">{t('When a screen reader is on')}</option>
            <option value="always">{t('Always')}</option>
            <option value="sounds">{t('Sounds only')}</option>
            <option value="off">{t('Off')}</option>
          </Select>
        </dd>
      </dl>
    </section>
  )
}
