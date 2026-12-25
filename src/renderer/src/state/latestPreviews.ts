/**
 * The chat list's second line is each chat's newest message, the bot's last
 * reply or what you last sent, not its first prompt, which the title already
 * says (hermes-conduit#3717). Hermes' listing carries only the first prompt
 * (`preview`); the plugin reads the newest shown message
 * (`/sessions/latest-preview`, plugin 0.221.0+). The bots sidebar's line
 * under a bot's name is its Bot Chat's, the same way. A host without the
 * route keeps the first prompt.
 */
import { useEffect, useRef, useState } from 'react'
import { t } from '../../../shared/i18n'
import type { Bot } from './bots'
import type { ChatRow } from './chats'
import { silenceShown } from './silence'
import { plainLine, previewText } from './text'

export const LATEST_PREVIEW_PATH = '/api/plugins/conduit_push/sessions/latest-preview'
/** The most chats one ask carries (the plugin's cap). */
const MAX_IDS = 200

export const latestPreviewPath = (profile?: string | null) =>
  profile && profile !== 'default' ? `${LATEST_PREVIEW_PATH}?profile=${encodeURIComponent(profile)}` : LATEST_PREVIEW_PATH

export interface LatestPreview {
  /** The user's own message: the line reads "You: …". */
  fromUser: boolean
  text: string
}

/** One chat to ask about: its id, its profile, and what moves when it gets a message. */
export interface PreviewAsk {
  id: string
  profile?: string
  stamp: string
}

export const previewKey = (profile: string | undefined, id: string) => `${profile || 'default'}\u001f${id}`

/** The route's answer, per chat id: its newest shown message, or null when it has none; null when it isn't one. */
export function parseLatestPreviews(body: unknown): Record<string, LatestPreview | null> | null {
  const o = body && typeof body === 'object' ? (body as Record<string, unknown>) : {}
  if (o.ok !== true || !o.sessions || typeof o.sessions !== 'object') return null
  const found: Record<string, LatestPreview | null> = {}
  for (const [id, value] of Object.entries(o.sessions as Record<string, unknown>)) {
    if (value === null) found[id] = null
    else if (value && typeof value === 'object' && typeof (value as { text?: unknown }).text === 'string') {
      const v = value as { role?: unknown; text: string }
      found[id] = { fromUser: v.role === 'user', text: v.text }
    }
  }
  return found
}

/** An answer as the row's line: plain, one line, "You: …" for the user's own; undefined when nothing is left. */
export function latestLine(preview: LatestPreview | null | undefined): string | undefined {
  if (!preview) return undefined
  const text = plainLine(previewText(preview.fromUser ? preview.text : silenceShown(preview.text)), 240)
  if (!text) return undefined
  return preview.fromUser ? t('You: {text}', { text }) : text
}

/** A voice call's or job's row keeps the line voice gives it (its engine, the call it came from): voiceList's withVoice. */
const keepsVoiceLine = (row: ChatRow) => row.voiceLine === true

/** `rows` with each one's newest message as its preview, where the host gave one; the same rows when none changes. */
export function withLatestPreviews(rows: ChatRow[], latest: Record<string, LatestPreview | null>): ChatRow[] {
  let changed = false
  const next = rows.map(row => {
    if (keepsVoiceLine(row)) return row
    const line = latestLine(latest[previewKey(row.profile, row.id)])
    if (!line || line === row.preview) return row
    changed = true
    return { ...row, preview: line }
  })
  return changed ? next : rows
}

/** `bots` with each one's Bot Chat's newest message as its line, where the host gave one. */
export function botsWithLatestPreviews(bots: Bot[], latest: Record<string, LatestPreview | null>): Bot[] {
  let changed = false
  const next = bots.map(bot => {
    const line = bot.botChatId ? latestLine(latest[previewKey(bot.name, bot.botChatId)]) : undefined
    if (!line || line === bot.lastLine) return bot
    changed = true
    return { ...bot, lastLine: line }
  })
  return changed ? next : bots
}

/** What to ask about: the listed chats (not a voice call's or job's), then each bot's Bot Chat, once each. */
export function previewAsks(rows: ChatRow[] | null | undefined, bots: Bot[] | null | undefined): PreviewAsk[] {
  const asks = new Map<string, PreviewAsk>()
  for (const row of rows ?? []) {
    if (keepsVoiceLine(row)) continue
    asks.set(previewKey(row.profile, row.id), { id: row.id, profile: row.profile, stamp: `${row.messageCount ?? ''}\t${row.activeAt ?? ''}` })
  }
  for (const bot of bots ?? []) {
    if (!bot.botChatId) continue
    const key = previewKey(bot.name, bot.botChatId)
    if (!asks.has(key)) asks.set(key, { id: bot.botChatId, profile: bot.name, stamp: `\t${bot.lastActive ?? ''}` })
  }
  return [...asks.values()]
}

type Http = (method: 'POST', path: string, body?: unknown) => Promise<unknown>

/**
 * Asks the plugin for each chat's newest shown message, again whenever that chat
 * moves, and returns the answers by `previewKey`. A profile without the route is
 * asked again only after the host reconnects.
 */
export function useLatestPreviews(http: Http, connected: boolean, asks: PreviewAsk[], host: string): Record<string, LatestPreview | null> {
  const [latest, setLatest] = useState<Record<string, LatestPreview | null>>({})
  const asked = useRef(new Map<string, string>())
  const unserved = useRef(new Set<string>())
  // The host now, so an answer that lands after a switch to another dashboard is dropped.
  const hostNow = useRef(host)
  hostNow.current = host
  useEffect(() => {
    setLatest({})
  }, [host])
  useEffect(() => {
    asked.current.clear()
    unserved.current.clear()
  }, [host, connected])

  useEffect(() => {
    if (!connected || !asks.length) return
    const due = asks.filter(
      ask => !unserved.current.has(ask.profile || 'default') && asked.current.get(previewKey(ask.profile, ask.id)) !== ask.stamp
    )
    if (!due.length) return
    const byProfile = new Map<string, PreviewAsk[]>()
    for (const ask of due) {
      const profile = ask.profile || 'default'
      byProfile.set(profile, [...(byProfile.get(profile) ?? []), ask])
    }
    const askedHost = host
    for (const [profile, chats] of byProfile) {
      // One read takes at most MAX_IDS chats, so a long list goes out in several.
      for (let start = 0; start < chats.length; start += MAX_IDS) {
        const batch = chats.slice(start, start + MAX_IDS)
        for (const ask of batch) asked.current.set(previewKey(ask.profile, ask.id), ask.stamp)
        http('POST', latestPreviewPath(profile), { ids: batch.map(ask => ask.id) })
          .then(body => {
            if (askedHost !== hostNow.current) return
            const found = parseLatestPreviews(body)
            if (!found) return
            setLatest(current => {
              const next = { ...current }
              for (const ask of batch) {
                const key = previewKey(ask.profile, ask.id)
                // A chat the host left out (it couldn't tell) keeps the line it had, and an
                // answer for a chat that moved since it was asked gives way to the newer ask's.
                if (ask.id in found && asked.current.get(key) === ask.stamp) next[key] = found[ask.id]!
              }
              return next
            })
          })
          .catch((error: unknown) => {
            if (askedHost !== hostNow.current) return
            // A profile whose plugin lacks the route: that profile is asked again only after a reconnect.
            // Any other failure (a timeout, the host away) tries again on the next change.
            if ((error as { code?: unknown })?.code === 404) unserved.current.add(profile)
            else
              for (const ask of batch) {
                // Only this ask's own record: a newer ask for a chat that moved since keeps its own.
                const key = previewKey(ask.profile, ask.id)
                if (asked.current.get(key) === ask.stamp) asked.current.delete(key)
              }
          })
      }
    }
  }, [http, connected, asks, host])

  return latest
}
