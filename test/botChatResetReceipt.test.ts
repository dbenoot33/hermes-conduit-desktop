// @vitest-environment happy-dom
import { act } from 'react'
import { expect, it } from 'vitest'
import { renderHook, settle } from './hookHarness'
import { useChat } from '../src/renderer/src/state/useChat'
import { forgetTranscripts, keyOf } from '../src/renderer/src/state/transcriptCache'
import { useTranscript } from '../src/renderer/src/state/transcriptStore'

const host = 'fixture-host'
const session = 'fixture-bot-chat'
const setting = 'conduit.chatNotes.v1'
const oldText = 'Agent chats never reset, so this one is compacted instead:'

it('keeps a fresh Bot Chat reset explanation visible without saving it as history or replaying legacy copies', async () => {
  const slashCalls: string[] = []
  const key = keyOf(session, undefined, host)
  const output = { text: oldText, format: 'plain' }
  localStorage.setItem(setting, JSON.stringify([[key, [
    { key: 'note-compacted', after: 'row-1', command: '/new', ...output },
    { key: 'note-still-anchored', after: 'row-10', command: '/reset short', ...output },
    { key: 'note-no-anchor', command: '/clear', ...output },
    { key: 'note-unrelated', after: 'row-1', command: '/help', text: 'Keep older command output', format: 'plain' }
  ]]]))
  ;(window as unknown as { conduit: unknown }).conduit = {
    rpcOutcome: async (method: string) => {
      if (method === 'session.resume') return { ok: true, result: { session_id: 'live-fixture', stored_session_id: session, messages: [{ role: 'assistant', content: 'Current chat history', row_id: 10 }] } }
      return { ok: true, result: {} }
    },
    httpOutcome: async () => ({ ok: false, error: 'none', code: 404 }),
    onEvent: () => () => {}
  }
  const bridge = (window as unknown as { conduit: { rpcOutcome: (method: string, params: Record<string, unknown>) => Promise<unknown> } }).conduit
  const rpc = bridge.rpcOutcome
  bridge.rpcOutcome = (method, params) => {
    if (method === 'slash.exec') slashCalls.push(String(params.command))
    // A compaction goes to Hermes' compression route, never slash.exec.
    if (method === 'session.compress') slashCalls.push('/compress')
    return rpc(method, params)
  }
  const mount = () => renderHook(() => {
    const chat = useChat(session, undefined, false, true, false, undefined, host)
    return { command: chat.command, items: useTranscript(chat.transcriptStore).items }
  }, {})
  const shown = (hook: ReturnType<typeof mount>) => hook.result().items.flatMap(x => x.kind === 'output' ? [x] : [])
  const first = mount()
  try {
    await settle()
    expect(shown(first).map(x => x.command)).toEqual(['/help'])
    expect(slashCalls).toEqual([])
    await act(async () => { await first.result().command('/new', [], { botChat: true }) })
    expect(slashCalls).toEqual(['/compress'])
    const receipt = shown(first).find(x => x.command === '/new')
    expect(receipt?.text).toContain(oldText)
    expect(localStorage.getItem(setting)).not.toContain(receipt!.key)
    // Persisting a different note must not accidentally save the visible reset receipt.
    await act(async () => { await first.result().command('/help', []) })
    expect(localStorage.getItem(setting)).not.toContain(receipt!.key)
  } finally { first.unmount() }
  forgetTranscripts()
  const reopened = mount()
  try {
    await settle()
    // The compaction's own result is the chat's note and stays; the reset explanation doesn't.
    expect(shown(reopened).map(x => x.command)).toEqual(['/help', '/compress', '/help'])
    expect(slashCalls).toEqual(['/compress'])
  } finally { reopened.unmount() }
})
