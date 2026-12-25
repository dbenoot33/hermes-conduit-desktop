import { useEffect, useState } from 'react'
import { t } from '@shared/i18n'

/**
 * Settings › Windows & startup › Menu Bar, on the Mac. Closing the window
 * already leaves Conduit in the menu bar, with Quick Ask and notifications.
 * Hide from the Dock (desktop#586) takes its Dock icon and ⌘-Tab entry away
 * too while no window is open; they come back with the window. Show icon in
 * the menu bar (desktop issue 2135) takes the menu bar's away. Windows and
 * Linux get neither: their tray icon is all that's left once the window closes.
 */
export function MenuBarSettings() {
  const [hidesDock, setHidesDock] = useState<boolean | null>(null)
  const [icon, setIcon] = useState<boolean | null>(null)
  useEffect(() => {
    let live = true
    void window.conduit.hideDock().then(next => live && setHidesDock(next), () => undefined)
    void window.conduit.menuBarIcon().then(next => live && setIcon(next), () => undefined)
    return () => {
      live = false
    }
  }, [])
  if (hidesDock === null || icon === null) return null
  return (
    <>
      <dt data-setting="windows.menuBar">{t('Menu Bar')}</dt>
      <dd>
        <label className="toggle">
          <input type="checkbox" role="switch" checked={icon} onChange={e => void window.conduit.setMenuBarIcon(e.target.checked).then(next => next !== null && setIcon(next), () => undefined)} />
          {t('Show icon in the menu bar')}
        </label>
        <label className="toggle">
          <input type="checkbox" role="switch" checked={hidesDock} onChange={e => void window.conduit.setHideDock(e.target.checked).then(next => next !== null && setHidesDock(next), () => undefined)} />
          {t('Hide from the Dock when the window is closed')}
        </label>
        <p className="meta">
          {icon
            ? hidesDock
              ? t('CollaborativeIA stays in the menu bar, with Quick Ask and notifications. The Dock icon comes back when a window opens.')
              : t('CollaborativeIA stays in the menu bar, with Quick Ask and notifications.')
            : hidesDock
              ? t('With the window closed, CollaborativeIA shows no icon at all. It keeps running, with Quick Ask and notifications. Open it again from Applications or Spotlight.')
              : t('With the window closed, CollaborativeIA keeps running, with Quick Ask and notifications. Its Dock icon opens it again.')}
        </p>
      </dd>
    </>
  )
}
