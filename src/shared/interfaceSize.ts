/**
 * Settings › Appearance › Interface size (desktop issue 2664): how big
 * Conduit's windows are drawn, everything in them together. Chat text size
 * is its own setting and works on top of it.
 */
import type { Rect } from './windowPlaces'

/** The sizes offered, normal at 1. At the largest a small laptop's screen still holds the window's layout. */
export const INTERFACE_SIZES = [0.8, 0.9, 1, 1.1, 1.25, 1.5] as const

/** The size kept in the settings file, or asked for by a page: normal for anything that isn't one of the sizes. */
export function storedInterfaceSize(value: unknown): number {
  return (INTERFACE_SIZES as readonly unknown[]).includes(value) ? (value as number) : 1
}

/** A window's smallest size at `size`, so its layout keeps the room it was drawn for; never past its screen. */
export function sizedMinimum(min: { width: number; height: number }, size: number, area: Pick<Rect, 'width' | 'height'>): { width: number; height: number } {
  return { width: Math.min(area.width, Math.round(min.width * size)), height: Math.min(area.height, Math.round(min.height * size)) }
}

/** The Mac's three window buttons as one box, in points: they keep their size whatever the page's. */
const BUTTONS = { width: 52, height: 12 }

/** Where the Mac's window buttons go at `size`: centred on the same spot of the rail as at the normal size. */
export function sizedButtons(at: { x: number; y: number }, size: number): { x: number; y: number } {
  return {
    x: Math.round((at.x + BUTTONS.width / 2) * size - BUTTONS.width / 2),
    y: Math.round((at.y + BUTTONS.height / 2) * size - BUTTONS.height / 2)
  }
}
