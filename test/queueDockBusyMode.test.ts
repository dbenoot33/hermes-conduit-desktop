// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { describe, expect, it, vi } from 'vitest'
import type { QueuedPrompt } from '../src/renderer/src/state/chatQueue'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const row = (id: string, overrides: Partial<QueuedPrompt> = {}): QueuedPrompt => ({
  admissionId: id,
  inputId: id,
  text: 'Build out the edit connection section',
  status: 'queued',
  sequence: 1,
  canSendNow: false,
  canEdit: false,
  steering: false,
  starting: false,
  ...overrides
})
const done = async () => {}

async function mount(props: Record<string, unknown>) {
  const path = '../src/renderer/src/components/ChatQueueDock.tsx'
  const { ChatQueueDock } = (await import(/* @vite-ignore */ path)) as { ChatQueueDock: unknown }
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  await act(async () =>
    root.render(
      createElement(ChatQueueDock as never, {
        rows: [row('a')],
        chatKey: 'c',
        onSendNow: done,
        onEdit: done,
        onCancel: done,
        onDiscard: done,
        onResend: done,
        ...props
      } as never)
    )
  )
  return { host, root }
}

const labels = (host: HTMLElement) => [...host.querySelectorAll('.queue-actions button')].map(button => button.textContent)

describe('the queue dock’s alternate busy-mode actions', () => {
  it('offers no Interrupt, and Steer only where Hermes steers it, for a row with no words', async () => {
    const pictureOnly = await mount({ busyMode: 'queue', onSteer: done, onInterrupt: done, rows: [row('a', { text: '@file:/tmp/a.png' })] })
    expect(labels(pictureOnly.host)).toEqual(['Remove from queue'])
    await act(async () => pictureOnly.root.unmount())
    const steerable = await mount({ busyMode: 'queue', onSteer: done, onInterrupt: done, rows: [row('a', { text: '@file:/tmp/a.png', canSendNow: true })] })
    expect(labels(steerable.host)).toEqual(['Steer', 'Remove from queue'])
    await act(async () => steerable.root.unmount())
  })

  it('offers Steer and Interrupt beside Remove from queue when During a response is Queue', async () => {
    const onSteer = vi.fn(async () => undefined)
    const onInterrupt = vi.fn(async () => undefined)
    const { host, root } = await mount({ busyMode: 'queue', onSteer, onInterrupt })
    expect(labels(host)).toEqual(['Steer', 'Interrupt', 'Remove from queue'])
    const steer = [...host.querySelectorAll<HTMLButtonElement>('.queue-actions button')].find(b => b.textContent === 'Steer')!
    await act(async () => steer.click())
    expect(onSteer).toHaveBeenCalledWith(expect.objectContaining({ admissionId: 'a' }))
    const interrupt = [...host.querySelectorAll<HTMLButtonElement>('.queue-actions button')].find(b => b.textContent === 'Interrupt')!
    await act(async () => interrupt.click())
    expect(onInterrupt).toHaveBeenCalledWith(expect.objectContaining({ admissionId: 'a' }))
    await act(async () => root.unmount())
  })

  it('leaves the row’s other actions alone when During a response is not Queue', async () => {
    const { host, root } = await mount({ busyMode: 'steer', rows: [row('a', { canSendNow: true, canEdit: true })] })
    expect(labels(host)).toEqual(['Send now', 'Edit', 'Remove from queue'])
    await act(async () => root.unmount())

    const plain = await mount({})
    expect(labels(plain.host)).toEqual(['Remove from queue'])
    await act(async () => plain.root.unmount())
  })

  it('does not offer them on a queued message the gateway made', async () => {
    const { host, root } = await mount({ busyMode: 'queue', rows: [row('a', { automated: true })] })
    expect(labels(host)).toEqual(['Remove from queue'])
    await act(async () => root.unmount())
  })
})
