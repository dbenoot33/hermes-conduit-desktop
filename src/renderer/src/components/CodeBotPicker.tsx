import { useEffect, useRef } from 'react'
import { t } from '@shared/i18n'
import type { Bot } from '../state/bots'
import { Select } from './Select'

/**
 * Whose terminals Code shows. Picking a bot here leaves the open chat as it is.
 * It stays usable while the connection is down: the page waits for it, and the field keeps the focus.
 * A pick draws another screen with a picker of its own: `focused` hands that one the focus.
 */
export function CodeBotPicker({ bots, hidden, profile, own, focused, onPick }: {
  bots: readonly Bot[]
  hidden: readonly Bot[]
  profile: string
  /** The open chat's bot. */
  own: string
  focused: boolean
  onPick: (profile: string) => void
}) {
  const field = useRef<HTMLSpanElement>(null)
  const takes = useRef(focused)
  useEffect(() => {
    if (takes.current) field.current?.querySelector('button')?.focus()
  }, [])
  // A hidden bot is listed while its terminals show, or while it's the chat's, so there's always a way back.
  const listed = [...bots, ...hidden.filter(bot => bot.name === profile || bot.name === own)]
  return (
    <span className="code-bot" ref={field}>
      <Select className="language-select" aria-label={t('Agent')} value={profile} onChange={onPick}>
        {listed.map(bot => <option key={bot.name} value={bot.name}>{bot.title}</option>)}
      </Select>
    </span>
  )
}
