import { useEffect, useState } from 'react'
import { t } from '@shared/i18n'
import { macImageUrl, releaseUrl, type UpdateState } from '@shared/updates'

/**
 * Conduit's own update, as the main process reports it: read once, then kept
 * current as it moves (Settings > Updates, and the dot on the rail's Settings).
 */
export function useAppUpdate() {
  const [state, setState] = useState<UpdateState | null>(null)
  useEffect(() => {
    void window.conduit.updates.state().then(setState, () => undefined)
    return window.conduit.updates.onState(setState)
  }, [])
  return [state, setState] as const
}

/**
 * One line on Windows & startup and on Connection: the update rows moved to
 * Settings > Updates, and the link opens it.
 */
export function UpdatesNotice({ text, onOpen }: { text: string; onOpen: () => void }) {
  return (
    <>
      <dt>{t('Updates')}</dt>
      <dd>
        <p className="meta updates-notice">
          {text}{' '}
          <button className="link" onClick={onOpen}>
            {t('Open Updates')}
          </button>
        </p>
      </dd>
    </>
  )
}

/**
 * Settings > Updates > Conduit for desktop: this copy's version and the one
 * available, Check for Updates, Restart to Update once one is downloaded, and
 * Install updates automatically. The Store's copy and a Linux package only say
 * who updates them, and a Mac copy on another drive links the disk image.
 */
export function UpdatesSetting() {
  const [state, setState] = useAppUpdate()
  if (!state) return null
  const version = state.version ?? ''
  const status =
    state.phase === 'checking'
      ? t('Checking for updates…')
      : state.phase === 'none'
        ? t('CollaborativeIA is up to date')
        : state.phase === 'available'
          ? t('Version {version} is available', { version })
          : state.phase === 'downloading'
            ? t('Downloading version {version}… {percent}%', { version, percent: state.percent ?? 0 })
            : state.phase === 'ready'
              ? t('Version {version} is ready to install', { version })
              : state.phase === 'error'
                ? t("Couldn't check for updates")
                : state.phase === 'download-failed'
                  ? t('Couldn’t download version {version}', { version })
                  : null
  return (
    <>
      <dt data-setting="updates.app">{t('CollaborativeIA for desktop')}</dt>
      <dd className="updates-setting">
        <dl className="updates-versions">
          <dt>{t('Installed')}</dt>
          <dd>{state.current}</dd>
          <dt>{t('Available')}</dt>
          <dd>
            {state.off ? '—' : version && ['available', 'downloading', 'ready', 'download-failed'].includes(state.phase) ? version : state.phase === 'none' ? t('Up to date') : '—'}
          </dd>
        </dl>
        {status && !state.off ? <p className="meta">{status}</p> : null}
        {state.off === 'store' ? (
          <p className="meta">{t('The Microsoft Store keeps this copy up to date.')}</p>
        ) : state.off === 'linux-package' ? (
          <p className="meta">{t('Update this copy the way you installed it: with its package manager, or by installing the newer .deb you download.')}</p>
        ) : state.off ? null : (
          <>
            <div className="updates-actions">
              {state.phase === 'ready' ? (
                <button className="primary" onClick={() => window.conduit.updates.install()}>
                  {t('Restart to Update')}
                </button>
              ) : state.byHand && state.phase === 'available' ? (
                <button className="primary" onClick={() => window.open(macImageUrl(version), '_blank', 'noopener')}>
                  {t('Download')}
                </button>
              ) : state.phase === 'available' || state.phase === 'download-failed' ? (
                <button className="primary" onClick={() => void window.conduit.updates.download()}>
                  {state.phase === 'download-failed' ? t('Try Again') : t('Download')}
                </button>
              ) : (
                <button className="secondary" disabled={state.phase === 'checking' || state.phase === 'downloading'} onClick={() => void window.conduit.updates.check().then(setState, () => undefined)}>
                  {state.phase === 'error' ? t('Try Again') : t('Check for Updates')}
                </button>
              )}
              {version && (state.phase === 'available' || state.phase === 'downloading' || state.phase === 'ready' || state.phase === 'download-failed') ? (
                <a href={releaseUrl(version)} target="_blank" rel="noreferrer">
                  {t('What’s new in {version}', { version })}
                </a>
              ) : null}
            </div>
            {state.byHand ? (
              <p className="meta">
                {t('This copy is on a different drive from macOS, where an update could remove CollaborativeIA instead of replacing it, so it doesn’t install updates by itself. When there’s a new version, download it here, quit CollaborativeIA and drag the new copy over this one.')}
              </p>
            ) : (
              <>
                <label className="toggle">
                  <input type="checkbox" role="switch" checked={state.auto} onChange={e => void window.conduit.updates.setAuto(e.target.checked).then(setState, () => undefined)} />
                  {t('Install updates automatically')}
                </label>
                <p className="meta">
                  {state.auto
                    ? t('CollaborativeIA checks for a new version when it opens and every few hours, then installs it the next time you quit.')
                    : t('CollaborativeIA checks for a new version when it opens and every few hours. Download it here, and it installs the next time you quit.')}
                </p>
              </>
            )}
          </>
        )}
      </dd>
    </>
  )
}
