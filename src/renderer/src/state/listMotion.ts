import { useLayoutEffect, useRef, type RefObject } from 'react'
import { motionStill } from './panelMotion'

/**
 * Rows that glide to their new place when a list reorders, instead of
 * jumping (docs/design/animation-libraries.md in hermes-conduit, "Lists that
 * reorder"): a bot that starts working or a group chat that moves up in the
 * Bots sidebar, a chat that moves up in Chats, a Kanban card changing column.
 *
 * Each row carries `data-motion-key`, unique in its list. After every render
 * the hook compares where each row is now with where it was, inside the
 * container (so scrolling isn't a move), and plays the difference back as a
 * `translate` that settles to nothing. Only transform moves, so many rows stay
 * smooth, and a move already under way carries on from where it is.
 *
 * `enter` fades a new row in; `exit` fades a removed one out where it was,
 * from a copy laid over the list (React has already taken the row away).
 * Nothing moves the first time the list draws, or under Reduce Motion.
 *
 * A list inside another's row (a bot's workstreams under its row) moves by
 * itself: the outer list takes its box along and leaves its rows to it.
 * `resizes` is for rows that change height by themselves: their list learns
 * where they are then, so the next render doesn't play that back as a move.
 */
export const LIST_MOVE_MS = 240
const EASE = 'cubic-bezier(0.2, 0, 0, 1)'

/** Where a row is in its list's content (scrolling aside), and how far the boxes inside the list had scrolled it then. */
type Place = { x: number; y: number; width: number; height: number; scrollX: number; scrollY: number }
/** A move under way: its animation, and where it started from (an entering row fades in from 4px up). */
type Move = { animation: Animation; dx: number; dy: number; entering: boolean }
/** Where a move has its row now, from how far it has run: the translate and the opacity. */
type Seen = { dx: number; dy: number; opacity: number }

export function useListMotion(container: RefObject<HTMLElement | null>, options: { enter?: boolean; exit?: boolean; resizes?: boolean } = {}) {
  const places = useRef<Map<string, Place> | null>(null)
  const rows = useRef(new Map<string, HTMLElement>())
  const moving = useRef(new Map<string, Move>())
  const drawnIn = useRef<HTMLElement | null>(null)
  // The ghosts still fading out, each taken away at once if the list goes first (desktop#885).
  const leaving = useRef(new Set<() => void>())
  const sizes = useRef<ResizeObserver | null>(null)
  useLayoutEffect(() => {
    const now = leaving.current
    return () => {
      for (const remove of [...now]) remove()
      sizes.current?.disconnect()
      sizes.current = null
    }
  }, [])
  useLayoutEffect(() => {
    const box = container.current
    // A list drawn afresh (its box went away and came back) starts still, as on its first draw.
    if (box !== drawnIn.current) {
      places.current = null
      rows.current = new Map()
      moving.current = new Map()
      sizes.current?.disconnect()
      drawnIn.current = box
    }
    if (!box) return
    box.dataset.motionList = ''
    // A list kept but hidden (display: none) measures every row at nothing: it starts still once it shows again.
    if (!box.getClientRects().length) {
      for (const move of moving.current.values()) move.animation.cancel()
      places.current = null
      rows.current = new Map()
      moving.current = new Map()
      return
    }
    const before = places.current
    const still = motionStill()
    const next = new Map<string, Place>()
    const nextRows = new Map<string, HTMLElement>()
    const starts: { row: HTMLElement; key: string; dx: number; dy: number; entering: boolean }[] = []
    for (const { key, row, place, offsetX, offsetY } of placesIn(box, moving.current)) {
      next.set(key, place)
      nextRows.set(key, row)
      if (!before || still || typeof row.animate !== 'function') continue
      const was = before.get(key)
      if (!was) {
        if (options.enter) starts.push({ row, key, dx: 0, dy: 0, entering: true })
        continue
      }
      // Moved in the list's content: played back from where it was seen (a card from one lane to
      // another, each scrolled its own way), to where it's seen now.
      const moved = Math.abs(was.x - place.x) >= 1 || Math.abs(was.y - place.y) >= 1
      const dx = was.x - was.scrollX + offsetX - (place.x - place.scrollX)
      const dy = was.y - was.scrollY + offsetY - (place.y - place.scrollY)
      // A row that didn't move this time keeps any move under way as it is.
      if (moved && (Math.abs(dx) >= 1 || Math.abs(dy) >= 1)) starts.push({ row, key, dx, dy, entering: false })
    }
    for (const { row, key, dx, dy, entering } of starts) {
      moving.current.get(key)?.animation.cancel()
      const animation = entering
        ? row.animate(
            [
              { opacity: 0, translate: '0 -4px' },
              { opacity: 1, translate: '0 0' }
            ],
            { duration: LIST_MOVE_MS, easing: EASE }
          )
        : row.animate([{ translate: `${dx}px ${dy}px` }, { translate: '0 0' }], { duration: LIST_MOVE_MS, easing: EASE })
      moving.current.set(key, { animation, dx, dy, entering })
      animation.onfinish = () => {
        if (moving.current.get(key)?.animation === animation) moving.current.delete(key)
      }
    }
    // A row that's gone takes its move with it; its ghost starts where the move had it (desktop#885).
    const seenGone = new Map<string, Seen>()
    for (const [key, move] of moving.current) {
      if (nextRows.has(key)) continue
      seenGone.set(key, seenNow(move))
      move.animation.cancel()
      moving.current.delete(key)
    }
    if (options.exit && before && !still) {
      for (const [key, was] of before) {
        const gone = rows.current.get(key)
        if (next.has(key) || !gone) continue
        leave(box, gone, was, seenGone.get(key), leaving.current)
      }
    }
    if (options.resizes && typeof ResizeObserver === 'function') {
      const watch = (sizes.current ??= new ResizeObserver(() => {
        if (!places.current || !drawnIn.current?.getClientRects().length) return
        places.current = new Map(placesIn(drawnIn.current, moving.current).map(({ key, place }) => [key, place]))
      }))
      const seen = new Set(rows.current.values())
      for (const row of nextRows.values()) if (!seen.delete(row)) watch.observe(row)
      for (const row of seen) watch.unobserve(row)
    }
    places.current = next
    rows.current = nextRows
  })
}

/** Each of a list's own rows, where it is in the list's content, less how far a move under way has it from there. */
function placesIn(box: HTMLElement, moving: ReadonlyMap<string, Move>) {
  const boxRect = box.getBoundingClientRect()
  const originX = boxRect.left - box.scrollLeft
  const originY = boxRect.top - box.scrollTop
  const found = new Map<string, { key: string; row: HTMLElement; place: Place; offsetX: number; offsetY: number }>()
  for (const row of box.querySelectorAll<HTMLElement>('[data-motion-key]')) {
    const key = row.dataset.motionKey!
    if (found.has(key) || row.parentElement?.closest('[data-motion-list]') !== box) continue
    // Where a move under way has it now, so a second move starts there rather than snapping.
    const [offsetX, offsetY] = moving.has(key) ? currentTranslate(row) : [0, 0]
    const rect = row.getBoundingClientRect()
    // Inside the list's own scrolling (a Kanban lane scrolls by itself), so a scroll is never a move.
    const [scrollX, scrollY] = scrolledWithin(row, box)
    const place = { x: rect.left - originX - offsetX + scrollX, y: rect.top - originY - offsetY + scrollY, width: rect.width, height: rect.height, scrollX, scrollY }
    found.set(key, { key, row, place, offsetX, offsetY })
  }
  return [...found.values()]
}

/** How far the boxes between a row and its list have scrolled it. */
function scrolledWithin(row: HTMLElement, box: HTMLElement): [number, number] {
  let x = 0
  let y = 0
  for (let at = row.parentElement; at && at !== box; at = at.parentElement) {
    x += at.scrollLeft
    y += at.scrollTop
  }
  return [x, y]
}

/** Where a move has its row now: its start offset (and an entering row's fade) less how far it has run. */
function seenNow(move: Move): Seen {
  const progress = Math.min(1, Math.max(0, Number(move.animation.effect?.getComputedTiming?.().progress ?? 1) || 0))
  const left = 1 - progress
  return move.entering ? { dx: 0, dy: -4 * left, opacity: progress } : { dx: move.dx * left, dy: move.dy * left, opacity: 1 }
}

/** The `translate` a running move has a row at now, in pixels. */
function currentTranslate(row: HTMLElement): [number, number] {
  const value = getComputedStyle(row).translate
  if (!value || value === 'none') return [0, 0]
  const [x = '0', y = '0'] = value.split(/\s+/)
  return [parseFloat(x) || 0, parseFloat(y) || 0]
}

/** Lists given `position: relative` for their ghosts: how many ghosts are up, and the inline position to put back. */
const ghosts = new WeakMap<HTMLElement, { count: number; position: string }>()

/** Fades a copy of a removed row out where the row was (where its move had it, `seen`), then takes the copy away. */
function leave(box: HTMLElement, gone: HTMLElement, was: Place, seen: Seen | undefined, leaving: Set<() => void>) {
  const ghost = gone.cloneNode(true) as HTMLElement
  if (typeof ghost.animate !== 'function') return
  // The ghosts need a positioned box; the list's own position comes back once the last one goes.
  if (!ghosts.has(box) && ['static', ''].includes(getComputedStyle(box).position)) {
    ghosts.set(box, { count: 0, position: box.style.position })
    box.style.position = 'relative'
  }
  const held = ghosts.get(box)
  if (held) held.count++
  ghost.removeAttribute('data-motion-key')
  ghost.setAttribute('aria-hidden', 'true')
  ghost.inert = true
  Object.assign(ghost.style, {
    position: 'absolute',
    left: `${was.x - was.scrollX + (seen?.dx ?? 0)}px`,
    top: `${was.y - was.scrollY + (seen?.dy ?? 0)}px`,
    width: `${was.width}px`,
    height: `${was.height}px`,
    margin: '0',
    pointerEvents: 'none'
  })
  box.appendChild(ghost)
  const animation = ghost.animate(
    [
      { opacity: seen?.opacity ?? 1, scale: '1' },
      { opacity: 0, scale: '0.98' }
    ],
    { duration: LIST_MOVE_MS, easing: EASE, fill: 'forwards' }
  )
  let removed = false
  let timer = 0
  const remove = () => {
    if (removed) return
    removed = true
    window.clearTimeout(timer)
    leaving.delete(remove)
    ghost.remove()
    if (held && --held.count === 0) {
      box.style.position = held.position
      ghosts.delete(box)
    }
  }
  animation.onfinish = remove
  leaving.add(remove)
  // A move that never finishes (a hidden window may not run it) still goes.
  timer = window.setTimeout(remove, LIST_MOVE_MS + 150)
}
