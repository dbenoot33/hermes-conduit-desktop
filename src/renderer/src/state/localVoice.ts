/**
 * This computer's own voices. Chromium may list them only after a first ask, and its default may be a network service,
 * so a voice is always picked and never left to it.
 */
export async function localVoices(): Promise<SpeechSynthesisVoice[]> {
  const synth = window.speechSynthesis
  if (!synth) return []
  const current = synth.getVoices()
  if (current.some(v => v.localService)) return current.filter(v => v.localService)
  return new Promise<SpeechSynthesisVoice[]>(resolve => {
    const finish = () => {
      clearTimeout(timer)
      synth.removeEventListener?.('voiceschanged', finish)
      resolve(synth.getVoices().filter(v => v.localService))
    }
    const timer = setTimeout(finish, 2000)
    if (synth.addEventListener) synth.addEventListener('voiceschanged', finish)
    else finish()
  })
}

export const voiceFor = (voices: SpeechSynthesisVoice[], language: string): SpeechSynthesisVoice | null =>
  voices.find(v => v.lang.split('-')[0] === language.split('-')[0]) ?? voices[0] ?? null
