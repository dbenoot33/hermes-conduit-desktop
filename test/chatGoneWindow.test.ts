// @vitest-environment happy-dom
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { act } from 'react'
import { beforeEach, describe, expect, it } from 'vitest'
import { renderHook, settle } from './hookHarness'
import { useWaiting } from '../src/renderer/src/state/useNeedsYou'
import { resetNeedsYou } from '../src/renderer/src/state/needsYou'

// A chat opened in a window of its own that Hermes no longer has (`session not found`) marked the chat gone only in
// that window: the main window's Needs you row stayed until the approval timed out or someone clicked it (issue 1300).

const NOW = Date.now()
const approval = { id: 'w1', kind: 'approval', session_ids: ['gone-1'], title: 'Tidy the release notes', summary: 'Write to a protected file', questions: 0, at: NOW / 1000 - 60 }
const question = { id: 'q1', kind: 'question', session_ids: ['gone-1'], title: 'Tidy the release notes', summary: 'Ship it?', questions: 1, at: NOW / 1000 - 60 }

/** The main window's listener for a chat window's report, as preload hands it over. */
let reported: ((gone: { id: string; host?: string }) => void) | null = null

beforeEach(() => {
  resetNeedsYou()
  reported = null
  ;(window as unknown as { conduit: unknown }).conduit = {
    httpOutcome: async () => ({ ok: true, result: { waiting: [approval, question] } }),
    onEvent: () => () => undefined,
    onChatGone: (listener: (gone: { id: string; host?: string }) => void) => {
      reported = listener
      return () => {
        reported = null
      }
    }
  }
})

describe('a chat window of its own found its chat gone', () => {
  it('drops that chat’s approval at once, and keeps its question', async () => {
    const hook = renderHook(() => useWaiting(true, ['atlas']), undefined)
    await settle()
    expect(hook.result().rows.map(r => r.id)).toEqual(['w1', 'q1'])
    // The window's report reaches this window through the main process.
    await act(async () => {
      reported!({ id: 'gone-1' })
    })
    await settle()
    expect(hook.result().rows.map(r => r.id)).toEqual(['q1'])
    hook.unmount()
  })

  it('drops it too when the window was on a kept address of the same Hermes', async () => {
    // One Hermes saved at the shown address and a kept one: the row is listed once, from the shown address, whose
    // rows carry no host. The report names the kept address, and both keys are marked (the review's nit, issue 1300).
    const hook = renderHook(() => useWaiting(true, ['atlas']), undefined)
    await settle()
    await act(async () => {
      reported!({ id: 'gone-1', host: 'https://kept.example' })
    })
    await settle()
    expect(hook.result().rows.map(r => r.id)).toEqual(['q1'])
    hook.unmount()
  })

  it('leaves another chat’s rows alone', async () => {
    const hook = renderHook(() => useWaiting(true, ['atlas']), undefined)
    await settle()
    await act(async () => {
      reported!({ id: 'some-other-chat' })
    })
    await settle()
    expect(hook.result().rows.map(r => r.id)).toEqual(['w1', 'q1'])
    hook.unmount()
  })
})

describe('the report’s wiring', () => {
  it('goes from the chat window through the main process to the main window', () => {
    const chatWindow = readFileSync(join(__dirname, '../src/renderer/src/components/ChatScreen.tsx'), 'utf8')
    const main = readFileSync(join(__dirname, '../src/main/index.ts'), 'utf8')
    const preload = readFileSync(join(__dirname, '../src/preload/index.ts'), 'utf8')
    expect(chatWindow).toContain('window.conduit.chatWindowGone(request.id, host)')
    expect(main).toContain('ipcMain.on(IPC.chatWindowGone')
    expect(main).toContain('mainWindow.webContents.send(IPC.chatGone, { id, ...(typeof dashboard')
    expect(preload).toContain('chatWindowGone: (id, host) => ipcRenderer.send(IPC.chatWindowGone, id, host)')
    expect(preload).toContain('onChatGone: listener => listen<{ id: string; host?: string }>(IPC.chatGone, listener)')
  })
})
