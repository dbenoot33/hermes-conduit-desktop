import { useEffect, useState, type RefObject } from 'react'
import { t } from '@shared/i18n'
import { Icon } from './icons'
import { atEnd } from '../state/scrollEnd'

/**
 * The jump-to-latest button, centered over the bottom of a transcript while
 * the reader has scrolled up from its end, as on the phone. Drawn last inside
 * the scroller, it sticks to the scroller's bottom and takes no room.
 */
export function JumpToLatest({ scroller, onJump }: { scroller: RefObject<HTMLDivElement | null>; onJump: () => void }) {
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
  if (!browsing) return null
  return (
    <div className="jump-latest-dock">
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
      </button>
    </div>
  )
}
