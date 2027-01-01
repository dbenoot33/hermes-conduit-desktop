import { useEffect, useRef } from 'react'
import { t } from '@shared/i18n'
import { gateway } from '../gateway'
import {
  CHECK_PATH,
  canUpdateHere,
  claimRestartAsk,
  dismissRestart,
  dismissUpdate,
  hostBusy,
  releaseRestartAsk,
  restartInProgress,
  startCheck,
  startRestart,
  startUpdate,
  updateInProgress,
  useHostActions,
  type RestartStage,
  type RestartState,
  type UpdateCheck,
  type UpdateState,
  type UpdateStep,
  updatedElsewhere
} from '../state/hostActions'
import { ask } from '../state/dialogs'
import { GatewayWait } from './GatewayWait'
import { Spinner } from './Spinner'
import { ScopeNote } from './SettingsScope'

// Hermes' update check probes its checkout's git remotes and can take most of a minute (40 s on a real host).
const request = (method: 'GET' | 'POST', path: string) =>
  gateway.http(method, path, method === 'POST' ? {} : undefined, path.startsWith(CHECK_PATH) ? 90_000 : 30_000)

/**
 * Restart Gateway's question, then the restart: Settings > Connection's button, and `/restart` typed in a chat or in
 * Quick Ask (hermes-conduit issue 4292). `confirm` is the asker's own, so a page's question dies with the page.
 */
export async function confirmGatewayRestart(host: string, confirm: (text: string, options: { confirm?: string }) => Promise<boolean> = ask) {
  // A restart or an update already under way: nothing to ask, as Settings' button is off then.
  if (hostBusy(host)) return
  // Another window of this host already has the question up (desktop#1588): it asks once, for the app.
  if (!claimRestartAsk(host)) return
  try {
    const text = `${t('Restart the gateway?')}\n\n${t(
      "Hermes restarts its gateway process. Messaging channels, running sessions and any profiles that share this gateway reconnect once it's back."
    )}`
    if (await confirm(text, { confirm: t('Restart Gateway') })) void startRestart(host, request)
  } finally {
    releaseRestartAsk(host)
  }
}

interface Row {
  title: string
  detail?: string
  /** The detail is Hermes' own log line, shown verbatim. */
  log?: boolean
  command?: string
  tone: 'busy' | 'good' | 'news' | 'warn' | 'bad' | 'calm'
}

function Status({ row, onDismiss }: { row: Row; onDismiss?: () => void }) {
  return (
    <div className={`host-status tone-${row.tone}`} role="status">
      <span className="host-status-mark" aria-hidden="true">
        {row.tone === 'busy' ? <Spinner /> : row.tone === 'good' ? '✓' : row.tone === 'news' ? '↑' : row.tone === 'calm' ? 'i' : '!'}
      </span>
      <div className="host-status-text">
        <strong>{row.title}</strong>
        {row.detail ? <div className={row.log ? 'meta host-log' : 'meta'}>{row.detail}</div> : null}
        {row.command ? (
          <div className="host-command-row">
            <code className="host-command">{row.command}</code>
            <button className="link" onClick={() => void navigator.clipboard.writeText(row.command!)}>
              {t('Copy')}
            </button>
          </div>
        ) : null}
      </div>
      {onDismiss && row.tone !== 'busy' ? (
        <button className="link" aria-label={t('Dismiss')} onClick={onDismiss}>
          ✕
        </button>
      ) : null}
    </div>
  )
}

/** How the gateway's restart goes, or how it ended. */
export function RestartStatus({ state }: { state: RestartState }) {
  const row = restartRow(state)
  return row ? <Status row={row} /> : null
}

const available = (check: UpdateCheck) =>
  check.sourceVersion ? t('Hermes {version} is available', { version: check.sourceVersion }) : t('An update is available')

function stepTitle(step: UpdateStep): string {
  if (step === 'starting') return t('Asking Hermes to update…')
  if (step === 'updating') return t('Updating Hermes…')
  return t('Hermes is restarting on the new version…')
}

function updateRow(state: UpdateState): Row | null {
  switch (state.kind) {
    case 'idle':
      return null
    case 'checking':
      return { title: t('Checking for updates…'), tone: 'busy' }
    case 'checked': {
      const check = state.check
      const elsewhere = updatedElsewhere(check)
      if (elsewhere?.kind === 'container')
        return {
          title: t('Updates are managed by the container'),
          detail: elsewhere.example
            ? t('Update the container where it runs, for example with Docker Compose:')
            : t('Pull the new image, then restart the container where it runs:'),
          command: elsewhere.command,
          tone: 'calm'
        }
      if (elsewhere?.kind === 'build') return { title: t("This build doesn't get updates"), detail: t('Ask whoever made it for a new build.'), tone: 'calm' }
      if (canUpdateHere(check)) return { title: available(check), tone: 'news' }
      // An install this dashboard can't update in place.
      if (check.updateAvailable) return { title: available(check), detail: check.message, command: check.updateCommand, tone: 'warn' }
      if (check.behind === undefined && !check.canApply && check.updateCommand)
        return { title: t('Update Hermes on the host'), detail: check.message, command: check.updateCommand, tone: 'warn' }
      if (check.behind === undefined) return { title: t("Couldn't check for updates"), detail: check.message, tone: 'warn' }
      return { title: t('Hermes is up to date'), detail: check.message, tone: 'good' }
    }
    case 'updating':
      return { title: stepTitle(state.step), detail: state.detail, log: true, tone: 'busy' }
    case 'updated':
      return { title: state.version ? t('Hermes updated to {version}', { version: state.version }) : t('Hermes updated'), tone: 'good' }
    case 'failed':
      return { title: t("Couldn't update Hermes"), detail: state.detail, log: true, tone: 'bad' }
    case 'checkFailed':
      return { title: t("Couldn't check for updates"), detail: state.detail, tone: 'warn' }
    case 'manual':
      return { title: t('Update Hermes on the host'), detail: state.message, command: state.command, tone: 'warn' }
    case 'notBackYet':
      return { title: t("Hermes isn't back yet"), detail: t('The update may still be running. Check for updates again in a few minutes.'), tone: 'warn' }
    case 'unsupported':
      return { title: t("This Hermes can't update from CollaborativeIA"), detail: t('Run hermes update on the host.'), tone: 'warn' }
  }
}

function stageTitle(stage: RestartStage): string {
  if (stage === 'draining') return t('Letting running tasks finish…')
  if (stage === 'starting') return t('Starting the gateway…')
  return t('Stopping the gateway…')
}

function restartRow(state: RestartState): Row | null {
  switch (state.kind) {
    case 'idle':
      return null
    case 'requesting':
      return { title: t('Asking Hermes to restart the gateway…'), tone: 'busy' }
    case 'restarting':
      return { title: stageTitle(state.stage), detail: state.detail, log: true, tone: 'busy' }
    case 'restarted':
      return {
        title: t('Gateway restarted'),
        detail: state.sharedProfiles.length ? t('Profiles on this gateway: {profiles}', { profiles: state.sharedProfiles.join(', ') }) : undefined,
        tone: 'good'
      }
    case 'failed':
      return { title: t("Couldn't restart the gateway"), detail: state.detail, log: true, tone: 'bad' }
    case 'failedToStart':
      return { title: t("The gateway didn't start"), detail: t('Run hermes gateway status on the host to see why.'), tone: 'bad' }
    case 'notBackYet':
      return {
        title: t("The gateway isn't back yet"),
        detail: t('It may still be finishing running tasks. Run hermes gateway status on the host to check.'),
        tone: 'warn'
      }
    case 'unsupported':
      return {
        title: t("This Hermes can't restart its gateway from CollaborativeIA"),
        detail: t('Update Hermes, or run hermes gateway restart on the host.'),
        tone: 'warn'
      }
  }
}

/** What the Available row says: the version Hermes would move to, "Up to date", or a dash when that isn't known. */
function availableVersion(check: UpdateCheck | null): string {
  if (!check) return '—'
  if (check.updateAvailable) return check.sourceVersion || '—'
  return check.behind === 0 ? t('Up to date') : '—'
}

/**
 * Hermes' version rows (Settings > Updates: what is installed, what is
 * available and what's new, Update Hermes, Check for Updates) and Restart
 * Gateway (Settings > Connection) with each step as it lands. `part` draws
 * one of the two; none draws both.
 */
export function HostActions({ host, connected, part }: { host: string; connected: boolean; part?: 'update' | 'gateway' }) {
  const { update, restart, version } = useHostActions(host)
  const busy = updateInProgress(update) || restartInProgress(restart) || !connected

  /**
   * The confirmation this page has up, if any. `DialogHost` sits outside the Shell that remounts this
   * page on a dashboard switch, so an open dialog would outlive the page that asked it; answering it
   * later would run the action on neither host and wipe the newly-shown host's panel (issue 1359).
   * So the dialog dies with the page, as `dialogs.ts` asks of every question (#1241, #1295, #1322).
   */
  const asking = useRef<AbortController | null>(null)
  useEffect(() => () => asking.current?.abort(), [])
  /** `ask` with this page's signal: the promise answers false if the page went away first. */
  const confirm = async (text: string, options: { confirm?: string; destructive?: boolean } = {}) => {
    asking.current?.abort()
    const mine = new AbortController()
    asking.current = mine
    try {
      return await ask(text, { ...options, signal: mine.signal })
    } finally {
      if (asking.current === mine) asking.current = null
    }
  }

  // Hermes answers from its cache, so opening Settings is cheap; an update's outcome stays.
  useEffect(() => {
    if (connected && ['idle', 'checked', 'checkFailed'].includes(update.kind)) void startCheck(host, request, false)
    // Once per host and connection.
  }, [host, connected])
  // Hermes back after an update that wasn't back yet checks again, so the version shows. A dismissed row stays dismissed.
  const previous = useRef(update.kind)
  useEffect(() => {
    const was = previous.current
    previous.current = update.kind
    if (connected && was === 'notBackYet' && update.kind === 'idle') void startCheck(host, request, false)
  }, [update.kind, host, connected])

  const check = update.kind === 'checked' ? update.check : null
  const elsewhere = check ? updatedElsewhere(check) : null
  const row = updateRow(update)
  const restartShown = restartRow(restart)

  const confirmUpdate = async () => {
    const lines = [t("Hermes pulls the new version and restarts. Chats and messaging channels pause until it's back.")]
    if (check?.rollbackTo)
      lines.push(t('This host is newer than the {release} release; updating moves it back to that release.', { release: check.rollbackTo }))
    if (!(await confirm(`${t('Update Hermes on your host?')}\n\n${lines.join('\n\n')}`, { confirm: t('Update Hermes') }))) return
    void startUpdate(host, request, t("Hermes can't update itself here."), () => void window.conduit.reconnect())
  }

  const confirmRestart = () => confirmGatewayRestart(host, confirm)

  return (
    <>
      {part === 'gateway' ? null : (
        <>
          <dt data-setting="updates.hermes">Hermes</dt>
          <dd className="host-actions">
            <ScopeNote setting="updates.hermes" />
            <dl className="updates-versions">
              <dt>{t('Installed')}</dt>
              <dd>{check?.currentVersion ?? version ?? '—'}</dd>
              <dt>{t('Available')}</dt>
              <dd>{availableVersion(check)}</dd>
            </dl>
            {row ? <Status row={row} onDismiss={update.kind === 'checked' || update.kind === 'checking' ? undefined : () => dismissUpdate(host)} /> : null}
            {check && canUpdateHere(check) && check.commits.length ? (
              <div className="host-news">
                <div className="meta">{t("What's new")}</div>
                <ul>
                  {check.commits.slice(0, 6).map(commit => (
                    <li key={commit.sha} className="meta">
                      {commit.summary}
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
            <div className="pset-actions">
              {check && canUpdateHere(check) ? (
                <button className="primary" disabled={busy} onClick={confirmUpdate}>
                  {t('Update Hermes')}
                </button>
              ) : null}
              {/* Updated outside the dashboard: there's nothing to check or run from here. */}
              {elsewhere ? null : (
                <button className="secondary" disabled={busy} onClick={() => void startCheck(host, request, true)}>
                  {t('Check for Updates')}
                </button>
              )}
            </div>
            {elsewhere ? null : (
              <p className="meta settings-caption">
                {t("Update Hermes runs hermes update on your host. Hermes restarts on the new version, and CollaborativeIA reconnects when it's back.")}
              </p>
            )}
          </dd>
        </>
      )}
      {part === 'update' ? null : (
        <>
          <dt data-setting="connection.gateway">{t('Gateway')}</dt>
          <dd className="host-actions">
            <ScopeNote setting="connection.gateway" />
            {restartShown ? <Status row={restartShown} onDismiss={() => dismissRestart(host)} /> : null}
            {restart.kind === 'restarting' && restart.stage === 'draining' ? <GatewayWait /> : null}
            <div className="pset-actions">
              <button className="secondary" disabled={busy} onClick={confirmRestart}>
                {t('Restart Gateway')}
              </button>
            </div>
          </dd>
        </>
      )}
    </>
  )
}
