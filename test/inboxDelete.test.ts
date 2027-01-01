// @vitest-environment happy-dom
import { act, createElement, type FunctionComponent, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { InboxItem } from '../src/renderer/src/state/inbox'

const { Inbox } = (await import('../src/renderer/src/components/Inbox' as string)) as { Inbox: FunctionComponent<Record<string, unknown>> }
const { DialogHost } = (await import('../src/renderer/src/components/Dialogs' as string)) as { DialogHost: FunctionComponent }

/** Delete Report on a run's row in the Inbox (hermes-conduit issue 5336, desktop#2497). */

const now = Date.now() / 1000
const run = (sessionId: string, jobName: string, running = false): InboxItem => ({ sessionId, jobId: 'j', jobName, deliveredAt: now, preview: 'All up', unread: false, running })
let root: Root
let onDelete: ReturnType<typeof vi.fn<(item: InboxItem) => Promise<boolean>>>
const nothing = () => {}
const feeds = { rows: [], stores: [], offered: false, loading: false, reload: nothing }
const show = (items: InboxItem[]) =>
  root.render([
    createElement(Inbox, {
      key: 'inbox', connected: true, available: true, unsupported: false, loaded: true, loadError: null, items, refreshing: false,
      onRefresh: nothing, onOpenItem: nothing, onToggleRead: nothing, deleting: (item: InboxItem) => () => onDelete(item), feeds, dashboardUrl: null, onAskFeed: nothing
    }),
    createElement(DialogHost, { key: 'dialogs' })
  ] as ReactNode)
const draw = (items: InboxItem[]) => act(async () => show(items))
const settle = () => act(async () => void (await new Promise(resolve => setTimeout(resolve, 60))))
const button = (words: string) => [...document.querySelectorAll('button')].find(b => b.textContent === words)
const menuOf = async (name: string) => {
  const more = document.querySelector<HTMLButtonElement>(`[aria-label="More, ${name}"]`)!
  await act(async () => more.click())
}

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  ;(window as unknown as { conduit: unknown }).conduit = new Proxy({ platform: 'linux' } as Record<string, unknown>, { get: (target, name: string) => (name in target ? target[name] : () => () => {}) })
  document.body.innerHTML = '<div id="at"></div>'
  root = createRoot(document.getElementById('at')!)
  onDelete = vi.fn(async () => true)
})
afterEach(() => act(() => root.unmount()))

describe('Delete Report', () => {
  it('asks first, saying what goes and what stays, and deletes only on a yes', async () => {
    await draw([run('a', 'Backup check'), run('b', 'Morning brief')])
    await menuOf('Backup check')
    await act(async () => button('Delete Report')!.click())
    await settle()
    const dialog = document.querySelector('[role="alertdialog"], [role="dialog"]')!
    expect(dialog.textContent).toContain('Backup check')
    expect(dialog.textContent).toContain('permanently deletes the conversation')
    expect(dialog.textContent).toContain('The scheduled job and its other reports stay.')
    expect(onDelete).not.toHaveBeenCalled()
    await act(async () => button('Cancel')!.click())
    await settle()
    expect(onDelete).not.toHaveBeenCalled()

    await menuOf('Backup check')
    await act(async () => button('Delete Report')!.click())
    await settle()
    await act(async () => button('Delete Report')!.click())
    await settle()
    expect(onDelete.mock.calls.map(([item]) => item.sessionId)).toEqual(['a'])
  })

  it("isn't offered on a run Hermes is still writing", async () => {
    await draw([run('a', 'Backup check', true)])
    await menuOf('Backup check')
    expect(button('Open')).toBeTruthy()
    expect(button('Delete Report')).toBeUndefined()
  })

  it('keeps the keyboard where it is when a newer report arrives', async () => {
    await draw([run('a', 'Backup check'), run('b', 'Morning brief')])
    const row = [...document.querySelectorAll<HTMLElement>('.inbox-row-main')].find(b => b.textContent!.includes('Morning brief'))!
    row.focus()
    await draw([run('c', 'Weather'), run('a', 'Backup check'), run('b', 'Morning brief')])
    expect(document.activeElement).toBe(row)
    expect(row.isConnected).toBe(true)
  })

  it('leaves the keyboard on the run after it, a newer report having come in meanwhile', async () => {
    const [a, b, c, d] = [run('a', 'Backup check'), run('b', 'Morning brief'), run('c', 'Weather'), run('d', 'Disk space')]
    onDelete = vi.fn(async () => {
      show([d, b, c])
      return true
    })
    await draw([a, b, c])
    await menuOf('Backup check')
    await act(async () => button('Delete Report')!.click())
    await settle()
    await draw([d, a, b, c])
    await act(async () => button('Delete Report')!.click())
    await settle()
    expect(document.activeElement?.textContent).toContain('Morning brief')
  })

  it('takes its question along when the page goes', async () => {
    await draw([run('a', 'Backup check')])
    await menuOf('Backup check')
    await act(async () => button('Delete Report')!.click())
    await settle()
    await act(async () => root.render([createElement(DialogHost, { key: 'dialogs' })]))
    await settle()
    expect(button('Delete Report')).toBeUndefined()
    expect(onDelete).not.toHaveBeenCalled()
  })
})
