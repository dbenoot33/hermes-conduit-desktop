// @vitest-environment happy-dom
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import type { FunctionComponent } from 'react'
import { afterEach, describe, expect, it } from 'vitest'
import { presentationPrelude } from '../src/shared/livePresentation'
import { settle } from './hookHarness'

afterEach(() => {
  document.body.innerHTML = ''
})

// Imported by path, as the other component tests do: the tests' typecheck draws no JSX.
type Directive = { id: string; version: number | null }
async function livePageCard(): Promise<FunctionComponent<{ page: Directive }>> {
  const path = '../src/renderer/src/components/LivePages.tsx'
  return ((await import(/* @vite-ignore */ path)) as { LivePageCard: FunctionComponent<{ page: Directive }> }).LivePageCard
}

const HTML = '/api/plugins/conduit_push/pages/'

/**
 * The card's host: a page's HTML read by its route, its title from the page's own route, an address from
 * `pageUrl`, and whether that address is still served from `pageServed`.
 */
function hostWith({ html, data, versions = [1], served = () => Promise.resolve(true), url = (id: string) => `about:blank#${id}` }: {
  html: (id: string) => string
  data?: () => Record<string, unknown>
  versions?: number[]
  served?: (address: string) => Promise<boolean>
  url?: (id: string) => string
}) {
  const reads: string[] = []
  const servedAsked: string[] = []
  const conduit = {
    httpOutcome: async (_method: string, path: string) => {
      const id = path.startsWith(HTML) ? path.slice(HTML.length).split('/')[0]! : ''
      const isHtml = path.split('?')[0]!.endsWith('/html')
      if (isHtml) reads.push(id)
      try {
        if (isHtml) return { ok: true, result: html(id) }
        if (path.endsWith('/data') && data) return { ok: true, result: { ok: true, data: data() } }
        if (path === `${HTML}${id}`) {
          const page = { id, title: `Page ${id}`, current: versions[0], versions: versions.map(n => ({ n })) }
          return { ok: true, result: { ok: true, page } }
        }
        return { ok: true, result: { ok: true } }
      } catch (error) {
        return { ok: false, error: (error as Error).message }
      }
    },
    pageUrl: async (written: string) => url(written.replace(/<[^>]*>/g, '')),
    pageServed: (address: string) => {
      servedAsked.push(address)
      return served(address)
    }
  }
  ;(window as unknown as { conduit: unknown }).conduit = conduit
  const host = document.createElement('div')
  document.body.append(host)
  return { host, root: createRoot(host), reads, servedAsked }
}

const renderer = (Card: FunctionComponent<{ page: Directive }>, page: Directive) =>
  createElement(Card, { page })

/** Asks the frame on screen for its `count` twice; happy-dom doesn't load the frame, so the messages go to the real listener. */
async function frameCount(): Promise<string[]> {
  const frame = document.querySelector('iframe')!
  const answers: string[] = []
  const source = {
    postMessage: (message: { conduitPageStorageReply: { value: string } }) => answers.push(message.conduitPageStorageReply.value)
  }
  Object.defineProperty(frame, 'contentWindow', { configurable: true, value: source })
  for (const id of [1, 2]) {
    const data = { conduitPageStorage: { id, op: 'get', key: 'count' } }
    window.dispatchEvent(new MessageEvent('message', { source: source as never, data }))
    await settle()
  }
  return answers
}

describe('a Live Page card in a reply (leftovers of #1489)', () => {
  it('says what failed when the first read does, and Try Again reads again', async () => {
    let fails = true
    const m = hostWith({
      html: () => {
        if (fails) throw new Error('The host did not answer.')
        return '<p>one</p>'
      }
    })
    const Card = await livePageCard()
    await act(async () => m.root.render(renderer(Card, { id: 'habits', version: null })))
    await settle()
    expect(m.host.textContent).toContain('The host did not answer.')
    expect(m.host.querySelector('iframe')).toBeNull()
    const again = [...m.host.querySelectorAll('button')].find(button => button.textContent === 'Try Again')
    expect(again).not.toBeUndefined()
    fails = false
    act(() => again!.click())
    await settle()
    expect(m.reads).toEqual(['habits', 'habits'])
    expect(m.host.innerHTML).toContain('#one')
    act(() => m.root.unmount())
  })

  it('keeps the frame a read again failed to replace, while the main process still serves its address', async () => {
    let fails = false
    const m = hostWith({
      html: () => {
        if (fails) throw new Error('The host did not answer.')
        return '<p>one</p>'
      }
    })
    const Card = await livePageCard()
    await act(async () => m.root.render(renderer(Card, { id: 'habits', version: null })))
    await settle()
    expect(m.host.innerHTML).toContain('#one')
    const open = [...m.host.querySelectorAll('button')].find(button => button.textContent === 'Open full screen')!
    act(() => open.click())
    await settle()
    // Back from full screen the card reads again, and that read fails.
    fails = true
    const done = [...document.querySelectorAll('.page-full button')].find(button => button.textContent === 'Done') as HTMLButtonElement
    act(() => done.click())
    await settle()
    expect(m.servedAsked).toContain('about:blank#one')
    expect(m.host.innerHTML).toContain('#one')
    expect(m.host.textContent).not.toContain('The host did not answer.')
    act(() => m.root.unmount())
  })

  it('says what failed instead of drawing an address the main process has forgotten, and Try Again reads again', async () => {
    let fails = false
    let serves = false
    const m = hostWith({
      html: () => {
        if (fails) throw new Error('The host did not answer.')
        return '<p>one</p>'
      },
      served: () => Promise.resolve(serves)
    })
    const Card = await livePageCard()
    await act(async () => m.root.render(renderer(Card, { id: 'habits', version: null })))
    await settle()
    const open = [...m.host.querySelectorAll('button')].find(button => button.textContent === 'Open full screen')!
    act(() => open.click())
    await settle()
    // The newest 40 addresses are all the main process keeps: this one is gone by now.
    fails = true
    const done = [...document.querySelectorAll('.page-full button')].find(button => button.textContent === 'Done') as HTMLButtonElement
    act(() => done.click())
    await settle()
    expect(m.servedAsked).toContain('about:blank#one')
    expect(m.host.querySelector('iframe')).toBeNull()
    expect(m.host.textContent).toContain('The host did not answer.')
    fails = false
    serves = true
    const again = [...m.host.querySelectorAll('button')].find(button => button.textContent === 'Try Again')
    expect(again).not.toBeUndefined()
    act(() => again!.click())
    await settle()
    expect(m.host.innerHTML).toContain('#one')
    act(() => m.root.unmount())
  })

  it('reads host data again on full screen, Reload and a version pick, not on every get', async () => {
    let count = 1
    let gets = 0
    const m = hostWith({
      html: () => '<p>one</p>',
      versions: [2, 1],
      data: () => {
        gets++
        return { count }
      }
    })
    const Card = await livePageCard()
    await act(async () => m.root.render(renderer(Card, { id: 'habits', version: null })))
    await settle()

    const counts = [await frameCount()]
    for (const label of ['Open full screen', 'Reload']) {
      count++
      const button = [...document.querySelectorAll('button')].find(b => b.textContent === label)!
      act(() => button.click())
      await settle()
      counts.push(await frameCount())
    }
    count++
    act(() => document.querySelector<HTMLButtonElement>('button[aria-label="Version"]')!.click())
    act(() => document.querySelectorAll<HTMLElement>('[role="option"]')[1]!.click())
    await settle()
    counts.push(await frameCount())
    expect(counts).toEqual([['1', '1'], ['2', '2'], ['3', '3'], ['4', '4']])
    expect(gets).toBe(4)
    act(() => m.root.unmount())
  })

  it('reads the host’s data again when the card redraws after full screen', async () => {
    let count = 1
    let gets = 0
    const m = hostWith({
      html: () => '<p>one</p>',
      data: () => {
        gets++
        return { count }
      }
    })
    const Card = await livePageCard()
    await act(async () => m.root.render(renderer(Card, { id: 'habits', version: null })))
    await settle()
    expect(await frameCount()).toEqual(['1', '1'])
    count = 2
    const open = [...document.querySelectorAll('button')].find(button => button.textContent === 'Open full screen')!
    act(() => open.click())
    await settle()
    expect(await frameCount()).toEqual(['2', '2'])
    // The host's value changes while full screen is open: back on the card the page shows it.
    count = 3
    const done = [...document.querySelectorAll('.page-full button')].find(button => button.textContent === 'Done') as HTMLButtonElement
    act(() => done.click())
    await settle()
    expect(await frameCount()).toEqual(['3', '3'])
    expect(gets).toBe(3)
    act(() => m.root.unmount())
  })

  it('drops the kept address when another page arrives', async () => {
    const m = hostWith({ html: id => (id === 'habits' ? '<p>one</p>' : '') })
    const Card = await livePageCard()
    await act(async () => m.root.render(renderer(Card, { id: 'habits', version: null })))
    await settle()
    expect(m.host.innerHTML).toContain('#one')
    // The same card draws another page now, and that one can't be read: the first page's frame is not its own.
    await act(async () => m.root.render(renderer(Card, { id: 'budget', version: null })))
    await settle()
    expect(m.host.innerHTML).not.toContain('#one')
    expect(m.host.textContent).toContain('Update the CollaborativeIA plugin')
    act(() => m.root.unmount())
  })

  const DECK = `<!doctype html>\n<!-- conduit:slides-v1 -->\n<html><body><main data-conduit-deck><section data-conduit-slide><h1>One</h1></section><section data-conduit-slide><h1>Two</h1></section></main></body></html>`

  type PageUrl = (html: string, storage?: boolean) => Promise<string | null>
  const pageUrlOf = () => (window as unknown as { conduit: { pageUrl: PageUrl } }).conduit

  it('presents a marked deck without storage and returns to the storage-backed frame on Done', async () => {
    const m = hostWith({ html: () => DECK, data: () => ({ count: 7 }) })
    const calls: { html: string; storage: boolean }[] = []
    pageUrlOf().pageUrl = async (html, storage) => {
      calls.push({ html, storage: !!storage })
      return storage ? 'about:blank#card' : 'about:blank#present'
    }
    const Card = await livePageCard()
    await act(async () => m.root.render(renderer(Card, { id: 'deck', version: null })))
    await settle()
    expect(calls).toEqual([{ html: DECK, storage: true }])
    const open = [...m.host.querySelectorAll('button')].find(button => button.textContent === 'Open full screen') as HTMLButtonElement
    act(() => open.click())
    await settle()
    // Full screen reads its own address of the page again, storage-backed.
    expect(calls.map(call => call.storage)).toEqual([true, true])
    const present = [...document.querySelectorAll('.page-full button')].find(button => button.textContent === 'Present slides') as HTMLButtonElement
    expect(present).not.toBeUndefined()
    act(() => present.click())
    await settle()
    expect(calls).toHaveLength(3)
    expect(calls[2]!.storage).toBe(false)
    expect(calls[2]!.html).toBe(
      DECK + presentationPrelude({ previous: 'Previous slide', next: 'Next slide', count: 'Slide', navigation: 'Slide navigation' })
    )
    expect(document.querySelector('iframe')!.getAttribute('src')).toContain('#present')
    const done = [...document.querySelectorAll('.page-full button')].find(button => button.textContent === 'Done') as HTMLButtonElement
    act(() => done.click())
    await settle()
    expect(document.querySelector('iframe')!.getAttribute('src')).toContain('#card')
    // The card's frame still carries the page's storage, as before presenting.
    expect(await frameCount()).toEqual(['7', '7'])
    act(() => m.root.unmount())
  })

  it('hands keys to the deck on Present and returns focus to its launcher after Escape', async () => {
    const m = hostWith({ html: () => DECK })
    pageUrlOf().pageUrl = async (_html, storage) => storage ? 'about:blank#card' : 'about:blank#present'
    const Card = await livePageCard()
    const button = (label: string) => [...document.querySelectorAll('button')].find(entry => entry.textContent === label)!
    try {
      await act(async () => m.root.render(renderer(Card, { id: 'deck', version: null })))
      await settle()
      const open = button('Open full screen')
      open.focus()
      act(() => open.click())
      await settle()
      expect(document.activeElement).toBe(open)
      const present = button('Present slides')
      present.focus()
      act(() => present.click())
      await settle()
      const frame = document.querySelector('iframe')!
      expect(document.activeElement).toBe(frame)
      // Like frameCount above, stand in for the sandbox window happy-dom doesn't load.
      const source = {}
      Object.defineProperty(frame, 'contentWindow', { configurable: true, value: source })
      const escape = (from: object) => act(() => {
        window.dispatchEvent(new MessageEvent('message', { source: from as never, data: { conduitPageEscape: true } }))
      })
      escape({})
      await settle()
      expect(document.activeElement).toBe(frame)
      escape(source)
      await settle()
      expect(document.activeElement).toBe(button('Present slides'))
      expect(document.querySelector('iframe')!.getAttribute('src')).toContain('#card')
    } finally {
      act(() => m.root.unmount())
    }
  })

  it('keeps the presented frame address stable when appearance changes and refreshes it on Done', async () => {
    const m = hostWith({ html: () => DECK })
    pageUrlOf().pageUrl = async (_html, storage) => storage ? 'about:blank#card' : 'about:blank#present'
    const Card = await livePageCard()
    const html = document.documentElement
    const accent = html.style.getPropertyValue('--accent')
    try {
      await act(async () => m.root.render(renderer(Card, { id: 'deck', version: null })))
      await settle()
      const click = (label: string) => act(() => [...document.querySelectorAll('button')].find(button => button.textContent === label)!.click())
      click('Open full screen')
      await settle()
      const before = document.querySelector('iframe')!.getAttribute('src')!
      click('Present slides')
      await settle()
      const present = document.querySelector('iframe')!
      const address = present.getAttribute('src')
      expect(address).toContain('#present')
      const done = [...document.querySelectorAll('button')].find(button => button.textContent === 'Done')!
      done.focus()
      act(() => {
        html.style.setProperty('--accent', accent === '#aabbcc' ? '#ccbb22' : '#aabbcc')
        window.dispatchEvent(new Event('conduit:accent-changed'))
      })
      await settle()
      expect(document.querySelector('iframe')).toBe(present)
      expect(present.getAttribute('src')).toBe(address)
      expect(document.activeElement).toBe(done)
      click('Done')
      await settle()
      expect(document.activeElement?.textContent).toBe('Present slides')
      const after = document.querySelector('iframe')!.getAttribute('src')!
      expect(after).toContain('#card')
      expect(after).not.toBe(before)
    } finally {
      html.style.setProperty('--accent', accent)
      act(() => m.root.unmount())
    }
  })

  it('says the deck is too large when Present slides gets no address or a rejected one, and can try again', async () => {
    for (const answer of [() => Promise.resolve(null), () => Promise.reject(new Error('too large'))]) {
      const m = hostWith({ html: () => DECK })
      let presenting = false
      pageUrlOf().pageUrl = async (_html, storage) => (storage ? 'about:blank#card' : (presenting = true, answer()))
      const Card = await livePageCard()
      await act(async () => m.root.render(renderer(Card, { id: 'deck', version: null })))
      await settle()
      const open = [...m.host.querySelectorAll('button')].find(button => button.textContent === 'Open full screen') as HTMLButtonElement
      act(() => open.click())
      await settle()
      const present = [...document.querySelectorAll('.page-full button')].find(button => button.textContent === 'Present slides') as HTMLButtonElement
      act(() => present.click())
      await settle()
      expect(document.querySelector('.page-full')!.textContent).toContain('This page is too large to show here.')
      expect(document.querySelector('iframe')!.getAttribute('src')).toContain('#card')
      // No presented view took over: the deck's own view with Reload is still there.
      expect([...document.querySelectorAll('.page-full button')].some(button => button.textContent === 'Reload')).toBe(true)
      expect(presenting).toBe(true)
      act(() => m.root.unmount())
    }
  })

  it('drops the too-large note when Reload or a version pick reads the page again', async () => {
    for (const reread of ['Reload', 'version'] as const) {
      const m = hostWith({ html: () => DECK, versions: [2, 1] })
      let refusals = 1
      pageUrlOf().pageUrl = async (_html, storage) => {
        if (storage) return 'about:blank#card'
        return refusals-- > 0 ? null : 'about:blank#present'
      }
      const Card = await livePageCard()
      await act(async () => m.root.render(renderer(Card, { id: 'deck', version: null })))
      await settle()
      const open = [...m.host.querySelectorAll('button')].find(button => button.textContent === 'Open full screen') as HTMLButtonElement
      act(() => open.click())
      await settle()
      const present = [...document.querySelectorAll('.page-full button')].find(button => button.textContent === 'Present slides') as HTMLButtonElement
      act(() => present.click())
      await settle()
      expect(document.querySelector('.page-full')!.textContent).toContain('This page is too large to show here.')
      if (reread === 'Reload') {
        const reload = [...document.querySelectorAll('.page-full button')].find(button => button.textContent === 'Reload') as HTMLButtonElement
        act(() => reload.click())
      } else {
        act(() => document.querySelector<HTMLButtonElement>('button[aria-label="Version"]')!.click())
        act(() => document.querySelectorAll<HTMLElement>('[role="option"]')[1]!.click())
      }
      await settle()
      expect(document.querySelector('.page-full')!.textContent).not.toContain('This page is too large to show here.')
      // The read that now succeeds presents on the next press.
      const again = [...document.querySelectorAll('.page-full button')].find(button => button.textContent === 'Present slides') as HTMLButtonElement
      act(() => again.click())
      await settle()
      expect(document.querySelector('iframe')!.getAttribute('src')).toContain('#present')
      act(() => m.root.unmount())
    }
  })

  it('does not show the note when an earlier failed Present slides answers after a later one worked', async () => {
    const m = hostWith({ html: () => DECK })
    let rejectFirst: ((error: Error) => void) | undefined
    let called = 0
    pageUrlOf().pageUrl = async (_html, storage) => {
      if (storage) return 'about:blank#card'
      called++
      if (called === 1) return new Promise<string | null>((_resolve, reject) => { rejectFirst = reject })
      return 'about:blank#present'
    }
    const Card = await livePageCard()
    await act(async () => m.root.render(renderer(Card, { id: 'deck', version: null })))
    await settle()
    const open = [...m.host.querySelectorAll('button')].find(button => button.textContent === 'Open full screen') as HTMLButtonElement
    act(() => open.click())
    await settle()
    const press = () => {
      const button = [...document.querySelectorAll('.page-full button')].find(entry => entry.textContent === 'Present slides') as HTMLButtonElement
      act(() => button.click())
    }
    press()
    press()
    await settle()
    expect(document.querySelector('iframe')!.getAttribute('src')).toContain('#present')
    await act(async () => { rejectFirst!(new Error('too large')) })
    await settle()
    const done = [...document.querySelectorAll('.page-full button')].find(button => button.textContent === 'Done') as HTMLButtonElement
    act(() => done.click())
    await settle()
    expect(document.querySelector('iframe')!.getAttribute('src')).toContain('#card')
    expect(document.querySelector('.page-full')!.textContent).not.toContain('This page is too large to show here.')
    act(() => m.root.unmount())
  })

  it('opens Create presentation as a new chat draft, so the roster bot still lands in it', () => {
    const app = readFileSync(join(__dirname, '../src/renderer/src/App.tsx'), 'utf8')
    const create = app.slice(app.indexOf('onCreatePresentation={() => {'))
    expect(create).toContain('newChat()')
    expect(create).toContain('setQuote(quoteRequest({ draft: PRESENTATION_PROMPT }))')
    expect(create).not.toContain('setSelected({ id: null, profile: newChatBot()')
  })
})
