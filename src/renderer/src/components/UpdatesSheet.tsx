import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { t } from '@shared/i18n'
import { pinnedHttp } from '../gateway'
import { ask, useFrontDialog } from '../state/dialogs'
import { canRun, type PluginRun, type PluginUpdate } from '../state/updateCheck'
import type { UpdateCheck } from '../state/useUpdateCheck'
import { PluginRestart } from './PluginRestart'
import { inSelectMenu } from './Select'
import { Spinner } from './Spinner'

const list = (names: string[]) => new Intl.ListFormat(undefined, { type: 'conjunction' }).format(names)

const Working = ({ children }: { children: ReactNode }) => (
  <p className="meta updates-line" role="status">
    <Spinner /> {children}
  </p>
)
const Problem = ({ children }: { children: ReactNode }) => <p className="error-text updates-line">{children}</p>

function RunLine({ plugin, run }: { plugin: PluginUpdate; run?: PluginRun }) {
  if (!run) return null
  if (run.kind === 'running') return <Working>{t('Updating…')}</Working>
  if (run.kind === 'failed') return <Problem>{run.reason}</Problem>
  return (
    <p className="meta updates-line" role="status">
      {run.kind === 'updated' ? t('Updated') : run.kind === 'upToDate' ? t('{name} is up to date.', { name: plugin.name }) : t('The new version asks for more. Review it to update.')}
    </p>
  )
}

/**
 * Check for Updates on Skills & tools, after the phone's sheet: the hub skills
 * as one group with one button, since Hermes updates them in one run, and the
 * plugins picked one by one. Each half, and each plugin, says how it went by
 * itself. Hermes and the Conduit plugin update on their own pages.
 */
export function UpdatesSheet({ updates, host, onClose }: { updates: UpdateCheck; host?: string; onClose: () => void }) {
  const panel = useRef<HTMLDivElement>(null)
  const frontDialog = useFrontDialog()
  /** The plugins taken out of the selection: all start in it. */
  const [unpicked, setUnpicked] = useState<ReadonlySet<string>>(new Set())
  // A question still up when the sheet goes away is never answered for it.
  const asking = useRef(new AbortController())
  useEffect(() => {
    asking.current = new AbortController()
    return () => asking.current.abort()
  }, [])

  useLayoutEffect(() => {
    const opener = document.activeElement
    panel.current?.querySelector<HTMLElement>('header button')?.focus()
    return () => {
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus({ preventScroll: true })
    }
  }, [])

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const sheet = panel.current
      if (!sheet || frontDialog || event.isComposing || inSelectMenu(event)) return
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        onClose()
      } else if (event.key === 'Tab') {
        const controls = sheet.querySelectorAll<HTMLElement>('button:not([disabled]), input:not([disabled])')
        const first = controls[0]
        const last = controls[controls.length - 1]
        if (!sheet.contains(document.activeElement) || document.activeElement === (event.shiftKey ? first : last)) {
          event.preventDefault()
          ;(event.shiftKey ? last : first)?.focus()
        }
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [onClose, frontDialog])

  const { hub, plugins, runs } = updates
  const found = plugins.kind === 'found' ? plugins.found : { updates: [], problems: [] }
  const pending = found.updates.filter(plugin => canRun(runs[plugin.folder]))
  const picked = pending.filter(plugin => !unpicked.has(plugin.folder))
  const allPicked = picked.length === pending.length

  const pick = (folders: string[], on: boolean) =>
    setUnpicked(now => {
      const next = new Set(now)
      for (const folder of folders) {
        if (on) next.delete(folder)
        else next.add(folder)
      }
      return next
    })

  const review = async (plugin: PluginUpdate, lines: string[]) => {
    const added = lines.length
      ? t("The new version adds what the installed one doesn't have. Apply it only if you trust it:\n\n{lines}", { lines: lines.join('\n\n') })
      : t("The new version adds what the installed one doesn't have. Apply it only if you trust it.")
    const signal = asking.current.signal
    if ((await ask(`${t('{name} asks for more', { name: plugin.name })}\n\n${added}`, { confirm: t('Apply Update'), signal })) && !signal.aborted) await updates.approve(plugin)
  }

  const hubPart = () => {
    if (updates.hubUpdating) return <Working>{t('Updating…')}</Working>
    if (hub.kind === 'checking') return <Working>{t('Checking the hub for updates…')}</Working>
    if (hub.kind === 'failed') return <Problem>{t("Couldn't check for updates: {reason}", { reason: hub.reason })}</Problem>
    if (hub.kind !== 'found') return null
    const { names, review: reviewed, problems } = hub.found
    return (
      <>
        {names.length ? (
          <>
            <p className="updates-names">{list(names)}</p>
            <p className="meta">
              {updates.hubFinished
                ? t("Hermes left these as they were. It keeps a skill you've edited on your host.")
                : t('Hub skills update together: Hermes updates every hub skill with a newer version.')}
            </p>
            <div className="pset-actions">
              <button type="button" className="primary" onClick={() => void updates.updateHub()}>
                {t('Update All Hub Skills')}
              </button>
            </div>
          </>
        ) : updates.hubFinished ? (
          <p className="meta" role="status">
            {t('Hermes finished updating your hub skills.')}
          </p>
        ) : reviewed.length || problems.length ? null : (
          <p className="meta">{t('Hub skills are up to date.')}</p>
        )}
        {reviewed.length ? <p className="meta">{t('Hermes asks you to review these in Hermes Desktop: {names}', { names: list(reviewed) })}</p> : null}
        {problems.map((reason, index) => (
          <Problem key={index}>{t("Couldn't check for updates: {reason}", { reason })}</Problem>
        ))}
      </>
    )
  }

  const canTryAgain = updates.checkFailed && !updates.checking && !updates.updating
  return (
    <div className="shortcuts-backdrop" onClick={() => !frontDialog && onClose()}>
      <div ref={panel} className="shortcuts-sheet link-sheet updates-sheet" role="dialog" aria-modal="true" aria-label={t('Check for Updates')} onClick={e => e.stopPropagation()}>
        <header>
          <h2>{t('Check for Updates')}</h2>
          <button type="button" className="link" onClick={onClose}>
            {t('Done')}
          </button>
        </header>
        <section data-updates="hub">
          <h3>{t('Hub skills')}</h3>
          {updates.hubProblem && !updates.hubUpdating ? <Problem>{t('Updating hub skills failed: {reason}', { reason: updates.hubProblem })}</Problem> : null}
          {hubPart()}
        </section>
        <section data-updates="plugins">
          <div className="cap-section-head">
            <h3>{t('Plugins')}</h3>
            {pending.length > 1 ? (
              <button type="button" className="link" disabled={updates.pluginsUpdating} onClick={() => pick(pending.map(plugin => plugin.folder), !allPicked)}>
                {allPicked ? t('Deselect All') : t('Select All')}
              </button>
            ) : null}
          </div>
          {plugins.kind === 'checking' ? <Working>{t('Checking plugins for updates…')}</Working> : null}
          {plugins.kind === 'failed' ? <Problem>{t("Couldn't check for updates: {reason}", { reason: plugins.reason })}</Problem> : null}
          {plugins.kind === 'found' && !found.updates.length && !found.problems.length ? <p className="meta">{t('Plugins are up to date.')}</p> : null}
          {found.updates.map(plugin => {
            const run = runs[plugin.folder]
            return (
              <div key={plugin.folder} className="updates-row">
                {canRun(run) ? (
                  <label>
                    <input
                      type="checkbox"
                      checked={!unpicked.has(plugin.folder)}
                      disabled={updates.pluginsUpdating}
                      onChange={e => pick([plugin.folder], e.target.checked)}
                    />
                    <strong>{plugin.name}</strong>
                  </label>
                ) : (
                  <strong>{plugin.name}</strong>
                )}
                {run?.kind === 'approval' ? (
                  <button
                    type="button"
                    className="secondary"
                    aria-label={`${t('Review Update')} ${plugin.name}`}
                    disabled={updates.pluginsUpdating}
                    onClick={() => void review(plugin, run.lines)}
                  >
                    {t('Review Update')}
                  </button>
                ) : null}
                <RunLine plugin={plugin} run={run} />
              </div>
            )
          })}
          {pending.length ? (
            <div className="pset-actions">
              <button type="button" className="primary" disabled={!picked.length || updates.pluginsUpdating} onClick={() => void updates.updatePlugins(picked)}>
                {t('Update Selected ({count})', { count: picked.length })}
              </button>
            </div>
          ) : null}
          {found.problems.map(problem => (
            <div key={problem.folder} className="updates-row">
              <strong>{problem.name}</strong>
              <Problem>{t("Couldn't check for updates: {reason}", { reason: problem.reason })}</Problem>
            </div>
          ))}
        </section>
        <PluginRestart
          host={host}
          changed={updates.restart}
          held={updates.updating}
          request={(method, path) => pinnedHttp(host)(method, path, method === 'POST' ? {} : undefined, 30_000)}
        />
        {canTryAgain ? (
          <div className="pset-actions">
            <button type="button" className="secondary" onClick={() => void updates.check(true)}>
              {t('Try Again')}
            </button>
          </div>
        ) : null}
        <p className="meta">{t('Hermes and the CollaborativeIA plugin update on their own pages in Settings.')}</p>
      </div>
    </div>
  )
}
