import { useEffect, useState } from 'react'
import { language, t } from '@shared/i18n'
import type { WakeModelsState } from '../../../shared/ipc'
import { modelLangFor } from '../state/wakeSettings'
import { Select } from './Select'

const megabytes = (bytes: number) => Math.max(1, Math.round(bytes / 1_000_000))

/**
 * The offline speech model on this computer: its language, its download and Remove. One model serves the wake phrase
 * and Voice Control, so both settings draw this.
 */
export function SpeechModel() {
  const [models, setModels] = useState<WakeModelsState | null>(null)
  const [lang, setLang] = useState<string | null>(null)
  useEffect(() => {
    let live = true
    const take = (state: WakeModelsState) => live && setModels(state)
    void window.conduit.wake.models().then(take, () => undefined)
    const off = window.conduit.wake.onModels(take)
    return () => {
      live = false
      off()
    }
  }, [])
  const choices = models?.choices ?? null
  const picked = lang ?? models?.installed?.lang ?? (choices ? modelLangFor(language(), choices) : null) ?? choices?.[0]?.lang ?? null
  const choice = choices?.find(c => c.lang === picked) ?? null
  const installed = models?.installed ?? null
  const downloading = models?.downloading ?? null
  return (
    <>
      <label className="voice-mode-pick">
        <span className="meta">{t('Language')}</span>
        <Select
          className="language-select"
          value={picked ?? ''}
          disabled={!choices || !!downloading}
          onChange={picked => setLang(picked)}
          aria-label={t('Language')}
        >
          {!choices && installed ? <option value={installed.lang}>{installed.label}</option> : null}
          {(choices ?? []).map(c => (
            <option key={c.lang} value={c.lang}>
              {c.label}
            </option>
          ))}
        </Select>
      </label>
      {downloading ? (
        <div className="wake-download">
          <progress max={downloading.total ?? undefined} value={downloading.total ? downloading.received : undefined} />
          <span className="meta">
            {downloading.total
              ? t('{done} of {total} MB', { done: megabytes(downloading.received), total: megabytes(downloading.total) })
              : t('{done} MB', { done: megabytes(downloading.received) })}
          </span>
          <button className="link" onClick={() => window.conduit.wake.cancelDownload()}>
            {t('Cancel')}
          </button>
        </div>
      ) : installed && installed.lang === picked ? (
        <p className="meta settings-caption">
          {t('Speech model: {language}, on this computer.', { language: installed.label })}{' '}
          <button className="link" onClick={() => void window.conduit.wake.remove()}>
            {t('Remove')}
          </button>
        </p>
      ) : choice ? (
        <p className="meta settings-caption">
          <button className="link" onClick={() => void window.conduit.wake.download(choice.lang)}>
            {choice.bytes ? t('Download the speech model ({size} MB)', { size: megabytes(choice.bytes) }) : t('Download the speech model')}
          </button>
          {installed ? ` ${t('It replaces the {language} model.', { language: installed.label })}` : null}
        </p>
      ) : null}
      {models?.error && !(installed && installed.lang === picked) ? (
        <p className="meta settings-caption warns">{t('Couldn’t reach Vosk’s list of speech models ({error}).', { error: models.error })}</p>
      ) : null}
      {choices && picked === null ? <p className="meta settings-caption warns">{t('No offline speech model is offered for this language yet.')}</p> : null}
    </>
  )
}
