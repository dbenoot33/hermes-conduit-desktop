/**
 * The beat everything that keeps moving in a window moves on: 30 times a second, all in one frame, whatever the
 * screen's refresh rate.
 *
 * A window is drawn and presented again at each frame in which anything in it changed, and a present waits while the
 * screen still has earlier ones to show. All of Conduit's windows present on one graphics thread, which also decodes
 * video. So bots at work in the main window, each part moving 30 times a second but in frames of its own (the orbs, the
 * marks' CSS loops, the reply's text), asked a 60 Hz screen for more frames than it has, and the video in another window
 * (Studio's Shelf, Stage and Cut) stuttered, started late and scrubbed slowly until the turn ended.
 *
 * So the orbs, the pets, the reply's text and the CSS loops all change in one animation frame a beat (onBeat). The CSS
 * loops are held and moved from here (keepLoopsOnBeat): one the browser runs by itself changes in a frame of its own
 * beside the page's. They're still stepped, each step one beat long (`animation: pulse 1.4s steps(21) infinite`,
 * test/motionBeat.test.ts checks them all), for a page that doesn't hold them.
 */
import { flushSync } from 'react-dom'

export const BEAT_MS = 1000 / 30

/**
 * Which beat a time on the page's clock (an animation frame's) falls in. Counted from the same moment in every page,
 * so a chat docked in Studio moves in the same frames as the window around it.
 */
export const beatOf = (ms: number): number => Math.floor((performance.timeOrigin + ms) / BEAT_MS)

type Move = (now: number) => void
const moves = new Set<Move>()
let frame = 0
let lastBeat = -1

function run() {
  if (frame || !moves.size || typeof requestAnimationFrame === 'undefined') return
  frame = requestAnimationFrame(now => {
    frame = 0
    try {
      const beat = beatOf(now)
      // A hidden window draws nothing; the first frame back picks up in phase.
      if (beat === lastBeat || document.visibilityState === 'hidden') return
      lastBeat = beat
      // React would draw what a move changes in its state in the frame after, one more than the beat's.
      flushSync(() => {
        for (const move of [...moves]) if (moves.has(move)) move(now)
      })
    } finally {
      run()
    }
  })
}

/** Runs `move` once a beat, with the frame's time, until the function this returns is called. */
export function onBeat(move: Move): () => void {
  moves.add(move)
  run()
  return () => void moves.delete(move)
}

/** Runs `move` at the next beat only, unless the function this returns is called first. */
export function nextBeat(move: Move): () => void {
  const off = onBeat(now => (off(), move(now)))
  return off
}

/** Holds each looping CSS animation on the page as it starts, and moves it on once a beat with everything else. */
export function keepLoopsOnBeat(page: Document = document): () => void {
  /** Each loop held, and the beat it would have begun on. */
  const held = new Map<Animation, number>()
  let off: (() => void) | null = null
  const rest = () => (off?.(), (off = null))
  const move = (now: number) => {
    for (const [loop, from] of held) {
      // The browser dropped it: its element went, or its style no longer names it.
      if (loop.playState === 'idle') held.delete(loop)
      // the middle of a step, never the edge between two
      else loop.currentTime = (beatOf(now) - from + 0.5) * BEAT_MS
    }
    if (!held.size) rest()
  }
  const started = (event: AnimationEvent) => {
    const element = event.target as Element | null
    // A loop on ::before or ::after is found through its element.
    for (const loop of element?.getAnimations?.({ subtree: true }) ?? []) {
      if ((loop as CSSAnimation).animationName !== event.animationName || held.has(loop)) continue
      if (loop.effect?.getTiming().iterations !== Infinity) continue
      held.set(loop, beatOf(performance.now()) - Math.floor(Number(loop.currentTime ?? 0) / BEAT_MS))
      loop.pause()
    }
    if (held.size) off ??= onBeat(move)
  }
  page.addEventListener('animationstart', started)
  return () => {
    page.removeEventListener('animationstart', started)
    rest()
    for (const loop of held.keys()) if (loop.playState !== 'idle') loop.play()
    held.clear()
  }
}
