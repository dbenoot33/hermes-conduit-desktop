/** Fixed code executed in a separate Chromium world, not authored scripts. */
export function inspectSlideDeck(max: number, snapshot?: string): string {
  return '((' + String((limit: number, source?: string) => {
    // Before loading any author HTML, parse it inside an inert template in the isolated renderer.
    // Nothing is appended to the live DOM. The real served page is checked again after parsing.
    const template = typeof source === 'string' ? document.createElement('template') : null
    if (template) template.innerHTML = source!
    const root = template?.content ?? document
    const decks = root.querySelectorAll('main[data-conduit-deck]')
    if (decks.length !== 1) return { kind: 'unsupported' }
    const deck = decks[0]
    const slides = Array.from(deck.children).filter(child => child.matches('section[data-conduit-slide]'))
    if (!slides.length) return { kind: 'unsupported' }
    if (slides.length > limit || root.querySelectorAll('*').length > 12000) return { kind: 'too-large' }
    if (root.querySelector('script,iframe,frame,object,embed,canvas,audio,video,form,input,textarea,select,link,base,meta[http-equiv],template,picture,[srcset],animate,animateMotion,animateTransform,set')) return { kind: 'unsupported' }

    const inline = (value: string, depth = 0): boolean => {
      const url = value.trim()
      if (url.startsWith('#')) return true
      if (!/^data:/i.test(url)) return false
      // An SVG loaded as an image cannot run scripts, but it can conceal external assets that
      // would disappear in the PDF. Inspect the embedded static SVG rather than dropping them.
      if (!/^data:image\/svg\+xml(?:[;,])/i.test(url)) return true
      if (depth >= 4) return false
      try {
        const comma = url.indexOf(',')
        if (comma < 0) return false
        const words = /;base64$/i.test(url.slice(0, comma))
          ? new TextDecoder().decode(Uint8Array.from(atob(url.slice(comma + 1)), c => c.charCodeAt(0)))
          : decodeURIComponent(url.slice(comma + 1))
        if (/<!doctype|<!entity/i.test(words)) return false
        const svg = new DOMParser().parseFromString(words, 'image/svg+xml')
        if (svg.documentElement.localName !== 'svg' || svg.querySelector('parsererror,script,foreignObject,iframe,object,embed,animate,animateMotion,animateTransform,set')) return false
        for (const item of svg.querySelectorAll('*')) {
          for (const attr of item.attributes) {
            if (/^on/i.test(attr.name) || attr.name === 'srcdoc') return false
            if (/^(?:src|href|xlink:href)$/i.test(attr.name) && !inline(attr.value, depth + 1)) return false
            if (attr.name === 'style' && !cssSafe(attr.value, depth + 1)) return false
            if (/url\s*\(/i.test(attr.value) && !cssSafe(attr.value, depth + 1)) return false
          }
        }
        return Array.from(svg.querySelectorAll('style')).every(style => cssSafe(style.textContent ?? '', depth + 1))
      } catch { return false }
    }
    const cssSafe = (css: string, depth = 0) => {
      // CSSOM canonicalizes url syntax; refuse imports and image-set (which can use naked string URLs).
      if (/@import\b|(?:-webkit-)?image-set\s*\(/i.test(css)) return false
      const urls = Array.from(css.matchAll(/url\(\s*(?:"([^"]*)"|'([^']*)'|([^)]*))\s*\)/gi))
      return urls.length === (css.match(/url\s*\(/gi)?.length ?? 0) && urls.every(match => inline(match[1] ?? match[2] ?? match[3] ?? '', depth))
    }
    for (const element of root.querySelectorAll('*')) {
      if (element instanceof HTMLElement && !cssSafe(element.style.cssText)) return { kind: 'unsupported' }
      for (const attribute of element.attributes) {
        if (/^on/i.test(attribute.name) || attribute.name === 'srcdoc') return { kind: 'unsupported' }
        if (attribute.name === 'style' && !cssSafe(attribute.value)) return { kind: 'unsupported' }
        if (/url\s*\(/i.test(attribute.value) && !cssSafe(attribute.value)) return { kind: 'unsupported' }
        if (/^(?:src|poster|background|data|action|formaction|ping)$/i.test(attribute.name) && !inline(attribute.value)) return { kind: 'unsupported' }
        if (/^(?:href|xlink:href)$/i.test(attribute.name) && element.localName !== 'a' && !inline(attribute.value)) return { kind: 'unsupported' }
      }
    }
    if (template && !Array.from(root.querySelectorAll('style')).every(style => cssSafe(style.textContent ?? ''))) return { kind: 'unsupported' }
    for (const sheet of template ? [] : document.styleSheets) {
      try {
        if (!Array.from(sheet.cssRules).every(rule => cssSafe(rule.cssText))) return { kind: 'unsupported' }
      } catch { return { kind: 'unsupported' } }
    }
    return { kind: 'ready', count: slides.length }
  }) + ')(' + limitNumber(max) + (snapshot === undefined ? '' : ',' + JSON.stringify(snapshot)) + '))'
}

function limitNumber(value: number): string {
  if (!Number.isSafeInteger(value) || value < 0 || value > 12000) throw new Error('invalid slide number')
  return String(value)
}

/** Keep the direct children present for source CSS sibling/nth-child semantics. */
export function showSlide(index: number): string {
  return '((' + String(async (position: number) => {
    const deck = document.querySelector('main[data-conduit-deck]')!
    const slides = Array.from(deck.children).filter((child): child is HTMLElement => child instanceof HTMLElement && child.matches('section[data-conduit-slide]'))
    const chosen = slides[position]
    const world = globalThis as typeof globalThis & { conduitExportDisplays?: WeakMap<HTMLElement, [string, string]> }
    const savedDisplays = world.conduitExportDisplays ??= new WeakMap<HTMLElement, [string, string]>()
    if (!chosen) return { kind: 'unsupported' }
    for (const [n, slide] of slides.entries()) {
      slide.hidden = n !== position
      // Keep the authored chosen display value. The generated runtime's hidden cascade is forced for all others.
      if (n !== position) {
        if (!savedDisplays.has(slide)) savedDisplays.set(slide, [slide.style.getPropertyValue('display'), slide.style.getPropertyPriority('display')])
        slide.style.setProperty('display', 'none', 'important')
      } else {
        const saved = savedDisplays.get(slide)
        if (saved) {
          const [value, priority] = saved
          if (value) slide.style.setProperty('display', value, priority)
          else slide.style.removeProperty('display')
          savedDisplays.delete(slide)
        }
      }
    }
    for (const image of document.images) image.loading = 'eager'
    try {
      await Promise.all([...document.images].filter(image => image.getClientRects().length > 0).map(image => image.decode()))
      await document.fonts.ready
    } catch { return { kind: 'unsupported' } }
    if ([...document.fonts].some(font => font.status === 'error')) return { kind: 'unsupported' }
    if (document.getAnimations().length !== 0) return { kind: 'unsupported' }
    await new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done())))
    const root = document.documentElement
    const bounds = chosen.getBoundingClientRect()
    const inside = (r: DOMRect) => r.width > 0 && r.height > 0 && r.x >= -1 && r.y >= -1 && r.right <= innerWidth + 1 && r.bottom <= innerHeight + 1
    if (!inside(bounds) || root.scrollWidth > innerWidth + 1 || root.scrollHeight > innerHeight + 1 ||
        document.body.scrollWidth > innerWidth + 1 || document.body.scrollHeight > innerHeight + 1) return { kind: 'too-large' }
    if (slides.some((slide, n) => n !== position && slide.getClientRects().length !== 0) ||
        getComputedStyle(chosen).visibility === 'hidden' || document.getAnimations().length !== 0) return { kind: 'unsupported' }
    for (const element of chosen.querySelectorAll('*')) {
      const style = getComputedStyle(element)
      if ((/^(auto|scroll)$/.test(style.overflowX) && element.scrollWidth > element.clientWidth + 1) ||
          (/^(auto|scroll)$/.test(style.overflowY) && element.scrollHeight > element.clientHeight + 1)) return { kind: 'too-large' }
    }
    return { kind: 'ready' }
  }) + ')(' + limitNumber(index) + '))'
}
