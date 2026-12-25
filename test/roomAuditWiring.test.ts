import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * The wiring a mounted unit cannot see: both room screens pass every roster name
 * (hidden bots included) to Add Agent, and a room message's quote keeps its thread
 * through the composer to the send.
 */
const source = (path: string) => readFileSync(join(__dirname, `../src/renderer/src/${path}`), 'utf8')
const squash = (text: string) => text.replace(/\s+/g, ' ')

describe('room audit wiring (#4806)', () => {
  it('passes every roster name from the main and docked room screens', () => {
    const app = squash(source('App.tsx'))
    expect(app).toContain('const rosterAll = useMemo(() => allBots(roster), [roster.bots, roster.hidden])')
    expect(app.match(/rosterNames=\{rosterAll\.map\(b => b\.name\)\}/g)).toHaveLength(2)
    const docked = squash(source('components/DockedRoom.tsx'))
    expect(docked).toContain('const glowBots = useMemo(() => [...(roster.bots ?? []), ...roster.hidden], [roster.bots, roster.hidden])')
    expect(docked.match(/rosterNames=\{glowBots\.map\(b => b\.name\)\}/g)).toHaveLength(2)
    const view = squash(source('components/RoomView.tsx'))
    expect(view).toContain('rosterNames={rosterNames}')
    const settings = squash(source('components/RoomSettings.tsx'))
    expect(settings).toContain('botsToAdd(room, bots, served.seatable, rosterNames)')
  })

  it('quotes a member message in its thread without adding anyone to To', () => {
    const view = squash(source('components/RoomView.tsx'))
    expect(view).toContain("quoteRequest({ reply: { author: item.name, text: item.text, ...(item.threadId ? { threadId: item.threadId } : {}) } })")
    const composer = squash(source('components/Composer.tsx'))
    expect(composer).toContain("onSend(wrapped, attachments, { replyThreadId: reply.threadId }) : onSend(wrapped, attachments)")
    expect(view).toContain('void send(text, attachments, undefined, extras?.replyThreadId)')
  })
})
