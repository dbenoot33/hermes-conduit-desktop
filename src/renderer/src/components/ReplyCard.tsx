import { useContext, useEffect, useMemo, useRef, useState } from 'react'
import { t } from '@shared/i18n'
import { drawnCard } from '../state/boards'
import { CardChatContext, type CardChat } from '../state/cardActions'
import { shownHostHttp } from '../gateway'
import { pagesPath, parseMeta, type PageStore } from '../state/livePages'
import { fencedCard } from '../state/replyCardBlocks'
import { CODE_AFTER_MS, keptReplyCard, useReplyCard } from '../state/replyCards'
import { CardView } from './BoardView'
import { ExportableCard } from './ExportCard'
import { LivePageFull } from './LivePages'
import { Markdown } from './Markdown'

/**
 * A card Hermes wrote in its reply (state/replyCards.ts), where the reply has it, growing while the reply streams:
 * what the user moved stays as they left it as more of the card arrives. A dashboard whose plugin doesn't compile
 * it, a chat with no dashboard of its own here (a room), and a block that draws nothing show the code.
 */
export function ReplyCardView({ markup, complete }: { markup: string; complete: boolean }) {
  const chat = useContext(CardChatContext)
  const { shown: compiled, unreachable } = useReplyCard(chat?.written ? chat : null, markup, complete)
  // Away from its dashboard, or before the plugin has said what it does, a card made here before still shows.
  const shown = compiled ?? (chat?.written === null && complete ? keptReplyCard(chat.host, markup) : undefined)
  const [late, setLate] = useState(false)
  // Still being written, or asked for: a moment's quiet before the code shows.
  const waiting = !!chat && chat.written !== false && shown === undefined && !unreachable
  useEffect(() => {
    if (!complete || !waiting) return
    const timer = window.setTimeout(() => setLate(true), CODE_AFTER_MS)
    return () => window.clearTimeout(timer)
  }, [complete, waiting])
  // A whole block whose end never came back isn't shown as if it were all there.
  if (shown && !(complete && unreachable)) {
    const drawn = drawnCard(shown.card) ? (
      <CardView card={shown.card} titled growing filled={shown.filled} />
    ) : (
      <div className="shown-card assistant">
        <Markdown text={shown.markdown} />
      </div>
    )
    const post = chat?.exports ? shownHostHttp(chat.host) : null
    return (
      <div className="shown">
        <ExportableCard
          card={shown.card}
          profile={chat?.profile ?? ''}
          post={post}
          offered={complete}
          beside={chat?.keeps && complete ? <KeepCard chat={chat} markup={markup} title={typeof shown.card.title === 'string' ? shown.card.title : t('Live Page')} /> : null}
        >
          {drawn}
        </ExportableCard>
      </div>
    )
  }
  if (waiting && !late) return <div className="meta">{t('Loading…')}</div>
  return <Markdown text={fencedCard(markup)} />
}

/**
 * Keeps the card as a Live Page, then opens it. The same card kept again is the same page, with a new version when
 * Hermes changed it since, so the button needn't know whether it was kept before.
 */
function KeepCard({ chat, markup, title }: { chat: CardChat; markup: string; title: string }) {
  const [page, setPage] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const [open, setOpen] = useState(false)
  // Each write of a newer markup into the open page: the view reads the page again for it.
  const [again, setAgain] = useState(0)
  const writes = useRef(0)
  const store = useMemo<PageStore>(() => ({ host: null, profile: chat.profile }), [chat.profile])
  const keep = () => {
    if (page) return setOpen(true)
    setBusy(true)
    setFailed(false)
    void shownHostHttp(chat.host)('POST', pagesPath(chat.profile), { markup, sessions: chat.sessionIds.slice(0, 4) })
      .then(response => {
        const kept = parseMeta(response)
        if (!kept) throw new Error('no page')
        setPage(kept.id)
      })
      .catch(() => setFailed(true))
      .finally(() => setBusy(false))
  }
  // Written again (a settled reply's filled values), it may be a newer version. While the page is open the user
  // keeps it: the same page takes the newer markup and the view stays up on its newest version. Closed, the button
  // starts over so the next Keep posts the newer markup.
  useEffect(() => {
    const run = ++writes.current
    if (!open) {
      setPage(null)
      return
    }
    if (!page) return
    void shownHostHttp(chat.host)('POST', pagesPath(chat.profile), { markup, sessions: chat.sessionIds.slice(0, 4) })
      .then(response => {
        // A write the reply has overtaken or the user has closed already owns nothing.
        if (run !== writes.current) return
        const kept = parseMeta(response)
        if (!kept) return
        setPage(kept.id)
        setAgain(count => count + 1)
      })
      .catch(() => undefined)
    // Only a newer markup starts a write, not opening or closing.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [markup])
  return (
    <>
      <button className="link" disabled={busy} onClick={keep}>
        {page ? t('Open Live Page') : t('Keep as Live Page')}
      </button>
      {failed ? <span className="bad">{t('Couldn’t keep the card. Try again.')}</span> : null}
      {open && page ? <LivePageFull store={store} id={page} title={title} card again={again} onClose={() => setOpen(false)} /> : null}
    </>
  )
}
