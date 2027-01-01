import { useEffect, useState } from 'react'
import { t } from '@shared/i18n'
import {
  MAX_LENGTH,
  VOCABULARY_EVENT,
  cleanCorrection,
  cleanText,
  isShared,
  readVocabulary,
  saveVocabulary,
  syncVocabulary,
  type Vocabulary
} from '../state/dictationVocabulary'
import { Icon } from './icons'
import { ScopeNote } from './SettingsScope'

/**
 * Settings > Voice > Dictation, after the phone's Custom words and
 * Corrections (hermes-conduit: Dictation words and corrections, issue 4858):
 * the person's names and terms, and what speech to text heard and what they
 * meant. Kept by `host`'s Hermes when its plugin keeps them, so the phone and
 * Hermes' own speech to text share them; on this computer otherwise.
 */
export function DictationWordsSettings({ host }: { host?: string }) {
  const [vocabulary, setVocabulary] = useState<Vocabulary>(() => readVocabulary(host))
  const [shared, setShared] = useState(() => isShared(host))
  const [word, setWord] = useState('')
  const [heard, setHeard] = useState('')
  const [written, setWritten] = useState('')

  useEffect(() => {
    const changed = () => {
      setVocabulary(readVocabulary(host))
      setShared(isShared(host))
    }
    window.addEventListener(VOCABULARY_EVENT, changed)
    if (host) void syncVocabulary(host).then(changed, changed)
    return () => window.removeEventListener(VOCABULARY_EVENT, changed)
  }, [host])

  const save = (next: Vocabulary) => {
    setVocabulary(next)
    void saveVocabulary(next, host ?? null).then(setVocabulary)
  }
  const addWord = () => {
    const clean = cleanText(word)
    if (!clean) return
    save({ ...vocabulary, words: [...vocabulary.words, clean] })
    setWord('')
  }
  const addCorrection = () => {
    const pair = cleanCorrection({ heard, written })
    if (!pair) return
    save({ ...vocabulary, corrections: [...vocabulary.corrections, pair] })
    setHeard('')
    setWritten('')
  }

  return (
    <div className="voice-mode-settings dictation-words">
      {shared ? <ScopeNote setting="voice.dictationWords" /> : null}
      <span className="meta">{t('Custom words')}</span>
      <p className="meta settings-caption">
        {shared
          ? t("Names and terms dictation and calls should expect, written the way you want them: your company, people, products. Kept on your Hermes, so your other devices and Hermes' own speech to text use them too.")
          : t('Names and terms dictation and calls should expect, written the way you want them: your company, people, products. Update the CollaborativeIA plugin and your Hermes keeps them for your other devices and its own speech to text.')}
      </p>
      {vocabulary.words.length ? (
        <ul className="dictation-words-list">
          {vocabulary.words.map(each => (
            <li key={each}>
              <span>{each}</span>
              <button
                className="staged-remove"
                aria-label={t('Remove')}
                title={t('Remove')}
                onClick={() => save({ ...vocabulary, words: vocabulary.words.filter(w => w !== each) })}
              >
                <Icon name="close" />
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      <form
        className="dictation-words-add"
        onSubmit={e => {
          e.preventDefault()
          addWord()
        }}
      >
        <input type="text" value={word} maxLength={MAX_LENGTH} placeholder={t('Add a word or name')} aria-label={t('Add a word or name')} onChange={e => setWord(e.target.value)} />
        <button className="secondary" type="submit" disabled={!cleanText(word)}>
          {t('Add')}
        </button>
      </form>
      <span className="meta">{t('Corrections')}</span>
      <p className="meta settings-caption">
        {t(
          'What dictation keeps getting wrong, and what you meant. Whatever engine heard it, the words are fixed before they reach the message, and calls are told too. When you fix dictated words before sending, CollaborativeIA offers to remember the fix.'
        )}
      </p>
      {vocabulary.corrections.length ? (
        <ul className="dictation-words-list">
          {vocabulary.corrections.map(pair => (
            <li key={pair.heard.toLowerCase()}>
              <span>{`${pair.heard} → ${pair.written}`}</span>
              <button
                className="staged-remove"
                aria-label={t('Remove')}
                title={t('Remove')}
                onClick={() => save({ ...vocabulary, corrections: vocabulary.corrections.filter(c => c !== pair) })}
              >
                <Icon name="close" />
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      <form
        className="dictation-words-add"
        onSubmit={e => {
          e.preventDefault()
          addCorrection()
        }}
      >
        <input type="text" value={heard} maxLength={MAX_LENGTH} placeholder={t('Heard as')} aria-label={t('Heard as')} onChange={e => setHeard(e.target.value)} />
        <input type="text" value={written} maxLength={MAX_LENGTH} placeholder={t('Meant')} aria-label={t('Meant')} onChange={e => setWritten(e.target.value)} />
        <button className="secondary" type="submit" disabled={!cleanCorrection({ heard, written })}>
          {t('Add')}
        </button>
      </form>
    </div>
  )
}
