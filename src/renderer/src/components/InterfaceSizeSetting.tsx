import { useEffect, useState } from 'react'
import { t } from '@shared/i18n'
import { INTERFACE_SIZES } from '@shared/interfaceSize'

/** The size Conduit's windows are drawn at, and the way to pick another; null until read, and on the website's demo, which has no window to size. */
export function useInterfaceSize(): [number | null, (size: number) => void] {
  const [size, setSize] = useState<number | null>(null)
  useEffect(() => {
    let live = true
    void window.conduit.interfaceSize().then(now => live && setSize(now), () => undefined)
    const stop = window.conduit.onInterfaceSize(setSize)
    return () => {
      live = false
      stop()
    }
  }, [])
  return [size, picked => void window.conduit.setInterfaceSize(picked).then(setSize, () => undefined)]
}

/**
 * Settings › Appearance › Interface size (desktop issue 2664): everything in
 * Conduit's windows bigger or smaller, for a big or sharp screen where the
 * small text is hard to read. Buttons rather than a slider: the page changes
 * size under the pointer, which a drag would chase.
 */
export function InterfaceSizeSetting() {
  const [size, choose] = useInterfaceSize()
  if (size === null) return null
  return (
    <section className="pset-section">
      <h2 data-setting="appearance.interfaceSize">{t('Interface size')}</h2>
      <p className="meta">{t('Makes everything in CollaborativeIA’s windows bigger or smaller. To change only the text in chats, use Chat text size in Chat.')}</p>
      <div className="segmented wraps" role="group" aria-label={t('Interface size')}>
        {INTERFACE_SIZES.map(choice => (
          <button key={choice} aria-pressed={size === choice} onClick={() => choose(choice)}>
            {Math.round(choice * 100)}%
          </button>
        ))}
      </div>
    </section>
  )
}

/** Under Chat text size: where the rest of the window's size is. */
export function InterfaceSizeHint() {
  const [size] = useInterfaceSize()
  return size === null ? null : <p className="meta">{t('Changes only the text in chats. Interface size, in Appearance, changes everything.')}</p>
}
