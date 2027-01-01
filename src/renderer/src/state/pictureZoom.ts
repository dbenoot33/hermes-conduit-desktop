/**
 * The picture viewer's zoom (desktop#2549): how much larger than its fitted size the picture draws, and how far its
 * middle sits from the stage's, in pixels. Pure, so the viewer only turns events into these.
 */
export interface PictureView {
  scale: number
  x: number
  y: number
}

/** The sizes the limits come from: the picture fitted, the room between the controls, and the picture's own pixels. */
export interface PictureRoom {
  width: number
  height: number
  stageWidth: number
  stageHeight: number
  naturalWidth?: number
}

export const FITTED: PictureView = { scale: 1, x: 0, y: 0 }

/** One press of + or −. */
export const ZOOM_STEP = 1.5

/** Eight times the fitted size, or twice the picture's own pixels where that's more (a very long screenshot). */
export function maxScale(room: PictureRoom): number {
  return Math.max(8, room.width > 0 ? (2 * (room.naturalWidth ?? 0)) / room.width : 0)
}

/** The picture moved no further than its edges coming clear of the controls; one smaller than the room stays in the middle. */
export function placed(view: PictureView, room: PictureRoom): PictureView {
  const scale = Math.min(maxScale(room), Math.max(1, view.scale))
  if (scale === 1) return FITTED
  const within = (at: number, size: number, stage: number) => {
    const most = Math.max(0, (size * scale - stage) / 2)
    return Math.min(most, Math.max(-most, at)) || 0
  }
  return { scale, x: within(view.x, room.width, room.stageWidth), y: within(view.y, room.height, room.stageHeight) }
}

/** Zoomed by `factor` with what's under `at` (from the stage's middle) staying under it. */
export function zoomedAt(view: PictureView, factor: number, at: { x: number; y: number }, room: PictureRoom): PictureView {
  const scale = Math.min(maxScale(room), Math.max(1, view.scale * factor))
  const by = scale / view.scale
  return placed({ scale, x: at.x - (at.x - view.x) * by, y: at.y - (at.y - view.y) * by }, room)
}

/**
 * How much a wheel turn zooms, null for a sideways one. A trackpad's pinch arrives as Ctrl with small turns, so each
 * of those counts for more; a mouse wheel's notch is 100 px.
 */
export function wheelFactor(event: Pick<WheelEvent, 'deltaX' | 'deltaY' | 'deltaMode' | 'ctrlKey'>): number | null {
  if (!event.deltaY || Math.abs(event.deltaX) > Math.abs(event.deltaY)) return null
  const delta = event.deltaY * (event.deltaMode === 1 ? 40 : event.deltaMode === 2 ? 100 : 1)
  // Ctrl with a mouse's wheel sends whole notches: no turn counts for more than one.
  const turn = Math.max(-100, Math.min(100, delta))
  return Math.exp(-turn * (event.ctrlKey && Math.abs(turn) < 50 ? 0.01 : 0.003))
}
