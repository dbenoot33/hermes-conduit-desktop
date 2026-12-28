import { startsTurn, type TranscriptItem, type TurnEnd } from './transcript'

/** How a turn ended: `self` when Hermes started it itself, `reply` what it then said, if it finished and said anything. */
export interface EndedTurn {
  self: boolean
  reply: string | null
}

/**
 * Follows the turns of a Classic call's chat to tell the ones Hermes starts itself (a background agent finished, a
 * Bot Chat's coordinator reports work): the call says their replies at the next quiet moment, as the phone does
 * (VoiceBackgroundJobs.swift noteChatReport, hermes-conduit issue 5271). By turn, unlike ChatReportTracker: a turn
 * that used tools draws several assistant rows, and only its last one is the reply. Make it once the chat's history
 * has loaded: what it starts with is what was there before.
 */
export class SelfStartedTurns {
  /** The newest row of the turns already told apart. */
  private cursor: string | null
  /** A turn was already running at the start: who asked for it can't be told, so it stays quiet here. */
  private joined: boolean

  constructor(items: readonly TranscriptItem[], running: boolean) {
    this.cursor = newestSettled(items)
    this.joined = running
  }

  /** Rows drawn with no turn running (a stopped turn's late notice, a note) are no part of the next turn. */
  idle(items: readonly TranscriptItem[]): void {
    let at = this.at(items)
    // The rows were read again: all of them were there before the next turn.
    if (at === null) {
      this.cursor = newestSettled(items)
      return
    }
    while (items[at + 1] && items[at + 1]!.kind !== 'user') at++
    this.cursor = items[at]?.key ?? null
  }

  /**
   * The message the running turn answers, by its row's key: null when Hermes started the turn itself (one still
   * waiting its turn behind it doesn't count), or when who did can't be told.
   */
  asker(items: readonly TranscriptItem[]): string | null {
    const at = this.at(items)
    if (at === null || this.joined) return null
    return items.slice(at + 1).findLast(startsTurn)?.key ?? null
  }

  /** A turn ended, with the chat's rows as they are now. */
  end(items: readonly TranscriptItem[], how: TurnEnd | undefined): EndedTurn {
    const at = this.at(items)
    const joined = this.joined
    this.joined = false
    this.cursor = newestSettled(items)
    // Read again meanwhile, or an end no event told of: whose turn it was can't be told, so it stays quiet.
    if (at === null || joined || !how) return { self: false, reply: null }
    const rows = items.slice(at + 1)
    // A message still waiting for a turn of its own isn't this one's, and a steer joined it on the way.
    if (rows.some(item => item.kind === 'user' && !item.pending && !item.steer)) return { self: false, reply: null }
    if (how === 'cut') return { self: true, reply: null }
    // Words said on the way aren't the reply, unless the turn ended on them (transcript.ts gives those its duration).
    const reply = rows.findLast(item => item.kind === 'assistant' && !item.commentaryOf && !item.streaming &&
      (!item.interim || item.turnDuration !== undefined) && !!item.text.trim())
    return { self: true, reply: reply?.kind === 'assistant' ? reply.text : null }
  }

  /** Where the cursor's row is now, -1 before the first one; null when it's gone. */
  private at(items: readonly TranscriptItem[]): number | null {
    if (this.cursor === null) return -1
    const at = items.findIndex(item => item.key === this.cursor)
    return at < 0 ? null : at
  }
}

const newestSettled = (items: readonly TranscriptItem[]): string | null =>
  items.findLast(item => !(item.kind === 'user' && item.pending))?.key ?? null
