/**
 * Where a message was sent from, after the phone's TurnSurface (#888): just
 * before a send, the plugin hears the surface (`mac` on a Mac, `windows` on
 * a Windows PC), how the message was entered and the SHA-256 of the exact
 * text `prompt.submit` carries, and that turn gets one line saying so. A
 * send waits for the report at most 600 ms. A send Hermes refused drops its
 * report, tried again after 1, 3 and 9 seconds, so the same words sent from
 * another app in that chat don't take its line; a send whose answer was only
 * lost keeps it. The routes are the dashboard's own, never a profile's.
 *
 * A message sent with the shared browser open beside the chat carries the
 * page on screen too (its address, its title and what's selected on it), so
 * the bot knows what "this page" is without being told (Eric, 2026-11-29).
 * A message no page goes with still says its chat has that browser: a bot
 * asked to use it with nothing open said it had no browser tools until a
 * page went with a message (Hermes defers them, so they aren't in its list).
 */
import { BROWSER_CLOSED_PATH, closedBody, marksNamed, type BrowserClosed, type BrowserViewing } from '../../../shared/sharedBrowser'
import { gateway, GatewayError, shownHostHttp } from '../gateway'
import { STATUS_PATH, askAgainMs, onPluginStatusRead, pluginStatus } from './plugin'

export const TURN_SURFACE_PATH = '/api/plugins/conduit_push/turn-surface'
export const DISCARD_PATH = '/api/plugins/conduit_push/turn-surface/discard'
export const REPORT_WAIT_MS = 600
export const DISCARD_RETRY_MS = [1000, 3000, 9000]
/** How long a capabilities answer stands before it's read again. */
const CAPABILITIES_MS = 10 * 60_000

export type Surface = 'mac' | 'windows' | 'linux'
export type Input = 'typed' | 'spoken'

/** The surface this computer reports, or null when the plugin wouldn't take it. */
export function surfaceFor(platform: string, capabilities: string[]): Surface | null {
  if (!capabilities.includes('turn-surface')) return null
  if (platform === 'darwin') return 'mac'
  if (platform === 'win32' && capabilities.includes('turn-surface-windows')) return 'windows'
  if (platform === 'linux' && capabilities.includes('turn-surface-linux')) return 'linux'
  return null
}

export async function sha256Hex(text: string): Promise<string> {
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)))
  return Array.from(hash, b => b.toString(16).padStart(2, '0')).join('')
}

export function reportBody(sessionId: string, digest: string, surface: Surface, input: Input, heard: boolean, browser?: BrowserViewing | null, sharedBrowser = false): Record<string, unknown> {
  const body: Record<string, unknown> = { session_id: sessionId, text_sha256: digest, surface, input }
  if (heard && input !== 'spoken') body.heard = true
  // The chat's bot has the shared browser, page or no page (a plugin before 0.211.3 ignores the key).
  if (sharedBrowser) body.shared_browser = true
  if (browser?.url) {
    body.browser = {
      url: browser.url,
      ...(browser.title ? { title: browser.title } : {}),
      ...(browser.selection ? { selection: browser.selection } : {}),
      // What the user marked on the page, by number (the plugin's turn-surface-browser-marks).
      ...(browser.marks?.length ? { marks: browser.marks } : {})
    }
  }
  return body
}

/** The plugin takes the user's marks on a page with a message. */
export const MARKS_CAPABILITY = 'turn-surface-browser-marks'

/** How long a send waits to hear what the shared browser shows. */
export const VIEWING_WAIT_MS = 300

/**
 * A chat this window shows whose bot has a shared browser: the chat's live
 * session as it stands, its bot's browser, and whether the page on screen in
 * it goes with the chat's messages (the composer's Viewing chip; without,
 * they go alone, as when the page is left out or no browser shows). The
 * session is asked for at each send: a new chat's is made by its first send,
 * which reports before the page has drawn again.
 */
export interface TurnBrowser {
  session: () => string | null
  key: string
  page: boolean
}

const browsers = new Set<TurnBrowser>()

/** The chat's messages say its bot has this browser, until the returned call. */
export function addTurnBrowser(browser: TurnBrowser): () => void {
  browsers.add(browser)
  return () => {
    browsers.delete(browser)
  }
}

/** The shared browser of the chat whose live session this is, if a chat here has one. */
export function turnBrowserOf(sessionId: string): TurnBrowser | null {
  for (const browser of browsers) if (browser.session() === sessionId) return browser
  return null
}

/** The page a message from this chat goes with, read as it's sent: its address, its title and what's selected on it. */
/**
 * The page as this plugin takes it. One from before the marks would drop them, or refuse a report they made
 * larger than it takes: they stay on the page (which has no Mark button there, sharedBrowser.ts canMark).
 */
export function viewingForPlugin(viewing: BrowserViewing | null, capabilities: string[]): BrowserViewing | null {
  if (!viewing?.marks || capabilities.includes(MARKS_CAPABILITY)) return viewing
  const { marks: _left, ...page } = viewing
  return page
}

async function viewingFor(browser: TurnBrowser | null, capabilities: string[]): Promise<BrowserViewing | null> {
  if (!browser?.page || !capabilities.includes('turn-surface-browser')) return null
  const key = browser.key
  const read = window.conduit.browser
    .viewing(key)
    .then(viewing => viewingForPlugin(viewing, capabilities))
    .catch(() => null)
  return Promise.race([read, new Promise<null>(resolve => setTimeout(() => resolve(null), VIEWING_WAIT_MS))])
}

/**
 * Whether the dashboard signed in to takes the user's marks with a message: a browser beside its chats has
 * Mark. Null while that isn't known (no dashboard yet, or its plugin gave no answer), which says nothing:
 * the browser keeps the Mark another window's chat gave it.
 */
export async function marksServed(): Promise<boolean | null> {
  if (!host) return null
  const list = await pluginCapabilities(host)
  return list === UNREAD ? null : list.includes(MARKS_CAPABILITY)
}

/** How many asks in a row may go unanswered before a watch stops asking: a dashboard with no plugin never answers. */
export const MARKS_ASKS = 7

/**
 * Whether the plugin takes marks, told as soon as it's known and again each time the dashboard comes back
 * from a drop (`pluginMayHaveChanged`): a plugin updated while a chat was open gave its browser no Mark
 * until Conduit was restarted. An ask that got no answer, as while the plugin's host is still starting, is
 * made again with the plugin's back-off.
 */
export function watchMarksServed(
  onAnswer: (served: boolean) => void,
  wait: (ms: number, then: () => void) => () => void = (ms, then) => {
    const timer = setTimeout(then, ms)
    return () => clearTimeout(timer)
  }
): () => void {
  let live = true
  let run = 0
  let cancel = () => {}
  const attempt = (n: number, mine: number) => {
    void marksServed().then(served => {
      if (!live || mine !== run) return
      if (served !== null) onAnswer(served)
      else if (host && n + 1 < MARKS_ASKS) cancel = wait(askAgainMs(n), () => attempt(n + 1, mine))
    })
  }
  const start = () => {
    cancel()
    cancel = () => {}
    attempt(0, ++run)
  }
  start()
  const off = onPluginMayHaveChanged(start)
  return () => {
    live = false
    cancel()
    off()
  }
}

/** The marks a report took to the plugin: which browser's, on which of its tabs, and which marks (marksNamed). */
export interface SentMarks {
  key: string
  tabId: string
  marks: string
}

/**
 * The marks that went with a report's page, none of them included: Mark left on with nothing pinned ends
 * with the message too, or the bot would be told to wait for one that has come. Nothing for a report
 * without the page, or to a plugin that takes no marks (they were left out of it).
 */
export function marksReported(key: string, viewing: BrowserViewing | null, capabilities: string[]): SentMarks | null {
  return viewing?.tabId && capabilities.includes(MARKS_CAPABILITY) ? { key, tabId: viewing.tabId, marks: marksNamed(viewing.marks) } : null
}

/**
 * Marks come down once their message has gone, on the tab they were read from, and never before: a send
 * Hermes refused hands its words back to the composer, and its marks are still on the page for the next
 * try. The report and the send end in either order (a send waits for its report 600 ms at most), so a
 * send's marks are held here until both have: `start` as the report is made, `reported` with the marks it
 * took, `gone` once Hermes has the message, `dropped` when it didn't go. A send is known by its chat and
 * its words, so two of a chat's in flight at once each settle their own, and by the `Send` its start gave:
 * the same words sent twice settle each its own, the second refused while the first goes (#899). A settle
 * that names no `Send` settles nothing: its send started nothing (its chat had no browser), and it never
 * takes another send's marks (#899). Only a send whose chat has a browser is held: a call's job has none,
 * and nothing to take down.
 */
export function sendsWithMarks(takeDown: (marks: SentMarks) => void) {
  const sends = new Map<string, TurnSend[]>()
  /** `send`, if it's still on its way, no longer held. */
  const next = (sessionId: string, text: string, send?: TurnSend | null): TurnSend | undefined => {
    if (!send) return undefined
    const key = sendKey(sessionId, text)
    const waiting = sends.get(key)
    const at = waiting?.indexOf(send) ?? -1
    const found = waiting && at >= 0 ? waiting.splice(at, 1)[0] : undefined
    if (waiting && !waiting.length) sends.delete(key)
    return found
  }
  return {
    start(sessionId: string, text: string): TurnSend {
      const send: TurnSend = { gone: false, marks: null }
      const key = sendKey(sessionId, text)
      sends.set(key, [...(sends.get(key) ?? []), send])
      return send
    },
    reported(send: TurnSend, marks: SentMarks | null): void {
      if (!marks) return
      if (send.gone) takeDown(marks)
      else send.marks = marks
    },
    gone(sessionId: string, text: string, which?: TurnSend | null): void {
      const send = next(sessionId, text, which)
      if (!send) return
      send.gone = true
      if (send.marks) takeDown(send.marks)
    },
    dropped(sessionId: string, text: string, which?: TurnSend | null): void {
      next(sessionId, text, which)
    },
    /** How many sends are held, for the tests. */
    held: (): number => [...sends.values()].reduce((count, waiting) => count + waiting.length, 0)
  }
}

/** One send held for its marks: `reportTurnSurface` gives it, and the calls that settle the send take it back. */
export interface TurnSend {
  gone: boolean
  marks: SentMarks | null
}

const sendKey = (sessionId: string, text: string): string => `${sessionId}\n${text}`

const sends = sendsWithMarks(marks => window.conduit.browser.command(marks.key, { kind: 'marks-sent', tabId: marks.tabId, marks: marks.marks }))

/** Hermes took the message this chat reported (`send`, as its report gave it): the marks that went with it come down. */
export function turnSurfaceSent(sessionId: string, text: string, send?: TurnSend | null): void {
  sends.gone(sessionId, text, send)
}

/** A reported message that Hermes didn't admit and didn't refuse (a spoken stop phrase): its marks stay on the page. */
export function turnSurfaceNotSent(sessionId: string, text: string, send?: TurnSend | null): void {
  sends.dropped(sessionId, text, send)
}

/** A send Hermes refused (it answered with an error), so no turn of it is coming; a timeout or a dropped socket may have delivered it. */
export function refusedSend(error: unknown): boolean {
  return error instanceof GatewayError && typeof error.code === 'number'
}

/** The kept answer, with the plugin version it came from once it's in. */
let capabilities: { host: string; at: number; list: Promise<string[]>; version: string | null } | null = null
/** The list of a read that got no answer, which isn't a plugin with no capabilities. */
const UNREAD: string[] = []

/** The plugin's capabilities on this host, read once in a while. */
function pluginCapabilities(host: string): Promise<string[]> {
  if (capabilities && capabilities.host === host && Date.now() - capabilities.at < CAPABILITIES_MS) return capabilities.list
  const kept: { host: string; at: number; list: Promise<string[]>; version: string | null } = { host, at: Date.now(), list: Promise.resolve(UNREAD), version: null }
  kept.list = gateway
    .http('GET', STATUS_PATH, undefined, 8_000)
    .then(body => {
      const status = pluginStatus(body)
      if (status.state !== 'reported') return []
      kept.version = status.loadedVersion ?? status.version
      return status.capabilities
    })
    .catch(() => {
      if (capabilities === kept) capabilities = null
      return UNREAD
    })
  capabilities = kept
  return kept.list
}

// Another read of the plugin's status (Settings, the rings, a chat's checks) that finds a new version loaded
// means an update took hold: the kept answer goes, rather than hiding Mark for up to CAPABILITIES_MS (#899).
onPluginStatusRead(status => {
  const loaded = status.loadedVersion ?? status.version
  if (capabilities?.version && loaded && loaded !== capabilities.version) pluginMayHaveChanged()
})

const changes = new Set<() => void>()

/**
 * The dashboard is back after a drop. A restart is how a plugin update takes hold, so what the plugin can do
 * is read again now, not when the kept answer runs out, and whoever watches it is told.
 */
export function pluginMayHaveChanged(): void {
  capabilities = null
  for (const told of [...changes]) told()
}

/** Hears each time the plugin's capabilities are worth asking again, until the returned call. */
export function onPluginMayHaveChanged(listener: () => void): () => void {
  changes.add(listener)
  return () => {
    changes.delete(listener)
  }
}

let host = ''

/** The dashboard signed in to; another one's capabilities are read again. */
export function setTurnSurfaceHost(next: string): void {
  if (next === host) return
  host = next
  capabilities = null
}

/**
 * Reports where `text` was sent from, ending once the plugin answered or 600 ms passed. Gives the send held
 * for its marks, when its chat has a browser, for the call that settles it. `madeOn`: the dashboard the send was
 * made on; once another is shown nothing is reported, and a report already on its way is refused there rather
 * than filed on the Hermes shown now (desktop issue 1589).
 */
export async function reportTurnSurface(sessionId: string, text: string, input: Input, heard: boolean, madeOn?: string): Promise<TurnSend | null> {
  const post = madeOn ? shownHostHttp(madeOn) : gateway.http
  return withTurnSurface(sessionId, text, input, heard, madeOn, async body => {
    await post('POST', TURN_SURFACE_PATH, body, 5_000)
  })
}

/**
 * The same for a message Hermes sends itself, whose words aren't there yet (voiceArrival.ts): what the report says,
 * without the words' hash, to hand over with it. `key` names the send in the words' place.
 */
export async function turnSurfaceToHandOver(sessionId: string, key: string, input: Input, heard: boolean, madeOn?: string): Promise<{ surface: Record<string, unknown> | null; send: TurnSend | null }> {
  let surface: Record<string, unknown> | null = null
  const send = await withTurnSurface(sessionId, key, input, heard, madeOn, async body => {
    const { session_id: _chat, text_sha256: _words, ...said } = body
    surface = said
  })
  return { surface, send }
}

/** Whether the dashboard a send was made on has this, by its plugin's own list. */
export async function pluginServes(capability: string, madeOn?: string): Promise<boolean> {
  if (!stillShown(madeOn)) return false
  return (await pluginCapabilities(madeOn || host)).includes(capability) && stillShown(madeOn)
}

/** Whether the dashboard a send was made on is still the one shown. */
export const stillShown = (madeOn?: string): boolean => !madeOn || !host || madeOn === host

async function withTurnSurface(
  sessionId: string,
  text: string,
  input: Input,
  heard: boolean,
  madeOn: string | undefined,
  take: (body: Record<string, unknown>) => Promise<void>
): Promise<TurnSend | null> {
  if (!stillShown(madeOn)) return null
  // Read now, as the send starts: the chat may show another by the time the plugin's capabilities are in.
  const browser = turnBrowserOf(sessionId)
  const send = browser ? sends.start(sessionId, text) : null
  const report = (async () => {
    const capabilities = await pluginCapabilities(madeOn || host)
    // Switched away while those were read: main would refuse the post, so it isn't made.
    if (madeOn && host !== madeOn) return
    const surface = surfaceFor(window.conduit.platform, capabilities)
    if (!surface) return
    const viewing = await viewingFor(browser, capabilities)
    await take(reportBody(sessionId, await sha256Hex(text), surface, input, heard, viewing, !!browser))
    // The user's marks went with this message: once Hermes has it they come down and Mark ends, so the page
    // is the bot's to act on. A report that went without them keeps them for the next message.
    if (browser && send) sends.reported(send, marksReported(browser.key, viewing, capabilities))
  })().catch(() => undefined)
  await Promise.race([report, new Promise(resolve => setTimeout(resolve, REPORT_WAIT_MS))])
  return send
}

export const BROWSER_CLOSED_CAPABILITY = 'browser-closed'

/**
 * Tells the plugin what a bot's close of a tab did. Hermes sends the close as an event and answers the bot
 * "closed" itself; the plugin holds that answer a moment for this, and tells the bot when nothing closed.
 * Sent once and not again: an answer that comes after the bot has its result is of no use.
 */
export function reportBrowserClosed(closed: BrowserClosed): void {
  void (async () => {
    const capabilities = await pluginCapabilities(host)
    if (!capabilities.includes(BROWSER_CLOSED_CAPABILITY)) return
    await gateway.http('POST', BROWSER_CLOSED_PATH, closedBody(closed), 5_000)
  })().catch(() => undefined)
}

/** Drops the report of a send Hermes refused, on the dashboard it was made on. A send that failed any way keeps its marks. */
export function discardTurnSurface(sessionId: string, text: string, error: unknown, send?: TurnSend | null): void {
  // Refused or only unanswered, the words are back in the composer: the page keeps its marks for the next send.
  sends.dropped(sessionId, text, send)
  if (!refusedSend(error)) return
  const madeOn = host
  void (async () => {
    if (!(await pluginCapabilities(madeOn)).includes('turn-surface-discard')) return
    const body = { session_id: sessionId, text_sha256: await sha256Hex(text) }
    for (let attempt = 0; ; attempt++) {
      if (host !== madeOn) return
      try {
        await gateway.http('POST', DISCARD_PATH, body, 5_000)
        return
      } catch (e) {
        if (!mayGoLater(e) || attempt >= DISCARD_RETRY_MS.length) return
        await new Promise(resolve => setTimeout(resolve, DISCARD_RETRY_MS[attempt]))
      }
    }
  })()
}

/** A discard that didn't go: no answer, a 408 or 429, or a 5xx; a plugin's other refusal stands. */
export function mayGoLater(error: unknown): boolean {
  if (!(error instanceof GatewayError) || typeof error.code !== 'number') return true
  return error.code === 0 || error.code === 408 || error.code === 429 || error.code >= 500
}
