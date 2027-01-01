import { useLayoutEffect, useRef, type ReactNode } from 'react'
import { t } from '@shared/i18n'
import { timeLabel } from '../state/chats'
import { LIST_MOVE_MS, useListMotion } from '../state/listMotion'
import { motionStill } from '../state/panelMotion'
import { sideNames, type SideWork, type WorkChat } from '../state/workSide'
import type { WorkTone } from '../state/work'
import { Icon } from './icons'

/** Where a workstream stands: its dot, which settles into a check as it's done, whatever row it's drawn in. */
function KidMark({ tone }: { tone: WorkTone }) {
  const mark = useRef<HTMLSpanElement>(null)
  const was = useRef(tone)
  useLayoutEffect(() => {
    if (was.current === tone) return
    was.current = tone
    if (motionStill()) return
    mark.current?.animate?.([{ scale: '0.4', opacity: 0.3 }, { scale: '1.25', opacity: 1, offset: 0.6 }, { scale: '1', opacity: 1 }], { duration: LIST_MOVE_MS + 80, easing: 'ease-out' })
  }, [tone])
  return (
    <span className="bot-side-kid-mark" aria-hidden="true" ref={mark}>
      {tone === 'done' ? <Icon name="check" /> : null}
    </span>
  )
}

/**
 * A bot's workstreams under its row in the Bots list, each a click from its
 * chat (Eric, 2026-12-23, from two sidebar mockups; which ones, and in what
 * order, is state/workSide.ts's). A pinned bot is a tile with no room under
 * it, so its rows follow the tiles, each with the bot's `face`.
 *
 * One that finishes glides to its new place among them, and one that comes or
 * goes fades. The box stays with nothing in it, so the last one fades too.
 */
export function BotSideWork({
  side,
  chats,
  botName,
  face,
  openIds,
  onOpen,
  onAll,
  motionKey,
  open
}: {
  side: SideWork
  /** All of the bot's, which a row's name has to be told from. */
  chats: readonly WorkChat[]
  botName: string
  face?: ReactNode
  /** The chat on screen, by every id it goes by. */
  openIds: readonly (string | null | undefined)[]
  onOpen: (chat: WorkChat) => void
  /** Its Work list, with every workstream. */
  onAll: () => void
  /** Its place in the Bots list, where no bot's row holds it. */
  motionKey?: string
  /** The bot whose chat is on screen: where the Workstreams guide shows its work. */
  open?: boolean
}) {
  const box = useRef<HTMLDivElement>(null)
  useListMotion(box, { enter: true, exit: true })
  const last = side.finished ? t('{count} finished', { count: side.finished }) : side.more ? t('{count} more', { count: side.more }) : null
  const empty = !side.rows.length && !last
  const names = sideNames(side.rows, chats)
  return (
    <div
      ref={box}
      className={`bot-side-kids${face ? ' with-face' : ''}${empty ? ' between-jobs' : ''}`}
      data-motion-key={motionKey}
      data-open-bot-work={open ? '' : undefined}
      role={empty ? undefined : 'group'}
      aria-label={empty ? undefined : t('{bot}’s work', { bot: botName })}
    >
      {side.rows.map(chat => (
        <button
          key={chat.ref}
          data-motion-key={`work:${chat.ref || chat.sessionId}`}
          className={`row bot-side-kid tone-${chat.tone}`}
          aria-current={openIds.includes(chat.sessionId) ? 'true' : undefined}
          title={`${face ? `${botName} · ` : ''}${chat.title} · ${chat.note || t('Done')}`}
          onClick={() => onOpen(chat)}
        >
          {face}
          <KidMark tone={chat.tone} />
          <span className="bot-side-kid-name">{names.get(chat.ref)}</span>
          <span className="bot-side-kid-note">{chat.note || timeLabel(chat.at)}</span>
        </button>
      ))}
      {last ? (
        <button className="row bot-side-kid bot-side-kid-all" data-motion-key="all" onClick={onAll}>
          {face}
          <span className="bot-side-kid-name">{last}</span>
        </button>
      ) : null}
    </div>
  )
}
