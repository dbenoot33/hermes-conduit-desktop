import { useEffect, useState } from 'react'
import { t } from '@shared/i18n'
import type { ThisComputerState } from '@shared/ipc'
import { pcAllowed } from '@shared/pcControl'

export function useThisComputerState(): ThisComputerState | null {
  const [state, setState] = useState<ThisComputerState | null>(null)
  useEffect(() => {
    let live = true
    void window.conduit.thisComputer.state().then(next => live && setState(next), () => undefined)
    const stop = window.conduit.thisComputer.onState(next => setState(next))
    return () => {
      live = false
      stop()
    }
  }, [])
  return state
}

/**
 * Settings › Browser & this computer › Run on this computer (main/thisComputer.ts):
 * bots whose Hermes runs on another machine run commands and read and edit files
 * here, over this app's connection. Off until turned on, only the bots ticked
 * here, and each chat asks first (Eric 2026-12-13). Stop takes every chat's
 * permission back and ends what's running.
 */
export function ThisComputerSetting({ bots, host }: { bots: readonly { name: string; title: string }[]; host: string }) {
  const state = useThisComputerState()
  if (!state) return null
  const set = (change: { on?: boolean; bot?: { name: string; host: string; on: boolean } }) => void window.conduit.thisComputer.set(change).catch(() => undefined)
  const ticked = bots.filter(bot => pcAllowed(state.bots, host, bot.name))
  return (
    <section className="settings-group">
      <h2>{t('Run on this computer')}</h2>
      <dl className="settings-card this-computer-setting">
        <dt data-setting="browser.thisComputer">{t('Let agents run commands on this computer')}</dt>
        <dd>
          <label className="toggle">
            <input type="checkbox" role="switch" checked={state.on} onChange={e => set({ on: e.target.checked })} />
            {t('Agents you pick can run commands and read and edit files here, from a Hermes on another computer')}
          </label>
          <p className="meta">{t('Each chat asks you first. Hermes’ own approvals still apply to every command. Needs Hermes 1.0.3 or newer.')}</p>
          {state.on && !state.shellReady && (
            <p className="meta">
              {state.platform === 'windows'
                ? t('Commands need Git for Windows, which isn’t installed. Install it from git-scm.com, then restart CollaborativeIA.')
                : t('Commands need bash, which wasn’t found on this computer.')}
            </p>
          )}
          {state.on && state.shellReady && (
            <p className="meta">
              {state.screen
                ? t('Agents with Hermes’ computer_use tool can also see and use the screen with Control from Hermes’ driver. Its bar shows who while they do, with Stop.')
                : t('To let them also see and use the screen, download the driver under Control from Hermes.')}
            </p>
          )}
          {(state.running > 0 || state.asking > 0) && (
            <p className="meta">
              {state.running > 0 ? t('Commands running here: {count}', { count: state.running }) : t('An agent is asking to run here')}{' '}
              <button className="link" onClick={() => window.conduit.thisComputer.stop()}>{t('Stop')}</button>
            </p>
          )}
        </dd>
        {state.on && (
          <>
            <dt data-setting="browser.thisComputerBots">{t('Agents allowed')}</dt>
            <dd>
              {bots.map(bot => (
                <label key={bot.name} className="toggle">
                  <input type="checkbox" checked={pcAllowed(state.bots, host, bot.name)} onChange={e => host && set({ bot: { name: bot.name, host, on: e.target.checked } })} />
                  {bot.title || bot.name}
                </label>
              ))}
              {!ticked.length && <p className="meta">{t('No agent can ask until you tick one.')}</p>}
              <p className="meta">{t('Ticks count on this dashboard only. A Hermes on this same computer already works here and isn’t asked.')}</p>
            </dd>
          </>
        )}
      </dl>
    </section>
  )
}
