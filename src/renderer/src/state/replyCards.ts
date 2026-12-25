/**
 * Cards Hermes writes straight into a reply (hermes-conduit: Cards Hermes shows, stage 2): a fenced `ui` block of
 * JSX-style tags. The plugin compiles it (POST /boards/ui, card_markup.py) to the composed card conduit_show would
 * have drawn, with the same checks, so this app draws what comes back and never reads the markup itself. While the
 * reply streams, the markup so far is sent each time another tag has closed, one ask at a time and the newest wins,
 * so the card grows as Hermes writes it. A block whose card doesn't come shows as the code it is.
 */
import { useEffect, useRef, useState } from 'react'
import { shownHostHttp } from '../gateway'
import type { Card } from './boards'

/** POST /boards/ui. */
export const REPLY_CARDS_CAPABILITY = 'ui-cards'
export const REPLY_CARDS_PATH = '/api/plugins/conduit_push/boards/ui'
/** The least time between two asks for one block while it streams. */
export const ASK_GAP_MS = 150
/** How long a written block may go without a card before it shows as code (a card that still comes replaces it). */
export const CODE_AFTER_MS = 5000
/** When a whole block's ask that failed goes again. */
const AGAIN_MS = [1000, 4000, 15_000]
/** How many asks in a row go unanswered before the code shows, until one is. */
export const MISSES_ALLOWED = 3
const KEPT = 200

/** A block's card and its Markdown, or null when nothing in it draws. `filled`: the state values a tool's answer gives it (`<Data tool>`), written into the reply as it ends. */
export type ReplyCard = { card: Card; markdown: string; filled?: string[] } | null

/** The whole blocks compiled in this window, so a chat drawn again draws its cards at once. */
const kept = new Map<string, ReplyCard>()
const keptKey = (host: string, markup: string) => `${host}\u0000${markup}`
function keep(key: string, card: ReplyCard) {
  kept.delete(key)
  kept.set(key, card)
  if (kept.size > KEPT) kept.delete(kept.keys().next().value!)
}
/** A whole block's card as this window last compiled it: undefined when it hasn't. */
export const keptReplyCard = (host: string, markup: string): ReplyCard | undefined => kept.get(keptKey(host, markup))
/** Tests start with nothing compiled. */
export const forgetReplyCards = () => kept.clear()

async function compile(host: string, profile: string, markup: string, final: boolean): Promise<ReplyCard> {
  const path = `${REPLY_CARDS_PATH}?${new URLSearchParams({ profile }).toString()}`
  const answer = (await shownHostHttp(host)('POST', path, { blocks: [{ markup, final }] }, 10_000)) as { cards?: unknown } | null
  if (!Array.isArray(answer?.cards)) throw new Error('no cards')
  const [first] = answer.cards as ({ card?: unknown; markdown?: unknown; filled?: unknown } | null)[]
  const card = first?.card
  if (!card || typeof card !== 'object' || (card as Card).type !== 'composed') return null
  const filled = Array.isArray(first.filled) ? first.filled.filter((name): name is string => typeof name === 'string') : []
  return { card: card as Card, markdown: typeof first.markdown === 'string' ? first.markdown : '', ...(filled.length ? { filled } : {}) }
}

/** What's asked for a block still being written: up to its last closed tag, since nothing after that draws yet. */
export const askable = (markup: string, final: boolean): string => (final ? markup : markup.slice(0, markup.lastIndexOf('>') + 1))

/**
 * A block's card as it's written, and whether its last few asks went unanswered. `shown` is undefined until the plugin has answered, null when nothing in it draws. The card
 * is a new object only when it changed, so its code isn't started again for an answer that says the same.
 */
export function useReplyCard(place: { host: string; profile: string } | null, markup: string, final: boolean): { shown: ReplyCard | undefined; unreachable: boolean } {
  const asked = askable(markup, final)
  const host = place?.host
  const profile = place?.profile ?? 'default'
  const [shown, setShown] = useState<ReplyCard | undefined>(() => (host !== undefined && final ? kept.get(keptKey(host, asked)) : undefined))
  const [unreachable, setUnreachable] = useState(false)
  // Counts the whole cards shown from what was kept: an ask sent before one is out of date when it answers.
  const settled = useRef(0)
  const wanted = useRef<{ markup: string; final: boolean } | null>(null)
  const pump = useRef<() => void>(() => undefined)

  // One asker for as long as the block is on this dashboard's chat.
  useEffect(() => {
    if (host === undefined) return
    let live = true
    let busy = false
    let timer: number | undefined
    const wait = (ms: number) => {
      window.clearTimeout(timer)
      timer = window.setTimeout(() => {
        timer = undefined
        ask()
      }, ms)
    }
    let failures = 0
    let misses = 0
    const ask = () => {
      const next = wanted.current
      if (!live || busy || !next) return
      wanted.current = null
      busy = true
      const sentAt = settled.current
      void compile(host, profile, next.markup, next.final)
        .then(
          card => {
            failures = 0
            misses = 0
            if (next.final) keep(keptKey(host, next.markup), card)
            if (!live || settled.current !== sentAt) return
            setUnreachable(false)
            // Part of a block that draws nothing yet leaves what's shown.
            if (card || next.final) setShown(current => (JSON.stringify(current) === JSON.stringify(card) ? current : card))
          },
          () => {
            if (live && settled.current === sentAt) setUnreachable(++misses >= MISSES_ALLOWED)
            // A part's next one asks again anyway; a whole block has no next one.
            if (next.final && !wanted.current && settled.current === sentAt && failures < AGAIN_MS.length) {
              wanted.current = next
              busy = false
              if (live) wait(AGAIN_MS[failures++]!)
            }
          }
        )
        .then(() => {
          busy = false
          if (live && wanted.current && timer === undefined) wait(ASK_GAP_MS)
        })
    }
    pump.current = () => {
      // A whole block never waits behind a retry's pause.
      if (timer === undefined || wanted.current?.final) {
        window.clearTimeout(timer)
        timer = undefined
        ask()
      }
    }
    return () => {
      live = false
      window.clearTimeout(timer)
    }
  }, [host, profile])

  useEffect(() => {
    if (host === undefined || !asked.trim()) return
    const known = final ? kept.get(keptKey(host, asked)) : undefined
    if (known !== undefined) {
      wanted.current = null
      settled.current++
      setUnreachable(false)
      setShown(current => (JSON.stringify(current) === JSON.stringify(known) ? current : known))
      return
    }
    wanted.current = { markup: asked, final }
    pump.current()
  }, [host, profile, asked, final])

  return { shown, unreachable }
}
