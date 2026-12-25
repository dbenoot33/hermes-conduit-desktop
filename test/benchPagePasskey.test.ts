// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest'

const executeInMainWorld = vi.fn()
const sendToHost = vi.fn()
vi.mock('electron', () => ({
  contextBridge: { executeInMainWorld: (script: unknown) => executeInMainWorld(script) },
  ipcRenderer: { sendToHost: (channel: string) => sendToHost(channel) }
}))
vi.mock('@shared/i18n', () => ({ t: (text: string) => text }))

import { PASSKEY_WAIT_MS, PASSKEY_WAITING_EVENT, PASSKEY_WAITING_MESSAGE, passkeysEnd } from '../src/preload/passkeyPage'

describe('a workbench Browser tab where no passkey window opens (desktop#1143)', () => {
  it('ends the page’s passkey requests and tells the tab, and gives the page nothing else', async () => {
    await import('../src/preload/benchPage')
    expect(executeInMainWorld).toHaveBeenCalledTimes(1)
    expect(executeInMainWorld).toHaveBeenCalledWith({ func: passkeysEnd, args: [PASSKEY_WAITING_EVENT, PASSKEY_WAIT_MS] })
    dispatchEvent(new Event(PASSKEY_WAITING_EVENT))
    expect(sendToHost).toHaveBeenCalledWith(PASSKEY_WAITING_MESSAGE)
  })

  it('says why in the tab, offering the user’s browser only for a web page', async () => {
    const { benchPasskeyNote } = await import('../src/renderer/src/state/benchPasskey')
    expect(benchPasskeyNote('web')).toContain('open the page in your browser')
    expect(benchPasskeyNote('host')).toBe('Passkeys can’t open in CollaborativeIA’s browser on this computer. Choose another way to sign in.')
  })
})
