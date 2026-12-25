import { useEffect } from 'react'
import { PLUGINS_ENABLED_KEY, refreshPlugins, unloadAllPlugins } from '../plugins/manager'
import { hostState } from '../plugins/sdk'

/**
 * The dashboard's Hermes Desktop plugins in a window (plugins/manager.ts).
 * Every page of the app that draws a chat's transcript needs them: a plugin's
 * transcript directive (`transcript.directives`, e.g. GenUI's `::blocks`
 * layout) is drawn only where the plugin claiming it was loaded. The main
 * window reads them in App; a chat window, in a window of its own or docked,
 * draws the same replies and reads them for its own dashboard here (issue
 * 2076). The connection state plugins read (`host.state`) is this window's
 * dashboard, and the loaded copy goes when the window's page goes.
 */
export function useWindowPlugins(phase: string | undefined, url: string | null | undefined): void {
  const connected = phase === 'open' && !!url
  useEffect(() => {
    hostState.connectionId.set(url ?? '')
    hostState.gateway.set(connected ? 'open' : 'closed')
    if (connected && url) void refreshPlugins(url)
  }, [connected, url])
  // Turning a plugin on or off in another window of this app writes the shared
  // store; read the dashboard's list again so the new plugin draws here too.
  useEffect(() => {
    if (!connected || !url) return
    const onStorage = (event: StorageEvent) => {
      if (event.key === PLUGINS_ENABLED_KEY) void refreshPlugins(url, true)
    }
    window.addEventListener('storage', onStorage)
    return () => window.removeEventListener('storage', onStorage)
  }, [connected, url])
  useEffect(() => () => unloadAllPlugins(), [])
}
