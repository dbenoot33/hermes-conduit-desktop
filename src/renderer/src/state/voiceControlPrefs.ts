/** Voice Control's two choices, kept on this computer for every dashboard. */
export type VoiceSpeech = 'hermes' | 'local'
/** `reader`: said aloud only while a screen reader runs. Each but `off` has its short tones. */
export type VoiceAnswers = 'reader' | 'always' | 'sounds' | 'off'

const SPEECH = 'conduit.voiceControl.speech'
const ANSWERS = 'conduit.voiceControl.answers'

function read(key: string): string | null {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}

function write(key: string, value: string, usual: string): void {
  try {
    if (value === usual) localStorage.removeItem(key)
    else localStorage.setItem(key, value)
  } catch {
    // Not kept: the next launch starts with the usual one.
  }
}

export const voiceSpeech = (): VoiceSpeech => (read(SPEECH) === 'local' ? 'local' : 'hermes')
export const keepVoiceSpeech = (value: VoiceSpeech) => write(SPEECH, value, 'hermes')

export function voiceAnswers(): VoiceAnswers {
  const kept = read(ANSWERS)
  return kept === 'always' || kept === 'sounds' || kept === 'off' ? kept : 'reader'
}
export const keepVoiceAnswers = (value: VoiceAnswers) => write(ANSWERS, value, 'reader')
