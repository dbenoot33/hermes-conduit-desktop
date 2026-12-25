/**
 * What of an app's page is drawn over the shared browser's page area, read in
 * the page that holds it: the chat's own panel (SharedBrowser.tsx) and a window
 * holding a chat in a frame (frameAt.ts). Nothing else of the app's, so the
 * Studio window can use it without the main window's state.
 */
/** The points of the page area checked for something of the app's drawn over it: its middle and near each corner. */
export function coverPoints(rect: { left: number; top: number; width: number; height: number }): [number, number][] {
  const inset = Math.min(12, rect.width / 4, rect.height / 4)
  const [l, t, r, b] = [rect.left + inset, rect.top + inset, rect.left + rect.width - inset, rect.top + rect.height - inset]
  return [
    [rect.left + rect.width / 2, rect.top + rect.height / 2],
    [l, t],
    [r, t],
    [l, b],
    [r, b],
    [rect.left + rect.width / 2, t],
    [rect.left + rect.width / 2, b]
  ]
}

/** What the app draws above everything else: a menu or a popover that only reaches over the page's edge misses every one of coverPoints. */
export const OVER_PAGE = '[role=menu],[role=listbox],[role=dialog],[role=alertdialog],[role=tooltip]'

/** Whether a box drawn by the app reaches over the page area. */
export function reachesOver(rect: { left: number; top: number; right: number; bottom: number }, over: { left: number; top: number; right: number; bottom: number; width: number; height: number }): boolean {
  return over.width > 0 && over.height > 0 && over.left < rect.right && over.right > rect.left && over.top < rect.bottom && over.bottom > rect.top
}

type Box = { left: number; top: number; right: number; bottom: number; width: number; height: number }

/** A box cut down to what the boxes that clip it leave of it. */
export function clippedBox(box: Pick<Box, 'left' | 'top' | 'right' | 'bottom'>, clips: Pick<Box, 'left' | 'top' | 'right' | 'bottom'>[]): Box {
  const left = Math.max(box.left, ...clips.map(clip => clip.left))
  const top = Math.max(box.top, ...clips.map(clip => clip.top))
  const right = Math.min(box.right, ...clips.map(clip => clip.right))
  const bottom = Math.min(box.bottom, ...clips.map(clip => clip.bottom))
  return { left, top, right, bottom, width: Math.max(0, right - left), height: Math.max(0, bottom - top) }
}

/**
 * The part of an element that is drawn: its box, cut by every scrolling or
 * clipping box it sits in. A menu inside the chat's scroller has a box that
 * runs past the scroller's edge while nothing of it is drawn there. A fixed
 * one is clipped by nothing, and an absolute one only from the box it is
 * placed against.
 */
export function drawnBox(element: Element): Box {
  const clips: DOMRect[] = []
  let node: Element | null = element
  while (node) {
    const style = getComputedStyle(node)
    if (style.position === 'fixed') break
    const parent: Element | null = style.position === 'absolute' && node instanceof HTMLElement ? node.offsetParent : node.parentElement
    if (!parent || parent === document.body || parent === document.documentElement) break
    const around = getComputedStyle(parent)
    if (around.overflowX !== 'visible' || around.overflowY !== 'visible') clips.push(parent.getBoundingClientRect())
    node = parent
  }
  return clippedBox(element.getBoundingClientRect(), clips)
}
