/**
 * Pages Hermes drew (`::preview{file="…"}`, HTML artifacts), after the
 * phone's HTMLPreviewBlock: served from a scheme of their own so they run
 * their own scripts (charts need them) under a policy of their own, while
 * the window's stays strict. A page keeps nothing (an opaque origin in a
 * sandboxed frame), can't reach the app beyond its height, can't fetch, and
 * a link it opens goes to a browser.
 */
import { protocol, type Session } from 'electron'
import { randomUUID } from 'node:crypto'
import { drawnPageAddress } from '../shared/sharedBrowser'
import { pagePrelude, withPrelude } from '../shared/pageTheme'

export const PAGE_SCHEME = 'conduit-page'
const MAX_PAGES = 40
const MAX_BYTES = 8 * 1024 * 1024

export const PAGE_POLICY = [
  "default-src 'none'",
  "script-src 'unsafe-inline' https:",
  "style-src 'unsafe-inline' https:",
  'img-src data: blob: https:',
  'font-src data: https:',
  'media-src data: blob: https:'
].join('; ')

/** Reports the page's height to the chat that shows it, and nothing else. */
const HEIGHT_SCRIPT =
  '<script>(()=>{const send=()=>parent.postMessage({conduitPageHeight:Math.ceil(document.documentElement.scrollHeight)},"*");' +
  'addEventListener("load",send);new ResizeObserver(send).observe(document.documentElement)})()</script>'

/**
 * A web link clicked in the page opens as a new window, which the app sends
 * to a browser. Followed in place it would load in the frame, which the
 * window's policy refuses, and the frame was left blank with the page gone.
 * A mail, phone or message link goes the same way, to the system's app: the
 * frame's refused navigation went nowhere for one (#899).
 */
const LINK_SCRIPT =
  '<script>addEventListener("click",e=>{if(e.defaultPrevented||e.button||e.metaKey||e.ctrlKey||e.shiftKey||e.altKey)return;' +
  'const a=e.target&&e.target.closest?e.target.closest("a[href]"):null;' +
  'if(a&&/^(https?|mailto|tel|sms):/i.test(a.href)&&(!a.target||a.target==="_self"||a.target==="_top"||a.target==="_parent")){e.preventDefault();open(a.href)}})</script>'

/**
 * Escape pressed in the page is told to the view that shows it: once the page is clicked the keys are the
 * frame's, and Escape no longer reached a full screen view to close it. A page that uses Escape itself
 * (`preventDefault`) keeps it, even from a listener it adds to the window after this one: the press is read
 * once its whole dispatch has finished (#899).
 */
const ESCAPE_SCRIPT =
  '<script>addEventListener("keydown",e=>{if(e.key==="Escape"&&!e.isComposing)setTimeout(()=>{if(!e.defaultPrevented)parent.postMessage({conduitPageEscape:true},"*")},0)})</script>'

/**
 * `window.hermes` for a Live Page opened by its id (hermes-conduit: Pages),
 * after the phone's PageStorageBridge: `storage.get`, `set`, `remove` and
 * `keys`, each a Promise, asked of the view that shows the frame, which keeps
 * the page's data on the host. A value crosses as JSON text, so what the page
 * gets back is what it saved. `openFile` asks for a file of the profile's
 * Artifacts to be opened over the page, which gets nothing of it: the browser
 * itself says with the message whether the user has just clicked or pressed a
 * key in the page. `send` answers `undelivered`: a page sends no
 * prompt. It goes in before the page's own scripts; a `::preview` page or one
 * written in a reply is never given it.
 */
export const STORAGE_SCRIPT =
  '<script>(()=>{let n=0;const w=new Map();addEventListener("message",e=>{if(e.source!==parent)return;const r=e.data&&e.data.conduitPageStorageReply;' +
  'if(!r)return;const p=w.get(r.id);if(!p)return;w.delete(r.id);if(r.ok)p[0](r.value==null?null:JSON.parse(r.value));else p[1](new Error(String(r.error||"unavailable")))});' +
  'const call=(op,key,value)=>new Promise((res,rej)=>{const id=++n;w.set(id,[res,rej]);const m={id,op};if(key!==undefined)m.key=String(key);if(value!==undefined)m.value=value;' +
  'parent.postMessage({conduitPageStorage:m},op==="openFile"?{targetOrigin:"*",includeUserActivation:true}:"*")});' +
  'window.hermes={maxLength:500,send:()=>Promise.resolve({ok:false,error:"undelivered"}),openFile:p=>call("openFile",undefined,String(p)).then(()=>{}),storage:{get:k=>call("get",k),' +
  'set:(k,v)=>{let t;try{t=JSON.stringify(v)}catch(e){return Promise.reject(e)}if(t===undefined)return Promise.reject(new TypeError("not_json"));return call("set",k,t).then(()=>{})},' +
  'remove:k=>call("remove",k).then(()=>{}),keys:()=>call("keys")}}})()</script>'

const pages = new Map<string, { html: string; storage: boolean }>()

/** Before the app is ready, with the other schemes Conduit serves: Electron keeps only the last call's list. */
export function registerPageScheme(...others: Electron.CustomScheme[]): void {
  protocol.registerSchemesAsPrivileged([{ scheme: PAGE_SCHEME, privileges: { standard: true, secure: true } }, ...others])
}

/** Once the app is ready. */
export function servePages(): void {
  protocol.handle(PAGE_SCHEME, request => {
    const asked = new URL(request.url)
    const kept = pages.get(asked.hostname)
    // The look the chat asked for (light or dark, Conduit's colors) goes in before the page's own styles.
    // A Live Page's storage goes in with it: before the page's own scripts, look or none.
    const html = kept === undefined ? undefined : withPrelude(kept.html, pagePrelude(asked.searchParams) + (kept.storage ? STORAGE_SCRIPT : ''))
    return new Response(html ?? 'Not found', {
      status: html === undefined ? 404 : 200,
      headers: { 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': PAGE_POLICY, 'Cache-Control': 'no-store' }
    })
  })
}

/**
 * The page's address, with its height reporter, its link opener and its Escape reporter added; the oldest is
 * forgotten past 40. `storage`: a Live Page opened by its id, also given `window.hermes.storage`.
 */
export function pageUrl(html: unknown, storage: unknown = false): string | null {
  if (typeof html !== 'string' || html.length > MAX_BYTES) return null
  const id = randomUUID()
  pages.set(id, { html: html + HEIGHT_SCRIPT + LINK_SCRIPT + ESCAPE_SCRIPT, storage: storage === true })
  while (pages.size > MAX_PAGES) pages.delete(pages.keys().next().value!)
  return `${PAGE_SCHEME}://${id}/`
}

/** Whether a page address this process gave is still served: a renderer's copy can outlive the newest 40. */
export function pageServed(url: unknown): boolean {
  if (typeof url !== 'string' || !isPageUrl(url)) return false
  try {
    return pages.has(new URL(url).hostname)
  } catch {
    return false
  }
}

export const isPageUrl = (url: string) => url.startsWith(`${PAGE_SCHEME}://`)

// --- A page opened in a bot's browser -------------------------------------------

/** The pages opened in the shared browser from Conduit, newest last, each for the one bot's browser it was opened in: a tab reloads its page from here. */
const opened = new Map<string, { html: string; path: string; browser: string }>()
const MAX_OPENED = 12

/**
 * A page Hermes drew, for a tab of the shared browser (Open in Browser, then
 * Conduit's browser): its address there. It runs as it does in the
 * computer's browser, with no policy added: the tab is a browser's, in the
 * bot's own session, and the page's origin is its own, so it has no site's
 * cookies and nothing of the app's. `browser` is the bot's browser it opens
 * in (its key), the only one it is served to. Null for what isn't a page's text.
 */
export function openedPageUrl(html: unknown, name: string, browser: string): string | null {
  if (typeof html !== 'string' || html.length > MAX_BYTES) return null
  const id = randomUUID()
  const url = drawnPageAddress(id, name)
  opened.set(id, { html, path: new URL(url).pathname, browser })
  while (opened.size > MAX_OPENED) opened.delete(opened.keys().next().value!)
  return url
}

/** Whether a tab of this bot's browser may load this address: a page opened in it from Conduit that is still kept. */
export function openedPageServed(url: string, browser: string): boolean {
  if (!isPageUrl(url)) return false
  try {
    return opened.get(new URL(url).hostname)?.browser === browser
  } catch {
    return false
  }
}

/** Serves a bot's browser session the pages opened in it; another bot's browser and the app's own windows never get one from here. */
export function serveOpenedPages(pages: Session, browser: string, gone: () => string): void {
  pages.protocol.handle(PAGE_SCHEME, request => {
    const asked = new URL(request.url)
    const kept = opened.get(asked.hostname)
    const page = kept?.browser === browser ? kept : undefined
    // Only the page itself is here: a file it names beside it stayed on the host.
    if (page && asked.pathname !== page.path) return new Response(null, { status: 404 })
    return new Response(page?.html ?? gone(), {
      status: page ? 200 : 404,
      headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' }
    })
  })
}
