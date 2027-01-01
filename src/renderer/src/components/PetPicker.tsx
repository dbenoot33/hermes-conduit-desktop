import { useEffect, useMemo, useRef, useState } from 'react'
import { t } from '@shared/i18n'
import {
  $petSize,
  $petsAsPictures,
  $petsShown,
  PET_SIZE_MAX,
  PET_SIZE_MIN,
  choosePet,
  exportPet,
  galleryWithout,
  petActions,
  removePet,
  renamePet,
  setPetSize,
  showPets,
  showPetsAsPictures,
  useStore,
  petGallery,
  petStateFor,
  petThumb,
  petsServed,
  rankedPets,
  turnOffPet,
  usePet,
  usePetRead,
  $petBubble,
  PET_BUBBLES,
  setPetBubble,
  type PetBubble,
  type PetGallery,
  type PetGalleryEntry
} from '../state/pets'
import { PetSprite } from './PetSprite'
import { PetHatch } from './PetHatch'
import { $petsRoam, letPetsRoam } from '../state/petRoam'
import { $petReplies, letPetsSayReplies } from '../state/petReplies'
import { ScopeNote } from './SettingsScope'

/**
 * A bot's pet, picked from Hermes' petdex gallery: the bot's own, kept in its
 * profile's `display.pet`, so Hermes' terminal and Hermes Desktop show the
 * same one. None puts it away; it stays installed to pick again. The gallery
 * opens on the bot's installed pets and Hermes' picks, and a search finds the
 * rest. An installed pet can be uninstalled, and one Hermes hatched renamed,
 * exported or deleted; a new one is hatched from Hermes' image model
 * (PetHatch).
 */
export function PetPicker({ profile, botTitle, host }: { profile: string; botTitle: string; host?: string }) {
  // The sheet's dashboard is the one on screen (Edit Bot closes on a switch), and a pet read goes to it
  // the way the face pets' do: a kept socket takes no pet.* calls, so these read without `host`.
  const pet = usePet(profile)
  const read = usePetRead(profile)
  const [served, setServed] = useState<boolean | null>(null)
  const [open, setOpen] = useState(false)
  const [gallery, setGallery] = useState<PetGallery | null>(null)
  const [query, setQuery] = useState('')
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [reads, setReads] = useState(0)

  useEffect(() => {
    let live = true
    setServed(null)
    void petsServed(profile, host).then(yes => live && setServed(yes))
    return () => {
      live = false
    }
  }, [profile, host])

  useEffect(() => {
    if (!open) return
    let live = true
    setGallery(null)
    setError(null)
    petGallery(profile, host).then(
      next => live && setGallery(next),
      e => live && setError(e instanceof Error ? e.message : String(e))
    )
    return () => {
      live = false
    }
  }, [open, profile, host, reads])

  const shown = useMemo(() => (gallery ? rankedPets(gallery, query) : []), [gallery, query])

  if (served === false) {
    return <p className="meta">{t('This Hermes has no pets yet. Update Hermes to give {agent} one.', { agent: botTitle })}</p>
  }

  const pick = async (slug: string | null) => {
    setBusy(slug ?? '')
    setError(null)
    try {
      if (slug) await choosePet(profile, slug, host)
      else await turnOffPet(profile, host)
      setGallery(g => (g ? { ...g, active: slug ?? '', enabled: !!slug, pets: g.pets.map(p => (p.slug === slug ? { ...p, installed: true } : p)) } : g))
    } catch (e) {
      setError(slug ? t('Hermes couldn’t give {agent} that pet: {error}', { agent: botTitle, error: e instanceof Error ? e.message : String(e) }) : t('Hermes couldn’t put the pet away: {error}', { error: e instanceof Error ? e.message : String(e) }))
    } finally {
      setBusy(null)
    }
  }

  const failed = (e: unknown) => (e instanceof Error ? e.message : String(e))

  const remove = async (entry: PetGalleryEntry) => {
    setBusy(entry.slug)
    setError(null)
    try {
      await removePet(profile, entry.slug, host)
      setGallery(g => (g ? galleryWithout(g, entry.slug) : g))
    } catch (e) {
      setError(t('Hermes couldn’t remove {pet}: {error}', { pet: entry.displayName, error: failed(e) }))
    } finally {
      setBusy(null)
    }
  }

  const rename = async (entry: PetGalleryEntry, name: string) => {
    if (!name.trim() || name.trim() === entry.displayName) return
    setBusy(entry.slug)
    setError(null)
    try {
      const renamed = await renamePet(profile, entry.slug, name, host)
      setGallery(g =>
        g
          ? {
              ...g,
              active: g.active === entry.slug ? renamed.slug : g.active,
              pets: g.pets.map(p => (p.slug === entry.slug ? { ...p, slug: renamed.slug, displayName: renamed.displayName } : p))
            }
          : g
      )
    } catch (e) {
      setError(t('Hermes couldn’t rename {pet}: {error}', { pet: entry.displayName, error: failed(e) }))
    } finally {
      setBusy(null)
    }
  }

  const save = async (entry: PetGalleryEntry) => {
    setBusy(entry.slug)
    setError(null)
    try {
      await exportPet(profile, entry.slug, host)
    } catch (e) {
      setError(t('Hermes couldn’t export {pet}: {error}', { pet: entry.displayName, error: failed(e) }))
    } finally {
      setBusy(null)
    }
  }

  return (
    <div className="pet-picker">
      <div className="pet-current">
        <span className="pet-current-art">{pet ? <PetSprite info={pet} state={petStateFor({})} height={56} /> : null}</span>
        <span className="pet-current-name">{pet ? (pet.displayName ?? pet.slug) : read ? t('None') : t('Loading…')}</span>
        <button className="ask-btn" onClick={() => setOpen(o => !o)} aria-expanded={open}>
          {open ? t('Done') : pet ? t('Change…') : t('Choose…')}
        </button>
        {pet ? (
          <button className="ask-btn" disabled={busy !== null} onClick={() => void pick(null)}>
            {t('None')}
          </button>
        ) : null}
      </div>
      {error ? <p className="meta warns">{error}</p> : null}
      {open ? (
        <div className="pet-gallery">
          <input
            className="cap-search pet-search"
            type="search"
            value={query}
            placeholder={t('Search pets')}
            aria-label={t('Search pets')}
            onChange={e => setQuery(e.target.value)}
          />
          {!gallery && !error ? <p className="meta">{t('Loading…')}</p> : null}
          {gallery && !shown.length ? <p className="meta">{query ? t('No pets match “{query}”.', { query }) : t('The gallery couldn’t be read, and {agent} has no pets installed.', { agent: botTitle })}</p> : null}
          <div className="pet-grid" role="group" aria-label={t('Pets')}>
            {shown.map(entry => (
              <PetChoice
                key={entry.slug}
                entry={entry}
                profile={profile}
                host={host}
                chosen={gallery?.enabled === true && gallery.active === entry.slug}
                busy={busy === entry.slug}
                disabled={busy !== null}
                onPick={() => void pick(entry.slug)}
                onRemove={() => void remove(entry)}
                onRename={name => void rename(entry, name)}
                onExport={() => void save(entry)}
              />
            ))}
          </div>
          {gallery && !query && gallery.pets.length > shown.length ? <p className="meta">{t('Search to see all {count} pets.', { count: gallery.pets.length })}</p> : null}
          <PetHatch profile={profile} botTitle={botTitle} host={host} onKept={() => setReads(n => n + 1)} />
        </div>
      ) : null}
    </div>
  )
}

/** Thumbnails asked for once each, by dashboard, bot and pet; a failed one is asked again on the next look. */
const thumbs = new Map<string, Promise<string | null>>()

function PetChoice({
  entry,
  profile,
  host,
  chosen,
  busy,
  disabled,
  onPick,
  onRemove,
  onRename,
  onExport
}: {
  entry: PetGalleryEntry
  profile: string
  host?: string
  chosen: boolean
  busy: boolean
  disabled: boolean
  onPick: () => void
  onRemove: () => void
  onRename: (name: string) => void
  onExport: () => void
}) {
  const [thumb, setThumb] = useState<string | null>(null)
  const [naming, setNaming] = useState<string | null>(null)
  const [sure, setSure] = useState(false)
  const button = useRef<HTMLButtonElement>(null)
  const can = petActions(entry)
  useEffect(() => {
    const element = button.current
    if (!element) return
    let live = true
    const load = () => {
      const key = `${host ?? ''}\n${profile}\n${entry.slug}\n${entry.spritesheetUrl ?? ''}`
      let pending = thumbs.get(key)
      if (!pending) {
        pending = petThumb(profile, entry.slug, entry.spritesheetUrl, host).catch(() => null)
        thumbs.set(key, pending)
        // Kept to the last few hundred: the gallery has thousands.
        if (thumbs.size > 300) thumbs.delete(thumbs.keys().next().value!)
        void pending.then(found => {
          if (!found) thumbs.delete(key)
        })
      }
      void pending.then(found => live && setThumb(found))
    }
    // Only the ones scrolled into view are fetched: the gallery has thousands.
    const io =
      typeof IntersectionObserver === 'undefined'
        ? null
        : new IntersectionObserver(([seen]) => {
            if (!seen?.isIntersecting) return
            io?.disconnect()
            load()
          })
    if (io) io.observe(element)
    else load()
    return () => {
      live = false
      io?.disconnect()
    }
  }, [entry.slug, entry.spritesheetUrl, profile, host])
  const finishNaming = () => {
    if (naming !== null) onRename(naming)
    setNaming(null)
  }
  return (
    <div className={`pet-choice-wrap${chosen ? ' on' : ''}`}>
      <button ref={button} className={`pet-choice${chosen ? ' on' : ''}`} aria-pressed={chosen} disabled={disabled} onClick={onPick} title={entry.displayName}>
        <span className="pet-choice-art">{thumb ? <img src={thumb} alt="" draggable={false} /> : null}</span>
        {naming === null ? <span className="pet-choice-name">{busy ? t('Working…') : entry.displayName}</span> : null}
      </button>
      {naming !== null ? (
        <input
          className="pet-choice-rename"
          value={naming}
          maxLength={40}
          autoFocus
          aria-label={t('Rename {pet}', { pet: entry.displayName })}
          onChange={e => setNaming(e.target.value)}
          onBlur={finishNaming}
          onKeyDown={e => {
            if (e.key === 'Enter') finishNaming()
            if (e.key === 'Escape') setNaming(null)
          }}
        />
      ) : null}
      {can.remove && naming === null ? (
        <span className="pet-choice-actions">
          {can.rename ? (
            <button className="pet-choice-action" disabled={disabled} onClick={() => setNaming(entry.displayName)} title={t('Rename {pet}', { pet: entry.displayName })} aria-label={t('Rename {pet}', { pet: entry.displayName })}>
              <i className="codicon codicon-edit" aria-hidden="true" />
            </button>
          ) : null}
          {can.exports ? (
            <button className="pet-choice-action" disabled={disabled} onClick={onExport} title={t('Export {pet}…', { pet: entry.displayName })} aria-label={t('Export {pet}…', { pet: entry.displayName })}>
              <i className="codicon codicon-desktop-download" aria-hidden="true" />
            </button>
          ) : null}
          <button
            className={`pet-choice-action${sure ? ' warns' : ''}`}
            disabled={disabled}
            onBlur={() => setSure(false)}
            onClick={() => {
              // A hatched pet is gone for good once deleted: the second press does it.
              if (can.remove === 'delete' && !sure) return setSure(true)
              setSure(false)
              onRemove()
            }}
            title={can.remove === 'delete' ? (sure ? t('Delete {pet} for good', { pet: entry.displayName }) : t('Delete {pet}', { pet: entry.displayName })) : t('Uninstall {pet}', { pet: entry.displayName })}
            aria-label={can.remove === 'delete' ? (sure ? t('Delete {pet} for good', { pet: entry.displayName }) : t('Delete {pet}', { pet: entry.displayName })) : t('Uninstall {pet}', { pet: entry.displayName })}
          >
            <i className={`codicon codicon-${sure ? 'warning' : 'trash'}`} aria-hidden="true" />
          </button>
        </span>
      ) : null}
    </div>
  )
}

/**
 * Settings › Appearance › Pets: whether this computer shows pets, how big the
 * floating one is, whether pets stand in for bots' pictures and roam, and the
 * pet of the bot picked at the top of Settings. The switches and the size are
 * this computer's; the pet is the bot's own.
 */
/** A speech bubble look's name, as Settings lists it. */
function petBubbleTitle(look: PetBubble): string {
  switch (look) {
    case 'plain':
      return t('Plain@@pet bubble')
    case 'comic':
      return t('Comic@@pet bubble')
    case 'cloud':
      return t('Cloud@@pet bubble')
    case 'pixel':
      return t('Pixel@@pet bubble')
    case 'candy':
      return t('Candy@@pet bubble')
  }
}

export function PetsSetting({ bot, host }: { bot: { name: string; title: string } | null; host?: string }) {
  const shown = useStore($petsShown)
  const pictures = useStore($petsAsPictures)
  const size = useStore($petSize)
  const roams = useStore($petsRoam)
  const saysReplies = useStore($petReplies)
  const bubble = useStore($petBubble)
  const profile = bot?.name ?? 'default'
  const title = bot?.title ?? 'Hermes'
  return (
    <section className="pset-section">
      <h2 data-setting="appearance.pets">{t('Pets')}</h2>
      <p className="meta">{t('A small animated pet for each agent, from Hermes’ petdex gallery. It reacts to what the agent is doing: thinking, running a step, waiting on you, done.')}</p>
      <label className="toggle" data-setting="appearance.showPets">
        <input type="checkbox" role="switch" checked={shown} onChange={e => showPets(e.target.checked)} />
        {t('Show pets on this computer')}
      </label>
      {shown ? (
        <label className="toggle" data-setting="appearance.petPictures">
          <input type="checkbox" role="switch" checked={pictures} onChange={e => showPetsAsPictures(e.target.checked)} />
          {t('Use pets as agents’ pictures')}
        </label>
      ) : null}
      {shown ? (
        <label className="bg-slider pet-size">
          <span className="bg-slider-name">{t('Size')}</span>
          <input
            type="range"
            min={PET_SIZE_MIN * 100}
            max={PET_SIZE_MAX * 100}
            step={10}
            value={Math.round(size * 100)}
            onChange={e => setPetSize(Number(e.target.value) / 100)}
          />
          <span className="bg-slider-value">{Math.round(size * 100)}%</span>
        </label>
      ) : null}
      {shown ? (
        <div className="pet-bubble-setting">
          <span className="pet-bubble-name" data-setting="appearance.petBubble">
            {t('Speech bubble')}
          </span>
          <div className="face-shape-choices pet-bubble-choices" role="group" aria-label={t('Speech bubble')}>
            {PET_BUBBLES.map(look => (
              <button key={look} className="face-shape-choice" aria-pressed={bubble === look} onClick={() => setPetBubble(look)}>
                <span className="pet-bubble-sample pet-look" data-bubble={look} aria-hidden="true">
                  {t('Hi!@@pet bubble')}
                </span>
                {petBubbleTitle(look)}
              </button>
            ))}
          </div>
        </div>
      ) : null}
      {shown ? (
        <label className="toggle" data-setting="appearance.petsRoam">
          <input type="checkbox" role="switch" checked={roams} onChange={e => letPetsRoam(e.target.checked)} />
          {t('Let the pet wander the window while its agent rests')}
        </label>
      ) : null}
      {shown ? (
        <label className="toggle" data-setting="appearance.petsReplies">
          <input type="checkbox" role="switch" checked={saysReplies} onChange={e => letPetsSayReplies(e.target.checked)} />
          {t('Show replies in the bubble of a pet out on the desktop')}
        </label>
      ) : null}
      <p className="pet-for">{t("{bot}’s pet", { bot: title })}</p>
      <ScopeNote setting="appearance.pets" name={title} />
      <PetPicker profile={profile} botTitle={title} host={host} />
    </section>
  )
}
