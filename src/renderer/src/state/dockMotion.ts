import { useLayoutEffect, useRef, type RefObject } from 'react'
import { motionStill } from './panelMotion'

/**
 * The bars between a chat and its message box (plan, queue, background work,
 * a take over offer) and the question over it, opening and closing instead of
 * shoving the chat in one frame, as the phone's do.
 *
 * Each bar decides for itself whether it draws anything, so this watches
 * their box rather than the bars: one that comes in grows from nothing, and a
 * copy of one that went folds away where it was. The chat beside it changes
 * size with it, and keeps its end in view as it does for a drag.
 *
 * Still for a moment after another chat opens, whose bars are its own and not
 * news, and under Reduce Motion.
 */
export const DOCK_OPEN_MS = 200
export const DOCK_CLOSE_MS = 160
/** How long a chat just opened has for its bars to come in, still. */
export const DOCK_SETTLE_MS = 700
const EASE = 'cubic-bezier(0.2, 0, 0, 1)'

type Size = { height: number; marginTop: string; marginBottom: string; paddingTop: string; paddingBottom: string }

const folded = (height: number, opacity: number): Keyframe => ({
  height: `${height}px`,
  minHeight: '0px',
  opacity,
  ...(height ? {} : { marginTop: '0px', marginBottom: '0px', paddingTop: '0px', paddingBottom: '0px', borderTopWidth: '0px', borderBottomWidth: '0px' })
})
const whole = ({ height, ...edges }: Size): Keyframe => ({ height: `${height}px`, opacity: 1, ...edges })

function sizeOf(bar: HTMLElement): Size {
  const { marginTop, marginBottom, paddingTop, paddingBottom } = getComputedStyle(bar)
  return { height: bar.getBoundingClientRect().height, marginTop, marginBottom, paddingTop, paddingBottom }
}

/** Which bar it is, whether it's open or folded to its line. */
const kindOf = (bar: Element) => [...bar.classList].filter(name => name !== 'open' && name !== 'blocked').join(' ')

export function useDockMotion(box: RefObject<HTMLElement | null>, chatKey: string) {
  const stillUntil = useRef(0)
  const going = useRef(new Map<HTMLElement, () => void>())
  useLayoutEffect(() => {
    stillUntil.current = performance.now() + DOCK_SETTLE_MS
    // The last chat's bars don't fold away over this one's.
    for (const remove of [...going.current.values()]) remove()
  }, [chatKey])
  useLayoutEffect(() => {
    const el = box.current
    if (!el || typeof MutationObserver !== 'function') return
    const ghosts = going.current
    /** Every bar's size as last drawn: one that's gone can't be measured. */
    const sizes = new Map<Element, Size>()
    const drawn = typeof ResizeObserver === 'function' ? new ResizeObserver(entries => {
      for (const { target } of entries) if (target.parentElement === el) sizes.set(target, sizeOf(target as HTMLElement))
    }) : null
    const keep = (bar: HTMLElement) => {
      sizes.set(bar, sizeOf(bar))
      drawn?.observe(bar)
    }
    const moves = () => !motionStill() && performance.now() >= stillUntil.current && document.visibilityState !== 'hidden'

    const open = (bar: HTMLElement) => {
      keep(bar)
      if (!moves() || typeof bar.animate !== 'function') return
      const size = sizes.get(bar)!
      // Back before it had folded away: it opens from where that was.
      const ghost = [...ghosts.keys()].find(one => kindOf(one) === kindOf(bar))
      const from = ghost ? Math.min(size.height, ghost.getBoundingClientRect().height) : 0
      if (ghost) ghosts.get(ghost)!()
      const before = bar.style.overflow
      bar.style.overflow = 'clip'
      const animation = bar.animate([folded(from, from ? 0.5 : 0), whole(size)], { duration: DOCK_OPEN_MS, easing: EASE })
      const done = () => {
        window.clearTimeout(late)
        bar.style.overflow = before
      }
      // A move that never finishes (a hidden window may not run it) still lets go.
      const late = window.setTimeout(done, DOCK_OPEN_MS + 150)
      animation.onfinish = done
    }

    const close = (bar: HTMLElement, after: Node | null, before: Node | null) => {
      const size = sizes.get(bar)
      sizes.delete(bar)
      drawn?.unobserve(bar)
      if (!size?.height || !moves()) return
      const ghost = bar.cloneNode(true) as HTMLElement
      if (typeof ghost.animate !== 'function') return
      ghost.setAttribute('aria-hidden', 'true')
      ghost.removeAttribute('aria-live')
      ghost.inert = true
      ghost.style.overflow = 'clip'
      ghost.style.pointerEvents = 'none'
      const animation = ghost.animate([whole(size), folded(0, 0)], { duration: DOCK_CLOSE_MS, easing: EASE, fill: 'forwards' })
      const remove = () => {
        window.clearTimeout(late)
        ghosts.delete(ghost)
        ghost.remove()
      }
      const late = window.setTimeout(remove, DOCK_CLOSE_MS + 150)
      animation.onfinish = remove
      ghosts.set(ghost, remove)
      el.insertBefore(ghost, before?.parentNode === el ? before : after?.parentNode === el ? after.nextSibling : null)
    }

    for (const bar of el.children) if (bar instanceof HTMLElement) keep(bar)
    // Told after the change is on the page and before it's drawn.
    const observer = new MutationObserver(records => {
      for (const record of records) {
        for (const node of record.removedNodes) {
          if (node instanceof HTMLElement && node.parentNode !== el && sizes.has(node)) close(node, record.previousSibling, record.nextSibling)
        }
        for (const node of record.addedNodes) {
          if (node instanceof HTMLElement && node.parentNode === el && !ghosts.has(node) && !sizes.has(node)) open(node)
        }
      }
    })
    observer.observe(el, { childList: true })
    return () => {
      observer.disconnect()
      drawn?.disconnect()
      for (const remove of [...ghosts.values()]) remove()
    }
  }, [box])
}
