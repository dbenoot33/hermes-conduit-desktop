import { t } from '@shared/i18n'
import type { PcControlState } from '@shared/ipc'
import { pcAllowed } from '@shared/pcControl'
import { TalkControlSetting } from './TalkControlSetting'

/**
 * Settings › Browser & this computer › Control from Hermes: bots drive this computer from wherever
 * their Hermes runs (main/pcControl.ts). Off until turned on here, which
 * downloads the driver (Eric 2026-11-27: not everyone wants it); only the
 * bots ticked here can ask; each chat asks first; Stop is on the bar and
 * here. Turning it off can delete the driver too.
 */
export function PcControlSetting({ state, bots, host }: { state: PcControlState | null; bots: readonly { name: string; title: string }[]; host: string }) {
  if (!state) return null
  // Where cua-driver has no build, the section still shows and says so, rather than
  // vanishing from under the Settings search that finds its rows (desktop issue 1394).
  if (state.driver === 'unsupported') {
    return (
      <section className="settings-group">
        <h2>{t('Control from Hermes')}</h2>
        <dl className="settings-card pc-control-setting">
          <dt data-setting="browser.pcControl">{t('Let agents control this computer')}</dt>
          <dd>
            <p className="meta">{t('Control from Hermes isn’t available on this computer.')}</p>
          </dd>
        </dl>
      </section>
    )
  }
  const set = (change: Partial<PcControlState> & { bot?: { name: string; host: string; on: boolean } }) =>
    void window.conduit.pcControl.set(change).catch(() => undefined)
  // Ticks are kept per dashboard (desktop issue 729): this dashboard's bots, not same-named ones elsewhere.
  const toggleBot = (name: string, on: boolean) => host && set({ bot: { name, host, on } })
  const ticked = bots.filter(bot => pcAllowed(state.bots, host, bot.name))
  return (
    <section className="settings-group">
      <h2>{t('Control from Hermes')}</h2>
      <dl className="settings-card pc-control-setting">
        <dt data-setting="browser.pcControl">{t('Let agents control this computer')}</dt>
        <dd>
          <label className="toggle">
            <input type="checkbox" role="switch" checked={state.on} onChange={e => set({ on: e.target.checked })} />
            {t('Agents you pick can see this screen, click and type, wherever their Hermes runs')}
          </label>
          <p className="meta">{t('Each chat asks you here first. A bar on top of your screen shows while an agent is in control, with Stop ({keys}).', { keys: state.platform === 'mac' ? '⌘⌥⇧S' : 'Ctrl+Alt+Shift+S' })}</p>
          {state.platform === 'mac' && (
            <p className="meta">
              {t('The first time an agent uses this Mac, Cua Driver, which runs its actions, asks for Accessibility and Screen Recording in System Settings › Privacy & Security.')}
            </p>
          )}
          {state.platform === 'linux' && (
            <p className="meta">
              {t('On Linux, agents see X11 and XWayland windows; an app that draws only through Wayland isn’t visible. The driver needs AT-SPI, and libxi6 on a minimal install.')}
            </p>
          )}
          {state.on && state.driver === 'downloading' && <p className="meta">{t('Downloading the driver… {percent}%', { percent: Math.round(state.progress * 100) })}</p>}
          {state.on && (state.driver === 'failed' || state.driver === 'missing') && (
            <p className="meta">
              {t('The driver couldn’t be downloaded.')} <button className="link" onClick={() => void window.conduit.pcControl.install()}>{t('Try Again')}</button>
            </p>
          )}
          {!state.on && state.driver === 'ready' && (
            <p className="meta">
              {t('The driver is still downloaded.')} <button className="link" onClick={() => void window.conduit.pcControl.deleteDriver()}>{t('Delete It')}</button>
            </p>
          )}
          {state.active && (
            <p className="meta">
              {t('{agent} is controlling this computer', { agent: state.active.bot })}
              {state.active.host ? ` · ${state.active.host}` : ''} <button className="link" onClick={() => window.conduit.pcControl.stop()}>{t('Stop')}</button>
            </p>
          )}
        </dd>
        {state.on && (
          <>
            <dt data-setting="browser.pcName">{t('This computer’s name')}</dt>
            <dd>
              <input
                type="text"
                defaultValue={state.name}
                placeholder={state.shownName}
                maxLength={64}
                aria-label={t('This computer’s name')}
                onBlur={e => e.target.value !== state.name && set({ name: e.target.value.trim() })}
              />
              <p className="meta">{t('Agents use it to tell your computers apart.')}</p>
            </dd>
            <dt data-setting="browser.pcBots">{t('Agents allowed')}</dt>
            <dd>
              {bots.map(bot => (
                <label key={bot.name} className="toggle">
                  <input type="checkbox" checked={pcAllowed(state.bots, host, bot.name)} onChange={e => toggleBot(bot.name, e.target.checked)} />
                  {bot.title || bot.name}
                </label>
              ))}
              {!ticked.length && <p className="meta">{t('No agent can ask until you tick one.')}</p>}
              <p className="meta">{t('Ticks count on this dashboard only.')}</p>
            </dd>
          </>
        )}
        {state.on && state.driver === 'ready' && <TalkControlSetting key={host} host={host} />}
      </dl>
    </section>
  )
}
