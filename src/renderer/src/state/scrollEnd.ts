/** How far from the end a reader still counts as at the latest message. */
export const NEAR_END = 48

/** Scrollers easing to their end for a message just sent (sendMotion.ts): their reader is there as far as anything asking is concerned. */
export const gliding = new WeakSet<object>()

/** Whether a scroller is at (or within NEAR_END of) its end, or on its way there. */
export function atEnd(el: { scrollHeight: number; scrollTop: number; clientHeight: number }): boolean {
  if (gliding.has(el)) return true
  return el.scrollHeight - el.scrollTop - el.clientHeight < NEAR_END
}

/** Keep following through both viewport changes (composer, dock) and row reflow (Work, media). */
export function keepEndInView(el: HTMLElement, following: () => boolean): () => void {
  if (typeof ResizeObserver === 'undefined') return () => {}
  let height = el.clientHeight
  let width = el.clientWidth
  let content = el.scrollHeight
  const settle = () => {
    const nextHeight = el.clientHeight
    const nextWidth = el.clientWidth
    const nextContent = el.scrollHeight
    if (height === nextHeight && width === nextWidth && content === nextContent) return
    // Growth can leave the reader at the old end, shrinkage can clamp them to
    // the new one. Above both is a real upward scroll even during a resize.
    const movedUp = Math.min(content - height, nextContent - nextHeight) - el.scrollTop >= NEAR_END
    height = nextHeight
    width = nextWidth
    content = nextContent
    if (!height || movedUp || !following()) return
    const selection = el.ownerDocument.getSelection()
    if (selection && !selection.isCollapsed && el.contains(selection.anchorNode)) return
    // A glide under way takes the new end in by itself.
    if (gliding.has(el)) return
    el.scrollTop = content
  }
  // Chromium can deliver a scroll queued by the initial jump after Work has narrowed
  // the rows but before ResizeObserver runs. Settle before the chat's scroll handler
  // interprets the new gap as scrolling up. Ignore scrolls inside nested code blocks.
  const onScroll = (event: Event) => {
    if (event.target === el) settle()
  }
  el.addEventListener('scroll', onScroll, { capture: true, passive: true })
  const watch = new ResizeObserver(settle)
  watch.observe(el)
  const inner = el.querySelector('.transcript-inner')
  if (inner) watch.observe(inner)
  return () => {
    el.removeEventListener('scroll', onScroll, { capture: true })
    watch.disconnect()
  }
}
