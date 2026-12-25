/**
 * Talk, it clicks: what a short spoken or typed request asks of this computer.
 * A request the instant grammar knows ("scroll down", "next tab", "zoom in",
 * "press cmd+t", "click", "type hello", "open Safari", "again") becomes Control
 * from Hermes actions here, with no model and nothing sent anywhere; anything
 * else goes to Hermes as a prompt, and Hermes drives through conduit_user_computer
 * as it already does. Every action passes the gate first: allow, confirm or deny.
 *
 * The instant grammar, the deny rule, the send and delete shortcuts and the risky
 * words are ported from Freefall (https://github.com/walidboulanouar/freefall,
 * src/freefall/instant.py, safety/gate.py, decide/local.py):
 *
 *   MIT License. Copyright (c) 2026 Walid Boulanouar.
 *   Permission is hereby granted, free of charge, to any person obtaining a copy
 *   of this software and associated documentation files (the "Software"), to deal
 *   in the Software without restriction, including without limitation the rights
 *   to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 *   copies of the Software, and to permit persons to whom the Software is
 *   furnished to do so, subject to the following conditions: The above copyright
 *   notice and this permission notice shall be included in all copies or
 *   substantial portions of the Software. THE SOFTWARE IS PROVIDED "AS IS",
 *   WITHOUT WARRANTY OF ANY KIND.
 */

import { t } from './i18n'

/** One Control from Hermes action (main/pcExecutor.ts PcAction). */
export interface TalkAction {
  action: string
  args: Record<string, unknown>
}

export type TalkIntent =
  | { kind: 'scroll'; notches: number; pages?: number }
  | { kind: 'repeat'; notches: number; scale: number }
  | { kind: 'press'; keys: string[] }
  | { kind: 'click'; button: 'left' | 'right'; count: 1 | 2 }
  | { kind: 'type'; text: string }
  | { kind: 'open'; name: string }

export type TalkRoute = { route: 'instant'; intent: TalkIntent } | { route: 'hermes'; prompt: string }

export const REPEAT_WINDOW_MS = 15_000
export const DEFAULT_NOTCHES = 3
export const MAX_NOTCHES = 30
/** The driver's scroll ceiling (cua-driver scroll amount). */
const DRIVER_MAX_NOTCHES = 50
/** Screenshot pixels one wheel notch moves: 3 lines of 40 px. */
export const NOTCH_PX = 120
/** A page: this much of the window height, so a little context stays. */
export const PAGE_FRACTION = 0.85
const MAX_PAGES = 10
export const MAX_TYPE_CHARS = 2000
const MAX_OPEN_CHARS = 60

// Words that make a phrase a task for the model rather than an instant command.
const TASKY = /\b(and|then|in|into|on|onto|to|with|for|from|at|about|after|before|until|so|that|which|if)\b|[,;:!?]/i
const ARTICLE = /^(a|an|the|my|some|this|that|new)\b/i
const OPEN_NAME = /^[\w .'&+~/-]+$/
const POLITE = /^(?:please\s+|hey\s+conduit[,\s]+|conduit[,\s]+|can you\s+|could you\s+)+/i
const SCROLL = /^scroll\s+(up|down)(?:\s+(?:by\s+)?(\d{1,3})(?:\s+(?:times|notches|steps|lines))?|\s+(a\s+(?:little\s+)?bit|a\s+little|a\s+lot|more))?$/i
const NUM: Record<string, number> = { a: 1, one: 1, two: 2, three: 3, four: 4, five: 5 }
const PAGE_SCROLL =
  /^(?:scroll|go|move)\s+(up|down)\s+(?:by\s+)?(?:(half)\s+(?:a\s+|of\s+a\s+)?|(a|one|two|three|four|five|\d{1,2})\s+(?:full\s+|whole\s+|entire\s+)?)(?:page|screen)s?$/i
const PAGE_KEY = /^page\s+(up|down)$/i
const ANOTHER_PAGE = /^(?:another|one\s+more|next)\s+(?:full\s+)?(?:page|screen)$|^another(?:\s+one)?$/i
const TAB = /^(?:(?:go|switch)\s+to\s+)?(?:the\s+)?(next|previous|prev)\s+tab$/i
const ZOOM = /^zoom\s+(in|out)$/i
const CLICK = /^(double[\s-]?click|right[\s-]?click|click)(?:\s+(?:here|there|it|that))?$/i
const REPEAT = /^(?:(again|once\s+more|one\s+more\s+time|keep\s+going|keep\s+scrolling|scroll\s+more|more)|((?:a\s+)?(?:little|tiny|bit|wee)(?:\s+bit)?\s+more))$/i

const KEY_NAMES: Record<string, string> = {
  command: 'cmd', cmd: 'cmd', '⌘': 'cmd', control: 'ctrl', ctrl: 'ctrl', '⌃': 'ctrl', option: 'alt', opt: 'alt', alt: 'alt', '⌥': 'alt',
  shift: 'shift', '⇧': 'shift', return: 'return', enter: 'return', escape: 'escape', esc: 'escape', tab: 'tab', space: 'space',
  delete: 'delete', backspace: 'delete', forwarddelete: 'forwarddelete', up: 'up', down: 'down', left: 'left', right: 'right',
  home: 'home', end: 'end', pageup: 'pageup', pagedown: 'pagedown', plus: '=', minus: '-', equals: '='
}
const MODIFIERS = new Set(['cmd', 'ctrl', 'alt', 'shift'])

/** "cmd shift t" or "cmd+shift+t" -> ['cmd', 'shift', 't']; null if a key is unknown or there is no plain key. */
export function parseChord(chord: string): string[] | null {
  const words = chord.trim().replace(/\+\+$/, '+plus').split(/[\s+]+/).filter(Boolean)
  if (!words.length || words.length > 5) return null
  const keys: string[] = []
  for (const word of words) {
    const low = word.toLowerCase()
    const key = KEY_NAMES[low] ?? (/^f([1-9]|1[0-9]|20)$/.test(low) || /^[a-z0-9=\-[\];',./`]$/.test(low) ? low : null)
    if (!key) return null
    keys.push(key)
  }
  return keys.some(k => !MODIFIERS.has(k)) ? keys : null
}

function clean(text: string): string {
  let s = text.trim().replace(/’/g, "'")
  s = s.replace(POLITE, '')
  s = s.replace(/,?\s+please[.!]*$/i, '')
  return s.replace(/[ .!]+$/, '').trim()
}

function quoted(s: string): string | null {
  s = s.trim()
  if (s.length >= 2 && s[0] === s[s.length - 1] && `"'“`.includes(s[0]!)) return s.slice(1, -1)
  if (s.length >= 2 && s[0] === '“' && s[s.length - 1] === '”') return s.slice(1, -1)
  return null
}

const printable = (s: string) => !/[\u0000-\u001f\u007f]/.test(s)

/**
 * The instant command `text` asks for, or null (it goes to Hermes). `lastScroll`
 * is the last scroll that ran and when: "again" and "a little more" match only
 * within 15 s of it.
 */
export function matchInstant(
  text: string,
  options: { lastScroll?: { at: number; notches: number } | null; now?: number; platform?: string } = {}
): TalkIntent | null {
  if (typeof text !== 'string' || text.trim().includes('\n') || text.length > MAX_TYPE_CHARS + 16) return null
  const s = clean(text)
  if (!s) return null
  const low = s.toLowerCase()
  const space = s.indexOf(' ')
  const verb = (space < 0 ? s : s.slice(0, space)).toLowerCase()
  const rest = space < 0 ? '' : s.slice(space + 1).trim()

  if (verb === 'type' && rest) {
    const q = quoted(rest)
    const body = q ?? rest
    // Unquoted, literal text only when it doesn't read like a task ("type a reply to Anna" goes to Hermes).
    if (q === null && (ARTICLE.test(body) || TASKY.test(body))) return null
    if (!body || body.length > MAX_TYPE_CHARS || body.includes('\n') || !printable(body)) return null
    return { kind: 'type', text: body }
  }

  if (verb === 'open' && rest) {
    const name = rest
      .replace(/^(the|my)\s+/i, '')
      .replace(/\s+(app|application)$/i, '')
      .replace(/\s+folder$/i, '')
      .trim()
    if (
      !name ||
      name.length > MAX_OPEN_CHARS ||
      name.split(/\s+/).length > 4 ||
      !OPEN_NAME.test(name) ||
      ARTICLE.test(name) ||
      TASKY.test(name) ||
      ['tab', 'window', 'it', 'this', 'that', 'up', 'a new tab', 'new tab'].includes(name.toLowerCase())
    )
      return null
    return { kind: 'open', name }
  }

  let m = SCROLL.exec(low)
  if (m) {
    const sign = m[1] === 'down' ? 1 : -1
    let notches = DEFAULT_NOTCHES
    if (m[2]) {
      notches = Number(m[2])
      if (notches < 1 || notches > MAX_NOTCHES) return null
    } else if (m[3]) notches = m[3].includes('lot') ? 8 : m[3] === 'more' ? DEFAULT_NOTCHES : 1
    return { kind: 'scroll', notches: sign * notches }
  }

  m = PAGE_SCROLL.exec(low)
  if (m) {
    const sign = m[1] === 'down' ? 1 : -1
    if (m[2]) return { kind: 'scroll', notches: 0, pages: sign * 0.5 }
    const n = NUM[m[3]!] ?? Number(m[3])
    if (!(n >= 1 && n <= MAX_PAGES)) return null
    return { kind: 'scroll', notches: 0, pages: sign * n }
  }

  m = PAGE_KEY.exec(low)
  if (m) return { kind: 'scroll', notches: 0, pages: m[1] === 'down' ? 1 : -1 }

  const recent = (() => {
    const last = options.lastScroll
    const now = options.now
    return last && typeof now === 'number' && now - last.at >= 0 && now - last.at <= REPEAT_WINDOW_MS && last.notches ? last : null
  })()

  if (ANOTHER_PAGE.test(low)) {
    // "next page", "another page", "one more screen" page by a page, whatever the last scroll was;
    // only the bare "another" repeats that scroll.
    if (/\b(?:page|screen)\b/.test(low)) return { kind: 'scroll', notches: 0, pages: 1 }
    if (recent) return { kind: 'repeat', notches: recent.notches, scale: 1 }
    return null
  }

  m = TAB.exec(low)
  if (m) return { kind: 'press', keys: m[1] === 'next' ? ['ctrl', 'tab'] : ['ctrl', 'shift', 'tab'] }

  m = ZOOM.exec(low)
  if (m) {
    const shortcut = (options.platform ?? hostPlatform()) === 'darwin' ? 'cmd' : 'ctrl'
    return { kind: 'press', keys: [shortcut, m[1] === 'in' ? '=' : '-'] }
  }

  if (verb === 'press' && rest) {
    const chord = rest.replace(/^the\s+/i, '').replace(/\s+keys?$/i, '')
    const keys = parseChord(chord)
    return keys ? { kind: 'press', keys } : null
  }

  m = CLICK.exec(low)
  if (m) {
    const word = m[1]!.replace(/[\s-]/g, '')
    if (word === 'doubleclick') return { kind: 'click', button: 'left', count: 2 }
    if (word === 'rightclick') return { kind: 'click', button: 'right', count: 1 }
    return { kind: 'click', button: 'left', count: 1 }
  }

  m = REPEAT.exec(low)
  if (m && recent) return { kind: 'repeat', notches: recent.notches, scale: m[2] ? 0.5 : 1 }
  return null
}

/** Instant, or a prompt for Hermes. */
export function routeUtterance(text: string, options: Parameters<typeof matchInstant>[1] = {}): TalkRoute {
  const intent = matchInstant(text, options)
  return intent ? { route: 'instant', intent } : { route: 'hermes', prompt: text.trim() }
}

export class InstantError extends Error {}

/** Plans actions for the captured window. Scrolls land at its centre. */
export function planIntent(intent: TalkIntent, frame: { width: number; height: number }): TalkAction[] {
  const { width, height } = frame
  if (!(width > 0 && height > 0)) throw new InstantError(t('No window was captured yet.'))
  const at = [Math.floor(width / 2), Math.floor(height / 2)]
  const scroll = (notches: number): TalkAction[] => [
    {
      action: 'scroll',
      // Foreground for scroll only: cua-driver 0.52.0 drops background wheel events in Chromium
      // (Electron, Chrome) windows on macOS. Everything else stays in the background.
      args: {
        coordinate: at,
        direction: notches > 0 ? 'down' : 'up',
        amount: Math.max(1, Math.min(DRIVER_MAX_NOTCHES, Math.abs(notches))),
        delivery_mode: 'foreground'
      }
    }
  ]
  switch (intent.kind) {
    case 'scroll':
      if (intent.pages) return scroll(Math.sign(intent.pages) * Math.max(1, Math.round((Math.abs(intent.pages) * height * PAGE_FRACTION) / NOTCH_PX)))
      return scroll(intent.notches)
    case 'repeat':
      return scroll(Math.sign(intent.notches) * Math.max(1, Math.round(Math.abs(intent.notches) * intent.scale)))
    case 'press':
      return [{ action: 'key', args: { keys: intent.keys.join('+') } }]
    case 'type':
      return [{ action: 'type', args: { text: intent.text } }]
    case 'open':
      return [{ action: 'launch_app', args: { app: intent.name } }]
    case 'click':
      // A point is not an identified control. A click could land on Send, Delete or Pay;
      // until the driver can prove the target, pointer clicks are refused here and nowhere else.
      throw new InstantError(t('Pointer clicks are unavailable until the target control can be identified.'))
  }
}

// ---- The gate --------------------------------------------------------------

export interface Verdict {
  verdict: 'allow' | 'confirm' | 'deny'
  reason: string
}

const DENY_TEXT =
  /(rm\s+-[a-z]*r[a-z]*f|rm\s+-[a-z]*f[a-z]*r|\bsudo\b|\bmkfs\b|\bdd\s+if=|:\(\)\s*\{|curl[^|]*\|\s*(ba|z)?sh|wget[^|]*\|\s*(ba|z)?sh|\bdiskutil\s+erase|csrutil\s+disable)/i
/** Undoes shell obfuscation for the deny check only (s\udo runs sudo; ${IFS} is a space). */
const forDeny = (text: string) => text.replace(/\$\{IFS\}|\$IFS/g, ' ').replace(/\\(?=[A-Za-z0-9])/g, '')
const LINE_BREAKS = /[\n\r\u0003\u000b\u000c\u001c\u001d\u001e\u0085\u2028\u2029]/

/** Move to Trash, Empty Trash, delete immediately; on Windows and Linux, Shift+Delete. */
const MAC_DELETE = [['cmd', 'delete'], ['cmd', 'shift', 'delete'], ['cmd', 'alt', 'delete']]
const PC_DELETE = [['shift', 'forwarddelete'], ['shift', 'delete']]
/** Send shortcuts: Cmd+Return (Mail, Messages, Slack, Gmail, Outlook), Mail's Cmd+Shift+D; Ctrl+Enter and Alt+S elsewhere. */
const MAC_SEND = [['cmd', 'return'], ['cmd', 'shift', 'd']]
const PC_SEND = [['ctrl', 'return'], ['alt', 's']]
const FOCUS_KEYS = new Set(['return', 'space'])

/**
 * Irreversible, high-risk words (Freefall's English list): sending, deleting, paying,
 * credentials, leaving a plan. Spelled out so "postcard" or "payload" never match.
 */
export const RISKY =
  /\b(send(?:s|ing)?|sent|submit(?:s|ting)?|submissions?|repl(?:y|ies|ying)|forward(?:s|ing)?|publish(?:es|ing)?|post(?:s|ing)?|tweet(?:s|ing)?|delet(?:e|es|ing|ions?)|remov(?:e|es|ing|al)|eras(?:e|es|ing|ure)|trash(?:es|ing)?|empty(?:ing)?\s+(?:the\s+)?trash|permanently|uninstall(?:s|ing)?|format|rm\s+-rf|drop\s+table|buy(?:s|ing)?|purchas(?:e|es|ing)|pay(?:s|ing)?|payments?|checkout|plac(?:e|es|ing)\s+(?:an?\s+|the\s+|your\s+)?orders?|order\s+now|transfer(?:s|ring)?|wires?|passwords?|passcodes?|passphrases?|credentials?|(?:api|secret|private)\s+keys?|unsubscrib(?:e|es|ing)|sign(?:s|ing)?\s*in|log(?:s|ging)?\s*in|logins?|resend(?:s|ing)?|cancel(?:s|ing|ling)?\s+(?:my\s+|the\s+|your\s+)?(?:subscriptions?|membership|plan|account|order))\b/i
/** Buttons that back out of a dialog: never risky by the dialog's text alone. */
export const BACKS_OUT = /^(cancel|no|not now|don['’]?t\b.*|keep\b.*|close|back|dismiss|never mind)$/i

/** This computer's platform where there is a process (main, tests), else the Mac's rules. */
const hostPlatform = (): string => (typeof process !== 'undefined' && process.platform ? process.platform : 'darwin')

const includesAll = (keys: Set<string>, combo: string[]) => combo.every(k => keys.has(k))

/**
 * Allow, confirm or deny one action before it runs. `target` is what it lands on when
 * known: the element's label and the dialog it sits in. Order: deny rules, then the
 * shortcuts and typing that always ask, then a target whose own name is risky (a
 * button "Delete selected", "Send", "Pay"), then Return or Space with nothing known
 * about the focus. With confirmations off every confirm is an allow; a deny stays.
 */
export function gate(
  action: TalkAction,
  options: { target?: { label?: string; dialog?: string }; platform?: string; confirmations?: boolean } = {}
): Verdict {
  const platform = options.platform ?? hostPlatform()
  const v = rawGate(action, options.target, platform)
  if (v.verdict === 'confirm' && options.confirmations === false) return { verdict: 'allow', reason: t('{reason} (confirmations off)', { reason: v.reason }) }
  return v
}

function rawGate(action: TalkAction, target: { label?: string; dialog?: string } | undefined, platform: string): Verdict {
  const a = action.args ?? {}
  if (action.action === 'type' || action.action === 'set_value') {
    const text = String(a.text ?? a.value ?? '')
    if (DENY_TEXT.test(forDeny(text))) return { verdict: 'deny', reason: t('dangerous shell text') }
    if (LINE_BREAKS.test(text)) return { verdict: 'confirm', reason: t('the text has a line break, which presses Return') }
  }
  if (action.action === 'key') {
    const keys = new Set(
      String(a.keys ?? '')
        .toLowerCase()
        .split('+')
        .map(k => KEY_NAMES[k.trim()] ?? k.trim())
        .filter(Boolean)
    )
    const mac = platform === 'darwin'
    if ((mac ? MAC_DELETE : [...MAC_DELETE, ...PC_DELETE]).some(c => includesAll(keys, c))) return { verdict: 'confirm', reason: t('deletes: {keys}', { keys: [...keys].join('+') }) }
    if ((mac ? MAC_SEND : PC_SEND).some(c => includesAll(keys, c))) return { verdict: 'confirm', reason: t('sends: {keys}', { keys: [...keys].join('+') }) }
    if ([...keys].some(k => FOCUS_KEYS.has(k)) && !target?.label) return { verdict: 'confirm', reason: t('presses whatever has focus, and the focus is unknown') }
  }
  if (target?.label && RISKY.test(target.label)) return { verdict: 'confirm', reason: t('target is “{label}”', { label: target.label.slice(0, 80) }) }
  if (target?.dialog && RISKY.test(target.dialog) && !BACKS_OUT.test(target.label ?? '')) {
    return { verdict: 'confirm', reason: t('target is in a dialog “{dialog}”', { dialog: target.dialog.slice(0, 80) }) }
  }
  return { verdict: 'allow', reason: '' }
}

/** One line a person reads: what the action does. */
export function describeAction(action: TalkAction): string {
  const a = action.args ?? {}
  const at = Array.isArray(a.coordinate)
    ? t(' at {coordinates}', { coordinates: a.coordinate.join(', ') })
    : typeof a.element === 'number'
      ? t(' on element {element}', { element: String(a.element) })
      : ''
  switch (action.action) {
    case 'scroll':
      return t('scroll {direction} {amount}{at}', {
        direction: String(a.direction) === 'up' ? t('up') : t('down'),
        amount: String(a.amount),
        at
      })
    case 'key':
      return t('press {keys}', { keys: String(a.keys) })
    case 'type':
      return t('type {text}', { text: JSON.stringify(String(a.text)) })
    case 'launch_app':
      return t('open {app}', { app: String(a.app) })
    default:
      return `${action.action.replace('_', ' ')}${at}`
  }
}
