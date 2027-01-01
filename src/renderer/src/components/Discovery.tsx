/**
 * The room a guide has in a chat, between the messages and the message box
 * (state/discovery.ts has the rules). It opens once, easing the chat up, and
 * typing lets go of what's in it without closing it: the words someone is
 * writing under never move. It closes with the next message.
 */
import { useLayoutEffect, useRef, type ReactNode } from 'react'
import { t } from '@shared/i18n'
import { motionStill } from '../state/panelMotion'
import { keyboardIsNowhere } from '../state/sectionFocus'

export const ROOM_MS = 320
const EASE = 'cubic-bezier(0.4, 0, 0.2, 1)'

/** The guides' heading, for screen readers and for the chat's menu. */
export const guideTitle = () => t('Discover Workstreams')

export function DiscoverySpace({ open, away, stepKey, asked = 0, children }: { open: boolean; away: boolean; stepKey: string; /** Counts up as the person asks for it by name: the keyboard goes to it then, and only then. */ asked?: number; children: ReactNode }) {
  const box = useRef<HTMLElement>(null)
  const inner = useRef<HTMLDivElement>(null)
  const height = useRef(0)
  const move = useRef<Animation | null>(null)
  // The room eases to what the step needs. Typing takes the step away and leaves the room.
  useLayoutEffect(() => {
    const el = box.current
    const content = inner.current
    if (!el || !content) return
    const settle = () => {
      if (open && away) return
      const next = open ? content.offsetHeight : 0
      if (next === height.current) return
      const from = el.getBoundingClientRect().height
      height.current = next
      move.current?.cancel()
      move.current = null
      el.style.height = `${next}px`
      if (motionStill() || typeof el.animate !== 'function') return
      move.current = el.animate([{ height: `${from}px` }, { height: `${next}px` }], { duration: ROOM_MS, easing: EASE })
    }
    settle()
    if (typeof ResizeObserver !== 'function') return
    const watch = new ResizeObserver(settle)
    watch.observe(content)
    return () => watch.disconnect()
  }, [open, away])
  // Asked for from the menu, or its next step after a press on its own button, which went with the last one: a screen
  // reader says the guide's name and reads on. One that came by itself takes no focus.
  const inside = useRef(false)
  const answered = useRef(asked)
  useLayoutEffect(() => {
    if (!open || away) return
    const wanted = asked !== answered.current
    answered.current = asked
    if (wanted) return void setTimeout(() => box.current?.focus({ preventScroll: true }), 0)
    // Its last words have nothing to press: the guide gives the keyboard back to the chat itself.
    if (stepKey !== 'said' && inside.current && keyboardIsNowhere()) box.current?.focus({ preventScroll: true })
  }, [open, away, stepKey, asked])
  return (
    <section
      ref={box}
      tabIndex={-1}
      onFocus={() => (inside.current = true)}
      onBlur={e => {
        if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget)) inside.current = false
      }}
      className={`discovery${away ? ' away' : ''}`} aria-label={open && !away ? guideTitle() : undefined} aria-hidden={!open || away || undefined} inert={!open || away}>
      <div ref={inner} className="discovery-in">
        <div key={stepKey} className="discovery-step">
          {children}
        </div>
      </div>
    </section>
  )
}
