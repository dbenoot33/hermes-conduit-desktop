import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * The App-side wiring of New Chat across combined dashboards. A mounted ChatList test passes
 * `onNewChat` in by hand, so these source pins keep the route to another dashboard's kept host honest.
 */
const app = () => readFileSync(join(__dirname, '../src/renderer/src/App.tsx'), 'utf8')
const chatList = () => readFileSync(join(__dirname, '../src/renderer/src/components/ChatList.tsx'), 'utf8')
const squash = (text: string) => text.replace(/\s+/g, ' ')

describe('the App-side wiring of New Chat across combined dashboards', () => {
  it('reads App and the Chats list (positive control)', () => {
    expect(app()).toContain('const startNewChat = useCallback(')
    expect(chatList()).toContain('onNewChat: (profile?: string, host?: string) => void')
  })

  it("hands the Chats list's New Chat the router, not the local newChat", () => {
    const source = squash(app())
    expect(source).toContain('onNewChat={startNewChat}')
    expect(source).not.toContain('onNewChat={newChat}')
  })

  it("routes a non-own host to openOtherNewChat and an own or missing host to newChat", () => {
    const source = squash(app())
    expect(source).toContain(
      "const startNewChat = useCallback( (profile?: string, host?: string) => { if (host && host !== statusUrl) { const other = otherBots.find(o => o.host === host && sameProfileAs(o.bot.name, profile)) openOtherNewChat(host, profile ?? 'default', other?.bot.title) return } newChat(profile) }, [statusUrl, otherBots, openOtherNewChat, newChat] )"
    )
  })

  it("opens a fresh draft on the kept host and reuses one already shown for that host and profile", () => {
    const source = squash(app())
    expect(source).toContain('const openOtherNewChat = useCallback( (host: string, profile: string, title?: string) => {')
    expect(source).toContain(
      "const shown = dockedRef.current if (shown?.fresh && !shown.botChat && shown.host === host && sameProfileAs(shown.profile, profile)) { setSection('chats') return }"
    )
    expect(source).toContain(
      "openDocked({ host, id: `new-${Date.now()}`, fresh: true, profile, title: title ?? profile, author: title ?? profile }) }, [openDocked] )"
    )
  })
})
