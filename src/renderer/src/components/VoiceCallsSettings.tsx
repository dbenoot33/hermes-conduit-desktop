import { useEffect, useState } from 'react'
import { t } from '@shared/i18n'
import { VOICE_MODE_EVENT, voiceMode, type VoiceMode } from '../state/gptLive'
import { ANIMATE_CALL_EVENT, animatesCall, setAnimatesCall } from '../state/callLevel'
import { setTalksOver, talksOver } from '../state/speakerGate'

/** Settings > Voice > Calls, after the phone's (hermes-conduit#3724): how a call behaves, in every voice mode. */
export function VoiceCallsSettings() {
  const [mode, setMode] = useState<VoiceMode>(voiceMode)
  const [talkOver, setTalkOver] = useState(talksOver)
  const [animateOrb, setAnimateOrb] = useState(() => animatesCall())
  useEffect(() => {
    const changed = () => setMode(voiceMode())
    // Follows the switch flipped in another window, or by a call's own window.
    const follow = () => setAnimateOrb(animatesCall())
    window.addEventListener(VOICE_MODE_EVENT, changed)
    window.addEventListener('storage', follow)
    window.addEventListener(ANIMATE_CALL_EVENT, follow)
    return () => {
      window.removeEventListener(VOICE_MODE_EVENT, changed)
      window.removeEventListener('storage', follow)
      window.removeEventListener(ANIMATE_CALL_EVENT, follow)
    }
  }, [])
  return (
    <div className="voice-mode-settings">
      {mode !== 'gpt' ? (
        <>
          <label className="toggle" data-setting="voice.talkOver">
            <input
              type="checkbox" role="switch"
              checked={talkOver}
              onChange={e => {
                setTalkOver(e.target.checked)
                setTalksOver(e.target.checked)
              }}
            />
            {t('Talk over it on the speaker')}
          </label>
          <p className="meta settings-caption">
            {t(
              "Experimental. Keeps the microphone open while the call talks on your computer's speakers, with the app's echo cancellation, so you can cut in by speaking. On headphones it's safe to turn on. Turn it off if replies keep cutting themselves off. With it off, the microphone is closed while a reply speaks, and Interrupt on the call stops it. Shared by Gemini Live, Qwen Live, Grok Live, Local Live and Classic. Applies to the next conversation."
            )}
            {mode === 'classic' ? (
              <>
                {' '}
                {t("Not while Classic speaks with this computer's own voice: the app can't cancel that voice's echo, so the microphone stays closed.")}
              </>
            ) : null}
          </p>
        </>
      ) : null}
      <label className="toggle" data-setting="voice.animateCallOrb">
        <input
          type="checkbox" role="switch"
          checked={animateOrb}
          onChange={e => {
            setAnimateOrb(e.target.checked)
            setAnimatesCall(e.target.checked)
          }}
        />
        {t('Animate the call orb')}
      </label>
      <p className="meta settings-caption">
        {t('The level bars on a call move with the call and rise with your voice. Turn this off for still bars. They also hold still when your system asks for reduced motion. Applies to every voice mode, on this computer.')}
      </p>
    </div>
  )
}
