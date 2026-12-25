/**
 * A chat page in a frame (<webview>) of one of the app's windows says, through
 * that window, where the frame sits and whether anything of the window is drawn
 * over it: the chat's shared browser lays its page beside the chat there, as a
 * chat window's does. The main window's docked chats (desktop#1088) and the
 * Studio window's film chats both hold one.
 */
import { useEffect, type MutableRefObject } from 'react'
import type { BrowserPlace } from '../../../shared/sharedBrowser'
import { coverPoints, drawnBox, OVER_PAGE, reachesOver } from './pageCover'

/** How a window tells the main process where a frame's page sits (null: gone or hidden). */
export type TellFrameAt = (frameId: number, at: BrowserPlace | null) => void

/** The frame's page, once it has one: Electron's id for it. */
export function frameId(el: HTMLElement): number | null {
  try {
    const id = (el as HTMLElement & { getWebContentsId(): number }).getWebContentsId()
    return Number.isInteger(id) ? id : null
  } catch {
    // Not attached yet.
    return null
  }
}

/** Tells `tell` where the frame sits as it moves, shows, hides or is covered, and that it's gone when the frame goes. */
export function useFrameAt(frame: MutableRefObject<HTMLElement | null>, tell: TellFrameAt): void {
  useEffect(() => {
    let tick = 0
    let last = ''
    let checked = 0
    let covered = false
    let told: number | null = null
    const step = (now: number) => {
      tick = requestAnimationFrame(step)
      // Hidden with the rest of the app and already said so: nothing to measure until it shows.
      if (last === 'hidden' && document.visibilityState === 'hidden') return
      const el = frame.current
      const id = el ? frameId(el) : null
      if (told !== null && id !== told) {
        tell(told, null)
        told = null
        last = ''
      }
      if (!el || id === null) return
      const rect = el.getBoundingClientRect()
      const hidden = document.visibilityState === 'hidden' || rect.width < 1 || rect.height < 1
      if (!hidden && now - checked > 120) {
        checked = now
        covered =
          coverPoints(rect).some(([x, y]) => {
            const top = document.elementFromPoint(x, y)
            return !!top && top !== el && !el.contains(top)
          }) ||
          [...document.querySelectorAll(OVER_PAGE)].some(over => !over.contains(el) && over.checkVisibility({ visibilityProperty: true }) && reachesOver(rect, drawnBox(over)))
      }
      const at = { x: Math.round(rect.left), y: Math.round(rect.top), width: Math.round(rect.width), height: Math.round(rect.height), covered }
      const said = hidden ? 'hidden' : `${at.x},${at.y},${at.width},${at.height},${covered}`
      if (said === last) return
      last = said
      told = id
      tell(id, hidden ? null : at)
    }
    tick = requestAnimationFrame(step)
    return () => {
      cancelAnimationFrame(tick)
      if (told !== null) tell(told, null)
    }
  }, [frame, tell])
}
