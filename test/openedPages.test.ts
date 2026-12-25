import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ protocol: {}, shell: { openExternal: vi.fn(async () => undefined) } }))

const { shell } = (await import('electron')) as unknown as { shell: { openExternal: ReturnType<typeof vi.fn> } }
const { PAGE_POLICY, openedPageServed, openedPageUrl, pageServed, pageUrl, serveOpenedPages } = await import('../src/main/pages')
const { confineNavigation, openLinksInConduit } = await import('../src/main/navigation')

/** A bot's browser session, as far as serving a page goes: what it answers a request with. */
function session(browser = 'furina'): (url: string) => Promise<Response> {
  let handler: ((request: { url: string }) => Response | Promise<Response>) | null = null
  serveOpenedPages({ protocol: { handle: (_scheme: string, to: typeof handler) => (handler = to) } } as never, browser, () => '<p>gone</p>')
  return async url => handler!({ url })
}

describe('a page Hermes drew, opened in CollaborativeIA’s browser (desktop issue 882)', () => {
  it('is served to the bot’s browser as it is, with no policy added', async () => {
    const ask = session()
    const url = openedPageUrl('<h1>Sales board</h1><script>fetch("https://api.example.com")</script>', 'sales-board.html', 'furina')!
    expect(url).toMatch(/^conduit-page:\/\/[0-9a-f-]{36}\/sales-board\.html$/)
    expect(openedPageServed(url, 'furina')).toBe(true)
    const answer = await ask(url)
    expect(answer.status).toBe(200)
    expect(await answer.text()).toBe('<h1>Sales board</h1><script>fetch("https://api.example.com")</script>')
    expect(answer.headers.get('Content-Type')).toBe('text/html; charset=utf-8')
    // In the computer's browser it runs as any downloaded page does (Eric, 2026-11-25): the same here.
    expect(answer.headers.get('Content-Security-Policy')).toBeNull()
    expect(PAGE_POLICY).toContain("default-src 'none'")
  })

  it('serves the page alone: a file it names beside it stayed on the host', async () => {
    const ask = session()
    const url = openedPageUrl('<link rel="stylesheet" href="style.css">', 'report.html', 'furina')!
    const beside = await ask(url.replace('report.html', 'style.css'))
    expect(beside.status).toBe(404)
    expect(await beside.text()).toBe('')
  })

  it('keeps the app’s own windows and the browser apart', async () => {
    const ask = session()
    // A page in a chat's frame is not one a tab loads, and one opened in a tab is not served to a frame.
    const framed = pageUrl('<p>in a chat</p>')!
    expect(openedPageServed(framed, 'furina')).toBe(false)
    expect((await ask(framed)).status).toBe(404)
    const tabbed = openedPageUrl('<p>in a tab</p>', 'a.html', 'furina')!
    expect(pageServed(tabbed)).toBe(false)
    expect(openedPageServed('https://example.com/a.html', 'furina')).toBe(false)
    expect(openedPageUrl(42, 'a.html', 'furina')).toBeNull()
  })

  it('serves a page only to the bot’s browser it was opened in', async () => {
    const hers = session('furina')
    const his = session('neuvillette')
    const url = openedPageUrl('<p>for one bot</p>', 'a.html', 'furina')!
    expect(openedPageServed(url, 'furina')).toBe(true)
    expect((await hers(url)).status).toBe(200)
    // Another bot's browser neither loads it nor is served it.
    expect(openedPageServed(url, 'neuvillette')).toBe(false)
    const refused = await his(url)
    expect(refused.status).toBe(404)
    expect(await refused.text()).toBe('<p>gone</p>')
  })

  it('forgets the oldest past twelve, and says so in its tab', async () => {
    const ask = session()
    const first = openedPageUrl('<p>first</p>', 'first.html', 'furina')!
    for (let i = 0; i < 12; i++) openedPageUrl(`<p>${i}</p>`, `p${i}.html`, 'furina')
    expect(openedPageServed(first, 'furina')).toBe(false)
    const answer = await ask(first)
    expect(answer.status).toBe(404)
    expect(await answer.text()).toBe('<p>gone</p>')
  })
})

describe('where a link clicked in the app opens', () => {
  /** One of the app's pages, as far as its links go. */
  function page() {
    let open: ((details: { url: string }) => { action: string }) | null = null
    const contents = { setWindowOpenHandler: (handler: typeof open) => (open = handler), on: () => undefined, getURL: () => 'app://conduit/' }
    confineNavigation(contents as never)
    return { contents, click: (url: string) => open!({ url }) }
  }

  it('lets the card runtime’s hidden frame load, and no other page of its scheme', () => {
    const handlers = new Map<string, (event: { url: string; isMainFrame: boolean; preventDefault: () => void }) => void>()
    const contents = { setWindowOpenHandler: () => undefined, on: (name: string, handler: never) => handlers.set(name, handler), getURL: () => 'app://conduit/' }
    confineNavigation(contents as never)
    const stays = (url: string) => {
      let stopped = false
      handlers.get('will-frame-navigate')!({ url, isMainFrame: false, preventDefault: () => (stopped = true) })
      return !stopped
    }
    expect(stays('conduit-card://runtime/frame.html')).toBe(true)
    expect(stays('conduit-card://runtime/other.html')).toBe(false)
    expect(stays('https://example.com/')).toBe(false)
  })

  it('is CollaborativeIA’s browser when that takes it, else the computer’s', () => {
    const took = vi.fn((_contents: unknown, url: string) => url.includes('taken'))
    openLinksInConduit(took)
    const { contents, click } = page()
    shell.openExternal.mockClear()
    // The window itself never follows a link, whichever browser opens it.
    expect(click('https://example.com/taken')).toEqual({ action: 'deny' })
    expect(took).toHaveBeenCalledWith(contents, 'https://example.com/taken')
    expect(shell.openExternal).not.toHaveBeenCalled()
    click('https://example.com/other')
    expect(shell.openExternal).toHaveBeenCalledWith('https://example.com/other')
    // Mail and phone links are the system's, never a tab's.
    took.mockClear()
    click('mailto:a@example.com')
    expect(took).not.toHaveBeenCalled()
    expect(shell.openExternal).toHaveBeenLastCalledWith('mailto:a@example.com')
    // What no browser opens goes nowhere.
    shell.openExternal.mockClear()
    click('file:///etc/hosts')
    expect(shell.openExternal).not.toHaveBeenCalled()
  })
})
