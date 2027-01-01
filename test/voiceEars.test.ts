import { beforeEach, describe, expect, it, vi } from 'vitest'

const transcribe = vi.hoisted(() => vi.fn(async () => 'from the upload'))
vi.mock('../src/renderer/src/state/voice', () => ({
  blobToBase64: async () => 'data',
  transcribe,
  heardWords: async (live: Promise<string | null> | undefined, upload: () => Promise<string>) => (live && (await live)) || upload()
}))
const { hermesEar, localEar } = await import('../src/renderer/src/state/voiceEars')

type Heard = { id: string; text?: string; ready?: boolean }
let tell: (event: Heard) => void
let sent: [string, string][]
let copy: string | null
const wake = () => ({
  guestListen: (id: string, action: string) => void sent.push([id, action]),
  onGuestHeard: (listener: typeof tell) => ((tell = listener), () => (tell = () => undefined)),
  modelCopy: async () => copy
})
const fetched = vi.fn()
beforeEach(() => {
  sent = []
  copy = 'model'
  transcribe.mockClear()
  fetched.mockClear()
  vi.stubGlobal('fetch', fetched)
})

describe('the offline ear', () => {
  it('listens past pauses until it is told to finish', async () => {
    const ear = localEar(wake())
    const open = ear.open(() => undefined)
    await vi.waitFor(() => expect(sent.length).toBe(1))
    const id = sent[0]![0]
    expect(sent).toEqual([[id, 'command']])
    tell({ id: 'another call', ready: true })
    tell({ id, ready: true })
    expect(await open).toBeNull()
    const words = ear.finish()
    tell({ id, text: 'scroll down' })
    expect(await words).toBe('scroll down')
    expect(sent.map(s => s[1])).toEqual(['command', 'finish', 'end'])
  })

  it('never uploads when it isn’t installed, is busy, or dies', async () => {
    copy = null
    expect(await localEar(wake()).open(() => undefined)).toContain('Nothing was recorded or sent')
    expect(sent).toEqual([])
    copy = 'model'
    const busy = localEar(wake())
    const open = busy.open(() => undefined)
    await vi.waitFor(() => expect(sent.length).toBe(1))
    tell({ id: sent[0]![0] })
    expect(await open).toContain('Nothing was sent')
    sent = []
    const dies = localEar(wake())
    const opened = dies.open(() => undefined)
    await vi.waitFor(() => expect(sent.length).toBe(1))
    tell({ id: sent[0]![0], ready: true })
    await opened
    tell({ id: sent[0]![0] })
    await expect(dies.finish()).rejects.toThrow('Nothing was sent')
    expect(transcribe).not.toHaveBeenCalled()
    expect(fetched).not.toHaveBeenCalled()
  })
})

describe('Hermes dictation', () => {
  it('streams to the dashboard on screen, and drops an upload cancelled before it went', async () => {
    const recorder = { start: vi.fn(async () => true), stop: vi.fn(async () => ({ blob: new Blob(['x']), mime: 'audio/webm', duration: 1 })), cancel: vi.fn() }
    const ear = hermesEar(recorder, 'https://a')
    expect(await ear.open(() => undefined)).toBeNull()
    expect(recorder.start.mock.calls[0]).toMatchObject([{ live: { host: 'https://a' } }])
    ear.cancel()
    expect(await ear.finish()).toBe('')
    expect(transcribe).not.toHaveBeenCalled()
  })
})
