import { useLayoutEffect, useRef } from 'react'
import { t } from '@shared/i18n'
import { readOver } from '../state/chatCatchUp'
import { useChatCheck, type ChatCheck } from '../state/chatCheck'
import { useTranscriptValue, type TranscriptStore } from '../state/transcriptStore'
import { HeldButton } from './HeldButton'
import { Icon } from './icons'

/**
 * The open chat couldn't be read: a line over the composer, with a Retry that
 * only reads, until a read works. A running turn's own line speaks at the same
 * spot (`elsewhere`: one Hermes runs outside this window), and with no
 * connection the header does.
 */
export function ChatCheckLine({ check, store, connected, elsewhere, onRetry }: { check: ChatCheck; store: TranscriptStore; connected: boolean; elsewhere: boolean; onRetry: () => void }) {
  const status = useChatCheck(check)
  const quiet = useTranscriptValue(store, state => !state.running && state.items.length > 0)
  // A message on its way or held is drawn here only, so the chat isn't read over it.
  const waits = useTranscriptValue(store, readOver)
  if (!connected || elsewhere || !quiet || (status !== 'failed' && status !== 'retrying')) return null
  return <Line retrying={status === 'retrying'} waits={waits} onRetry={onRetry} />
}

function Line({ retrying, waits, onRetry }: { retrying: boolean; waits: boolean; onRetry: () => void }) {
  const line = useRef<HTMLDivElement>(null)
  // Retry worked, or something else speaks now: the keyboard goes on in the chat's message box.
  useLayoutEffect(() => {
    const el = line.current
    return () => {
      if (!el?.contains(document.activeElement)) return
      for (let at = el.parentElement; at; at = at.parentElement) {
        const box = at.querySelector<HTMLTextAreaElement>('.composer textarea')
        if (box) return box.focus()
      }
    }
  }, [])
  return (
    <div className="chat-check-line" ref={line}>
      <Icon name="warning" />
      <span role="alert">{t('Couldn’t check for new messages')}</span>
      <HeldButton className="secondary" held={retrying || waits} onClick={onRetry}>
        {retrying ? t('Checking…') : t('Retry')}
      </HeldButton>
    </div>
  )
}
