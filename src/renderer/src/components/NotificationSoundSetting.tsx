import { useEffect, useState } from 'react'
import { t } from '@shared/i18n'
import { Select } from './Select'
import {
  NOTIFICATION_SOUNDS,
  NOTIFICATION_SOUND_KEY,
  loadNotificationSound,
  notificationSoundTitle,
  playNotificationSound,
  saveNotificationSound,
  type NotificationSound
} from '../state/notificationSound'

/**
 * Settings › Notifications › Notification sound (as the phone's Settings › Notifications ›
 * Notification sound): which sound Conduit's notifications play here, heard once on a pick.
 * Kept on this computer.
 */
export function NotificationSoundSetting() {
  const [sound, setSound] = useState<NotificationSound>(loadNotificationSound)
  // Picked in another window: the row follows, as Chat width's does.
  useEffect(() => {
    const follow = (event: StorageEvent) => {
      if (event.key === NOTIFICATION_SOUND_KEY) setSound(loadNotificationSound())
    }
    window.addEventListener('storage', follow)
    return () => window.removeEventListener('storage', follow)
  }, [])
  return (
    <>
      <dt data-setting="notifications.sound">{t('Notification sound')}</dt>
      <dd>
        <Select
          value={sound}
          onChange={picked => {
            const next = picked as NotificationSound
            if (!NOTIFICATION_SOUNDS.includes(next)) return
            setSound(next)
            saveNotificationSound(next)
            playNotificationSound(next)
          }}
          aria-label={t('Notification sound')}
        >
          {NOTIFICATION_SOUNDS.map(choice => (
            <option key={choice} value={choice}>
              {notificationSoundTitle(choice)}
            </option>
          ))}
        </Select>
        <p className="meta">
          {sound === 'system'
            ? t('CollaborativeIA’s notifications play your system’s notification sound.')
            : t('CollaborativeIA plays it itself with each notification, so you can tell them from other apps’ by ear, even while Do Not Disturb or Focus is on.')}
        </p>
      </dd>
    </>
  )
}
