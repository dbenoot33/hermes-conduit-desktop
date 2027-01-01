import { useEffect, useState, type RefObject } from 'react'
import { t } from '@shared/i18n'
import { Icon } from './icons'
import { atEnd } from '../state/scrollEnd'

/** As long as app.css's chat-check-out. */
const CHECK_FADE_MS = 200

/**
 * The jump-to-latest button, centered over the bottom of a transcript while
 * the reader has scrolled up from its end, as on the phone. Drawn last inside
 * the scroller, it sticks to the scroller's bottom and takes no room.
 *
 * `checking`: a slow read of the chat, a breathing dot in the button's place
 * or, scrolled up, an arc around it. Both fade as they come and go.
 */
export function JumpToLatest({ scroller, onJump, checking = false }: { scroller: RefObject<HTMLDivElement | null>; onJump: () => void; checking?: boolean }) {
  const [browsing, setBrowsing] = useState(false)
  useEffect(() => {
    const el = scroller.current
    if (!el) return
    const update = () => setBrowsing(!atEnd(el))
    update()
    el.addEventListener('scroll', update, { passive: true })
    const resized = new ResizeObserver(update)
    resized.observe(el)
    // Rows going away (a revert) can leave nothing to scroll without a scroll event or a change to the scroller's own size.
    // This only ever takes the button away: on growth it is called before the chat has followed to the new end.
    const emptied = new ResizeObserver(() => setBrowsing(shown => shown && !atEnd(el)))
    const inner = el.querySelector('.transcript-inner')
    if (inner) emptied.observe(inner)
    return () => {
      el.removeEventListener('scroll', update)
      resized.disconnect()
      emptied.disconnect()
    }
  }, [scroller])
  const [fading, setFading] = useState(false)
  useEffect(() => {
    if (checking) return setFading(true)
    const gone = setTimeout(() => setFading(false), CHECK_FADE_MS)
    return () => clearTimeout(gone)
  }, [checking])
  const mark = checking || fading
  const going = checking ? '' : ' going'
  return (
    <div className="jump-latest-dock">
      {/* Always here, filled and emptied: a screen reader may not say words that come with their region. */}
      <span className="sr-only" role="status">{checking ? t('Checking for new messages…') : null}</span>
      {!browsing && mark ? <span className={`chat-check-dot${going}`} aria-hidden="true" /> : null}
      {browsing ? (
        <button
          className="jump-latest"
          aria-label={t('Scroll to latest message')}
          title={t('Scroll to latest message')}
          onClick={() => {
            const el = scroller.current
            if (!el) return
            onJump()
            el.scrollTo({ top: el.scrollHeight, behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' })
          }}
        >
          <Icon name="down" />
          {mark ? <span className={`chat-check-arc${going}`} aria-hidden="true" /> : null}
        </button>
      ) : null}
    </div>
  )
}
