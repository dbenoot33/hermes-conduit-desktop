/**
 * The keyboard in every menu and sheet, in one place, so a new one works
 * without doing anything: anything with `role="menu"` or `aria-modal="true"`
 * is found as it's drawn.
 *
 * A menu opened by keyboard (or by a screen reader's press) takes the focus on
 * its first line; the arrows, Home, End and a letter move through it, and Tab
 * goes round inside. A sheet keeps Tab inside. Either gives the keyboard back
 * to what opened it once it's gone, unless something else took it. A menu
 * opened with the mouse leaves the focus where it was until an arrow key.
 * A sheet with a `tabindex` of its own takes the focus itself: one that opens
 * on something to read, whose first button would do something at a held Enter.
 *
 * A sheet made inert while another is over it is out of the way until that one
 * goes, then the front one again, with the keyboard where it was in it.
 *
 * A page's frame, a video and a sound have their own stops inside, so Tab is
 * theirs there. The window can't see it leave a frame, and Electron then goes
 * on to the first button behind the sheet: that one sends it back.
 *
 * One with keys of its own (the Work panel's, the rail's, the update sheet's)
 * keeps them: a key it already handled is left alone, and so is a focus it
 * placed itself. The plugins' kit (Radix) brings its own too.
 */

const MENU = '[role="menu"]'
const MODAL = '[aria-modal="true"]'
const ITEM = '[role="menuitem"], [role="menuitemradio"], [role="menuitemcheckbox"]'
const STOPS = 'a[href], button, input, select, textarea, summary, iframe, video[controls], audio[controls], [contenteditable="true"], [tabindex]'
/** Stops with stops of their own inside, which Tab goes through by itself. */
const DEEP = 'iframe, video, audio'
/** Menus drawn over a sheet that belong to neither: Conduit's own select, and Radix's. */
const APART = '.conduit-select-menu, [data-radix-popper-content-wrapper]'

interface Overlay {
  el: HTMLElement
  /** What it's drawn in, kept: once it has left the page this can't be asked. */
  box: HTMLElement
  menu: boolean
  /** What had the keyboard before it opened, the newest last: the first of them still there gets it back. */
  trail: HTMLElement[]
}

const shown = (el: HTMLElement) => {
  if (!el.isConnected || el.closest('[inert], [aria-hidden="true"]')) return false
  return typeof el.checkVisibility === 'function' ? el.checkVisibility({ visibilityProperty: true }) : true
}
/** Closed: off the page, or the inert copy one leaves behind as it moves out. Hidden for a frame while it's measured isn't. */
const closed = (el: HTMLElement) => !el.isConnected || !!el.closest('[inert], [aria-hidden="true"]')
const enabled = (el: HTMLElement) => !(el as HTMLButtonElement).disabled

/** The menu's box: its lines with the title or search field drawn beside them. */
const boxOf = (menu: HTMLElement) => menu.closest<HTMLElement>('.host-menu') ?? menu
const linesOf = (menu: HTMLElement) => [...boxOf(menu).querySelectorAll<HTMLElement>(ITEM)].filter(line => enabled(line) && shown(line))
const stopsOf = (sheet: HTMLElement) => [...sheet.querySelectorAll<HTMLElement>(STOPS)].filter(stop => enabled(stop) && stop.tabIndex >= 0 && shown(stop))

export function installOverlayKeys(win: Window = window): () => void {
  const doc = win.document
  let open: Overlay[] = []
  /** What had the keyboard lately, the newest last. A line of a menu that has gone since leads on to that menu's button. */
  let trail: HTMLElement[] = []
  /** Whether the last thing with the keyboard was in the front menu or sheet. */
  let inFront = false
  let byPointer = false
  /** A press is putting the focus where it is. */
  let pressing = false
  /** The front sheet's frame, video or sound that has the keyboard, or had it last. */
  let deep: HTMLElement | null = null
  /** Sheets with nothing to press, given a `tabindex` here to hold the focus. */
  const lent = new WeakSet<HTMLElement>()
  /** What had the keyboard before a sheet that is inert for now opened. */
  const aside = new WeakMap<HTMLElement, HTMLElement[]>()
  /** The letters typed just now, to find a line by. */
  let typed = ''
  let typedAt = 0

  // One that closes with a motion stays a moment as an inert copy, which still holds the focus until the next frame.
  const nowhere = () => !doc.activeElement || doc.activeElement === doc.body || !shown(doc.activeElement as HTMLElement)
  const giveBack = (to: HTMLElement[]) => {
    // After the click that closed it has run: it may open a sheet, or put the keyboard somewhere itself.
    win.setTimeout(() => {
      if (!nowhere()) return
      const target = to.findLast(shown)
      const front = open[open.length - 1]
      if (front && !(target && boxOf(front.el).contains(target))) return enter(front)
      target?.focus({ preventScroll: true })
    }, 0)
  }
  const enter = (overlay: Overlay) => {
    const { el, menu } = overlay
    if ((menu ? boxOf(el) : el).contains(doc.activeElement)) return
    if (menu) return void linesOf(el)[0]?.focus({ preventScroll: true })
    const first = el.hasAttribute('tabindex') && !lent.has(el) ? undefined : stopsOf(el)[0]
    if (first) return first.focus({ preventScroll: true })
    if (!el.hasAttribute('tabindex')) {
      el.tabIndex = -1
      lent.add(el)
    }
    el.focus({ preventScroll: true })
  }

  const found = (node: Node): HTMLElement[] => {
    if (node.nodeType !== 1) return []
    const el = node as HTMLElement
    const inside = el.querySelectorAll ? [...el.querySelectorAll<HTMLElement>(`${MENU}, ${MODAL}`)] : []
    return el.matches(`${MENU}, ${MODAL}`) ? [el, ...inside] : inside
  }
  const changed = (changes: MutationRecord[]) => {
    const gone = open.filter(overlay => closed(overlay.el))
    for (const { el, menu, trail: before } of gone) if (!menu && el.isConnected) aside.set(el, before)
    // A menu that draws its next lines anew in the same box (Move to Project ›) stays the one opened.
    const fresh = changes
      .flatMap(change => [...change.addedNodes].flatMap(found))
      .filter((el, at, all) => all.indexOf(el) === at && el.isConnected && !el.closest(APART) && !open.some(o => o.el === el) && !el.parentElement?.closest(MENU))
    if (gone.length) open = open.filter(overlay => !gone.includes(overlay))
    const back = changes
      .filter(change => change.type === 'attributes')
      .flatMap(change => found(change.target))
      .filter((el, at, all) => all.indexOf(el) === at && aside.has(el) && !closed(el) && !open.some(o => o.el === el))
    for (const el of back) {
      open.push({ el, menu: false, box: el, trail: aside.get(el)! })
      aside.delete(el)
      // Unless what covered it has just gone, and gives the keyboard back below.
      if (!gone.length) win.setTimeout(() => open[open.length - 1]?.el === el && enter(open[open.length - 1]!), 0)
    }
    for (const el of fresh) {
      const menu = el.matches(MENU)
      const same = menu ? gone.find(o => o.menu && o.box === boxOf(el)) : undefined
      const overlay: Overlay = { el, menu, box: menu ? boxOf(el) : el, trail: same ? same.trail : trail.filter(was => !boxOf(el).contains(was)) }
      open.push(overlay)
      typed = ''
      inFront = boxOf(el).contains(doc.activeElement)
      if (menu && byPointer && !same) continue
      // A sheet that places the focus itself does so as it's drawn, or a moment later.
      if (menu) enter(overlay)
      // On a slow machine that moment comes after the first presses of Tab: a keyboard that has gone through the
      // sheet to what's deep, or is on its way out of there, is looked after below.
      else win.setTimeout(() => open.includes(overlay) && open[open.length - 1] === overlay && !(deep && el.contains(deep)) && enter(overlay), 0)
    }
    const left = gone.filter(overlay => !fresh.some(el => boxOf(el) === overlay.box))
    if (left.length && nowhere()) giveBack(left[0]!.trail)
    // The line with the keyboard went while its menu stays (a page of lines replaced).
    else if (nowhere() && open.length && trail.length && !trail[trail.length - 1]!.isConnected && inFront) enter(open[open.length - 1]!)
  }

  const took = (el: HTMLElement) => {
    const front = open[open.length - 1]
    const inside = !!front && boxOf(front.el).contains(el)
    // Tab went past the end of what's deep, to what's behind the sheet. Not a press there (a notice over it), nor a
    // sheet that just opened over this one.
    if (deep && front && !front.menu && !inside && !pressing && !closed(front.el) && front.el.contains(deep) && !el.closest(`${MODAL}, ${MENU}, ${APART}`)) {
      const stops = stopsOf(front.el)
      const back = (stops[0] === deep ? stops[stops.length - 1] : stops[0]) ?? front.el
      // Unless it's what closes the sheet that put the focus there (Escape in a video): the sheet has gone by then.
      return void win.setTimeout(() => {
        if (doc.activeElement !== el) return
        deep = null
        if (closed(front.el) || open[open.length - 1] !== front) took(el)
        else back.focus()
      }, 0)
    }
    deep = inside && el.matches(DEEP) ? el : null
    trail = [...trail.filter(was => was !== el), el].slice(-12)
    inFront = inside
  }
  const onFocus = (event: FocusEvent) => {
    if (event.target instanceof (win as unknown as typeof globalThis).HTMLElement) took(event.target)
  }
  // A frame that takes the keyboard says so only by the window losing it.
  const onBlur = () => {
    const at = doc.activeElement as HTMLElement | null
    if (at?.matches(DEEP) && open[open.length - 1]?.el.contains(at)) deep = at
  }
  const onPointer = () => {
    byPointer = pressing = true
    win.setTimeout(() => (pressing = false), 0)
  }
  const onAnyKey = () => void (byPointer = false)
  // A screen reader's press is a click with no pointer behind it.
  const onClick = (event: MouseEvent) => {
    if (event.detail === 0) byPointer = false
  }

  const onKey = (event: KeyboardEvent) => {
    if (event.defaultPrevented || event.isComposing || event.ctrlKey || event.metaKey || event.altKey || !open.length) return
    const front = open[open.length - 1]!
    const at = doc.activeElement as HTMLElement | null
    if (at?.closest(APART)) return
    const move = (to: HTMLElement | undefined) => {
      if (!to) return
      event.preventDefault()
      to.focus()
    }
    if (!front.menu) {
      // In a video or a sound, Tab goes through its own controls.
      if (event.key !== 'Tab' || (at?.matches(DEEP) && front.el.contains(at))) return
      const stops = stopsOf(front.el)
      const first = stops[0]
      const end = stops[stops.length - 1]
      if (!first) return event.preventDefault()
      if (!at || !front.el.contains(at)) move(event.shiftKey ? end : first)
      else if (at === (event.shiftKey ? first : end) || (event.shiftKey && at === front.el)) move(event.shiftKey ? end : first)
      return
    }
    const box = boxOf(front.el)
    const inside = !!at && box.contains(at)
    // Opened with the mouse: the arrows go in from its button, or from nowhere.
    const beside = !inside && (at === front.trail[front.trail.length - 1] || nowhere()) && (event.key === 'ArrowDown' || event.key === 'ArrowUp')
    if (!inside && !beside) return
    const lines = linesOf(front.el)
    if (!lines.length) return
    const typing = !!at && inside && at.matches('input, textarea')
    const here = lines.indexOf(at!)
    const step = (by: number) => lines[here < 0 ? (by > 0 ? 0 : lines.length - 1) : (here + by + lines.length) % lines.length]
    if (event.key === 'ArrowDown') return move(step(1))
    if (event.key === 'ArrowUp') return move(step(-1))
    if (event.key === 'Tab') {
      const field = box.querySelector<HTMLElement>('input, textarea')
      const ring = field ? [field, ...lines] : lines
      const now = ring.indexOf(at!)
      return move(ring[(now + (event.shiftKey ? -1 : 1) + ring.length) % ring.length])
    }
    if (typing) return
    if (event.key === 'Home') return move(lines[0])
    if (event.key === 'End') return move(lines[lines.length - 1])
    if (event.key.length === 1 && event.key !== ' ') {
      const now = Date.now()
      typed = now - typedAt < 700 ? typed + event.key.toLowerCase() : event.key.toLowerCase()
      typedAt = now
      const order = [...lines.slice(here + (typed.length > 1 ? 0 : 1)), ...lines]
      move(order.find(line => (line.textContent ?? '').trim().toLowerCase().startsWith(typed)))
    }
  }

  const watch = new (win as unknown as typeof globalThis).MutationObserver(changed)
  watch.observe(doc.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['inert'] })
  doc.addEventListener('focusin', onFocus, true)
  win.addEventListener('blur', onBlur)
  win.addEventListener('pointerdown', onPointer, true)
  win.addEventListener('keydown', onAnyKey, true)
  win.addEventListener('click', onClick, true)
  // After every handler of the page, so a menu or sheet with keys of its own has answered already.
  win.addEventListener('keydown', onKey)
  return () => {
    watch.disconnect()
    doc.removeEventListener('focusin', onFocus, true)
    win.removeEventListener('blur', onBlur)
    win.removeEventListener('pointerdown', onPointer, true)
    win.removeEventListener('keydown', onAnyKey, true)
    win.removeEventListener('click', onClick, true)
    win.removeEventListener('keydown', onKey)
  }
}
