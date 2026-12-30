// @vitest-environment happy-dom
import { act, createElement, StrictMode, type ComponentType } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeAll, expect, it, vi } from 'vitest'
import { Connection } from '../src/main/connection'
import { createHostList } from '../src/main/hosts'
import type { HostProbe, HostSummary, SignInRequest } from '../src/shared/ipc'
import type { WebSocketLike } from '../src/vendor/hermes-shared/json-rpc-gateway'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let SignIn: ComponentType<{ editing?: HostSummary; onCancel: () => void; onDone: () => void }>
beforeAll(async () => {
  const path = '../src/renderer/src/components/SignIn.tsx'
  ;({ SignIn } = await import(/* @vite-ignore */ path))
})

const from = 'https://first.example'
const to = 'https://second.example'
const kept = (url: string) => 'conduit.pins.' + url
const container = document.createElement('div')
let root: ReturnType<typeof createRoot>
let connection: Connection
afterEach(() => {
  act(() => root.unmount())
  connection.close()
  container.remove()
  localStorage.clear()
  vi.unstubAllGlobals()
})

const click = (label: string) => act(async () => {
  const button = [...container.querySelectorAll('button')].find(b => b.textContent === label)!
  expect(button.disabled).toBe(false)
  button.click()
})
const leave = () => root.render(null)

async function setup() {
  const original = { url: from, method: 'open' as const }
  const store = createHostList(() => {}, { hosts: [original], active: from })
  const windows: { signal: AbortSignal; complete: () => void; fail: () => void }[] = []
  const onDone = vi.fn()
  const opened = Promise.withResolvers<void>()
  const opener = Promise.withResolvers<void>()
  const forgotten = vi.fn()
  const sockets: { readyState: number }[] = []
  const gates = { dial: null as Promise<void> | null, receipt: null as Promise<void> | null, socket: null as Promise<void> | null }
  connection = new Connection({
    store,
    onStatus: () => {}, onEvent: () => {},
    openExternal: () => { opened.resolve(); return opener.promise },
    forgetBrowser: forgotten,
    fetch: async input => {
      if (new URL(String(input)).origin !== from && gates.dial) await gates.dial
      if (new URL(String(input)).pathname === '/') return new Response('<script>window.__HERMES_SESSION_TOKEN__ = "fixture"</script>')
      const status = Response.json({ auth_required: false })
      status.headers.getSetCookie = () => ['proxy=renewed; Path=/']
      return status
    },
    createSocket: () => {
      const socket = Object.assign(new EventTarget(), {
        readyState: 0, send() {},
        close() {
          if (this.readyState === 3) return
          this.readyState = 3
          socket.dispatchEvent(Object.assign(new Event('close'), { code: 1000 }))
        }
      })
      sockets.push(socket)
      const gate = gates.socket
      void Promise.resolve(gate).then(() => {
        if (socket.readyState === 3) return
        socket.readyState = 1
        socket.dispatchEvent(new Event('open'))
      })
      return socket as unknown as WebSocketLike
    },
    // Even a late success from a provider that ignored abort must not land.
    browserSignIn: (_, __, signal) => new Promise((resolve, reject) => {
      windows.push({ signal, complete: () => resolve({ proxy: 'fixture' }), fail: () => reject(new Error('Closed')) })
    })
  })
  await connection.restore()
  expect(connection.current().phase).toBe('open')
  const cancelSignIn = vi.fn(connection.cancelSignIn.bind(connection))
  const probe = vi.fn(async (address: string): Promise<HostProbe> => ({ ok: false, browser: address, error: 'Proxy' }))
  const editHost = async (source: string, request: SignInRequest) => {
    const result = await connection.editHost(source, request)
    if (gates.receipt) await gates.receipt
    return result
  }
  vi.stubGlobal('conduit', {
    probe, cloudStatus: async () => ({ signedIn: false }),
    signIn: connection.signIn.bind(connection), editHost, cancelSignIn
  })
  localStorage.setItem(kept(from), 'mine')
  localStorage.setItem('existing.' + to, 'existing')
  document.body.append(container)
  root = createRoot(container)
  async function form(edit = true, address = to) {
    act(() => root.render(createElement(StrictMode, null, createElement(SignIn, { editing: edit ? original : undefined, onCancel: leave, onDone }))))
    const input = container.querySelector('input')!
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, address)
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await click('Continue')
  }
  async function start(edit = true, address = to) {
    await form(edit, address)
    await click('Open Sign-In Page')
    return windows.at(-1)!
  }
  return { store, start, cancelSignIn, onDone, gates, windows, form, probe, opened, opener, forgotten, sockets }
}

it.each(['Back', 'Cancel', 'unmount'])('%s drops a pending browser edit and restores the previous host', async action => {
  const h = await setup()
  const page = await h.start()
  expect(localStorage.getItem(kept(to))).toBe('mine')
  if (action === 'unmount') act(leave)
  else await click(action)
  await act(async () => page.complete())
  expect.soft(connection.current()).toMatchObject({ phase: 'open', url: from })
  expect.soft(h.store.get?.(to)).toBeNull()
  expect.soft(localStorage.getItem(kept(from))).toBe('mine')
  expect.soft(localStorage.getItem(kept(to))).toBeNull()
  expect(localStorage.getItem('existing.' + to)).toBe('existing')
  expect.soft(h.onDone).not.toHaveBeenCalled()
  expect(page.signal.aborted).toBe(true)
  expect(h.cancelSignIn).toHaveBeenCalledTimes(1)
})

it('Back cannot add another host on late success', async () => {
  const h = await setup()
  const page = await h.start(false)
  await click('Back')
  await act(async () => page.complete())
  expect(h.store.get?.(to)).toBeNull()
  expect(connection.current()).toMatchObject({ phase: 'open', url: from })
})

it('keeps a successful edit through unmount', async () => {
  const h = await setup()
  const page = await h.start()
  await act(async () => page.complete())
  act(leave)
  expect(h.store.get?.(from)).toBeNull()
  expect(h.store.get?.(to)?.cookies).toEqual({ proxy: 'renewed' })
  expect(connection.current()).toMatchObject({ phase: 'open', url: to })
  expect(localStorage.getItem(kept(from))).toBeNull()
  expect(localStorage.getItem(kept(to))).toBe('mine')
  expect(h.onDone).toHaveBeenCalledTimes(1)
  expect(h.cancelSignIn).not.toHaveBeenCalled()
})

it('a failed edit rolls back only its copies and allows a fresh attempt', async () => {
  const h = await setup()
  const page = await h.start()
  await act(async () => page.fail())
  expect(localStorage.getItem(kept(to))).toBeNull()
  expect(localStorage.getItem('existing.' + to)).toBe('existing')
  expect(connection.current()).toMatchObject({ phase: 'open', url: from })
  await click('Continue')
  await click('Open Sign-In Page')
  await act(async () => h.windows.at(-1)!.complete())
  expect(h.onDone).toHaveBeenCalledTimes(1)
})

it.each(['Use a different address', 'unmount'])('%s cancels a pending PKCE callback', async action => {
  const h = await setup()
  h.probe.mockResolvedValueOnce({ ok: true, url: to, methods: ['oidc'] })
  await h.form()
  await click('Sign in with browser')
  await h.opened.promise
  if (action === 'unmount') act(leave)
  else await click(action)
  try {
    await vi.waitFor(() => expect(h.sockets.filter(s => s.readyState === 1)).toHaveLength(1), { timeout: 3000 })
    expect(h.store.get?.(to)).toBeNull()
    expect(connection.current().url).toBe(from)
    expect(localStorage.getItem(kept(to))).toBeNull()
  } finally {
    h.opener.reject(new Error('No browser'))
  }
})

it.each([true, false])('during dial, explicit cancel (%s) and App switching on connecting differ', async explicit => {
  const h = await setup()
  const page = await h.start(explicit)
  const hold = Promise.withResolvers<void>()
  h.gates.dial = hold.promise
  await act(async () => page.complete())
  expect(connection.current()).toMatchObject({ phase: 'connecting', url: to })
  if (explicit) await click('Cancel')
  else act(leave)
  await act(async () => hold.resolve())
  expect(connection.current()).toMatchObject({ phase: 'open', url: explicit ? from : to })
  expect(!!h.store.get?.(to)).toBe(!explicit)
})

it('leaving after the commit but before its IPC reply keeps the move, without closing a later form', async () => {
  const h = await setup()
  const page = await h.start()
  const hold = Promise.withResolvers<void>()
  h.gates.receipt = hold.promise
  await act(async () => page.complete())
  expect(h.store.get?.(to)).toBeTruthy()
  await click('Back')
  await act(async () => hold.resolve())
  expect(connection.current().url).toBe(to)
  expect(localStorage.getItem(kept(from))).toBeNull()
  expect(localStorage.getItem(kept(to))).toBe('mine')
  expect(h.onDone).not.toHaveBeenCalled()
})

it.each([from, 'https://third.example'])('late cancel and old edit failure cannot take over a second browser at %s', async next => {
  const h = await setup()
  const old = await h.start(true, from)
  await click('Cancel')
  const fresh = await h.start(false, next)
  expect(h.cancelSignIn).toHaveBeenCalledTimes(1)
  connection.cancelSignIn(...h.cancelSignIn.mock.calls[0]!)
  await act(async () => old.fail())
  expect(fresh.signal.aborted).toBe(false)
  if (next === from) expect(h.forgotten).not.toHaveBeenCalled()
  await act(async () => fresh.complete())
  expect(connection.current()).toMatchObject({ phase: 'open', url: next })
  expect(h.store.get?.(next)).toBeTruthy()
})

it('the late answer to an abandoned edit cannot remove a repeated edit’s copies', async () => {
  const h = await setup()
  const page = await h.start()
  await click('Cancel')
  await h.start()
  await act(async () => page.fail())
  expect(h.windows).toHaveLength(2)
  await act(async () => h.windows[1]!.complete())
  expect(h.store.get?.(to)).toBeTruthy()
  expect(localStorage.getItem(kept(to))).toBe('mine')
  expect(localStorage.getItem(kept(from))).toBeNull()
})

it('leaves the saved sign-in intact when cancelling at the same address after cookie renewal', async () => {
  const h = await setup()
  const page = await h.start(true, from)
  const hold = Promise.withResolvers<void>()
  h.gates.socket = hold.promise
  await act(async () => page.complete())
  expect(h.sockets).toHaveLength(2)
  expect.soft(h.store.get?.(from)?.method).toBe('open')
  await click('Cancel')
  await act(async () => hold.resolve())
  expect(h.store.get?.(from)?.method).toBe('open')
  expect(connection.current()).toMatchObject({ phase: 'open', url: from })
})

it('leaving a repeated edit before the old cancellation returns starts no later sign-in', async () => {
  const h = await setup()
  const first = await h.start()
  await click('Cancel')
  await h.start()
  await click('Back')
  await act(async () => first.fail())
  expect(h.windows).toHaveLength(1)
  expect(localStorage.getItem(kept(to))).toBeNull()
  expect(connection.current()).toMatchObject({ phase: 'open', url: from })
})

it('a late cancel cannot replace a newer login at the original address', async () => {
  const h = await setup()
  const old = await h.start()
  await click('Back')
  const fresh = await h.start(false, from)
  await act(async () => fresh.complete())
  await act(async () => old.fail())
  expect(h.store.get?.(from)?.method).toBe('browser')
  expect(connection.current()).toMatchObject({ phase: 'open', url: from, method: 'browser' })
})

it('Use a different address cannot roll back an edit main already committed', async () => {
  const h = await setup()
  h.probe.mockResolvedValueOnce({ ok: true, url: to, methods: ['browser'] })
  await h.form()
  await click('Open Sign-In Page')
  const hold = Promise.withResolvers<void>()
  h.gates.receipt = hold.promise
  await act(async () => h.windows[0]!.complete())
  expect(h.store.get?.(to)).toBeTruthy()
  await click('Use a different address')
  await act(async () => hold.resolve())
  expect(localStorage.getItem(kept(from))).toBeNull()
  expect(localStorage.getItem(kept(to))).toBe('mine')
  expect(h.onDone).not.toHaveBeenCalled()
})
