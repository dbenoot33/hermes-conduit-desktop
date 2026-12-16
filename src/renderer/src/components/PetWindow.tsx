import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { t } from '@shared/i18n'
import type { PetOut } from '@shared/petWindows'
import { DEFAULT_FRAME_H, DEFAULT_FRAME_W, DEFAULT_PET_SCALE, $petBubble, $petSize, petStateFor, usePet, usePetRead, useStore } from '../state/pets'
import { PetSprite } from './PetSprite'
import { useTurnBeat } from './FloatingPet'

/** A press that moves less than this is a click, not a drag. */
const DRAG_SLOP = 4
/** How long a click waits to see whether it's the first of a double click. */
const DOUBLE_CLICK_MS = 260

/**
 * A bot's pet popped out of the main window (pets stage 2): alone in a small
 * window over every app, its pose following its bot's work as the main
 * window tells it. A click asks the bot in Quick Ask, a double click shows or
 * hides Conduit, a right click has the rest (putting it back in the window
 * among them), and a drag moves it; dropped over the main window it goes back
 * in. Its bubble says what of the bot's waits on you, and what the bot says
 * through its pet.
 */
export function PetWindow({ profile }: { profile: string }) {
  const [pet, setPet] = useState<PetOut | null>(null)
  const info = usePet(profile)
  const read = usePetRead(profile)
  const size = useStore($petSize)
  const bubbleLook = useStore($petBubble)
  const frame = useRef<HTMLDivElement>(null)
  const press = useRef<{ x: number; y: number; moved: boolean } | null>(null)
  const clickTimer = useRef<number | undefined>(undefined)
  const activity = pet?.activity ?? {}
  const beat = useTurnBeat(activity, profile.toLowerCase())

  useEffect(() => {
    const off = window.conduit.onPetWindowState?.(setPet)
    void window.conduit.petWindowState?.().then(state => setPet(current => current ?? state))
    return off
  }, [])
  useEffect(() => () => window.clearTimeout(clickTimer.current), [])

  // Read, and its bot has no pet (turned off elsewhere): it goes back into the main window, rather than stay out hidden.
  const gone = read && !info
  useEffect(() => {
    if (gone) window.conduit.actOnPetWindow?.('gone')
  }, [gone])

  const needs = pet?.needs ?? 0
  const said = pet?.said
  const bubble = needs > 0 || !!said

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
  const mirror = window.screenX + width / 2 < (screen.availLeft ?? 0) + screen.availWidth / 2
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
    <div className="pet-window" ref={frame}>
      {bubble ? (
        <div className="pet-window-bubble pet-look" data-bubble={bubbleLook} role="status">
          {said ? <div className={`pet-line pet-said${said.tone ? ` ${said.tone}` : ''}`}>{said.text}</div> : null}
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
        onPointerCancel={() => {
          press.current = null
        }}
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
        <PetSprite info={info} state={state} height={height} mirror={mirror} />
      </button>
    </div>
  )
}
