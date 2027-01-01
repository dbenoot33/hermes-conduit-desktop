/**
 * Runs one Control from Hermes action with the driver (pcDriver.ts). The
 * plugin sends computer_use's actions (capture, click, type, ...); this maps
 * each to cua-driver's tools, against the window the chat's last capture
 * picked, and shapes the answer the plugin turns into the bot's tool result.
 *
 * Element numbers are the driver's own rows (`[N]` in its tree), so a click
 * on element N goes back as the token `<snapshot>:<N>` of that capture: a
 * number from an older capture is refused by the driver as stale rather than
 * landing on the wrong control. Coordinates are in the screenshot's pixels,
 * which the driver maps back itself.
 *
 * Show me where: `point` outlines an element (by the frame the capture read
 * for it) or a coordinate on the screen and presses nothing, and a click with
 * `confirm` outlines its target and asks the user before it clicks. The
 * outline and the ask are pcPoint.ts's; the frames here are in the driver's
 * screen coordinates, which pcPoint maps to Electron's.
 */
import type { ToolResult } from './pcDriver'

export interface DriverClient {
  callTool(name: string, args: Record<string, unknown>, timeoutMs?: number): Promise<ToolResult>
}

/** What the plugin asked for (pc_control_tool.py's args). */
export interface PcAction {
  action: string
  args: Record<string, unknown>
}

export interface PcResult {
  ok: boolean
  code?: string
  message?: string
  image?: string
  mime?: string
  width?: number
  height?: number
  app?: string
  window_title?: string
  elements?: { index: number; role: string; label: string }[]
  windows?: { app: string; title: string }[]
  apps?: string[]
  /** The driver's verdict on an input action (its action-result contract). */
  effect?: string
  route?: string
  delivery?: string
  escalation?: { target: string; reason: string }
  hint?: string
}

/** How type and key reach the window: without raising it, or brought forward. */
export type Delivery = 'background' | 'foreground'

/**
 * Where keys go when the bot doesn't say: into the captured window without raising it,
 * so the user keeps working in theirs, on the Mac and Windows alike (issue 1092, Eric
 * 2026-12-02). The driver's verdict says whether they landed; when it doesn't confirm
 * (a Notepad tab the user isn't on, Excel's grid) the bot asks for foreground.
 */
export const DEFAULT_DELIVERY: Delivery = 'background'

/** A rectangle in the driver's screen coordinates. */
export interface Box {
  x: number
  y: number
  width: number
  height: number
}

/** The window a chat's last capture picked, and that capture's snapshot. */
export interface Target {
  pid: number
  windowId: number
  app: string
  snapshot: string | null
  /** The whole screen was captured: coordinates are screen-absolute. */
  screen?: boolean
  /** The window's place at the capture, in the driver's screen coordinates. */
  bounds?: Box
  /** Screen units per screenshot pixel, to place a coordinate from the screenshot. */
  scale?: number
  /** Each numbered element's frame on the screen and what it is, as that capture read them. */
  frames?: Map<number, { box: Box | null; role: string; label: string }>
}

/**
 * Asks the user before a click with confirm, its target outlined (null when the capture read no frame for
 * it). Passed with each run, so two chats' actions running at once never ask in each other's name.
 */
export type ConfirmClick = (box: Box | null, what: string, app: string) => Promise<'yes' | 'no' | 'stopped'>

/** The outline's side of Show me where (pcPoint.ts in the app; none in a test that doesn't need it). */
export interface Outline {
  show(box: Box, label: string, seconds: number): void
  clear(): void
}

/** How long an outline stays when the bot doesn't say, and at most. */
export const POINT_SECONDS = 8
export const POINT_MAX_SECONDS = 30
/** A coordinate's outline: a square this many screen units across, around the point. */
const POINT_SPOT = 28

export const MAX_IMAGE = 1456
/** Windows the bot never targets by default: Conduit's own control bar. */
export const OWN_TITLES = ['CollaborativeIA control']

const str = (v: unknown) => (typeof v === 'string' ? v : '')
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null)
const xy = (v: unknown): [number, number] | null =>
  Array.isArray(v) && v.length === 2 && v.every(n => typeof n === 'number') ? [v[0] as number, v[1] as number] : null

export function textOf(result: ToolResult): string {
  return (result.content ?? [])
    .filter(part => part.type === 'text' && part.text)
    .map(part => part.text)
    .join('\n')
}

export function imageOf(result: ToolResult): { image: string; mime: string } | null {
  const part = (result.content ?? []).find(item => item.type === 'image' && item.data)
  return part ? { image: part.data!, mime: part.mimeType || 'image/png' } : null
}

/** The tree's numbered rows: `- [12] Button "Close" [...]`. */
export function elementsOf(markdown: string): { index: number; role: string; label: string }[] {
  const rows: { index: number; role: string; label: string }[] = []
  for (const line of markdown.split('\n')) {
    const match = /^\s*-\s*\[(\d+)\]\s+(\S+)(?:\s+"((?:[^"\\]|\\.)*)")?/.exec(line)
    if (match) rows.push({ index: Number(match[1]), role: match[2]!, label: match[3] ?? '' })
  }
  return rows
}

interface Window {
  app: string
  title: string
  pid: number
  windowId: number
  z: number
  minimized: boolean
  bounds?: Box
}

/** A driver rectangle: `{x, y, width, height}` (list_windows, window_bounds) or `{x, y, w, h}` (an element's frame). */
export function boxOf(value: unknown): Box | null {
  if (!value || typeof value !== 'object') return null
  const v = value as Record<string, unknown>
  const x = num(v.x)
  const y = num(v.y)
  const width = num(v.width) ?? num(v.w)
  const height = num(v.height) ?? num(v.h)
  return x === null || y === null || width === null || height === null || width <= 0 || height <= 0 ? null : { x, y, width, height }
}

/**
 * Each numbered element's frame (screen coordinates) and what it is, from the capture's structured elements,
 * with the Markdown rows filling in an element the structured list left out (no frame then).
 */
export function framesOf(elements: unknown, markdown: string): Map<number, { box: Box | null; role: string; label: string }> {
  const frames = new Map<number, { box: Box | null; role: string; label: string }>()
  for (const item of Array.isArray(elements) ? (elements as Record<string, unknown>[]) : []) {
    const index = num(item?.element_index)
    if (index === null) continue
    frames.set(index, { box: boxOf(item.frame), role: str(item.role), label: str(item.label) })
  }
  for (const row of elementsOf(markdown)) if (!frames.has(row.index)) frames.set(row.index, { box: null, role: row.role, label: row.label })
  return frames
}

export function windowsOf(result: ToolResult): Window[] {
  const raw = (result.structuredContent?.windows ?? []) as Record<string, unknown>[]
  return raw
    .flatMap(w => {
      const pid = num(w.pid)
      const windowId = num(w.window_id)
      if (pid === null || windowId === null) return []
      const bounds = boxOf(w.bounds)
      return [{ app: str(w.app_name), title: str(w.title), pid, windowId, z: num(w.z_index) ?? 0, minimized: w.minimized === true, ...(bounds ? { bounds } : {}) }]
    })
    .sort((a, b) => b.z - a.z)
}

/** Which window a capture means: one app's (by name, exact first), else the front one. */
export function pickWindow(windows: Window[], app: string): Window | null {
  const own = (w: Window) => OWN_TITLES.includes(w.title)
  const pool = windows.filter(w => !own(w) && !w.minimized)
  const wanted = app.trim().toLowerCase().replace(/\.exe$/, '')
  if (!wanted) return pool[0] ?? null
  const name = (w: Window) => w.app.toLowerCase().replace(/\.exe$/, '')
  return pool.find(w => name(w) === wanted) ?? pool.find(w => name(w).includes(wanted)) ?? pool.find(w => w.title.toLowerCase().includes(wanted)) ?? null
}

/** Which of the windows a capture with no app named means. Only this process can hand one over: a bot's request is JSON. */
export type FrontWindow = (windows: Window[]) => Window | null

/**
 * The window the user is looking at, for Voice Control: Conduit's own floating windows (a pet, Quick Ask with an
 * answer) lie over it without being it, so they count only while the keyboard is in one.
 */
export function frontWindow(pid: number, focusedTitle: string | null): FrontWindow {
  return windows => {
    const pool = windows.filter(w => !OWN_TITLES.includes(w.title) && !w.minimized)
    if (focusedTitle !== null) return pool.find(w => w.pid === pid && w.title === focusedTitle) ?? null
    return pool.find(w => w.pid !== pid) ?? null
  }
}

const KEY_ALIASES: Record<string, string> = { enter: 'return', esc: 'escape', del: 'delete', pgup: 'pageup', pgdn: 'pagedown' }
const MODIFIERS = new Set(['ctrl', 'control', 'shift', 'alt', 'option', 'cmd', 'command', 'win', 'windows', 'super', 'meta'])

export function parseKeys(keys: string): { key: string; modifiers: string[] } {
  const parts = keys.toLowerCase().split('+').map(p => p.trim()).filter(Boolean)
  const modifiers = parts.filter(p => MODIFIERS.has(p)).map(p => (p === 'control' ? 'ctrl' : p === 'command' ? 'cmd' : p === 'windows' || p === 'super' || p === 'meta' ? 'win' : p))
  const key = parts.filter(p => !MODIFIERS.has(p)).pop() ?? ''
  return { key: KEY_ALIASES[key] ?? key, modifiers }
}

const fail = (message: string, code?: string): PcResult => ({ ok: false, message, ...(code ? { code } : {}) })

/**
 * The driver's verdict, passed on so the bot can tell an action that landed from one
 * that may have done nothing: effect and route on an action, code on a refusal, and
 * the escalation and hint it recommends (background by element, then by pixel, then
 * foreground).
 */
export function verdictOf(result: ToolResult): Partial<PcResult> {
  const sc = (result.structuredContent ?? {}) as Record<string, unknown>
  const out: Partial<PcResult> = {}
  if (str(sc.effect)) out.effect = str(sc.effect)
  if (str(sc.route)) out.route = str(sc.route)
  const delivery = sc.delivery as Record<string, unknown> | undefined
  if (delivery && str(delivery.mode)) out.delivery = str(delivery.mode)
  const escalation = sc.escalation as Record<string, unknown> | undefined
  // An action result names it `target`; a background_unavailable refusal names it `recommended`.
  const target = escalation ? str(escalation.target) || str(escalation.recommended) : ''
  if (target) out.escalation = { target, reason: str(escalation!.reason) }
  const error = (sc.error ?? {}) as Record<string, unknown>
  const hint = str(sc.hint) || str(error.hint) || str(sc.suggestion)
  if (hint) out.hint = hint.slice(0, 400)
  const code = str(sc.code) || str(error.code)
  if ((result.isError || out.effect === 'refused') && code) out.code = code
  return out
}

function done(result: ToolResult, fallback: string): PcResult {
  const text = textOf(result)
  const verdict = verdictOf(result)
  return result.isError
    ? { ...fail(text || 'The action failed.'), ...verdict }
    : verdict.effect === 'refused'
      ? { ok: false, message: text || 'The driver refused the action.', ...verdict }
      : { ok: true, message: text || fallback, ...verdict }
}

/** The code of an action refused because macOS hasn't granted the driver Accessibility and Screen Recording. */
export const NEEDS_PERMISSION = 'needs_permission'
class PermissionsPending extends Error {}

export class Executor {
  private targets = new Map<string, Target>()

  /**
   * Runs a whole-screen capture. Linux's bar can't be marked out of one (Electron's
   * setContentProtection is Windows and Mac only), so pcControl steps it aside for
   * the capture (desktop issue 1394); the Windows and Mac captures leave it alone.
   */
  aroundScreenCapture: <T>(capture: () => Promise<T>) => Promise<T> = capture => capture()

  /** Draws Show me where's outline; set by pcControl. */
  outline: Outline | null = null


  private readonly client: DriverClient

  constructor(
    client: DriverClient,
    private readonly platform: NodeJS.Platform = process.platform
  ) {
    // Until macOS has granted the driver its permissions, it refuses every tool: said once here, or a
    // window list it refused would read as no window being open (desktop issue 2401).
    this.client = {
      callTool: async (...call) => {
        const result = await client.callTool(...call)
        const refusal = (result.structuredContent?.refusal ?? {}) as Record<string, unknown>
        if (refusal.code === 'permissions_pending') throw new PermissionsPending()
        return result
      }
    }
  }

  forget(session?: string) {
    if (session) this.targets.delete(session)
    else this.targets.clear()
  }

  async run(session: string, request: PcAction, confirmClick?: ConfirmClick): Promise<PcResult> {
    try {
      return await this.act(session, request, confirmClick)
    } catch (error) {
      if (!(error instanceof PermissionsPending)) throw error
      return fail(
        'macOS hasn’t let Cua Driver, which runs these actions, see and control this Mac yet, so nothing was done. Ask the user to turn on Cua Driver under Accessibility and Screen Recording in System Settings › Privacy & Security on that Mac (its own window there shows the steps), then try again.',
        NEEDS_PERMISSION
      )
    }
  }

  private async act(session: string, request: PcAction, confirmClick?: ConfirmClick): Promise<PcResult> {
    const a = request.args ?? {}
    const target = this.targets.get(session)
    const where = (t: Target) => ({ pid: t.pid, window_id: t.windowId })
    const pointer = (t: Target, element: unknown, coordinate: unknown): Record<string, unknown> | PcResult => {
      if (typeof element === 'number') {
        if (!t.snapshot) return fail('That capture had no elements. Capture again with mode som.', 'stale')
        return { element_token: `${t.snapshot}:${element}` }
      }
      const point = xy(coordinate)
      if (!point) return fail('Give element or coordinate.')
      return t.screen ? { scope: 'desktop', x: point[0], y: point[1] } : { ...where(t), x: point[0], y: point[1] }
    }
    const needTarget = () => fail('Capture first: there is no window to act on yet.', 'no_target')

    // An outline shows until it fades, the user dismisses it or the bot moves on: a capture
    // mustn't read it (Linux has no content protection), nor a click land beside it.
    if (request.action !== 'point' && request.action !== 'wait') this.outline?.clear()

    switch (request.action) {
      case 'capture':
        return this.capture(session, str(a.mode) || 'som', str(a.app), typeof a.front === 'function' ? (a.front as FrontWindow) : undefined)
      case 'list_apps': {
        const result = await this.client.callTool('list_apps', {})
        const apps = ((result.structuredContent?.apps ?? []) as Record<string, unknown>[])
          .filter(app => app.running === true || app.is_running === true)
          .map(app => str(app.name) || str(app.app_name))
          .filter(Boolean)
        return result.isError ? done(result, '') : { ok: true, apps }
      }
      case 'list_windows': {
        const result = await this.client.callTool('list_windows', { on_screen_only: true })
        return result.isError ? done(result, '') : { ok: true, windows: windowsOf(result).map(w => ({ app: w.app, title: w.title })) }
      }
      case 'launch_app': {
        const result = await this.client.callTool('launch_app', { name: str(a.app) })
        return this.after(session, done(result, `Opened ${str(a.app)}.`), a, str(a.app))
      }
      case 'focus_app': {
        const windows = windowsOf(await this.client.callTool('list_windows', { on_screen_only: false }))
        const window = pickWindow(windows, str(a.app))
        if (!window) return fail(`No window of ${str(a.app)} is open. Use launch_app to open it.`, 'no_window')
        this.targets.set(session, { pid: window.pid, windowId: window.windowId, app: window.app, snapshot: null })
        // focus_app only aims the next actions at the window, as computer_use's does,
        // unless the bot asks to raise it.
        if (a.raise_window !== true)
          return this.after(session, { ok: true, message: `The next actions go to ${window.app}, without bringing it to the front.` }, a, window.app)
        const result = await this.client.callTool('bring_to_front', { pid: window.pid, window_id: window.windowId })
        return this.after(session, done(result, `${window.app} is in front.`), a, window.app)
      }
      case 'wait': {
        const seconds = Math.max(0, Math.min(30, num(a.seconds) ?? 1))
        await new Promise(resolve => setTimeout(resolve, seconds * 1000))
        return this.after(session, { ok: true, message: `Waited ${seconds} s.` }, a)
      }
    }

    if (!target) return needTarget()
    if (request.action === 'point') return this.point(target, a)
    const delivery: Delivery = a.delivery_mode === 'background' || a.delivery_mode === 'foreground' ? a.delivery_mode : DEFAULT_DELIVERY
    const modifiers = Array.isArray(a.modifiers) ? a.modifiers.filter((m): m is string => typeof m === 'string') : []
    let result: ToolResult
    switch (request.action) {
      case 'click':
      case 'double_click':
      case 'right_click':
      case 'middle_click': {
        const at = pointer(target, a.element, a.coordinate)
        if ('ok' in at) return at as PcResult
        if (a.confirm === true) {
          const refused = await this.confirm(target, a, confirmClick)
          if (refused) return refused
        }
        const button = request.action === 'right_click' ? 'right' : request.action === 'middle_click' ? 'middle' : str(a.button) || 'left'
        result = await this.client.callTool(request.action === 'double_click' ? 'double_click' : 'click', {
          ...at,
          ...(request.action === 'double_click' ? {} : { button }),
          ...(modifiers.length ? { modifier: modifiers } : {})
        })
        break
      }
      case 'drag': {
        const from = xy(a.from_coordinate)
        const to = xy(a.to_coordinate)
        if (!from || !to) return fail('drag needs from_coordinate and to_coordinate on this computer.')
        result = await this.client.callTool('drag', {
          ...(target.screen ? { scope: 'desktop' } : where(target)),
          from_x: from[0],
          from_y: from[1],
          to_x: to[0],
          to_y: to[1]
        })
        break
      }
      case 'scroll': {
        const point = xy(a.coordinate)
        const at =
          typeof a.element === 'number' && target.snapshot
            ? { element_token: `${target.snapshot}:${a.element}` }
            : target.screen
              ? { scope: 'desktop', ...(point ? { x: point[0], y: point[1] } : {}) }
              : { ...where(target), ...(point ? { x: point[0], y: point[1] } : {}) }
        // Delivery only when asked for: Talk, it clicks scrolls in the foreground, since cua-driver
        // 0.52.0 drops background wheel events in Chromium windows; a bot's scroll is unchanged.
        const scrollDelivery = a.delivery_mode === 'background' || a.delivery_mode === 'foreground' ? { delivery_mode: a.delivery_mode } : {}
        result = await this.client.callTool('scroll', { ...at, direction: str(a.direction), amount: Math.max(1, Math.min(50, num(a.amount) ?? 3)), ...scrollDelivery })
        break
      }
      case 'type': {
        const front = await this.toFront(target, delivery)
        if (front) return front
        result = await this.client.callTool('type_text', { ...where(target), text: str(a.text), delivery_mode: delivery })
        break
      }
      case 'key': {
        const { key, modifiers: held } = parseKeys(str(a.keys))
        if (!key) return fail(`Couldn't read the key in ${JSON.stringify(str(a.keys))}.`)
        const front = await this.toFront(target, delivery)
        if (front) return front
        // press_key with modifiers, not hotkey: on a modern (XAML) window hotkey only looks for a
        // menu accelerator and fails on ctrl+s; press_key sends the keys themselves (Asuka, 2026-11-27).
        result = await this.client.callTool('press_key', { ...where(target), key, ...(held.length ? { modifiers: held } : {}), delivery_mode: delivery })
        break
      }
      case 'set_value': {
        if (typeof a.element !== 'number' || !target.snapshot) return fail('set_value needs an element from the last capture.', 'stale')
        result = await this.client.callTool('set_value', { element_token: `${target.snapshot}:${a.element}`, value: str(a.value) })
        break
      }
      default:
        return fail(`This computer can't do ${request.action}.`, 'unsupported_action')
    }
    return this.after(session, done(result, 'Done.'), a)
  }

  /**
   * Where an element or a screenshot coordinate is on the screen now: its frame from the capture,
   * once the window is checked to be where the capture found it (a moved window would put the
   * outline beside the control).
   */
  private async place(target: Target, element: unknown, coordinate: unknown): Promise<{ box: Box; what: string } | PcResult> {
    let box: Box
    let what = ''
    if (typeof element === 'number') {
      if (!target.frames) return fail('That capture had no elements. Capture again with mode som.', 'stale')
      const row = target.frames.get(element)
      if (!row) return fail(`There's no element ${element} in the last capture.`, 'stale')
      if (!row.box) return fail(`This computer can't tell where element ${element} is on the screen. Point by coordinate from the screenshot instead.`, 'no_frame')
      box = row.box
      what = row.label ? `“${row.label}”` : row.role
    } else {
      const point = xy(coordinate)
      if (!point) return fail('Give element or coordinate.')
      const scale = target.scale ?? 1
      const origin = target.screen ? { x: 0, y: 0 } : target.bounds
      if (!origin) return fail('Capture again first: this computer has no place for that window.', 'stale')
      box = { x: origin.x + point[0] * scale - POINT_SPOT / 2, y: origin.y + point[1] * scale - POINT_SPOT / 2, width: POINT_SPOT, height: POINT_SPOT }
    }
    if (await this.moved(target))
      return fail(`${target.app}'s window moved or closed since the capture. Capture again.`, 'stale')
    return { box, what }
  }

  /**
   * Whether the target window is no longer where the capture found it (or closed): the capture's
   * frames and the outline drawn from them no longer describe what is on the screen.
   */
  private async moved(target: Target): Promise<boolean> {
    if (target.screen || !target.bounds) return false
    const now = windowsOf(await this.client.callTool('list_windows', { pid: target.pid, on_screen_only: true })).find(w => w.windowId === target.windowId)
    const was = target.bounds
    return !now?.bounds || now.bounds.x !== was.x || now.bounds.y !== was.y || now.bounds.width !== was.width || now.bounds.height !== was.height
  }

  /** Show me where: the outline on the element or coordinate, nothing pressed. */
  private async point(target: Target, a: Record<string, unknown>): Promise<PcResult> {
    if (!this.outline) return fail("This computer can't do point.", 'unsupported_action')
    const placed = await this.place(target, a.element, a.coordinate)
    if ('ok' in placed) return placed
    const seconds = Math.max(1, Math.min(POINT_MAX_SECONDS, Math.round(num(a.seconds) ?? POINT_SECONDS)))
    const label = str(a.label).trim().slice(0, 80)
    this.outline.show(placed.box, label, seconds)
    return { ok: true, message: `Outlined ${label || placed.what || 'it'} on the screen for ${seconds} s. Nothing was clicked: the user does that.` }
  }

  /** A click with confirm: the user says Click (null, go on) or not (the answer to give). */
  private async confirm(target: Target, a: Record<string, unknown>, confirmClick?: ConfirmClick): Promise<PcResult | null> {
    if (!confirmClick) return fail("This computer can't ask before a click.", 'unsupported_action')
    const placed = await this.place(target, a.element, a.coordinate)
    // No frame to outline is still asked, by name; a window that moved is captured again first.
    if ('ok' in placed && placed.code !== 'no_frame') return placed
    const row = typeof a.element === 'number' ? target.frames?.get(a.element) : undefined
    const what = 'ok' in placed ? (row?.label ? `“${row.label}”` : (row?.role ?? '')) : placed.what
    const answer = await confirmClick('ok' in placed ? null : placed.box, what, target.app)
    if (answer === 'yes') {
      // The ask can stay up for up to 100 s: the window must still be where the outline was drawn,
      // or the click would land on what the user didn't approve.
      if (await this.moved(target)) return fail(`${target.app}'s window moved or closed while asking. Capture again.`, 'stale')
      return null
    }
    return answer === 'stopped' ? fail('Stopped.', 'stopped') : fail('The user didn’t confirm the click, so nothing was clicked.', 'declined')
  }

  /**
   * Foreground keys on Windows go to the window in front, the way the user's own typing
   * would: background keys post to a window handle, and in an app with tabs (Notepad) that
   * can be a tab the user isn't looking at (Asuka, 2026-11-27), which is why the bot asks
   * for foreground there. So the target comes to the front first, and if it can't, nothing
   * is typed: keys would land in whatever window is in front instead.
   * On a Mac the driver's own foreground delivery raises the window for the keys and then
   * gives the user's window back, so it isn't raised here and stays behind afterwards.
   */
  private async toFront(target: Target, delivery: Delivery): Promise<PcResult | null> {
    if (target.screen || delivery === 'background' || this.platform === 'darwin') return null
    try {
      const focused = await this.client.callTool('bring_to_front', { pid: target.pid, window_id: target.windowId })
      if (!focused.isError) return null
    } catch {
      // Falls through to the refusal.
    }
    return fail(`Couldn't bring ${target.app} to the front, so typing could land in another window. Use set_value on the field instead, or capture again.`, 'not_in_front')
  }

  /** capture_after: the action's answer with a fresh capture of the same window. */
  private async after(session: string, result: PcResult, args: Record<string, unknown>, app = ''): Promise<PcResult> {
    if (!result.ok || args.capture_after !== true) return result
    const target = this.targets.get(session)
    const capture = await this.capture(session, 'som', app || target?.app || '')
    return { ...capture, message: [result.message, capture.message].filter(Boolean).join(' ') }
  }

  private async capture(session: string, mode: string, app: string, front?: FrontWindow): Promise<PcResult> {
    if (app.trim().toLowerCase() === 'screen') {
      const result = await this.aroundScreenCapture(() => this.client.callTool('get_desktop_state', { max_image_dimension: MAX_IMAGE }))
      if (result.isError) return done(result, '')
      const image = imageOf(result)
      const sc = result.structuredContent ?? {}
      const previous = this.targets.get(session)
      const shotWidth = num(sc.screenshot_width)
      const screenWidth = num(sc.screen_width)
      this.targets.set(session, {
        pid: previous?.pid ?? 0,
        windowId: previous?.windowId ?? 0,
        app: 'screen',
        snapshot: null,
        screen: true,
        scale: shotWidth && screenWidth ? screenWidth / shotWidth : 1
      })
      return {
        ok: true,
        ...(image ?? {}),
        width: num(sc.screenshot_width) ?? undefined,
        height: num(sc.screenshot_height) ?? undefined,
        message: 'The main screen. No element numbers here: capture one app to act by element.'
      }
    }
    const windows = windowsOf(await this.client.callTool('list_windows', { on_screen_only: true }))
    const window = front && !app ? front(windows) : pickWindow(windows, app)
    if (!window) return fail(app ? `No window of ${app} is on screen. Use launch_app or focus_app.` : 'No window is on screen.', 'no_window')
    // Both: the Markdown rows the bot reads, and the elements' frames a point or a confirm outlines.
    const args: Record<string, unknown> = { pid: window.pid, window_id: window.windowId, max_image_dimension: MAX_IMAGE, ...(mode === 'vision' ? {} : { tree_format: 'both' }) }
    if (mode === 'vision') args.include_accessibility_tree = false
    if (mode === 'ax') args.include_screenshot = false
    let result = await this.client.callTool('get_window_state', args)
    let sc = result.structuredContent ?? {}
    // An Electron window (Conduit's own, VS Code, Discord) turns its
    // accessibility tree on at the first read: read it once more.
    if (mode !== 'vision' && !result.isError && !str(sc.tree_markdown).includes('[0]')) {
      result = await this.client.callTool('get_window_state', args)
      sc = result.structuredContent ?? {}
    }
    if (result.isError) return done(result, '')
    const snapshot = str(sc.snapshot_id) || null
    const bounds = boxOf(sc.window_bounds) ?? window.bounds
    const shotWidth = num(sc.screenshot_width)
    const frameScale = num(sc.frame_scale)
    this.targets.set(session, {
      pid: window.pid,
      windowId: window.windowId,
      app: window.app,
      snapshot,
      ...(bounds ? { bounds } : {}),
      scale: frameScale ? 1 / frameScale : bounds && shotWidth ? bounds.width / shotWidth : 1,
      ...(mode === 'vision' ? {} : { frames: framesOf(sc.elements, str(sc.tree_markdown)) })
    })
    const image = mode === 'ax' ? null : imageOf(result)
    return {
      ok: true,
      ...(image ?? {}),
      app: window.app,
      window_title: str(sc.window_title) || window.title,
      width: num(sc.screenshot_width) ?? undefined,
      height: num(sc.screenshot_height) ?? undefined,
      elements: mode === 'vision' ? [] : elementsOf(str(sc.tree_markdown)),
      ...(sc.truncated === true ? { message: 'Only part of the window was read. Capture again after scrolling, or act by coordinate.' } : {})
    }
  }
}
