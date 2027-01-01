import { useCallback, useEffect, useRef, useState } from 'react'
import { t } from '@shared/i18n'
import type { PluginRelease } from '@shared/ipc'
import {
  FEATURES,
  REPOSITORY,
  STEP_COUNT,
  canUpdateHere,
  heldVersion,
  offeredVersion,
  parseChangelog,
  releaseNotes,
  restartPending,
  runningVersion,
  serves,
  stashedEditsNote,
  stepNumber,
  updateAvailable,
  type ChangeKind,
  type PluginStatus,
  type UpdateState,
  type UpdateStep
} from '../state/plugin'
import { GatewayWait } from './GatewayWait'
import { useMouseBack } from '../state/mouseBack'
import { currentUpdate, readStatus, runUpdate, setUpdate, settleUpdateRow, updateStartedAt, useUpdateRow } from '../state/pluginUpdate'
import { dashboardHost } from '../state/dashboardProfile'
import { hostName } from '../state/hostNames'
import { keptStateLabel, useKeptHosts } from '../state/keptHosts'
import {
  dismissHostUpdate,
  forgetHostPluginRows,
  hostUpdateRunning,
  readHostPlugin,
  runHostUpdate,
  settleHostRow,
  useHostPluginRows,
  type HostPluginRow
} from '../state/otherHostsPluginUpdate'
import type { KeptHost } from '@shared/ipc'
import { onChannelTold, pickChannelHere, shownChannel, type ChannelChoice } from '../state/pluginChannel'
import { Select } from './Select'
import { SettingsBack } from './SettingsBack'
import { PageScope } from './SettingsScope'

function featureTitle(id: string): string {
  switch (id) {
    case 'chatTakeover':
      return t('Taking chats over from Hermes Desktop')
    case 'savedCalls':
      return t('Saved voice calls')
    case 'liveVoiceContext':
      return t('Memory, personality and web search in live voice')
    case 'geminiLive':
      return t('Gemini Live')
    case 'qwenLive':
      return t('Qwen Live')
    case 'gptLive':
      return t('GPT-Live')
    case 'grokLive':
      return t('Grok Live')
    case 'encryptedNotifications':
      return t('Encrypted notifications')
    case 'pairing':
      return t('Pairing from CollaborativeIA')
    case 'hermesCalls':
      return t('Calls from Hermes')
    case 'agentSettings':
      return t('Let Hermes change settings')
    case 'healthSync':
      return t('Health data')
    default:
      return t('Updates from CollaborativeIA')
  }
}

function stepTitle(step: UpdateStep, chats = 1): string {
  switch (step) {
    case 'downloading':
      return t('Downloading the plugin…')
    case 'draining':
      return t('Letting running tasks finish…')
    case 'restartingGateway':
      return t('Restarting the gateway…')
    case 'waitingForChats':
      return t('Waiting for {count} running chats to finish…', { count: String(chats) })
    default:
      return t('Restarting the dashboard…')
  }
}

function degradedText(code: string): string {
  if (code === 'workstream-recovery')
    return t(
      "A workstream that a Hermes restart stops stays interrupted instead of picking up again, because the plugin couldn't find how this Hermes stops its turns."
    )
  if (code === 'workspace-files') return t("The Folder is closed: Hermes couldn't say which folder it keeps files in. Check the files settings on the host.")
  return t("The plugin reports a limit on this host that this version of CollaborativeIA doesn't know ({code}).", { code })
}

const kindTitle = (kind: ChangeKind) => (kind === 'security' ? t('Security fixes') : kind === 'fixes' ? t('Fixes') : t('New and improved'))

function formatDay(day: string): string {
  const date = new Date(`${day}T00:00:00Z`)
  return Number.isNaN(date.getTime()) ? day : date.toLocaleDateString(undefined, { dateStyle: 'medium', timeZone: 'UTC' })
}

function elapsed(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000))
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}

/** Settings > Conduit plugin, after the phone's: the version, what an update brings, Update, and what the plugin does here. */
export function ConduitPluginPage({ onBack }: { onBack: () => void }) {
  useMouseBack(onBack)
  const [status, setStatus] = useState<PluginStatus>({ state: 'unknown' })
  const [checking, setChecking] = useState(true)
  const [release, setRelease] = useState<PluginRelease>({ version: null, stable: null, changelog: null })
  const [confirming, setConfirming] = useState(false)
  const [showsCommands, setShowsCommands] = useState(false)
  const [, tick] = useState(0)
  // A row from another dashboard, or a held scan whose job moved on, goes (desktop#289, #318).
  const current = useUpdateRow()
  // A run started from another dashboard's page goes on once this is the one on screen: it stays this page's.
  const own = dashboardHost()
  const farHere = useHostPluginRows().get(own)
  const farRunning = farHere?.update.phase === 'updating'
  // Its held scan waits on its own Update Anyway, as this dashboard's does.
  const farBusy = farRunning || farHere?.update.phase === 'scanHeld'

  const refresh = useCallback(async () => {
    setChecking(true)
    setStatus(await readStatus())
    setChecking(false)
  }, [])
  useEffect(() => {
    void refresh()
    window.conduit
      .pluginRelease()
      .then(setRelease)
      .catch(() => undefined)
  }, [refresh])
  // Told which versions to install: what it keeps now decides what's on offer.
  useEffect(() => onChannelTold(host => void (host === own && refresh())), [own, refresh])
  useEffect(() => {
    if (current.phase !== 'updating') return
    const timer = setInterval(() => tick(n => n + 1), 1000)
    return () => clearInterval(timer)
  }, [current.phase])
  const farRan = useRef(false)
  useEffect(() => {
    if (farRan.current && !farRunning) void refresh()
    farRan.current = farRunning
  }, [farRunning, refresh])
  useEffect(() => {
    // No plugin, or an update the host couldn't run: the steps open by themselves.
    if (status.state === 'missing' || current.phase === 'failed') setShowsCommands(true)
  }, [status.state, current.phase])

  // The newest one, and what an update brings here: a host on Stable versions only stays on its own.
  const latest = release.version
  const offered = offeredVersion(status, latest)
  const update = (acceptScan = false) => void runUpdate(() => void refresh(), acceptScan, latest, undefined, heldVersion(status))
  useEffect(() => {
    // A finished outcome a later report settles goes, its own and one brought home, as the phone's do (hermes-conduit#3477).
    if (status.state !== 'reported') return
    void settleUpdateRow(status, latest)
    void settleHostRow(own, status, latest)
  }, [status, latest, own])
  const available = updateAvailable(status, latest)
  const restart = restartPending(status)
  const managed = status.state === 'reported' && status.managedBy !== null
  const running = runningVersion(status)
  const notes =
    available && offered ? releaseNotes(parseChangelog(release.changelog), running ?? (status.state === 'reported' ? status.version : null), offered) : null
  const canUpdate = canUpdateHere(status)
  const showsAction = current.phase !== 'updating' && !farBusy && (available || restart)

  const statusText = (() => {
    if (status.state === 'unknown')
      return checking ? t("Checking this dashboard's notifier…") : t("Couldn't reach this dashboard's notifier. Open this page again to retry.")
    if (status.state === 'missing')
      return t("Missing or out of date on this dashboard's host, so features like taking chats over from Hermes Desktop won't work.")
    if (available && offered) return t('Version {version} is available.', { version: offered })
    if (restart) return t('The new plugin is on the host. Hermes needs a restart to use it.')
    if (managed)
      return status.managedBy ? t('{name} keeps the plugin up to date.', { name: status.managedBy }) : t("This dashboard's host keeps the plugin up to date.")
    return t("Up to date on this dashboard's host")
  })()

  const confirmText = managed
    ? t('The new plugin is already on the host. Hermes restarts its gateway and dashboard to run it, once running chats finish.')
    : t(
        "Hermes updates the plugin on the host, then restarts its gateway and dashboard once running chats finish. You can close CollaborativeIA: you'll get a notification when it's done."
      )

  return (
    <div className="pset">
      <div className="pulse-head">
        <SettingsBack onBack={onBack} />
        <h1>{t('CollaborativeIA plugin')}</h1>
      </div>
      <PageScope page="plugin" />
      <p className="meta">
        {t("The plugin on your Hermes host serves CollaborativeIA's notifications, live voice, calls from Hermes and more. Each dashboard's host has its own copy.")}
      </p>

      <section className="pset-section">
        <div className="pset-row">
          <span>{t('Version')}</span>
          <span className={available || restart ? 'plugin-version attention' : 'plugin-version meta'}>{running ?? '—'}</span>
        </div>
        <p className="meta">{statusText}</p>
        {status.state === 'reported'
          ? status.degraded.map(code => (
              <p key={code} className="plugin-degraded">
                ⚠ {degradedText(code)}
              </p>
            ))
          : null}
        {notes ? (
          <>
            {notes.released || notes.security ? (
              <p className={notes.security ? 'plugin-degraded' : 'meta'}>
                {[notes.released ? t('Released {day}', { day: formatDay(notes.released) }) : null, notes.security ? t('Includes security fixes') : null]
                  .filter(Boolean)
                  .join(' · ')}
              </p>
            ) : null}
            {notes.changes.length ? (
              <details className="plugin-notes">
                <summary>{t("What's new in {version}", { version: notes.version })}</summary>
                {(['security', 'fixes', 'new'] as ChangeKind[]).map(kind => {
                  const items = notes.changes.filter(c => c.kind === kind)
                  if (!items.length) return null
                  return (
                    <div key={kind} className={`plugin-kind ${kind}`}>
                      <h3>{kindTitle(kind)}</h3>
                      <ul>
                        {items.map((change, index) => (
                          <li key={`${change.version}-${index}`}>
                            <span className="meta">{change.version}</span> {change.text}
                          </li>
                        ))}
                      </ul>
                    </div>
                  )
                })}
              </details>
            ) : null}
          </>
        ) : null}
        {showsAction ? (
          <>
            {confirming ? (
              <div className="plugin-confirm">
                <p>
                  <strong>{managed || (restart && !available) ? t('Finish the update?') : t('Update the CollaborativeIA plugin?')}</strong>
                </p>
                <p className="meta">{confirmText}</p>
                <div className="pset-actions">
                  <button className="secondary" onClick={() => setConfirming(false)}>
                    {t('Cancel')}
                  </button>
                  <button
                    className="primary"
                    onClick={() => {
                      setConfirming(false)
                      update()
                    }}
                  >
                    {managed || (restart && !available) ? t('Restart Hermes') : t('Update and Restart Hermes')}
                  </button>
                </div>
              </div>
            ) : (
              <button className="primary" disabled={!canUpdate} onClick={() => setConfirming(true)}>
                {restart && !available ? t('Finish Update') : t('Update to {version}', { version: offered ?? '' })}
              </button>
            )}
            {!canUpdate ? <p className="meta">{t('Update Hermes, or run the commands under Do it manually.')}</p> : null}
          </>
        ) : null}
        <UpdateRow
          state={current}
          capabilities={status.state === 'reported' ? status.capabilities : null}
          onDismiss={() => setUpdate({ phase: 'idle' })}
          onAcceptScan={canUpdate ? () => update(true) : null}
        />
        {farHere && farHere.update.phase !== 'idle' ? (
          <UpdateRow
            state={farHere.update}
            capabilities={status.state === 'reported' ? status.capabilities : null}
            startedAt={farHere.startedAt}
            showsWait
            onDismiss={() => dismissHostUpdate(own)}
            onAcceptScan={canUpdate ? () => void runHostUpdate(own, true, latest) : null}
          />
        ) : null}
      </section>

      <OtherDashboards
        latest={latest}
        thisNeedsUpdate={canUpdate && current.phase !== 'updating' && !farBusy && current.phase !== 'scanHeld' && (available || restart)}
        onUpdateThis={() => update()}
      />

      <PluginUpdates status={status} managed={managed} />

      {status.state === 'reported' ? (
        <section className="pset-section">
          <h2>{t('What it does here')}</h2>
          <ul className="plugin-features">
            {FEATURES.map(feature => {
              const served = serves(status, feature.capabilities)
              return (
                <li key={feature.id} className={served ? 'on' : undefined}>
                  <span aria-hidden="true">{served ? '✓' : '–'}</span>
                  <span>{featureTitle(feature.id)}</span>
                  <span className="meta">{served ? t('Supported') : managed ? t('Not on this host') : t('Update needed')}</span>
                </li>
              )
            })}
          </ul>
        </section>
      ) : null}

      {!managed ? (
        <section className="pset-section">
          <h2>{t('Do it manually')}</h2>
          <details open={showsCommands} onToggle={e => setShowsCommands((e.target as HTMLDetailsElement).open)}>
            <summary className="meta">{t("Run these on the dashboard's host when CollaborativeIA can't update it, such as on an older Hermes.")}</summary>
            <ol className="plugin-commands">
              <li>
                <span>{status.state === 'missing' ? t('Install the notifier') : t('Update the notifier')}</span>
                <code>{status.state === 'missing' ? `hermes plugins install ${REPOSITORY} --enable` : 'hermes plugins update conduit_push'}</code>
              </li>
              <li>
                <span>{t('Restart the gateway')}</span>
                <code>hermes gateway restart</code>
              </li>
            </ol>
            <p className="meta">{t('Then restart the Hermes dashboard, so it serves the new plugin.')}</p>
          </details>
        </section>
      ) : null}
    </div>
  )
}

/** Which versions this Hermes installs, the phone's Update notices without its notices, which this app doesn't have (state/pluginChannel.ts). */
function PluginUpdates({ status, managed }: { status: PluginStatus; managed: boolean }) {
  // What was picked here, until the plugin says what it keeps.
  const [picked, setPicked] = useState<ChannelChoice | null>(null)
  useEffect(() => setPicked(null), [status])
  const held = heldVersion(status)
  const shown = picked ?? shownChannel(status)
  // Stable just picked, and its Hermes hasn't answered yet: nothing to say of it so far. None without a plugin either.
  const says = managed || (status.state === 'reported' && (shown === 'latest' || !!held || !status.channel))
  return (
    <section className="pset-section">
      <h2>{t('Plugin updates')}</h2>
      <div className="pset-row">
        <span data-setting="plugin.updates">{t('Versions to install')}</span>
        <Select
          value={shown}
          onChange={next => {
            setPicked(next as ChannelChoice)
            pickChannelHere(next as ChannelChoice)
          }}
          aria-label={t('Versions to install')}
        >
          <option value="stable">{t('Stable versions only')}</option>
          <option value="latest">{t('Every new version')}</option>
        </Select>
      </div>
      {says && <p className="meta">
        {managed
          ? t("This dashboard's host keeps the plugin up to date, so this choice is for your other dashboards.")
          : shown === 'latest'
            ? t("On this dashboard, Hermes' own nightly plugin update brings the newest version.")
            : held
              ? t("On this dashboard, Hermes' own nightly plugin update stops at {version} until you update CollaborativeIA.", { version: held })
              : t("Stable versions only stays on the plugin version that came with your CollaborativeIA. This dashboard's plugin needs one update first; until then Hermes installs the newest.")}
      </p>}
    </section>
  )
}

function UpdateRow({
  state,
  capabilities,
  onDismiss,
  onAcceptScan,
  startedAt = updateStartedAt(),
  showsWait = true
}: {
  state: UpdateState
  /** The plugin's, read when the page opened: the wait's list needs it to name the work (0.135+). */
  capabilities: string[] | null
  onDismiss: () => void
  onAcceptScan: (() => void) | null
  /** When the run started: this dashboard's, unless another dashboard's row says. */
  startedAt?: number
  /** The running-work list and Restart Now under the drain step: this dashboard's only. */
  showsWait?: boolean
}) {
  if (state.phase === 'idle') return null
  let title: string
  let detail: string | null = null
  let tone = ''
  switch (state.phase) {
    case 'updating':
      title = stepTitle(state.step, state.chats)
      break
    case 'updated':
      title = state.version ? t('CollaborativeIA plugin {version} is ready', { version: state.version }) : t('The CollaborativeIA plugin is up to date')
      if (state.stashedEdits) detail = stashedEditsNote()
      tone = 'ok'
      break
    case 'needsDashboardRestart':
      if (state.restartsSkipped) {
        // A host that restarted nothing: the gateway runs the old plugin too (notifier issue 1397).
        const onHost = t('The new plugin is on the host. Hermes needs a restart to use it.')
        title = t('Restart Hermes')
        detail = state.detail ? `${onHost} ${state.detail}` : onHost
        tone = 'warn'
        break
      }
      title = t('Restart the Hermes dashboard to finish')
      detail = state.detail
        ? `${t('The gateway restarted and runs the new plugin. Only the dashboard still runs the old one.')} ${state.detail}`
        : t('The new plugin is on the host, and only the dashboard still runs the old one. Restart the dashboard on the host once.')
      tone = 'warn'
      break
    case 'failed':
      title = t("Couldn't update the CollaborativeIA plugin")
      detail = state.detail
      tone = 'bad'
      break
    case 'scanHeld': {
      title = t('Hermes held the update for your OK')
      const notShown = state.count - state.findings.length
      detail = [
        state.count
          ? t("Hermes' install scan on the host asks you to confirm this update. Findings: {count}", { count: String(state.count) })
          : t("Hermes' install scan on the host asks you to confirm this update."),
        ...state.findings.map(line => `• ${line}`),
        notShown > 0 ? t('Not shown here: {count}', { count: String(notShown) }) : null,
        t("An older Hermes' scan often flags the plugin's own tests. Update Anyway accepts the scan for this update only; updating Hermes clears it for good.")
      ]
        .filter(Boolean)
        .join('\n')
      tone = 'warn'
      break
    }
    default:
      title = t('Still updating on the host')
      detail = t("The update is still running on the host. You'll get a notification when it's done.")
  }
  return (
    <div className={`plugin-update ${tone}`} role="status">
      <div className="plugin-update-text">
        <strong>{title}</strong>
        {state.phase === 'updating' ? (
          <>
            <progress max={STEP_COUNT} value={stepNumber(state.step)} />
            <span className="meta">
              {t('Step {current} of {last} · {time}', {
                current: String(stepNumber(state.step)),
                last: String(STEP_COUNT),
                time: elapsed(Date.now() - startedAt)
              })}
            </span>
            {state.step === 'draining' && showsWait ? <GatewayWait capabilities={capabilities} /> : null}
          </>
        ) : null}
        {detail ? <span className={state.phase === 'scanHeld' ? 'meta plugin-scan-findings' : 'meta'}>{detail}</span> : null}
      </div>
      {state.phase === 'scanHeld' && onAcceptScan ? (
        <button className="primary" onClick={onAcceptScan}>
          {t('Update Anyway')}
        </button>
      ) : null}
      {state.phase !== 'updating' ? (
        <button className="staged-remove" aria-label={t('Dismiss')} title={t('Dismiss')} onClick={onDismiss}>
          ×
        </button>
      ) : null}
    </div>
  )
}

/** Whether a row's plugin waits on an update or its restart, and Conduit can run it there. */
function hostNeedsUpdate(row: HostPluginRow, latest: string | null): boolean {
  return canUpdateHere(row.status) && (updateAvailable(row.status, latest) || restartPending(row.status))
}

/**
 * The other combined dashboards' plugins, each with its version and Update, and Update All for every
 * dashboard that needs one, this one included: no switch to update each (Eric, 2026-11-28).
 */
function OtherDashboards({ latest, thisNeedsUpdate, onUpdateThis }: { latest: string | null; thisNeedsUpdate: boolean; onUpdateThis: () => void }) {
  const own = dashboardHost()
  const kept = useKeptHosts(own).filter(h => h.url !== own)
  const rows = useHostPluginRows()
  const [confirmingAll, setConfirmingAll] = useState(false)
  const [, tick] = useState(0)
  const live = kept.filter(h => h.state === 'live').map(h => h.url)
  const liveKey = live.join('\n')
  useEffect(() => {
    // Asked on every visit, and as each one connects; a run going reads it when it ends.
    for (const host of liveKey ? liveKey.split('\n') : []) if (!hostUpdateRunning(host)) void readHostPlugin(host, latest)
  }, [liveKey, latest])
  useEffect(() => onChannelTold(host => void (host !== own && !hostUpdateRunning(host) && readHostPlugin(host, latest))), [own, latest])
  const keptKey = kept.map(h => h.url).join('\n')
  // The one on screen keeps a row it brought home (a run started before the switch).
  useEffect(() => forgetHostPluginRows([...(keptKey ? keptKey.split('\n') : []), own]), [keptKey, own])
  const anyRunning = kept.some(h => rows.get(h.url)?.update.phase === 'updating')
  useEffect(() => {
    if (!anyRunning) return
    const timer = setInterval(() => tick(n => n + 1), 1000)
    return () => clearInterval(timer)
  }, [anyRunning])
  const due = live.filter(host => {
    const row = rows.get(host)
    // A held scan waits on its own Update Anyway.
    return !!row && row.update.phase !== 'updating' && row.update.phase !== 'scanHeld' && hostNeedsUpdate(row, latest)
  })
  const allCount = due.length + (thisNeedsUpdate ? 1 : 0)
  // Only Update All's button opens its confirmation: one left open while the count fell doesn't come back by itself.
  useEffect(() => {
    if (allCount < 2) setConfirmingAll(false)
  }, [allCount])
  if (!kept.length) return null
  return (
    <section className="pset-section">
      <h2>{t('Other dashboards')}</h2>
      <p className="meta">{t('Your combined dashboards, each with its own copy of the plugin. Update them here without switching.')}</p>
      {kept.map(host => (
        <OtherDashboardRow key={host.url} host={host} row={rows.get(host.url)} latest={latest} />
      ))}
      {allCount > 1 ? (
        confirmingAll ? (
          <div className="plugin-confirm">
            <p>
              <strong>{t('Update the plugin on every dashboard that needs it?')}</strong>
            </p>
            <p className="meta">
              {t(
                "Each host updates its plugin, then restarts its gateway and dashboard once running chats finish. You'll get a notification as each one is done."
              )}
            </p>
            <div className="pset-actions">
              <button className="secondary" onClick={() => setConfirmingAll(false)}>
                {t('Cancel')}
              </button>
              <button
                className="primary"
                onClick={() => {
                  setConfirmingAll(false)
                  // This dashboard's run only when nothing has started it meanwhile.
                  if (thisNeedsUpdate && currentUpdate().phase !== 'updating') onUpdateThis()
                  for (const host of due) void runHostUpdate(host, false, latest)
                }}
              >
                {t('Update All')}
              </button>
            </div>
          </div>
        ) : (
          <button className="primary" onClick={() => setConfirmingAll(true)}>
            {t('Update All ({count})', { count: String(allCount) })}
          </button>
        )
      ) : null}
    </section>
  )
}

function OtherDashboardRow({ host, row, latest }: { host: KeptHost; row: HostPluginRow | undefined; latest: string | null }) {
  const [confirming, setConfirming] = useState(false)
  const status = row?.status ?? { state: 'unknown' as const }
  const update = row?.update ?? { phase: 'idle' as const }
  const available = updateAvailable(status, latest)
  const offered = offeredVersion(status, latest)
  const restart = restartPending(status)
  const running = runningVersion(status)
  const canUpdate = host.state === 'live' && canUpdateHere(status)
  const showsAction = update.phase !== 'updating' && update.phase !== 'scanHeld' && (available || restart)
  // Update All may start its run: a confirmation left open doesn't come back after it.
  useEffect(() => {
    if (!showsAction) setConfirming(false)
  }, [showsAction])
  const line = (() => {
    if (host.state !== 'live') return keptStateLabel(host.state)
    if (status.state === 'unknown') return row?.checking ? t("Checking this dashboard's notifier…") : t("Couldn't reach this dashboard's notifier.")
    if (status.state === 'missing') return t('Missing or out of date on this host. Open this dashboard to install it.')
    if (available && offered) return t('Version {version} is available.', { version: offered })
    if (restart) return t('The new plugin is on the host. Hermes needs a restart to use it.')
    if (status.managedBy !== null)
      return status.managedBy ? t('{name} keeps the plugin up to date.', { name: status.managedBy }) : t("This dashboard's host keeps the plugin up to date.")
    return t('Up to date')
  })()
  return (
    <div className="plugin-host">
      <div className="pset-row">
        <span>{hostName(host.url)}</span>
        <span className={available || restart ? 'plugin-version attention' : 'plugin-version meta'}>{running ?? '—'}</span>
      </div>
      <p className="meta">{line}</p>
      {status.state === 'reported'
        ? status.degraded.map(code => (
            <p key={code} className="plugin-degraded">
              ⚠ {degradedText(code)}
            </p>
          ))
        : null}
      {showsAction ? (
        confirming ? (
          <div className="plugin-confirm">
            <p>
              <strong>{restart && !available ? t('Finish the update?') : t('Update the CollaborativeIA plugin?')}</strong>
            </p>
            <p className="meta">
              {status.state === 'reported' && status.managedBy !== null
                ? t('The new plugin is already on the host. Hermes restarts its gateway and dashboard to run it, once running chats finish.')
                : t(
                    "Hermes updates the plugin on the host, then restarts its gateway and dashboard once running chats finish. You can close CollaborativeIA: you'll get a notification when it's done."
                  )}
            </p>
            <div className="pset-actions">
              <button className="secondary" onClick={() => setConfirming(false)}>
                {t('Cancel')}
              </button>
              <button
                className="primary"
                onClick={() => {
                  setConfirming(false)
                  void runHostUpdate(host.url, false, latest)
                }}
              >
                {restart && !available ? t('Restart Hermes') : t('Update and Restart Hermes')}
              </button>
            </div>
          </div>
        ) : (
          <button className="secondary" disabled={!canUpdate} onClick={() => setConfirming(true)}>
            {restart && !available ? t('Finish Update') : t('Update to {version}', { version: offered ?? '' })}
          </button>
        )
      ) : null}
      {showsAction && host.state === 'live' && status.state === 'reported' && !canUpdate ? (
        <p className="meta">{t('Update Hermes, or run the commands under Do it manually.')}</p>
      ) : null}
      <UpdateRow
        state={update}
        capabilities={null}
        startedAt={row?.startedAt ?? 0}
        showsWait={false}
        onDismiss={() => dismissHostUpdate(host.url)}
        onAcceptScan={canUpdate ? () => void runHostUpdate(host.url, true, latest) : null}
      />
    </div>
  )
}
