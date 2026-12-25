/**
 * The bot's hands in the shared browser: what Conduit does for Hermes'
 * `drive_preview` and `annotate_preview` tools, which arrive as `preview.act`
 * requests (src/main/sharedBrowserApp.ts).
 *
 * Two channels reach a page, as in Hermes' own desktop app, and this file is
 * that app's driver (apps/desktop/src/app/chat/right-rail/preview-act.ts and
 * preview-drive.ts, MIT: src/vendor/hermes-preview-act/LICENSE) carried over
 * to a page the main process owns:
 *
 *   - script, to find and to read: the engine (src/vendor/hermes-preview-act)
 *     turns `btn-sign-in` into an element, measures it, lists the page;
 *   - real input, to act: the pointer moves across the page, the button goes
 *     down, keys are pressed, as from a hand. A page can't tell it from the
 *     user's, hover menus open, and focus lands where a click puts it.
 *
 * What's Conduit's own: the user sees a pointer with the bot's name on it
 * and can stop it (Pause, or by using the page: their input comes first);
 * a password or card field's value is never read and never typed by the
 * bot; a press that buys, sends or deletes waits for the user's say
 * (sharedBrowserGuard.ts); and nothing here takes the keyboard from a user
 * typing in the chat.
 *
 * Kept free of Electron so the driver is tested against a page of its own.
 */
import { actInPageCore } from '../vendor/hermes-preview-act/act-in-page'
import { identityKit } from '../vendor/hermes-preview-act/identity'
import { namingKit } from '../vendor/hermes-preview-act/naming'
import type { PreviewActDelta, PreviewActResult, PreviewElementChange } from '../vendor/hermes-preview-act/types'
import { visibilityKit } from '../vendor/hermes-preview-act/visibility'
import { PAUSED } from './sharedBrowserBot'
import { GUARD_PAGE_CHANGED, PAYMENT_FRAME, PRESS_PROBE, pressProbe, severalWords } from './sharedBrowserGuard'
import { watchInPage } from './sharedBrowserWatch'

/** Where the page is scrolled to and how much of it shows, so the bot can tell a move from none. In the page's own pixels. */
export interface HandsView {
  scrollY: number
  scrollX?: number
  /** The whole page's height, and the window's onto it. */
  pageHeight: number
  height: number
  width: number
  atTop: boolean
  atBottom: boolean
  /** The refs on screen now, in page order (after a look or a scroll), and how many more there are past the list. */
  inView?: string[]
  inViewMore?: number
  /** Where the bot's pointer rests, once it has been somewhere. */
  pointer?: { x: number; y: number }
}

/** The engine's answer, with what Conduit adds so an action that only moves or points can be checked. */
export type HandsResult = PreviewActResult & {
  view?: HandsView
  /** A scroll: how far it went (down is positive), what scrolled, and whether the wheel did it or script had to. */
  scrolled?: { by: number; of: string; how: 'wheel' | 'script' | 'frame' }
  /** A hover: whether the page has the pointer over the target, and what is under the pointer. */
  hovering?: boolean
  under?: string
  /** A hover: how long the page was watched, from the pointer's coming to rest, for something to appear. */
  watchedMs?: number
  /** A jump to the top or the bottom: how many times the page was sent there before it stayed, or the wait ran out. */
  jumps?: number
  /** A jump to the bottom of a page that loaded more as it got there: its height before and after. */
  grew?: { from: number; to: number }
}

/** One real input event, in the page's own pixels. */
export type HandsInput =
  | { type: 'mouseMove'; x: number; y: number }
  | { type: 'mouseDown' | 'mouseUp'; x: number; y: number; button: 'left'; clickCount: number }
  | { type: 'mouseWheel'; x: number; y: number; deltaX: number; deltaY: number }
  | { type: 'keyDown' | 'keyUp' | 'char'; keyCode: string; modifiers?: string[] }

/**
 * Two looks at a page, one after the other, as the one look they add up to: the first showed nothing new
 * (a hover still waiting for its card), so what it said had changed or gone still has, as of the second.
 * Put into the page as source, so it names nothing it isn't handed.
 */
export function addUpLooks(before: PreviewActDelta, now: PreviewActDelta): PreviewActDelta {
  const gone: Record<string, boolean> = {}
  for (const ref of now.removed || []) gone[ref] = true
  const changed: Record<string, PreviewElementChange> = {}
  const order: string[] = []
  for (const list of [before.changed || [], now.changed || []]) {
    for (const change of list) {
      if (!changed[change.ref]) order.push(change.ref)
      // A later change to the same thing adds to the earlier one: each names only what moved.
      changed[change.ref] = Object.assign({}, changed[change.ref], change)
    }
  }
  const changes = order.filter(ref => !gone[ref]).map(ref => changed[ref])
  // A thing that went in one look and is back in the next is named as added, not as both.
  const back: Record<string, boolean> = {}
  for (const element of now.added || []) back[element.ref] = true
  const removed = (before.removed || []).filter(ref => !back[ref]).concat(now.removed || [])
  const rebound: string[] = []
  for (const ref of (before.rebound || []).concat(now.rebound || [])) if (!gone[ref] && rebound.indexOf(ref) < 0) rebound.push(ref)
  const sum: PreviewActDelta = {}
  if (now.added && now.added.length) sum.added = now.added
  if (changes.length) sum.changed = changes
  if (removed.length) sum.removed = removed
  if (rebound.length) sum.rebound = rebound
  if (typeof now.same === 'number') sum.same = now.same
  return sum
}

/**
 * An input event as the page's window takes it: in the window's pixels (a zoomed page's own are smaller or
 * larger), and for the pointer, with where that is on the screen and how far a move came, as a real mouse
 * says. Without them every event of the bot's read as at the screen's corner, having moved nowhere.
 */
export function realInput(event: HandsInput, zoom: number, origin: { x: number; y: number } | null, last: { x: number; y: number } | null): HandsInput & { globalX?: number; globalY?: number; movementX?: number; movementY?: number } {
  if (!('x' in event)) return event
  const x = Math.round(event.x * zoom)
  const y = Math.round(event.y * zoom)
  const placed = { ...event, x, y, ...(origin ? { globalX: Math.round(origin.x + x), globalY: Math.round(origin.y + y) } : {}) }
  return event.type === 'mouseMove' && last ? { ...placed, movementX: x - last.x, movementY: y - last.y } : placed
}

/** A requested hard reload, tied to the navigation started while it was issued. */
export interface HandsReload {
  document(): number | undefined
  failed(): boolean
}

/** A page the hands can use. */
export interface HandsPage {
  /** Runs script in the page, for its value. */
  run(code: string): Promise<unknown>
  /** Sends one real input event. */
  send(event: HandsInput): void
  /** The page takes the keys, as when clicked into, unless the user is typing elsewhere in the app. */
  focus(): void
  /** How many times this tab has started for another page: a change under an action is a page that went somewhere. */
  loads(): number
  /** Whether the tab's page is still coming in. */
  loading(): boolean
  /** How many requests the page has out that could still change it (sharedBrowserTraffic.ts); left out where nothing counts them. */
  busy?(): number
  /** Where the bot's pointer was left on this page. */
  pointer: { x: number; y: number; placed: boolean }
  mac: boolean
  /** The bot's name, on its pointer. */
  who: string
  /** Files put into the page's file fields, with no file picker for anyone to answer (sharedBrowserFiles.ts); left out where a page can't take them. */
  files?: HandsFiles
  /** One guest-only, cache-bypassing reload for a pre-input locate failure; false once used or if the guest changed. */
  recoverUnanswered?(): boolean
  /** The document this tab currently shows; undefined when the guest was replaced or destroyed. */
  document?(): number | undefined
  /** Whether this page's guest is closed or replaced: nothing in it can be read or confirmed any more. */
  gone?(): boolean
  /** Requests a cache-bypassing reload of the page it has (a page that came from a POST keeps its data) and keeps its navigation identity. */
  reload?(): HandsReload
  /** Whether that document is in and the tab has finished loading it. */
  ready?(): boolean
}

/**
 * How the bot's files go into a page: straight into a file field, or into
 * the file picker a press on the page opens, caught before it shows.
 */
export interface HandsFiles {
  /** Puts `files` (paths on this computer) into the file field the last look found (holder.uploadField). */
  toField(files: string[]): Promise<void>
  /**
   * Runs `press` with the page's file picker caught from when it calls `arm`, just before its click goes in (so a
   * picker the user opens while the bot waits on their say shows as ever): a picker opened within `waitMs` never
   * shows, and takes `files` in its place ('set'), or none when it takes one file and these are more ('one-only').
   * 'none' when no picker opened, or when `signal` stopped the action (a picker opened since is the user's).
   */
  byPicker(press: (arm: () => Promise<void>) => Promise<HandsResult>, waitMs: number, files: string[], signal?: AbortSignal): Promise<{ result: HandsResult; picker: 'set' | 'one-only' | 'none' }>
}

/** Why an action in flight stops. */
export type StopReason = 'user' | 'paused' | 'cancelled' | 'gone'

export type HandsVerb = 'elements' | 'click' | 'hover' | 'type' | 'scroll' | 'press' | 'strobe' | 'pin' | 'hold' | 'unpin' | 'upload'
export type NavVerb = 'back' | 'forward' | 'reload'

export interface HandsAction {
  kind: HandsVerb
  ref?: string
  selector?: string
  text?: string
  key?: string
  submit?: boolean
  amount?: number
  to?: 'top' | 'bottom'
  max?: number
  full?: boolean
  allowShortcut?: boolean
  /** An upload: the files it puts in, copied to this computer (the bot names them by their paths on the host, in `text`). */
  files?: string[]
}

/** What a press's `text` says to allow a printable key on the page itself, where `allow_shortcut` didn't arrive. */
export const ALLOW_SHORTCUT_TEXT = 'allow_shortcut'

const VERBS: readonly HandsVerb[] = ['elements', 'click', 'hover', 'type', 'scroll', 'press', 'strobe', 'pin', 'hold', 'unpin', 'upload']
const NAVS: readonly NavVerb[] = ['back', 'forward', 'reload']

const text = (value: unknown): string | undefined => (typeof value === 'string' && value ? value : undefined)
const whole = (value: unknown): number | undefined => (typeof value === 'number' && Number.isFinite(value) ? Math.trunc(value) : undefined)

/** A request's action, as Hermes sends it (tools/drive_preview_tool.py, tools/annotate_preview_tool.py). */
export function actionFrom(params: Record<string, unknown>): { nav: NavVerb } | { action: HandsAction } | { error: string } {
  const verb = typeof params.action === 'string' ? params.action.trim().toLowerCase() : ''
  const nav = NAVS.find(candidate => candidate === verb)
  if (nav) return { nav }
  const kind = VERBS.find(candidate => candidate === verb)
  if (!kind) return { error: `Conduit’s shared browser doesn’t know the action “${verb.slice(0, 40)}”.` }
  const action: HandsAction = { kind }
  const ref = text(params.ref)?.trim()
  const selector = text(params.selector)?.trim()
  if (ref) action.ref = ref
  if (selector) action.selector = selector
  if (typeof params.text === 'string') action.text = params.text
  if (text(params.key)) action.key = text(params.key)
  if (params.submit === true) action.submit = true
  if (params.full === true) action.full = true
  // Some Hermes versions drop allow_shortcut on the way here (their inline dispatch names only some of the
  // tool's fields), so the refusal offers a field every version carries: text, which a press has no use for.
  if (params.allow_shortcut === true || (kind === 'press' && params.text === ALLOW_SHORTCUT_TEXT)) action.allowShortcut = true
  if (whole(params.amount) !== undefined) action.amount = whole(params.amount)
  if (whole(params.max) !== undefined) action.max = whole(params.max)
  if (params.to === 'top' || params.to === 'bottom') action.to = params.to
  return { action }
}

/** Keys by the names a page knows them by, as the input channel names them. */
const KEY_NAMES: Record<string, string> = {
  arrowup: 'Up',
  arrowdown: 'Down',
  arrowleft: 'Left',
  arrowright: 'Right',
  up: 'Up',
  down: 'Down',
  left: 'Left',
  right: 'Right',
  enter: 'Enter',
  return: 'Enter',
  escape: 'Escape',
  esc: 'Escape',
  tab: 'Tab',
  backspace: 'Backspace',
  delete: 'Delete',
  del: 'Delete',
  home: 'Home',
  end: 'End',
  pageup: 'PageUp',
  pagedown: 'PageDown',
  space: 'Space',
  spacebar: 'Space',
  ' ': 'Space'
}

export interface PressedKey {
  keyCode: string
  modifiers?: string[]
  /** It types something (a character, Enter, a space): a `char` goes with it. */
  types: boolean
  /** One printable character, which on the page itself is a shortcut. */
  printable: boolean
}

/**
 * A key the bot asked to press: one key, or Shift with one. Other chords
 * (Control, Alt, Command) aren't pressed: those are the browser's and the
 * computer's own keys.
 */
export function pressedKey(raw: string): PressedKey | { error: string } {
  const parts = raw.length > 1 ? raw.split('+').map(part => part.trim()) : [raw]
  const key = parts.pop() ?? ''
  const held = parts.map(part => part.toLowerCase())
  if (!key || held.some(part => part !== 'shift')) return { error: `“${raw.slice(0, 30)}” isn’t a key the shared browser presses: one key, or Shift with one.` }
  const modifiers = held.length ? { modifiers: ['shift'] } : {}
  if ([...key].length === 1 && key !== ' ') return { keyCode: key, ...modifiers, types: true, printable: true }
  const named = KEY_NAMES[key.toLowerCase()] ?? (/^f([1-9]|1[0-2])$/i.test(key) ? key.toUpperCase() : null)
  if (!named) return { error: `“${raw.slice(0, 30)}” isn’t a key the shared browser knows. Use a name like Enter, Escape, Tab, ArrowDown, or one character.` }
  return { keyCode: named === 'Space' ? ' ' : named, ...modifiers, types: named === 'Enter' || named === 'Space', printable: false }
}

// --- In the page -------------------------------------------------------------

/**
 * A field whose value the bot neither reads nor types: a password, a one-time
 * code, a card's number, date or security code. Page script, by the field's
 * own markup.
 */
export const SECRET_KIND = `function (el) {
    if (!el || el.tagName !== 'INPUT') { return ''; }
    var type = (el.getAttribute('type') || '').toLowerCase();
    if (type === 'password') { return 'password'; }
    var auto = ' ' + (el.getAttribute('autocomplete') || '').toLowerCase() + ' ';
    if (/ (current-password|new-password|one-time-code) /.test(auto)) { return 'password'; }
    var named = ((el.getAttribute('name') || '') + ' ' + (el.id || '')).toLowerCase();
    // A field the code goes in, by name (email_otp, sms_code); not one the code is sent to (otp-email, mfa-phone).
    if (!(/(otp|totp|mfa|2fa)[_.-]?(e.?mail|phone|mobile|address)/.test(named) && !/(code|password|pin)/.test(named))
        && /(^|[^a-z0-9])(otp|totp|mfa|2fa|passcode|one.?time.?(code|password)|verification.?code|auth(entication)?.?code|security.?pin|(sms|email|login|text|verify|confirmation|recovery|backup).?codes?)([^a-z0-9]|$)/.test(named)) { return 'password'; }
    if (/ cc-(number|csc|exp|exp-month|exp-year) /.test(auto)) { return 'card'; }
    var hint = ((el.getAttribute('name') || '') + ' ' + (el.id || '')).toLowerCase();
    if (/card.?(number|num|no)\\b|cardnumber|\\bcc.?(number|num)\\b|\\bcvc\\b|\\bcvv\\b|\\bcsc\\b|security.?code/.test(hint)) { return 'card'; }
    return '';
  }`

/** Where the page keeps what a look hid, to show it again: a name no page uses. */
const LOOK_HELD = '__conduitLookHeld'

/**
 * Before a look's picture: a filled secret field's characters made see-through and a payment form's frame
 * hidden, so the picture shows the bot no more than the page's words do (the same fields: SECRET_KIND).
 * Waits for the page to draw that, then answers how many it hid. SHOW_SECRETS puts them back.
 */
export const HIDE_SECRETS = `(function () {
  var secretKind = ${SECRET_KIND};
  var PAYMENT_FRAME = ${PAYMENT_FRAME};
  // Kept where SHOW_SECRETS finds it before anything is hidden, so a hide that stops halfway is still put back.
  var held = [];
  try { Object.defineProperty(window, '${LOOK_HELD}', { value: held, configurable: true }); } catch (err) { return Promise.reject(err); }
  var hide = function (el, prop, value) {
    held.push([el, prop, el.style.getPropertyValue(prop), el.style.getPropertyPriority(prop)]);
    el.style.setProperty(prop, value, 'important');
  };
  var hideIn = function (doc) {
    var inputs = doc.querySelectorAll('input');
    for (var i = 0; i < inputs.length && i < 400; i++) {
      if (inputs[i].value && secretKind(inputs[i])) { hide(inputs[i], 'color', 'transparent'); hide(inputs[i], '-webkit-text-fill-color', 'transparent'); }
    }
    var frames = doc.querySelectorAll('iframe');
    for (var j = 0; j < frames.length && j < 60; j++) {
      var host = '';
      try { host = new URL(frames[j].src || 'about:blank', location.href).hostname; } catch (err) { host = ''; }
      if (host && PAYMENT_FRAME.test(host)) { hide(frames[j], 'visibility', 'hidden'); continue; }
      // A frame of the page's own (same origin): its fields too. One the page can't reach is left as it is.
      var inner = null;
      try { inner = frames[j].contentDocument; } catch (err) { inner = null; }
      if (inner && inner !== doc) { hideIn(inner); }
    }
    // A component's open shadow root: the hands reach fields there (desktop#1617), so the picture hides them too.
    var all = doc.querySelectorAll('*');
    for (var k = 0; k < all.length; k++) { if (all[k].shadowRoot) { hideIn(all[k].shadowRoot); } }
  };
  hideIn(document);
  return new Promise(function (done) {
    var answered = function () { done(held.length); };
    requestAnimationFrame(function () { requestAnimationFrame(answered); });
    setTimeout(answered, 300);
  });
})()`

/** After a look's picture: what HIDE_SECRETS hid, as it was. */
export const SHOW_SECRETS = `(function () {
  var held = window['${LOOK_HELD}'] || [];
  for (var i = 0; i < held.length; i++) {
    if (held[i][2]) { held[i][0].style.setProperty(held[i][1], held[i][2], held[i][3]); } else { held[i][0].style.removeProperty(held[i][1]); }
  }
  delete window['${LOOK_HELD}'];
  return held.length;
})()`

let engine: string | null = null

/**
 * The engine as one expression, `function (doc, holder, action)`, with two
 * things changed around it (not in it): a secret field has no value and is
 * never named after one, and what has scrolled out above the window is still
 * on the page (the engine as it comes drops every ref above the fold once
 * the page has scrolled, as if it were hidden). Needs `secretKind` in scope.
 *
 * And one thing in what it is handed for the page: the engine lists the first `INVENTORY_MAX` controls it
 * meets, in the page's order, so on a page with more it never saw what was further down, however far the
 * page was scrolled, and a card a hover brought up at the page's end was not in the hover's answer (the
 * Windows check of desktop#917 on a Wikipedia article, 2026-11-30: the preview card showed, and the answer
 * had the next nine citation links instead). On such a page it meets what is on screen first. `ENGINE_READS`
 * is all it reads of the page, so that is all it is handed.
 *
 * What it is handed for the page also reaches into the page's open shadow roots, which `querySelectorAll`
 * never enters: a page built of web components (Google's, desktop#1617) has every control inside one, so the
 * look found nothing while the page's words read fine. A control there is visible by the same tests, with
 * what is under its middle found through the shadow roots it sits in. And a look that finds nothing on a page
 * that has finished loading says so, and says when what it shows is inside frames, which the hands can't
 * reach into yet, instead of the engine's "may still be loading".
 */
export const INVENTORY_MAX = 120
export const ENGINE_READS = ['contains', 'defaultView', 'location', 'querySelector', 'querySelectorAll', 'title']
/** The engine's note for a look that found nothing, which a page that has finished loading doesn't keep. */
export const ENGINE_EMPTY = 'No interactive elements found — the page may still be loading.'
/** A loaded page whose look found nothing, with frames on it (desktop#1617). */
export const IN_FRAMES = 'Nothing on the page itself can be clicked or typed into, and it has finished loading: what it shows is inside frames, pages of their own within this one, and the hands can’t list or press anything inside a frame yet. Ask the user to do this step.'
/** A loaded page whose look found nothing, and no frames (desktop#1617). */
export const NOTHING_HERE = 'Nothing on this page can be clicked or typed into, and it has finished loading. Something that looks like a control here is drawn in a way the hands can’t reach (a closed component or a canvas): ask the user to do this step.'
export const LIST_FULL = `This lists ${INVENTORY_MAX} controls, the most a look holds, and the page has more: those on screen come first, so scroll to bring others into the list. A ref that left the list is still on the page.`
export function engineSource(): string {
  engine ??= `(function (doc, holder, action) {
  holder.wide = false;
  var naming = (${namingKit.toString()})(doc);
  var plainValue = naming.valueOf;
  var plainLabel = naming.labelOf;
  naming.valueOf = function (el) { return secretKind(el) ? '' : plainValue(el); };
  naming.labelOf = function (el) {
    var kind = secretKind(el);
    var label = plainLabel(el);
    if (!kind) { return label; }
    var held = el.getAttribute('value');
    return !label || (held && label === naming.clamp(held, 80)) ? (kind === 'card' ? 'card field' : 'password') : label;
  };
  var visibility = (${visibilityKit.toString()})(doc, doc.defaultView);
  var plainVisible = visibility.visible;
  // A shadow root's host, so a walk up from a control inside a component goes on past it.
  var above = function (node) { return node.parentNode || node.host || null; };
  var holds = function (outer, inner) {
    for (var n = inner; n; n = above(n)) { if (n === outer) { return true; } }
    return false;
  };
  var inShadow = function (el) { var root = el.getRootNode ? el.getRootNode() : doc; return root !== doc && !!root.host; };
  // The engine's test for a control in a shadow root, which it can't make: its closest() and the page's
  // elementFromPoint both stop at the component's edge, so the control looked buried under its own host.
  var shadowVisible = function (el) {
    if (!visibility.shown(el)) { return false; }
    for (var n = el; n; ) {
      if (n.closest && n.closest('[aria-hidden="true"], [inert]')) { return false; }
      var root = n.getRootNode ? n.getRootNode() : null;
      n = root && root.host ? root.host : null;
    }
    var view = doc.defaultView;
    var rect = el.getBoundingClientRect();
    if (rect.width < 3 || rect.height < 3) { return false; }
    if (rect.bottom <= 0 || rect.right <= 0) { return !!view && rect.bottom + view.scrollY > 0 && rect.right + view.scrollX > 0; }
    var x = rect.left + rect.width / 2;
    var y = rect.top + rect.height / 2;
    if (!view || typeof doc.elementFromPoint !== 'function' || x < 0 || y < 0 || x >= view.innerWidth || y >= view.innerHeight) { return true; }
    var over = doc.elementFromPoint(x, y);
    while (over && over.shadowRoot && typeof over.shadowRoot.elementFromPoint === 'function') {
      var deeper = over.shadowRoot.elementFromPoint(x, y);
      if (!deeper || deeper === over) { break; }
      over = deeper;
    }
    return !!over && (holds(el, over) || holds(over, el));
  };
  visibility.visible = function (el) {
    if (inShadow(el)) { return shadowVisible(el); }
    if (plainVisible(el)) { return true; }
    var view = doc.defaultView;
    if (!view) { return false; }
    var rect = el.getBoundingClientRect();
    // Scrolled out above or to the left is still on the page; placed off the page itself is hidden.
    if (!(rect.bottom <= 0 || rect.right <= 0) || rect.bottom + view.scrollY <= 0 || rect.right + view.scrollX <= 0) { return false; }
    if (rect.width < 3 || rect.height < 3) { return false; }
    return visibility.shown(el) && !el.closest('[aria-hidden="true"], [inert]');
  };
  var kit = { naming: naming, identity: (${identityKit.toString()})(naming), visibility: visibility };
  // The page's open shadow roots, nested ones too, found once a call.
  var roots = null;
  var shadowRoots = function () {
    if (roots) { return roots; }
    roots = [];
    var walk = function (root) {
      var all = root.querySelectorAll('*');
      for (var i = 0; i < all.length; i++) {
        var inner = all[i].shadowRoot;
        if (inner) { roots.push(inner); walk(inner); }
      }
    };
    walk(doc);
    return roots;
  };
  var deepAll = function (selector) {
    var found = doc.querySelectorAll(selector);
    var inner = shadowRoots();
    if (!inner.length) { return found; }
    var all = Array.prototype.slice.call(found);
    for (var i = 0; i < inner.length; i++) { all = all.concat(Array.prototype.slice.call(inner[i].querySelectorAll(selector))); }
    return all;
  };
  var page = {
    contains: function (node) { return doc.contains(node) || (!!node && node.isConnected === true && node.getRootNode({ composed: true }) === doc); },
    get defaultView() { return doc.defaultView; },
    get location() { return doc.location; },
    get title() { return doc.title; },
    querySelector: function (selector) {
      var el = doc.querySelector(selector);
      var inner = el ? [] : shadowRoots();
      for (var i = 0; !el && i < inner.length; i++) { el = inner[i].querySelector(selector); }
      return el;
    },
    querySelectorAll: function (selector) {
      var all = deepAll(selector);
      var view = doc.defaultView;
      if (all.length <= ${INVENTORY_MAX} || !view) { return all; }
      // More than a look holds: only then can the list have left any out, and only then is it put in this order.
      var near = [];
      var far = [];
      var shown = 0;
      for (var i = 0; i < all.length; i++) {
        var el = all[i];
        if (!visibility.visible(el)) { continue; }
        // A control with neither a label nor a value is not addressable in prose; the look leaves it out of its count,
        // but the overlay still outlines it.
        if (naming.labelOf(el) || naming.valueOf(el)) { shown++; }
        var r = el.getBoundingClientRect();
        (r.width > 0 && r.height > 0 && r.bottom > 0 && r.top < view.innerHeight && r.right > 0 && r.left < view.innerWidth ? near : far).push(el);
      }
      // Only what a look could list counts: hidden and unlabelled candidates never scroll into it.
      if (shown > ${INVENTORY_MAX}) { holder.wide = true; }
      return near.concat(far);
    }
  };
  var result = (${actInPageCore.toString()})(page, holder, action, kit);
  if (result && result.note === ${JSON.stringify(ENGINE_EMPTY)} && doc.readyState === 'complete') {
    var frames = 0;
    var boxes = deepAll('iframe, frame, embed, object');
    for (var f = 0; f < boxes.length; f++) {
      var box = boxes[f].getBoundingClientRect();
      if (box.width >= 40 && box.height >= 40 && visibility.shown(boxes[f])) { frames++; }
    }
    result.note = frames ? ${JSON.stringify(IN_FRAMES)} : ${JSON.stringify(NOTHING_HERE)};
  }
  return result;
})`
  return engine
}

/** The most refs a result names as on screen. */
const IN_VIEW_MAX = 40
/** How often a hover that has shown nothing yet is looked at again. */
const HOVER_LOOK_MS = 250
/** How long a jump to the page's top or bottom is sent again for, while the page keeps moving under it. */
const END_CHASE_MS = 4_000
/** How much taller a page is before it counts as having loaded more. */
const GREW_PX = 40

/** The end of the page a scroll jumps to, when that is what it is. */
function endOf(action: HandsAction): 'top' | 'bottom' | null {
  return action.kind === 'scroll' && !action.ref && !action.selector && (action.to === 'top' || action.to === 'bottom') ? action.to : null
}

/** Said after a jump to the bottom of a page that loaded more as it got there. */
export const bottomGrew = (from: number, to: number): string =>
  `More loaded as the page reached its bottom (its height went from ${from} to ${to}), so this is not its end: view.atBottom says where it is now. What shows is the newest it has loaded. Send it to the bottom again for more; a page like this may have no end.`
export const TOP_MOVED = 'The page moved after it was sent to the top: it is at view.scrollY now, not at the top. It loads as it scrolls; send it again.'
/** Said by the chase before the look that follows it; the look can show the page did reach the bottom after all. */
export const BOTTOM_MOVED = 'The page kept moving as it was sent to the bottom'
/** How often a scroll is looked at to see whether it has come to rest, and for how many looks at most. */
const SCROLL_REST_MS = 60
const SCROLL_REST_TURNS = 15

let watch: string | null = null

export const FRAME_WAIT_MS = 350
export const FRAME_UNANSWERED = 'Preview animation frame did not answer.'

/** What every script below starts with: the engine, the marks, and the helpers they share. */
function preamble(who: string): string {
  watch ??= watchInPage.toString()
  return `  var w = window;
  var holder = w.__conduitActHolder || (w.__conduitActHolder = {});
  var secretKind = ${SECRET_KIND};
  var pressProbe = ${PRESS_PROBE};
  var engine = ${engineSource()};
  var act = function (a) { return engine(document, holder, a); };
  var watchFn = (${watch});
  var watch = function (stage, text) {
    try { watchFn(document, holder, stage, text, ${JSON.stringify(who)}); } catch (err) {}
  };
  var wait = function (ms) { return new Promise(function (resolve) { setTimeout(resolve, ms); }); };
  // The element with the keys, inside the component that has them: the page's activeElement names only its host.
  var deepActive = function () {
    var a = document.activeElement;
    while (a && a.shadowRoot && a.shadowRoot.activeElement) { a = a.shadowRoot.activeElement; }
    return a;
  };
  // A short name for an element, as the bot's results say it. Never a field's value.
  var nameOf = function (el) {
    if (!el || !el.tagName) { return ''; }
    if (el === document.body || el === document.documentElement) { return 'the page'; }
    var label = '';
    try {
      label = el.getAttribute('aria-label') || el.getAttribute('title') || el.getAttribute('alt') || el.getAttribute('placeholder') || el.innerText || el.textContent || '';
    } catch (err) {}
    label = String(label).replace(/\\s+/g, ' ').trim();
    if (label.length > 60) { label = label.slice(0, 59) + '\u2026'; }
    return el.tagName.toLowerCase() + (label ? ' "' + label + '"' : '');
  };
  // Where the page is scrolled to and how much of it shows; with refs, which of the bot's refs are on screen.
  var viewOf = function (refs) {
    var sc = document.scrollingElement || document.documentElement;
    var h = window.innerHeight;
    var wd = window.innerWidth;
    var y = Math.round(sc.scrollTop);
    var room = Math.max(0, sc.scrollHeight - sc.clientHeight);
    var out = { scrollY: y, pageHeight: sc.scrollHeight, height: h, width: wd, atTop: y <= 0, atBottom: y >= room - 1 };
    if (sc.scrollLeft) { out.scrollX = Math.round(sc.scrollLeft); }
    if (refs) {
      var seen = [];
      var more = 0;
      var book = holder.book || [];
      for (var i = 0; i < book.length; i++) {
        var r = book[i].el.getBoundingClientRect();
        if (r.width > 0 && r.height > 0 && r.bottom > 0 && r.top < h && r.right > 0 && r.left < wd) {
          if (seen.length < ${IN_VIEW_MAX}) { seen.push(book[i].ref); } else { more++; }
        }
      }
      out.inView = seen;
      if (more) { out.inViewMore = more; }
    }
    return out;
  };
  // Waits for scrolling to come to rest: a wheel and a keyed scroll both glide for a moment after the input.
  var scrollRest = function (extra) {
    return new Promise(function (resolve) {
      var sc = document.scrollingElement || document.documentElement;
      var read = function () { return sc.scrollTop + sc.scrollLeft + (extra && extra.isConnected ? extra.scrollTop : 0); };
      var last = read();
      var same = 0;
      var turns = 0;
      var tick = function () {
        var now = read();
        turns++;
        if (now === last) { same++; } else { same = 0; last = now; }
        if (same >= 2 || turns >= ${SCROLL_REST_TURNS}) { return resolve(); }
        setTimeout(tick, ${SCROLL_REST_MS});
      };
      setTimeout(tick, ${SCROLL_REST_MS});
    });
  };
  // Sits out a scroll, so the pointer is aimed at a target that has stopped moving.
  var restAfterScroll = function () {
    return new Promise(function (resolve, reject) {
      var sc = document.scrollingElement || document.documentElement;
      var x0 = sc ? sc.scrollLeft : 0;
      var y0 = sc ? sc.scrollTop : 0;
      var done = false;
      var frameSeen = false;
      var frame;
      var finish = function () {
        if (done) { return; }
        done = true;
        document.removeEventListener('scrollend', finish, true);
        clearTimeout(timer);
        if (frame !== undefined) { cancelAnimationFrame(frame); }
        if (!frameSeen) { return reject(new Error(${JSON.stringify(FRAME_UNANSWERED)})); }
        resolve();
      };
      // Arm BEFORE requesting a frame: hidden/stalled guests may never paint,
      // even though synchronous reads and JS timers still run. Never send input
      // using coordinates whose rendered position was not confirmed.
      var timer = setTimeout(finish, ${FRAME_WAIT_MS});
      frame = requestAnimationFrame(function () {
        if (done) { return; }
        frameSeen = true;
        // The frame came: what's left is the scroll's own settling, given the
        // same time from here as before the frame deadline existed.
        clearTimeout(timer);
        if (!sc || (sc.scrollLeft === x0 && sc.scrollTop === y0)) { return finish(); }
        timer = setTimeout(finish, ${FRAME_WAIT_MS});
        document.addEventListener('scrollend', finish, true);
      });
    });
  };`
}

const script = (who: string, body: string): string => `(function () {\n${preamble(who)}\n${body}\n})()`

/** Brings the target on screen, puts the pointer's ring on it, and says where it came to rest. */
function locateScript(who: string, action: HandsAction, focus: boolean, press: PressKey | null = null, looksOnly = false): string {
  const locate = { focus, kind: 'locate', ref: action.ref, selector: action.selector }
  // What the guard's probe hears of the words typed first: none, one word, or several.
  const typing = action.kind === 'type' ? (severalWords(action.text ?? '') ? 2 : 1) : 0
  if (keysWhereTheyAre(action)) {
    // A key for the page itself: a field that had the keys gives them up, as when a hand clicks beside it.
    // With no target at all it goes where the keys already are. A key that will be refused only looks: the
    // field keeps the keys it had.
    return script(
      who,
      `  var locate = null;
  var el = deepActive();
  if (${JSON.stringify(!!action.selector)} && el && el !== document.body) {
    if (${JSON.stringify(looksOnly)}) { el = document.body; }
    else if (el.blur) { el.blur(); el = deepActive(); }
  }
  if (!el || el === document.documentElement) { el = document.body; }
  holder.aimed = el;
  var tag = el.tagName || '';
  var best = {
    acted: 'looking at ' + nameOf(el),
    success: true,
    tag: tag,
    typable: tag === 'TEXTAREA' || tag === 'INPUT' || el.isContentEditable === true
  };
  best.secret = secretKind(el);
  ${press === null ? '' : `try { best.press = pressProbe(el, ${JSON.stringify(press)}, 0); } catch (err) {}`}
  return Promise.resolve(JSON.stringify(best));`
    )
  }
  return script(
    who,
    `  var locate = ${JSON.stringify(locate)};
  var found = act(locate);
  if (!found.success) { return Promise.resolve(JSON.stringify(found)); }
  watch('aim');
  // A witness for the real input about to arrive: a press that never reached the page isn't told as one that did.
  w.__conduitHit = null;
  document.addEventListener('pointerdown', function (e) {
    w.__conduitHit = { tag: e.target && e.target.tagName ? e.target.tagName : '?' };
  }, { capture: true, once: true });
  return restAfterScroll().then(function () {
    var settled = act(locate);
    var best = settled.success ? settled : found;
    watch('aim');
    var at = best.point;
    if (at && (at.x < 0 || at.y < 0 || at.x > window.innerWidth || at.y > window.innerHeight)) {
      return JSON.stringify({
        error: 'That element is still off-screen after scrolling to it, so it is hidden rather than clickable. Call elements again for what is really on the page.',
        success: false
      });
    }
    best.secret = secretKind(holder.aimed);
    // What the press is about to land on, for the guard. Left out when it can't be told, which is asked about as any press.
    ${press === null ? '' : `try { best.press = pressProbe(holder.aimed, ${JSON.stringify(press)}, ${typing}); } catch (err) {}`}
    return JSON.stringify(best);
  });`
  )
}

/** After the click: the field aimed at must be the one with the keys, or what's typed goes to the page. */
function focusProbeScript(who: string): string {
  return script(
    who,
    `  var aimed = holder.aimed;
  var active = deepActive();
  var tag = aimed && aimed.tagName ? aimed.tagName : '';
  var editable = !!(aimed && (aimed.isContentEditable === true || tag === 'INPUT' || tag === 'TEXTAREA'));
  return Promise.resolve(JSON.stringify({
    focused: editable && active === aimed,
    secret: secretKind(active),
    success: true,
    tag: active && active.tagName ? active.tagName : ''
  }));`
  )
}

/** How long the field with the keys is, and whether it has a selection to replace. */
const FIELD_STATE_SCRIPT = `(function () {
    try {
      var el = document.activeElement; while (el && el.shadowRoot && el.shadowRoot.activeElement) { el = el.shadowRoot.activeElement; }
      if (!el) { return JSON.stringify({ success: true, field: false, len: -1 }); }
      var value = '';
      var hasStart = false;
      try {
        if (el.value !== undefined) { value = String(el.value || ''); }
        else if (el.isContentEditable) { value = el.textContent || ''; }
      } catch (e) {}
      try { hasStart = typeof el.selectionStart === 'number'; } catch (e) {}
      return JSON.stringify({ success: true, field: hasStart, len: value.length });
    } catch (err) {
      return JSON.stringify({ success: false });
    }
  })()`

/** Sets the field with the keys through its own setter: for a mask that refills as it's cleared. */
function directSetScript(value: string): string {
  const literal = JSON.stringify(value)
  return `(function () {
    try {
      var el = document.activeElement; while (el && el.shadowRoot && el.shadowRoot.activeElement) { el = el.shadowRoot.activeElement; }
      if (!el) { return JSON.stringify({ success: false, error: 'no focused field' }); }
      var setVal = null;
      if (el.tagName === 'TEXTAREA') { setVal = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set; }
      else if (el.tagName === 'INPUT') { setVal = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; }
      if (setVal) { setVal.call(el, ${literal}); }
      else if ('value' in el) { el.value = ${literal}; }
      else if (el.isContentEditable) { el.textContent = ${literal}; }
      else { return JSON.stringify({ success: false, error: 'not a text field' }); }
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
      return JSON.stringify({ success: true });
    } catch (err) {
      return JSON.stringify({ success: false, error: String(err) });
    }
  })()`
}

/**
 * Marks the press, lets the page answer it, and reads the page again, with where it is scrolled to. For a
 * hover (`at`, the pointer): whether the page has the pointer over the target, and what is under it.
 *
 * A hover that shows nothing new at the first look is looked at again until `untilMs` after the pointer
 * came to rest: a card or a menu that opens on hover often waits a moment and then fetches what it shows
 * (Eric's bot, 2026-11-30: a profile card "never rendered", when the answer had come back before it could).
 * The looks in between are added up, so the answer's delta is still everything since the bot's last look.
 */
function finishScript(who: string, settleMs: number, at: { x: number; y: number } | null = null, untilMs = 0): string {
  return script(
    who,
    `  watch('strike');
  var at = ${JSON.stringify(at)};
  var began = Date.now();
  var carried = null;
  var addUp = (${addUpLooks.toString()});
  var look = function () {
    try {
      var out = act({ kind: 'elements' });
      var delta = out.delta;
      if (carried && delta) { delta = out.delta = addUp(carried, delta); }
      // Something to use came: new things in a delta, or an inventory with anything in it (a page that changed
      // by half or more is answered whole). A page with nothing on it yet is watched like one that didn't change.
      var appeared = out.elements ? out.elements.length > 0 : !delta || !!(delta.added && delta.added.length);
      // A page that doesn't have the pointer over the target has nothing to bring up: the answer goes back at
      // once, and the driver nudges the pointer and watches from there.
      var over = !at || !holder.aimed || !holder.aimed.isConnected || holder.aimed.matches(':hover');
      if (!appeared && over && Date.now() - began < ${untilMs}) {
        carried = delta || null;
        return wait(${HOVER_LOOK_MS}).then(look);
      }
      watch('sweep');
      out.hit = w.__conduitHit || null;
      out.view = viewOf(true);
      if (at) {
        var aimed = holder.aimed && holder.aimed.isConnected ? holder.aimed : null;
        var top = document.elementFromPoint(at.x, at.y);
        var named = top && top.closest ? top.closest('a[href], button, input, select, textarea, summary, label, [role]') || top : top;
        out.hovering = !!(aimed && aimed.matches(':hover'));
        out.under = nameOf(named);
        if (${untilMs} > 0) { out.watchedMs = Date.now() - began; }
      }
      return JSON.stringify(out);
    } catch (err) {
      return JSON.stringify({ note: 'The page changed before it could be re-read: ' + err, success: true });
    }
  };
  return wait(${settleMs}).then(function () { return scrollRest(); }).then(look);`
  )
}

/**
 * What needs no real input: a read of the page, a jump to its top or bottom, a scroll inside one part of it.
 *
 * A jump to an end of the page is sent again until the page is there, or `END_CHASE_MS` has gone: a feed
 * that draws only what is near the screen adds rows above as it nears the top and moves itself to keep its
 * place, so one jump lands wherever that leaves it (Eric's bot, 2026-11-30: three jumps to the top went
 * 11,847, 8,701, 5,591 as the page grew). The engine's jump glides, so the page is put at the end at once
 * first: what follows then measures the page and not the glide (the Windows check of desktop#917: a still
 * page "took 2 jumps"). A jump to the bottom stops at the first sign the page loads more there, one load a
 * call. The look after a jump to an end is the driver's (`jumped`), once the page has settled: the script
 * answers with the page's height as the jump began (`heightWas`).
 */
function scriptedScript(who: string, action: HandsAction, settleMs: number, probe = false): string {
  const end = endOf(action)
  return script(
    who,
    `  var result = act(${JSON.stringify(action)});
  var end = ${JSON.stringify(end)};
  var chaseBegan = Date.now();
  var held = 0;
  var heightWas = (document.scrollingElement || document.documentElement).scrollHeight;
  var toEnd = function () {
    var sc = document.scrollingElement || document.documentElement;
    sc.scrollTo({ top: end === 'top' ? 0 : sc.scrollHeight, behavior: 'instant' });
  };
  if (end && result.success) { try { toEnd(); } catch (err) {} }
  var chase = function (jumps) {
    return wait(${settleMs}).then(function () { return scrollRest(); }).then(function () {
      if (!end) { return; }
      var sc = document.scrollingElement || document.documentElement;
      var room = Math.max(0, sc.scrollHeight - sc.clientHeight);
      // A scaled window's scroll sits a fraction of a pixel off the end.
      var there = end === 'top' ? Math.round(sc.scrollTop) <= 0 : Math.round(sc.scrollTop) >= room - 2;
      var out = Date.now() - chaseBegan >= ${END_CHASE_MS};
      // More came in below as the page got there: that is the answer, and one load is enough for one call.
      if (end === 'bottom' && !there && sc.scrollHeight > heightWas + ${GREW_PX}) { result.jumps = jumps; return; }
      // The top has to hold: rows that load above it push the page down a moment after it gets there.
      if (there && !out && end === 'top' && held < 1) { held++; return chase(jumps); }
      if (there || out) {
        result.jumps = jumps;
        if (!there) {
          result.note = end === 'top'
            ? ${JSON.stringify(TOP_MOVED)}
            : ${JSON.stringify(BOTTOM_MOVED)} + ' (' + jumps + ' jumps): it is at view.scrollY now. Send it again.';
        } else if (jumps > 1 && end === 'top') {
          // Said of the top alone: a bottom that moved is a page that grew, which the look after says.
          result.note = 'The page moved as it loaded, so it took ' + jumps + ' jumps to stay at the top.';
        }
        return;
      }
      held = 0;
      toEnd();
      return chase(jumps + 1);
    });
  };
  if (!result.success) { return Promise.resolve(JSON.stringify(result)); }
  if (${settleMs} <= 0) {
    try { result.view = viewOf(true); } catch (err) {}
    if (result.elements && holder.wide && result.elements.length >= ${INVENTORY_MAX}) { result.note = (result.note ? result.note + ' ' : '') + ${JSON.stringify(LIST_FULL)}; }
    // For a page just landed on: whether it shows anything at all, words or pictures, controls or none.
    if (${probe}) {
      try {
        var body = document.body;
        // A page still loading its own parts shows a "Loading…" or a logo first: that is not the page yet.
        result.drawn = document.readyState === 'complete' && !!body && (String(body.innerText || '').trim().length > 0 || !!document.querySelector('img, picture, canvas, video, svg'));
      } catch (err) {}
    }
    return Promise.resolve(JSON.stringify(result));
  }
  return chase(1).then(function () {
    if (end) { result.heightWas = heightWas; return JSON.stringify(result); }
    try {
      var after = act({ kind: 'elements' });
      result.elements = after.elements;
      result.delta = after.delta;
      result.url = after.url;
      result.title = after.title;
      result.view = viewOf(true);
    } catch (err) {
      result.note = 'The page changed before it could be re-read: ' + err;
    }
    return JSON.stringify(result);
  });`
  )
}

/**
 * What a wheel at the pointer (`at`, null when it has been nowhere) would scroll: the scrolling part under
 * it, else the page, else (a page that doesn't scroll itself, an app with a scrolling part) the biggest
 * such part on screen. Says how far a screenful is there, where it is scrolled to, how far it can go, and
 * the spot to wheel over. The part is kept for the look after the wheel.
 */
function scrollAnchorScript(who: string, at: { x: number; y: number } | null): string {
  return script(
    who,
    `  var sc = document.scrollingElement || document.documentElement;
  var track = sc.clientHeight || window.innerHeight;
  var at = ${JSON.stringify(at)};
  var scrolls = function (el) {
    if (!el || el === document.body || el === document.documentElement || el === sc) { return false; }
    if (el.scrollHeight - el.clientHeight <= 1) { return false; }
    return /(auto|scroll|overlay)/.test(getComputedStyle(el).overflowY);
  };
  var part = null;
  if (at) {
    var el = document.elementFromPoint(at.x, at.y);
    while (el && !scrolls(el)) { el = el.parentElement; }
    part = el || null;
  }
  var point = at;
  if (!part && sc.scrollHeight - track <= 1) {
    var best = null;
    var most = 0;
    var all = document.querySelectorAll('*');
    for (var i = 0; i < all.length; i++) {
      var one = all[i];
      if (one.clientHeight < 40 || !scrolls(one)) { continue; }
      var r = one.getBoundingClientRect();
      var wide = Math.min(r.right, window.innerWidth) - Math.max(r.left, 0);
      var tall = Math.min(r.bottom, window.innerHeight) - Math.max(r.top, 0);
      if (wide > 0 && tall > 0 && wide * tall > most) { most = wide * tall; best = one; }
    }
    if (best) {
      var box = best.getBoundingClientRect();
      part = best;
      point = {
        x: Math.round((Math.max(box.left, 0) + Math.min(box.right, window.innerWidth)) / 2),
        y: Math.round((Math.max(box.top, 0) + Math.min(box.bottom, window.innerHeight)) / 2)
      };
    }
  }
  if (!point) { point = { x: Math.round(window.innerWidth / 2), y: Math.round(track / 2) }; }
  w.__conduitScrolls = part;
  // A frame under the wheel scrolls its own page, which can't be measured from this one.
  var over = document.elementFromPoint(point.x, point.y);
  w.__conduitScrollFrame = !part && !!over && /^(IFRAME|FRAME)$/.test(over.tagName);
  return Promise.resolve(JSON.stringify({
    page: Math.round((part ? part.clientHeight : window.innerHeight) * 0.9),
    point: point,
    span: sc.scrollHeight - track,
    pageTop: Math.round(sc.scrollTop),
    part: part ? nameOf(part) : '',
    partTop: part ? Math.round(part.scrollTop) : 0,
    partSpan: part ? part.scrollHeight - part.clientHeight : 0,
    frame: w.__conduitScrollFrame,
    view: viewOf(false),
    success: true
  }));`
  )
}

/**
 * After the wheel: how far the part under it, or the page, really went (measured once it has come to rest).
 * A wheel that moved nothing where there was room to go is done again by script, so a page that takes the
 * wheel for itself still scrolls. Then the page is read again.
 */
function scrollFinishScript(who: string, by: number, before: { pageTop: number; partTop: number }, settleMs: number): string {
  return script(
    who,
    `  var sc = document.scrollingElement || document.documentElement;
  var part = w.__conduitScrolls && w.__conduitScrolls.isConnected ? w.__conduitScrolls : null;
  var by = ${by};
  var before = ${JSON.stringify(before)};
  var went = function () {
    return { page: Math.round(sc.scrollTop) - before.pageTop, part: part ? Math.round(part.scrollTop) - before.partTop : 0 };
  };
  var room = function (el) { return by > 0 ? el.scrollTop < el.scrollHeight - el.clientHeight - 1 : el.scrollTop > 0; };
  var how = 'wheel';
  watch('strike');
  return scrollRest(part).then(function () {
    var moved = went();
    if (moved.page || moved.part) { return; }
    // The wheel went into a frame: its page took it, and this one stays where it is.
    if (w.__conduitScrollFrame) { how = 'frame'; return; }
    var el = part && room(part) ? part : room(sc) ? sc : null;
    if (!el) { return; }
    how = 'script';
    el.scrollBy({ top: by, behavior: 'instant' });
    return scrollRest(part);
  }).then(function () { return wait(${settleMs}); }).then(function () {
    var moved = went();
    var out;
    try {
      out = act({ kind: 'elements' });
      watch('sweep');
    } catch (err) {
      out = { note: 'The page changed before it could be re-read: ' + err, success: true };
    }
    try { out.view = viewOf(true); } catch (err) {}
    var ofPart = !!(part && moved.part);
    out.scrolled = { by: ofPart ? moved.part : moved.page, of: ofPart ? nameOf(part) : 'the page', how: how };
    out.ends = { top: ofPart ? part.scrollTop <= 0 : sc.scrollTop <= 0, bottom: !room(ofPart ? part : sc) && by > 0 };
    return JSON.stringify(out);
  });`
  )
}

function markScript(who: string, action: HandsAction): string {
  const locate = JSON.stringify({ kind: 'locate', ref: action.ref, selector: action.selector })
  if (action.kind === 'pin') {
    return script(
      who,
      `  var found = act(${locate});
  if (!found.success) { return JSON.stringify(found); }
  watch('pin', ${JSON.stringify(action.text ?? '')});
  var pinned = { acted: 'pinned ' + String(found.acted || 'it').replace(/^looking at /, ''), success: true };
  try { pinned.view = viewOf(true); } catch (err) {}
  return JSON.stringify(pinned);`
    )
  }
  if (action.kind === 'unpin') {
    const one = !!(action.ref || action.selector)
    return script(
      who,
      `${
        one
          ? `  var found = act(${locate});
  if (!found.success) { return JSON.stringify(found); }
  var gone = 'unpinned ' + String(found.acted || 'it').replace(/^looking at /, '');`
          : `  holder.aimed = null;
  var gone = 'cleared every pin';`
      }
  watch('unpin');
  var cleared = { acted: gone, success: true };
  try { cleared.view = viewOf(true); } catch (err) {}
  return JSON.stringify(cleared);`
    )
  }
  const hold = action.kind === 'hold'
  return script(
    who,
    `  var found = act({ kind: 'elements' });
  if (!found.success) { return JSON.stringify(found); }
  watch(${JSON.stringify(hold ? 'hold' : 'strobe')});
  var lit = Math.min((holder.field || []).length, ${hold ? 600 : STROBE_MOST});
  found.acted = ${JSON.stringify(hold ? 'held the field' : 'strobed the field')};
  // Drawn over the page for the user, not in it: nothing the bot reads changes, so it is told what was shown.
  found.note = lit
    ? ${JSON.stringify(hold ? HOLD_NOTE : STROBE_NOTE)}.replace('{count}', String(lit))
    : ${JSON.stringify(NOTHING_TO_LIGHT)};
  try { found.view = viewOf(true); } catch (err) {}
  return JSON.stringify(found);`
  )
}

/** How many controls one strobe lights (sharedBrowserWatch.ts). */
const STROBE_MOST = 80
export const STROBE_NOTE =
  'A light ran once over the {count} controls on screen (view.inView), for the user to see. It is drawn over the page, not in it, so nothing you read changes and there is nothing to check: don’t repeat it.'
export const HOLD_NOTE =
  'The {count} controls on screen (view.inView) are outlined for the user until unpin. The outlines are drawn over the page, not in it, so nothing you read changes.'
export const NOTHING_TO_LIGHT = 'No control is on screen to light up: scroll to what you want to show first.'

/** The pointer and its ring fade: the bot stopped, or the user took over. */
export function restScript(who: string): string {
  return script(who, `  watch('rest');\n  return 'true';`)
}

// --- The driver --------------------------------------------------------------

/** How long a press is given to land before the page is read again. */
const SETTLE_MS = 220
/** How long a hover is given before its first look: a menu that opens on hover waits a moment before it shows. */
const HOVER_SETTLE_MS = 650
/** How long a hover that shows nothing new is watched for something to appear, from the pointer's coming to rest. */
export const HOVER_WAIT_MS = 2_000
/** How long a page that has loaded is given to draw something, when its first read finds nothing on it. */
const DRAW_WAIT_MS = 3_000
/** How long a page that has loaded is given to stop filling in before it is looked at, and how often it is asked. */
export const SETTLE_MAX_MS = 2_500
const SETTLE_LOOK_MS = 150
/** How long a page that shows words and nothing to use is given for its controls to come. */
const WORDS_WAIT_MS = 750
/** How long a click's re-render is given before the field is selected to be typed over. */
const TYPE_RENDER_SETTLE_MS = 120
const TYPE_CLEAR_ATTEMPTS = 2
/** The longest one round trip into a page takes: a click that starts a navigation tears the page down under its script. */
const ACT_TIMEOUT_MS = 8_000
/** How long a page the action opened is given to come in, so its answer can say what's on it. */
const LOAD_WAIT_MS = 4_000
const GLIDE_STEPS = 3
const GLIDE_MS = 36
const KEY_MS = 7
const WHEEL_STEPS = 12
const WHEEL_MS = 240

export const NAVIGATED = 'The page stopped answering right after — it is probably navigating. Call elements to see where you landed.'
export const STILL_DRAWING = 'The page has loaded but nothing on it can be used yet: it is still drawing. Call elements again in a moment.'
/** Added to the answer for a page that shows words or pictures and no control: it may be the page, or its controls may still be coming. */
export const NOTHING_TO_PRESS = 'It shows words or pictures and nothing to press. If you expected controls here, call elements again in a moment.'
export const HOVER_NO_CHANGE = `The pointer is resting on it and the page has it hovered (hovering: true), but nothing you can use appeared in the ${HOVER_WAIT_MS / 1000} seconds it was watched. A control that opens on a click doesn’t open on hover: click it instead. The pointer stays where it is, so anything slower to show is in your next elements.`
export const RELOADED = 'This is the page as it is after the reload.'
export const UNANSWERED_AFTER_RELOAD =
  'The page stopped answering before input was sent. A guest-only hard reload was requested once; the action was NOT retried. Wait for loading, then call elements for fresh refs before deciding what to do.'
export const RELOAD_NOT_COMMITTED =
  'The reload did not finish a new page (it may have been cancelled or failed), so it could not be confirmed. Call elements to see what the page shows.'
export const RELOAD_CHANGED =
  'The page navigated again while the reload was being checked, so it could not be confirmed. Call elements to see what the page shows.'
export const RELOAD_NOT_PAINTING =
  'The page reloaded but no animation frame answered, so input would not be trusted. Refresh the browser pane or reopen its URL, then call elements.'
export const UNANSWERED = 'The page did not answer in time, so no input was sent. Call elements to see whether it is still the same page.'
const TYPE_FAILED_CLEAR =
  'The field kept refilling while it was being cleared, so nothing was typed — typing would only append to its old value. Click it again and retype.'
export const SECRET_FIELD =
  'That is a password or card field. You never type into those or read them. If you have the browser_vault tool, call it with target "preview" to fill a saved sign-in or card into this page without seeing it; otherwise ask the user to fill it in themselves, here or with the key button in the browser’s bar.'
export const USER_TOOK_OVER =
  'The user started using the page themselves, so you stopped. Their input comes first: look at the page again (elements) before doing anything more, and don’t undo what they did.'

/**
 * A key for the page itself: `body` or `html` as its target (Hermes' tool wants a target for every key), or
 * none. It is pressed without the walk to a target: looking a target up brings it to the middle of the
 * window, which for the page itself is a jump to the middle of the page.
 */
const PAGE_ITSELF = /^(body|html|:root)$/i
const keysWhereTheyAre = (action: HandsAction): boolean => action.kind === 'press' && !action.ref && (!action.selector || PAGE_ITSELF.test(action.selector))

/** A result with where the bot's pointer rests, beside where the page is scrolled to. */
function withPointer<T extends HandsResult>(page: HandsPage, result: T): T {
  if (!page.pointer.placed || !result.view) return result
  return { ...result, view: { ...result.view, pointer: { x: page.pointer.x, y: page.pointer.y } } }
}

/** A read that found nothing at all on the page: it hasn't drawn yet. */
const blank = (result: HandsResult): boolean => !result.delta && !(result.elements ?? []).length

const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms))
const easeOut = (t: number) => 1 - Math.pow(1 - t, 3)

/** What the bot hears when an action in flight was stopped. */
export function stopped(reason: StopReason, done = ''): HandsResult {
  if (reason === 'paused') return { success: false, error: PAUSED }
  if (reason === 'user') return { success: false, error: done ? `${done} ${USER_TOOK_OVER}` : USER_TOOK_OVER }
  return { success: false, error: reason === 'gone' ? 'The page closed while you were using it.' : 'The action was cancelled.' }
}

const reasonOf = (signal: AbortSignal): StopReason => (signal.reason === 'user' || signal.reason === 'paused' || signal.reason === 'gone' ? signal.reason : 'cancelled')

type Trip = { kind: 'failed'; error: string } | { kind: 'answered'; result: HandsResult & Record<string, unknown> } | { kind: 'silent' }

/**
 * One round trip into the page. A page that goes somewhere else under its
 * script never answers it, so the trip ends as silent the moment the tab
 * starts for another page (since `loads`, the count when the action began).
 */
async function trip(page: HandsPage, code: string, loads = page.loads()): Promise<Trip> {
  let timer: ReturnType<typeof setTimeout> | undefined
  let poll: ReturnType<typeof setInterval> | undefined
  const late = new Promise<undefined>(resolve => {
    timer = setTimeout(() => resolve(undefined), ACT_TIMEOUT_MS)
    poll = setInterval(() => {
      if (page.loads() !== loads) resolve(undefined)
    }, 50)
  })
  let raw: unknown
  try {
    if (page.loads() !== loads) return { kind: 'silent' }
    // A page that replaced Promise answers with a thenable the bridge can't wait on: an async function adopts it.
    raw = await Promise.race([page.run(`(async () => (${code}))()`).catch((error: unknown) => new Error(String(error))), late])
  } finally {
    clearTimeout(timer)
    clearInterval(poll)
  }
  if (raw === undefined) return { kind: 'silent' }
  if (raw instanceof Error) return { kind: 'failed', error: `The page rejected the action: ${raw.message}` }
  if (typeof raw !== 'string' || !raw) return { kind: 'failed', error: 'The page did not answer the action.' }
  try {
    return { kind: 'answered', result: JSON.parse(raw) as HandsResult & Record<string, unknown> }
  } catch {
    return { kind: 'failed', error: 'The page did not answer the action.' }
  }
}

async function glideTo(page: HandsPage, to: { x: number; y: number }): Promise<void> {
  const from = page.pointer
  const start = { x: from.x, y: from.y }
  for (let step = 1; step <= GLIDE_STEPS; step++) {
    const progress = easeOut(step / GLIDE_STEPS)
    page.send({ type: 'mouseMove', x: Math.round(start.x + (to.x - start.x) * progress), y: Math.round(start.y + (to.y - start.y) * progress) })
    await sleep(GLIDE_MS / GLIDE_STEPS)
  }
  page.pointer = { x: to.x, y: to.y, placed: true }
}

async function clickAt(page: HandsPage): Promise<void> {
  const { x, y } = page.pointer
  page.send({ type: 'mouseDown', x, y, button: 'left', clickCount: 1 })
  page.send({ type: 'mouseUp', x, y, button: 'left', clickCount: 1 })
  await sleep(KEY_MS)
}

/** Wheels `down` pixels at the pointer; negative scrolls up. The channel's delta is the other way round. */
async function wheelBy(page: HandsPage, down: number, signal?: AbortSignal): Promise<void> {
  let sent = 0
  for (let step = 1; step <= WHEEL_STEPS && !signal?.aborted; step++) {
    const soFar = Math.round(down * easeOut(step / WHEEL_STEPS))
    const notch = soFar - sent
    sent = soFar
    if (notch) page.send({ type: 'mouseWheel', x: page.pointer.x, y: page.pointer.y, deltaX: 0, deltaY: -notch })
    await sleep(WHEEL_MS / WHEEL_STEPS)
  }
}

async function press(page: HandsPage, key: Pick<PressedKey, 'keyCode' | 'modifiers' | 'types'>): Promise<void> {
  const held = key.modifiers ? { modifiers: key.modifiers } : {}
  page.send({ type: 'keyDown', keyCode: key.keyCode, ...held })
  if (key.types) page.send({ type: 'char', keyCode: key.keyCode, ...held })
  page.send({ type: 'keyUp', keyCode: key.keyCode, ...held })
  await sleep(KEY_MS)
}

/** Selects all of the field with the keys: the computer's own chord, which types nothing. */
async function selectAll(page: HandsPage): Promise<void> {
  await press(page, { keyCode: 'a', modifiers: [page.mac ? 'meta' : 'control'], types: false })
}

async function typeText(page: HandsPage, value: string, signal: AbortSignal): Promise<number> {
  let typed = 0
  for (const character of value) {
    if (signal.aborted) return typed
    await press(page, character === '\n' ? { keyCode: 'Enter', types: true } : { keyCode: character, types: true })
    typed += 1
  }
  return typed
}

type FieldState = { ok: false } | { ok: true; field: false } | { ok: true; field: true; len: number }

async function readField(page: HandsPage): Promise<FieldState> {
  const read = await trip(page, FIELD_STATE_SCRIPT)
  if (read.kind !== 'answered' || !read.result.success) return { ok: false }
  const state = read.result as unknown as { field: boolean; len: number }
  return state.field ? { ok: true, field: true, len: state.len } : { ok: true, field: false }
}

/** Replaces the whole value of the field with the keys. */
async function replaceField(page: HandsPage, value: string, signal: AbortSignal): Promise<{ error?: string; typed: number }> {
  await sleep(TYPE_RENDER_SETTLE_MS)
  for (let cleared = 0; cleared <= TYPE_CLEAR_ATTEMPTS; cleared++) {
    if (signal.aborted) return { typed: 0 }
    await selectAll(page)
    const state = await readField(page)
    // Not a field with a selection to check, or already empty: what's typed replaces what's selected.
    if (!state.ok || !state.field || state.len === 0) break
    if (cleared === TYPE_CLEAR_ATTEMPTS) {
      // Keys can't empty it (a money or date mask keeps refilling): its value is set directly.
      const set = await trip(page, directSetScript(value))
      return set.kind === 'answered' && set.result.success ? { typed: [...value].length } : { error: TYPE_FAILED_CLEAR, typed: 0 }
    }
    if (cleared > 0) {
      // The selection was lost to a re-render: the caret goes to the end and each character is taken back.
      await press(page, { keyCode: 'End', types: false })
      for (let i = 0; i < state.len && !signal.aborted; i++) await press(page, { keyCode: 'Backspace', types: false })
      const after = await readField(page)
      if (after.ok && after.field && after.len === 0) break
    } else {
      // Selected: one Backspace empties it, and a field that's empty after it is one the keys reach.
      await press(page, { keyCode: 'Backspace', types: false })
      const after = await readField(page)
      if (!after.ok || !after.field || after.len === 0) break
    }
  }
  return { typed: await typeText(page, value, signal) }
}

/**
 * How a page that has loaded stands, without a look that would use up the bot's delta: how much is in it
 * (its elements and its height) and whether it shows it is still fetching (a spinner, `aria-busy`).
 */
export const SETTLE_PROBE = `(function () {
  try {
    var sc = document.scrollingElement || document.documentElement;
    var busy = false;
    var marks = document.querySelectorAll('[aria-busy="true"], [role="progressbar"]');
    for (var i = 0; i < marks.length && i < 30 && !busy; i++) {
      var r = marks[i].getBoundingClientRect();
      busy = r.width > 0 && r.height > 0 && r.bottom > 0 && r.top < window.innerHeight;
    }
    return JSON.stringify({ success: true, shape: document.getElementsByTagName('*').length + ':' + (sc ? sc.scrollHeight : 0), busy: busy });
  } catch (err) {
    return JSON.stringify({ success: true, shape: '', busy: false });
  }
})()`

/**
 * Waits for a page that has loaded to stop filling in: an app's page has "loaded" when its shell is in,
 * and fetches what it shows after (Eric's bot, 2026-11-30: a reload answered with the shell, no posts, and
 * a read a second later had the whole timeline). Settled is two looks in a row with the same amount in the
 * page, nothing fetching that could change it, and no spinner showing; `SETTLE_MAX_MS` at the longest.
 */
async function settled(page: HandsPage, began: number): Promise<void> {
  let last = ''
  let quiet = 0
  while (Date.now() < began + SETTLE_MAX_MS) {
    const probe = await trip(page, SETTLE_PROBE)
    // A page that won't say is one that went somewhere: the look after tells.
    if (probe.kind !== 'answered') return
    const { shape, busy } = probe.result as { shape?: string; busy?: boolean }
    const still = !!shape && shape === last && busy !== true && (page.busy?.() ?? 0) === 0
    last = shape ?? ''
    quiet = still ? quiet + 1 : 0
    if (quiet >= 2) return
    await sleep(SETTLE_LOOK_MS)
  }
}

/**
 * The action took the tab to another page: it's given a moment to come in,
 * and the answer says what's on it, so the bot needn't ask.
 */
export async function landed(page: HandsPage, acted: string, note = 'That opened another page: this is what is on it.', blocked?: () => HandsResult | null): Promise<HandsResult> {
  const until = Date.now() + LOAD_WAIT_MS
  await sleep(150)
  while (page.loading() && Date.now() < until) await sleep(100)
  if (page.loading()) return { acted, note: NAVIGATED, success: true }
  await sleep(150)
  const began = Date.now()
  // Before the look, so the look is the page with what it fetches in it; the two waits share one allowance.
  await settled(page, began)
  // A page that builds itself by script has loaded before it has drawn anything: an empty read is asked again
  // for a moment, so the answer isn't a blank page that fills in right after (a reload of one, Eric's bot, 2026-11-29).
  for (;;) {
    const refused = blocked?.()
    if (refused) return refused
    const read = await trip(page, scriptedScript(page.who, { kind: 'elements' }, 0, true))
    if (read.kind !== 'answered' || !read.result.success) return { acted, note: NAVIGATED, success: true }
    const { drawn, ...result } = read.result
    // What the look itself says (a list that is full) stays in the answer, after what the landing says.
    if (!blank(result)) return withPointer(page, { ...result, acted, note: [note, result.note].filter(Boolean).join(' '), success: true })
    // A page of words or pictures with nothing to press (an article, a "thank you") is drawn all the same:
    // it is given a moment for controls to come, and then it is the page.
    // Once waited for, a loaded page the look found nothing on, or found in frames, says so: calling elements
    // again won't change that.
    const verdict = result.note === IN_FRAMES || result.note === NOTHING_HERE ? result.note : null
    if (drawn === true && Date.now() >= began + WORDS_WAIT_MS) return withPointer(page, { ...result, acted, note: `${note} ${verdict ?? NOTHING_TO_PRESS}`, success: true })
    if (Date.now() >= began + DRAW_WAIT_MS) return withPointer(page, { ...result, acted, note: verdict ?? STILL_DRAWING, success: true })
    await sleep(250)
  }
}

/**
 * The frame-health probe after an explicit reload: a page that will not paint
 * a frame cannot accept pointer input, even when DOM reads still work.
 */
export const FRAME_HEALTH_SCRIPT = `(function () {
  return new Promise(function (resolve) {
    var done = false;
    var frame;
    var timer = setTimeout(function () {
      if (done) { return; }
      done = true;
      if (frame !== undefined) { cancelAnimationFrame(frame); }
      resolve(JSON.stringify({ success: false, error: ${JSON.stringify(FRAME_UNANSWERED)} }));
    }, ${FRAME_WAIT_MS});
    frame = requestAnimationFrame(function () {
      if (done) { return; }
      done = true;
      clearTimeout(timer);
      resolve(JSON.stringify({ success: true }));
    });
  });
})()`

/**
 * Confirms an explicit reload really committed a new, ready document, then
 * pins the landing look and frame-health probe to that same document before
 * reporting the reload as a working page.
 */
export async function reloaded(
  page: HandsPage,
  reload: HandsReload | undefined,
  signal?: AbortSignal,
  acted = 'reloaded the page',
  note = RELOADED
): Promise<HandsResult> {
  const current = (): { document: number | undefined; ready: boolean; loading: boolean } => ({
    document: page.document?.(),
    ready: page.ready?.() === true,
    loading: page.loading()
  })
  const stillOn = (target: number): boolean => {
    const now = current()
    return !!reload && !reload.failed() && reload.document() === target && now.document === target && now.ready && !now.loading
  }
  const settledDocument = async (): Promise<number | undefined> => {
    // As long as a landing waits for the same page: a heavy page commits late.
    const until = Date.now() + LOAD_WAIT_MS
    for (;;) {
      const now = current()
      if (signal?.aborted || !reload || reload.failed() || page.gone?.() === true) return undefined
      // Only the document committed by this requested reload, never a later load.
      if (now.document !== undefined && now.document === reload.document() && now.ready && !now.loading) {
        return now.document
      }
      if (Date.now() >= until) return undefined
      await sleep(50)
    }
  }

  const target = await settledDocument()
  if (signal?.aborted) return stopped(reasonOf(signal))
  // The guest being closed (its tab or window gone) is not a page that navigated again.
  const gone = (): boolean => page.gone?.() === true
  /** Why the reload could not be confirmed once the page is no longer the one it committed. */
  const lost = (): HandsResult => (gone() ? stopped('gone') : { success: false, error: page.loading() ? RELOAD_NOT_COMMITTED : RELOAD_CHANGED })
  if (target === undefined) return gone() ? stopped('gone') : { success: false, error: RELOAD_NOT_COMMITTED }
  // Check frame health before landed() reads the page: that read advances the
  // element baseline, and a failed probe must not consume refs the bot never saw.
  const blocked = (): HandsResult | null => {
    if (signal?.aborted) return stopped(reasonOf(signal))
    if (!stillOn(target)) return lost()
    return null
  }
  const health = await trip(page, FRAME_HEALTH_SCRIPT)
  if (signal?.aborted) return stopped(reasonOf(signal))
  if (!stillOn(target)) {
    return lost()
  }
  if (health.kind !== 'answered' || !health.result.success) return { success: false, error: RELOAD_NOT_PAINTING }
  const result = await landed(page, acted, note, blocked)
  if (signal?.aborted) return stopped(reasonOf(signal))
  if (!result.success) return result
  if (!stillOn(target)) {
    return lost()
  }
  return result
}

/** Only pre-input locate silence may recover, once; reload is never an input retry. */
function unansweredLocate(page: HandsPage, signal: AbortSignal): HandsResult {
  if (signal.aborted) return stopped(reasonOf(signal))
  let reloadRequested = false
  try {
    reloadRequested = page.recoverUnanswered?.() === true
  } catch {
    // Keep the manual guidance when this guest cannot reload.
  }
  return { success: false, error: reloadRequested ? UNANSWERED_AFTER_RELOAD : UNANSWERED }
}

function describeDone(action: HandsAction, target: string): string {
  if (action.kind === 'type') return `typed into ${target}${action.submit ? ' and submitted' : ''}`
  if (action.kind === 'press') return `pressed ${action.key ?? 'Enter'} on ${target}`
  if (action.kind === 'hover') return `hovered over ${target}`
  return `clicked ${target}`
}

/** Whether the page says the same press twice: the same control's words on the same site. */
function samePress(before: unknown, after: unknown): boolean {
  const a = pressProbe(before)
  const b = pressProbe(after)
  if (!a || !b) return !a && !b && before === after
  return a.label === b.label && a.site === b.site && a.control === b.control && a.mode === b.mode
}

const isPageRoot = (tag: string | undefined): boolean => {
  const name = (tag ?? '').toUpperCase()
  return !name || name === 'BODY' || name === 'HTML'
}

/** The press an action makes, for the guard: a click, Enter, Space, or none (a hover, typing with no Enter, any other key). */
export type PressKey = '' | 'Enter' | 'Space'
export function pressOf(action: HandsAction, key: PressedKey | null): PressKey | null {
  if (action.kind === 'click') return ''
  if (action.kind === 'type') return action.submit ? 'Enter' : null
  if (action.kind !== 'press' || !key) return null
  // Shift+Enter is a new line where words are written.
  if (key.keyCode === 'Enter') return key.modifiers?.length ? null : 'Enter'
  return key.keyCode === ' ' ? 'Space' : null
}

/**
 * The guard's say on a press before it goes in (sharedBrowserGuard.ts): what
 * the page said it lands on (null when it couldn't say), the driver's name for
 * the target, and the words typed first. `refuse` is the bot's answer when the
 * press is held or denied; `waited` says the user took time, so the target is
 * looked at again.
 */
export type HandsGuard = (press: unknown, target: string, typed: string | undefined) => Promise<{ refuse?: HandsResult; waited?: boolean }>

/** Looks at the target, walks the pointer over, and acts on it for real. */
async function drive(page: HandsPage, action: HandsAction, signal: AbortSignal, guard?: HandsGuard, beforeClick?: () => Promise<void>): Promise<HandsResult> {
  const key = action.kind === 'press' ? pressedKey(action.key ?? 'Enter') : null
  if (key && 'error' in key) return { success: false, error: key.error }
  const loads = page.loads()
  const pressing = pressOf(action, key)
  // A key must not come after a click, which would use the control: the page gives it the keys instead.
  // A printable key for the page itself is refused below: looking at the page for it takes no field's keys.
  const refusedKey = !!key && key.printable && action.allowShortcut !== true
  const locate = locateScript(page.who, action, action.kind === 'press', pressing, refusedKey)
  const located = await trip(page, locate)
  if (located.kind === 'failed') {
    return located.error.includes(FRAME_UNANSWERED) ? unansweredLocate(page, signal) : { success: false, error: located.error }
  }
  if (located.kind === 'silent') return unansweredLocate(page, signal)
  let found = located.result
  if (!found.success) return found
  // A key with no target is pressed where the keys are, so the pointer stays where it was.
  const walks = !keysWhereTheyAre(action)
  if (walks && !found.point) return { success: false, error: 'Could not work out where that element is on screen.' }
  if (signal.aborted) return stopped(reasonOf(signal))
  const target = String(found.acted ?? '').replace(/^looking at /, '')
  const secret = typeof found.secret === 'string' && found.secret !== ''

  if (action.kind === 'type' && secret) return { success: false, error: SECRET_FIELD }
  if (key && secret && key.types) return { success: false, error: SECRET_FIELD }
  if (action.kind === 'type' && found.typable === false) {
    return { success: false, error: `${target || 'That'} is not a text field, so typing into it would only select the text under the pointer. Click it if it opens one, then type into that.` }
  }
  if (key && key.printable && action.allowShortcut !== true && isPageRoot(found.tag)) {
    return {
      success: false,
      error: `Refused to press the printable key “${action.key ?? ''}” on the page itself (${(found.tag || 'body').toLowerCase()}): there it would be a page shortcut. To press it anyway, send the same call with allow_shortcut: true (if this comes back again, your Hermes dropped that field: add text: "${ALLOW_SHORTCUT_TEXT}" as well). To type it into a field, give that field’s ref. Keys that type nothing (PageDown, Space, ArrowDown, Escape, Home, End) need neither.`
    }
  }

  // A press that buys, sends or deletes waits here for the user's say, before any input goes in. `null` from the page is a press that presses nothing.
  const landing = (found as { press?: unknown }).press
  if (guard && pressing !== null && landing !== null) {
    const ruling = await guard(landing, target, action.kind === 'type' ? action.text : undefined)
    if (ruling.refuse) return ruling.refuse
    if (signal.aborted) return stopped(reasonOf(signal))
    if (ruling.waited) {
      // The page had time to change under the question: what's pressed is what was asked about, or nothing.
      const again = await trip(page, locate)
      if (again.kind === 'failed' && again.error.includes(FRAME_UNANSWERED)) return unansweredLocate(page, signal)
      if (again.kind === 'silent') return unansweredLocate(page, signal)
      const now = again.kind === 'answered' && again.result.success ? again.result : null
      if (!now || (walks && !now.point) || !samePress(landing, (now as { press?: unknown }).press)) return { success: false, error: GUARD_PAGE_CHANGED }
      found = now
    }
  }
  if (walks) {
    if (!found.point) return { success: false, error: 'Could not work out where that element is on screen.' }
    await glideTo(page, found.point)
    if (signal.aborted) return stopped(reasonOf(signal))
  }

  if (action.kind === 'click') {
    await beforeClick?.()
    // The user may have acted while the picker was being readied: their stop holds the click too.
    if (signal.aborted) return stopped(reasonOf(signal))
    await clickAt(page)
  } else if (action.kind === 'type') {
    const value = action.text ?? ''
    page.focus()
    await clickAt(page)
    if (signal.aborted) return stopped(reasonOf(signal))
    const probe = await trip(page, focusProbeScript(page.who))
    const state = probe.kind === 'answered' ? (probe.result as { focused?: boolean; secret?: string; tag?: string }) : null
    if (state?.secret) return { success: false, error: SECRET_FIELD }
    if (!state?.focused) return { success: false, error: `target is not focused (${state?.tag || 'the page'}); nothing typed` }
    if (signal.aborted) return stopped(reasonOf(signal))
    const outcome = await replaceField(page, value, signal)
    if (outcome.error) return { success: false, error: outcome.error }
    if (signal.aborted) {
      return stopped(reasonOf(signal), `Typing stopped after ${outcome.typed} of ${[...value].length} characters.`)
    }
    if (action.submit) await press(page, { keyCode: 'Enter', types: true })
  } else if (key) {
    page.focus()
    await press(page, key)
  }
  // A hover is the walk and nothing else: the pointer is on the target.

  const hovering = action.kind === 'hover'
  let after = await trip(page, finishScript(page.who, hovering ? HOVER_SETTLE_MS : SETTLE_MS, hovering ? page.pointer : null, hovering ? HOVER_WAIT_MS : 0), loads)
  const acted = describeDone(action, target)
  // The input went in as real input, so a page that won't answer the read is one that went somewhere.
  if (after.kind !== 'answered') return landed(page, acted)
  if (hovering && after.result.hovering === false && !signal.aborted) {
    // The page doesn't have the pointer over the target: one more nudge, as a hand that overshot would give.
    const { x, y } = page.pointer
    page.send({ type: 'mouseMove', x: x + 1, y: y + 1 })
    await sleep(GLIDE_MS)
    page.send({ type: 'mouseMove', x, y })
    const again = await trip(page, finishScript(page.who, HOVER_SETTLE_MS, page.pointer, HOVER_WAIT_MS), loads)
    if (again.kind !== 'answered') return landed(page, acted)
    after = again
  }
  const { hit, ...result } = after.result as HandsResult & { hit?: { tag: string } | null }
  if (!hit && (action.kind === 'click' || action.kind === 'type')) {
    return { ...result, success: false, error: `The pointer input never reached the page, so nothing was ${acted.split(' ')[0]}.` }
  }
  if (hovering) return withPointer(page, hovered(result, target))
  return withPointer(page, { ...result, acted, success: true })
}

/** How long after the bot's press its page has to open a file picker. */
export const PICKER_WAIT_MS = 2_000
export const NO_FILES = 'An upload needs the files: text is each file’s path on your host, one per line.'
export const NO_FILE_FIELDS = 'This page can’t take files from here (CollaborativeIA for desktop couldn’t reach its file fields).'
export const NO_PICKER =
  'That was clicked, and no file picker opened, so no file went in. Give the ref of the file field itself, the button that opens the picker, or a CSS selector such as input[type=file] (it may be hidden: that works too).'
export const ONE_FILE_ONLY = 'That file field takes one file: send each with its own upload, or the one it needs.'
const fileNames = (files: string[]): string => files.map(file => `“${file.split(/[\\/]/).pop() ?? file}”`).join(', ')

/** The file field the target is or names: itself, the label's control, or the one inside it. Kept as holder.uploadField for the debugger; `same` says it is the field found before. */
function fileFieldScript(who: string): string {
  return script(
    who,
    `  var el = holder.aimed;
  var before = holder.uploadField || null;
  var isFile = function (f) { return !!f && f.tagName === 'INPUT' && String(f.type).toLowerCase() === 'file'; };
  var field = null;
  if (isFile(el)) { field = el; }
  else if (el && el.tagName === 'LABEL' && isFile(el.control)) { field = el.control; }
  else if (el && el.querySelector) {
    field = el.querySelector('input[type=file]');
    if (!field && el.shadowRoot) { field = el.shadowRoot.querySelector('input[type=file]'); }
  }
  holder.uploadField = field || null;
  if (!field) { return Promise.resolve(JSON.stringify({ field: false, success: true })); }
  var r = field.getBoundingClientRect();
  return Promise.resolve(JSON.stringify({ field: true, same: field === before, multiple: !!field.multiple, disabled: !!field.disabled, shown: r.width > 0 && r.height > 0, success: true }));`
  )
}

/**
 * An upload (drive_preview action `upload`, which the plugin adds): the bot's files into a file field,
 * with no picker for anyone to answer. A target that is a file field (or its label, or holds one, a hidden
 * one too) takes them straight; any other is clicked as the bot's click is, with the picker it opens caught
 * and handed the files (Eric, 2026-12-14: the bot "can't upload a copy of a file they have... because it
 * opens a file picker"). Either way it goes past the guard as a press on that target does.
 */
async function driveUpload(page: HandsPage, action: HandsAction, signal: AbortSignal, guard?: HandsGuard): Promise<HandsResult> {
  const files = action.files ?? []
  if (!files.length) return { success: false, error: NO_FILES }
  if (!page.files) return { success: false, error: NO_FILE_FIELDS }
  const click: HandsAction = { kind: 'click', ref: action.ref, selector: action.selector }
  const located = await trip(page, locateScript(page.who, click, false, ''))
  if (located.kind === 'failed') {
    return located.error.includes(FRAME_UNANSWERED) ? unansweredLocate(page, signal) : { success: false, error: located.error }
  }
  if (located.kind === 'silent') return unansweredLocate(page, signal)
  const found = located.result
  if (!found.success) return found
  if (signal.aborted) return stopped(reasonOf(signal))
  const target = String(found.acted ?? '').replace(/^looking at /, '')
  const fielded = await trip(page, fileFieldScript(page.who))
  if (fielded.kind !== 'answered') return { success: false, error: fielded.kind === 'failed' ? fielded.error : UNANSWERED }
  const field = fielded.result as HandsResult & { field?: boolean; multiple?: boolean; disabled?: boolean; shown?: boolean }
  if (!field.field) {
    // A button or a drop area that opens the picker: clicked for real, and the picker it opens gets the files.
    const { result, picker } = await page.files.byPicker(arm => drive(page, click, signal, guard, arm), PICKER_WAIT_MS, files, signal)
    if (!result.success) return result
    if (signal.aborted) return stopped(reasonOf(signal))
    if (picker === 'none') return { ...result, success: false, error: NO_PICKER }
    if (picker === 'one-only') return { ...result, success: false, error: ONE_FILE_ONLY }
    const after = await trip(page, finishScript(page.who, SETTLE_MS))
    const acted = `${result.acted ?? `clicked ${target}`} and put ${fileNames(files)} into the file picker it opened`
    if (after.kind !== 'answered') return landed(page, acted)
    const { hit: _hit, ...looked } = after.result as HandsResult & { hit?: unknown }
    return withPointer(page, { ...looked, acted, success: true })
  }
  if (field.disabled) return { success: false, error: `${target || 'That file field'} is disabled.` }
  if (files.length > 1 && !field.multiple) return { success: false, error: ONE_FILE_ONLY }
  // Putting files in is a press on the field, to the guard: asked about where the user asks about every press.
  const landing = (found as { press?: unknown }).press
  if (guard && landing !== null) {
    const ruling = await guard(landing, target, undefined)
    if (ruling.refuse) return ruling.refuse
    if (signal.aborted) return stopped(reasonOf(signal))
    // The page may have changed while the user was asked: the field is found again.
    if (ruling.waited) {
      const again = await trip(page, locateScript(page.who, click, false, ''))
      if (again.kind === 'failed' && again.error.includes(FRAME_UNANSWERED)) return unansweredLocate(page, signal)
      if (again.kind === 'silent') return unansweredLocate(page, signal)
      const refound = again.kind === 'answered' && again.result.success ? await trip(page, fileFieldScript(page.who)) : null
      const now = refound?.kind === 'answered' ? (refound.result as { field?: boolean; same?: boolean; multiple?: boolean; disabled?: boolean }) : null
      // The same field, still taking these files: a page redrawn under the question may have put another in its place.
      if (!now?.field || !now.same || now.disabled || (files.length > 1 && !now.multiple)) return { success: false, error: GUARD_PAGE_CHANGED }
    }
  }
  // The pointer goes to a field that shows, so the user sees where the files went; a hidden one has nowhere to go.
  if (field.shown && found.point) await glideTo(page, found.point)
  if (signal.aborted) return stopped(reasonOf(signal))
  await page.files.toField(files)
  const after = await trip(page, finishScript(page.who, SETTLE_MS))
  const acted = `put ${fileNames(files)} into ${target || 'the file field'}`
  if (after.kind !== 'answered') return landed(page, acted)
  const { hit: _hit, ...looked } = after.result as HandsResult & { hit?: unknown }
  return withPointer(page, { ...looked, acted, success: true })
}

/** Whether anything the bot can use appeared, went or changed since the look before. */
const changedPage = (result: HandsResult): boolean => {
  if (result.elements) return true
  const delta = result.delta
  return !!(delta && (delta.added?.length || delta.changed?.length || delta.removed?.length))
}

/** A hover's answer: whether the page has the pointer over the target, and what to make of a page that didn't answer it. */
function hovered(result: HandsResult, target: string): HandsResult {
  const what = target || 'that element'
  if (result.hovering === false) {
    const over = result.under && result.under !== what ? `${result.under} is under the pointer there instead` : 'nothing of it is under the pointer there'
    return { ...result, success: false, error: `The pointer went to ${what}, but the page doesn’t have it hovered: ${over}. Something may be covering it; call elements and try what is on top.` }
  }
  const acted = `hovered over ${what}`
  // A read that failed says so itself, and knows nothing of the hover.
  if (changedPage(result) || result.hovering !== true) return { ...result, acted, success: true }
  return { ...result, acted, success: true, note: HOVER_NO_CHANGE }
}

/**
 * Scrolls as a hand does, by the wheel, so what a page does as it scrolls happens, and says how far it
 * really went. Eric's bot, 2026-11-29: three scrolls by an amount "silently did nothing" as far as it could
 * tell, with no position in any answer to tell a scroll from none.
 */
async function driveScroll(page: HandsPage, action: HandsAction, signal: AbortSignal): Promise<HandsResult> {
  // The wheel turns where the pointer already is; it goes to the middle only if it has been nowhere.
  const anchored = await trip(page, scrollAnchorScript(page.who, page.pointer.placed ? { x: page.pointer.x, y: page.pointer.y } : null))
  if (anchored.kind === 'failed') return { success: false, error: anchored.error }
  if (anchored.kind === 'silent') return { acted: 'scrolled', note: NAVIGATED, success: true }
  const anchor = anchored.result as HandsResult & { page?: number; span?: number; pageTop?: number; part?: string; partTop?: number; partSpan?: number; frame?: boolean }
  const here = anchor.view ? { view: anchor.view } : {}
  if (!anchor.span && !anchor.partSpan && !anchor.frame) return { ...here, success: true, acted: 'did not scroll', note: 'The page has nothing to scroll — it all fits already.' }
  // Nothing under the pointer scrolls, and the page doesn't: the wheel goes over the part of it that does.
  if (anchor.point && (!page.pointer.placed || anchor.point.x !== page.pointer.x || anchor.point.y !== page.pointer.y)) await glideTo(page, anchor.point)
  if (signal.aborted) return stopped(reasonOf(signal))
  const by = action.amount ?? anchor.page ?? 600
  if (!by) return { ...here, success: false, error: 'An amount of 0 scrolls nowhere: give the pixels to scroll (negative is up), or leave it out for one screen.' }
  await wheelBy(page, by, signal)
  // The user took the page, or paused the bot, as it scrolled: the wheel stopped there.
  if (signal.aborted) return stopped(reasonOf(signal))
  const after = await trip(page, scrollFinishScript(page.who, by, { pageTop: anchor.pageTop ?? 0, partTop: anchor.partTop ?? 0 }, SETTLE_MS))
  if (after.kind !== 'answered') return { acted: 'scrolled the page', note: NAVIGATED, success: true }
  const { ends, ...result } = after.result as HandsResult & { ends?: { top: boolean; bottom: boolean } }
  return withPointer(page, scrolledResult(result, by, ends))
}

/** A scroll's answer, by how far it went: all the way asked, short of it at an end, or nowhere. */
function scrolledResult(result: HandsResult, asked: number, ends?: { top: boolean; bottom: boolean }): HandsResult {
  const went = result.scrolled?.by ?? 0
  const of = result.scrolled?.of || 'the page'
  const way = asked > 0 ? 'down' : 'up'
  const end = asked > 0 ? 'bottom' : 'top'
  const atEnd = asked > 0 ? ends?.bottom === true : ends?.top === true
  if (result.scrolled?.how === 'frame') {
    return { ...result, success: true, acted: 'wheeled over a frame in the page', note: 'The wheel was turned over a frame, a page of its own inside this one. Whether that scrolled, and how far, can’t be measured from here: call elements to see what shows now.' }
  }
  if (!went) {
    if (atEnd) return { ...result, success: true, acted: 'did not scroll', note: `${of === 'the page' ? 'The page' : of} is already at the ${end}: there is nothing further ${way}.` }
    return { ...result, success: false, error: `Nothing scrolled: neither the wheel nor a scroll by script moved ${of}. view.scrollY is where the page is; try scroll with to: "${end}", or a ref of the part that scrolls.` }
  }
  const notes: string[] = []
  if (result.scrolled?.how === 'script') notes.push('The wheel moved nothing here, so it was scrolled by script instead.')
  if (Math.abs(went) < Math.abs(asked) - 2 && atEnd) notes.push(`It reached the ${end} after ${Math.abs(went)} px.`)
  return { ...result, success: true, acted: `scrolled ${of} ${Math.abs(went)} px ${went > 0 ? 'down' : 'up'}`, ...(notes.length ? { note: notes.join(' ') } : {}) }
}

/** One of the bot's actions on a page, start to finish. */
export async function actOnPage(page: HandsPage, action: HandsAction, signal: AbortSignal, guard?: HandsGuard): Promise<HandsResult> {
  if (signal.aborted) return stopped(reasonOf(signal))
  if (action.kind === 'pin' || action.kind === 'unpin' || action.kind === 'hold' || action.kind === 'strobe') {
    const marked = await trip(page, markScript(page.who, action))
    if (marked.kind === 'failed') return { success: false, error: marked.error }
    return marked.kind === 'answered' ? withPointer(page, marked.result) : { acted: action.kind, note: NAVIGATED, success: true }
  }
  if (action.kind === 'click' || action.kind === 'hover' || action.kind === 'press' || action.kind === 'type') return drive(page, action, signal, guard)
  if (action.kind === 'upload') return driveUpload(page, action, signal, guard)
  // A plain scroll is a wheel. A jump to an end isn't (no hand wheels to the bottom of a long page), nor a scroll inside one part.
  if (action.kind === 'scroll' && !action.to && !action.ref && !action.selector) return driveScroll(page, action, signal)
  const scripted = await trip(page, scriptedScript(page.who, action, action.kind === 'elements' ? 0 : SETTLE_MS))
  if (scripted.kind === 'failed') return { success: false, error: scripted.error }
  if (scripted.kind === 'silent') return { acted: action.kind, note: NAVIGATED, success: true }
  const end = endOf(action)
  return withPointer(page, end && scripted.result.success ? await jumped(page, end, scripted.result) : scripted.result)
}

/**
 * The look after a jump to an end, once the page has settled: a feed fetches its next rows when its bottom
 * comes into view and draws them a moment later, so a look taken at once said the page was at its bottom
 * while more was on its way (the Windows check of desktop#917 on a Mastodon feed: at the bottom at 40,905
 * of 42,126, and 52,582 tall 0.6 s later). The answer says so when it grew, or when the top didn't hold.
 */
async function jumped(page: HandsPage, end: 'top' | 'bottom', jump: HandsResult & { heightWas?: number }): Promise<HandsResult> {
  const { heightWas, note: said, ...result } = jump
  await settled(page, Date.now())
  const look = await trip(page, scriptedScript(page.who, { kind: 'elements' }, 0))
  if (look.kind !== 'answered' || !look.result.success) return { ...result, note: [said, NAVIGATED].filter(Boolean).join(' ') }
  const { elements, delta, url, title, view } = look.result
  const grew = end === 'bottom' && view && typeof heightWas === 'number' && view.pageHeight > heightWas + GREW_PX ? { from: heightWas, to: view.pageHeight } : null
  const moved = end === 'top' && view && !view.atTop && said !== TOP_MOVED ? TOP_MOVED : null
  // A chase that gave up said the top or bottom moved; a look that now holds there makes that note stale.
  const gaveUpBottom = end === 'bottom' && said?.startsWith(BOTTOM_MOVED)
  const stale = (end === 'top' && view?.atTop && said === TOP_MOVED) || (gaveUpBottom && view?.atBottom) ? null : said
  // The words for a page that grew stand in for how many jumps it took: the jumps were the page growing.
  const note = [grew ? bottomGrew(grew.from, grew.to) : (moved ?? stale), look.result.note].filter(Boolean).join(' ')
  return { ...result, ...(elements ? { elements } : {}), ...(delta ? { delta } : {}), url, title, ...(view ? { view } : {}), ...(grew ? { grew } : {}), ...(note ? { note } : {}) }
}
