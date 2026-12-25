import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { liveGuestShare } from '../src/renderer/src/state/guestShare'

/**
 * The App-side wiring of a bot's menu across combined dashboards: the props BotsHome and ProfileColumn
 * are handed and the routes they take. A mounted BotsHome test passes props in by hand, so these source
 * pins keep the wiring honest.
 */
const app = () => readFileSync(join(__dirname, '../src/renderer/src/App.tsx'), 'utf8')
const home = () => readFileSync(join(__dirname, '../src/renderer/src/components/BotsHome.tsx'), 'utf8')
const column = () => readFileSync(join(__dirname, '../src/renderer/src/components/ProfileColumn.tsx'), 'utf8')
const squash = (text: string) => text.replace(/\s+/g, ' ')

describe('the App-side wiring of a bot\'s menu across combined dashboards', () => {
  it('reads App (positive control)', () => {
    expect(app()).toContain('const botAction = useCallback(')
    expect(app()).toContain('const botsHomeProps')
  })

  it('hands BotsHome an edit that switches to a far bot\'s dashboard, and opens its editor once that host\'s bots are read', () => {
    const source = squash(app())
    expect(source).toContain('onEdit: connected ? editBot : undefined')
    expect(source).toContain('editProfileAfterSwitch({ host, bot })')
    expect(source).toContain('switchCarrying(host)')
    expect(source).toContain('const bot = takeEditProfileAfterSwitch(statusUrl, roster.bots)')
    // The edit opens in a commit the Bots auto-open still sees `editingBot` null in: the carry holds the auto-open.
    expect(source).toContain('const botsAutoOpen = useRef(new BotsAutoOpenHold())')
    expect(source).toContain('botsAutoOpen.current.hold() editProfile(bot)')
    expect(source).toContain('botsAutoOpen.current.release()')
    expect(source).toContain('if (botsAutoOpen.current.blocks()) return')
  })

  it("opens a bot's Bot Chat in a window of its own from its menu, and brings that window forward when the bot is picked", () => {
    const source = squash(app())
    expect(source).toContain('const pickBot = useCallback(')
    expect(source).toContain('!!bot.botChatId && chatWindowIds.includes(bot.botChatId) && !botAskWaits(bot)')
    expect(source).toContain('if (bot.botChatId && picksWindow(bot)) void window.conduit.openChatWindow({ id: bot.botChatId,')
    // Every pick: the bots sidebar, the rail's faces and a workstream's way back to its bot.
    expect(source).toContain('onOpen: pickBot,')
    expect(source).toContain('tile.own ? pickBot(tile.bot) : openOtherBot(')
    expect(source).toContain('pickBot(workBot)')
    expect(source).toContain('openInWindow: { shown: windowedBot, open: (bot, host = statusUrl) => {')
    expect(source).toContain('author: bot.title, botChat: true, host })')
    // Words waiting for the Bot Chat keep it here, from the menu and on the way back from a workstream too.
    expect(source).toContain('if (host === statusUrl && botAskWaits(bot)) return openBot(bot)')
    expect(source).toContain('if (!picksWindow(workBot)) backToBotChat.current = workBot.botChatId')
    // A group chat, an editor or another dashboard's chat over the Bot Chat stays up as it moves out.
    expect(source).toContain("const under = nextBot && (section !== 'chats' || dockedChat) ?")
  })

  it("offers Share with a guest per host and points the sheet at the bot's own host's guest routes", () => {
    const source = squash(app())
    expect(source).toContain('const keptGuestHosts = useKeptGuestHosts(keptHosts, botsListShown)')
    expect(source).toContain('shareWithGuest: connected ? { hosts: guestShareHosts, open: (bot, host = statusUrl)')
    expect(source).toContain('host === statusUrl ? ownerClient(host, shownHostHttp(host), roomInvites.capabilities) : ownerClient(host, keptGateway(host).http)')
    expect(source).toContain('setGuestShare({ id: bot.name, name: bot.title, host, client, openedOn: statusUrl })')
    expect(source).toContain('client={liveShare.client}')
    expect(source).toContain('otherBots.filter(o => o.host === liveShare.host).map(o => ({ id: o.bot.name, name: o.bot.title }))')
  })

  it('closes the share sheet on a statusUrl change for a shown and a kept share, and never flashes the other roster', () => {
    const source = squash(app())
    // The close effect has no host condition: a shown or a kept dashboard's share closes.
    expect(source).toContain('useEffect(() => { setGuestShare(null) }, [statusUrl])')
    // Far-host sharing is valid until the dashboard changes, including a switch onto the target.
    expect(source).toContain('const liveShare = liveGuestShare(guestShare, statusUrl)')
    const shown = { host: 'https://a.example', openedOn: 'https://a.example' }
    const kept = { host: 'https://b.example', openedOn: 'https://a.example' }
    expect(liveGuestShare(shown, 'https://a.example')).toBe(shown)
    expect(liveGuestShare(shown, 'https://b.example')).toBeNull()
    expect(liveGuestShare(kept, 'https://a.example')).toBe(kept)
    expect(liveGuestShare(kept, 'https://b.example')).toBeNull()
    expect(liveGuestShare(kept, 'https://c.example')).toBeNull()
    expect(liveGuestShare(null, 'https://a.example')).toBeNull()
  })

  it("sends a far bot's Pin, Hide, Duplicate and Delete through its own host's kept connection", () => {
    const source = squash(app())
    expect(source).toContain('onAction: connected ? botAction : undefined')
    expect(source).toContain('const far = !!host && host !== status.url')
    expect(source).toContain("const rpc = far ? keptGateway(host!).rpc : (method: string, params?: Record<string, unknown>) => gateway.rpc(method, params)")
    expect(source).toContain("await keptGateway(host!).http('DELETE', `/api/profiles/${encodeURIComponent(bot.name)}`, undefined, 30000)")
    expect(source).toContain('forgetBotAvatar(host!, bot.name)')
    expect(source).toContain('forgetBotBackground(host!, bot.name, { deleted: true })')
    expect(source).toContain('if (far) window.dispatchEvent(new Event(KEPT_BOTS_CHANGED))')
    // A duplicate's free name is read from the host it will be made on.
    expect(source).toContain("await rpc('profiles.list', {})")
  })

  it("offers Edit profile on every face in the chat list's column, routing a far one to its dashboard", () => {
    expect(squash(app())).toContain('onEditProfile={connected ? editBot : undefined}')
    expect(squash(column())).toContain('onEditProfile || canMove')
    expect(squash(column())).toContain("onEditProfile(menu.tile.bot, menu.tile.own ? undefined : menu.tile.host)")
  })

  it("shows the same menu items for a far bot and names its host in each action", () => {
    const source = squash(home())
    expect(source).not.toContain('menuOwn')
    expect(source).toContain('const host = menuHostFor(menu.tile)')
    expect(source).toContain('onClick={() => onEdit(menu.bot, host)}')
    expect(source).toContain('act(menu.bot.pinned ? "unpin" : "pin", menu.bot, host)')
    expect(source).toContain('act("duplicate", menu.bot, host)')
    expect(source).toContain('act("hide", menu.bot, host)')
    expect(source).toContain('act("delete", menu.bot, host)')
    expect(source).toContain('const key = mixed ? tile.key : tile.bot.name')
  })
})
