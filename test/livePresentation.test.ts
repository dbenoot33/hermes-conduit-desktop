// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import { presentationPrelude, presentsAsSlides } from '../src/shared/livePresentation'

const deck = `<!doctype html>
<!-- conduit:slides-v1 -->
<html><head></head><body>
<main data-conduit-deck>
  <section data-conduit-slide><h1>One</h1></section>
  <section data-conduit-slide><h1>Two</h1></section>
</main>
</body></html>`

describe('Live Pages presentations (the phone’s LivePresentation)', () => {
  it('presents only a page marked right after its doctype', () => {
    expect(presentsAsSlides(deck)).toBe(true)
    expect(presentsAsSlides('<!doctype html><!-- conduit:slides-v1 --><html></html>')).toBe(true)
    expect(presentsAsSlides('<!doctype html><p><!-- conduit:slides-v1 --></p>')).toBe(false)
    expect(presentsAsSlides('<!doctype html><html><h1>Ordinary page</h1></html>')).toBe(false)
    expect(presentsAsSlides('<!doctype html>\n<!-- conduit:slides-v2 -->')).toBe(false)
  })

  it('keeps a label out of a closing script tag', () => {
    const prelude = presentationPrelude({ previous: '</script><img>', next: 'Next', count: 'Slide', navigation: 'Slide navigation' })
    expect(prelude).not.toContain('</script><img>')
    expect(prelude).toContain('\\u003c')
    expect(prelude.match(/<\/script>/g)).toHaveLength(1)
  })

  it('steps with buttons and consecutive keys, leaving editing keys in the slide', () => {
    document.body.innerHTML = deck.slice(deck.indexOf('<main'), deck.indexOf('</main>') + 7)
    window.scrollTo = () => {}
    const prelude = presentationPrelude({ previous: 'Previous', next: 'Next', count: 'Slide', navigation: 'Slide navigation' })
    const script = prelude.slice(prelude.indexOf('<script>') + 8, prelude.lastIndexOf('</script>'))
    new Function(script)()
    const slides = [...document.querySelectorAll('section')]
    const count = document.getElementById('conduit-slide-count')
    expect(slides.map(slide => slide.hidden)).toEqual([false, true])
    expect(count?.textContent).toBe('1 / 2')
    // the bar has its own name, not the counter's word
    expect(document.getElementById('conduit-slide-controls')?.getAttribute('aria-label')).toBe('Slide navigation')
    ;(document.querySelector('[aria-label="Next"]') as HTMLButtonElement).click()
    expect(slides.map(slide => slide.hidden)).toEqual([true, false])
    expect(count?.textContent).toBe('2 / 2')
    expect((document.querySelector('[aria-label="Next"]') as HTMLButtonElement).disabled).toBe(true)

    const press = (key: string) => document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
    expect(document.activeElement).toBe(document.body)
    expect(press('Home')).toBe(false)
    expect(count?.textContent).toBe('1 / 2')
    const bar = document.getElementById('conduit-slide-controls')!
    expect(document.activeElement).toBe(bar)
    expect(bar.tabIndex).toBe(-1)
    expect(press('ArrowRight')).toBe(false)
    expect(count?.textContent).toBe('2 / 2')
    const input = document.createElement('input')
    slides[1]!.append(input)
    input.focus()
    expect(press('ArrowLeft')).toBe(true)
    expect(document.activeElement).toBe(input)
    expect(count?.textContent).toBe('2 / 2')
  })
})
