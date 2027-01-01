/**
 * The website demo's `window.conduit`: the bridge the preload gives the real
 * app (src/preload/index.ts), answered inside the page by a pretend Hermes
 * (hermes.ts) instead of a dashboard. The app's own screens draw over it
 * unchanged, so the demo is the product, not a picture of it.
 *
 * The members the demo answers are typed against ConduitApi, so a change to
 * the bridge that the demo misses fails the typecheck. Everything else (the
 * computer's own features: updates, hotkeys, windows, sign-in) answers as an
 * app with nothing set: a listener that never fires, a call that does nothing
 * (updates is the exception: Settings > Updates has a pretend state to show).
 */
import type { ConduitApi, ConnectionStatus, GatewayEventMessage, RpcOutcome } from '../../shared/ipc'
import type { UpdateState } from '../../shared/updates'
import { demoAsks, installDemoAsks } from './asks'
import { DemoHermes, demoUpdate } from './hermes'
import { installPretendMicrophone } from './microphone'

const HOST = 'https://demo.hermesconduit.app'

function listeners<T>() {
  const set = new Set<(value: T) => void>()
  return {
    add(listener: (value: T) => void) {
      set.add(listener)
      return () => void set.delete(listener)
    },
    emit(value: T) {
      for (const listener of [...set]) {
        try {
          listener(value)
        } catch (e) {
          console.error(e)
        }
      }
    }
  }
}

const prefersDark = () => typeof matchMedia === 'function' && matchMedia('(prefers-color-scheme: dark)').matches

/** The pretend update state ?update= picks (see demoUpdate). */
function demoUpdateState(): UpdateState {
  const which = demoUpdate()
  return which === 'current'
    ? { current: '1.1.10', off: null, auto: true, phase: 'none', checkedAt: Date.now() }
    : which === 'ready'
      ? { current: '1.1.10', off: null, auto: true, phase: 'ready', version: '1.1.11' }
      : { current: '1.1.10', off: null, auto: false, phase: 'available', version: '1.1.11' }
}

export function createDemoBridge(): ConduitApi {
  const events = listeners<GatewayEventMessage>()
  const hermes = new DemoHermes(event => events.emit(event))
  installPretendMicrophone(() => hermes.hasCallLine())
  installDemoAsks()
  const status: ConnectionStatus = {
    phase: 'open',
    url: HOST,
    hostLabel: 'Demo',
    username: 'demo',
    method: 'password',
    sessionAuthority: true,
    hosts: [{ url: HOST, method: 'password', username: 'demo', name: 'Demo' }]
  }
  const outcome = async <T>(run: () => unknown): Promise<RpcOutcome<T>> => {
    try {
      return { ok: true, result: (await run()) as T }
    } catch (e) {
      const code = e && typeof e === 'object' && 'code' in e ? (e as { code?: number }).code : undefined
      return { ok: false, error: e instanceof Error ? e.message : String(e), code }
    }
  }
  const nothing = () => () => {}

  const answered: Partial<ConduitApi> = {
    platform: /Mac/i.test(navigator.platform) ? 'darwin' : /Win/i.test(navigator.platform) ? 'win32' : 'linux',
    language: { choice: 'system', resolved: 'en' },
    theme: prefersDark() ? 'dark' : 'light',
    appIcon: prefersDark() ? 'dark' : 'light',
    // Settings > Updates and the dot on Settings' rail button: ?update= picks what Conduit has to show (see demoUpdate).
    updates: {
      state: async () => demoUpdateState(),
      onState: nothing,
      // Check and the switch answer with the same pretend state, so the section never empties under a click; Download and Restart change nothing.
      check: async () => demoUpdateState(),
      download: async () => {},
      install: () => {},
      setAuto: async () => demoUpdateState()
    },
    status: async () => status,
    onStatus: nothing,
    onEvent: listener => events.add(listener),
    keptHosts: async () => [],
    onKeptHosts: nothing,
    ...demoAsks,
    deviceReports: async () => ({ reports: [], offered: [] }),
    chatWindows: async () => [],
    screenWindows: async () => [],
    naturalScroll: async () => false,
    hotkey: async () => ({ accelerator: null, registered: false }),
    hostIsThisComputer: async () => false,
    // CollaborativeIA Studio runs on a computer, not in a web page: its switch shows, and stays off
    studioOn: async () => false,
    setStudioOn: async () => false,
    studioEncoder: async () => ({ preference: 'auto' as const, encoder: 'libx264' as const, reason: null }),
    setStudioEncoder: async preference => ({ preference, encoder: 'libx264' as const, reason: null }),
    // The Workbench stays on, as before its switch: the demo shows Code and the bench button
    workbenchOn: async () => true,
    setWorkbenchOn: async on => on,
    onWorkbenchChanged: () => () => {},
    rpcOutcome: (method, params) => outcome(() => hermes.rpc(method, params ?? {})),
    httpOutcome: (method, path, body) => outcome(() => hermes.http(method, path, body)),
    keptRpc: () => Promise.resolve({ ok: false, error: 'Not in the demo', code: 404 }),
    keptHttp: () => Promise.resolve({ ok: false, error: 'Not in the demo', code: 404 }),
    // A file attached in the message box opens from its chip, from its own bytes.
    viewStagedFile: async (_name, mime, base64) => ({ url: `data:${mime};base64,${base64}` }),
    // A web page can't step aside and capture the screen, so the message box has no Screenshot.
    pickScreenshot: undefined,
    copyText: text => void navigator.clipboard?.writeText(text).catch(() => {})
  }

  return stubbed(answered) as ConduitApi
}

/**
 * The members the demo doesn't answer: `onX` returns an unsubscribe, a call
 * resolves to nothing, and a group (`wake`, `updates`) is another such object.
 */
function stubbed(answered: object, path = ''): unknown {
  return new Proxy(answered, {
    get(target, prop) {
      if (typeof prop !== 'string') return undefined
      if (prop in target) return (target as Record<string, unknown>)[prop]
      if (prop === 'then' || prop === 'toJSON') return undefined
      const name = path ? `${path}.${prop}` : prop
      const fn = (..._args: unknown[]) => (/^on[A-Z]/.test(prop) ? () => {} : Promise.resolve(null))
      return new Proxy(fn, { get: (_t, inner) => (typeof inner === 'string' ? (stubbed({}, name) as Record<string, unknown>)[inner] : undefined) })
    }
  })
}
