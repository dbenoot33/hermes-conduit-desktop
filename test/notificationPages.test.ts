import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const source = (path: string) => readFileSync(join(__dirname, '..', path), 'utf8')
const between = (text: string, start: string, end: string) => {
  const from = text.indexOf(start)
  const to = text.indexOf(end, from + start.length)
  expect(from).toBeGreaterThan(-1)
  expect(to).toBeGreaterThan(from)
  return text.slice(from, to)
}

/**
 * Chat windows and docked pages cannot be mounted in these tests, so these pin ChatScreen's notification tracking,
 * host/profile-scoped clear polling, waiting reconcile and visible/focused read reporting, plus App's read gating and
 * failed-report retry.
 */
describe('notifications in chat windows and docked chats', () => {
  const screen = source('src/renderer/src/components/ChatScreen.tsx')

  it('tracks its shown notifications with host/profile and the chat ids', () => {
    expect(screen).toContain('trackNotification(n, {')
    expect(screen).toContain('kind: meta.kind')
    expect(screen).toContain('sessionIds: chatReadIds([ref.liveId, ref.storedId, request.id], waitingRowsRef.current)')
    expect(screen).toContain('host,')
    expect(screen).toContain('profile,')
    expect(screen).toContain("notify(spec, { kind: 'completion' })")
    expect(screen).toContain("notify(requestNotification(request, ref), { kind: 'waiting', requestId: request.id })")
  })

  it('polls clears for its own host/profile, reconciles its waiting lists and reports visible reads', () => {
    expect(screen).toContain('useNotificationClears(connected && !embedded, host, {')
    expect(screen).toContain('profiles: [profile ?? \'\'],')
    expect(screen).toContain('reconcileWaitingNotifications(ids, { loaded: true, scope: notificationScope(host, profile) })')
    expect(screen).toContain('if (embedded || !connected) return')
    const read = between(screen, 'const readChat = useCallback(async () => {', 'const readChatRef = useRef(readChat)')
    expect(read).toContain("if (document.visibilityState !== 'visible') return")
    expect(read).toContain('if (embedded) visible = document.hasFocus()')
    expect(read).toContain('if (!paneShown.current || !dockedShown) return')
    expect(read).toContain('visible = await window.conduit.pageWatched()')
    expect(read).toContain('else visible = document.hasFocus()')
    expect(read).toContain('closeCompletionNotificationsForSessions(chatReadIds(idsNow(), waitingRowsRef.current), notificationScope(host, profile))')
    expect(read).toContain('const ok = await reportNotificationRead(profile, list, host)')
    expect(read).toContain('if (reportingRead.current === key) {')
    expect(read).toContain("if (reportingRead.current === key) {\n      reportingRead.current = ''\n      if (ok) reportedRead.current = key\n    }")
    expect(read).not.toMatch(/(^|\n)\s*reportedRead\.current = key/)
    expect(screen).toContain('[chat.liveId, chat.storedId, request.id, host, profile, docked, dockedShown, embedded, connected]')
  })
})

describe('a click on a notification', () => {
  const app = source('src/renderer/src/App.tsx')

  it('opens the chat by way of the main process, which finds the screen that is there after a dashboard switch', () => {
    const notify = between(app, 'const listedChats = useRef', 'const turnReplies = useRef(new TurnReplies())')
    expect(notify).toContain('if (await window.conduit.chatWindowOf(sessionId, true, storedIds)) return')
    expect(notify).toContain('if (chat) return window.conduit.openChat(chat)')
    expect(notify).toContain('const n = showSpec(spec, opens())')
    const asked = between(app, 'openAskedChat.current = ref => {', 'const offMenu = window.conduit.onMenu')
    expect(asked).toContain('openChatAfterSwitch(host, ref)')
    expect(asked).toContain('const chat = takeChatAfterSwitch(statusUrlRef.current ?? \'\')')
    expect(app).toContain('window.conduit.onOpenChat(ref => openAskedChat.current(ref))')
  })

  // Over a dashboard the guest app can be on screen: every click that stays in this window has to put it away.
  it('shows the dashboard under the guest app before what it opens there', () => {
    const chatScreen = source('src/renderer/src/components/ChatScreen.tsx')
    const clicks = [...app.split('n.onclick = ').slice(1), ...chatScreen.split('n.onclick = ').slice(1)].map(text => text.slice(0, text.indexOf('\n      }\n')))
    const stays = clicks.filter(click => click.includes('window.conduit.window.show()') || click.includes('onShow?.()'))
    expect(stays).toHaveLength(5)
    for (const click of stays) {
      const shown = click.indexOf('showDashboard()')
      expect(shown).toBeGreaterThan(-1)
      for (const opens of ["setSection('needs')", 'setOpenInvite(id)', 'place?.onShow?.()']) {
        if (click.includes(opens)) expect(click.indexOf(opens)).toBeGreaterThan(shown)
      }
    }
    expect(between(chatScreen, 'if (embedded) {\n          showDashboard()', 'return')).toContain('place?.onShow?.()')
  })

  it('is heard by the main process alone: no page makes a system notification of its own but Try a test call', () => {
    const made = ['App.tsx', 'components/ChatScreen.tsx', 'state/notifications.ts', 'state/guestNotify.ts'].flatMap(file => source(`src/renderer/src/${file}`).match(/new Notification\(/g) ?? [])
    expect(made).toHaveLength(1)
  })
})

describe('App read gating and retry', () => {
  const app = source('src/renderer/src/App.tsx')

  it('closes/reports only while visible and focused, on explicit open/focus actions, not recomputes', () => {
    const read = between(app, 'const readOpenChat = useCallback(async () => {', '  useEffect(() => {\n    reportedRead.current = \'\'')
    expect(read).toContain("if (ctx.section !== 'chats' || ctx.dockedChat) return")
    expect(read).toContain("if (document.visibilityState !== 'visible' || !document.hasFocus()) return")
    expect(read).toContain('closeCompletionNotificationsForSessions(list, notificationScope(ctx.host, ctx.selected.profile))')
    // The host hears of it once the chat is open, under the ids it settled on, not once for each id its open learns.
    expect(read.indexOf('await reportNotificationRead(')).toBeGreaterThan(read.indexOf('await chatsOpened()'))
    expect(read.indexOf('await chatsOpened()')).toBeGreaterThan(-1)
    // Explicit selection/open effect re-runs on a reconnect so a read made while disconnected reports when back;
    // still gated within readOpenChat by visibility/focus.
    expect(app).toContain(
      'useEffect(() => {\n    void readOpenChat()\n  }, [readOpenChat, section, dockedChat, selected.id, selected.profile, chat.storedId, chat.liveId, statusUrl, connected])'
    )
    // Focus/visibility becoming visible is an explicit read action.
    expect(app).toContain('window.addEventListener(\'focus\', onFocus)')
    expect(app).toContain("if (document.visibilityState === 'visible') void readOpenChat()")
  })

  it('records the read only after the report succeeds, so a transient failure retries on the next focus', () => {
    const read = between(app, 'const readOpenChat = useCallback(async () => {', "  useEffect(() => {\n    reportedRead.current = ''")
    const reportAt = read.indexOf('await reportNotificationRead(profile, list, ctx.host)')
    const successAt = read.indexOf('if (ok) reportedRead.current = key')
    expect(reportAt).toBeGreaterThan(-1)
    expect(successAt).toBeGreaterThan(reportAt)
    expect(read).toContain('reportingRead.current = key')
    expect(read).toContain("if (reportingRead.current === key) {\n      reportingRead.current = ''\n      if (ok) reportedRead.current = key\n    }")
    expect(read.indexOf('reportedRead.current = key')).toBeGreaterThan(reportAt)
    // Switching chats starts a new chat-open; a late answer only applies while its key is still the active report.
    expect(app).toContain('[section, dockedChat, selected.id, selected.profile, chat.storedId, chat.liveId, statusUrl]')
    // Scoped tracked metadata from the main window's notifications too.
    expect(app).toContain('host: statusUrlRef.current ?? \'\',')
    expect(app).toContain('profile: meta.profile ?? chats.current.get(sessionId)?.profile')
    expect(app).toContain('reconcileWaitingNotifications(ids, { loaded: true, scope: { host: normalizeHost(statusUrl) } })')
  })
})
