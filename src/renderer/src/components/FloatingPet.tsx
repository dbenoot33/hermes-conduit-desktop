import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { t } from '@shared/i18n'
import type { PendingRequest } from '@shared/ipc'
import {
  $petLines,
  $petPlace,
  $petsOut,
  $petSize,
  $petVisible,
  $petsShown,
  DEFAULT_FRAME_H,
  DEFAULT_FRAME_W,
  DEFAULT_PET_SCALE,
  isOut,
  petPoint,
  petStateFor,
  placeOf,
  popOutPet,
  savePetPlace,
  usePet,
  useStore,
  $petBubble,
  type PetActivity
} from '../state/pets'
import { popsOut, type PetSaid } from '@shared/petWindows'
import { $petsRoam, restMs, stepToward, strollTarget, strolls } from '../state/petRoam'
import { PetSprite } from './PetSprite'
import { RequestCard } from './RequestCard'

/** How long a finished or failed turn's beat plays before the pet settles. */
const BEAT_MS = 1600
/** A press that moves less than this is a click, not a drag. */
const DRAG_SLOP = 4

interface Props {
  /** The bot whose chat is on screen: its pet is the one shown. */
  profile: string | null | undefined
  botTitle: string
  activity: PetActivity
  /** The on-screen chat's approvals and questions: the first is answered right in the bubble. */
  requests: readonly PendingRequest[]
  /** Everything waiting on you, in every chat and on every dashboard. */
  needsCount: number
  onOpenNeeds?: () => void
  chatTitle?: string
  /** The chat on screen: another one shown, even the same bot's, is no turn ending. */
  chatId?: string
  /** Files dropped on the pet: they attach to the bot's chat on screen, as a drop on the chat does. */
  onFiles?: (files: File[]) => void
  /** What the bot is saying through its pet (the plugin's conduit_pet_say). */
  said?: PetSaid
}

/**
 * The bot on screen's pet, floating over the main window as in Hermes
 * Desktop: drag it anywhere, and it stays there, kept wholly inside the window
 * and below the title bar as the window changes size. It faces the middle of
 * the window, and its pose follows the chat's turn.
 *
 * Its bubble shows what waits on you: the chat's approval or question, to
 * answer right there, and how many more wait in Needs you; plugins' lines
 * (`ctx.pet.say`) under their names; and what the bot itself says through
 * its pet (the plugin's `conduit_pet_say`). A click on the pet opens or closes it.
 *
 * Dragged past the window's edge and let go, it pops out into a window of its
 * own over every app (PetWindow), and the main window shows no pet for that
 * bot until it's dropped back in (pets stage 2).
 *
 * Files dropped on it attach to its bot's chat; with wandering on, it strolls
 * the window now and then while its bot rests (state/petRoam.ts) (stage 3).
 */
export function FloatingPet({ profile, botTitle, activity, requests, needsCount, onOpenNeeds, chatTitle, chatId, onFiles, said }: Props) {
  const shown = useStore($petsShown)
  // Only the main window's pets pop out: a dashboard window's bots are another Hermes'.
  const out = isOut(useStore($petsOut), profile) && canPopOut()
  const pet = usePet(profile, undefined, shown)
  const info = out ? null : pet
  const size = useStore($petSize)
  const lines = useStore($petLines)
  const place = useStore($petPlace)
  const [drag, setDrag] = useState<{ x: number; y: number } | null>(null)
  /** The pointer is past the window's edge: let go, the pet pops out. */
  const [leaving, setLeaving] = useState(false)
  const [view, setView] = useState({ width: window.innerWidth, height: window.innerHeight })
  const [open, setOpen] = useState(false)
  const beat = useTurnBeat(activity, `${(profile || 'default').toLowerCase()}\n${chatId ?? ''}`)
  const [dropping, setDropping] = useState(false)
  // Wandering: the stroll's x while it walks (null at rest) and which way it faces.
  const roams = useStore($petsRoam)
  const bubbleLook = useStore($petBubble)
  const [roamX, setRoamX] = useState<number | null>(null)
  const [roamDir, setRoamDir] = useState(0)
  const geometry = useRef<{ x: number; y: number; width: number; height: number; view: { width: number; height: number } } | null>(null)

  useEffect(() => {
    const resized = () => setView({ width: window.innerWidth, height: window.innerHeight })
    window.addEventListener('resize', resized)
    return () => window.removeEventListener('resize', resized)
  }, [])

  const visible = !!info
  useLayoutEffect(() => {
    $petVisible.set(visible)
    return () => $petVisible.set(false)
  }, [visible])

  // A newly waiting request opens the bubble; once nothing waits it closes again.
  const firstRequest = requests[0]
  useEffect(() => {
    if (firstRequest) setOpen(true)
  }, [firstRequest?.id])

  const press = useRef<{ startX: number; startY: number; fromX: number; fromY: number; moved: boolean } | null>(null)

  const resting = !activity.running && !activity.needsYou && !beat.done && !beat.failed
  // It stays put while pressed (a drag starts from where it stands), while dropped on, and while its bubble says something.
  const [pressing, setPressing] = useState(false)
  const speaks = !!said || lines.some(line => !line.until || line.until > Date.now())
  const wanders = roams && resting && visible && !drag && !pressing && !open && !dropping && !speaks && !reducesMotion()
  // A file drag that ends off the pet (Esc, dropped elsewhere) leaves no dropping pose behind.
  useEffect(() => {
    if (!dropping) return
    const done = () => setDropping(false)
    window.addEventListener('dragend', done)
    window.addEventListener('drop', done)
    return () => {
      window.removeEventListener('dragend', done)
      window.removeEventListener('drop', done)
    }
  }, [dropping])
  useEffect(() => {
    if (!wanders) return
    let timer: ReturnType<typeof setTimeout> | undefined
    let frame = 0
    let x: number | null = null
    // Where a stroll ends (or is cut short) is kept, as a drag's drop is.
    const settle = () => {
      const g = geometry.current
      if (x !== null && g) savePetPlace(placeOf({ x, y: g.y }, g.view, g))
      x = null
      setRoamX(null)
      setRoamDir(0)
    }
    const rest = () => {
      timer = setTimeout(step, restMs())
    }
    const step = () => {
      const g = geometry.current
      if (!g || !strolls()) return rest()
      const target = strollTarget(g.x, g.width, g.view.width)
      if (Math.abs(target - g.x) < 2) return rest()
      x = g.x
      setRoamDir(Math.sign(target - g.x))
      let last = performance.now()
      const walk = (now: number) => {
        x = stepToward(x ?? target, target, (now - last) / 1000)
        last = now
        setRoamX(x)
        if (x === target) {
          settle()
          rest()
          return
        }
        frame = requestAnimationFrame(walk)
      }
      frame = requestAnimationFrame(walk)
    }
    rest()
    return () => {
      clearTimeout(timer)
      cancelAnimationFrame(frame)
      settle()
    }
  }, [wanders])

  if (!info) return null
  const height = Math.round((info.frameH ?? DEFAULT_FRAME_H) * (info.scale ?? DEFAULT_PET_SCALE) * size)
  const width = Math.round((height * (info.frameW ?? DEFAULT_FRAME_W)) / (info.frameH ?? DEFAULT_FRAME_H))
  const box = { width, height }
  const kept = petPoint(place, view, box)
  const at = drag ?? (roamX !== null ? { x: roamX, y: kept.y } : kept)
  geometry.current = { x: at.x, y: at.y, width, height, view }
  // The sheet's pets face left: one on the window's left half turns to face the middle, a strolling one the way it goes.
  const mirror = roamX !== null ? roamDir > 0 : at.x + width / 2 < view.width / 2
  // `failed` names how the last turn ended; it shows only as the beat after it ends.
  const state = roamX !== null ? 'run' : petStateFor({ ...activity, failed: beat.failed, done: beat.done })
  // A plugin's line shows when nothing of the bot's own waits on you, the newest one only, as in Hermes Desktop.
  const newest = lines.filter(line => !line.until || line.until > Date.now()).at(-1)
  const liveLines = newest && !(open && firstRequest) ? [newest] : []
  // The bot's own line goes above plugins' lines, and makes way for a request being answered too.
  const saidNow = said && !(open && firstRequest) ? said : null
  const more = Math.max(0, needsCount - (firstRequest ? 1 : 0))
  const bubble = (open && (!!firstRequest || more > 0)) || liveLines.length > 0 || !!saidNow
  // The bubble opens on the side with room: above the pet unless it sits near the top.
  const below = at.y < view.height / 2

  const onPointerDown = (e: React.PointerEvent) => {
    if (e.button !== 0) return
    e.currentTarget.setPointerCapture(e.pointerId)
    press.current = { startX: e.clientX, startY: e.clientY, fromX: at.x, fromY: at.y, moved: false }
    setPressing(true)
  }
  const onPointerMove = (e: React.PointerEvent) => {
    const p = press.current
    if (!p) return
    const dx = e.clientX - p.startX
    const dy = e.clientY - p.startY
    if (!p.moved && Math.hypot(dx, dy) < DRAG_SLOP) return
    p.moved = true
    const dropped = petPoint(placeOf({ x: p.fromX + dx, y: p.fromY + dy }, view, box), view, box)
    setDrag(dropped)
    setLeaving(canPopOut() && popsOut({ x: e.clientX, y: e.clientY }, view))
  }
  const onPointerUp = (e: React.PointerEvent) => {
    const p = press.current
    press.current = null
    setPressing(false)
    if (e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId)
    if (!p) return
    if (!p.moved) {
      setOpen(o => !o)
      return
    }
    setDrag(null)
    setLeaving(false)
    // Let go past the window's edge: it floats over everything in a window of its own, its middle at the pointer.
    if (canPopOut() && popsOut({ x: e.clientX, y: e.clientY }, view)) {
      setOpen(false)
      popOutPet(profile || 'default', { x: e.screenX, y: e.screenY })
      return
    }
    savePetPlace(placeOf({ x: p.fromX + (e.clientX - p.startX), y: p.fromY + (e.clientY - p.startY) }, view, box))
  }
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault()
      setOpen(o => !o)
    }
  }

  // Files dropped on the pet go to its bot's chat.
  const filesIn = (e: React.DragEvent) => !!onFiles && Array.from(e.dataTransfer?.types ?? []).includes('Files')
  const onDragOver = (e: React.DragEvent) => {
    if (!filesIn(e)) return
    e.preventDefault()
    e.stopPropagation()
    e.dataTransfer.dropEffect = 'copy'
    if (!dropping) setDropping(true)
  }
  const onDragLeave = (e: React.DragEvent) => {
    if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDropping(false)
  }
  const onDrop = (e: React.DragEvent) => {
    if (!filesIn(e)) return
    e.preventDefault()
    e.stopPropagation()
    setDropping(false)
    const files = Array.from(e.dataTransfer.files)
    if (files.length) onFiles?.(files)
  }

  return (
    <div
      className={`floating-pet${drag ? ' dragging' : ''}${leaving ? ' leaving' : ''}${dropping ? ' dropping' : ''}`}
      style={{ left: at.x, top: at.y, width, height }}
      onDragOver={onDragOver}
      onDragEnter={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={onDrop}
    >
      {bubble ? (
        <div
          className={`pet-bubble pet-look${below ? ' below' : ''}${at.x + width / 2 < view.width / 2 ? ' left' : ''}`}
          data-bubble={bubbleLook}
          role="status"
        >
          <div className="pet-bubble-body">
            {saidNow ? (
              <div className={`pet-line pet-said${saidNow.tone ? ` ${saidNow.tone}` : ''}`}>
                <span>{saidNow.text}</span>
              </div>
            ) : null}
            {liveLines.map(line => (
              <div key={`${line.pluginId}\n${line.id}`} className={`pet-line${line.tone ? ` ${line.tone}` : ''}`}>
                <span className="pet-line-from">{line.pluginName}</span>
                <span>{line.text}</span>
              </div>
            ))}
            {open && firstRequest ? <RequestCard request={firstRequest} chatTitle={chatTitle} /> : null}
            {open && more > 0 && onOpenNeeds ? (
              <button className="link pet-more" onClick={onOpenNeeds}>
                {firstRequest
                  ? more === 1
                    ? t('{count} more needs you', { count: more })
                    : t('{count} more need you', { count: more })
                  : more === 1
                    ? t('{count} needs you@@one', { count: more })
                    : t('{count} need you', { count: more })}
              </button>
            ) : null}
          </div>
        </div>
      ) : null}
      <button
        className="pet-grab"
        aria-label={t('{agent}’s pet, {pet}', { agent: botTitle, pet: info.displayName ?? info.slug ?? '' })}
        aria-expanded={bubble}
        title={info.displayName ?? undefined}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={() => {
          press.current = null
          setPressing(false)
          setDrag(null)
          setLeaving(false)
        }}
        onKeyDown={onKeyDown}
      >
        <PetSprite info={info} state={dropping ? 'jump' : state} height={height} mirror={mirror} />
      </button>
    </div>
  )
}

const reducesMotion = () => typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches

/** The main window's page, whose pets pop out (every other window's page names its kind). */
const canPopOut = () => !document.documentElement.dataset.window

/**
 * A turn's ending as a short beat: a wave once it finishes, the failed pose once it ends in an error.
 * `subject` is whose turns these are (the bot and its chat): another chat shown is no turn ending, so the pet doesn't wave.
 */
export function useTurnBeat(activity: PetActivity, subject = ''): Pick<PetActivity, 'done' | 'failed'> {
  const [beat, setBeat] = useState<Pick<PetActivity, 'done' | 'failed'>>({})
  const was = useRef(activity.running)
  const whose = useRef(subject)
  useEffect(() => {
    if (whose.current !== subject) {
      // The render that names the new chat may still carry the old one's transcript (it resets after
      // commit), so its `running` isn't the new chat's: start as not running, and the new chat's own
      // renders arm it again.
      whose.current = subject
      was.current = false
      setBeat(current => (current.done || current.failed ? {} : current))
      return
    }
    const ended = was.current && !activity.running
    was.current = activity.running
    // A new turn ends the beat at once: it never outlives the pause between turns.
    if (!ended) {
      if (activity.running) setBeat(current => (current.done || current.failed ? {} : current))
      return
    }
    setBeat(activity.failed ? { failed: true } : { done: true })
  }, [activity.running, activity.failed, subject])
  // A beat lasts BEAT_MS from when it's set, unless a new turn starts or another chat is shown (failed flipping doesn't cut it).
  useEffect(() => {
    if (!beat.done && !beat.failed) return
    const timer = setTimeout(() => setBeat({}), BEAT_MS)
    return () => clearTimeout(timer)
  }, [beat])
  return beat
}
