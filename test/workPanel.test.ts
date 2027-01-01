// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseWork, workMenuItems, type WorkItem, type WorkSnapshot } from '../src/renderer/src/state/work'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const httpMock = vi.fn()
vi.mock('../src/renderer/src/gateway', () => ({
  gateway: { http: (...args: unknown[]) => httpMock(...args) },
  GatewayError: class extends Error {}
}))

const snapshot: WorkSnapshot = parseWork({
  policy: 'on',
  counts: { working: 1, needs_you: 0, ready: 0 },
  resolved_count: 1,
  workstream_sessions: ['s37', 's38'],
  work: [
    {
      ref: 'W37',
      kind: 'workstream',
      status: 'running',
      title: 'Inbox Zero deployment',
      session_id: 's37',
      branch: 'work/w37',
      actions: ['send', 'stop'],
      manage: ['pin', 'leave_alone'],
      updated_at: 200
    },
    {
      ref: 'A94',
      kind: 'ask_in',
      status: 'done',
      bot: 'Network',
      title: 'Camera VLAN audit answers',
      manage: ['pin', 'resolve'],
      updated_at: 150
    },
    {
      ref: 'A95',
      kind: 'ask_out',
      status: 'stopped',
      bot: 'Network',
      title: 'Unmanageable item',
      manage: [],
      updated_at: 100
    }
  ]
})

const resolvedPayload = {
  policy: 'on',
  work: [
    {
      ref: 'W38',
      kind: 'workstream',
      status: 'done',
      closed: true,
      title: 'Update UniFi Network MCP',
      session_id: 's38',
      manage: ['reopen'],
      updated_at: 90
    }
  ]
}

let host: HTMLDivElement
let root: ReturnType<typeof createRoot>

beforeEach(() => {
  httpMock.mockReset()
  httpMock.mockResolvedValue({ ok: true })
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

let WorkPanelOf: unknown
async function renderPanel(overrides: Record<string, unknown> = {}) {
  const path = '../src/renderer/src/components/WorkPanel.tsx'
  const { WorkPanel } = (await import(/* @vite-ignore */ path)) as { WorkPanel: unknown }
  WorkPanelOf = WorkPanel
  const props = {
    profile: 'infra',
    botName: 'Infra',
    snapshot,
    error: null,
    onReload: vi.fn(),
    onOpenChat: vi.fn(),
    onClose: vi.fn(),
    ...overrides
  }
  act(() => {
    root.render(createElement(WorkPanel as never, props as never))
  })
  return props
}

function cardByRef(ref: string): HTMLElement {
  const badge = [...host.querySelectorAll('.work-ref')].find(el => el.textContent === ref)
  if (!badge) throw new Error(`Card ${ref} not found`)
  return badge.closest('.work-card') as HTMLElement
}

function rightClick(el: Element, coords = { clientX: 240, clientY: 180 }) {
  const event = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, ...coords })
  act(() => {
    el.dispatchEvent(event)
  })
  return event
}

const menuLabels = () => [...host.querySelectorAll('[role="menu"] button[role="menuitem"]')].map(b => b.textContent)
const menuButton = (label: string) =>
  [...host.querySelectorAll<HTMLButtonElement>('[role="menu"] button[role="menuitem"]')].find(b => b.textContent === label)!

describe('WorkPanel right-click context menu', () => {
  it('closes the menu when a refresh folds its card out of Recent', async () => {
    await renderPanel()
    rightClick(cardByRef('A94'))
    expect(menuLabels()).toContain('Mark as resolved')
    const row = snapshot.items.find(i => i.ref === 'A94')!
    await renderPanel({ snapshot: { ...snapshot, items: [...['A1', 'A2', 'A3'].map(ref => ({ ...row, ref })), row] } })
    expect([...host.querySelectorAll('.work-card:not([inert]) .work-ref')].map(el => el.textContent)).not.toContain('A94')
    expect(host.querySelector('[role="menu"]')).toBeNull()
  })

  it('leaves report links to the native link menu', async () => {
    await renderPanel({ snapshot: { ...snapshot, items: snapshot.items.map(i => ({ ...i, result: '[Report](https://example.org/report)' })) } })
    const card = cardByRef('A94')
    act(() => card.querySelector<HTMLButtonElement>('.work-card-head')!.click())
    const link = card.querySelector<HTMLAnchorElement>('a[href]')!
    expect(rightClick(link).defaultPrevented).toBe(false)
    const key = new KeyboardEvent('keydown', { key: 'F10', shiftKey: true, bubbles: true, cancelable: true })
    act(() => { link.dispatchEvent(key) })
    expect(key.defaultPrevented).toBe(false)
    expect(host.querySelector('[role="menu"]')).toBeNull()
  })

  it('restores focus to the card after choosing a task action', async () => {
    await renderPanel()
    const head = cardByRef('A94').querySelector<HTMLButtonElement>('.work-card-head')!
    head.focus()
    rightClick(head)
    expect(document.activeElement).toBe(menuButton('Pin'))
    await act(async () => { menuButton('Pin').click() })
    expect(document.activeElement).toBe(head)
    await renderPanel({ snapshot: { ...snapshot, items: snapshot.items.map(i => i.ref === 'A94' ? { ...i, pinned: true } : i) } })
    expect(document.activeElement).toBe(cardByRef('A94').querySelector('.work-card-head'))
  })

  it.each(['menu', 'expanded'])('shows a clipboard failure on the card from the %s control', async source => {
    const write = vi.fn().mockImplementation(() => { throw new Error('Clipboard unavailable') })
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: write }, configurable: true })
    await renderPanel()
    const card = cardByRef('W37')
    if (source === 'menu') {
      rightClick(card)
      await act(async () => { menuButton('Copy Branch').click() })
    } else {
      act(() => card.querySelector<HTMLButtonElement>('.work-card-more')!.click())
      await act(async () => { card.querySelector<HTMLButtonElement>('.work-branch button')!.click() })
    }
    expect(card.querySelector('[role="alert"]')?.textContent).toContain('Clipboard unavailable')
  })

  it('opens manage actions for an ask card and resolves it', async () => {
    const props = await renderPanel()
    const ev = rightClick(cardByRef('A94'))
    expect(ev.defaultPrevented).toBe(true)
    expect(menuLabels()).toEqual(['Pin', 'Mark as resolved'])

    await act(async () => {
      menuButton('Mark as resolved').click()
    })
    expect(httpMock).toHaveBeenCalledWith('POST', '/api/plugins/conduit_push/workstreams/A94/resolve?profile=infra', {})
    expect(props.onReload).toHaveBeenCalledTimes(1)
    expect(host.querySelector('[role="menu"]')).toBeNull()
  })

  it('offers manage, run actions, Open chat, and Copy Branch for a running workstream', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
    const props = await renderPanel()
    rightClick(cardByRef('W37'))
    expect(menuLabels()).toEqual(['Pin', 'Keep Infra out of this', 'Stop', 'Open W37’s chat', 'Copy Branch'])

    await act(async () => {
      menuButton('Stop').click()
    })
    expect(httpMock).toHaveBeenCalledWith('POST', '/api/plugins/conduit_push/workstreams/W37/stop?profile=infra', {})
    expect(props.onReload).toHaveBeenCalledTimes(1)

    rightClick(cardByRef('W37'))
    act(() => {
      menuButton('Open W37’s chat').click()
    })
    expect(props.onOpenChat).toHaveBeenCalledTimes(1)
    expect((props.onOpenChat.mock.calls[0][0] as WorkItem).ref).toBe('W37')

    rightClick(cardByRef('W37'))
    act(() => {
      menuButton('Copy Branch').click()
    })
    expect(writeText).toHaveBeenCalledWith('work/w37')
  })

  it('replaces an open menu when right-clicking another card and skips cards with no actions', async () => {
    await renderPanel()
    rightClick(cardByRef('W37'))
    expect(menuLabels()).toContain('Stop')

    rightClick(cardByRef('A94'))
    expect(host.querySelectorAll('[role="menu"]')).toHaveLength(1)
    expect(menuLabels()).toEqual(['Pin', 'Mark as resolved'])

    const noMenu = rightClick(cardByRef('A95'))
    expect(noMenu.defaultPrevented).toBe(false)
    expect(host.querySelector('[role="menu"]')).toBeNull()
  })

  it('works in the Resolved list to Reopen a task', async () => {
    httpMock.mockImplementation(async (method: string, path: string) => {
      if (method === 'GET' && path.includes('resolved=1')) return resolvedPayload
      return { ok: true }
    })
    const props = await renderPanel()
    const resolvedBtn = [...host.querySelectorAll('button')].find(b => b.textContent?.includes('Resolved'))!
    await act(async () => {
      resolvedBtn.click()
    })

    rightClick(cardByRef('W38'))
    expect(menuLabels()).toEqual(['Reopen', 'Open W38’s chat'])

    await act(async () => {
      menuButton('Reopen').click()
    })
    expect(httpMock).toHaveBeenCalledWith('POST', '/api/plugins/conduit_push/workstreams/W38/reopen?profile=infra', {})
    expect(props.onReload).toHaveBeenCalledTimes(1)
  })

  it('shows refusal errors on the card when a menu action fails', async () => {
    httpMock.mockRejectedValueOnce(new Error('Already resolved'))
    await renderPanel()
    rightClick(cardByRef('A94'))
    await act(async () => {
      menuButton('Mark as resolved').click()
    })
    expect(cardByRef('A94').querySelector('.error-text')?.textContent).toBe('Already resolved')
  })

  it('does not hijack right-click inside the reply input or on selected text in the card, but still opens when selection is elsewhere', async () => {
    await renderPanel()
    const detailsBtn = cardByRef('W37').querySelector<HTMLButtonElement>('.work-card-more')!
    act(() => detailsBtn.click())
    const input = cardByRef('W37').querySelector<HTMLInputElement>('.work-reply input')!
    const ev = rightClick(input)
    expect(ev.defaultPrevented).toBe(false)
    expect(host.querySelector('[role="menu"]')).toBeNull()

    const cardA94 = cardByRef('A94')
    const outside = document.createElement('p')
    outside.textContent = 'Chat transcript'
    document.body.append(outside)
    const origGetSelection = window.getSelection
    try {
      window.getSelection = (() => ({ toString: () => 'selected', anchorNode: cardA94.firstChild, focusNode: cardA94.firstChild })) as typeof window.getSelection
      const onCardSel = rightClick(cardA94)
      expect(onCardSel.defaultPrevented).toBe(false)
      expect(host.querySelector('[role="menu"]')).toBeNull()

      window.getSelection = (() => ({ toString: () => 'selected', anchorNode: outside.firstChild, focusNode: outside.firstChild })) as typeof window.getSelection
      const onOutsideSel = rightClick(cardA94)
      expect(onOutsideSel.defaultPrevented).toBe(true)
      expect(menuLabels()).toEqual(['Pin', 'Mark as resolved'])
    } finally {
      window.getSelection = origGetSelection
      outside.remove()
    }
  })

  it('supports Shift+F10, arrow navigation, Escape focus return, and closes on scroll or click', async () => {
    await renderPanel()
    const headBtn = cardByRef('A94').querySelector<HTMLButtonElement>('.work-card-head')!
    headBtn.focus()
    act(() => {
      headBtn.dispatchEvent(new KeyboardEvent('keydown', { key: 'F10', shiftKey: true, bubbles: true, cancelable: true }))
    })
    expect(menuLabels()).toEqual(['Pin', 'Mark as resolved'])
    expect(document.activeElement?.textContent).toBe('Pin')

    act(() => {
      document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true }))
    })
    expect(document.activeElement?.textContent).toBe('Mark as resolved')

    act(() => {
      document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    })
    expect(host.querySelector('[role="menu"]')).toBeNull()
    expect(document.activeElement).toBe(headBtn)

    rightClick(cardByRef('A94'))
    expect(host.querySelector('[role="menu"]')).not.toBeNull()
    act(() => {
      host.querySelector('.work-body')!.dispatchEvent(new Event('scroll'))
    })
    expect(host.querySelector('[role="menu"]')).toBeNull()
  })

  it('drops a refusal once a refresh changes its card, and keeps it while the card is the same', async () => {
    httpMock.mockRejectedValueOnce(new Error('Already resolved'))
    await renderPanel()
    rightClick(cardByRef('A94'))
    await act(async () => {
      menuButton('Mark as resolved').click()
    })
    expect(cardByRef('A94').querySelector('[role="alert"]')?.textContent).toBe('Already resolved')
    await renderPanel({ snapshot: { ...snapshot, items: [...snapshot.items] } })
    expect(cardByRef('A94').querySelector('[role="alert"]')?.textContent).toBe('Already resolved')
    await renderPanel({ snapshot: { ...snapshot, items: snapshot.items.map(i => (i.ref === 'A94' ? { ...i, updatedAt: i.updatedAt + 1000 } : i)) } })
    expect(cardByRef('A94').querySelector('[role="alert"]')).toBeNull()
  })

  it('leaves Shift+F10 to the native menu while text in the card is selected', async () => {
    await renderPanel()
    const card = cardByRef('A94')
    const head = card.querySelector<HTMLButtonElement>('.work-card-head')!
    const origGetSelection = window.getSelection
    try {
      window.getSelection = (() => ({ toString: () => 'selected', anchorNode: card.firstChild, focusNode: card.firstChild })) as typeof window.getSelection
      const key = new KeyboardEvent('keydown', { key: 'F10', shiftKey: true, bubbles: true, cancelable: true })
      act(() => {
        head.dispatchEvent(key)
      })
      expect(key.defaultPrevented).toBe(false)
      expect(host.querySelector('[role="menu"]')).toBeNull()
    } finally {
      window.getSelection = origGetSelection
    }
  })

  it('ArrowUp with nothing in the menu focused goes to its last entry', async () => {
    await renderPanel()
    rightClick(cardByRef('W37'))
    const menu = host.querySelector<HTMLElement>('[role="menu"]')!
    ;(document.activeElement as HTMLElement | null)?.blur()
    act(() => {
      menu.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true, cancelable: true }))
    })
    expect(document.activeElement?.textContent).toBe('Copy Branch')
  })

  it('keeps a clipboard failure through a refresh that changes the card', async () => {
    const write = vi.fn().mockImplementation(() => { throw new Error('Clipboard unavailable') })
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: write }, configurable: true })
    await renderPanel()
    rightClick(cardByRef('W37'))
    await act(async () => { menuButton('Copy Branch').click() })
    await renderPanel({ snapshot: { ...snapshot, items: snapshot.items.map(i => (i.ref === 'W37' ? { ...i, updatedAt: i.updatedAt + 1000 } : i)) } })
    expect(cardByRef('W37').querySelector('[role="alert"]')?.textContent).toContain('Clipboard unavailable')
  })
})

describe('WorkPanel Mark as resolved', () => {
  const stale = parseWork({
    policy: 'on',
    counts: { needs_you: 1 },
    work: [
      { ref: 'W40', kind: 'workstream', status: 'needs_you', title: 'Old question', session_id: 's40', actions: ['send', 'stop'], manage: ['pin', 'resolve', 'leave_alone'], updated_at: 50 },
      { ref: 'W41', kind: 'workstream', status: 'done', title: 'Finished', session_id: 's41', actions: ['send'], manage: ['pin', 'resolve', 'leave_alone'], updated_at: 40 },
      { ref: 'W42', kind: 'workstream', status: 'running', title: 'Going', session_id: 's42', actions: ['send', 'stop'], manage: ['pin', 'leave_alone'], updated_at: 30 }
    ]
  })
  const file = (ref: string) => cardByRef(ref).querySelector<HTMLButtonElement>('.work-file')

  it('is one button on a card that allows it, opened or not, and never on work still going', async () => {
    await renderPanel({ snapshot: stale })
    // W40 needs the user, so it starts opened; W41 is folded.
    expect(cardByRef('W41').querySelector('.work-details')).toBeNull()
    for (const ref of ['W40', 'W41']) {
      const labels = [...cardByRef(ref).querySelectorAll('button')].filter(b => b.textContent === 'Mark as resolved')
      expect(labels).toEqual([file(ref)])
    }
    expect(file('W42')).toBeNull()
    act(() => cardByRef('W41').querySelector<HTMLButtonElement>('.work-card-more')!.click())
    expect([...cardByRef('W41').querySelectorAll('button')].filter(b => b.textContent === 'Mark as resolved')).toHaveLength(1)
  })

  it('files a stale Needs you with one request, opens nothing, and has Needs you read again', async () => {
    const onAnswered = vi.fn()
    const props = await renderPanel({ snapshot: stale, onAnswered })
    await act(async () => file('W40')!.click())
    expect(httpMock.mock.calls).toEqual([['POST', '/api/plugins/conduit_push/workstreams/W40/resolve?profile=infra', {}]])
    expect(props.onReload).toHaveBeenCalledTimes(1)
    expect(onAnswered).toHaveBeenCalledTimes(1)
    expect(props.onOpenChat).not.toHaveBeenCalled()
  })

  it('sends once however often it is clicked, and says why when the host refuses', async () => {
    let fail: (e: Error) => void = () => undefined
    httpMock.mockImplementationOnce(() => new Promise((_, reject) => (fail = reject)))
    const onAnswered = vi.fn()
    await renderPanel({ snapshot: stale, onAnswered })
    act(() => {
      file('W40')!.click()
      file('W40')!.click()
    })
    expect(httpMock).toHaveBeenCalledTimes(1)
    // Held, not disabled: the pressed button keeps the keyboard, which a refusal needs.
    expect(file('W40')!.getAttribute('aria-disabled')).toBe('true')
    expect(file('W40')!.disabled).toBe(false)
    await act(async () => fail(new Error('W40 is waiting for your answer right now.')))
    expect(cardByRef('W40').querySelector('[role="alert"]')?.textContent).toBe('W40 is waiting for your answer right now.')
    expect(file('W40')!.getAttribute('aria-disabled')).toBeNull()
    expect(onAnswered).not.toHaveBeenCalled()
  })

  it('is Reopen on the Resolved list', async () => {
    httpMock.mockImplementation(async (method: string) => (method === 'GET' ? resolvedPayload : { ok: true }))
    const onAnswered = vi.fn()
    await renderPanel({ onAnswered })
    await act(async () => [...host.querySelectorAll('button')].find(b => b.textContent?.includes('Resolved'))!.click())
    expect(file('W38')!.textContent).toBe('Reopen')
    await act(async () => file('W38')!.click())
    expect(httpMock).toHaveBeenCalledWith('POST', '/api/plugins/conduit_push/workstreams/W38/reopen?profile=infra', {})
    expect(onAnswered).toHaveBeenCalledTimes(1)
  })
})

describe('WorkPanel activity preview', () => {
  const long = 'pnpm exec vitest run ' + 'test/a-very-long-path-segment/'.repeat(12) + 'spec.test.ts'

  it('keeps a long activity to one titled line on the card and shows it whole in Details', async () => {
    const row = snapshot.items.find(i => i.ref === 'W37')!
    await renderPanel({ snapshot: { ...snapshot, items: [{ ...row, step: long }] } })
    const card = cardByRef('W37')
    const preview = card.querySelector<HTMLElement>('.work-card-activity')!
    expect(preview.textContent).toBe(long)
    expect(preview.title).toBe(long)
    expect(card.querySelector('.work-activity-full')).toBeNull()
    act(() => card.querySelector<HTMLButtonElement>('.work-card-more')!.click())
    expect(card.querySelector('.work-activity-full')?.textContent).toBe(long)
  })

  it("doesn't repeat the activity in Details when it is the checklist's step", async () => {
    const row = snapshot.items.find(i => i.ref === 'W37')!
    await renderPanel({ snapshot: { ...snapshot, items: [{ ...row, checklist: [{ text: long, state: 'doing' as const }] }] } })
    const card = cardByRef('W37')
    act(() => card.querySelector<HTMLButtonElement>('.work-card-more')!.click())
    expect(card.querySelector('.work-activity-full')).toBeNull()
    expect(card.querySelector('.work-checklist')?.textContent).toContain(long)
  })
})

describe('WorkPanel behind a workstream open in its place (hermes-conduit#3771)', () => {
  it('stays the same panel, out of sight, in the Resolved view it was left in', async () => {
    httpMock.mockImplementation(async (method: string, path: string) => {
      if (method === 'GET' && path.includes('resolved=1')) return resolvedPayload
      return { ok: true }
    })
    await renderPanel()
    const resolvedBtn = [...host.querySelectorAll('button')].find(b => b.textContent?.includes('Resolved'))!
    await act(async () => {
      resolvedBtn.click()
    })
    const before = host.querySelector('.work-panel')
    expect(cardByRef('W38')).toBeTruthy()

    await renderPanel({ hidden: true })
    const panel = host.querySelector<HTMLElement>('.work-panel')!
    expect(panel).toBe(before)
    expect(panel.style.display).toBe('none')
    expect(panel.getAttribute('aria-hidden')).toBe('true')

    await renderPanel({ hidden: false })
    expect(host.querySelector('.work-panel')).toBe(before)
    expect(host.querySelector<HTMLElement>('.work-panel')!.style.display).toBe('')
    expect(cardByRef('W38')).toBeTruthy()
  })
})

describe('WorkPanel empty state with background processes (hermes-conduit-desktop#1553)', () => {
  const empty = (background: number, policy = 'on') =>
    parseWork({
      policy,
      counts: { working: 0, needs_you: 0, ready: 0, background },
      resolved_count: 0,
      workstream_sessions: [],
      work: []
    })
  const bodyText = () => host.querySelector('.work-body')?.textContent ?? ''

  it('shows the Background chip and not "No work yet" while processes run with no workstream', async () => {
    await renderPanel({ snapshot: empty(2) })
    const chip = host.querySelector<HTMLElement>('.work-chip.tone-background')!
    expect(chip.textContent).toContain('Background')
    expect(chip.textContent).toContain('2')
    expect(bodyText()).not.toContain('No work yet')
  })

  it('shows "No work yet" when nothing runs', async () => {
    await renderPanel({ snapshot: empty(0) })
    expect(bodyText()).toContain('No work yet')
    expect(host.querySelector('.work-chip.tone-background')).toBeNull()
  })

  it('keeps the policy-off line when nothing runs', async () => {
    await renderPanel({ snapshot: empty(0, 'off') })
    expect(bodyText()).toContain('Infra does everything in its Agent Chat itself. Work that’s already running carries on.')
    expect(host.querySelector('.work-chip.tone-background')).toBeNull()
  })

  it('leaves the policy-off line out while background processes run', async () => {
    await renderPanel({ snapshot: empty(1, 'off') })
    expect(bodyText()).not.toContain('does everything in its Bot Chat itself')
    expect(bodyText()).not.toContain('No work yet')
    expect(host.querySelector('.work-chip.tone-background')?.textContent).toContain('1')
  })

  it('says a reply was sent, for a moment, and nothing when it was refused', async () => {
    vi.useFakeTimers()
    try {
      await renderPanel()
      const card = () => cardByRef('W37')
      act(() => card().querySelector<HTMLButtonElement>('.work-card-more')!.click())
      const reply = async () => {
        const field = card().querySelector<HTMLInputElement>('.work-reply input')!
        act(() => {
          Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, 'Go on')
          field.dispatchEvent(new Event('input', { bubbles: true }))
        })
        await act(async () => void field.form!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })))
        return field
      }
      const field = await reply()
      expect(field.value).toBe('')
      expect(field.placeholder).toBe('Sent')
      expect(card().querySelector('[role="status"]')!.textContent).toBe('Sent')
      act(() => vi.advanceTimersByTime(3000))
      expect(field.placeholder).toContain('W37')
      httpMock.mockRejectedValueOnce(new Error('no'))
      expect((await reply()).value).toBe('Go on')
      expect(card().querySelector('[role="status"]')!.textContent).toBe('')
      expect(card().querySelector('[role="alert"]')).not.toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps a card the user opened open as it moves to another section', async () => {
    await renderPanel()
    act(() => cardByRef('W37').querySelector<HTMLButtonElement>('.work-card-more')!.click())
    await renderPanel({ snapshot: { ...snapshot, items: snapshot.items.map(i => (i.ref === 'W37' ? { ...i, status: 'done' } : i)) } })
    expect(cardByRef('W37').closest('section')!.querySelector('h3')!.textContent).toBe('Recent')
    expect(cardByRef('W37').querySelector('.work-details')).not.toBeNull()
  })
})

describe('WorkPanel with a screen reader', () => {
  const waiting = (ref: string, title: string) => ({
    ref,
    kind: 'workstream',
    status: 'needs_you',
    title,
    session_id: `s-${ref}`,
    approval: { request_id: `r-${ref}`, description: 'Push the branch', command: 'git push', approvable: true },
    actions: [],
    manage: [],
    updated_at: 1
  })
  const named = () => [...host.querySelectorAll('.work-approval button')].map(b => b.getAttribute('aria-label'))

  it('names whose Approve and Deny each is, starting with the word on it', async () => {
    await renderPanel({ snapshot: parseWork({ policy: 'on', work: [waiting('W1', 'Flights'), waiting('W2', 'Hotels')] }) })
    expect(named().sort()).toEqual(['Approve, W1 Flights', 'Approve, W2 Hotels', 'Deny, W1 Flights', 'Deny, W2 Hotels'])
  })

  it('answering a question moves the keyboard on to what is left, and a refused one stays put and says so', async () => {
    const question = (id: string, text: string) => ({ id, kind: 'proposal', status: 'open', refs: ['W1'], title: '', text, at: 1, chat: '', actions: ['answer', 'dismiss'], choices: ['Yes', 'No'] })
    const both = parseWork({ policy: 'on', work: [], coordination: { items: [question('P1', 'First?'), question('P2', 'Second?')] } })
    expect(both.questions).toHaveLength(2)
    const props = await renderPanel({ snapshot: both })
    const yes = () => [...host.querySelectorAll<HTMLButtonElement>('.work-question button')].filter(b => b.textContent === 'Yes')
    httpMock.mockRejectedValueOnce(new Error('Already answered.'))
    const first = yes()[0]!
    first.focus()
    await act(async () => first.click())
    expect(first.disabled).toBe(false)
    expect(document.activeElement).toBe(first)
    expect(host.querySelector('.work-question [role="alert"]')).not.toBeNull()
    await act(async () => first.click())
    act(() => root.render(createElement(WorkPanelOf as never, { ...props, snapshot: { ...both, questions: both.questions.slice(1) } } as never)))
    await act(() => new Promise(done => setTimeout(done, 5)))
    expect(document.activeElement).toBe(yes()[0])
    expect(host.querySelector('.work-question')!.textContent).toContain('Second?')
  })
})

it('keeps a saved report one click away when its Bot Chat update was not confirmed', async () => {
  const row = { ref: 'W1', kind: 'workstream', session_id: 'worker', status: 'waiting', assignment_state: 'blocked', actions: ['send'] }
  const show = (extra = {}) => renderPanel({ snapshot: parseWork({ policy: 'on', work: [{ ...row, ...extra }] }) })
  const label = () => cardByRef('W1').querySelector('.status-chip-text')?.textContent
  await show()
  expect(label()).toBe('Agent will check')
  const { onOpenChat } = await show({ report_delivery_unconfirmed: true })
  expect(label()).toBe('Delivery unconfirmed')
  const open = cardByRef('W1').querySelector<HTMLButtonElement>('.work-card-head')!
  expect(open.textContent).toContain('Report saved. Open this chat to review it.')
  act(() => open.click())
  expect(onOpenChat).toHaveBeenCalledWith(expect.objectContaining({ sessionId: 'worker', actions: ['send'] }))
  expect(httpMock).not.toHaveBeenCalled()
  await show({ report_delivery_unconfirmed: 'false' })
  expect(label()).toBe('Agent will check')
  await show({ report_delivery_unconfirmed: true, status: 'done' })
  expect(label()).toBe('Done')
  expect(cardByRef('W1').textContent).not.toContain('Report saved.')
})

describe('a report whose notice the Bot Chat refused', () => {
  const row = { ref: 'W1', kind: 'workstream', title: 'Flights', session_id: 'worker', status: 'waiting', assignment_state: 'blocked', report_delivery_unconfirmed: true }
  const denied = { ...row, actions: ['send', 'retry_notification'], notification: { state: 'refused', id: 'n1' } }
  const read = (...work: object[]) => parseWork({ policy: 'on', work })
  const show = (props: object, work: object) =>
    act(async () => root.render(createElement(WorkPanelOf as never, { ...props, snapshot: read(work) } as never)))
  const button = () => [...cardByRef('W1').querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent === 'Retry notification')

  it('sends only the notice it showed, once, and keeps the keyboard on the card', async () => {
    const props = await renderPanel({ snapshot: read(denied) })
    expect(cardByRef('W1').textContent).toContain('The work won’t run again.')
    let answer!: (value: unknown) => void
    httpMock.mockReturnValueOnce(new Promise(done => (answer = done)))
    button()!.focus()
    await act(async () => button()!.click())
    await act(async () => button()!.click())
    expect(httpMock.mock.calls).toEqual([['POST', expect.stringContaining('/workstreams/W1/retry_notification'), { notification_id: 'n1' }]])
    await act(async () => answer({ ok: true }))
    expect(props.onReload).toHaveBeenCalled()
    // Sent, with the list not read again yet: another press sends nothing.
    await act(async () => button()!.click())
    expect(httpMock).toHaveBeenCalledTimes(1)
    await show(props, { ...row, report_delivery_unconfirmed: false, actions: ['send'] })
    expect(button()).toBeUndefined()
    expect(document.activeElement).toBe(cardByRef('W1').querySelector('.work-card-head'))
  })

  it('keeps the keyboard and the reason when a refusal leaves nothing to send', async () => {
    const props = await renderPanel({ snapshot: read(denied) })
    httpMock.mockRejectedValueOnce(new Error('Not confirmed.'))
    button()!.focus()
    await act(async () => button()!.click())
    expect(document.activeElement).toBe(button())
    await show(props, { ...row, actions: ['send'] })
    expect(button()).toBeUndefined()
    expect(document.activeElement).toBe(cardByRef('W1').querySelector('.work-card-head'))
    expect(cardByRef('W1').querySelector('[role="alert"]')!.textContent).toContain('Not confirmed.')
  })

  it('leaves the keyboard alone when it was elsewhere', async () => {
    const props = await renderPanel({ snapshot: read(denied) })
    const more = cardByRef('W1').querySelector<HTMLButtonElement>('.work-card-more')!
    more.focus()
    await show(props, { ...row, actions: ['send'] })
    expect(document.activeElement).toBe(more)
  })

  it('reads the next notice after a refusal, says why, and names that one next', async () => {
    const props = await renderPanel({ snapshot: read(denied) })
    httpMock.mockRejectedValueOnce(new Error('Nothing was sent.'))
    await act(async () => button()!.click())
    expect(cardByRef('W1').querySelector('[role="alert"]')!.textContent).toContain('Nothing was sent.')
    expect(props.onReload).toHaveBeenCalledTimes(1)
    await show(props, { ...denied, notification: { state: 'refused', id: 'n2' } })
    await act(async () => button()!.click())
    expect(httpMock.mock.calls[1]![2]).toEqual({ notification_id: 'n2' })
  })

  it.each([
    ['an older plugin', { ...row, actions: ['send'] }],
    ['a notice with no id', { ...denied, notification: { state: 'refused' } }],
    ['a notice the plugin no longer offers', { ...denied, actions: ['send'] }],
    ['work put away', { ...denied, closed: true }]
  ])('offers nothing for %s', async (_, work) => {
    await renderPanel({ snapshot: read(work) })
    expect(button()).toBeUndefined()
  })

  it('stays out of the right-click menu, which has no notice to name', () => {
    const item = read(denied).items[0]!
    expect(item.actions).toEqual(['send'])
    expect(workMenuItems(item, 'Test').some(entry => entry.kind === 'action')).toBe(false)
  })
})
