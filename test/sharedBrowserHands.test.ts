// @vitest-environment happy-dom
import { LONG_MS } from '../src/main/sharedBrowserTraffic'
import { actInPageCore } from '../src/vendor/hermes-preview-act/act-in-page'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { userDid } from '../src/main/sharedBrowserBot'
import {
  ENGINE_EMPTY,
  ENGINE_READS,
  FRAME_HEALTH_SCRIPT,
  FRAME_UNANSWERED,
  FRAME_WAIT_MS,
  IN_FRAMES,
  NOTHING_HERE,
  HOVER_NO_CHANGE,
  INVENTORY_MAX,
  LIST_FULL,
  RELOAD_CHANGED,
  RELOAD_NOT_COMMITTED,
  RELOAD_NOT_PAINTING,
  SETTLE_MAX_MS,
  UNANSWERED,
  UNANSWERED_AFTER_RELOAD,
  bottomGrew,
  HOVER_WAIT_MS,
  NOTHING_TO_PRESS,
  RELOADED,
  SECRET_FIELD,
  SECRET_KIND,
  SETTLE_PROBE,
  TOP_MOVED,
  BOTTOM_MOVED,
  STILL_DRAWING,
  actOnPage,
  actionFrom,
  addUpLooks,
  engineSource,
  landed,
  pressedKey,
  realInput,
  reloaded,
  stopped,
  type HandsInput,
  type HandsPage,
  type HandsResult
} from '../src/main/sharedBrowserHands'
import { watchInPage } from '../src/main/sharedBrowserWatch'

describe('the bot’s action, as Hermes sends it', () => {
  it('takes each tool’s fields', () => {
    expect(actionFrom({ action: 'type', ref: ' inp-email ', text: 'a@b.c', submit: true, session_id: 's' })).toEqual({ action: { kind: 'type', ref: 'inp-email', text: 'a@b.c', submit: true } })
    expect(actionFrom({ action: 'scroll', amount: -300.7, to: 'top' })).toEqual({ action: { kind: 'scroll', amount: -300, to: 'top' } })
    expect(actionFrom({ action: 'elements', max: 40, full: true })).toEqual({ action: { kind: 'elements', max: 40, full: true } })
    expect(actionFrom({ action: 'press', selector: '#q', key: 'Enter', allow_shortcut: true })).toEqual({ action: { kind: 'press', selector: '#q', key: 'Enter', allowShortcut: true } })
    // annotate_preview's verbs, with its label as text; typing nothing is still typing.
    expect(actionFrom({ action: 'pin', ref: 'btn-buy', text: 'cheapest' })).toEqual({ action: { kind: 'pin', ref: 'btn-buy', text: 'cheapest' } })
    expect(actionFrom({ action: 'type', ref: 'inp-q', text: '' })).toEqual({ action: { kind: 'type', ref: 'inp-q', text: '' } })
  })

  it('knows the tab’s own verbs and refuses what it doesn’t know', () => {
    expect(actionFrom({ action: 'Back' })).toEqual({ nav: 'back' })
    expect(actionFrom({ action: 'reload' })).toEqual({ nav: 'reload' })
    expect(actionFrom({ action: 'vault' })).toHaveProperty('error')
    expect(actionFrom({})).toHaveProperty('error')
  })
})

describe('a key the bot presses', () => {
  it('goes by the name the input channel knows it by', () => {
    expect(pressedKey('ArrowDown')).toEqual({ keyCode: 'Down', types: false, printable: false })
    expect(pressedKey('Escape')).toEqual({ keyCode: 'Escape', types: false, printable: false })
    expect(pressedKey('Enter')).toEqual({ keyCode: 'Enter', types: true, printable: false })
    expect(pressedKey('Space')).toEqual({ keyCode: ' ', types: true, printable: false })
    expect(pressedKey('f5')).toEqual({ keyCode: 'F5', types: false, printable: false })
    expect(pressedKey('x')).toEqual({ keyCode: 'x', types: true, printable: true })
    expect(pressedKey('+')).toEqual({ keyCode: '+', types: true, printable: true })
  })

  it('takes Shift with a key, and no other chord', () => {
    expect(pressedKey('Shift+Tab')).toEqual({ keyCode: 'Tab', modifiers: ['shift'], types: false, printable: false })
    expect(pressedKey('Control+a')).toHaveProperty('error')
    expect(pressedKey('Meta+Shift+z')).toHaveProperty('error')
    expect(pressedKey('Hyper')).toHaveProperty('error')
  })
})

describe('what the bot is told', () => {
  it('names what the user did since its last action', () => {
    expect(userDid(new Set(['mouse']))).toContain('the user clicked in this page')
    expect(userDid(new Set(['scroll', 'key', 'mouse']))).toContain('the user clicked, typed and scrolled in this page')
    expect(userDid(new Set())).toBe('')
  })

  it('says why an action stopped', () => {
    expect(stopped('paused').error).toContain('paused you')
    expect(stopped('user', 'Typing stopped after 3 of 9 characters.').error).toMatch(/^Typing stopped after 3 of 9 characters\. The user started using the page/)
    expect(stopped('gone').success).toBe(false)
  })
})

// --- The engine, as it runs in a page ---------------------------------------------

type Rect = { left: number; top: number; width: number; height: number }
const rects = new WeakMap<Element, Rect>()
const at = (el: Element, rect: Rect) => rects.set(el, rect)

/** The engine as the page gets it: built from its source, with the helper it expects in scope. */
function engine(): (doc: Document, holder: Record<string, unknown>, action: Record<string, unknown>) => HandsResult {
  return new Function(`var secretKind = ${SECRET_KIND}; return ${engineSource()};`)() as ReturnType<typeof engine>
}

describe('the engine in a page', () => {
  beforeEach(() => {
    document.body.innerHTML = ''
    // The test page has no layout: every element is given a place, on screen unless a test moves it.
    Element.prototype.getBoundingClientRect = function (this: Element) {
      const rect = rects.get(this) ?? { left: 20, top: 20, width: 120, height: 30 }
      return { ...rect, right: rect.left + rect.width, bottom: rect.top + rect.height, x: rect.left, y: rect.top, toJSON: () => rect } as DOMRect
    }
    ;(document as unknown as { elementFromPoint?: unknown }).elementFromPoint = undefined
    Object.defineProperty(window, 'scrollY', { value: 0, configurable: true })
  })

  it('survives being put into a page as source, and lists what can be used under refs that say what they are', () => {
    document.body.innerHTML = '<button id="go">Sign in</button><input placeholder="Email"><a href="/next">Next page</a>'
    const result = engine()(document, {}, { kind: 'elements' })
    expect(result.success).toBe(true)
    expect(result.elements?.map(element => element.ref)).toEqual(['btn-sign-in', 'inp-email', 'lnk-next-page'])
  })

  it('never reads a password or a card number, and never names a field after one', () => {
    document.body.innerHTML =
      '<input type="password" value="hunter2">' +
      '<input name="card" autocomplete="cc-number">' +
      '<input id="cvv" aria-label="Security code">' +
      '<input name="email" placeholder="Email">'
    const [password, card, code, email] = [...document.querySelectorAll('input')]
    card!.value = '4111111111111111'
    code!.value = '123'
    email!.value = 'eric@example.com'
    const result = engine()(document, {}, { kind: 'elements' })
    const text = JSON.stringify(result)
    expect(text).not.toContain('hunter2')
    expect(text).not.toContain('4111')
    expect(text).not.toContain('"123"')
    expect(result.elements?.map(element => [element.ref, element.value])).toEqual([
      ['inp-password', undefined],
      ['inp-card', undefined],
      ['inp-security-code', undefined],
      ['inp-email', 'eric@example.com']
    ])
    expect(password).toBeTruthy()
  })

  it('lists and finds controls inside a page’s open shadow roots, nested ones too (desktop#1617)', () => {
    document.body.innerHTML = '<a href="/home">Home</a><app-shell></app-shell>'
    const shell = document.querySelector('app-shell')!.attachShadow({ mode: 'open' })
    shell.innerHTML = '<div role="dialog"><button aria-label="OK">OK</button></div><app-card></app-card>'
    const card = shell.querySelector('app-card')!.attachShadow({ mode: 'open' })
    card.innerHTML = '<input placeholder="Trigger name"><input type="password" value="hunter2">'
    const run = engine()
    const holder = {}
    const result = run(document, holder, { kind: 'elements' })
    expect(result.elements?.map(element => element.ref)).toEqual(['lnk-home', 'btn-ok', 'inp-trigger-name', 'inp-password'])
    expect(JSON.stringify(result)).not.toContain('hunter2')
    // A ref inside a component is found again, and the page still counts it as on the page.
    expect(run(document, holder, { kind: 'locate', ref: 'btn-ok' }).success).toBe(true)
    expect(run(document, holder, { kind: 'elements' }).delta?.removed ?? []).toEqual([])
    // Hidden from screen readers above the component's edge is hidden inside it.
    document.querySelector('app-shell')!.setAttribute('aria-hidden', 'true')
    expect(run(document, holder, { kind: 'elements' }).delta?.removed).toEqual(['btn-ok', 'inp-trigger-name', 'inp-password'])
  })

  it('takes a control in a shadow root as visible when what is under its middle is inside it, and buried when it is not', () => {
    document.body.innerHTML = '<app-shell></app-shell><div id="scrim"></div>'
    const shell = document.querySelector('app-shell')!.attachShadow({ mode: 'open' })
    shell.innerHTML = '<button><span>OK</span></button>'
    const label = shell.querySelector('span')!
    let topmost: Element = document.querySelector('app-shell')!
    ;(document as unknown as { elementFromPoint: unknown }).elementFromPoint = () => topmost
    ;(shell as unknown as { elementFromPoint: unknown }).elementFromPoint = () => label
    expect(engine()(document, {}, { kind: 'elements' }).elements?.map(element => element.ref)).toEqual(['btn-ok'])
    // A scrim over the page has the point, not the component.
    topmost = document.getElementById('scrim')!
    expect(engine()(document, {}, { kind: 'elements' }).elements).toEqual([])
  })

  it('says a loaded page with nothing to use has nothing, or that it is in frames, never that it may still be loading (desktop#1617)', () => {
    expect(actInPageCore.toString()).toContain(ENGINE_EMPTY)
    document.body.innerHTML = '<p>Just words</p>'
    expect(engine()(document, {}, { kind: 'elements' }).note).toBe(NOTHING_HERE)
    document.body.innerHTML = '<p>A notice</p><iframe></iframe>'
    at(document.querySelector('iframe')!, { left: 0, top: 0, width: 800, height: 500 })
    expect(engine()(document, {}, { kind: 'elements' }).note).toBe(IN_FRAMES)
    Object.defineProperty(document, 'readyState', { value: 'interactive', configurable: true })
    try {
      expect(engine()(document, {}, { kind: 'elements' }).note).toBe(ENGINE_EMPTY)
    } finally {
      delete (document as unknown as { readyState?: string }).readyState
    }
  })

  it('keeps a ref for what has scrolled out above the window, and drops what is placed off the page', () => {
    document.body.innerHTML = '<a id="top" href="/a">Top link</a><a id="off" href="/b">Screen reader only</a><button>Here</button>'
    const run = engine()
    const holder = {}
    expect(run(document, holder, { kind: 'elements' }).elements?.map(element => element.ref)).toEqual(['lnk-top-link', 'lnk-screen-reader-only', 'btn-here'])
    // The page scrolled 600 down: the top link is above the window, and the hidden one is off the page itself.
    Object.defineProperty(window, 'scrollY', { value: 600, configurable: true })
    at(document.getElementById('top')!, { left: 20, top: -580, width: 120, height: 30 })
    at(document.getElementById('off')!, { left: 20, top: -9999, width: 120, height: 30 })
    const after = run(document, holder, { kind: 'elements' })
    expect(after.delta?.removed).toEqual(['lnk-screen-reader-only'])
    expect(run(document, holder, { kind: 'locate', ref: 'lnk-top-link' }).success).toBe(true)
  })
})

// --- The driver, against a page that answers as one would ----------------------------

interface FakePage extends HandsPage {
  sent: HandsInput[]
  scripts: string[]
}

function fakePage(answers: { locate?: Record<string, unknown>; probe?: Record<string, unknown>; fieldLengths?: number[]; finish?: Record<string, unknown> | null } = {}): FakePage {
  const lengths = [...(answers.fieldLengths ?? [0])]
  const page: FakePage = {
    sent: [],
    scripts: [],
    run: async code => {
      const kind = code.includes('var locate =') ? 'locate' : code.includes('focused: editable') ? 'probe' : code.includes('hasStart') ? 'field' : code.includes("watch('strike')") ? 'finish' : 'other'
      page.scripts.push(kind)
      if (kind === 'locate') return JSON.stringify({ success: true, acted: 'looking at button "Buy"', point: { x: 100, y: 60 }, tag: 'BUTTON', typable: false, secret: '', ...answers.locate })
      if (kind === 'probe') return JSON.stringify({ success: true, focused: true, secret: '', tag: 'INPUT', ...answers.probe })
      if (kind === 'field') return JSON.stringify({ success: true, field: true, len: lengths.length > 1 ? lengths.shift() : lengths[0] })
      if (kind === 'finish') return answers.finish === null ? new Promise(() => undefined) : JSON.stringify({ success: true, delta: { same: 3 }, hit: { tag: 'BUTTON' }, ...answers.finish })
      return JSON.stringify({ success: true, elements: [] })
    },
    send: event => void page.sent.push(event),
    focus: () => undefined,
    loads: () => 0,
    loading: () => false,
    pointer: { x: 0, y: 0, placed: false },
    mac: false,
    who: 'Hermes'
  }
  return page
}

const live = () => new AbortController().signal
const kinds = (page: FakePage) => page.sent.map(event => event.type)

describe('the bot’s hands', () => {
  it('walks the pointer to a target and presses it for real', async () => {
    const page = fakePage()
    const result = await actOnPage(page, { kind: 'click', ref: 'btn-buy' }, live())
    expect(result).toMatchObject({ success: true, acted: 'clicked button "Buy"', delta: { same: 3 } })
    expect(result).not.toHaveProperty('hit')
    expect(kinds(page)).toEqual(['mouseMove', 'mouseMove', 'mouseMove', 'mouseDown', 'mouseUp'])
    expect(page.sent.at(-1)).toMatchObject({ x: 100, y: 60 })
    expect(page.pointer).toEqual({ x: 100, y: 60, placed: true })
  })

  it('says so when the press never reached the page', async () => {
    const result = await actOnPage(fakePage({ finish: { hit: null } }), { kind: 'click', ref: 'btn-buy' }, live())
    expect(result.success).toBe(false)
    expect(result.error).toContain('never reached the page')
  })

  it('types over what a field had, then submits', async () => {
    // Three characters in the field: selected and taken back, then empty.
    const page = fakePage({ locate: { typable: true, tag: 'INPUT' }, fieldLengths: [3, 0] })
    const result = await actOnPage(page, { kind: 'type', ref: 'inp-q', text: 'hi', submit: true }, live())
    expect(result).toMatchObject({ success: true, acted: 'typed into button "Buy" and submitted' })
    const keys = page.sent.filter((event): event is Extract<HandsInput, { keyCode: string }> => 'keyCode' in event)
    expect(keys.map(event => `${event.type}:${event.keyCode}${event.modifiers ? '+' + event.modifiers.join('') : ''}`)).toEqual([
      'keyDown:a+control',
      'keyUp:a+control',
      'keyDown:Backspace',
      'keyUp:Backspace',
      'keyDown:h',
      'char:h',
      'keyUp:h',
      'keyDown:i',
      'char:i',
      'keyUp:i',
      'keyDown:Enter',
      'char:Enter',
      'keyUp:Enter'
    ])
  })

  it('never types into a password or card field, and sends it nothing', async () => {
    const byMarkup = fakePage({ locate: { typable: true, tag: 'INPUT', secret: 'password' } })
    expect(await actOnPage(byMarkup, { kind: 'type', ref: 'inp-password', text: 'hunter2' }, live())).toEqual({ success: false, error: SECRET_FIELD })
    expect(byMarkup.sent).toEqual([])
    // A click that moved the keys into one: nothing is typed.
    const byFocus = fakePage({ locate: { typable: true, tag: 'INPUT' }, probe: { secret: 'card' } })
    expect(await actOnPage(byFocus, { kind: 'type', ref: 'inp-name', text: '4111' }, live())).toEqual({ success: false, error: SECRET_FIELD })
    expect(byFocus.sent.some(event => event.type === 'char')).toBe(false)
    // A character pressed on one is typing too; a key that types nothing isn't.
    const pressed = fakePage({ locate: { tag: 'INPUT', secret: 'password' } })
    expect((await actOnPage(pressed, { kind: 'press', ref: 'inp-password', key: 'x' }, live())).error).toBe(SECRET_FIELD)
    expect((await actOnPage(fakePage({ locate: { tag: 'INPUT', secret: 'password' } }), { kind: 'press', ref: 'inp-password', key: 'Tab' }, live())).success).toBe(true)
  })

  it('stops typing the moment the user takes over, and says how far it got', async () => {
    const stop = new AbortController()
    const page = fakePage({ locate: { typable: true, tag: 'INPUT' } })
    const send = page.send
    page.send = event => {
      send(event)
      if (event.type === 'char' && page.sent.filter(sent => sent.type === 'char').length === 4) stop.abort('user')
    }
    const result = await actOnPage(page, { kind: 'type', ref: 'inp-q', text: 'a long sentence' }, stop.signal)
    expect(result.success).toBe(false)
    expect(result.error).toMatch(/^Typing stopped after 4 of 15 characters\. The user started using the page/)
    expect(page.scripts).not.toContain('finish')
  })

  it('does nothing once paused or stopped', async () => {
    const stop = new AbortController()
    stop.abort('paused')
    const page = fakePage()
    expect((await actOnPage(page, { kind: 'click', ref: 'btn-buy' }, stop.signal)).error).toContain('paused you')
    expect(page.scripts).toEqual([])
  })

  it('doesn’t press a printable key on the page itself, or type where text doesn’t go', async () => {
    const onBody = fakePage({ locate: { tag: 'BODY' } })
    expect((await actOnPage(onBody, { kind: 'press', selector: 'body', key: 'k' }, live())).error).toContain('page shortcut')
    expect(onBody.sent).toEqual([])
    const allowed = fakePage({ locate: { tag: 'BODY' } })
    expect((await actOnPage(allowed, { kind: 'press', selector: 'body', key: 'k', allowShortcut: true }, live())).success).toBe(true)
    expect((await actOnPage(fakePage(), { kind: 'type', ref: 'btn-buy', text: 'x' }, live())).error).toContain('not a text field')
  })

  // --- A scroll: Eric's bot, 2026-11-29, could not tell one from none ("no scroll-position readback anywhere") ---

  /** A page that answers the look before a scroll and the look after it. */
  function scrollPage(before: Record<string, unknown>, after: Record<string, unknown>): FakePage {
    const page = fakePage()
    page.run = async code => {
      const anchor = code.includes('scrollHeight - track')
      page.scripts.push(anchor ? 'anchor' : 'finish')
      return anchor
        ? JSON.stringify({ success: true, page: 500, span: 2000, pageTop: 0, part: '', partTop: 0, partSpan: 0, point: { x: 200, y: 150 }, ...before })
        : JSON.stringify({ success: true, delta: { same: 1 }, view: { scrollY: 240, pageHeight: 2600, height: 600, width: 800, atTop: false, atBottom: false, inView: ['lnk-a'] }, ...after })
    }
    return page
  }
  const wheeled = (page: FakePage) => page.sent.filter((event): event is Extract<HandsInput, { type: 'mouseWheel' }> => event.type === 'mouseWheel')

  it('turns the wheel for a plain scroll, and says how far the page went and where it is now', async () => {
    const page = scrollPage({}, { scrolled: { by: 240, of: 'the page', how: 'wheel' }, ends: { top: false, bottom: false } })
    const result = await actOnPage(page, { kind: 'scroll', amount: 240 }, live())
    expect(result).toMatchObject({ success: true, acted: 'scrolled the page 240 px down', scrolled: { by: 240, of: 'the page', how: 'wheel' } })
    expect(result.view).toMatchObject({ scrollY: 240, inView: ['lnk-a'], pointer: { x: 200, y: 150 } })
    expect(result).not.toHaveProperty('ends')
    expect(result).not.toHaveProperty('note')
    // Down the page is a negative delta on the input channel.
    expect(wheeled(page).reduce((sum, event) => sum + event.deltaY, 0)).toBe(-240)
    expect(wheeled(page).every(event => event.x === 200 && event.y === 150)).toBe(true)
    expect(page.scripts).toEqual(['anchor', 'finish'])
  })

  it('scrolls up for a negative amount, and a screenful with none', async () => {
    const up = scrollPage({ pageTop: 900 }, { scrolled: { by: -300, of: 'the page', how: 'wheel' }, ends: { top: false, bottom: false } })
    expect((await actOnPage(up, { kind: 'scroll', amount: -300 }, live())).acted).toBe('scrolled the page 300 px up')
    expect(wheeled(up).reduce((sum, event) => sum + event.deltaY, 0)).toBe(300)
    const screenful = scrollPage({}, { scrolled: { by: 500, of: 'the page', how: 'wheel' }, ends: { top: false, bottom: false } })
    await actOnPage(screenful, { kind: 'scroll' }, live())
    expect(wheeled(screenful).reduce((sum, event) => sum + event.deltaY, 0)).toBe(-500)
  })

  it('says so when the page is already at the end, or stopped short at it', async () => {
    const atEnd = await actOnPage(scrollPage({}, { scrolled: { by: 0, of: 'the page', how: 'wheel' }, ends: { top: false, bottom: true } }), { kind: 'scroll', amount: 400 }, live())
    expect(atEnd).toMatchObject({ success: true, acted: 'did not scroll', note: 'The page is already at the bottom: there is nothing further down.' })
    const atTop = await actOnPage(scrollPage({}, { scrolled: { by: 0, of: 'the page', how: 'wheel' }, ends: { top: true, bottom: false } }), { kind: 'scroll', amount: -400 }, live())
    expect(atTop.note).toBe('The page is already at the top: there is nothing further up.')
    const short = await actOnPage(scrollPage({}, { scrolled: { by: 130, of: 'the page', how: 'wheel' }, ends: { top: false, bottom: true } }), { kind: 'scroll', amount: 400 }, live())
    expect(short).toMatchObject({ success: true, acted: 'scrolled the page 130 px down', note: 'It reached the bottom after 130 px.' })
  })

  it('never reports a scroll that moved nothing as one that did', async () => {
    const stuck = await actOnPage(scrollPage({}, { scrolled: { by: 0, of: 'the page', how: 'script' }, ends: { top: false, bottom: false } }), { kind: 'scroll', amount: 400 }, live())
    expect(stuck.success).toBe(false)
    expect(stuck.error).toContain('Nothing scrolled')
    expect(stuck.error).toContain('to: "bottom"')
    // A page that takes the wheel for itself is scrolled by script, and the answer says which it was.
    const eaten = await actOnPage(scrollPage({}, { scrolled: { by: 400, of: 'the page', how: 'script' }, ends: { top: false, bottom: false } }), { kind: 'scroll', amount: 400 }, live())
    expect(eaten).toMatchObject({ success: true, acted: 'scrolled the page 400 px down', note: 'The wheel moved nothing here, so it was scrolled by script instead.' })
    expect((await actOnPage(scrollPage({}, {}), { kind: 'scroll', amount: 0 }, live())).error).toContain('scrolls nowhere')
  })

  it('wheels over the part of an app that scrolls when the page itself doesn’t', async () => {
    const page = scrollPage({ span: 0, part: 'div "Messages"', partSpan: 4000, point: { x: 400, y: 320 } }, { scrolled: { by: 300, of: 'div "Messages"', how: 'wheel' }, ends: { top: false, bottom: false } })
    page.pointer = { x: 30, y: 60, placed: true }
    const result = await actOnPage(page, { kind: 'scroll', amount: 300 }, live())
    expect(result.acted).toBe('scrolled div "Messages" 300 px down')
    expect(wheeled(page).every(event => event.x === 400 && event.y === 320)).toBe(true)
    // Nothing anywhere to scroll: no wheel at all.
    const fits = scrollPage({ span: 0 }, {})
    expect(await actOnPage(fits, { kind: 'scroll' }, live())).toMatchObject({ success: true, acted: 'did not scroll' })
    expect(fits.sent).toEqual([])
  })

  it('says where the page is in a scroll that went nowhere too', async () => {
    const view = { scrollY: 0, pageHeight: 600, height: 600, width: 800, atTop: true, atBottom: true }
    expect(await actOnPage(scrollPage({ span: 0, view }, {}), { kind: 'scroll' }, live())).toMatchObject({ acted: 'did not scroll', view })
    expect(await actOnPage(scrollPage({ view }, {}), { kind: 'scroll', amount: 0 }, live())).toMatchObject({ success: false, view })
  })

  it('wheels over a frame in a page that fits, and says its scroll can’t be measured', async () => {
    const page = scrollPage({ span: 0, frame: true }, { scrolled: { by: 0, of: 'the page', how: 'frame' }, ends: { top: true, bottom: true } })
    const result = await actOnPage(page, { kind: 'scroll', amount: 300 }, live())
    expect(result).toMatchObject({ success: true, acted: 'wheeled over a frame in the page' })
    expect(result.note).toContain('Whether that scrolled, and how far, can’t be measured from here')
    expect(wheeled(page).reduce((sum, event) => sum + event.deltaY, 0)).toBe(-300)
  })

  it('stops the wheel when the user takes the page mid-scroll', async () => {
    const page = scrollPage({}, { scrolled: { by: 400, of: 'the page', how: 'wheel' }, ends: { top: false, bottom: false } })
    const stop = new AbortController()
    const send = page.send
    page.send = event => {
      send(event)
      if (wheeled(page).length === 2) stop.abort('user')
    }
    const result = await actOnPage(page, { kind: 'scroll', amount: 400 }, stop.signal)
    expect(result.success).toBe(false)
    expect(result.error).toContain('The user started using the page')
    expect(wheeled(page)).toHaveLength(2)
    // The page isn't read for an answer the bot no longer gets.
    expect(page.scripts).toEqual(['anchor'])
  })

  // --- A hover: "reports success, no observable effect" -------------------------------------------------

  it('says whether the page has the pointer over the target, and what is under it', async () => {
    const opened = fakePage({ finish: { hit: null, delta: { same: 3, added: [{ label: 'Sign out', ref: 'lnk-sign-out', role: 'a' }] }, hovering: true, under: 'button "Buy"', view: { scrollY: 0, pageHeight: 900, height: 600, width: 800, atTop: true, atBottom: false } } })
    const result = await actOnPage(opened, { kind: 'hover', ref: 'btn-buy' }, live())
    expect(result).toMatchObject({ success: true, acted: 'hovered over button "Buy"', hovering: true, under: 'button "Buy"', view: { pointer: { x: 100, y: 60 } } })
    expect(result).not.toHaveProperty('note')
    expect(kinds(opened)).toEqual(['mouseMove', 'mouseMove', 'mouseMove'])
    // Hovered, and nothing came of it: the bot hears that the control may open on a click.
    const quiet = await actOnPage(fakePage({ finish: { hit: null, hovering: true, under: 'button "Buy"' } }), { kind: 'hover', ref: 'btn-buy' }, live())
    expect(quiet).toMatchObject({ success: true, note: HOVER_NO_CHANGE })
    // A page that changed before it could be read again says so, and nothing about a hover it didn't see.
    const unread = await actOnPage(fakePage({ finish: { delta: undefined, hit: undefined, note: 'The page changed before it could be re-read: gone' } }), { kind: 'hover', ref: 'btn-buy' }, live())
    expect(unread).toMatchObject({ success: true, note: 'The page changed before it could be re-read: gone' })
  })

  it('nudges a pointer the page doesn’t see over the target, and fails a hover that never took', async () => {
    const page = fakePage({ finish: { hit: null, hovering: false, under: 'div "Cookie banner"' } })
    const result = await actOnPage(page, { kind: 'hover', ref: 'btn-buy' }, live())
    expect(result.success).toBe(false)
    expect(result.error).toContain('doesn’t have it hovered')
    expect(result.error).toContain('div "Cookie banner" is under the pointer there instead')
    // The walk, then one step off the target and back onto it.
    expect(kinds(page)).toEqual(['mouseMove', 'mouseMove', 'mouseMove', 'mouseMove', 'mouseMove'])
    expect(page.sent.slice(-2)).toEqual([{ type: 'mouseMove', x: 101, y: 61 }, { type: 'mouseMove', x: 100, y: 60 }])
    expect(page.scripts.filter(kind => kind === 'finish')).toHaveLength(2)
  })

  // --- A key for the page itself -----------------------------------------------------------------------

  it('presses a key for the page itself without walking the pointer anywhere', async () => {
    const page = fakePage({ locate: { acted: 'looking at the page', tag: 'BODY', point: undefined } })
    page.pointer = { x: 31, y: 60, placed: true }
    const result = await actOnPage(page, { kind: 'press', selector: 'body', key: 'PageDown' }, live())
    expect(result).toMatchObject({ success: true, acted: 'pressed PageDown on the page' })
    expect(kinds(page)).toEqual(['keyDown', 'keyUp'])
    expect(page.pointer).toEqual({ x: 31, y: 60, placed: true })
    // A key aimed at a field still walks to it.
    const field = fakePage({ locate: { tag: 'INPUT' } })
    await actOnPage(field, { kind: 'press', ref: 'inp-q', key: 'Escape' }, live())
    expect(kinds(field).slice(0, 3)).toEqual(['mouseMove', 'mouseMove', 'mouseMove'])
    // No key named is Enter, and the answer names it.
    expect((await actOnPage(fakePage({ locate: { tag: 'INPUT' } }), { kind: 'press', ref: 'inp-q' }, live())).acted).toBe('pressed Enter on button "Buy"')
  })

  it('says how to allow a printable key on the page, in a field every Hermes carries too', async () => {
    const refused = await actOnPage(fakePage({ locate: { acted: 'looking at the page', tag: 'BODY' } }), { kind: 'press', selector: 'body', key: 'j' }, live())
    expect(refused.success).toBe(false)
    for (const words of ['printable key “j”', 'allow_shortcut: true', 'text: "allow_shortcut"', 'PageDown']) expect(refused.error).toContain(words)
    // Hermes' inline dispatch drops allow_shortcut on some versions: text carries the same say.
    expect(actionFrom({ action: 'press', selector: 'body', key: 'j', text: 'allow_shortcut' })).toMatchObject({ action: { allowShortcut: true } })
    expect(actionFrom({ action: 'type', ref: 'inp-q', text: 'allow_shortcut' })).not.toMatchObject({ action: { allowShortcut: true } })
  })
})

describe('a page that has loaded and is still filling in', () => {
  afterEach(() => vi.useRealTimers())

  // Eric's bot, 2026-11-30: reload "returned the app shell only", no posts, and a read a second later had the timeline.
  /** An app's page: its shell is in at once, and `fills` probes later its content is; `fetching` says what it has out at each probe. */
  function appPage(fills: number, options: { fetching?: (probe: number) => number; spinner?: (probe: number) => boolean } = {}): FakePage & { probes: number } {
    const page = fakePage() as FakePage & { probes: number }
    page.probes = 0
    const filled = () => page.probes > fills
    page.busy = () => options.fetching?.(page.probes) ?? 0
    page.run = async code => {
      if (code.includes(SETTLE_PROBE)) {
        page.probes += 1
        return JSON.stringify({ success: true, shape: filled() ? '900:5200' : `${60 + page.probes}:800`, busy: options.spinner?.(page.probes) === true })
      }
      page.scripts.push('read')
      const elements = filled() ? [{ label: 'Post 1', ref: 'lnk-post-1', role: 'link' }, { label: 'Home', ref: 'lnk-home', role: 'link' }] : [{ label: 'Home', ref: 'lnk-home', role: 'link' }]
      return JSON.stringify({ success: true, elements, title: 'Feed' })
    }
    return page
  }

  it('waits for the page to stop changing before the one look the bot gets', async () => {
    vi.useFakeTimers()
    const page = appPage(4)
    const answer = landed(page, 'reloaded the page', RELOADED)
    await vi.advanceTimersByTimeAsync(3000)
    const result = await answer
    expect(result).toMatchObject({ success: true, note: RELOADED })
    expect(result.elements?.map(e => e.ref)).toEqual(['lnk-post-1', 'lnk-home'])
    // One look, so its inventory is whole: looks in between would have left the bot a delta of a page it never saw.
    expect(page.scripts).toEqual(['read'])
  })

  it('waits while the page has a fetch out or a spinner up, though nothing in it moves', async () => {
    vi.useFakeTimers()
    // Its shell stands still for five probes while the timeline is fetched, then it fills.
    const still = (page: FakePage & { probes: number }) => {
      const run = page.run
      page.run = async code => (code.includes(SETTLE_PROBE) && page.probes < 5 ? (page.probes++, JSON.stringify({ success: true, shape: '60:800', busy: false })) : run(code))
      return page
    }
    const fetching = still(appPage(5, { fetching: probe => (probe < 5 ? 1 : 0) }))
    const first = landed(fetching, 'reloaded the page', RELOADED)
    await vi.advanceTimersByTimeAsync(3000)
    expect((await first).elements?.map(e => e.ref)).toContain('lnk-post-1')

    const spinning = appPage(5, { spinner: probe => probe < 5 })
    const run = spinning.run
    spinning.run = async code => (code.includes(SETTLE_PROBE) && spinning.probes < 5 ? (spinning.probes++, JSON.stringify({ success: true, shape: '60:800', busy: true })) : run(code))
    const second = landed(spinning, 'went back')
    await vi.advanceTimersByTimeAsync(3000)
    expect((await second).elements?.map(e => e.ref)).toContain('lnk-post-1')
  })

  it('looks anyway once the wait is up: a page that never rests is still answered', async () => {
    vi.useFakeTimers()
    const page = appPage(Infinity, { fetching: () => 2 })
    const answer = landed(page, 'reloaded the page', RELOADED)
    await vi.advanceTimersByTimeAsync(2400)
    expect(page.scripts).toEqual([])
    await vi.advanceTimersByTimeAsync(600)
    expect(await answer).toMatchObject({ success: true, elements: [{ ref: 'lnk-home' }] })
    expect(page.scripts).toEqual(['read'])
  })

  it('takes a page at rest after three looks, and one that went somewhere at once', async () => {
    vi.useFakeTimers()
    const page = appPage(0)
    const answer = landed(page, 'went forward')
    await vi.advanceTimersByTimeAsync(1000)
    await answer
    // The first look has nothing to compare with; two more the same and it is at rest.
    expect(page.probes).toBe(3)
    const gone = fakePage()
    gone.run = async code => (code.includes(SETTLE_PROBE) ? new Promise(() => undefined) : JSON.stringify({ success: true, elements: [{ label: 'Home', ref: 'lnk-home', role: 'link' }] }))
    let loads = 0
    gone.loads = () => loads
    const left = landed(gone, 'clicked link "Home"')
    await vi.advanceTimersByTimeAsync(400)
    loads = 1
    await vi.advanceTimersByTimeAsync(400)
    expect(await left).toMatchObject({ success: true, elements: [{ ref: 'lnk-home' }] })
  })
})

describe('a hover that shows nothing at first', () => {
  // Eric's bot, 2026-11-30: a profile card "never rendered". The pointer was on it and the page had it
  // hovered; the answer came back at 650 ms, and the card takes a second and a fetch to show.
  it('is watched for two seconds, where a click is looked at once', async () => {
    const page = fakePage()
    const codes: string[] = []
    const run = page.run
    page.run = async code => (codes.push(code), run(code))
    await actOnPage(page, { kind: 'hover', ref: 'btn-buy' }, live())
    await actOnPage(page, { kind: 'click', ref: 'btn-buy' }, live())
    const [hover, click] = codes.filter(code => code.includes("watch('strike')"))
    expect(hover).toContain(`Date.now() - began < ${HOVER_WAIT_MS}`)
    expect(click).toContain('Date.now() - began < 0')
    expect(HOVER_NO_CHANGE).toContain(`in the ${HOVER_WAIT_MS / 1000} seconds it was watched`)
  })

  it('adds its looks up, so the answer is everything since the bot’s last look', () => {
    const before = { changed: [{ ref: 'btn-like', label: 'Like 12' }, { ref: 'inp-q', value: 'a' }], removed: ['lnk-old'], rebound: ['lnk-a', 'lnk-b'], same: 40 }
    const now = { added: [{ ref: 'btn-follow', role: 'button', label: 'Follow heron' }], changed: [{ ref: 'btn-like', label: 'Like 13' }, { ref: 'btn-more', disabled: true }], removed: ['lnk-b', 'inp-q'], rebound: ['lnk-a', 'lnk-c'], same: 38 }
    const sum = addUpLooks(before, now)
    expect(sum).toEqual({
      added: [{ ref: 'btn-follow', role: 'button', label: 'Follow heron' }],
      // The later word on a thing stands; one that has since gone isn't a change.
      changed: [{ ref: 'btn-like', label: 'Like 13' }, { ref: 'btn-more', disabled: true }],
      removed: ['lnk-old', 'lnk-b', 'inp-q'],
      rebound: ['lnk-a', 'lnk-c'],
      same: 38
    })
    // A thing that went in one look and is back in the next is added, not both gone and come.
    expect(addUpLooks({ removed: ['tip-1', 'lnk-old'] }, { added: [{ ref: 'tip-1', role: 'tooltip', label: 'Saved' }] })).toEqual({
      added: [{ ref: 'tip-1', role: 'tooltip', label: 'Saved' }],
      removed: ['lnk-old']
    })
    // A change in two parts keeps both.
    expect(addUpLooks({ changed: [{ ref: 'inp-q', value: 'a' }] }, { changed: [{ ref: 'inp-q', disabled: true }] }).changed).toEqual([{ ref: 'inp-q', value: 'a', disabled: true }])
    // Nothing either time is nothing, with the count as it is now.
    expect(addUpLooks({ same: 3 }, { same: 3 })).toEqual({ same: 3 })
    // It goes into the page as source.
    const fromSource = new Function(`return (${addUpLooks.toString()})`)() as typeof addUpLooks
    expect(fromSource(before, now)).toEqual(sum)
  })
})

describe('the pointer’s events, as a real mouse sends them', () => {
  it('says where on the screen each is, and how far a move came', () => {
    const origin = { x: 900, y: 140 }
    expect(realInput({ type: 'mouseMove', x: 100, y: 60 }, 1, origin, null)).toEqual({ type: 'mouseMove', x: 100, y: 60, globalX: 1000, globalY: 200 })
    expect(realInput({ type: 'mouseMove', x: 100, y: 60 }, 1, origin, { x: 90, y: 64 })).toEqual({ type: 'mouseMove', x: 100, y: 60, globalX: 1000, globalY: 200, movementX: 10, movementY: -4 })
    // A zoomed page's pixels aren't the window's.
    expect(realInput({ type: 'mouseDown', x: 31, y: 60, button: 'left', clickCount: 1 }, 1.5, origin, { x: 0, y: 0 })).toEqual({ type: 'mouseDown', x: 47, y: 90, button: 'left', clickCount: 1, globalX: 947, globalY: 230 })
    expect(realInput({ type: 'mouseWheel', x: 10, y: 10, deltaX: 0, deltaY: -120 }, 1, null, null)).toEqual({ type: 'mouseWheel', x: 10, y: 10, deltaX: 0, deltaY: -120 })
    // A key is nowhere.
    const key = { type: 'keyDown' as const, keyCode: 'Enter' }
    expect(realInput(key, 2, origin, null)).toBe(key)
  })
})

/** The settle probe's answer for a page with nothing coming in. */
const AT_REST = JSON.stringify({ success: true, shape: '40:600', busy: false })

describe('a page that has loaded and not drawn yet', () => {
  afterEach(() => vi.useRealTimers())

  /** A page whose reads find nothing until `drawn` reads have been made. */
  function slowPage(drawn: number): FakePage {
    const page = fakePage()
    let reads = 0
    page.run = async code => {
      if (code.includes(SETTLE_PROBE)) return AT_REST
      reads += 1
      page.scripts.push('read')
      return reads > drawn
        ? JSON.stringify({ success: true, elements: [{ label: 'Go on', ref: 'btn-go-on', role: 'button' }], title: 'Slow App', view: { scrollY: 0, pageHeight: 600, height: 600, width: 800, atTop: true, atBottom: true } })
        : JSON.stringify({ success: true, elements: [], title: '', note: 'No interactive elements found — the page may still be loading.' })
    }
    return page
  }

  it('is read again until something is on it, so a reload doesn’t answer with a blank page', async () => {
    // Eric's bot, 2026-11-29: reload answered {"elements": [], "title": ""} and a read a moment later had the page.
    vi.useFakeTimers()
    const page = slowPage(2)
    const answer = landed(page, 'reloaded the page', RELOADED)
    await vi.advanceTimersByTimeAsync(2000)
    expect(await answer).toMatchObject({ success: true, acted: 'reloaded the page', title: 'Slow App', note: RELOADED, elements: [{ ref: 'btn-go-on' }] })
    expect(page.scripts).toHaveLength(3)
  })

  it('takes a page of words with nothing to press as drawn, after a moment for controls to come', async () => {
    // An article, a "thank you" page: no elements on any read, and it is not still drawing.
    vi.useFakeTimers()
    const page = fakePage()
    page.run = async code => {
      if (code.includes(SETTLE_PROBE)) return AT_REST
      page.scripts.push('read')
      return JSON.stringify({ success: true, elements: [], title: 'Thank you', drawn: true, note: 'No interactive elements found — the page may still be loading.' })
    }
    const answer = landed(page, 'clicked button "Pay"')
    await vi.advanceTimersByTimeAsync(1500)
    const result = await answer
    expect(result).toMatchObject({ success: true, acted: 'clicked button "Pay"', title: 'Thank you' })
    // It may be the whole page, or its controls may be late: the answer says which it saw and what to do.
    expect(result.note).toBe(`That opened another page: this is what is on it. ${NOTHING_TO_PRESS}`)
    expect(result).not.toHaveProperty('drawn')
    expect(page.scripts.length).toBeLessThan(5)
  })

  it('says a landed page whose controls are all in frames is that, once waited for, not to look again (desktop#1617 review)', async () => {
    vi.useFakeTimers()
    const page = fakePage()
    page.run = async code => {
      if (code.includes(SETTLE_PROBE)) return AT_REST
      page.scripts.push('read')
      return JSON.stringify({ success: true, elements: [], title: 'Triggers', drawn: true, note: IN_FRAMES })
    }
    const answer = landed(page, 'clicked link "Triggers"')
    await vi.advanceTimersByTimeAsync(1500)
    expect((await answer).note).toBe(`That opened another page: this is what is on it. ${IN_FRAMES}`)
    // Not drawn by its own words (the frame has them): still given the wait, then told the same.
    const framed = fakePage()
    framed.run = async code => (code.includes(SETTLE_PROBE) ? AT_REST : JSON.stringify({ success: true, elements: [], title: '', drawn: false, note: IN_FRAMES }))
    const late = landed(framed, 'went back')
    await vi.advanceTimersByTimeAsync(6000)
    expect((await late).note).toBe(IN_FRAMES)
    // A loaded page with nothing to use and no frames says that too, once waited for.
    const bare = fakePage()
    bare.run = async code => (code.includes(SETTLE_PROBE) ? AT_REST : JSON.stringify({ success: true, elements: [], title: 'Notice', drawn: true, note: NOTHING_HERE }))
    const plain = landed(bare, 'went back')
    await vi.advanceTimersByTimeAsync(1500)
    expect((await plain).note).toBe(`That opened another page: this is what is on it. ${NOTHING_HERE}`)
  })

  it('says it is still drawing when nothing came in time', async () => {
    vi.useFakeTimers()
    const answer = landed(slowPage(Infinity), 'went back')
    await vi.advanceTimersByTimeAsync(6000)
    expect(await answer).toMatchObject({ success: true, acted: 'went back', note: STILL_DRAWING })
  })
})

// --- The scripts themselves, run in a page: a slip in one is a page that never answers -----------------

describe('what a page is asked, run for real', () => {
  const rects = new WeakMap<Element, { left: number; top: number; width: number; height: number }>()

  /** A page that runs what it is sent, as the tab does. */
  function realPage(): FakePage {
    const page = fakePage()
    page.run = async code => {
      page.scripts.push('run')
      return (0, eval)(code) as unknown
    }
    return page
  }

  beforeEach(() => {
    document.body.innerHTML = ''
    for (const key of ['__conduitActHolder', '__conduitScrolls', '__conduitHit']) delete (window as unknown as Record<string, unknown>)[key]
    Element.prototype.getBoundingClientRect = function (this: Element) {
      const rect = rects.get(this) ?? { left: 20, top: 20, width: 120, height: 30 }
      return { ...rect, right: rect.left + rect.width, bottom: rect.top + rect.height, x: rect.left, y: rect.top, toJSON: () => rect } as DOMRect
    }
    ;(document as unknown as { elementFromPoint: unknown }).elementFromPoint = () => document.body
    Object.defineProperty(window, 'innerHeight', { value: 600, configurable: true })
    Object.defineProperty(window, 'innerWidth', { value: 800, configurable: true })
  })

  it('answers a look with where the page is and which refs are on screen', async () => {
    document.body.innerHTML = '<button>Sign in</button><a id="far" href="/x">Far below</a>'
    rects.set(document.getElementById('far')!, { left: 20, top: 2400, width: 120, height: 30 })
    const result = await actOnPage(realPage(), { kind: 'elements' }, live())
    expect(result.success).toBe(true)
    expect(result.elements?.map(element => element.ref)).toEqual(['btn-sign-in', 'lnk-far-below'])
    expect(result.view).toMatchObject({ scrollY: 0, height: 600, width: 800, atTop: true, inView: ['btn-sign-in'] })
  })

  it('tells the bot what a strobe lit, since nothing it reads changes', async () => {
    document.body.innerHTML = '<button>Sign in</button><button>Sign up</button>'
    const result = await actOnPage(realPage(), { kind: 'strobe' }, live())
    expect(result).toMatchObject({ success: true, acted: 'strobed the field' })
    expect(result.note).toContain('over the 2 controls on screen')
    expect(result.note).toContain('don’t repeat it')
    expect(result.view?.inView).toEqual(['btn-sign-in', 'btn-sign-up'])
  })

  it('gives a key for the page itself to the page, taking the keys from a field that had them', async () => {
    document.body.innerHTML = '<input id="q" placeholder="Search">'
    const field = document.getElementById('q') as HTMLInputElement
    field.focus()
    expect(document.activeElement).toBe(field)
    const page = realPage()
    const result = await actOnPage(page, { kind: 'press', selector: 'body', key: 'PageDown' }, live())
    expect(result).toMatchObject({ success: true, acted: 'pressed PageDown on the page' })
    expect(document.activeElement).toBe(document.body)
    expect(kinds(page)).toEqual(['keyDown', 'keyUp'])
    expect(result.view).toMatchObject({ scrollY: 0 })
  })

  it('leaves the keys with a field when a printable key for the page is refused', async () => {
    document.body.innerHTML = '<input id="q" placeholder="Search">'
    const field = document.getElementById('q') as HTMLInputElement
    field.focus()
    const page = realPage()
    const result = await actOnPage(page, { kind: 'press', selector: 'body', key: 'j' }, live())
    expect(result.success).toBe(false)
    expect(result.error).toContain('printable key “j”')
    expect(document.activeElement).toBe(field)
    expect(page.sent).toEqual([])
    // Allowed, it goes to the page, and the field gives the keys up.
    expect(await actOnPage(page, { kind: 'press', selector: 'body', key: 'j', allowShortcut: true }, live())).toMatchObject({ success: true })
    expect(document.activeElement).toBe(document.body)
  })

  it('says a page that is still loading its parts is not drawn, whatever words it shows', async () => {
    // A "Loading…" or a logo comes before the page: only a page that has finished loading is taken at its word.
    vi.useFakeTimers()
    try {
      document.body.innerHTML = '<p>Loading…</p>'
      Object.defineProperty(document, 'readyState', { value: 'interactive', configurable: true })
      const loading = landed(realPage(), 'reloaded the page', RELOADED)
      await vi.advanceTimersByTimeAsync(6000)
      expect(await loading).toMatchObject({ success: true, note: STILL_DRAWING })
      Object.defineProperty(document, 'readyState', { value: 'complete', configurable: true })
      const done = landed(realPage(), 'reloaded the page', RELOADED)
      await vi.advanceTimersByTimeAsync(1500)
      // The engine's look says a loaded page has nothing to use, and that stands after the wait (desktop#1617).
      expect(await done).toMatchObject({ success: true, note: `${RELOADED} ${NOTHING_HERE}` })
    } finally {
      vi.useRealTimers()
      delete (document as unknown as Record<string, unknown>).readyState
    }
  })

  /** A page of the height given whose scrolling is the test's: `moved` is called after each jump lands. */
  function scrollingPage(tall: number, moved: (top: number, set: (top: number) => void, grow: (by: number) => void) => void): { top: () => number; undo: () => void } {
    const root = document.documentElement
    let height = tall
    let top = 0
    const room = () => Math.max(0, height - 600)
    const set = (to: number): void => {
      top = Math.min(room(), Math.max(0, to))
    }
    const land = (to: number): void => {
      set(to)
      moved(top, set, by => {
        height += by
      })
    }
    Object.defineProperty(root, 'scrollTop', { get: () => top, set: land, configurable: true })
    Object.defineProperty(root, 'scrollHeight', { get: () => height, configurable: true })
    Object.defineProperty(root, 'clientHeight', { get: () => 600, configurable: true })
    Object.defineProperty(document, 'scrollingElement', { get: () => root, configurable: true })
    const scrollTo = root.scrollTo
    const scrollBy = window.scrollBy
    root.scrollTo = ((to: { top?: number }) => land(to.top ?? 0)) as typeof root.scrollTo
    window.scrollBy = ((by: { top?: number }) => land(top + (by.top ?? 0))) as typeof window.scrollBy
    return {
      top: () => top,
      undo: () => {
        for (const name of ['scrollTop', 'scrollHeight', 'clientHeight']) delete (root as unknown as Record<string, unknown>)[name]
        delete (document as unknown as Record<string, unknown>).scrollingElement
        root.scrollTo = scrollTo
        window.scrollBy = scrollBy
      }
    }
  }

  it('sends a page to the top again when rows loading above push it off, and says how many jumps it took', async () => {
    // Eric's bot, 2026-11-30: three jumps to the top of a feed went 11,847, 8,701, 5,591 as the page grew.
    vi.useFakeTimers()
    let pushes = 1
    const page = scrollingPage(5000, (top, set) => {
      // The feed draws the rows above once it nears the top, and keeps its place below them.
      if (top === 0 && pushes-- > 0) setTimeout(() => set(900), 30)
    })
    try {
      document.body.innerHTML = '<p>A feed</p><button>More</button>'
      page.top()
      document.documentElement.scrollTop = 3000
      pushes = 1
      const going = actOnPage(realPage(), { kind: 'scroll', to: 'top' }, live())
      await vi.advanceTimersByTimeAsync(8000)
      const result = await going
      expect(result).toMatchObject({ success: true, jumps: 2 })
      expect(result.note).toContain('took 2 jumps to stay at the top')
      expect(page.top()).toBe(0)
      expect(result.view).toMatchObject({ scrollY: 0, atTop: true })
    } finally {
      page.undo()
      vi.useRealTimers()
    }
  })

  it('reaches an end that holds in one jump, and says when a page never lets it arrive', async () => {
    vi.useFakeTimers()
    let endless = false
    const page = scrollingPage(5000, (top, set) => {
      if (endless && top === 0) setTimeout(() => set(900), 30)
    })
    try {
      document.body.innerHTML = '<p>A long page</p><button>More</button>'
      const down = actOnPage(realPage(), { kind: 'scroll', to: 'bottom' }, live())
      await vi.advanceTimersByTimeAsync(8000)
      const bottom = await down
      expect(bottom).toMatchObject({ success: true, jumps: 1, view: { scrollY: 4400, atBottom: true } })
      expect(bottom.note).toBeUndefined()
      expect(bottom.grew).toBeUndefined()
      expect(bottom).not.toHaveProperty('heightWas')
      expect(bottom.elements?.map(element => element.ref)).toEqual(['btn-more'])
      expect(page.top()).toBe(4400)
      // A page that moves off the top every time is given up on, and the bot is told where it is.
      endless = true
      const up = actOnPage(realPage(), { kind: 'scroll', to: 'top' }, live())
      await vi.advanceTimersByTimeAsync(12000)
      const top = await up
      expect(top.success).toBe(true)
      expect(top.jumps).toBeGreaterThan(2)
      // One text for a top that would not hold, whether the chase gave up or the page moved after it.
      expect(top.note).toBe(TOP_MOVED)
    } finally {
      page.undo()
      vi.useRealTimers()
    }
  })

  it('says a page loaded more when it got to the bottom, instead of calling that its end', async () => {
    // The Windows check of desktop#917, a Mastodon feed: "at the bottom" at 40,905 of 42,126, and 52,582 tall 0.6 s later.
    vi.useFakeTimers()
    let loads = 0
    let fetching = 0
    const page = scrollingPage(5000, (top, _set, grow) => {
      // The feed fetches its next rows when its bottom comes into view, and draws them when they are in.
      if (top < 4400 || loads++ > 0) return
      fetching = 1
      setTimeout(() => {
        fetching = 0
        grow(3000)
      }, 700)
    })
    try {
      document.body.innerHTML = '<p>A feed</p><button>More</button>'
      const feed = realPage()
      feed.busy = () => fetching
      const down = actOnPage(feed, { kind: 'scroll', to: 'bottom' }, live())
      await vi.advanceTimersByTimeAsync(8000)
      const result = await down
      expect(result).toMatchObject({ success: true, grew: { from: 5000, to: 8000 }, view: { pageHeight: 8000, atBottom: false } })
      expect(result.note).toBe(bottomGrew(5000, 8000))
      // One load a call: the page was not sent after its new bottom.
      expect(page.top()).toBe(4400)
    } finally {
      page.undo()
      vi.useRealTimers()
    }
  })

  it('lists what is on screen first on a page with more controls than a look holds', async () => {
    // The Windows check of desktop#917, a Wikipedia article: a card a hover brought up at the page's end was past the list.
    document.body.innerHTML = Array.from({ length: INVENTORY_MAX + 30 }, (_, n) => `<a href="/${n}" id="l${n}">Link ${n}</a>`).join('') + '<a href="/card" id="card">Preview card</a>'
    for (const link of Array.from(document.querySelectorAll('a'))) rects.set(link, { left: 20, top: 5000, width: 120, height: 20 })
    rects.set(document.getElementById('card')!, { left: 20, top: 300, width: 200, height: 80 })
    rects.set(document.getElementById('l140')!, { left: 20, top: 100, width: 120, height: 20 })
    const result = await actOnPage(realPage(), { kind: 'elements' }, live())
    expect(result.elements).toHaveLength(INVENTORY_MAX)
    // On screen first, in the page's order, then the rest from the top of the page.
    expect(result.elements?.slice(0, 3).map(element => element.label)).toEqual(['Link 140', 'Preview card', 'Link 0'])
    expect(result.view?.inView).toHaveLength(2)
    expect(result.note).toBe(LIST_FULL)
    // A page landed on or reloaded says so too, after what the landing says.
    delete (window as unknown as Record<string, unknown>).__conduitActHolder
    const reloaded = await landed(realPage(), 'reloaded the page', RELOADED)
    expect(reloaded.elements).toHaveLength(INVENTORY_MAX)
    expect(reloaded.note).toBe(`${RELOADED} ${LIST_FULL}`)
    // A page with exactly as many as a look holds has all of them in it, and is told nothing.
    document.body.innerHTML = Array.from({ length: INVENTORY_MAX }, (_, n) => `<a href="/${n}">Link ${n}</a>`).join('')
    for (const link of Array.from(document.querySelectorAll('a'))) rects.set(link, { left: 20, top: 5000, width: 120, height: 20 })
    delete (window as unknown as Record<string, unknown>).__conduitActHolder
    const exact = await actOnPage(realPage(), { kind: 'elements' }, live())
    expect(exact.elements).toHaveLength(INVENTORY_MAX)
    expect(exact.note).toBeUndefined()
    // A page within the list is read in its own order, and is told nothing of it.
    document.body.innerHTML = '<a href="/a">First</a><a href="/b" id="b">Second</a>'
    rects.set(document.getElementById('b')!, { left: 20, top: 100, width: 120, height: 20 })
    delete (window as unknown as Record<string, unknown>).__conduitActHolder
    const small = await actOnPage(realPage(), { kind: 'elements' }, live())
    expect(small.elements?.map(element => element.label)).toEqual(['First', 'Second'])
    expect(small.note).toBeUndefined()
  })

  it('hands the engine only what it reads of the page', () => {
    // The engine is given a stand-in for the document, so a copy of it that reads something new has to be given that too.
    const reads = new Set(Array.from(actInPageCore.toString().matchAll(/\bdoc\.(\w+)/g), match => match[1]))
    expect([...reads].sort()).toEqual([...ENGINE_READS].sort())
    expect(actInPageCore.toString()).toContain(`maxElements = ${INVENTORY_MAX}`)
  })

  it('finds a frame under the wheel and says its scroll can’t be measured', async () => {
    document.body.innerHTML = '<p>Where we are</p>'
    const frame = document.createElement('iframe')
    ;(document as unknown as { elementFromPoint: unknown }).elementFromPoint = () => frame
    const page = realPage()
    const result = await actOnPage(page, { kind: 'scroll', amount: 300 }, live())
    expect(result).toMatchObject({ success: true, acted: 'wheeled over a frame in the page', scrolled: { how: 'frame' } })
    expect(result.view).toMatchObject({ scrollY: 0, height: 600 })
    expect(page.sent.filter(event => event.type === 'mouseWheel').reduce((sum, event) => sum + (event as { deltaY: number }).deltaY, 0)).toBe(-300)
    // The same page with words under the wheel has nothing to scroll.
    ;(document as unknown as { elementFromPoint: unknown }).elementFromPoint = () => document.body
    expect(await actOnPage(realPage(), { kind: 'scroll', amount: 300 }, live())).toMatchObject({ success: true, acted: 'did not scroll' })
  })

  it('names what is under the pointer after a hover', async () => {
    document.body.innerHTML = '<button aria-label="More   options">More</button>'
    const button = document.querySelector('button')!
    ;(document as unknown as { elementFromPoint: unknown }).elementFromPoint = () => button
    const result = await actOnPage(realPage(), { kind: 'hover', selector: 'button' }, live())
    // The test page has no pointer, so the page never has it hovered: the answer says what was there.
    expect(result.success).toBe(false)
    expect(result.under).toBe('button "More options"')
    expect(result.hovering).toBe(false)
    // A page that doesn't have the pointer over the target isn't watched for what a hover brings: the nudge comes at once.
    expect(result.watchedMs).toBeLessThan(HOVER_WAIT_MS / 2)
  })

  it('takes a request for one that stays open before the wait for a settled page runs out', () => {
    // A page with a long poll would otherwise hold every reload for the whole wait.
    expect(LONG_MS).toBeLessThan(SETTLE_MAX_MS)
  })

  /** A page that answers a scroll script, the settle probe and the one look after the jump. */
  function jumpedPage(scroll: Record<string, unknown>, look: Record<string, unknown>): FakePage {
    const page = fakePage()
    page.run = async code => {
      if (code.includes('if (0 <= 0)')) return JSON.stringify({ success: true, elements: [], ...look })
      if (code.includes('var chaseBegan')) return JSON.stringify({ success: true, acted: 'sent to the top', ...scroll })
      if (code.includes('aria-busy')) return JSON.stringify({ success: true, shape: 'same', busy: false })
      return JSON.stringify({ success: true })
    }
    return page
  }

  it('says a top that held in the chase but moved while the page settled', async () => {
    const page = jumpedPage(
      { jumps: 2, note: 'The page moved as it loaded, so it took 2 jumps to stay at the top.', heightWas: 5000 },
      { view: { scrollY: 900, pageHeight: 6000, atTop: false } }
    )
    const result = await actOnPage(page, { kind: 'scroll', to: 'top' }, live())
    expect(result.view).toMatchObject({ scrollY: 900, atTop: false })
    expect(result.note).toBe(TOP_MOVED)
  })

  it('drops a chase that gave up when the settled look is at the top', async () => {
    const page = jumpedPage(
      { jumps: 3, note: TOP_MOVED, heightWas: 5000 },
      { view: { scrollY: 0, pageHeight: 5000, atTop: true } }
    )
    const result = await actOnPage(page, { kind: 'scroll', to: 'top' }, live())
    expect(result.view).toMatchObject({ scrollY: 0, atTop: true })
    expect(result.note).toBeUndefined()
  })

  it('drops a bottom chase that gave up when the settled look is at the bottom', async () => {
    const page = jumpedPage(
      { jumps: 3, note: `${BOTTOM_MOVED} (3 jumps): it is at view.scrollY now. Send it again.`, heightWas: 5000 },
      { view: { scrollY: 900, pageHeight: 1000, atBottom: true } }
    )
    const result = await actOnPage(page, { kind: 'scroll', to: 'bottom' }, live())
    expect(result.view).toMatchObject({ scrollY: 900, atBottom: true })
    expect(result.note).toBeUndefined()
  })

  it('promises more controls only when this look actually lists the most a look holds', async () => {
    document.body.innerHTML = Array.from({ length: INVENTORY_MAX + 10 }, (_, i) => `<button>Item ${i}</button>`).join('')
    const first = await actOnPage(realPage(), { kind: 'elements' }, live())
    expect(first.note).toContain(LIST_FULL)
    // A later look asks for fewer: the book still holds the 120 from the first, but this list has 40.
    const second = await actOnPage(realPage(), { kind: 'elements', full: true, max: 40 }, live())
    expect(second.elements).toHaveLength(40)
    expect(second.note ?? '').not.toContain(LIST_FULL)
  })

  it('does not promise hidden controls will scroll into the list', async () => {
    document.body.innerHTML =
      Array.from({ length: INVENTORY_MAX }, (_, i) => `<button>Shown ${i}</button>`).join('') +
      Array.from({ length: 10 }, (_, i) => `<button aria-hidden="true">Hidden ${i}</button>`).join('')
    const result = await actOnPage(realPage(), { kind: 'elements' }, live())
    expect(result.elements).toHaveLength(INVENTORY_MAX)
    expect(result.note ?? '').not.toContain(LIST_FULL)
  })

  it('does not count controls with no label and no value as more to list', async () => {
    document.body.innerHTML =
      Array.from({ length: INVENTORY_MAX }, (_, i) => `<button>Shown ${i}</button>`).join('') +
      Array.from({ length: 10 }, () => '<button></button>').join('')
    const result = await actOnPage(realPage(), { kind: 'elements' }, live())
    expect(result.elements).toHaveLength(INVENTORY_MAX)
    expect(result.note ?? '').not.toContain(LIST_FULL)
  })
})

describe('the bot’s pointer and marks', () => {
  beforeEach(() => {
    document.body.innerHTML = '<button id="buy">Buy</button>'
    document.querySelector('conduit-watch')?.remove()
    ;(window as unknown as { __conduitWatch?: unknown }).__conduitWatch = undefined
  })

  it('draws in a layer of its own that takes no input, and takes it down', () => {
    const holder = { aimed: document.getElementById('buy') }
    // Nothing to fade: nothing is built.
    watchInPage(document, holder, 'rest')
    expect(document.querySelector('conduit-watch')).toBeNull()
    watchInPage(document, holder, 'aim', undefined, 'Hermes')
    const host = document.querySelector('conduit-watch') as HTMLElement
    expect(host).not.toBeNull()
    expect(host.style.getPropertyValue('pointer-events')).toBe('none')
    expect(host.getAttribute('aria-hidden')).toBe('true')
    // Closed: the page's own script can't reach into it.
    expect(host.shadowRoot).toBeNull()
    watchInPage(document, holder, 'pin', 'cheapest')
    watchInPage(document, holder, 'strike')
    watchInPage(document, holder, 'unpin')
    watchInPage(document, holder, 'clear')
    expect(document.querySelector('conduit-watch')).toBeNull()
  })

  it('aims at a control inside a component, and keeps its pin (desktop#1617 review)', () => {
    document.body.innerHTML = '<app-dialog></app-dialog>'
    const root = document.querySelector('app-dialog')!.attachShadow({ mode: 'open' })
    root.innerHTML = '<button>OK</button>'
    const ok = root.querySelector('button')!
    watchInPage(document, { aimed: ok }, 'aim', undefined, 'Hermes')
    expect(document.querySelector('conduit-watch')).not.toBeNull()
    watchInPage(document, {}, 'clear')
    // Taken off the page, it is no longer aimed at: nothing is built.
    const gone = document.createElement('button')
    watchInPage(document, { aimed: gone }, 'aim', undefined, 'Hermes')
    expect(document.querySelector('conduit-watch')).toBeNull()
  })

  it('names nothing it isn’t handed, so it runs from its source', () => {
    const fromSource = new Function(`return (${watchInPage.toString()})`)() as typeof watchInPage
    fromSource(document, { aimed: document.getElementById('buy'), field: [document.getElementById('buy')!], book: [{ el: document.getElementById('buy')!, ref: 'btn-buy' }] }, 'hold')
    expect(document.querySelector('conduit-watch')).not.toBeNull()
    fromSource(document, {}, 'clear')
    expect(document.querySelector('conduit-watch')).toBeNull()
  })
})

describe('a page that stopped painting a frame', () => {
  const rects = new WeakMap<Element, { left: number; top: number; width: number; height: number }>()

  function realPage(): FakePage {
    const page = fakePage()
    page.run = async code => {
      page.scripts.push('run')
      return (0, eval)(code) as unknown
    }
    return page
  }

  beforeEach(() => {
    document.body.innerHTML = ''
    for (const key of ['__conduitActHolder', '__conduitScrolls', '__conduitHit']) delete (window as unknown as Record<string, unknown>)[key]
    Element.prototype.getBoundingClientRect = function (this: Element) {
      const rect = rects.get(this) ?? { left: 20, top: 20, width: 120, height: 30 }
      return { ...rect, right: rect.left + rect.width, bottom: rect.top + rect.height, x: rect.left, y: rect.top, toJSON: () => rect } as DOMRect
    }
    ;(document as unknown as { elementFromPoint: unknown }).elementFromPoint = () => document.body
    Object.defineProperty(window, 'innerHeight', { value: 600, configurable: true })
    Object.defineProperty(window, 'innerWidth', { value: 800, configurable: true })
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.useRealTimers()
  })

  it('bounds the locate before rAF, requests one recovery, and sends no input', async () => {
    vi.useFakeTimers()
    const raf = vi.spyOn(window, 'requestAnimationFrame').mockImplementation(() => 1)
    document.body.innerHTML = '<button>Go</button>'
    const page = realPage()
    const recovery = vi.fn(() => true)
    page.recoverUnanswered = recovery
    const answer = actOnPage(page, { kind: 'click', selector: 'button' }, live())
    await vi.advanceTimersByTimeAsync(FRAME_WAIT_MS + 1)
    const result = await answer
    expect(result).toEqual({ success: false, error: UNANSWERED_AFTER_RELOAD })
    expect(recovery).toHaveBeenCalledTimes(1)
    expect(page.sent).toEqual([])
    expect(raf).toHaveBeenCalled()
  })

  it('ignores a frame that arrives after the locate already gave up', async () => {
    vi.useFakeTimers()
    let late: FrameRequestCallback | undefined
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation(callback => {
      late = callback
      return 1
    })
    document.body.innerHTML = '<button>Go</button>'
    const page = realPage()
    const recovery = vi.fn(() => true)
    page.recoverUnanswered = recovery
    const answer = actOnPage(page, { kind: 'click', selector: 'button' }, live())
    await vi.advanceTimersByTimeAsync(FRAME_WAIT_MS + 1)
    expect((await answer).error).toBe(UNANSWERED_AFTER_RELOAD)
    expect(late).toBeTypeOf('function')
    late?.(0)
    await Promise.resolve()
    expect(page.sent).toEqual([])
  })

  it('says the plain unanswered text when the guest cannot reload', async () => {
    vi.useFakeTimers()
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation(() => 1)
    document.body.innerHTML = '<button>Go</button>'
    const page = realPage()
    const recovery = vi.fn(() => false)
    page.recoverUnanswered = recovery
    const answer = actOnPage(page, { kind: 'click', selector: 'button' }, live())
    await vi.advanceTimersByTimeAsync(FRAME_WAIT_MS + 1)
    expect(await answer).toEqual({ success: false, error: UNANSWERED })
    expect(recovery).toHaveBeenCalledTimes(1)
    expect(page.sent).toEqual([])
  })

  it('gives the scroll its time again when the frame arrives while the page is still scrolling', async () => {
    vi.useFakeTimers()
    const frames: FrameRequestCallback[] = []
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation(callback => {
      frames.push(callback)
      return frames.length
    })
    document.body.innerHTML = '<button>Go</button>'
    // A page whose scrolling is the test's: the locate's own scroll into view changes nothing.
    const root = document.documentElement
    let top = 0
    Object.defineProperty(root, 'scrollTop', { get: () => top, configurable: true })
    Object.defineProperty(document, 'scrollingElement', { get: () => root, configurable: true })
    let located = false
    const page = fakePage()
    try {
      page.run = async code => {
        if (!code.includes('var locate =')) return JSON.stringify({ success: true, delta: { same: 1 }, hit: { tag: 'BUTTON' } })
        const answer = (await (0, eval)(code)) as string
        located = true
        return answer
      }
      const answer = actOnPage(page, { kind: 'click', selector: 'button' }, live())
      await vi.advanceTimersByTimeAsync(200)
      // The page's own watcher ring may ask for a frame too: the settle's is the one that is not its `tick`.
      const settle = frames.find(callback => callback.name !== 'tick')
      expect(settle).toBeTypeOf('function')
      // The scroll is still moving when the frame comes: the settle is given its 350 ms again from here.
      top = 240
      settle?.(0)
      // Past the 350 ms from the locate's start (490 ms in all), before the 350 ms from the frame are up.
      await vi.advanceTimersByTimeAsync(FRAME_WAIT_MS - 60)
      expect(located).toBe(false)
      await vi.advanceTimersByTimeAsync(200)
      expect(located).toBe(true)
      expect(await answer).toMatchObject({ success: true, acted: 'clicked button "Go"' })
    } finally {
      delete (root as unknown as Record<string, unknown>).scrollTop
      delete (document as unknown as Record<string, unknown>).scrollingElement
    }
  })

  it('requests recovery when a locate goes silent', async () => {
    vi.useFakeTimers()
    const page = fakePage()
    const recovery = vi.fn(() => true)
    page.recoverUnanswered = recovery
    page.run = async () => new Promise(() => undefined)
    const answer = actOnPage(page, { kind: 'click', ref: 'btn-buy' }, live())
    await vi.advanceTimersByTimeAsync(8_001)
    const result = await answer
    expect(result.error).toBe(UNANSWERED_AFTER_RELOAD)
    expect(recovery).toHaveBeenCalledTimes(1)
    expect(page.sent).toEqual([])
  })

  it('does not recover after the user or the turn stopped the action', async () => {
    vi.useFakeTimers()
    const page = fakePage()
    const recovery = vi.fn(() => true)
    page.recoverUnanswered = recovery
    page.run = async () => new Promise(() => undefined)
    const stop = new AbortController()
    const answer = actOnPage(page, { kind: 'click', ref: 'btn-buy' }, stop.signal)
    await vi.advanceTimersByTimeAsync(100)
    stop.abort('user')
    await vi.advanceTimersByTimeAsync(8_001)
    const result = await answer
    expect(result.success).toBe(false)
    expect(recovery).not.toHaveBeenCalled()
    expect(page.sent).toEqual([])
  })

  it('recovers when the post-approval locate fails before any input', async () => {
    const page = fakePage()
    const recovery = vi.fn(() => true)
    page.recoverUnanswered = recovery
    let locates = 0
    const press = { mode: 'click', control: 'button', label: 'Buy', site: 'shop.example.com', url: 'https://shop.example.com/', title: 'Shop' }
    page.run = async code => {
      if (code.includes('var locate =')) {
        locates += 1
        if (locates === 1) {
          return JSON.stringify({ success: true, acted: 'looking at button "Buy"', point: { x: 100, y: 60 }, tag: 'BUTTON', typable: false, secret: '', press })
        }
        throw new Error(FRAME_UNANSWERED)
      }
      return JSON.stringify({ success: true, delta: { same: 1 }, hit: { tag: 'BUTTON' } })
    }
    const result = await actOnPage(page, { kind: 'click', ref: 'btn-buy' }, live(), async () => ({ waited: true }))
    expect(result).toEqual({ success: false, error: UNANSWERED_AFTER_RELOAD })
    expect(locates).toBe(2)
    expect(recovery).toHaveBeenCalledTimes(1)
    expect(page.sent).toEqual([])
  })

  it('recovers when the post-approval locate goes silent before any input', async () => {
    vi.useFakeTimers()
    const page = fakePage()
    const recovery = vi.fn(() => true)
    page.recoverUnanswered = recovery
    let locates = 0
    const press = { mode: 'click', control: 'button', label: 'Buy', site: 'shop.example.com', url: 'https://shop.example.com/', title: 'Shop' }
    page.run = async code => {
      if (code.includes('var locate =')) {
        locates += 1
        if (locates === 1) {
          return JSON.stringify({ success: true, acted: 'looking at button "Buy"', point: { x: 100, y: 60 }, tag: 'BUTTON', typable: false, secret: '', press })
        }
        return new Promise(() => undefined)
      }
      return JSON.stringify({ success: true, delta: { same: 1 }, hit: { tag: 'BUTTON' } })
    }
    const answer = actOnPage(page, { kind: 'click', ref: 'btn-buy' }, live(), async () => ({ waited: true }))
    await vi.advanceTimersByTimeAsync(8_001)
    expect(await answer).toEqual({ success: false, error: UNANSWERED_AFTER_RELOAD })
    expect(recovery).toHaveBeenCalledTimes(1)
    expect(page.sent).toEqual([])
  })
})

describe('the frame-health probe', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    vi.useRealTimers()
  })

  it('reports success when the page paints a frame', async () => {
    const result = JSON.parse((await (0, eval)(FRAME_HEALTH_SCRIPT)) as string)
    expect(result).toEqual({ success: true })
  })

  it('reports failure when the page paints no frame', async () => {
    vi.useFakeTimers()
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation(() => 1)
    const pending = (0, eval)(FRAME_HEALTH_SCRIPT) as Promise<string>
    await vi.advanceTimersByTimeAsync(FRAME_WAIT_MS + 1)
    const result = JSON.parse(await pending)
    expect(result).toEqual({ success: false, error: FRAME_UNANSWERED })
  })
})

describe('an explicit reload', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    vi.useRealTimers()
  })

  function reloadPage(options: { navigateDuringHealth?: boolean; navigateDuringLanding?: boolean; suspendDuringLanding?: () => void; closeDuringHealth?: boolean; closeDuringLanding?: boolean } = {}) {
    const page = fakePage()
    let loads = 0
    let document = 4
    let ready = true
    let loading = false
    let gone = false
    let navigatedDuringLanding = false
    page.loads = () => loads
    page.document = () => (gone ? undefined : document)
    page.ready = () => !gone && ready
    page.loading = () => !gone && loading
    page.gone = () => gone
    page.run = async code => {
      if (code.includes(SETTLE_PROBE)) {
        options.suspendDuringLanding?.()
        if (options.closeDuringLanding) gone = true
        if (options.navigateDuringLanding && !navigatedDuringLanding) {
          navigatedDuringLanding = true
          loads += 1
          document += 1
        }
        return AT_REST
      }
      if (code.includes(FRAME_HEALTH_SCRIPT)) {
        if (options.closeDuringHealth) gone = true
        if (options.navigateDuringHealth) {
          loads += 1
          document += 1
        }
        return await (0, eval)(code)
      }
      page.scripts.push('read')
      return JSON.stringify({ success: true, elements: [{ label: 'Home', ref: 'lnk-home', role: 'link' }], title: 'Feed' })
    }
    const commit = async (next: { loads: number; document: number; ready: boolean; loading?: boolean }) => {
      await new Promise(resolve => setTimeout(resolve, 20))
      loads = next.loads
      document = next.document
      ready = next.ready
      loading = next.loading ?? false
    }
    return {
      page,
      finishLoad: () => commit({ loads: 1, document: 5, ready: true }),
      cancelLoad: () => commit({ loads: 1, document: 5, ready: false }),
      staleLoad: () => commit({ loads: 1, document: 4, ready: true }),
      close: () => {
        gone = true
      },
      reload: { document: () => (loads === 1 && document === 5 && ready ? 5 : undefined), failed: () => false }
    }
  }

  it('waits for a committed new document and a painted frame before calling the reload successful', async () => {
    const { page, finishLoad, reload } = reloadPage()
    const answer = reloaded(page, reload)
    await finishLoad()
    expect(await answer).toMatchObject({
      success: true,
      acted: 'reloaded the page',
      note: RELOADED,
      elements: [{ ref: 'lnk-home' }]
    })
  })

  it('fails when the reload starts but never commits a ready document', async () => {
    const { page, cancelLoad, reload } = reloadPage()
    const answer = reloaded(page, reload)
    await cancelLoad()
    expect(await answer).toEqual({ success: false, error: RELOAD_NOT_COMMITTED })
  })

  it('fails when no new page started at all', async () => {
    const { page, reload } = reloadPage()
    expect(await reloaded(page, reload)).toEqual({ success: false, error: RELOAD_NOT_COMMITTED })
  })

  it('fails when only the load count moves and the old document stays ready', async () => {
    const { page, staleLoad, reload } = reloadPage()
    const answer = reloaded(page, reload)
    await staleLoad()
    expect(await answer).toEqual({ success: false, error: RELOAD_NOT_COMMITTED })
  })

  it('fails when the page navigates again during verification', async () => {
    const { page, finishLoad, reload } = reloadPage({ navigateDuringHealth: true })
    const answer = reloaded(page, reload)
    await finishLoad()
    expect(await answer).toEqual({ success: false, error: RELOAD_CHANGED })
  })

  it('does not verify an explicit reload after its action was interrupted', async () => {
    const { page, reload } = reloadPage()
    const stop = new AbortController()
    stop.abort('cancelled')
    expect(await reloaded(page, reload, stop.signal)).toEqual(stopped('cancelled'))
    expect(page.scripts).toEqual([])
  })

  it('does not accept an unrelated ready document during the initial wait', async () => {
    const { page, finishLoad } = reloadPage()
    // The unrelated load meets all the old document/load-count predicates.
    const reload = { document: () => undefined, failed: () => false }
    const answer = reloaded(page, reload)
    await finishLoad()
    expect(await answer).toEqual({ success: false, error: RELOAD_NOT_COMMITTED })
  })

  it('fails explicitly when the requested reload was cancelled or superseded', async () => {
    const { page, finishLoad } = reloadPage()
    await finishLoad()
    expect(await reloaded(page, { document: () => 5, failed: () => true })).toEqual({ success: false, error: RELOAD_NOT_COMMITTED })
  })

  it('fails when the new page still paints no frame without consuming its landing inventory', async () => {
    const { page, finishLoad, reload } = reloadPage()
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation(() => 1)
    const answer = reloaded(page, reload)
    await finishLoad()
    expect(await answer).toEqual({ success: false, error: RELOAD_NOT_PAINTING })
    expect(page.scripts).toEqual([])
  })

  it('does not consume landing inventory when interrupted during landing', async () => {
    const stop = new AbortController()
    const { page, finishLoad, reload } = reloadPage({ suspendDuringLanding: () => stop.abort('cancelled') })
    const answer = reloaded(page, reload, stop.signal)
    await finishLoad()
    expect(await answer).toEqual(stopped('cancelled'))
    expect(page.scripts).toEqual([])
  })

  it('does not consume landing inventory when the page navigates during landing', async () => {
    const { page, finishLoad, reload } = reloadPage({ navigateDuringLanding: true })
    const answer = reloaded(page, reload)
    await finishLoad()
    expect(await answer).toEqual({ success: false, error: RELOAD_CHANGED })
    expect(page.scripts).toEqual([])
  })

  it('says the page closed, not that it navigated, when its tab closes while the frame is checked', async () => {
    const { page, finishLoad, reload } = reloadPage({ closeDuringHealth: true })
    const answer = reloaded(page, reload)
    await finishLoad()
    expect(await answer).toEqual(stopped('gone'))
  })

  it('says the page closed, not that it navigated, when its tab closes during the landing look', async () => {
    const { page, finishLoad, reload } = reloadPage({ closeDuringLanding: true })
    const answer = reloaded(page, reload)
    await finishLoad()
    expect(await answer).toEqual(stopped('gone'))
    expect(page.scripts).toEqual([])
  })

  it('says the page closed when its tab closes before the reload commits', async () => {
    const { page, close, reload } = reloadPage()
    const answer = reloaded(page, reload)
    await new Promise(resolve => setTimeout(resolve, 20))
    close()
    expect(await answer).toEqual(stopped('gone'))
  })
})
