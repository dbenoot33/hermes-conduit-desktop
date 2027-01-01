import { useState } from 'react'
import { t } from '@shared/i18n'
import { dataUrlBlob } from '../state/callPicture'
import { Icon } from './icons'
import { Spinner } from './Spinner'

/** Whether this Conduit can take one: the web demo can't. */
export const takesScreenshots = () => typeof window.conduit.pickScreenshot === 'function'

/**
 * Screenshot, beside Attach (desktop#2635): Conduit steps aside while the user takes part of the screen or a
 * window, and the picture goes in the draft, unsent. `onStart` runs at the click and gives where the picture goes,
 * so a chat changed meanwhile doesn't take it.
 */
export function ScreenshotButton({
  className,
  disabled,
  onStart,
  onFailed
}: {
  className: string
  disabled?: boolean
  onStart: () => (picture: File) => void
  onFailed: (why: string) => void
}) {
  const [taking, setTaking] = useState(false)
  if (!takesScreenshots()) return null
  const take = async () => {
    if (taking) return
    const put = onStart()
    setTaking(true)
    const shot = await window.conduit.pickScreenshot().catch(() => ({ kind: 'failed' as const }))
    setTaking(false)
    if (shot.kind === 'taken') {
      const blob = dataUrlBlob(shot.url)
      put(new File([blob], 'Screenshot.png', { type: blob.type || 'image/png' }))
    } else if (shot.kind === 'failed') onFailed(t('CollaborativeIA couldn’t capture the screen. On a Mac, allow Screen Recording for CollaborativeIA in System Settings, then try again.'))
  }
  return (
    <button
      type="button"
      className={className}
      aria-label={t('Screenshot')}
      title={window.conduit.platform === 'darwin' ? t('Screenshot: drag over the part you want, or press Space to choose a window') : t('Screenshot')}
      aria-busy={taking}
      disabled={disabled}
      onClick={() => void take()}
    >
      {taking ? <Spinner /> : <Icon name="screenshot" />}
    </button>
  )
}
