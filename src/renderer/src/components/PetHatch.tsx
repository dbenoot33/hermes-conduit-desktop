import { useEffect, useRef, useState } from 'react'
import { t } from '@shared/i18n'
import { useStore } from '../state/pets'
import { $petHatch, REFERENCE_MAX_BYTES, canHatch, clearHatchError, draftPet, hatchPet, isHostRefusal, keepHatched, letGo, nameHatch, pickDraft } from '../state/petHatch'
import { PetSprite } from './PetSprite'

/**
 * The picker's "Hatch a new pet": a few words or a picture, four first looks from Hermes' image model, one picked
 * and named, hatched, played, then kept as the bot's pet or let go. Shown only where Hermes has a model that can
 * draw one. A hatching started for another bot shows here too, named, so it isn't lost.
 */
export function PetHatch({ profile, botTitle, host, onKept }: { profile: string; botTitle: string; host?: string; onKept: () => void }) {
  const hatch = useStore($petHatch)
  const [able, setAble] = useState<boolean | null>(null)
  const [open, setOpen] = useState(false)
  const [prompt, setPrompt] = useState('')
  const [reference, setReference] = useState<{
    name: string
    dataUrl: string
  } | null>(null)
  const [refError, setRefError] = useState<string | null>(null)
  const file = useRef<HTMLInputElement>(null)

  useEffect(() => {
    let live = true
    // Another bot's Hermes may not draw: nothing is offered until it's asked.
    setAble(null)
    void canHatch(profile, host).then(yes => live && setAble(yes))
    return () => {
      live = false
    }
  }, [profile, host])

  const running = hatch.step !== 'idle'
  // A hatch belongs to the Hermes it was started on: shown from another one, its actions wait for a switch back.
  const away = running && hatch.step !== 'failed' && !!hatch.host && !!host && hatch.host !== host
  // A call refused because another Hermes is shown only says that: hidden while away, dropped once this one returns.
  const error = !away && !isHostRefusal(hatch.error) ? hatch.error : null
  useEffect(() => {
    if (away || !isHostRefusal(hatch.error)) return
    clearHatchError()
  }, [away, hatch.error])

  if (!able && !running) return null
  const forOther = running && !away && hatch.profile !== profile

  if (!running && !open) {
    return (
      <button className="ask-btn pet-hatch-open" onClick={() => setOpen(true)}>
        {t('Hatch a New Pet…')}
      </button>
    )
  }

  const pickFile = (picked: File | undefined) => {
    setRefError(null)
    if (!picked) return
    if (!picked.type.startsWith('image/')) return setRefError(t('That isn’t a picture.'))
    if (picked.size > REFERENCE_MAX_BYTES) return setRefError(t('That picture is too big (8 MB at most).'))
    const reader = new FileReader()
    reader.onload = () => typeof reader.result === 'string' && setReference({ name: picked.name, dataUrl: reader.result })
    reader.onerror = () => setRefError(t('That picture couldn’t be read.'))
    reader.readAsDataURL(picked)
  }

  return (
    <div className="pet-hatch" role="group" aria-label={t('Hatch a New Pet')}>
      {away ? (
        <p className="meta">
          {t('Hatching a pet for {bot} on another Hermes. Switch back to that Hermes to continue.', { bot: hatch.botTitle || hatch.profile })}
        </p>
      ) : forOther ? (
        <p className="meta">{t('Hatching a pet for {bot}.', { bot: hatch.botTitle || hatch.profile })}</p>
      ) : null}
      {hatch.step === 'idle' || hatch.step === 'failed' ? (
        <>
          <p className="meta">
            {t('Describe the pet, or give a picture for it to look like. Hermes’ image model draws four looks for {agent} to pick from; hatching one takes a few minutes.',
              { agent: botTitle }
            )}
          </p>
          <input
            className="cap-search"
            value={prompt}
            maxLength={300}
            placeholder={t('A sleepy red panda in a scarf')}
            aria-label={t('What the pet looks like')}
            onChange={e => setPrompt(e.target.value)}
            onKeyDown={e => e.key === 'Enter' && (prompt.trim() || reference) && void draftPet(profile, prompt, reference?.dataUrl ?? null, botTitle, host)}
          />
          <div className="pet-hatch-row">
            <input
              ref={file}
              type="file"
              accept="image/*"
              hidden
              onChange={e => {
                pickFile(e.target.files?.[0])
                // Let go, so the same picture can be picked again after Remove Picture.
                e.currentTarget.value = ''
              }}
            />
            <button className="ask-btn" onClick={() => file.current?.click()}>
              {reference ? t('Picture: {name}', { name: reference.name }) : t('Add a Picture…')}
            </button>
            {reference ? (
              <button className="ask-btn" onClick={() => setReference(null)}>
                {t('Remove Picture')}
              </button>
            ) : null}
            <span className="pet-hatch-gap" />
            <button className="ask-btn" onClick={() => (hatch.step === 'failed' ? void letGo() : setOpen(false))}>
              {t('Cancel')}
            </button>
            <button
              className="ask-btn primary"
              disabled={!prompt.trim() && !reference}
              onClick={() => void draftPet(profile, prompt, reference?.dataUrl ?? null, botTitle, host)}
            >
              {t('Draw Looks')}
            </button>
          </div>
          {refError ? <p className="meta warns">{refError}</p> : null}
          {error ? <p className="meta warns">{error}</p> : null}
        </>
      ) : null}
      {hatch.step === 'drafting' || hatch.step === 'picking' || hatch.step === 'hatching' ? (
        <>
          <p className="meta">
            {hatch.step === 'drafting' ? t('Drawing four looks…') : hatch.step === 'hatching' ? (hatch.stage ?? t('Hatching…')) : t('Pick a look and name it.')}
          </p>
          <div className="pet-drafts" role="radiogroup" aria-label={t('Looks')}>
            {[0, 1, 2, 3].map(slot => {
              const draft = hatch.drafts[slot]
              return draft ? (
                <button
                  key={draft.index}
                  role="radio"
                  aria-checked={hatch.picked === draft.index}
                  className={`pet-draft${hatch.picked === draft.index ? ' on' : ''}`}
                  disabled={hatch.step !== 'picking' || away}
                  onClick={() => pickDraft(draft.index)}
                >
                  <img src={draft.dataUri} alt="" draggable={false} />
                </button>
              ) : (
                <span key={`wait-${slot}`} className="pet-draft waiting" aria-hidden="true" />
              )
            })}
          </div>
          {hatch.step === 'picking' ? (
            <input
              className="cap-search"
              value={hatch.name}
              maxLength={40}
              disabled={away}
              aria-label={t('The pet’s name')}
              placeholder={t('Name')}
              onChange={e => nameHatch(e.target.value)}
            />
          ) : null}
          <div className="pet-hatch-row">
            <span className="pet-hatch-gap" />
            <button className="ask-btn" disabled={away} onClick={() => void letGo()}>
              {hatch.step === 'picking' ? t('Start Over') : t('Stop')}
            </button>
            {hatch.step === 'picking' ? (
              <button className="ask-btn primary" disabled={away || !hatch.name.trim() || hatch.picked === null} onClick={() => void hatchPet()}>
                {t('Hatch')}
              </button>
            ) : null}
          </div>
          {error ? <p className="meta warns">{error}</p> : null}
        </>
      ) : null}
      {hatch.step === 'hatched' || hatch.step === 'keeping' ? (
        <>
          <div className="pet-hatched">
            {hatch.pet?.spritesheetBase64 ? <PetSprite info={hatch.pet} state="wave" height={96} /> : null}
            <span>{hatch.pet?.displayName}</span>
          </div>
          <div className="pet-hatch-row">
            <span className="pet-hatch-gap" />
            <button className="ask-btn" disabled={away || hatch.step === 'keeping'} onClick={() => void letGo()}>
              {t('Let It Go')}
            </button>
            <button
              className="ask-btn primary"
              disabled={away || hatch.step === 'keeping'}
              onClick={() =>
                void keepHatched().then(() => {
                  if ($petHatch.get().step !== 'idle') return
                  setOpen(false)
                  setPrompt('')
                  setReference(null)
                  onKept()
                })
              }
            >
              {t('Keep for {bot}', {
                bot: forOther || away ? hatch.botTitle || hatch.profile : botTitle
              })}
            </button>
          </div>
          {error ? <p className="meta warns">{error}</p> : null}
        </>
      ) : null}
    </div>
  )
}
