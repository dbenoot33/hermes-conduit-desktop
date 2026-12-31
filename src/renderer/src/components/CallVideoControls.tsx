import { useEffect, useRef, useState } from 'react'
import { t } from '@shared/i18n'
import { Icon } from './icons'
import type { LiveVideoSource, VideoCameraDevice } from '../state/localLiveVideo'

/**
 * 1 fps live video control and preview tile for vision-capable Local Live calls:
 * offers camera selection (with live switching across Studio Display, Continuity /
 * Desk View, FaceTime, etc.), Share screen, and stopping live video.
 */
export function CallVideoButton({
  activeSource,
  activeDeviceId,
  cameras = [],
  canShareScreen = true,
  disabled,
  buttonRef,
  onOpenMenu,
  onStart,
  onStop
}: {
  activeSource: LiveVideoSource | null
  activeDeviceId?: string | null
  cameras?: VideoCameraDevice[]
  canShareScreen?: boolean
  disabled?: boolean
  buttonRef?: React.RefObject<HTMLButtonElement | null>
  onOpenMenu?: () => void
  onStart: (source: LiveVideoSource, deviceId?: string) => void
  onStop: () => void
}) {
  const [menu, setMenu] = useState(false)
  useEffect(() => {
    if (!menu) return
    const close = () => setMenu(false)
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && close()
    window.addEventListener('click', close)
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('click', close)
      window.removeEventListener('keydown', onKey)
    }
  }, [menu])

  const active = activeSource !== null
  const label = active ? t('Live video options') : t('Start live video')

  return (
    <span className="call-picture call-video-control">
      <button
        ref={buttonRef}
        className={`voice-call-round${active ? ' on' : ''}`}
        aria-label={label}
        title={label}
        aria-haspopup="menu"
        aria-expanded={menu}
        disabled={disabled}
        onClick={e => {
          e.stopPropagation()
          setMenu(open => {
            const next = !open
            if (next) onOpenMenu?.()
            return next
          })
        }}
      >
        <Icon name={activeSource === 'screen' ? 'screen' : 'video'} />
      </button>
      {menu ? (
        <div className="host-menu message-menu call-picture-menu" role="menu">
          {cameras.length > 1 ? (
            cameras.map(cam => {
              const selected = activeSource === 'camera' && activeDeviceId === cam.deviceId
              return (
                <button
                  key={cam.deviceId}
                  role="menuitem"
                  onClick={() => {
                    setMenu(false)
                    if (!selected) onStart('camera', cam.deviceId)
                  }}
                >
                  {selected ? `✓ ${cam.label}` : cam.label}
                </button>
              )
            })
          ) : (
            <button
              role="menuitem"
              onClick={() => {
                setMenu(false)
                if (activeSource !== 'camera') onStart('camera', cameras[0]?.deviceId)
              }}
            >
              {activeSource === 'camera' ? `✓ ${t('Share camera')}` : t('Share camera')}
            </button>
          )}
          {canShareScreen ? (
            <button
              role="menuitem"
              onClick={() => {
                setMenu(false)
                if (activeSource !== 'screen') onStart('screen')
              }}
            >
              {activeSource === 'screen' ? `✓ ${t('Share screen')}` : t('Share screen')}
            </button>
          ) : null}
          {active ? (
            <button
              role="menuitem"
              onClick={() => {
                setMenu(false)
                onStop()
              }}
            >
              {t('Stop live video')}
            </button>
          ) : null}
        </div>
      ) : null}
    </span>
  )
}

export function CallVideoPreview({
  stream,
  source,
  label,
  focusTargetRef,
  onStop
}: {
  stream: MediaStream | null
  source: LiveVideoSource | null
  label?: string
  focusTargetRef?: React.RefObject<HTMLElement | null>
  onStop: () => void
}) {
  const videoRef = useRef<HTMLVideoElement>(null)
  useEffect(() => {
    const el = videoRef.current
    if (!el) return
    try {
      el.srcObject = stream
      if (stream) void Promise.resolve(el.play()).catch(() => undefined)
    } catch {
      /* synthetic test stream */
    }
  }, [stream])

  if (!stream || !source) return null
  const sourceLabel = label?.trim() || (source === 'screen' ? t('Share screen') : t('Share camera'))
  return (
    <div className="call-video-preview" role="group" aria-label={t('Live video')}>
      <video ref={videoRef} className="call-video-thumb" muted playsInline autoPlay />
      <div className="call-video-meta">
        <span className="call-video-badge">{t('Live video')}</span>
        <span className="meta">{sourceLabel} · 1 fps</span>
      </div>
      <button
        className="secondary"
        aria-label={t('Stop live video')}
        onClick={() => {
          onStop()
          focusTargetRef?.current?.focus()
          queueMicrotask(() => focusTargetRef?.current?.focus())
        }}
      >
        {t('Stop live video')}
      </button>
    </div>
  )
}
