// @vitest-environment happy-dom
import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { renderHook, settle } from './hookHarness'
import { useChat } from '../src/renderer/src/state/useChat'
import { forgetTranscripts } from '../src/renderer/src/state/transcriptCache'
import { forgetChatLengths } from '../src/renderer/src/state/chatLength'
import { useTranscript } from '../src/renderer/src/state/transcriptStore'
import { busyModeOf, sendIntoRunningTurn, useBusyMode, noteBusyModeSaved } from '../src/renderer/src/state/busyMode'
import { turnControl } from '../src/renderer/src/state/turnControl'
import { GatewayError } from '../src/renderer/src/gateway'
import { dashboardProfilePath, noteDashboardProfiles, setDashboardProfilesHost } from '../src/renderer/src/state/dashboardProfile'

/**
 * A message into a running turn on the Webapp takes the chat's busy mode, and the
 * Webapp's turn controls and queue verbs name the turn and the chat's profile
 * (hermes-conduit-desktop: Interrupt setting ignored, Send now refused in a Bot Chat).
 */

type Event = { type: string; session_id?: string; payload?: unknown }
type Call = { method: string; params: Record<string, unknown> }
let listeners: ((event: Event) => void)[] = []
let calls: Call[] = []
let busy = 'interrupt'
let running = true
let answers: Record<string, unknown> = {}
let reads: string[] = []
// The chat's queue and open prompts as Hermes' snapshot lists them: the running turn is the row it calls started.
const RUNNING = { admission_id: 'adm-running', input_id: 'i-1', text: 'first', status: 'started', steering: false }
let rows: unknown[] = []
let prompts: unknown[] = []
let asked: unknown[] = []

const refusal = (reason: string) => ({ ok: false, error: reason, code: 4001, reason })

beforeEach(() => {
  forgetTranscripts()
  forgetChatLengths()
  listeners = []
  calls = []
  busy = 'interrupt'
  running = true
  answers = {}
  reads = []
  rows = [RUNNING]
  prompts = []
  asked = []
  ;(window as unknown as { conduit: unknown }).conduit = {
    rpcOutcome: async (method: string, params: Record<string, unknown>) => {
      calls.push({ method, params: { ...params } })
      if (method in answers) {
        const answer = answers[method]
        return typeof answer === 'function' ? (answer as (p: Record<string, unknown>) => unknown)(params) : answer
      }
      if (method === 'session.resume') {
        if (params.omit_messages) return { ok: true, result: { session_id: String(params.session_id), running, execution_generation: 7, pending: rows, prompts, open_requests: asked } }
        return { ok: true, result: { session_id: 'live-a', stored_session_id: 'a', messages: [] } }
      }
      if (method === 'session.redirect') return params.execution_generation === 7 ? { ok: true, result: { status: 'redirected', text: params.text } } : refusal('invalid_params')
      if (method === 'session.steer') return params.execution_generation === 7 ? { ok: true, result: { status: 'queued', text: params.text } } : refusal('invalid_params')
      if (method === 'session.interrupt') return params.execution_generation === 7 ? { ok: true, result: {} } : refusal('stale_generation')
      if (method === 'prompt.submit') return { ok: true, result: { status: 'queued', admission_id: 'adm-1' } }
      if (method === 'prompt.steer_queued') return params.profile === 'yelan' ? { ok: true, result: { status: 'started' } } : refusal('not_found')
      return { ok: true, result: {} }
    },
    httpOutcome: async (method: string, path: string) => {
      if (method === 'GET' && path.startsWith('/api/config')) {
        reads.push(path)
        return { ok: true, result: { display: { busy_input_mode: busy } } }
      }
      return { ok: false, error: 'none', code: 404 }
    },
    onEvent: (listener: (event: Event) => void) => {
      listeners.push(listener)
      return () => (listeners = listeners.filter(l => l !== listener))
    }
  }
})

let mounted: { unmount: () => void }[] = []
afterEach(() => {
  mounted.forEach(hook => hook.unmount())
  mounted = []
  setDashboardProfilesHost('')
})

const chatOnWebapp = ({ profile }: { profile?: string }) => {
  const chat = useChat('a', profile, true, true, false, undefined, 'h1')
  return { ...chat, transcript: useTranscript(chat.transcriptStore) }
}

async function runningChat(profile?: string) {
  const hook = renderHook(chatOnWebapp, { profile })
  mounted.push(hook)
  await settle()
  act(() => listeners.forEach(l => l({ type: 'message.start', session_id: 'live-a', payload: {} })))
  await settle()
  expect(hook.result().transcript.running).toBe(true)
  calls = []
  return hook
}

const sent = (method: string) => calls.filter(c => c.method === method)

describe('a message into a running turn on the Webapp', () => {
  it('Interrupt turns the reply to it, naming the turn, and never queues it', async () => {
    const hook = await runningChat()
    await act(async () => {
      await hook.result().send('do this instead')
    })
    expect(reads).toEqual(['/api/config'])
    expect(sent('session.redirect')[0]?.params).toMatchObject({ session_id: 'live-a', text: 'do this instead', execution_generation: 7 })
    expect(sent('prompt.submit')).toEqual([])
    const row = hook.result().transcript.items.find(i => i.kind === 'user')
    expect(row).toMatchObject({ text: 'do this instead', pending: false })
    expect(row && 'steer' in row ? row.steer : undefined).toBeUndefined()
  })

  it('Steer adds it to the reply', async () => {
    busy = 'steer'
    const hook = await runningChat('yelan')
    await act(async () => {
      await hook.result().send('keep it short')
    })
    expect(reads).toEqual(['/api/config?profile=yelan'])
    expect(sent('session.steer')[0]?.params).toMatchObject({ text: 'keep it short', execution_generation: 7, profile: 'yelan' })
    expect(sent('prompt.submit')).toEqual([])
    expect(hook.result().transcript.items.find(i => i.kind === 'user')).toMatchObject({ text: 'keep it short', steer: true, pending: false })
  })

  it.each(['interrupt', 'steer'])('a call request queues even when typed input would %s', async mode => {
    busy = mode
    const hook = await runningChat()
    await act(async () => {
      await hook.result().send('How long is the route?', [], undefined, { spoken: true, takeOver: true })
    })
    expect(sent('session.redirect')).toEqual([])
    expect(sent('session.steer')).toEqual([])
    expect(sent('session.interrupt')).toEqual([])
    expect(sent('prompt.submit')).toHaveLength(1)
    expect(sent('prompt.submit')[0]?.params.submission_id).toBeTruthy()
  })

  it('Queue lets it wait its turn', async () => {
    busy = 'queue'
    const hook = await runningChat()
    await act(async () => {
      await hook.result().send('after that')
    })
    expect(sent('session.redirect')).toEqual([])
    expect(sent('session.steer')).toEqual([])
    expect(sent('prompt.submit')).toHaveLength(1)
  })

  it('goes as a send when the turn ended before the redirect reached it', async () => {
    const hook = await runningChat()
    running = false
    await act(async () => {
      await hook.result().send('next one')
    })
    expect(sent('session.redirect')).toEqual([])
    expect(sent('session.interrupt')).toEqual([])
    expect(sent('prompt.submit')).toHaveLength(1)
    expect(hook.result().transcript.held ?? []).toEqual([])
  })

  it('Interrupt falls back to session.interrupt then prompt.submit when session.redirect is rejected while running', async () => {
    answers['session.redirect'] = { ok: true, result: { status: 'rejected', text: 'do this instead', delivered: false } }
    const hook = await runningChat('yelan')
    await act(async () => {
      await hook.result().send('do this instead')
    })
    expect(sent('session.redirect')).toHaveLength(1)
    expect(sent('session.interrupt')).toHaveLength(1)
    expect(sent('session.interrupt')[0]?.params).toMatchObject({ session_id: 'live-a', execution_generation: 7, profile: 'yelan' })
    expect(sent('prompt.submit')).toHaveLength(1)
    expect(sent('prompt.submit')[0]?.params).toMatchObject({ session_id: 'live-a', text: 'do this instead', profile: 'yelan' })
    // Kept visible in the transcript as the next turn, not held behind the interrupted one.
    expect(hook.result().transcript.held ?? []).toEqual([])
    expect(hook.result().transcript.items.find(i => i.kind === 'user')).toMatchObject({ text: 'do this instead', pending: true })
    // Once the interrupted turn ends and the new turn starts, the replacement message moves after Stopped and settles.
    act(() => {
      listeners.forEach(l => l({ type: 'message.complete', session_id: 'live-a', payload: { status: 'interrupted' } }))
      listeners.forEach(l => l({ type: 'message.start', session_id: 'live-a', payload: { admission_id: 'adm-1' } }))
    })
    await settle()
    const items = hook.result().transcript.items
    const stoppedAt = items.findIndex(i => i.kind === 'notice' && i.text === 'Stopped')
    const userAt = items.findIndex(i => i.kind === 'user' && i.text === 'do this instead')
    expect(stoppedAt).toBeGreaterThanOrEqual(0)
    expect(userAt).toBeGreaterThan(stoppedAt)
    expect(items[userAt]).toMatchObject({ text: 'do this instead', pending: false })
  })

  it('Interrupt skips session.interrupt when session.redirect rejects because the turn just ended', async () => {
    answers['session.redirect'] = () => {
      running = false
      return { ok: true, result: { status: 'rejected', text: 'next one' } }
    }
    const hook = await runningChat()
    await act(async () => {
      await hook.result().send('next one')
    })
    expect(sent('session.redirect')).toHaveLength(1)
    expect(sent('session.interrupt')).toEqual([])
    expect(sent('prompt.submit')).toHaveLength(1)
    expect(hook.result().transcript.held ?? []).toEqual([])
  })

  it('Interrupt falls back to session.interrupt then prompt.submit when Hermes refuses session.redirect', async () => {
    answers['session.redirect'] = refusal('execution_not_ready')
    const hook = await runningChat()
    await act(async () => {
      await hook.result().send('next one')
    })
    expect(sent('session.interrupt')).toHaveLength(1)
    expect(sent('session.interrupt')[0]?.params).toMatchObject({ session_id: 'live-a', execution_generation: 7 })
    expect(sent('prompt.submit')).toHaveLength(1)
    expect(hook.result().transcript.held ?? []).toEqual([])
  })

  it('Interrupt falls back to session.interrupt when a managed worker refuses session.redirect as unsupported_control', async () => {
    answers['session.redirect'] = refusal('unsupported_control')
    const hook = await runningChat()
    await act(async () => {
      await hook.result().send('do this instead')
    })
    expect(sent('session.interrupt')).toHaveLength(1)
    expect(sent('prompt.submit')).toHaveLength(1)
    expect(hook.result().transcript.held ?? []).toEqual([])
  })

  it('Steer never escalates to session.interrupt when session.steer is rejected or refused', async () => {
    busy = 'steer'
    answers['session.steer'] = { ok: true, result: { status: 'rejected', text: 'keep it short' } }
    const hook = await runningChat()
    await act(async () => {
      await hook.result().send('keep it short')
    })
    expect(sent('session.steer')).toHaveLength(1)
    expect(sent('session.interrupt')).toEqual([])
    expect(sent('prompt.submit')).toHaveLength(1)
  })

  it('Interrupt applies to a second message sent while the first turn is still waiting for message.start', async () => {
    const hook = renderHook(chatOnWebapp, {})
    mounted.push(hook)
    await settle()
    calls = []
    // First message submitted; Hermes has already started running it, but message.start has not arrived yet.
    await act(async () => {
      await hook.result().send('first message')
    })
    expect(hook.result().transcript.running).toBe(false)
    expect(hook.result().transcript.items.some(i => i.kind === 'user' && i.pending)).toBe(true)
    answers['session.redirect'] = { ok: true, result: { status: 'rejected', text: 'actually do this', delivered: false } }
    calls = []
    await act(async () => {
      await hook.result().send('actually do this')
    })
    expect(sent('session.redirect')).toHaveLength(1)
    expect(sent('session.interrupt')).toHaveLength(1)
    expect(sent('prompt.submit')).toHaveLength(1)
    expect(sent('prompt.submit')[0]?.params).toMatchObject({ text: 'actually do this' })
  })

  it('reasoning.delta and tool.start mark the turn running so Interrupt applies even without message.start', async () => {
    const reasoningHook = renderHook(chatOnWebapp, {})
    mounted.push(reasoningHook)
    await settle()
    act(() => listeners.forEach(l => l({ type: 'reasoning.delta', session_id: 'live-a', payload: { text: 'thinking…' } })))
    await settle()
    expect(reasoningHook.result().transcript.running).toBe(true)
    calls = []
    await act(async () => {
      await reasoningHook.result().send('change course')
    })
    expect(sent('session.redirect')).toHaveLength(1)
    expect(sent('prompt.submit')).toEqual([])

    const toolHook = renderHook(chatOnWebapp, {})
    mounted.push(toolHook)
    await settle()
    act(() => listeners.forEach(l => l({ type: 'tool.start', session_id: 'live-a', payload: { tool_id: 't1', name: 'terminal' } })))
    await settle()
    expect(toolHook.result().transcript.running).toBe(true)
    calls = []
    await act(async () => {
      await toolHook.result().send('stop that tool')
    })
    expect(sent('session.redirect')).toHaveLength(1)
    expect(sent('prompt.submit')).toEqual([])
  })

})

describe('a message with files into a running turn', () => {
  const picture = [{ kind: 'image', name: 'a.png', mime: 'image/png', base64: 'eA==' }] as never[]
  const file = [{ kind: 'file', name: 'a.txt', mime: 'text/plain', base64: 'eA==' }] as never[]
  const held = (hook: Awaited<ReturnType<typeof runningChat>>) => (hook.result().transcript.held ?? []).map(h => h.item.text)
  const drawn = (hook: Awaited<ReturnType<typeof runningChat>>, text: string) => hook.result().transcript.items.filter(i => i.kind === 'user' && i.text === text)
  const say = async (hook: Awaited<ReturnType<typeof runningChat>>, files = picture, options = {}) => {
    let went: unknown
    await act(async () => {
      went = await hook.result().send('see this', files, undefined, options)
    })
    return went
  }

  beforeEach(() => {
    answers['image.attach_bytes'] = { ok: true, result: { path: '/up/a.png', mime: 'image/png' } }
    answers['file.attach'] = { ok: true, result: { path: '/up/a.txt', ref_text: '@file:/up/a.txt' } }
  })

  it.each([['a picture', picture], ['a file', file]])('Interrupt stops the reply and sends %s next, in one request', async (_, files) => {
    const hook = await runningChat('yelan')
    await say(hook, files)
    expect(sent('prompt.submit')).toHaveLength(1)
    expect(sent('prompt.submit')[0]?.params).toMatchObject({ session_id: 'live-a', interrupt_admission_id: 'adm-running', profile: 'yelan' })
    expect(sent('prompt.submit')[0]?.params).not.toHaveProperty('queued')
    // Hermes stops the turn itself, once it has the message: nothing here stops it first.
    expect(sent('session.interrupt')).toEqual([])
    expect(sent('session.redirect')).toEqual([])
    expect(held(hook)).toEqual([])
    expect(drawn(hook, 'see this')).toHaveLength(1)
    // Its turn starts after the stopped one ends, and it's still drawn once.
    act(() => {
      listeners.forEach(l => l({ type: 'message.complete', session_id: 'live-a', payload: { status: 'interrupted' } }))
      listeners.forEach(l => l({ type: 'message.start', session_id: 'live-a', payload: { admission_id: 'adm-1' } }))
    })
    await settle()
    expect(drawn(hook, 'see this')).toMatchObject([{ pending: false }])
  })

  it('is not shown as queued while Hermes ends the reply it stopped', async () => {
    const hook = await runningChat()
    const push = (list: unknown[]) => act(() => listeners.forEach(l => l({ type: 'session.info', session_id: 'live-a', payload: { running: true, pending: list } })))
    const waiting = { admission_id: 'adm-0', input_id: 'i-0', text: 'an older one', status: 'queued', sequence: 1 }
    answers['prompt.submit'] = (params: Record<string, unknown>) => {
      push([RUNNING, waiting, { admission_id: 'adm-1', input_id: params.submission_id, text: 'see this', status: 'queued', sequence: 2 }])
      return { ok: true, result: { status: 'queued', admission_id: 'adm-1' } }
    }
    await say(hook)
    // `starting` is what the dock holds back for a moment; a message that really waits keeps showing.
    expect(hook.result().queue.filter(row => row.status === 'queued').map(row => [row.text, row.starting === true])).toEqual([['an older one', false], ['see this', true]])
    // A Stop that holds the queue: no turn is ending any more, so it waits like any other.
    const [, , mine] = [RUNNING, waiting, hook.result().queue.find(row => row.text === 'see this')!]
    act(() => listeners.forEach(l => l({ type: 'session.info', session_id: 'live-a', payload: { running: false, queue_held: true, pending: [{ admission_id: 'adm-1', input_id: mine.inputId, text: 'see this', status: 'queued', sequence: 2 }] } })))
    expect(hook.result().queue.map(row => [row.text, row.starting === true])).toEqual([['see this', false]])
  })

  it('one whose answer was lost shows as waiting when Hermes has it after all, its words being back in the composer', async () => {
    const hook = await runningChat()
    answers['prompt.submit'] = { ok: false, error: 'request timed out: prompt.submit' }
    expect(await say(hook)).toBe(false)
    const input_id = sent('prompt.submit')[0]?.params.submission_id
    act(() => listeners.forEach(l => l({ type: 'session.info', session_id: 'live-a', payload: { running: true, pending: [RUNNING, { admission_id: 'adm-1', input_id, text: 'see this', status: 'queued', sequence: 2 }] } })))
    expect(hook.result().queue.filter(row => row.status === 'queued').map(row => [row.text, row.starting === true])).toEqual([['see this', false]])
  })

  it('two sent quickly are both held back while Hermes ends the reply, the first not shown as queued', async () => {
    const hook = await runningChat()
    const inputs: unknown[] = []
    const row = (i: number) => ({ admission_id: `adm-${i + 1}`, input_id: inputs[i], text: `picture ${i + 1}`, status: 'queued', sequence: i + 2 })
    const push = (list: unknown[]) => act(() => listeners.forEach(l => l({ type: 'session.info', session_id: 'live-a', payload: { running: true, pending: list } })))
    answers['prompt.submit'] = (params: Record<string, unknown>) => {
      inputs.push(params.submission_id)
      return { ok: true, result: { status: 'queued', admission_id: `adm-${inputs.length}` } }
    }
    await say(hook)
    await say(hook)
    const waiting = () => hook.result().queue.filter(r => r.status === 'queued').map(r => [r.text, r.starting === true])
    push([RUNNING, row(0), row(1), { admission_id: 'adm-0', input_id: 'i-0', text: 'an older one', status: 'queued', sequence: 1 }])
    expect(waiting()).toEqual([['an older one', false], ['picture 1', true], ['picture 2', true]])
  })

  it('sent again on a reopened chat, it still names the first turn, never a later one', async () => {
    const hook = await runningChat()
    let refused = false
    answers['prompt.submit'] = () => {
      if (refused) return { ok: true, result: { status: 'queued', admission_id: 'adm-1' } }
      refused = true
      rows = [{ ...RUNNING, admission_id: 'adm-later' }]
      return { ok: false, error: 'permission_denied', code: 4001, reason: 'permission_denied', detail: 'resume required' }
    }
    await say(hook)
    expect(sent('prompt.submit').map(c => c.params.interrupt_admission_id)).toEqual(['adm-running', 'adm-running'])
    expect(sent('prompt.submit')[1]?.params.submission_id).toBe(sent('prompt.submit')[0]?.params.submission_id)
  })

  it('names the turn before the upload, so a slow one never stops a turn that began meanwhile', async () => {
    const hook = await runningChat()
    answers['image.attach_bytes'] = () => {
      rows = [{ ...RUNNING, admission_id: 'adm-later' }]
      act(() => listeners.forEach(l => l({ type: 'message.start', session_id: 'live-a', payload: { admission_id: 'adm-later' } })))
      return { ok: true, result: { path: '/up/a.png', mime: 'image/png' } }
    }
    await say(hook)
    expect(sent('prompt.submit')[0]?.params.interrupt_admission_id).toBe('adm-running')
    // Hermes left the later turn running, so the message is shown waiting behind it.
    expect(held(hook)).toEqual(['see this'])
  })

  it.each(['queue', 'steer'])('%s lets it wait its turn', async mode => {
    busy = mode
    const hook = await runningChat()
    await say(hook)
    expect(sent('prompt.submit')).toHaveLength(1)
    expect(sent('prompt.submit')[0]?.params).not.toHaveProperty('interrupt_admission_id')
    expect(sent('session.steer')).toEqual([])
    expect(held(hook)).toEqual(['see this'])
  })

  it('the choice made for one message wins over the setting, both ways', async () => {
    const hook = await runningChat()
    await say(hook, picture, { busyMode: 'queue' })
    expect(reads).toEqual([])
    expect(sent('prompt.submit')[0]?.params).not.toHaveProperty('interrupt_admission_id')
    busy = 'queue'
    calls = []
    await say(hook, picture, { busyMode: 'interrupt' })
    expect(sent('prompt.submit')[0]?.params.interrupt_admission_id).toBe('adm-running')
  })

  it.each([
    ['an approval or question is open', () => void (prompts = [{ kind: 'approval', prompt_id: 'p' }])],
    ['a password is asked for', () => void (asked = [{ id: 'srq-1', method: 'sudo', params: {} }])],
    ['Hermes names no running turn', () => void (rows = [{ ...RUNNING, status: 'queued' }])],
    ['only a message being steered in is listed', () => void (rows = [{ ...RUNNING, steering: true }])],
    ['the snapshot is refused', () => void (answers['session.resume'] = refusal('not_found'))]
  ])('waits its turn when %s', async (_, arrange) => {
    const hook = await runningChat()
    arrange()
    await say(hook)
    expect(sent('prompt.submit')).toHaveLength(1)
    expect(sent('prompt.submit')[0]?.params).not.toHaveProperty('interrupt_admission_id')
    expect(held(hook)).toEqual(['see this'])
  })

  it('a Hermes that refuses the key gets the same message once more without it, and it waits', async () => {
    answers['prompt.submit'] = (params: Record<string, unknown>) => ('interrupt_admission_id' in params ? refusal('invalid_params') : { ok: true, result: { status: 'queued', admission_id: 'adm-1' } })
    const hook = await runningChat()
    await say(hook)
    const [first, second, ...more] = sent('prompt.submit')
    expect(more).toEqual([])
    expect(second?.params.submission_id).toBe(first?.params.submission_id)
    expect(held(hook)).toEqual(['see this'])
  })

  it('an answer that never came is not sent again: the words go back', async () => {
    answers['prompt.submit'] = { ok: false, error: 'Connection lost' }
    const hook = await runningChat()
    expect(await say(hook)).toBe(false)
    expect(sent('prompt.submit')).toHaveLength(1)
    expect(sent('session.interrupt')).toEqual([])
  })

  it("a call's photo waits its turn, as its spoken request does", async () => {
    const hook = await runningChat()
    await say(hook, picture, { spoken: true })
    expect(sent('prompt.submit')[0]?.params).not.toHaveProperty('interrupt_admission_id')
  })

  it('`hermes dashboard` queues it, as it holds the files itself', async () => {
    const hook = renderHook(() => {
      const chat = useChat('a', undefined, false, true, false, undefined, 'h1')
      return { ...chat, transcript: useTranscript(chat.transcriptStore) }
    }, {})
    mounted.push(hook)
    await settle()
    act(() => listeners.forEach(l => l({ type: 'message.start', session_id: 'live-a', payload: {} })))
    calls = []
    await act(async () => void (await hook.result().send('see this', picture)))
    expect(sent('prompt.submit')).toHaveLength(1)
    expect(sent('prompt.submit')[0]?.params).not.toHaveProperty('interrupt_admission_id')
    expect(sent('session.interrupt')).toEqual([])
  })
})

describe('a typed /queue or /steer (desktop issue 1694)', () => {
  const submitted = () => sent('prompt.submit').map(call => call.params.text)

  it('queues its message whatever the chat’s busy mode is, without reading the profile', async () => {
    busy = 'interrupt'
    const hook = await runningChat()
    await act(async () => {
      await hook.result().command('/queue Summarize the previous reply in one sentence')
    })
    expect(reads).toEqual([])
    expect(sent('session.redirect')).toEqual([])
    expect(sent('session.steer')).toEqual([])
    expect(submitted()).toEqual(['Summarize the previous reply in one sentence'])
    // What the chat shows is the message, not the command: it waits in the queued dock as a Queue send does.
    expect((hook.result().transcript.held ?? []).map(held => held.item.text)).toEqual(['Summarize the previous reply in one sentence'])
  })

  it('steers its message whatever the chat’s busy mode is, without reading the profile', async () => {
    busy = 'interrupt'
    const hook = await runningChat()
    await act(async () => {
      await hook.result().command('/steer keep it short')
    })
    expect(reads).toEqual([])
    expect(sent('session.redirect')).toEqual([])
    expect(sent('session.steer')[0]?.params).toMatchObject({ session_id: 'live-a', text: 'keep it short', execution_generation: 7 })
    expect(sent('prompt.submit')).toEqual([])
    expect(hook.result().transcript.items.find(i => i.kind === 'user')).toMatchObject({ text: 'keep it short', steer: true })
  })

  it('sends its message straight away when the chat isn’t running', async () => {
    const hook = renderHook(chatOnWebapp, {})
    mounted.push(hook)
    await settle()
    await act(async () => {
      await hook.result().command('/queue next one')
    })
    expect(reads).toEqual([])
    expect(sent('session.steer')).toEqual([])
    expect(submitted()).toEqual(['next one'])
  })

  it('answers with its usage when it carries no message, and never sends the command words', async () => {
    const hook = await runningChat()
    await act(async () => {
      await hook.result().command('/queue')
    })
    await act(async () => {
      await hook.result().command('/queue list')
    })
    expect(sent('prompt.submit')).toEqual([])
    expect(sent('session.redirect')).toEqual([])
    const notes = hook.result().transcript.items.filter(i => i.kind === 'output').map(i => (i.kind === 'output' ? i.text : ''))
    expect(notes.some(text => text.startsWith('Nothing is queued.') && text.includes('Usage: /queue [add] <message> | /queue list'))).toBe(true)
  })

  it('lists, edits, removes and clears the chat’s queue with Hermes’ words, through the dock’s own verbs', async () => {
    const pending = [
      { admission_id: 'adm-1', input_id: 'i1', text: 'first one', status: 'queued', sequence: 1, controls: ['steer', 'replace'] },
      { admission_id: 'adm-2', input_id: 'i2', text: 'second one', status: 'queued', sequence: 2, controls: ['steer', 'replace'] },
      { admission_id: 'adm-3', input_id: 'i3', text: 'third one', status: 'queued', sequence: 3, controls: ['steer'] }
    ]
    answers['session.resume'] = (params: Record<string, unknown>) =>
      params.omit_messages
        ? { ok: true, result: { session_id: String(params.session_id), running, execution_generation: 7 } }
        : { ok: true, result: { session_id: 'live-a', stored_session_id: 'a', messages: [], pending } }
    answers['prompt.replace_queued'] = { ok: true, result: { admission_id: 'adm-4' } }
    answers['prompt.cancel'] = { ok: true, result: { status: 'terminal' } }
    const hook = await runningChat()
    const notes = () => hook.result().transcript.items.filter(i => i.kind === 'output').map(i => (i.kind === 'output' ? i.text : ''))
    await act(async () => {
      await hook.result().command('/queue')
    })
    expect(notes().at(-1)).toBe('Queued (3):\n1. first one\n2. second one\n3. third one')
    // The same words again: said, nothing sent.
    await act(async () => {
      await hook.result().command('/queue edit 1 first one')
    })
    expect(sent('prompt.replace_queued')).toEqual([])
    expect(notes().at(-1)).toBe('Queue item 1 already says that.')
    await act(async () => {
      await hook.result().command('/queue edit 1 the first, reworded')
    })
    expect(sent('prompt.replace_queued')[0]?.params).toMatchObject({ session_id: 'live-a', admission_id: 'adm-1', text: 'the first, reworded' })
    expect(notes().at(-1)).toContain('Updated queue item 1')
    // Hermes serves no Edit for this one: said, nothing sent.
    await act(async () => {
      await hook.result().command('/q edit 2 other words')
    })
    expect(sent('prompt.replace_queued')).toHaveLength(1)
    expect(notes().at(-1)).toContain('can’t edit queue item 2')
    await act(async () => {
      await hook.result().command('/queue move 1 2')
    })
    expect(notes().at(-1)).toContain('can’t be moved')
    await act(async () => {
      await hook.result().command('/queue rm 9')
    })
    expect(notes().at(-1)).toBe('Queue item 9 not found. Messages waiting: 2')
    await act(async () => {
      await hook.result().command('/queue rm 1')
    })
    expect(sent('prompt.cancel').map(c => c.params.admission_id)).toEqual(['adm-2'])
    expect(notes().at(-1)).toBe('Removed queue item 1: second one')
    await act(async () => {
      await hook.result().command('/queue clear')
    })
    expect(sent('prompt.cancel').map(c => c.params.admission_id)).toEqual(['adm-2', 'adm-3'])
    expect(notes().at(-1)).toBe('Removed from the queue: 1')
    expect(sent('prompt.submit')).toEqual([])
    expect(sent('slash.exec')).toEqual([])
  })

  it('draws its note in a draft chat without making a session for it', async () => {
    const draft = () => {
      const chat = useChat(null, undefined, true, true, false, undefined, 'h1')
      return { ...chat, transcript: useTranscript(chat.transcriptStore) }
    }
    const hook = renderHook(draft, {})
    mounted.push(hook)
    await settle()
    await act(async () => {
      await hook.result().command('/queue')
    })
    expect(sent('session.create')).toEqual([])
    expect(sent('prompt.submit')).toEqual([])
    const notes = hook.result().transcript.items.filter(i => i.kind === 'output').map(i => (i.kind === 'output' ? i.text : ''))
    expect(notes.some(text => text.includes('Usage: /queue [add] <message>'))).toBe(true)
  })
})

describe('the Webapp names what it acts on', () => {
  it('Stop names the running turn', async () => {
    const hook = await runningChat()
    await act(async () => {
      await hook.result().stop()
    })
    expect(sent('session.interrupt')[0]?.params).toMatchObject({ session_id: 'live-a', execution_generation: 7 })
    expect(hook.result().transcript.items.some(i => i.kind === 'notice')).toBe(false)
  })

  it("Send now in another profile's chat names that profile", async () => {
    const hook = await runningChat('yelan')
    await act(async () => {
      await hook.result().sendQueuedNow({ admissionId: 'adm-9', inputId: '', text: 'x', status: 'queued', sequence: 1, canSendNow: true, canEdit: true, steering: false })
    })
    expect(sent('prompt.steer_queued')[0]?.params).toEqual({ session_id: 'live-a', admission_id: 'adm-9', profile: 'yelan' })
  })

  it('Steer on a queued message Hermes offers steer for goes as steer_queued', async () => {
    const hook = await runningChat('yelan')
    await act(async () => {
      await hook.result().steerQueued({ admissionId: 'adm-9', inputId: '', text: 'keep it short', status: 'queued', sequence: 1, canSendNow: true, canEdit: true, steering: false })
    })
    expect(sent('prompt.steer_queued')[0]?.params).toEqual({ session_id: 'live-a', admission_id: 'adm-9', profile: 'yelan' })
    expect(sent('session.steer')).toEqual([])
    expect(sent('prompt.submit')).toEqual([])
  })

  it('Steer on a queued message Hermes does not offer steer for leaves the queue and steers its words', async () => {
    const hook = await runningChat()
    await act(async () => {
      await hook.result().steerQueued({ admissionId: 'adm-9', inputId: '', text: 'keep it short', status: 'queued', sequence: 1, canSendNow: false, canEdit: false, steering: false })
    })
    expect(sent('prompt.cancel')[0]?.params).toMatchObject({ session_id: 'live-a', admission_id: 'adm-9' })
    expect(sent('session.steer')[0]?.params).toMatchObject({ session_id: 'live-a', text: 'keep it short', execution_generation: 7 })
    expect(sent('prompt.submit')).toEqual([])
    expect(hook.result().transcript.items.find(i => i.kind === 'user')).toMatchObject({ text: 'keep it short', steer: true })
  })

  it('Interrupt on a queued message leaves the queue and turns the running reply to its words', async () => {
    const hook = await runningChat()
    await act(async () => {
      await hook.result().interruptQueued({ admissionId: 'adm-9', inputId: '', text: 'do this instead', status: 'queued', sequence: 1, canSendNow: false, canEdit: false, steering: false })
    })
    expect(sent('prompt.cancel')[0]?.params).toMatchObject({ session_id: 'live-a', admission_id: 'adm-9' })
    expect(sent('session.redirect')[0]?.params).toMatchObject({ session_id: 'live-a', text: 'do this instead', execution_generation: 7 })
    expect(sent('prompt.submit')).toEqual([])
    expect(hook.result().transcript.items.find(i => i.kind === 'user')).toMatchObject({ text: 'do this instead' })
  })

  it('Interrupt on a queued message falls back to session.interrupt then prompt.submit when redirect is rejected', async () => {
    answers['session.redirect'] = { ok: true, result: { status: 'rejected', text: 'do this instead', delivered: false } }
    const hook = await runningChat()
    await act(async () => {
      await hook.result().interruptQueued({ admissionId: 'adm-9', inputId: '', text: 'do this instead', status: 'queued', sequence: 1, canSendNow: false, canEdit: false, steering: false })
    })
    expect(sent('prompt.cancel')[0]?.params).toMatchObject({ session_id: 'live-a', admission_id: 'adm-9' })
    expect(sent('session.redirect')).toHaveLength(1)
    expect(sent('session.interrupt')).toHaveLength(1)
    expect(sent('prompt.submit')).toHaveLength(1)
    expect(hook.result().transcript.held ?? []).toEqual([])
  })

  it('Interrupt on a queued message that named files sends its words only, as Resend does', async () => {
    const hook = await runningChat()
    let left: string | null = 'unset'
    await act(async () => {
      left = await hook.result().interruptQueued({ admissionId: 'adm-9', inputId: '', text: '@file:/tmp/a.png\n\nLook at this', status: 'queued', sequence: 1, canSendNow: false, canEdit: false, steering: false })
    })
    expect(left).toBeNull()
    expect(sent('session.redirect')[0]?.params).toMatchObject({ text: 'Look at this' })
  })

  it('Interrupt on a queued message whose send fails hands its words back for the composer', async () => {
    const hook = await runningChat()
    answers['session.redirect'] = { ok: false, error: 'the gateway went away', code: 500 }
    answers['prompt.submit'] = { ok: false, error: 'the gateway went away', code: 500 }
    let left: string | null = 'unset'
    await act(async () => {
      left = await hook.result().interruptQueued({ admissionId: 'adm-9', inputId: '', text: 'do this instead', status: 'queued', sequence: 1, canSendNow: false, canEdit: false, steering: false })
    })
    expect(sent('prompt.cancel')[0]?.params).toMatchObject({ session_id: 'live-a', admission_id: 'adm-9' })
    expect(left).toBe('do this instead')
  })

  it('Interrupt on a queued message hands its words back when the open chat changes while its cancel is out', async () => {
    const hook = renderHook(
      (p: { storedId: string | null }) => {
        const chat = useChat(p.storedId, undefined, true, true, false, undefined, 'h1')
        return { ...chat, transcript: useTranscript(chat.transcriptStore) }
      },
      { storedId: 'a' }
    )
    mounted.push(hook)
    await settle()
    act(() => listeners.forEach(l => l({ type: 'message.start', session_id: 'live-a', payload: {} })))
    await settle()
    expect(hook.result().transcript.running).toBe(true)
    calls = []
    answers['session.resume'] = (params: Record<string, unknown>) => ({
      ok: true,
      result: { session_id: `live-${String(params.session_id)}`, stored_session_id: String(params.session_id), messages: [] }
    })
    let releaseCancel: () => void = () => undefined
    answers['prompt.cancel'] = () => new Promise(resolve => { releaseCancel = () => resolve({ ok: true, result: { status: 'terminal' } }) })
    const interrupt = hook.result().interruptQueued
    let left: Promise<string | null> | undefined
    await act(async () => {
      left = interrupt({ admissionId: 'adm-9', inputId: '', text: 'do this instead', status: 'queued', sequence: 1, canSendNow: false, canEdit: false, steering: false })
      await Promise.resolve()
    })
    expect(sent('prompt.cancel')[0]?.params).toMatchObject({ session_id: 'live-a', admission_id: 'adm-9' })
    // The open chat changes before the cancel comes back: the words come back, and nothing goes to the new chat.
    await hook.rerender({ storedId: 'b' })
    await settle()
    await act(async () => { releaseCancel() })
    expect(await left).toBe('do this instead')
    expect(sent('session.redirect')).toEqual([])
    expect(sent('session.steer')).toEqual([])
    expect(sent('prompt.submit')).toEqual([])
  })

  it('a queued message with no words stays queued: Interrupt sends nothing and cancels nothing', async () => {
    const hook = await runningChat()
    await act(async () => {
      await hook.result().interruptQueued({ admissionId: 'adm-9', inputId: '', text: '@file:/tmp/a.png', status: 'queued', sequence: 1, canSendNow: false, canEdit: false, steering: false })
    })
    expect(sent('prompt.cancel')).toEqual([])
    expect(sent('session.redirect')).toEqual([])
  })

  it('a Webapp that takes no profile on a queue verb gets it without', async () => {
    answers['prompt.cancel'] = (params: Record<string, unknown>) => (params.profile ? refusal('invalid_params') : { ok: true, result: { status: 'terminal' } })
    const hook = await runningChat('yelan')
    await act(async () => {
      await hook.result().cancelQueued({ admissionId: 'adm-9', inputId: '', text: 'x', status: 'queued', sequence: 1, canSendNow: true, canEdit: true, steering: false })
    })
    expect(sent('prompt.cancel').map(c => c.params.profile)).toEqual(['yelan', undefined])
  })
})

describe('turnControl', () => {
  const rpcOf = (answer: (method: string, params: Record<string, unknown>) => unknown) => {
    const log: Call[] = []
    const rpc = async (method: string, params: Record<string, unknown>) => {
      log.push({ method, params })
      const result = answer(method, params)
      if (result instanceof GatewayError) throw result
      return result
    }
    return { rpc, log }
  }

  it("sends the dashboard's shape on hermes dashboard", async () => {
    const { rpc, log } = rpcOf(() => ({ status: 'redirected' }))
    expect(await turnControl(rpc, 'session.redirect', 's', { text: 'x', profile: 'p' })).toEqual({ status: 'redirected' })
    expect(log).toEqual([{ method: 'session.redirect', params: { session_id: 's', text: 'x', profile: 'p' } }])
  })

  it("follows a refusal of the dashboard's shape with the authority's", async () => {
    const { rpc, log } = rpcOf((method, params) => {
      if (method === 'session.resume') return { running: true, execution_generation: 3 }
      return params.execution_generation === 3 ? { ok: 1 } : new GatewayError('stale_generation', 4001, 'stale_generation')
    })
    expect(await turnControl(rpc, 'session.interrupt', 's')).toEqual({ ok: 1 })
    expect(log.map(c => c.method)).toEqual(['session.interrupt', 'session.resume', 'session.interrupt'])
  })

  it('reads the turn again when it moved on meanwhile', async () => {
    let generation = 3
    const { rpc } = rpcOf((method, params) => {
      if (method === 'session.resume') return { running: true, execution_generation: generation++ }
      return params.execution_generation === 4 ? { ok: 1 } : new GatewayError('stale_generation', 4001, 'stale_generation')
    })
    expect(await turnControl(rpc, 'session.steer', 's', { text: 'x', authority: true })).toEqual({ ok: 1 })
  })

  it('is null when no turn runs there', async () => {
    const { rpc, log } = rpcOf(method => (method === 'session.resume' ? { running: false } : { ok: 1 }))
    expect(await turnControl(rpc, 'session.interrupt', 's', { authority: true })).toBeNull()
    expect(log.map(c => c.method)).toEqual(['session.resume'])
  })

  it('sends the unnamed shape when a running turn has no generation to name', async () => {
    const { rpc, log } = rpcOf(method => (method === 'session.resume' ? { running: true } : { ok: 1 }))
    expect(await turnControl(rpc, 'session.interrupt', 's', { authority: true })).toEqual({ ok: 1 })
    expect(log.at(-1)).toEqual({ method: 'session.interrupt', params: { session_id: 's' } })
  })

  it("keeps the dashboard's other errors", async () => {
    const { rpc } = rpcOf(() => new GatewayError('session not found', 4004))
    await expect(turnControl(rpc, 'session.interrupt', 's')).rejects.toThrow('session not found')
  })
})

describe('busy mode', () => {
  it('reads unset and unknown values as Interrupt, as Hermes does', () => {
    expect(busyModeOf(undefined)).toBe('interrupt')
    expect(busyModeOf('Steer')).toBe('steer')
    expect(busyModeOf('queue')).toBe('queue')
    expect(busyModeOf('later')).toBe('interrupt')
  })

  it('a mode it can’t read is Queue, which loses nothing', async () => {
    const rpc = async () => {
      throw new Error('not reached')
    }
    expect(await sendIntoRunningTurn(rpc, async () => Promise.reject(new Error('timed out')), 's', 'x')).toBeNull()
  })

  it('sendIntoRunningTurn falls back to session.interrupt on legacy -32601 / 4010 redirect errors, and skips interrupt on not_connected', async () => {
    const methods: string[] = []
    const rpc = async (method: string) => {
      methods.push(method)
      if (method === 'session.resume') return { running: true, execution_generation: 5 }
      if (method === 'session.redirect') throw new GatewayError('unknown method: session.redirect', -32601)
      return { status: 'interrupted' }
    }
    expect(await sendIntoRunningTurn(rpc, async () => ({ display: { busy_input_mode: 'interrupt' } }), 's', 'x')).toBe('interrupted')
    expect(methods).toEqual(['session.resume', 'session.redirect', 'session.resume', 'session.interrupt'])

    const methods4010: string[] = []
    const rpc4010 = async (method: string) => {
      methods4010.push(method)
      if (method === 'session.resume') return { running: true, execution_generation: 5 }
      if (method === 'session.redirect') throw new GatewayError('agent does not support active-turn redirect', 4010)
      return { status: 'not_interrupted' }
    }
    expect(await sendIntoRunningTurn(rpc4010, async () => ({ display: { busy_input_mode: 'interrupt' } }), 's', 'x', undefined, 'interrupt', false)).toBe('idle')
    expect(methods4010).toEqual(['session.redirect', 'session.interrupt'])

    const disconnected: string[] = []
    const rpcDisconnected = async (method: string) => {
      disconnected.push(method)
      if (method === 'session.resume') return { running: true, execution_generation: 5 }
      throw new GatewayError('Not connected', undefined, 'not_connected')
    }
    expect(await sendIntoRunningTurn(rpcDisconnected, async () => ({ display: { busy_input_mode: 'interrupt' } }), 's', 'x')).toBeNull()
    expect(disconnected).toEqual(['session.resume', 'session.redirect'])

    // If session.interrupt itself throws -32601 or 4010 without a structured reason, fall through to prompt.submit instead of aborting the send.
    for (const err of [new GatewayError('unknown method: session.interrupt', -32601), new GatewayError('interrupt unsupported', 4010)]) {
      const rpcNoInterrupt = async (method: string) => {
        if (method === 'session.resume') return { running: true, execution_generation: 5 }
        if (method === 'session.redirect') return { status: 'rejected', text: 'x' }
        throw err
      }
      expect(await sendIntoRunningTurn(rpcNoInterrupt, async () => ({ display: { busy_input_mode: 'interrupt' } }), 's', 'x')).toBeNull()
    }
  })

  it('protects call sends on the dashboard before a start arrives and fails closed on a busy legacy host', async () => {
    const hook = renderHook(() => useChat('a', undefined, false, true, false, undefined, 'h1'), undefined)
    mounted.push(hook)
    await settle()
    await act(async () => {
      await hook.result().send('First question', [], undefined, { spoken: true })
    })
    expect(sent('prompt.submit').map(c => c.params.queued)).toEqual([true])
    expect(sent('prompt.submit')[0]?.params).not.toHaveProperty('submission_id')
    act(() => listeners.forEach(l => l({ type: 'message.start', session_id: 'live-a', payload: {} })))
    await settle()
    calls = []
    answers['prompt.submit'] = { ok: false, error: 'unexpected param: queued', code: 4000 }
    await act(async () => {
      expect(await hook.result().send('Second question', [], undefined, { spoken: true })).toBe(false)
    })
    expect(sent('prompt.submit').map(c => c.params.queued)).toEqual([true])
  })

  it('on hermes dashboard, /queue passes queued: true (retrying without it on older gateways), /steer calls session.steer, and redirected/steered receipts settle the bubble', async () => {
    const hook = renderHook(() => {
      const chat = useChat('a', undefined, false, true, false, undefined, 'h1')
      return { ...chat, transcript: useTranscript(chat.transcriptStore) }
    }, undefined)
    mounted.push(hook)
    await settle()
    act(() => listeners.forEach(l => l({ type: 'message.start', session_id: 'live-a', payload: {} })))
    await settle()
    calls = []
    answers['prompt.submit'] = { ok: true, result: { status: 'queued' } }
    await act(async () => {
      await hook.result().command('/queue wait for next turn')
    })
    expect(sent('prompt.submit')[0]?.params).toMatchObject({ session_id: 'live-a', text: 'wait for next turn', queued: true })

    // Older dashboard that refuses unknown `queued` param retries without it instead of failing the send.
    calls = []
    answers['prompt.submit'] = (params: Record<string, unknown>) =>
      'queued' in params ? { ok: false, error: 'unexpected param: queued', code: 4000 } : { ok: true, result: { status: 'queued' } }
    await act(async () => {
      await hook.result().command('/queue older dashboard')
    })
    expect(sent('prompt.submit').map(c => 'queued' in c.params)).toEqual([true, false])

    calls = []
    answers['session.steer'] = { ok: true, result: { status: 'queued', text: 'be brief' } }
    await act(async () => {
      await hook.result().command('/steer be brief')
    })
    expect(sent('session.steer')[0]?.params).toEqual({ session_id: 'live-a', text: 'be brief' })
    expect(sent('prompt.submit')).toEqual([])

    calls = []
    answers['prompt.submit'] = { ok: true, result: { status: 'redirected' } }
    await act(async () => {
      await hook.result().send('switch topics')
    })
    expect(hook.result().transcript.items.find(i => i.kind === 'user' && i.text === 'switch topics')).toMatchObject({ pending: false })
  })

  it("reads the chat's profile with Hermes' own parameter once the plugin scopes its routes", async () => {
    setDashboardProfilesHost('h1')
    noteDashboardProfiles('h1', ['dashboard-profiles'])
    expect(dashboardProfilePath('/api/x', 'yelan')).toBe('/api/x?conduit_profile=yelan')
    busy = 'steer'
    const hook = await runningChat('yelan')
    await act(async () => {
      await hook.result().send('keep it short')
    })
    expect(reads).toEqual(['/api/config?profile=yelan'])
    expect(sent('session.steer')).toHaveLength(1)
  })

  it('a stop phrase that ended the voice chat is never sent as a prompt', async () => {
    answers['session.redirect'] = { ok: true, result: { voice_stopped: true } }
    const hook = await runningChat()
    await act(async () => {
      await hook.result().send('stop')
    })
    expect(sent('prompt.submit')).toEqual([])
    expect(hook.result().transcript.items.find(i => i.kind === 'user')).toMatchObject({ text: 'stop', pending: false })
  })

  it('a stop phrase the ordinary send took settles its row', async () => {
    busy = 'queue'
    answers['prompt.submit'] = { ok: true, result: { voice_stopped: true } }
    const hook = await runningChat()
    await act(async () => {
      await hook.result().send('stop')
    })
    expect(sent('prompt.submit')).toHaveLength(1)
    expect(hook.result().transcript.items.find(i => i.kind === 'user')).toMatchObject({ text: 'stop', pending: false })
  })

  it('a stop phrase sent with a picture lets the picture go', async () => {
    answers['image.attach_bytes'] = { ok: true, result: { path: '/img/cat.png', mime: 'image/png' } }
    answers['prompt.submit'] = { ok: true, result: { voice_stopped: true } }
    const hook = renderHook(() => {
      const chat = useChat('a', undefined, false, true, false, undefined, 'h1')
      return { ...chat, transcript: useTranscript(chat.transcriptStore) }
    }, undefined)
    mounted.push(hook)
    await settle()
    const picture = { id: 'p1', name: 'cat.png', kind: 'image' as const, mime: 'image/png', size: 3, base64: 'AAAA' }
    await act(async () => {
      await hook.result().send('stop', [picture])
    })
    expect(sent('image.detach').map(c => c.params.path)).toEqual(['/img/cat.png'])
    expect(hook.result().transcript.items.find(i => i.kind === 'user')).toMatchObject({ pending: false })
  })

  it('a change in Settings applies to a chat already open', async () => {
    const hook = await runningChat()
    busy = 'steer'
    await act(async () => {
      await hook.result().send('one')
    })
    busy = 'interrupt'
    await act(async () => {
      await hook.result().send('two')
    })
    expect(sent('session.steer').map(c => c.params.text)).toEqual(['one'])
    expect(sent('session.redirect').map(c => c.params.text)).toEqual(['two'])
  })
})

describe("the profile's busy mode for a surface (the queue dock's alternate actions)", () => {
  it("reads again when Settings saves this profile's During a response, and not another's", async () => {
    busy = 'interrupt'
    const hook = renderHook((p: { profile?: string; refresh: number }) => useBusyMode(p.profile, true, p.refresh), { profile: 'yelan', refresh: 0 })
    mounted.push(hook)
    await settle()
    expect(hook.result()).toBe('interrupt')
    busy = 'queue'
    await act(async () => noteBusyModeSaved('work'))
    await settle()
    expect(hook.result()).toBe('interrupt')
    await act(async () => noteBusyModeSaved('yelan'))
    await settle()
    expect(hook.result()).toBe('queue')
    expect(reads).toEqual(['/api/config?profile=yelan', '/api/config?profile=yelan'])
  })

  it('reads again when the window comes back to the front, as another device may have changed it', async () => {
    busy = 'interrupt'
    const hook = renderHook((p: { profile?: string; refresh: number }) => useBusyMode(p.profile, true, p.refresh), { profile: 'yelan', refresh: 0 })
    mounted.push(hook)
    await settle()
    expect(hook.result()).toBe('interrupt')
    busy = 'queue'
    await act(async () => {
      window.dispatchEvent(new Event('focus'))
    })
    await settle()
    expect(hook.result()).toBe('queue')
    expect(reads).toEqual(['/api/config?profile=yelan', '/api/config?profile=yelan'])
  })

  it('reads Interrupt on a profile change until the new profile’s read lands', async () => {
    busy = 'queue'
    const hook = renderHook((p: { profile?: string; refresh: number }) => useBusyMode(p.profile, true, p.refresh), { profile: 'yelan', refresh: 0 })
    mounted.push(hook)
    await settle()
    expect(hook.result()).toBe('queue')
    // Hold the new profile's read: only the reset can make the hook read Interrupt before it lands.
    const conduit = (window as unknown as { conduit: { httpOutcome: (method: string, path: string) => Promise<unknown> } }).conduit
    const read = conduit.httpOutcome
    let releaseRead: () => void = () => undefined
    conduit.httpOutcome = (method: string, path: string) => {
      if (method === 'GET' && path === '/api/config?profile=work') {
        reads.push(path)
        return new Promise(resolve => { releaseRead = () => resolve({ ok: true, result: { display: { busy_input_mode: 'steer' } } }) })
      }
      return read(method, path)
    }
    await hook.rerender({ profile: 'work', refresh: 0 })
    expect(hook.result()).toBe('interrupt')
    expect(reads).toEqual(['/api/config?profile=yelan', '/api/config?profile=work'])
    await act(async () => { releaseRead() })
    await settle()
    expect(hook.result()).toBe('steer')
  })

  it('reads display.busy_input_mode, an unset mode being Interrupt', async () => {
    busy = 'queue'
    const hook = renderHook((p: { profile?: string; refresh: number }) => useBusyMode(p.profile, true, p.refresh), { profile: 'yelan', refresh: 0 })
    mounted.push(hook)
    await settle()
    expect(hook.result()).toBe('queue')
    expect(reads).toEqual(['/api/config?profile=yelan'])
    busy = ''
    await act(async () => hook.rerender({ profile: undefined, refresh: 1 }))
    await settle()
    expect(hook.result()).toBe('interrupt')
    expect(reads).toEqual(['/api/config?profile=yelan', '/api/config'])
  })
})
