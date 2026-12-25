/**
 * What loaded Hermes Desktop plugins have contributed, and the context each
 * one registers through (Hermes Desktop's `PluginContext`,
 * apps/desktop/src/contrib/plugin.ts): every id is namespaced by its plugin,
 * and everything taken out through the context is given back when the plugin
 * is turned off or loaded again.
 */
import type { ReactNode } from 'react'
import { $contributions, pluginBackendPath, type Contribution } from './contributions'
import { shownHostHttp } from '../gateway'
import { pluginPet } from './pet'
import { forgetPluginStrings, host as sdkHost, listAppActions, pluginText, registerPluginStrings, runAppAction, SETTINGS_PLUGINS_AREA } from './sdk'

export interface PluginContextOptions {
  id: string
  /** Its name as the plugin gives it, shown over its lines in the pet's bubble. */
  name?: string
  /** The dashboard the plugin was read from: its backend calls go there and nowhere else. */
  host: string
}

type Dispose = () => void
export function createPluginContext({ id, name, host }: PluginContextOptions): { ctx: Record<string, unknown>; dispose: Dispose } {
  const source = `plugin:${id}`
  const disposers = new Set<Dispose>()
  const tracked = (dispose: Dispose): Dispose => {
    const once = () => {
      if (!disposers.delete(once)) return
      try {
        dispose()
      } catch (error) {
        console.error(`[plugin ${id}] cleanup threw`, error)
      }
    }
    disposers.add(once)
    return once
  }

  const register = (input: Partial<Contribution> & { id: string; area: string }): Dispose => {
    const contribution: Contribution = { ...input, id: `${id}:${input.id}`, pluginId: id, source }
    $contributions.set([...$contributions.get().filter(each => each.id !== contribution.id), contribution])
    return tracked(() => $contributions.set($contributions.get().filter(each => each !== contribution)))
  }
  const registerMany = (inputs: (Partial<Contribution> & { id: string; area: string })[]): Dispose => {
    const each = inputs.map(register)
    return () => each.forEach(dispose => dispose())
  }

  const http = shownHostHttp(host)
  const rest = <T,>(path: string, options: { method?: string; body?: unknown } = {}): Promise<T> => {
    const method = (options.method ?? (options.body === undefined ? 'GET' : 'POST')).toUpperCase() as 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE'
    return http<T>(method, pluginBackendPath(id, path), options.body)
  }

  const socket = (path: string, onMessage: (data: unknown) => void): Dispose => {
    let socketId: string | null = null
    let closed = false
    const stop = window.conduit.onLive(event => {
      if (event.id !== socketId || event.type !== 'message') return
      let data: unknown = event.data
      try {
        data = JSON.parse(event.data)
      } catch {
        // A plugin that sends text gets the text.
      }
      onMessage(data)
    })
    void window.conduit.liveOpen(pluginBackendPath(id, path)).then(opened => {
      if (!opened.ok) return
      socketId = opened.id
      if (closed) window.conduit.liveClose(opened.id)
    })
    return tracked(() => {
      closed = true
      stop()
      if (socketId) window.conduit.liveClose(socketId)
    })
  }

  const key = (name: string) => `hermes.plugin.${id}.${name}`
  const storage = {
    get: (name: string, fallback?: unknown) => {
      try {
        const kept = localStorage.getItem(key(name))
        return kept === null ? fallback : JSON.parse(kept)
      } catch {
        return fallback
      }
    },
    set: (name: string, value: unknown) => {
      try {
        localStorage.setItem(key(name), JSON.stringify(value))
      } catch {
        // A full or refused store keeps nothing, as a private window would.
      }
    },
    remove: (name: string) => localStorage.removeItem(key(name))
  }

  const unavailable = async () => false
  // Doors Conduit hasn't built yet answer as Hermes' do when a capability is missing, so a plugin that
  // asks carries on without them: a refusal, never a throw.
  const NOT_YET = 'Not available in CollaborativeIA yet'
  const refusing = <T extends object>(known: T): T =>
    new Proxy(known, {
      get: (target, name) => (name in target ? (target as Record<string | symbol, unknown>)[name] : async () => ({ ok: false, error: NOT_YET }))
    })
  const ctx: Record<string, unknown> = {
    source,
    register,
    registerMany,
    registerSettingsPage: (page: { id: string; title?: string; order?: number; render?: () => ReactNode }) =>
      register({ id: `settings:${page.id}`, area: SETTINGS_PLUGINS_AREA, title: page.title, order: page.order, render: page.render, data: page }),
    rest,
    socket,
    onEvent: (type: string, listener: Parameters<typeof sdkHost.onEvent>[1]) => tracked(sdkHost.onEvent(type, listener)),
    onDispose: (dispose: Dispose) => {
      tracked(dispose)
    },
    setTimeout: (run: () => void, ms: number) => {
      const timer = window.setTimeout(run, ms)
      return tracked(() => window.clearTimeout(timer))
    },
    setInterval: (run: () => void, ms: number) => {
      const timer = window.setInterval(run, ms)
      return tracked(() => window.clearInterval(timer))
    },
    addEventListener: (target: EventTarget, type: string, listener: EventListener, options?: AddEventListenerOptions | boolean) => {
      target.addEventListener(type, listener, options)
      return tracked(() => target.removeEventListener(type, listener, options))
    },
    storage,
    i18n: {
      register: (bundles: Parameters<typeof registerPluginStrings>[1]) => {
        registerPluginStrings(id, bundles)
        return tracked(() => forgetPluginStrings(id))
      },
      t: (name: string, ...args: unknown[]) => pluginText(id, name, ...args),
      // Conduit's language is set at launch, so it never changes under a plugin.
      onLocaleChange: () => tracked(() => {}),
      locale: () => (globalThis.navigator?.language ?? 'en')
    },
    os: {
      notify: unavailable,
      openExternal: unavailable,
      revealPath: unavailable,
      writeClipboard: (text: string) => navigator.clipboard.writeText(text).then(
        () => true,
        () => false
      )
    },
    files: refusing({ dataFolder: () => 'data' }),
    pet: pluginPet(id, name ?? id, tracked),
    preview: refusing({}),
    // Results are values, at once, as Hermes Desktop gives them.
    runAction: (action: string) => {
      const result = runAppAction(String(action))
      if (!result.ok) console.warn(`[plugin:${id}] runAction: ${result.error}`)
      return result
    },
    listActions: () => listAppActions()
  }

  return {
    ctx,
    dispose: () => {
      for (const dispose of [...disposers]) dispose()
      forgetPluginStrings(id)
    }
  }
}
