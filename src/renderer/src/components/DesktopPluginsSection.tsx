/**
 * Settings > Skills & tools > Plugins: the Hermes Desktop plugins on this
 * dashboard (their desktop halves and standalone ones), each off until it's
 * turned on here. See plugins/manager.ts.
 */
import { useEffect } from 'react'
import { t } from '@shared/i18n'
import { $plugins, $pluginsServed, refreshPlugins, setPluginEnabled, type PluginRecord } from '../plugins/manager'
import { $contributions, askUntil } from '../plugins/contributions'
import { openPluginSettings, pluginSettingsPages } from '../plugins/settingsPages'
import { hostState, useValue } from '../plugins/sdk'

/** How often the list is asked for again while none has been read. */
const LIST_RETRY_MS = 5000

function note(plugin: PluginRecord): string | null {
  if (plugin.state === 'failed') return t('Did not load: {error}', { error: plugin.error ?? '' })
  if (plugin.state === 'loading') return t('Loading…')
  if (plugin.state !== 'on') return null
  const parts: string[] = []
  if (plugin.notShown.length) parts.push(t('Not shown in CollaborativeIA yet: {areas}', { areas: plugin.notShown.join(', ') }))
  if (plugin.missing.length) parts.push(t('Uses parts of Hermes Desktop that CollaborativeIA lacks: {names}', { names: plugin.missing.join(', ') }))
  return parts.join(' ') || null
}

export function DesktopPluginsSection({ host }: { host?: string }) {
  const plugins = useValue($plugins)
  const served = useValue($pluginsServed)
  const settings = pluginSettingsPages(useValue($contributions))
  useEffect(() => {
    // While the connection is down the list on screen stands; the window reads again once it is back.
    if (host && hostState.gateway.get() === 'open') void refreshPlugins(host)
  }, [host])
  useEffect(() => {
    // A first read that failed (a timeout, a drop) leaves nothing to show, so it is asked again until one answers,
    // each ask only after the last settled: a slow read is never replaced before it lands.
    if (!host || served !== null) return
    return askUntil(
      async () => {
        if (hostState.gateway.get() === 'open') await refreshPlugins(host)
      },
      () => $pluginsServed.get() !== null,
      LIST_RETRY_MS
    )
  }, [host, served])
  if (!host || served === false) return null
  const shown = plugins.filter(plugin => plugin.host === host)
  return (
    <section className="pset-section" data-desktop-plugins>
      <h2>{t('Hermes Desktop plugins')}</h2>
      <p className="meta">
        {t(
          'Pages and tools made for the Hermes desktop app, kept on this Hermes. A plugin you turn on runs inside CollaborativeIA with the same access CollaborativeIA has, so turn on only ones you trust.'
        )}
      </p>
      {served === null ? <p className="meta">{t('Loading…')}</p> : null}
      {served && !shown.length ? <p className="meta">{t('This Hermes has no desktop plugins.')}</p> : null}
      {shown.map(plugin => {
        const detail = note(plugin)
        return (
          <div key={plugin.folder} className="hp-row" data-plugin={plugin.folder}>
            <div className="hp-row-text">
              <div className="hp-row-name">{plugin.name ?? plugin.folder}</div>
              {plugin.packageName ? <div className="meta">{t('Part of the {name} plugin', { name: plugin.packageName })}</div> : null}
              {detail ? <div className={plugin.state === 'failed' ? 'error-text' : 'meta'}>{detail}</div> : null}
            </div>
            {plugin.id && settings.some(each => each.pluginId === plugin.id) ? (
              <button className="secondary hp-row-settings" onClick={() => openPluginSettings({ plugin: plugin.id ?? '', page: '' })}>
                {t('Settings')}
              </button>
            ) : null}
            <label className="switch">
              <input
                type="checkbox"
                role="switch"
                aria-label={t('Run {name} in CollaborativeIA', { name: plugin.name ?? plugin.folder })}
                checked={plugin.enabled}
                disabled={plugin.state === 'loading'}
                onChange={event => void setPluginEnabled(host, plugin.folder, event.target.checked)}
              />
              <span />
            </label>
          </div>
        )
      })}
    </section>
  )
}
