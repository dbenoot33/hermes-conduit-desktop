/**
 * Voice Control: what a few spoken words ask for. Only a whole phrase this list knows runs at once, and all of them
 * just scroll; anything else is a request for Hermes, which the user confirms first. So a word misheard, left out or
 * said in a language not listed here never does more than ask.
 */
import { matchInstant } from './talkClick'

export type VoiceRequest =
  | { kind: 'empty' }
  | { kind: 'stop' }
  /** "Don't scroll down": nothing to do. */
  | { kind: 'not' }
  /** `text` is the instant command (talkClick.ts) that does it. */
  | { kind: 'scroll'; text: string; up: boolean }
  | { kind: 'again' }
  | { kind: 'keep'; up: boolean }
  | { kind: 'hermes'; text: string }

interface Phrases {
  down: string[]
  up: string[]
  keep: string[]
  stop: string[]
  /** The first is the one the question names. */
  yes: string[]
  no: string[]
}

const PHRASES: Record<string, Phrases> = {
  en: { down: [], up: [], keep: ['keep scrolling', 'keep scrolling down'], stop: ['stop', 'cancel', 'never mind', 'nevermind'], yes: ['yes', 'yes please', 'send', 'send it'], no: ['no', 'no thanks'] },
  de: { down: ['nach unten scrollen', 'runter scrollen', 'scroll runter', 'scroll nach unten', 'scrolle nach unten'], up: ['nach oben scrollen', 'hoch scrollen', 'scroll hoch', 'scroll nach oben', 'scrolle nach oben'], keep: ['weiter scrollen', 'scroll weiter'], stop: ['stopp', 'stop', 'halt', 'abbrechen'], yes: ['ja', 'ja bitte', 'senden'], no: ['nein', 'nein danke'] },
  es: { down: ['desplázate hacia abajo', 'desplazar hacia abajo', 'baja'], up: ['desplázate hacia arriba', 'desplazar hacia arriba', 'sube'], keep: ['sigue bajando'], stop: ['para', 'detente', 'alto', 'cancelar', 'cancela'], yes: ['sí', 'si', 'enviar', 'envíalo'], no: ['no'] },
  fr: { down: ['défile vers le bas', 'fais défiler vers le bas', 'descends'], up: ['défile vers le haut', 'fais défiler vers le haut', 'remonte'], keep: ['continue de défiler', 'continue à défiler'], stop: ['stop', 'arrête', 'annule', 'annuler'], yes: ['oui', 'envoie', 'envoyer'], no: ['non', 'non merci'] },
  id: { down: ['gulir ke bawah', 'scroll ke bawah'], up: ['gulir ke atas', 'scroll ke atas'], keep: ['terus gulir', 'terus scroll'], stop: ['berhenti', 'stop', 'batal'], yes: ['ya', 'kirim'], no: ['tidak', 'jangan'] },
  it: { down: ['scorri in basso', 'scorri giù', 'scorri verso il basso'], up: ['scorri in alto', 'scorri su', "scorri verso l'alto"], keep: ['continua a scorrere'], stop: ['ferma', 'fermati', 'stop', 'annulla'], yes: ['sì', 'si', 'invia'], no: ['no', 'no grazie'] },
  ja: { down: ['下にスクロール', '下へスクロール', '下にスクロールして'], up: ['上にスクロール', '上へスクロール', '上にスクロールして'], keep: ['スクロールし続けて'], stop: ['止めて', 'ストップ', '停止', 'キャンセル'], yes: ['はい', '送信', '送って'], no: ['いいえ', 'やめて'] },
  ko: { down: ['아래로 스크롤', '아래로 내려', '스크롤 내려'], up: ['위로 스크롤', '위로 올려', '스크롤 올려'], keep: ['계속 스크롤'], stop: ['멈춰', '정지', '중지', '취소'], yes: ['네', '예', '보내', '보내줘'], no: ['아니요', '아니'] },
  pl: { down: ['przewiń w dół', 'przewiń niżej'], up: ['przewiń w górę', 'przewiń wyżej'], keep: ['przewijaj dalej'], stop: ['stop', 'zatrzymaj', 'anuluj'], yes: ['tak', 'wyślij'], no: ['nie', 'nie dziękuję'] },
  pt: { down: ['role para baixo', 'rolar para baixo', 'desça'], up: ['role para cima', 'rolar para cima', 'suba'], keep: ['continue rolando'], stop: ['pare', 'parar', 'cancelar', 'cancele'], yes: ['sim', 'enviar', 'envie'], no: ['não'] },
  ru: { down: ['прокрути вниз', 'прокрутить вниз', 'листай вниз'], up: ['прокрути вверх', 'прокрутить вверх', 'листай вверх'], keep: ['продолжай прокручивать', 'продолжай листать'], stop: ['стоп', 'остановись', 'отмена'], yes: ['да', 'отправь', 'отправить'], no: ['нет'] },
  tr: { down: ['aşağı kaydır', 'aşağı in'], up: ['yukarı kaydır', 'yukarı çık'], keep: ['kaydırmaya devam et'], stop: ['dur', 'durdur', 'iptal'], yes: ['evet', 'gönder'], no: ['hayır'] },
  zh: { down: ['向下滚动', '往下滚动', '向下滾動', '往下滾動', '往下滑'], up: ['向上滚动', '往上滚动', '向上滾動', '往上滾動', '往上滑'], keep: ['继续滚动', '繼續滾動'], stop: ['停', '停止', '取消'], yes: ['是', '是的', '好', '发送', '發送', '傳送'], no: ['不', '不是', '不要'] }
}

/** Vosk's own names for three languages. */
const VOSK: Record<string, string> = { cn: 'zh', jp: 'ja', kr: 'ko' }
const base = (language: string) => {
  const code = language.toLowerCase().split(/[-_]/)[0]!
  return VOSK[code] ?? code
}
const listed = (languages: readonly string[]) => [...new Set([...languages.map(base), 'en'])].flatMap(l => PHRASES[l] ?? [])
const plain = (words: string) => words.normalize('NFC').toLowerCase().replace(/[’‘`]/g, "'").replace(/[.,!?;:"“”„«»…。、，！？¡¿]/g, ' ').replace(/\s+/g, ' ').trim()
/** Compared without spaces: speech engines put them between Chinese and Japanese words. */
const tight = (words: string) => plain(words).replace(/ /g, '')
const among = (words: string, phrases: string[]) => phrases.some(p => tight(p) === tight(words))

// "Scroll down three": speech writes counts as words. After Stephen Thorn's spoken counts (desktop#2367).
const COUNTS: Record<string, string> = { one: '1', two: '2', three: '3', four: '4', five: '5' }

export function parseVoiceRequest(words: string, languages: readonly string[]): VoiceRequest {
  const said = plain(words)
  if (!said) return { kind: 'empty' }
  const lists = listed(languages)
  if (lists.some(l => among(said, l.stop))) return { kind: 'stop' }
  if (/^(?:please )?(?:do not|don't|dont|never) (?:keep )?(?:scroll|scrolling|page|move|go)\b/.test(said)) return { kind: 'not' }
  if (/^(?:please )?keep scrolling up$/.test(said)) return { kind: 'keep', up: true }
  if (lists.some(l => among(said, l.keep))) return { kind: 'keep', up: false }
  if (lists.some(l => among(said, l.down))) return { kind: 'scroll', text: 'scroll down', up: false }
  if (lists.some(l => among(said, l.up))) return { kind: 'scroll', text: 'scroll up', up: true }
  if (/^(?:again|once more|more|scroll more)$/.test(said)) return { kind: 'again' }
  const text = said.replace(/^((?:please )?scroll (?:up|down) (?:by )?)(one|two|three|four|five)\b/, (_m, head: string, n: string) => head + COUNTS[n])
  const intent = matchInstant(text)
  if (intent?.kind === 'scroll') return { kind: 'scroll', text, up: (intent.pages ?? intent.notches) < 0 }
  return { kind: 'hermes', text: words.trim() }
}

/** The answer to "Send this to Hermes?": null when it's neither. */
export function parseVoiceAnswer(words: string, languages: readonly string[]): 'yes' | 'no' | null {
  const lists = listed(languages)
  if (lists.some(l => among(words, l.no) || among(words, l.stop))) return 'no'
  return lists.some(l => among(words, l.yes)) ? 'yes' : null
}

export const yesWord = (language: string): string => (PHRASES[base(language)] ?? PHRASES.en!).yes[0]!
