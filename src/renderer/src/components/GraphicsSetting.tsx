import { useEffect, useState } from 'react'
import { t } from '@shared/i18n'
import type { GraphicsState } from '@shared/graphics'

/**
 * Settings › Windows & startup › Graphics (desktop#816): Conduit draws its window with the
 * graphics card unless this is off. Conduit turns it off itself when the GPU
 * process keeps stopping (on Linux it then restarts into software drawing),
 * and says so here; either way the change applies from the next launch,
 * with Restart Now to get there.
 */
export function GraphicsSetting() {
  const [state, setState] = useState<GraphicsState | null>(null)
  useEffect(() => {
    let live = true
    const read = () => void window.conduit.graphics().then(next => live && setState(next), () => undefined)
    read()
    const stop = window.conduit.onGraphics(read)
    return () => {
      live = false
      stop()
    }
  }, [])
  if (!state) return null
  return (
    <>
      <dt data-setting="windows.graphics">{t('Graphics')}</dt>
      <dd>
        <label className="toggle">
          <input type="checkbox" role="switch" checked={state.on} onChange={e => void window.conduit.setGraphics(e.target.checked).then(setState, () => undefined)} />
          {t('Use graphics acceleration')}
        </label>
        <p className="meta">
          {state.turnedOffByConduit
            ? t('CollaborativeIA turned this off because its graphics process kept stopping. Turn it back on to try again.')
            : t('Turn this off if CollaborativeIA closes or goes blank when you resize or maximize its window.')}
        </p>
        {state.saveFailed && <p className="error-text">{t("Couldn't save")}</p>}
        {state.restartNeeded && (
          <p className="meta">
            {t('This applies when CollaborativeIA restarts.')} <button className="link" onClick={() => window.conduit.restartApp()}>{t('Restart Now')}</button>
          </p>
        )}
      </dd>
    </>
  )
}
