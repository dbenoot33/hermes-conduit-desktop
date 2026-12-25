import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { ringsFrom } from '../src/renderer/src/state/rings'
import { ringChatTarget } from '../src/renderer/src/state/ringAnswer'

const source = (path: string) => readFileSync(join(__dirname, '..', path), 'utf8')
const between = (text: string, start: string, end: string) => {
  const from = text.indexOf(start)
  const to = text.indexOf(end, from + start.length)
  expect(from).toBeGreaterThan(-1)
  expect(to).toBeGreaterThan(from)
  return text.slice(from, to)
}

describe('where a ring’s chat opens', () => {
  const ring = (host?: string, profile?: string) =>
    ringsFrom(
      { now: 100, rings: [{ id: 'r1', at: 98, state: 'ringing', name: 'Atlas', title: 'Ring title', session_ids: ['live1', 'stored1'] }] },
      profile,
      host
    ).rings[0]!

  it('routes a kept-host ring to that host, profile and listed chat, never a same-id shown-host row', () => {
    const far = ring('https://far.example', 'atlas')
    expect(
      ringChatTarget(
        far,
        'https://shown.example',
        [{ id: 'stored1', profile: 'work', title: 'Shown chat' }],
        [{ host: 'https://far.example', id: 'stored1', profile: 'atlas', title: 'Far chat' }]
      )
    ).toEqual({ far: true, host: 'https://far.example', id: 'stored1', profile: 'atlas', title: 'Far chat' })
  })

  it('keeps the ring’s own profile even when the far chat row is not listed yet', () => {
    const far = ring('https://far.example', 'atlas')
    expect(ringChatTarget(far, 'https://shown.example', [], [])).toEqual({
      far: true,
      host: 'https://far.example',
      id: 'stored1',
      profile: 'atlas',
      title: 'Ring title'
    })
  })

  it('uses the shown-host path when the ring has no host or rings on the shown host', () => {
    const own = ring(undefined, 'work')
    expect(
      ringChatTarget(own, 'https://shown.example', [{ id: 'stored1', profile: 'work', title: 'Shown chat' }], [])
    ).toEqual({ far: false, id: 'stored1', profile: 'work', title: 'Shown chat' })
    const onShown = ring('https://shown.example', 'work')
    expect(ringChatTarget(onShown, 'https://shown.example', [{ id: 'stored1', profile: 'work', title: 'Shown chat' }], []).far).toBe(false)
  })
})

/**
 * App.tsx and ChatScreen.tsx cannot be mounted here, so these pin the far-ring answer wiring: the ring's own host and
 * profile open its chat docked and start the call there, while the shown dashboard's startCallHere path stays for its own.
 */
describe('answering a kept-host ring in the app', () => {
  it('opens a far ring docked and starts its call on that host, not on the shown dashboard', () => {
    const app = source('src/renderer/src/App.tsx')
    const answerRing = between(app, 'const answerRing = (call: Ring) => {', '// A call from Hermes during a call here')
    expect(answerRing).toContain("ringChatTarget(call, statusUrl, list.rows ?? [], otherChats ?? [])")
    expect(answerRing).toContain('if (target.far && target.host) {')
    expect(answerRing).toContain('const chat = farChatWindow({ host: target.host, id: target.id, profile: target.profile, title: target.title })')
    expect(answerRing).toContain('window.conduit.closeChatWindows([target.id])')
    expect(answerRing).toContain('openDocked(chat, true)')
    expect(answerRing).toContain('openDocked(chat)')
    expect(answerRing).toContain('setDockedRingCall({')
    expect(answerRing).toContain(
      'start: { ringId: call.id, scheduled: call.scheduled, brief: ringBrief(call), expiresAt: Date.now() + DOCKED_CALL_TTL_MS }'
    )
    // The shown dashboard's call still starts here; the far branch returns before it.
    expect(answerRing.indexOf('openDocked(chat)')).toBeLessThan(answerRing.indexOf('startCallHere(call)'))
    expect(answerRing).not.toContain('host: status.url')

    // A missed call's notification opens its chat on the dashboard it rang on, by way of the main process.
    const missed = between(app, 'missedChat.current = call => {', '// While an update started here has Hermes away')
    expect(missed).toContain("ringChatTarget(call, statusUrl, list.rows ?? [], otherChats ?? [])")
    expect(missed).toContain('{ storedId: target.id, profile: target.profile, title: target.title, host: target.host ?? statusUrl }')
    expect(app).toContain('const chat = missedChat.current(call)\n        if (chat) window.conduit.openChat(chat)')
  })

  it('delivers a docked ring call to the docked page and starts it with the ring’s id, profile and opening', () => {
    const docked = source('src/renderer/src/components/DockedChat.tsx')
    expect(docked).toContain('if (call) await frame.send(IPC.dockedCallStart, call)')
    const screen = source('src/renderer/src/components/ChatScreen.tsx')
    expect(screen).toContain('window.conduit.onDockedCallStart?.(call => {')
    expect(screen).toContain('if (call.expiresAt <= Date.now()) return')
    expect(screen).toContain('if (incomingCall.current) return')
    expect(screen).toContain('incomingCall.current = null')
    expect(screen).toContain('startCall.current(call.ringId, call.scheduled === true, call.brief ?? null)')
    // The call target and call presence follow the chat's own host, and ChatCall passes it.
    const call = source('src/renderer/src/components/ChatCall.tsx')
    expect(call).toContain('useCallPresence(connected && calling, profile, host)')
    const rings = source('src/renderer/src/state/rings.ts')
    expect(rings).toContain('const http = host ? shownHostHttp(host) : gateway.http')
    // Declines and misses still settle through declineRing's host-aware declineOnHost.
    const decline = between(source('src/renderer/src/App.tsx'), 'const declineRing = (call: Ring, missed: boolean) => {', 'missedChat.current = call => {')
    expect(decline).toContain('declineOnHost(call)')
    expect(decline).toContain("declineOnHost(call, 'missed')")
  })
})
