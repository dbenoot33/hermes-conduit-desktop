import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * The chat in the main window's side panel (a workstream in its Bot Chat's Work panel, or the chat kept beside)
 * draws `ChatScreen`, the screen a chat window draws, from the same components as the main window's chat column —
 * never a second, smaller renderer patched one feature at a time (Eric, 2026-12-19). This pin keeps the panel's
 * screen given the main column's whole transcript (pane `BesideChat.tsx` is gone), and the few props it doesn't
 * hand over named for what they are: the main column's own.
 */
const read = (path: string) => readFileSync(join(__dirname, '../src/renderer/src', path), 'utf8')

/** The props given <LiveTranscript ... /> in a file: one `name=` at the top level of the element. */
function transcriptProps(source: string): string[] {
  const at = source.indexOf('<LiveTranscript')
  expect(at).toBeGreaterThan(-1)
  const rest = source.slice(source.indexOf('\n', at) + 1)
  const out: string[] = []
  for (const line of rest.split('\n')) {
    if (/^\s*\/>/.test(line)) break
    const m = /^\s{2,}([a-zA-Z]+)=/.exec(line)
    if (m) out.push(m[1])
  }
  return out.sort()
}

describe('the side panel draws the main column’s chat screen (Eric, 2026-12-19)', () => {
  it('is gone: no BesideChat renderer of its own', () => {
    expect(() => readFileSync(join(__dirname, '../src/renderer/src/components/BesideChat.tsx'))).toThrow()
  })

  it('gives ChatScreen the main column’s transcript, except the main column’s own five', () => {
    const main = transcriptProps(read('App.tsx'))
    const screen = transcriptProps(read('components/ChatScreen.tsx'))
    // The main column's own:
    // - keepsPlace: its workspace tabs remember each chat's place;
    // - pins: its pinned-replies bar and list (not offered on a workstream's chat in the column either);
    // - calls, onOpenCall: calls run in the main window, on the chat on screen (a chat window has had none);
    // - inboundAuthor: a gateway DM's other writer, read from the open chat's listed row, which
    //   only the main window's list holds — a pane or window chat stays unlabelled, as on the phone.
    const mainOnly = ['calls', 'inboundAuthor', 'keepsPlace', 'onOpenCall', 'pins']
    expect(main.filter(p => !mainOnly.includes(p))).toEqual(screen)
    expect(screen).toEqual(expect.arrayContaining(['requests', 'expired', 'onQuote', 'onCommand', 'onBranch', 'onLoadOlder', 'teammates', 'followedUp']))
  })

  it('draws the panel through ChatScreen: no pane of its own', () => {
    const screen = read('components/ChatScreen.tsx')
    // The pane is a thin wrapper: BesideChatPane renders ChatScreen in the panel's place.
    expect(screen).toMatch(/export function BesideChatPane\([\s\S]*?<ChatScreen chat=\{\{ id: chat\.id/)
    // The main window's two side-panel uses (the Work panel's workstream, the chat kept beside) both use it.
    const app = read('App.tsx')
    expect(app).not.toContain('BesideChat.tsx')
    expect(app.match(/<BesideChatPane/g)?.length).toBe(2)
  })

  it('gives the panel the chat column’s docks and stores: control, background work, plan, queue, composer', () => {
    const screen = read('components/ChatScreen.tsx')
    for (const part of ['<AskedQuestionBar', '<ControlDock', '<BackgroundWorkDock', '<PlanDock', '<LiveWorkDock', '<ChatQueueDock', '<Composer']) {
      expect(screen).toContain(part)
    }
    // No row cut: the pane keeps the chat's rows and pages through them as the column does.
    expect(screen).not.toContain('BESIDE_ROWS')
    expect(screen).toContain('onLoadOlder={loadOlder}')
    expect(screen).toContain('onSeekRow={seekRow}')
  })

  it('keeps the pane’s own width adaptations in CSS (the chat container queries) and its composer edges', () => {
    const css = readFileSync(join(__dirname, '../src/renderer/src/styles/app.css'), 'utf8')
    expect(css).toContain('.beside-chat > .chat-panel')
    expect(css).not.toContain('.beside-rows')
    expect(css).toContain('.beside-chat .chat .composer-wrap')
  })

  it('has one notifier per question: the pane notifies its chat, the main window stays quiet for it', () => {
    const screen = read('components/ChatScreen.tsx')
    // The pane's screen claims its chat while mounted, so App's notifier skips it (state/panelChat.ts).
    expect(screen).toContain('holdPanelChat([chat.liveId, chat.storedId, request.id])')
    const app = read('App.tsx')
    expect(app).toContain('panelChatDrawn(request.sessionId, chatIdsOf(request.sessionId, chats.current.get(request.sessionId)?.storedId, waitingRowsRef.current))')
    // A request in the chat on screen is skipped before the panel's check: the column handles its own chat.
    const loop = app.slice(app.indexOf('for (const request of requests)'), app.indexOf('for (const request of requests)') + 900)
    expect(loop.indexOf('isWatching(request.sessionId')).toBeLessThan(loop.indexOf('panelChatDrawn('))
    // Turns too: a background turn of the chat a side panel draws isn't announced a second time by the main window.
    const turnLoop = app.slice(app.indexOf("if (event.type !== 'message.complete' || isWatching(sid"))
    expect(turnLoop.indexOf('isWatching(sid')).toBeLessThan(turnLoop.indexOf('panelChatDrawn(sid'))
    expect(turnLoop.slice(0, 900)).toContain('panelChatDrawn(sid, chatIdsOf(sid, chats.current.get(sid)?.storedId, waitingRowsRef.current))')
  })

  it('polls the shared work list live while a side-panel chat may show its plan line', () => {
    const app = read('App.tsx')
    // A workstream chat in the beside pane (or opened in the Work panel) keeps the main window's read live.
    expect(app).toMatch(/const workLive = section === 'chats' && \(workOpen \|\| botsSideHolds \|\| !!openBotChat \|\| workSessions\.has\(selected\.id \?\? ''\) \|\| !!workBeside \|\| !!beside\)/)
    expect(app).toContain('useWork(selected.profile, connected, workLive)')
  })

  it('wires the workstream pane in a chat window’s Work tab like the window’s own chat', () => {
    const screen = read('components/ChatScreen.tsx')
    const nested = screen.slice(screen.indexOf('key={`work:${workBeside.id}`}'))
    expect(nested.slice(0, 1600)).toMatch(/onOpenLinked=\{[\s\S]*openOther\(sessionId, title, options\)/)
    expect(nested.slice(0, 1600)).toContain('onRevealFile={revealOwnFile}')
    expect(nested.slice(0, 1600)).toContain('onOpenTask={place?.onOpenTask}')
    expect(nested.slice(0, 1600)).toContain('livePages={place?.livePages}')
  })
})
