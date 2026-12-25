// @vitest-environment happy-dom
import { act, createElement, type ComponentType } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import type { Room, RoomContext, Routing } from '../src/renderer/src/state/groups'

// Notifier issue 1899: a room with a lead can notify only of the lead's replies.
type Answer = (method: string) => Promise<unknown>
const plugin = vi.hoisted(() => ({ answer: (async () => ({})) as Answer, calls: [] as unknown[][] }))
vi.mock('../src/renderer/src/gateway', () => ({
  gateway: {
    http: (method: string, ...rest: unknown[]) => {
      plugin.calls.push([method, ...rest])
      return plugin.answer(method)
    },
    rpc: async () => ({})
  }
}))

interface Props {
  room: Room
  context: RoomContext
  modes: Routing[]
  mainBot: string
  onSave: (save: Record<string, unknown>) => Promise<void>
  onClose: () => void
}

let RoomSettings: ComponentType<Props>
beforeAll(async () => {
  // Renderer TSX is checked separately from the node test project.
  const path = '../src/renderer/src/components/RoomSettings.tsx'
  ;({ RoomSettings } = await import(/* @vite-ignore */ path))
})

let cleanup: (() => void) | undefined
beforeEach(() => {
  plugin.calls = []
})
afterEach(() => {
  cleanup?.()
  cleanup = undefined
  vi.unstubAllGlobals()
})

const member = (memberId: string, peer = false) => ({ memberId, displayName: memberId, ...(peer ? { peer } : {}) })

async function open(context: Partial<RoomContext> = {}) {
  const host = document.body.appendChild(document.createElement('div'))
  const root = createRoot(host)
  const onSave = vi.fn(async () => {})
  const onClose = vi.fn()
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  cleanup = () => {
    act(() => root.unmount())
    host.remove()
  }
  await act(async () =>
    root.render(
      createElement(RoomSettings, {
        room: { roomId: 'room 1', name: 'Trip', members: [member('ada'), member('sage', true)], disbanded: false, linked: false } as Room,
        context: { purpose: '', notes: '', routing: 'lead', leadMemberId: 'ada', newerRouting: '', ...context },
        modes: ['everyone', 'lead'],
        mainBot: 'Hermes',
        onSave,
        onClose
      })
    )
  )
  const toggle = () => host.querySelector<HTMLInputElement>('input[type="checkbox"]')
  const save = () => act(async () => host.querySelector<HTMLButtonElement>('button[type="submit"]')!.click())
  return { host, onSave, onClose, toggle, save }
}

it('saves the switch alone, leaving the room’s other settings', async () => {
  plugin.answer = async method => (method === 'GET' ? { ok: true, lead_only: false } : { ok: true })
  const { onSave, onClose, toggle, save } = await open()
  expect(plugin.calls).toEqual([['GET', '/api/plugins/conduit_push/rooms/pushes?room_id=room%201']])
  expect(toggle()!.checked).toBe(false)
  await act(async () => toggle()!.click())
  await save()
  expect(plugin.calls.at(-1)).toEqual(['PUT', '/api/plugins/conduit_push/rooms/pushes', { room_id: 'room 1', lead_only: true }])
  expect(onSave).not.toHaveBeenCalled()
  expect(onClose).toHaveBeenCalled()
})

it('keeps the sheet open with the reason when the switch isn’t taken', async () => {
  plugin.answer = async method => {
    if (method === 'GET') return { ok: true, lead_only: true }
    throw new Error('Try again shortly')
  }
  const { host, onClose, toggle, save } = await open()
  await act(async () => toggle()!.click())
  await save()
  expect(host.querySelector('.ask-error')!.textContent).toBe('Try again shortly')
  expect(onClose).not.toHaveBeenCalled()
})

it('isn’t offered without a lead of this Hermes, or on a plugin without it', async () => {
  plugin.answer = async () => ({ ok: true, lead_only: true })
  expect((await open({ routing: 'everyone', leadMemberId: '' })).toggle()).toBeNull()
  cleanup!()
  expect((await open({ leadMemberId: 'sage' })).toggle()).toBeNull()
  cleanup!()
  plugin.answer = async () => {
    throw new Error('404')
  }
  expect((await open()).toggle()).toBeNull()
})
