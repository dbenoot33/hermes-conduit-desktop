import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  closedBody,
  MAX_TABS,
  SEARCH_URL,
  botAddress,
  browserKey,
  browserWindowHash,
  browserWindowRequest,
  drawnPageAddress,
  drawnPageName,
  emptyBrowser,
  isWebAddress,
  keptBrowser,
  tabLoads,
  parseBrowserKey,
  shownUrl,
  siteOf,
  tabAfterClose,
  tabToMakeRoom,
  askWindow,
  tabTitle,
  typedAddress,
  type BrowserState
} from '../src/shared/sharedBrowser'
import { CLOSED_ADDRESSES_MAX, LATER_OPEN_CHATS, LATER_OPEN_MS, LATER_OPENS_PER_CHAT, LaterOpens, NO_PAGE, PAGE_TEXT_NOTE, PREVIEW_READ_MAX_CHARS, WORKING_BETWEEN_STEPS_MS, WORKING_LINGERS_MS, WorkingLine, answer, botCloses, closedAddresses, failure, openTabs, sameAddress, tabForBotOpen, windowText, withTabs } from '../src/main/sharedBrowserBot'
import { CHAT_LEAST, PANEL_COLUMN } from '../src/renderer/src/state/columnWidths'
import { BROWSER_COLUMN, askedDraft, botAtWork, browserBounds, chatNote, clippedBox, coverPoints, drawnBox, reachesOver, shownBrowserWidth, viewedPage } from '../src/renderer/src/state/sharedBrowser'
import { reportBody, surfaceFor } from '../src/renderer/src/state/turnSurface'

const HOST = 'https://hermes.example.com'

describe('the shared browser (Eric, 2026-11-29)', () => {
  it('keeps a browser per dashboard and profile', () => {
    expect(browserKey(HOST, 'work')).not.toBe(browserKey(HOST, 'home'))
    expect(browserKey(HOST, 'work')).not.toBe(browserKey('https://other.example.com', 'work'))
    expect(browserKey(HOST, undefined)).toBe(browserKey(HOST, 'default'))
    expect(parseBrowserKey(browserKey(HOST, 'work'))).toEqual({ host: HOST, profile: 'work' })
    expect(parseBrowserKey('no-separator')).toBeNull()
    expect(parseBrowserKey(`${HOST}\u001f`)).toBeNull()
  })

  it('opens a typed address as a browser does', () => {
    expect(typedAddress('https://example.com/a?b=1')).toEqual({ url: 'https://example.com/a?b=1' })
    expect(typedAddress('example.com')).toEqual({ url: 'https://example.com/' })
    expect(typedAddress('  news.example.co.uk/path  ')).toEqual({ url: 'https://news.example.co.uk/path' })
    // A numbered address is a device on the user's network: plain http.
    expect(typedAddress('192.168.1.20:8080/x')).toEqual({ url: 'http://192.168.1.20:8080/x' })
    expect(typedAddress('[2001:db8::1]:8080')).toEqual({ url: 'http://[2001:db8::1]:8080/' })
    // Words are a search.
    expect(typedAddress('best tide clock')).toEqual({ url: `${SEARCH_URL}best%20tide%20clock` })
    expect(typedAddress('heron')).toEqual({ url: `${SEARCH_URL}heron` })
    expect(typedAddress('what is a.b testing')).toEqual({ url: `${SEARCH_URL}what%20is%20a.b%20testing` })
    expect(typedAddress('   ')).toEqual({ note: 'empty' })
  })

  it("doesn't open this computer or another scheme", () => {
    for (const here of ['localhost', 'localhost:3000/x', 'http://localhost:5173', 'http://127.0.0.1:9119/', 'https://[::1]/', 'app.localhost', '127.0.0.1:8080'])
      expect(typedAddress(here), here).toEqual({ note: 'this-computer' })
    for (const other of ['file:///etc/passwd', 'javascript:alert(1)', 'chrome://settings', 'data:text/html,hi', 'ttp://example.com'])
      expect(typedAddress(other), other).toEqual({ note: 'unsupported' })
  })

  it("takes the bot's words as an address, never as a search", () => {
    expect(botAddress('https://example.com/menu')).toBe('https://example.com/menu')
    expect(botAddress('example.com')).toBe('https://example.com/')
    expect(botAddress('tide clocks')).toBeNull()
    expect(botAddress('http://localhost:3000')).toBeNull()
    expect(botAddress('file:///etc/passwd')).toBeNull()
    expect(botAddress(42)).toBeNull()
    // A search it spelled out itself is an address like any other.
    expect(botAddress(`${SEARCH_URL}tide%20clocks`)).toBe(`${SEARCH_URL}tide%20clocks`)
  })

  it('shows an address without its clutter, and names a tab', () => {
    expect(shownUrl('https://example.com/')).toBe('example.com')
    expect(shownUrl('https://example.com/a/b?c')).toBe('example.com/a/b?c')
    // A page that isn't secure keeps its scheme, so that shows.
    expect(shownUrl('http://example.com/')).toBe('http://example.com/')
    expect(tabTitle({ title: ' Field Notes ', url: 'https://www.example.com/x' }, 'New Tab')).toBe('Field Notes')
    expect(tabTitle({ title: '', url: 'https://www.example.com/x' }, 'New Tab')).toBe('example.com')
    expect(tabTitle({ title: '', url: '' }, 'New Tab')).toBe('New Tab')
    expect(siteOf('https://www.shop.example.com/cart')).toBe('shop.example.com')
    expect(siteOf('nonsense')).toBe('')
  })

  it('shows the next tab when the one on screen closes', () => {
    expect(tabAfterClose(['a', 'b', 'c'], 'b', 'b')).toBe('c')
    expect(tabAfterClose(['a', 'b', 'c'], 'c', 'c')).toBe('b')
    expect(tabAfterClose(['a'], 'a', 'a')).toBeNull()
    // Closing a tab behind the one on screen changes nothing.
    expect(tabAfterClose(['a', 'b', 'c'], 'a', 'c')).toBe('c')
  })

  it("carries the bot to the browser's own window in its page's hash", () => {
    const bot = { host: HOST, profile: 'work', botName: 'Yelan & co' }
    expect(browserWindowRequest(browserWindowHash(bot))).toEqual(bot)
    expect(browserWindowRequest(browserWindowHash({ host: HOST, profile: 'work' }))).toEqual({ host: HOST, profile: 'work' })
    expect(browserWindowRequest('#chat=1')).toBeNull()
    expect(browserWindowRequest('#browser=%7B%22host%22%3A%22%22%7D')).toBeNull()
    expect(browserWindowRequest('#browser=not-json')).toBeNull()
  })

  it('keeps only web pages between runs', () => {
    expect(keptBrowser({ tabs: [{ url: 'https://a.example/', title: 'A' }, { url: 'file:///x', title: 'no' }, { url: 'http://b.example/', title: 5 }], active: 2 })).toEqual({
      tabs: [
        { url: 'https://a.example/', title: 'A' },
        { url: 'http://b.example/', title: '' }
      ],
      active: 0
    })
    expect(keptBrowser({ tabs: [{ url: 'https://a.example/', title: 'A' }, { url: 'https://b.example/', title: 'B' }], active: 1 })?.active).toBe(1)
    // A tab the bot opened is still the bot's after a restart, so its "close what you opened" finds it.
    expect(keptBrowser({ tabs: [{ url: 'https://a.example/', title: 'A', byBot: true }, { url: 'https://b.example/', title: 'B', byBot: 'yes' }], active: 0 })?.tabs).toEqual([
      { url: 'https://a.example/', title: 'A', byBot: true },
      { url: 'https://b.example/', title: 'B' }
    ])
    expect(keptBrowser({ tabs: [] })).toBeNull()
    expect(keptBrowser(null)).toBeNull()
    expect(keptBrowser({ tabs: Array.from({ length: MAX_TABS + 5 }, (_, i) => ({ url: `https://e.example/${i}`, title: '' })), active: 0 })?.tabs).toHaveLength(MAX_TABS)
  })
})

describe('what a tab loads', () => {
  it('loads web pages and nothing else, whatever way the address came in', () => {
    expect(tabLoads('https://example.com/a?b=1')).toBe(true)
    expect(tabLoads('http://192.168.1.20:8080/')).toBe(true)
    for (const url of ['file:///etc/passwd', 'conduit-host-page://abc/', 'javascript:alert(1)', 'data:text/html,hi', 'chrome://settings', 'about:blank', '', 'http://localhost:3000/', 'http://127.0.0.1/', 'https://[::1]/', 'https://'])
      expect(tabLoads(url), url).toBe(false)
  })
})

describe("the bot's reads of the shared browser", () => {
  const page = { url: 'https://example.com/a', title: 'A', text: 'x'.repeat(30_000) }

  it("answers a read in Hermes' shape, a window at a time", () => {
    const first = windowText(page, undefined, undefined)
    expect(first).toMatchObject({ kind: 'url', url: page.url, title: 'A', start: 0, end: PREVIEW_READ_MAX_CHARS, total_chars: 30_000, note: PAGE_TEXT_NOTE })
    expect(first.text).toHaveLength(PREVIEW_READ_MAX_CHARS)
    const rest = windowText(page, first.end, 50_000)
    expect(rest).toMatchObject({ start: PREVIEW_READ_MAX_CHARS, end: 30_000 })
    expect(windowText(page, -5, 10)).toMatchObject({ start: 0, end: 10 })
    expect(windowText(page, 99_999, 10)).toMatchObject({ start: 30_000, end: 30_000, text: '' })
    expect(windowText(page, 'x', 0)).toMatchObject({ start: 0, end: 1 })
  })

  it('names the tabs when there are several', () => {
    const read = windowText({ url: 'https://a.example/', title: 'A', text: 'hello' }, 0, 10)
    expect(withTabs(read, [{ id: 't1', title: 'A', url: 'https://a.example/' }], 't1')).toBe(read)
    const several = withTabs(read, [{ id: 't1', title: 'A', url: 'https://a.example/' }, { id: 't2', title: 'B', url: 'https://b.example/' }], 't1')
    expect(several.active_tab_id).toBe('t1')
    expect(several.tabs).toEqual([
      { id: 't1', kind: 'url', label: 'A', url: 'https://a.example/' },
      { id: 't2', kind: 'url', label: 'B', url: 'https://b.example/' }
    ])
    expect(several.note).toContain(PAGE_TEXT_NOTE)
  })

  it('answers as JSON text, which Hermes hands the model', () => {
    expect(JSON.parse(answer({ success: true, a: 1 }).value)).toEqual({ success: true, a: 1 })
    expect(JSON.parse(failure(NO_PAGE).value)).toEqual({ success: false, error: NO_PAGE })
  })
})

describe("the browser's panel beside the chat", () => {
  it("gives the browser the user's width, and never leaves the chat under 430 px", () => {
    expect(shownBrowserWidth(500, 1400)).toBe(500)
    // A dragged width goes past half, as far as leaves the chat its least width (desktop issue 1393: half cramped the page).
    expect(shownBrowserWidth(1200, 1400)).toBe(1400 - CHAT_LEAST)
    // No width dragged yet: half the room (desktop issue 1155: it took 63% and crushed the chat).
    expect(shownBrowserWidth(null, 1000)).toBe(500)
    // Under 860 px of room, the chat's 430 px wins over half.
    expect(shownBrowserWidth(700, 800)).toBe(800 - CHAT_LEAST)
    expect(shownBrowserWidth(null, 800)).toBe(370)
    // A room too small for both keeps a panel's least width, and the chat narrows as beside any panel.
    expect(shownBrowserWidth(700, 600)).toBe(PANEL_COLUMN.min)
    expect(shownBrowserWidth(BROWSER_COLUMN.max, 5000)).toBe(BROWSER_COLUMN.max)
  })

  it("keeps a width dragged in a big window from crushing the chat in a small one", () => {
    expect(shownBrowserWidth(1300, 1000)).toBe(1000 - CHAT_LEAST)
    expect(shownBrowserWidth(1300, 860)).toBe(860 - CHAT_LEAST)
  })

  it('stops its divider at the most it shows', () => {
    expect(browserBounds(1400)).toEqual({ ...BROWSER_COLUMN, max: 1400 - CHAT_LEAST })
    // A small room's most is under the browser's least: the least comes down with it.
    expect(browserBounds(600)).toEqual({ ...BROWSER_COLUMN, min: PANEL_COLUMN.min, max: PANEL_COLUMN.min })
    // A room wider than the column's most: the line stops where the panel does.
    expect(browserBounds(5000)).toEqual(BROWSER_COLUMN)
  })

  it('checks the page area in its middle and near its corners', () => {
    const points = coverPoints({ left: 100, top: 50, width: 400, height: 300 })
    expect(points[0]).toEqual([300, 200])
    expect(points).toContainEqual([112, 62])
    expect(points).toContainEqual([488, 338])
    for (const [x, y] of points) {
      expect(x).toBeGreaterThan(100)
      expect(x).toBeLessThan(500)
      expect(y).toBeGreaterThan(50)
      expect(y).toBeLessThan(350)
    }
  })

  it('counts a menu that only reaches over the page\'s edge as over it', () => {
    const page = { left: 100, top: 50, right: 500, bottom: 350 }
    const box = (left: number, top: number, width: number, height: number) => ({ left, top, right: left + width, bottom: top + height, width, height })
    // Over the left edge by a few pixels, where no checked point is.
    expect(reachesOver(page, box(20, 200, 85, 60))).toBe(true)
    expect(reachesOver(page, box(20, 200, 80, 60))).toBe(false)
    expect(reachesOver(page, box(200, 10, 100, 40))).toBe(false)
    expect(reachesOver(page, box(200, 340, 100, 40))).toBe(true)
    // Something not drawn covers nothing.
    expect(reachesOver(page, box(200, 200, 0, 0))).toBe(false)
  })

  it('counts only the part of a menu that is drawn', () => {
    const page = { left: 500, top: 50, right: 900, bottom: 650 }
    // A menu in the chat's scroller, whose box runs 40 px past the scroller's right edge and over the page.
    const menu = { left: 380, top: 200, right: 540, bottom: 320 }
    const scroller = { left: 100, top: 60, right: 490, bottom: 640 }
    expect(reachesOver(page, clippedBox(menu, []))).toBe(true)
    const drawn = clippedBox(menu, [scroller])
    expect(drawn).toEqual({ left: 380, top: 200, right: 490, bottom: 320, width: 110, height: 120 })
    expect(reachesOver(page, drawn)).toBe(false)
    // Clipped away whole: nothing is drawn.
    expect(clippedBox(menu, [{ left: 600, top: 0, right: 700, bottom: 100 }])).toMatchObject({ width: 0, height: 0 })
  })

  describe('the drawn part of a menu, by where it sits', () => {
    // Just enough of a page for drawnBox's walk: each node has its box, its position and overflow, and what it's placed against.
    class Node {
      parentElement: Node | null = null
      offsetParent: Node | null = null
      constructor(
        readonly box: { left: number; top: number; right: number; bottom: number },
        readonly style: { position: string; overflowX: string; overflowY: string }
      ) {}
      getBoundingClientRect() {
        return this.box
      }
    }
    const plain = { position: 'static', overflowX: 'visible', overflowY: 'visible' }
    const body = new Node({ left: 0, top: 0, right: 1400, bottom: 900 }, plain)
    const under = (parent: Node, node: Node, against: Node = parent) => {
      node.parentElement = parent
      node.offsetParent = against
      return node
    }
    const page = { left: 760, top: 150, right: 1340, bottom: 850 }
    const stub = () => {
      vi.stubGlobal('HTMLElement', Node)
      vi.stubGlobal('document', { body, documentElement: null })
      vi.stubGlobal('getComputedStyle', (node: Node) => node.style)
    }
    afterEach(() => vi.unstubAllGlobals())

    it('cuts a menu placed inside the chat\'s scroller at the scroller\'s edge', () => {
      stub()
      const scroller = under(body, new Node({ left: 500, top: 60, right: 735, bottom: 700 }, { position: 'static', overflowX: 'auto', overflowY: 'auto' }))
      const message = under(scroller, new Node({ left: 520, top: 200, right: 720, bottom: 260 }, { ...plain, position: 'relative' }))
      // Absolute against the message, which sits in the scroller: its box runs 109 px past the scroller and over the page.
      const menu = under(message, new Node({ left: 640, top: 230, right: 844, bottom: 330 }, { ...plain, position: 'absolute' }), message)
      const drawn = drawnBox(menu as unknown as Element)
      expect(drawn).toMatchObject({ left: 640, right: 735, width: 95 })
      expect(reachesOver(page, drawn)).toBe(false)
    })

    it('leaves a fixed menu whole, whatever it sits in', () => {
      stub()
      const scroller = under(body, new Node({ left: 500, top: 60, right: 735, bottom: 700 }, { position: 'static', overflowX: 'auto', overflowY: 'auto' }))
      const menu = under(scroller, new Node({ left: 680, top: 230, right: 844, bottom: 330 }, { ...plain, position: 'fixed' }))
      const drawn = drawnBox(menu as unknown as Element)
      expect(drawn).toMatchObject({ left: 680, right: 844, width: 164 })
      expect(reachesOver(page, drawn)).toBe(true)
    })

    it('skips a scroller an absolute menu isn\'t placed against', () => {
      stub()
      // Placed against the body: the plain scroller between them doesn't clip it.
      const scroller = under(body, new Node({ left: 500, top: 60, right: 735, bottom: 700 }, { position: 'static', overflowX: 'hidden', overflowY: 'hidden' }))
      const menu = under(scroller, new Node({ left: 680, top: 230, right: 844, bottom: 330 }, { ...plain, position: 'absolute' }), body)
      expect(reachesOver(page, drawnBox(menu as unknown as Element))).toBe(true)
    })
  })

  it('shows the orb only while the bot\'s hands are on the browser', () => {
    expect(botAtWork({ working: true, paused: false })).toBe(true)
    expect(botAtWork({ working: true, paused: false, asking: true })).toBe(false)
    expect(botAtWork({ working: true, paused: true })).toBe(false)
    expect(botAtWork({ working: false, paused: false })).toBe(false)
    expect(botAtWork(null)).toBe(false)
  })

  const browser = (over: Partial<BrowserState> = {}): BrowserState => ({
    ...emptyBrowser(browserKey(HOST, 'work')),
    tabs: [
      { id: 't1', url: 'https://a.example/', title: 'A', loading: false, canGoBack: false, canGoForward: false },
      { id: 't2', url: 'https://www.b.example/menu', title: '', loading: false, canGoBack: false, canGoForward: false }
    ],
    activeId: 't2',
    ...over
  })

  it('sends the page on screen with a message, while the browser shows', () => {
    expect(viewedPage(browser(), true, null)).toEqual({ url: 'https://www.b.example/menu', title: 'b.example' })
    expect(viewedPage(browser({ activeId: 't1' }), true, null)).toEqual({ url: 'https://a.example/', title: 'A' })
    // Closed beside the chat and not in a window of its own: the user isn't looking at it.
    expect(viewedPage(browser(), false, null)).toBeNull()
    expect(viewedPage(browser({ inWindow: true }), false, null)?.url).toBe('https://www.b.example/menu')
    // Left out for this page, until another page is on screen.
    expect(viewedPage(browser(), true, 'https://www.b.example/menu')).toBeNull()
    expect(viewedPage(browser({ activeId: 't1' }), true, 'https://www.b.example/menu')?.url).toBe('https://a.example/')
    expect(viewedPage(browser({ tabs: [], activeId: null }), true, null)).toBeNull()
    expect(viewedPage(null, true, null)).toBeNull()
  })

  it('tells the main process whether a chat takes marks only once its dashboard has said', () => {
    // Not known yet (a chat window just opened): nothing is said, so the browser keeps the Mark another window's chat gave it.
    expect(chatNote('s1', 'k', null)).toEqual({ sessionId: 's1', key: 'k' })
    expect(chatNote('s1', 'k', true)).toEqual({ sessionId: 's1', key: 'k', marks: true })
    expect(chatNote('s1', 'k', false)).toEqual({ sessionId: 's1', key: 'k', marks: false })
    // A page that shows no chat names none.
    expect(chatNote('s1', null, true)).toEqual({ sessionId: null, key: null })
  })

  it('names a page Hermes drew by its file, and sends no address of it with a message', () => {
    // Desktop issue 882: an HTML artifact opened in Conduit's browser. Its address is the app's own, made for that tab.
    const url = drawnPageAddress('2f6c1d1e-0000-4000-8000-000000000001', 'sales board.html')
    expect(url).toBe('conduit-page://2f6c1d1e-0000-4000-8000-000000000001/sales%20board.html')
    expect(drawnPageName(url)).toBe('sales board.html')
    expect(drawnPageName(drawnPageAddress('id', '../etc/passwd'))).toBe('.. etc passwd')
    expect(drawnPageName(drawnPageAddress('id', ''))).toBe('page.html')
    expect(drawnPageName('https://example.com/sales.html')).toBeNull()
    expect(shownUrl(url)).toBe('sales board.html')
    expect(tabTitle({ title: '', url }, 'New Tab')).toBe('sales board.html')
    expect(tabTitle({ title: 'Sales board', url }, 'New Tab')).toBe('Sales board')
    // No address typed, no link and no bot leads to one: only the app opens it.
    expect(tabLoads(url)).toBe(false)
    expect(botAddress(url)).toBeNull()
    expect(typedAddress(url)).toEqual({ note: 'unsupported' })
    expect(isWebAddress(url)).toBe(false)
    expect(isWebAddress('HTTPS://example.com/')).toBe(true)
    // The turn hears of the browser, not of a page with no web address.
    const drawn = browser({ tabs: [{ id: 't1', url, title: 'Sales board', loading: false, canGoBack: false, canGoForward: false }], activeId: 't1' })
    expect(viewedPage(drawn, true, null)).toBeNull()
  })

  it("puts what the page menu's Ask picked in the draft", () => {
    const ask = { key: 'k', url: 'https://a.example/', title: 'A' }
    expect(askedDraft({ ...ask, selection: 'the heron' })).toEqual({ text: 'the heron' })
    expect(askedDraft({ ...ask, link: 'https://b.example/' })).toEqual({ insert: 'https://b.example/' })
    expect(askedDraft({ ...ask, image: 'https://a.example/p.png' })).toEqual({ insert: 'https://a.example/p.png' })
    expect(askedDraft(ask)).toBeNull()
  })

  it('reports the page with the message, and a Linux PC as its surface', () => {
    expect(reportBody('s1', 'abc', 'linux', 'typed', false, { url: 'https://a.example/', title: 'A', selection: 'the heron' })).toEqual({
      session_id: 's1',
      text_sha256: 'abc',
      surface: 'linux',
      input: 'typed',
      browser: { url: 'https://a.example/', title: 'A', selection: 'the heron' }
    })
    expect(reportBody('s1', 'abc', 'mac', 'typed', false, { url: 'https://a.example/', title: '', selection: '' }).browser).toEqual({ url: 'https://a.example/' })
    expect(reportBody('s1', 'abc', 'mac', 'typed', false, null)).not.toHaveProperty('browser')
    // A chat whose bot has the browser says so with or without a page; one without it never does.
    expect(reportBody('s1', 'abc', 'mac', 'typed', false, null, true)).toEqual({ session_id: 's1', text_sha256: 'abc', surface: 'mac', input: 'typed', shared_browser: true })
    expect(reportBody('s1', 'abc', 'mac', 'typed', false, { url: 'https://a.example/', title: '', selection: '' }, true)).toMatchObject({ browser: { url: 'https://a.example/' }, shared_browser: true })
    expect(reportBody('s1', 'abc', 'mac', 'typed', false, null)).not.toHaveProperty('shared_browser')
    expect(surfaceFor('linux', ['turn-surface', 'turn-surface-linux'])).toBe('linux')
    expect(surfaceFor('linux', ['turn-surface'])).toBeNull()
  })
})

describe('a browser at its most tabs', () => {
  const tabs = (count: number, byBot: number[] = []) => Array.from({ length: count }, (_, i) => ({ id: `t${i}`, byBot: byBot.includes(i) }))

  it('has room below the limit', () => {
    expect(tabToMakeRoom(tabs(MAX_TABS - 1), 't0')).toBeNull()
  })

  it('gives up the oldest tab the bot opened, else the oldest one', () => {
    expect(tabToMakeRoom(tabs(MAX_TABS, [5, 9]), 't0')).toBe('t5')
    expect(tabToMakeRoom(tabs(MAX_TABS), 't7')).toBe('t0')
  })

  it('keeps the tab on screen and the page whose window the new tab is', () => {
    // A page opening a window: the page stays, whoever opened it.
    expect(tabToMakeRoom(tabs(MAX_TABS, [0, 1]), 't0', 't1')).toBe('t2')
    expect(tabToMakeRoom(tabs(MAX_TABS), 't0', 't1')).toBe('t2')
    expect(tabToMakeRoom(tabs(2), 't0', 't1', 2)).toBeNull()
  })
})

describe('the page menu’s Ask', () => {
  it('goes to the window whose panel has the page, when it shows a chat with the bot', () => {
    expect(askWindow([3, 8, 12], id => id === 8, 1)).toBe(8)
  })

  it('goes to one chat with the bot when the page is in a window of its own, never to all of them', () => {
    expect(askWindow([3, 8, 12], () => false, 1)).toBe(3)
  })

  it('goes to the app’s first window when no chat with the bot is open', () => {
    expect(askWindow([], () => false, 1)).toBe(1)
    expect(askWindow([], () => false)).toBeUndefined()
  })
})

describe('whether the bot is using the browser (the working line and the Viewing chip’s orb)', () => {
  // Eric, 2026-11-29: "not the animated orb", of a chip whose bot had opened and read the page. Only a
  // press counted as using the browser, for 2.5 s after it, so the globe stood still through most of a turn.
  const KEY = browserKey(HOST, 'work')
  const TURN = { host: HOST, sessionId: 's1' }
  const line = () => {
    const shown: boolean[] = []
    return { shown, working: new WorkingLine((key, on) => key === KEY && shown.push(on)) }
  }
  afterEach(() => vi.useRealTimers())

  it('is on from a page the bot opens or reads, not only from a press', () => {
    vi.useFakeTimers()
    const { shown, working } = line()
    working.stepped(KEY, TURN)
    expect(shown).toEqual([true])
    working.began(KEY, TURN)
    working.ended(KEY)
    expect(shown[shown.length - 1]).toBe(true)
  })

  it('stays on between the steps of a turn, while the bot decides its next one', () => {
    vi.useFakeTimers()
    const { shown, working } = line()
    working.began(KEY, TURN)
    working.ended(KEY)
    vi.advanceTimersByTime(WORKING_BETWEEN_STEPS_MS - 1)
    working.began(KEY, TURN)
    working.ended(KEY)
    vi.advanceTimersByTime(WORKING_BETWEEN_STEPS_MS - 1)
    expect(shown).not.toContain(false)
    // Left alone for longer than that, the bot has gone on to something else.
    vi.advanceTimersByTime(1)
    expect(shown[shown.length - 1]).toBe(false)
  })

  it('goes off as the turn ends, however it ends', () => {
    for (const type of ['message.complete', 'message.interrupted', 'session.interrupted']) {
      vi.useFakeTimers()
      const { shown, working } = line()
      working.stepped(KEY, TURN)
      // Another chat's turn ending, or the same id on another dashboard, is not this one's.
      working.event(HOST, { type, session_id: 's2' })
      working.event('https://other.example.com', { type, session_id: 's1' })
      working.event(HOST, { type: 'message.delta', session_id: 's1' })
      expect(shown).toEqual([true])
      working.event(HOST, { type, session_id: 's1' })
      expect(shown).toEqual([true, false])
      // Nothing left to fire later.
      vi.advanceTimersByTime(WORKING_BETWEEN_STEPS_MS * 2)
      expect(shown).toEqual([true, false])
    }
  })

  it('lets a step that outlives its turn end in its own time', () => {
    vi.useFakeTimers()
    const { shown, working } = line()
    working.began(KEY, TURN)
    working.event(HOST, { type: 'message.interrupted', session_id: 's1' })
    expect(shown).toEqual([true])
    working.ended(KEY)
    vi.advanceTimersByTime(WORKING_LINGERS_MS)
    expect(shown).toEqual([true, false])
  })

  it('stays on for another chat of the same bot when one chat’s turn ends', () => {
    // Two chats of one bot share its browser: the first to finish must not put out the other's orb.
    vi.useFakeTimers()
    const { shown, working } = line()
    working.began(KEY, TURN)
    working.stepped(KEY, { host: HOST, sessionId: 's2' })
    working.event(HOST, { type: 'message.complete', session_id: 's2' })
    working.ended(KEY)
    // s1's turn is still on: its pause between steps is the long one.
    vi.advanceTimersByTime(WORKING_BETWEEN_STEPS_MS - 1)
    expect(shown).not.toContain(false)
    working.event(HOST, { type: 'message.complete', session_id: 's1' })
    expect(shown[shown.length - 1]).toBe(false)
  })

  it('stays on while one of two steps running together is still going', () => {
    vi.useFakeTimers()
    const { shown, working } = line()
    working.began(KEY, TURN)
    working.began(KEY, TURN)
    working.ended(KEY)
    vi.advanceTimersByTime(WORKING_BETWEEN_STEPS_MS * 2)
    expect(shown).not.toContain(false)
    working.ended(KEY)
    vi.advanceTimersByTime(WORKING_BETWEEN_STEPS_MS)
    expect(shown[shown.length - 1]).toBe(false)
  })

  it('lingers only a moment after a fill the user asked for themselves', () => {
    vi.useFakeTimers()
    const { shown, working } = line()
    working.began(KEY)
    working.ended(KEY)
    vi.advanceTimersByTime(WORKING_LINGERS_MS - 1)
    expect(shown).toEqual([true])
    vi.advanceTimersByTime(1)
    expect(shown).toEqual([true, false])
  })
})

describe('a page the bot opened while its chat was off screen (Eric, 2026-11-30)', () => {
  const HOST = 'https://hermes.example'

  it('waits for the chat to be shown, then is handed over once', () => {
    const later = new LaterOpens()
    later.hold(HOST, 'chat-1', 'https://example.com/found', 'What I found', 1_000)
    later.hold(HOST, 'chat-2', 'https://example.org/other', undefined, 1_000)
    // Another chat, or the same chat on another dashboard, takes nothing.
    expect(later.take(HOST, 'chat-3', 2_000)).toEqual([])
    expect(later.take('https://other.example', 'chat-1', 2_000)).toEqual([])
    expect(later.take(HOST, 'chat-1', 2_000)).toEqual([{ url: 'https://example.com/found', label: 'What I found' }])
    expect(later.take(HOST, 'chat-1', 2_000)).toEqual([])
    expect(later.take(HOST, 'chat-2', 2_000)).toEqual([{ url: 'https://example.org/other' }])
  })

  it('keeps a chat’s newest few, each once, oldest first', () => {
    const later = new LaterOpens()
    for (let page = 1; page <= LATER_OPENS_PER_CHAT + 2; page++) later.hold(HOST, 'chat-1', `https://example.com/${page}`, undefined, page)
    // Opened again, a page moves to the end and isn't kept twice.
    later.hold(HOST, 'chat-1', `https://example.com/${LATER_OPENS_PER_CHAT + 1}`, undefined, 100)
    const urls = later.take(HOST, 'chat-1', 200).map(page => page.url)
    expect(urls).toHaveLength(LATER_OPENS_PER_CHAT)
    expect(urls.at(-1)).toBe(`https://example.com/${LATER_OPENS_PER_CHAT + 1}`)
    expect(new Set(urls).size).toBe(urls.length)
    expect(urls).not.toContain('https://example.com/1')
  })

  it('lets go of a page the bot closed, of one a day old, and of the chats asked for longest ago', () => {
    const later = new LaterOpens()
    later.hold(HOST, 'chat-1', 'https://example.com/a', undefined, 0)
    later.hold(HOST, 'chat-1', 'https://example.com/b', undefined, 0)
    later.drop(HOST, 'chat-1', 'https://example.com/a')
    expect(later.take(HOST, 'chat-1', 1).map(page => page.url)).toEqual(['https://example.com/b'])
    later.hold(HOST, 'chat-1', 'https://example.com/a', undefined, 0)
    later.hold(HOST, 'chat-1', 'https://example.com/b', undefined, 0)
    // A close with no address is every page the bot opened.
    later.drop(HOST, 'chat-1')
    expect(later.take(HOST, 'chat-1', 1)).toEqual([])
    // A part of an address takes the one waiting page that has it, as it takes a tab; words no page has take none.
    later.hold(HOST, 'chat-1', 'https://example.com/r/comments/1y9e1nr/a_title/', undefined, 0)
    later.hold(HOST, 'chat-1', 'https://example.com/b', undefined, 0)
    later.drop(HOST, 'chat-1', '/comments/1y9e1nr/')
    later.drop(HOST, 'chat-1', 'the page about llamas')
    expect(later.take(HOST, 'chat-1', 1).map(page => page.url)).toEqual(['https://example.com/b'])
    later.hold(HOST, 'chat-1', 'https://example.com/old', undefined, 0)
    later.hold(HOST, 'chat-1', 'https://example.com/new', undefined, LATER_OPEN_MS - 10)
    expect(later.take(HOST, 'chat-1', LATER_OPEN_MS).map(page => page.url)).toEqual(['https://example.com/new'])
    for (let chat = 0; chat <= LATER_OPEN_CHATS; chat++) later.hold(HOST, `chat-${chat}`, 'https://example.com/', undefined, 0)
    expect(later.take(HOST, 'chat-0', 1)).toEqual([])
    expect(later.take(HOST, `chat-${LATER_OPEN_CHATS}`, 1)).toHaveLength(1)
  })
})

describe("the tab a bot's open shows in (Eric, 2026-12-14)", () => {
  const tab = (id: string, url: string, byBot = true) => ({ id, url, byBot })

  it('the tab already on the page, whichever is on screen', () => {
    const tabs = [tab('a', 'https://example.com/one'), tab('b', 'https://example.com/two/#top')]
    expect(tabForBotOpen(tabs, 'a', 'https://example.com/two')).toEqual({ id: 'b', same: true })
  })

  it('another page of a site goes in its tab, the one on screen first, www or not', () => {
    const tabs = [tab('a', 'https://www.example.com/one'), tab('b', 'https://example.com/two'), tab('c', 'https://other.org/')]
    expect(tabForBotOpen(tabs, 'a', 'https://example.com/three')).toEqual({ id: 'a', same: false })
    expect(tabForBotOpen(tabs, 'c', 'https://example.com/three')).toEqual({ id: 'b', same: false })
  })

  it("off screen, the newest of the bot's tabs on the site, else the newest of the user's", () => {
    const tabs = [tab('a', 'https://example.com/one'), tab('u', 'https://example.com/mine', false), tab('b', 'https://example.com/two'), tab('u2', 'https://example.com/also-mine', false)]
    expect(tabForBotOpen(tabs, null, 'https://example.com/three')).toEqual({ id: 'b', same: false })
    expect(tabForBotOpen([tab('u', 'https://example.com/mine', false), tab('u2', 'https://example.com/also', false)], null, 'https://example.com/three')).toEqual({ id: 'u2', same: false })
  })

  it('a port that is not the scheme’s own is another site; the scheme’s own is the same one', () => {
    const tabs = [tab('a', 'http://192.168.1.5:3000/'), tab('b', 'https://example.com/')]
    expect(tabForBotOpen(tabs, 'a', 'http://192.168.1.5:8080/')).toBeNull()
    expect(tabForBotOpen(tabs, 'a', 'http://192.168.1.5:3000/admin')).toEqual({ id: 'a', same: false })
    expect(tabForBotOpen(tabs, 'b', 'https://example.com:443/two')).toEqual({ id: 'b', same: false })
  })

  it('leaves a tab the user is marking on its page, for another tab of the site or a new one', () => {
    const marking = { ...tab('a', 'https://example.com/one', false), marking: true }
    const marked = { ...tab('m', 'https://example.com/two', false), marks: [{}] }
    expect(tabForBotOpen([marking, marked], 'a', 'https://example.com/three')).toBeNull()
    expect(tabForBotOpen([marking, tab('b', 'https://example.com/two')], 'a', 'https://example.com/three')).toEqual({ id: 'b', same: false })
    // The page it is already on still shows there: nothing loads.
    expect(tabForBotOpen([marking], 'a', 'https://example.com/one')).toEqual({ id: 'a', same: true })
  })

  it('a site no tab shows, a subdomain and a blank tab get a tab of their own', () => {
    const tabs = [tab('a', 'https://example.com/'), tab('blank', '')]
    expect(tabForBotOpen(tabs, 'a', 'https://other.org/')).toBeNull()
    expect(tabForBotOpen(tabs, 'a', 'https://docs.example.com/')).toBeNull()
  })
})

describe("the tabs a bot's close takes", () => {
  const tabs = [
    { id: 'sub', url: 'https://www.reddit.com/r/hermes/', byBot: false },
    { id: 'post', url: 'https://www.reddit.com/r/hermes/comments/1y9e1nr/a_long_title/', byBot: false },
    { id: 'other', url: 'https://www.reddit.com/r/hermes/comments/1y9f2aa/another_one/', byBot: true },
    { id: 'blank', url: '', byBot: false }
  ]

  it('closes the tab on the address, whatever its last slash and fragment', () => {
    expect(botCloses(tabs, 'https://www.reddit.com/r/hermes')).toEqual({ asked: 'https://www.reddit.com/r/hermes', ids: ['sub'], matched: 1 })
    expect(botCloses(tabs, ' https://www.reddit.com/r/hermes/#top ').ids).toEqual(['sub'])
    expect(sameAddress('https://a.example/x/', 'https://a.example/x#part')).toBe(true)
    expect(sameAddress('', '')).toBe(false)
    // Two tabs on the very address named both close: what closed is the ids, however many the words fit.
    const twice = [...tabs, { id: 'again', url: 'https://www.reddit.com/r/hermes/#new', byBot: true }]
    expect(botCloses(twice, 'https://www.reddit.com/r/hermes/')).toEqual({ asked: 'https://www.reddit.com/r/hermes/', ids: ['sub', 'again'], matched: 2 })
  })

  it('closes the one tab whose address has the words a bot named', () => {
    // Eric's bot, 2026-12-01: four closes of a part of an address closed nothing, and each was answered as done.
    expect(botCloses(tabs, '/comments/1y9e1nr/')).toEqual({ asked: '/comments/1y9e1nr/', ids: ['post'], matched: 1 })
    expect(botCloses(tabs, 'https://www.reddit.com/r/hermes/comments/1y9f2aa').ids).toEqual(['other'])
    // Without the www the address is no tab's, and its words are one tab's.
    expect(botCloses(tabs, 'reddit.com/r/hermes/comments/1y9e1nr').ids).toEqual(['post'])
    expect(botCloses(tabs, 'A_LONG_TITLE').ids).toEqual(['post'])
    // The whole address but for its www, or with http for https: still that tab's.
    expect(botCloses(tabs, 'https://reddit.com/r/hermes/comments/1y9e1nr').ids).toEqual(['post'])
    expect(botCloses(tabs, 'http://www.reddit.com/r/hermes/comments/1y9f2aa/').ids).toEqual(['other'])
  })

  it('closes none when the words are more than one tab’s, or no tab’s', () => {
    expect(botCloses(tabs, '/comments/')).toEqual({ asked: '/comments/', ids: [], matched: 2 })
    expect(botCloses(tabs, 'reddit.com')).toEqual({ asked: 'reddit.com', ids: [], matched: 3 })
    expect(botCloses(tabs, '/comments/zzz/')).toEqual({ asked: '/comments/zzz/', ids: [], matched: 0 })
    // Too few letters to name a tab by.
    expect(botCloses([tabs[1]], 'it').ids).toEqual([])
  })

  it('takes words from the start of one of the address’s own, so another site is never closed for a name inside its name', () => {
    const sites = [{ id: 'not', url: 'https://notexample.com/shop', byBot: true }]
    expect(botCloses(sites, 'example.com')).toEqual({ asked: 'example.com', ids: [], matched: 0 })
    expect(botCloses(sites, 'hop').ids).toEqual([])
    expect(botCloses(sites, 'shop').ids).toEqual(['not'])
    expect(botCloses(sites, 'notexample.co').ids).toEqual(['not'])
    expect(botCloses([...sites, { id: 'sub', url: 'https://docs.example.com/', byBot: true }], 'example.com').ids).toEqual(['sub'])
  })

  it('takes a whole address without its www or with http for https as that tab, though another tab goes on from it', () => {
    const reddit = [
      { id: 'sub', url: 'https://www.reddit.com/r/hermes/', byBot: true },
      { id: 'post', url: 'https://www.reddit.com/r/hermes/comments/1y9e1nr/a_post/', byBot: true }
    ]
    expect(botCloses(reddit, 'reddit.com/r/hermes')).toEqual({ asked: 'reddit.com/r/hermes', ids: ['sub'], matched: 1 })
    expect(botCloses(reddit, 'http://www.reddit.com/r/hermes/').ids).toEqual(['sub'])
    expect(botCloses(reddit, 'https://reddit.com/r/hermes/comments/1y9e1nr/a_post').ids).toEqual(['post'])
    // A part both tabs have still closes neither.
    expect(botCloses(reddit, 'reddit.com/r/herm')).toEqual({ asked: 'reddit.com/r/herm', ids: [], matched: 2 })
  })

  it('closes what the bot opened when nothing is named, and nothing for words that are no address', () => {
    expect(botCloses(tabs, '')).toEqual({ asked: '', ids: ['other'], matched: 1 })
    expect(botCloses(tabs, undefined).ids).toEqual(['other'])
    expect(botCloses(tabs, '   ').ids).toEqual(['other'])
    // Words that are no address used to count as nothing named, and closed every tab the bot had opened.
    expect(botCloses(tabs, 'the reddit thread about llamas').ids).toEqual([])
    expect(botCloses(tabs, '/nowhere/at/all').ids).toEqual([])
  })

  it('names web addresses in what it tells the plugin, the first few', () => {
    expect(closedAddresses(['https://a.example/', '', 'about:blank', 'https://b.example/x y', `https://c.example/${'x'.repeat(3000)}`, 'http://d.example/'])).toEqual(['https://a.example/', 'http://d.example/'])
    expect(closedAddresses(Array.from({ length: 40 }, (_, n) => `https://a.example/${n}`))).toHaveLength(CLOSED_ADDRESSES_MAX)
    expect(openTabs([{ url: 'https://a.example/' }, ...Array.from({ length: 40 }, (_, n) => ({ url: `https://a.example/${n}` })), { url: '' }])).toEqual({
      open: ['https://a.example/', ...Array.from({ length: CLOSED_ADDRESSES_MAX - 1 }, (_, n) => `https://a.example/${n}`)],
      total: 42
    })
    expect(closedBody({ key: 'k', sessionId: 's1', asked: '/comments/1/', closed: [], open: ['https://a.example/'], openTotal: 21, matched: 0 })).toEqual({
      session_id: 's1',
      url: '/comments/1/',
      closed: [],
      open: ['https://a.example/'],
      open_total: 21,
      matched: 0
    })
  })
})
