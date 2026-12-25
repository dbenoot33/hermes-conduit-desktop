/**
 * Live Pages presentations, the phone's `Conduit/Services/LivePresentation.swift`: a page whose first thing
 * after the doctype is the marker comment presents as slides. Present slides runs the same controls the phone
 * adds (arrows, the arrow and Page keys, swipe, a slide counter), so a deck behaves the same on both.
 */

export const PRESENTATION_MARKER = '<!-- conduit:slides-v1 -->'

/** Only a page that opts in right after its doctype (a line break between them or not); one that quotes the marker later doesn't. */
export function presentsAsSlides(html: string): boolean {
  return /^[\t\n\f\r ]*<!doctype html>[\t\n\f\r ]*<!-- conduit:slides-v1 -->/i.test(html.slice(0, 256))
}

/** The draft Create presentation puts in a new chat's composer, unsent: the phone's words. */
export const PRESENTATION_PROMPT = `Create a presentation about [topic] for [audience]. Publish it as a new Hermes Live Page using conduit_page_publish and return its Live Page card. Use a clear opening, one key idea per slide, and a specific closing recommendation.

Make it a self-contained HTML document. Start with <!doctype html> followed on the next line by <!-- conduit:slides-v1 -->. In the body place the slides inside one <main data-conduit-deck>. Each slide must be a direct <section data-conduit-slide> child with its own heading. Use responsive CSS and keep every slide readable on a phone; no CDN, external fonts, JavaScript, or custom navigation needed. Conduit adds presentation controls. Keep the unpresented HTML usable as a scrolling document. When I ask for revisions, publish a new version of the same page, not a duplicate.`

const CSS = `<style>
html.conduit-presenting body{padding-bottom:4.5rem!important}
html.conduit-presenting [data-conduit-slide][hidden]{display:none!important}
#conduit-slide-controls{position:fixed;z-index:2147483646;right:0;bottom:0;left:0;
  background:#171923;color:#fff;display:flex;align-items:center;justify-content:center;
  gap:1rem;min-height:3.5rem;padding:.25rem 1rem max(.25rem,env(safe-area-inset-bottom));
  font:600 1rem -apple-system,BlinkMacSystemFont,sans-serif}
#conduit-slide-controls button{border:1px solid #a0a9bc;background:#242a38;color:#fff;
  border-radius:.7rem;font:inherit;font-size:1.3rem;width:3rem;height:2.75rem;cursor:pointer}
#conduit-slide-controls button:disabled{opacity:.4;cursor:default}
#conduit-slide-controls button:focus-visible{outline:3px solid #a9d3ff;outline-offset:2px}
#conduit-slide-count{min-width:4.5rem;text-align:center;font-variant-numeric:tabular-nums}
</style>`

const RUNTIME = `function(labels) {
  function mount() {
    const deck = document.querySelector('main[data-conduit-deck]');
    if (!deck) return;
    const slides = Array.from(deck.children).filter(child => child.matches('section[data-conduit-slide]'));
    if (!slides.length) return;

    let index = 0;
    const bar = document.createElement('nav');
    bar.id = 'conduit-slide-controls';
    bar.tabIndex = -1;
    bar.setAttribute('aria-label', labels[3]);
    const control = (label, symbol) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.setAttribute('aria-label', label);
      button.textContent = symbol;
      return button;
    };
    const previous = control(labels[0], '←');
    const next = control(labels[1], '→');
    const count = document.createElement('span');
    count.id = 'conduit-slide-count';
    count.setAttribute('aria-live', 'polite');
    bar.append(previous, count, next);
    document.body.append(bar);
    document.documentElement.classList.add('conduit-presenting');

    function show(requested) {
      index = Math.min(slides.length - 1, Math.max(0, requested));
      slides.forEach((slide, position) => { slide.hidden = position !== index; });
      const step = (index + 1).toLocaleString() + ' / ' + slides.length.toLocaleString();
      count.textContent = step;
      count.setAttribute('aria-label', labels[2] + ' ' + step);
      previous.disabled = index === 0;
      next.disabled = index === slides.length - 1;
      window.scrollTo(0, 0);
    }

    previous.addEventListener('click', () => show(index - 1));
    next.addEventListener('click', () => show(index + 1));
    document.addEventListener('keydown', event => {
      if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey ||
          event.target?.closest?.('input,textarea,select,[contenteditable]')) return;
      const to = {ArrowLeft: index - 1, ArrowRight: index + 1, PageUp: index - 1,
                  PageDown: index + 1, Home: 0, End: slides.length - 1}[event.key];
      if (typeof to !== 'number') return;
      event.preventDefault();
      // With just the frame focused, Chromium can send the next key back to the
      // parent. Anchor keyboard navigation outside the slides we hide.
      if (event.target === document.body) bar.focus({preventScroll: true});
      show(to);
    });
    let touch = null;
    deck.addEventListener('touchstart', event => {
      const point = event.touches[0];
      touch = event.touches.length === 1 && !event.target?.closest?.('a,button,input,textarea,select,[contenteditable]')
        ? {x: point.clientX, y: point.clientY} : null;
    }, {passive: true});
    deck.addEventListener('touchcancel', () => { touch = null; }, {passive: true});
    deck.addEventListener('touchend', event => {
      const point = event.changedTouches[0];
      const start = touch;
      touch = null;
      if (!start || !point || event.touches.length) return;
      const dx = point.clientX - start.x, dy = point.clientY - start.y;
      if (Math.abs(dx) >= 60 && Math.abs(dx) > 1.5 * Math.abs(dy)) show(index + (dx < 0 ? 1 : -1));
    }, {passive: true});
    show(0);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mount, {once: true});
  else mount();
}`

/** What Present slides adds to the page: the controls' style and script, its labels kept out of a closing script tag. */
export function presentationPrelude(labels: { previous: string; next: string; count: string; navigation: string }): string {
  const safe = JSON.stringify([labels.previous, labels.next, labels.count, labels.navigation]).replace(/</g, '\\u003c')
  return `${CSS}<script>\n(${RUNTIME})(${safe});\n</script>`
}
