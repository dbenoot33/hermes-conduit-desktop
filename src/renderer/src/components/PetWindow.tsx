import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { t } from '@shared/i18n'
import type { PetOut } from '@shared/petWindows'
import { setKeptAnswersHost } from '../state/keptAnswers'
import { DEFAULT_FRAME_H, DEFAULT_FRAME_W, DEFAULT_PET_SCALE, $petBubble, $petSize, forgetPets, petStateFor, petWalk, usePet, usePetRead, useStore } from '../state/pets'
import { PetSprite } from './PetSprite'
import { useTurnBeat } from './FloatingPet'

/** A press that moves less than this is a click, not a drag. */
const DRAG_SLOP = 4
/** How long a click waits to see whether it's the first of a double click. */
const DOUBLE_CLICK_MS = 260

/**
 * The dashboard a pet window was last told is shown. When the main window says another one is shown, this page's
 * pets are the new Hermes' bots', so the shown host's pets are forgotten and read again at once, as App.tsx does on
 * a dashboard switch; the window's page itself never reloads, so this is its only news of the switch. The sheet kept
 * on this computer is that dashboard's too, the one the main window keeps.
 */
export function usePetWindowHost(host: string | undefined): void {
  if (host) setKeptAnswersHost(host)
  const seen = useRef<string | undefined>(undefined)
  useEffect(() => {
    if (!host) return
    const last = seen.current
    seen.current = host
    if (last !== undefined && last !== host) forgetPets('')
  }, [host])
}

/**
 * A bot's pet popped out of the main window (pets stage 2): alone in a small
 * window over every app, its pose following its bot's work as the main
 * window tells it. A click asks the bot in Quick Ask, a double click shows or
 * hides Conduit, a right click has the rest (putting it back in the window
 * among them), and a drag moves it; dropped over the main window it goes back
 * in. On the screen's floor it strolls (main moves its window, petStroll.ts),
 * standing still while its bubble is open or the pointer is on it. Its bubble
 * says what of the bot's waits on you, what the bot says through its pet and
 * its replies (a click opens the reply's chat).
 */
export function PetWindow({ profile }: { profile: string }) {
  const [pet, setPet] = useState<PetOut | null>(null)
  usePetWindowHost(pet?.host)
  // Read once it's known whose bot this is: before that there's no kept sheet to draw.
  const info = usePet(profile, undefined, pet !== null)
  const read = usePetRead(profile)
  const size = useStore($petSize)
  const bubbleLook = useStore($petBubble)
  const frame = useRef<HTMLDivElement>(null)
  const press = useRef<{ x: number; y: number; moved: boolean } | null>(null)
  const clickTimer = useRef<number | undefined>(undefined)
  const [dir, setDir] = useState<-1 | 0 | 1>(0)
  const [hovered, setHovered] = useState(false)
  const [lessMotion, setLessMotion] = useState(() => !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches)
  const activity = pet?.activity ?? {}
  // Another dashboard shown is another Hermes, so a beat from the old bot's turn does not carry over.
  const beat = useTurnBeat(activity, `${profile.toLowerCase()}\n${pet?.host ?? ''}`)

  useEffect(() => {
    const off = window.conduit.onPetWindowState?.(setPet)
    void window.conduit.petWindowState?.().then(state => setPet(current => current ?? state))
    return off
  }, [])
  useEffect(() => () => window.clearTimeout(clickTimer.current), [])
  useEffect(() => window.conduit.onPetWindowWalk?.(setDir), [])
  useEffect(() => {
    const motion = window.matchMedia?.('(prefers-reduced-motion: reduce)')
    if (!motion) return
    const changed = () => setLessMotion(motion.matches)
    motion.addEventListener('change', changed)
    return () => motion.removeEventListener('change', changed)
  }, [])

  // Read, and its bot has no pet (turned off elsewhere): it goes back into the main window, rather than stay out hidden.
  const gone = read && !info
  useEffect(() => {
    if (gone) window.conduit.actOnPetWindow?.('gone')
  }, [gone])

  const needs = pet?.needs ?? 0
  const said = pet?.said
  const bubble = needs > 0 || !!said
  // It strolls only while its bot rests, as in the window, and stands still to be read or clicked, and for a system
  // that asks for less motion.
  const still = bubble || hovered || lessMotion || !!activity.running || !!activity.needsYou
  useEffect(() => {
    window.conduit.holdPetWindow?.(still)
  }, [still])

  // The window takes the pet's size and its bubble's, and hides while there's no pet to show.
  useLayoutEffect(() => {
    if (!info) {
      window.conduit.sizePetWindow?.(null)
      return
    }
    const element = frame.current
    if (!element) return
    const report = () => window.conduit.sizePetWindow?.({ width: Math.ceil(element.scrollWidth), height: Math.ceil(element.scrollHeight) })
    report()
    const observer = new ResizeObserver(report)
    observer.observe(element)
    return () => observer.disconnect()
  }, [info, bubble, size, said?.id])

  if (!info) return null
  const height = Math.round((info.frameH ?? DEFAULT_FRAME_H) * (info.scale ?? DEFAULT_PET_SCALE) * size)
  const state = petStateFor({ ...activity, failed: beat.failed, done: beat.done })
  // The sheet's pets face left: one on the screen's left half turns to face the middle.
  const width = (height * (info.frameW ?? DEFAULT_FRAME_W)) / (info.frameH ?? DEFAULT_FRAME_H)
  const screen = window.screen as Screen & { availLeft?: number }
  // Walking, it draws its sheet's walk for its way (petWalk); standing, it faces the screen's middle.
  const walk = dir !== 0 ? petWalk(info, dir) : null
  const mirror = walk ? walk.mirror : window.screenX + width / 2 < (screen.availLeft ?? 0) + screen.availWidth / 2
  const botTitle = pet?.botTitle ?? profile
  const label = t('{agent}’s pet, {pet}', { agent: botTitle, pet: info.displayName ?? info.slug ?? '' })

  const point = (e: React.PointerEvent) => ({ x: e.screenX, y: e.screenY })
  const onPointerDown = (e: React.PointerEvent) => {
    if (e.button !== 0) return
    e.currentTarget.setPointerCapture(e.pointerId)
    press.current = { x: e.screenX, y: e.screenY, moved: false }
    window.conduit.dragPetWindow?.('start', point(e))
  }
  const onPointerMove = (e: React.PointerEvent) => {
    const p = press.current
    if (!p) return
    if (!p.moved && Math.hypot(e.screenX - p.x, e.screenY - p.y) < DRAG_SLOP) return
    p.moved = true
    window.conduit.dragPetWindow?.('move', point(e))
  }
  const onPointerUp = (e: React.PointerEvent) => {
    const p = press.current
    press.current = null
    if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId)
    if (!p) return
    if (p.moved) {
      window.conduit.dragPetWindow?.('end', point(e))
      return
    }
    // A click, not a drag: main stops holding it as dragged.
    window.conduit.dragPetWindow?.('cancel', point(e))
    // A second click within the wait is a double click: Conduit shows or hides, and the ask is dropped.
    if (clickTimer.current !== undefined) {
      window.clearTimeout(clickTimer.current)
      clickTimer.current = undefined
      window.conduit.actOnPetWindow?.('toggle-app')
      return
    }
    clickTimer.current = window.setTimeout(() => {
      clickTimer.current = undefined
      window.conduit.actOnPetWindow?.('ask')
    }, DOUBLE_CLICK_MS)
  }

  return (
    <div className="pet-window" ref={frame} data-bubble={bubble ? bubbleLook : undefined}>
      {bubble ? (
        <div className="pet-window-bubble pet-look" data-bubble={bubbleLook} role="status">
          {said?.chat ? (
            <button className="pet-line pet-said pet-reply" title={t('Open the chat')} onClick={() => window.conduit.actOnPetWindow?.('open', pet?.host, said.id)}>
              {said.text}
            </button>
          ) : said ? (
            <div className={`pet-line pet-said${said.tone ? ` ${said.tone}` : ''}`}>{said.text}</div>
          ) : null}
          {needs > 0 ? (
            <button className="link" onClick={() => window.conduit.actOnPetWindow?.('needs')}>
              {needs === 1 ? t('{count} needs you@@one', { count: needs }) : t('{count} need you', { count: needs })}
            </button>
          ) : null}
        </div>
      ) : null}
      <button
        className="pet-grab"
        aria-label={label}
        title={activity.running && activity.doing ? `${botTitle} · ${activity.doing}` : botTitle}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={e => {
          // The system took the press: main lets the pet go where it is, so it isn't held as dragged.
          if (press.current) window.conduit.dragPetWindow?.('cancel', point(e))
          press.current = null
        }}
        onPointerEnter={() => setHovered(true)}
        onPointerLeave={() => setHovered(false)}
        onContextMenu={e => {
          e.preventDefault()
          window.conduit.actOnPetWindow?.('menu')
        }}
        onKeyDown={e => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault()
            window.conduit.actOnPetWindow?.('ask')
          }
        }}
      >
        <PetSprite info={info} state={state} height={height} mirror={mirror} walk={walk ?? undefined} />
      </button>
    </div>
  )
}
