// @vitest-environment happy-dom
import { act, createElement, type ComponentType } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseWork } from '../src/renderer/src/state/work'
import { settle } from './hookHarness'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

// The pane's chat, stood in for: a chat with no rows, idle or mid-turn, its queue as each test sets it.
const chatState = vi.hoisted(() => ({
  running: false,
  queue: [] as unknown[],
  send: null as null | ((...args: unknown[]) => Promise<unknown>),
  sendQueuedNow: null as null | ((...args: unknown[]) => Promise<void>),
  context: { used: 12, max: 100, percent: 12 } as unknown,
  speed: undefined as undefined | { rate: number; stale: boolean },
  planAlert: null as null | { tone: 'low' | 'out'; text: string },
  bots: null as null | { name: string; title?: string }[],
  command: null as null | ((...args: unknown[]) => Promise<unknown>),
  editQueued: null as null | ((...args: unknown[]) => Promise<void>),
  replies: [] as string[],
  predictedFor: [] as (string | undefined)[],
  workItems: [] as unknown[],
  workLive: [] as boolean[],
  workEnabled: [] as boolean[],
  // The last props the shared screen gave the transcript (beside's own or the main column's).
  transcript: { current: null as null | Record<string, unknown> },
  requests: [] as unknown[],
  waitingRows: [] as unknown[]
}))
const folderChip = vi.hoisted(() => ({ onPick: vi.fn(), options: null as null | Record<string, unknown> }))
const loadOlderMock = vi.hoisted(() => vi.fn())
vi.mock('../src/renderer/src/state/usePredictions', () => ({
  usePredictions: (_store: unknown, sessionId: string | undefined) => {
    chatState.predictedFor.push(sessionId)
    return { replies: chatState.replies }
  },
  useFollowUps: () => new Set<string>()
}))
vi.mock('../src/renderer/src/state/useBots', () => ({ useBots: () => ({ bots: chatState.bots, hidden: [] }) }))
vi.mock('../src/renderer/src/components/BotsHome', () => ({ useReplyFace: () => null }))
const chatCheck = vi.hoisted(() => ({ current: null as null | import('../src/renderer/src/state/chatCheck').ChatCheck, again: vi.fn() }))
vi.mock('../src/renderer/src/state/useChat', async () => {
  const { ChatCheck } = await import('../src/renderer/src/state/chatCheck')
  chatCheck.current = new ChatCheck()
  return {
  useChat: () => ({
    check: chatCheck.current,
    checkAgain: chatCheck.again,
    transcriptStore: {},
    chat: { title: 'Fix the login', storedId: 's1', liveId: 'r1', model: 'gpt-5.5', context: chatState.context },
    loading: false,
    chatOpening: false,
    error: null,
    chatGone: false,
    send: chatState.send,
    stop: () => undefined,
    command: (...args: unknown[]) => chatState.command!(...args),
    notice: () => undefined,
    takeover: null,
    takeOver: async () => false,
    respondConnection: async () => undefined,
    reissueConnection: async () => undefined,
    wakeConnection: async () => undefined,
    queue: chatState.queue,
    cancelQueued: () => undefined,
    editQueued: (...args: unknown[]) => chatState.editQueued!(...args),
    sendQueuedNow: chatState.sendQueuedNow,
    steerQueued: async () => undefined,
    interruptQueued: async () => undefined,
    discardLost: () => undefined,
    resendLost: async () => null,
    applyLiveWork: () => undefined,
    loadOlder: loadOlderMock,
    loadingOlder: false,
    olderRows: true,
    seekRow: () => undefined,
    react: undefined,
    liveSession: null,
    noteCorrection: () => undefined,
    removeNote: () => undefined,
    compressing: false,
    setModel: vi.fn(),
    setReasoning: vi.fn(),
    setSpeed: vi.fn(),
    setYolo: vi.fn(),
    setApprovalMode: vi.fn(),
    setFolder: vi.fn()
  }),
  sessionCreate: vi.fn()
  }
})
vi.mock('../src/renderer/src/components/ModelPicker', async () => {
  const { createElement } = await import('react')
  return {
    ModelPicker: (props: { chat?: { storedId?: string } }) => createElement('div', { 'data-testid': 'model-picker', 'data-chat': props.chat?.storedId })
  }
})
vi.mock('../src/renderer/src/components/ContextPanel', async () => {
  const { createElement } = await import('react')
  return {
    ContextPanel: (props: { chat?: { storedId?: string } }) => createElement('div', { 'data-testid': 'context-panel', 'data-chat': props.chat?.storedId })
  }
})
vi.mock('../src/renderer/src/components/ChatFolder', async () => {
  const { createElement } = await import('react')
  return {
    useChatFolder: (options: Record<string, unknown>) => {
      folderChip.options = options
      return {
        chip: { label: 'hermes-conduit', open: false, onPick: folderChip.onPick },
        menus: createElement('div', { 'data-testid': 'folder-menus' })
      }
    }
  }
})
vi.mock('../src/renderer/src/state/transcriptStore', () => ({
  useTranscriptValue: (_store: unknown, pick: (state: Record<string, unknown>) => unknown) =>
    pick({ items: [], plan: null, status: undefined, running: chatState.running })
}))
vi.mock('../src/renderer/src/state/useReplySpeeds', () => ({ useReplySpeeds: () => ({ rows: {}, composer: chatState.speed }) }))
vi.mock('../src/renderer/src/state/useCommands', () => ({ useCommands: () => [] }))
vi.mock('../src/renderer/src/state/planLimits', () => ({ RING_FRESH_MS: 0, usePlanLimits: () => ({ inUse: null, others: [], alert: chatState.planAlert }) }))
vi.mock('../src/renderer/src/state/useLiveWork', () => ({ useLiveWork: () => null }))
vi.mock('../src/renderer/src/components/LiveWorkDock', () => ({ LiveWorkDock: () => null }))
vi.mock('../src/renderer/src/components/Transcript', async () => {
  const { createElement } = await import('react')
  return {
    LiveTranscript: (props: Record<string, unknown>) => {
      chatState.transcript.current = props
      return createElement('div', { 'data-testid': 'transcript' })
    },
    Transcript: () => null,
    prefillRequest: (text: string) => ({ id: 1, draft: text }),
    quoteRequest: (value: unknown) => value,
    revealMessage: () => undefined
  }
})
vi.mock('../src/renderer/src/state/useRequests', () => ({ useRequests: () => chatState.requests }))
vi.mock('../src/renderer/src/state/useNeedsYou', () => ({
  useRequests: () => chatState.requests,
  useWaiting: () => ({ rows: chatState.waitingRows, refresh: () => undefined })
}))
vi.mock('../src/renderer/src/state/useAgents', () => ({
  useAgents: () => ({ agents: [], processes: [], steer: async () => undefined, stop: async () => undefined, tail: () => null, kill: async () => undefined })
}))
vi.mock('../src/renderer/src/state/useChatTasks', () => ({ useChatTasks: () => ({ tasks: [], refresh: async () => undefined }) }))
vi.mock('../src/renderer/src/state/useWork', () => ({
  useWork: (_profile: unknown, _connected: unknown, live: boolean, enabled = true) => {
    chatState.workLive.push(live)
    chatState.workEnabled.push(enabled)
    return {
      snapshot: chatState.workItems.length ? { items: chatState.workItems, sessionIds: [], working: 1, needsYou: 0, ready: 0, background: 0, resolvedCount: 0, questions: [], policy: 'on' } : null,
      resolved: null,
      error: null,
      reload: async () => null,
      readResolved: () => undefined
    }
  }
}))
vi.mock('../src/renderer/src/state/linkOpener', () => ({ useLinkOpener: () => ({ open: async () => true }) }))
vi.mock('../src/renderer/src/components/ChatCall', () => ({
  useChatCall: () => ({ calling: false, end: () => undefined, start: () => undefined, resume: () => undefined, header: undefined, view: () => null, afterCall: false })
}))
vi.mock('../src/renderer/src/state/useDashboardProfiles', () => ({ useDashboardProfiles: () => undefined }))
vi.mock('../src/renderer/src/state/chatOnScreen', () => ({ useChatOnScreen: () => undefined }))
vi.mock('../src/renderer/src/state/pluginHostState', () => ({ useHostChatState: () => undefined }))
vi.mock('../src/renderer/src/state/botsUnread', () => ({ useSeesBotChat: () => undefined }))
vi.mock('../src/renderer/src/state/display', () => ({ useChatDisplay: () => ({}) }))
vi.mock('../src/renderer/src/state/useWindowChatMenu', () => ({ useWindowChatMenu: () => undefined }))
vi.mock('../src/renderer/src/state/chatCategories', () => ({ useChatCategories: () => ({ categories: [] }), chatCategoryNames: () => [] }))
vi.mock('../src/renderer/src/state/cardActions', async () => {
  const real = (await vi.importActual('../src/renderer/src/state/cardActions')) as Record<string, unknown>
  return { ...real, useCardTapCapabilities: () => ({}), useCardChat: () => null }
})
vi.mock('../src/renderer/src/components/WorkPanel', () => ({ AskedQuestionBar: () => null, WorkPanel: () => null }))
vi.mock('../src/renderer/src/components/LivePages', async () => {
  const real = (await vi.importActual('../src/renderer/src/components/LivePages')) as Record<string, unknown>
  return { ...real }
})
vi.mock('../src/renderer/src/state/browserButton', () => ({ browserHeaderButton: () => undefined, useBrowserOpens: () => ({}) }))
vi.mock('../src/renderer/src/state/sharedBrowser', async () => {
  const real = (await vi.importActual('../src/renderer/src/state/sharedBrowser')) as Record<string, unknown>
  return { ...real, useChatBrowser: () => ({ viewing: undefined }) }
})

beforeEach(() => {
  localStorage.clear()
  ;(window as unknown as { conduit: unknown }).conduit = {
    platform: 'win32',
    onEvent: () => () => undefined,
    onScreenWindows: () => () => undefined,
    screenWindows: async () => [],
    onMenu: () => () => undefined,
    onDockedShown: () => () => undefined,
    pageWatched: async () => true,
    chatWindowOnTop: async () => false,
    setChatWindowOnTop: async () => false,
    chatWindows: async () => [],
    dockedToPane: () => undefined,
    onChatWindows: () => () => undefined,
    openScreenWindow: () => undefined,
    browser: { onState: () => () => undefined, state: async () => null, away: async () => [], onAway: () => () => undefined }
  }
  chatState.running = false
  chatState.queue = []
  chatState.send = vi.fn(async () => null)
  chatState.sendQueuedNow = vi.fn(async () => undefined)
  chatState.bots = null
  chatState.command = vi.fn(async () => ({ kind: 'unsent' }))
  chatState.editQueued = vi.fn(async () => undefined)
  chatState.replies = []
  chatState.predictedFor = []
  chatState.workItems = []
  chatState.workLive = []
  chatState.workEnabled = []
  chatState.transcript.current = null
  chatState.requests = []
  chatState.waitingRows = []
  loadOlderMock.mockReset()
  folderChip.onPick.mockReset()
  folderChip.options = null
})

afterEach(() => {
  document.body.innerHTML = ''
})

async function draw(props: Record<string, unknown>) {
  // The node test tsconfig has no JSX; resolve the component as the other render tests do.
  const component = '../src/renderer/src/components/ChatScreen.tsx'
  const { BesideChatPane } = (await import(/* @vite-ignore */ component)) as { BesideChatPane: ComponentType<Record<string, unknown>> }
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  await act(async () => {
    root.render(createElement(BesideChatPane, { chat: { id: 's1', profile: 'carl' }, host: 'h', sessionAuthority: false, connected: true, ...props }))
  })
  return { host, root, BesideChatPane }
}

const workstream = (closed: boolean) => ({
  ref: 'W1',
  kind: 'workstream',
  status: closed ? 'done' : 'running',
  title: 'Fix the login',
  goal: 'Fix the login test',
  sessionId: 's1',
  closed,
  resolvedBy: '',
  pinned: false,
  leftAlone: false,
  result: '',
  error: '',
  step: '',
  agents: 0,
  processes: 0,
  branch: '',
  model: '',
  bot: '',
  far: '',
  delivered: true,
  screenAsk: '',
  approval: null,
  actions: [],
  manage: [],
  updatedAt: 0,
  checklist: [
    { text: 'Read the logs', state: 'done' },
    { text: 'Find the cause', state: 'doing' },
    { text: 'Write it up', state: 'todo' }
  ]
})

describe('a workstream’s Tasks line in the pane (desktop issue 1457)', () => {
  it('shows its checklist above the composer, and none once the work is resolved', async () => {
    chatState.workItems = [workstream(false)]
    const { host, root, BesideChatPane } = await draw({ onBack: vi.fn() })
    const line = host.querySelector('.plan-dock')
    expect(line?.textContent).toContain('Tasks')
    expect(line?.textContent).toContain('1 of 3')
    expect(line?.textContent).toContain('Find the cause')
    // The panel reads the work list live while it shows, so the checklist follows (as the phone's).
    expect(chatState.workLive.at(-1)).toBe(true)
    // Its own screen's plan dock sits above its own composer.
    const dock = [...host.querySelectorAll('.plan-dock, .composer-wrap')].map(n => n.className)
    expect(dock.indexOf('plan-dock')).toBeLessThan(dock.findIndex(c => c.startsWith('composer-wrap')))
    chatState.workItems = [workstream(true)]
    await act(async () => {
      root.render(createElement(BesideChatPane, { chat: { id: 's1', profile: 'carl' }, host: 'h', sessionAuthority: false, connected: true, onBack: vi.fn() }))
    })
    expect(host.querySelector('.plan-dock')).toBeNull()
    root.unmount()
  })

  it('follows the linked bot’s own checklist even when the main bot has the same session id', async () => {
    const work = { bot: 'other', snapshot: { items: [workstream(false)] }, resolved: null, readResolved: () => undefined }
    const snapshot = (done: boolean) => parseWork({ work: [{ ref: 'W2', session_id: 's1', checklist: [
      { step: 'Build', state: done ? 'done' : 'doing' }, { step: 'Verify', state: done ? 'doing' : 'todo' }
    ] }] })
    chatState.workItems = snapshot(false).items
    const { root, host, BesideChatPane } = await draw({ work })
    try {
      expect(host.querySelector('.plan-toggle')?.textContent).toContain('Build')
      expect(chatState.workEnabled.at(-1)).toBe(true)
      expect(chatState.workLive.at(-1)).toBe(true)
      await act(async () => (host.querySelector('.plan-toggle') as HTMLButtonElement).click())
      chatState.workItems = snapshot(true).items
      await act(async () => root.render(createElement(BesideChatPane, {
        chat: { id: 's1', profile: 'carl' }, host: 'h', sessionAuthority: false, connected: true, work
      })))
      expect(host.querySelector('.plan-item.now')?.textContent).toContain('Verify')
      expect(host.querySelector('.plan-toggle')?.textContent).toContain('1 of 2')
    } finally {
      act(() => root.unmount())
    }
  })

  it('reads the main window’s work list when given it (one poll, one snapshot), and its own when not', async () => {
    const shared = {
      bot: 'carl',
      snapshot: parseWork({ work: [{ ref: 'W1', session_id: 's1', checklist: [
        { step: 'Read the logs', state: 'done' }, { step: 'Find the cause', state: 'doing' }, { step: 'Write it up', state: 'todo' }
      ] }] }),
      resolved: null,
      error: null,
      reload: async () => null,
      readResolved: () => undefined
    }
    const { host, root } = await draw({ onBack: vi.fn(), work: shared })
    expect(host.querySelector('.plan-dock')?.textContent).toContain('1 of 3')
    // The pane's own read is off: the main window's list (polled by the main window while the pane is open) is the one.
    expect(chatState.workEnabled.at(-1)).toBe(false)
    act(() => root.unmount())
    // No list given: the pane reads and polls its own.
    const own = await draw({ onBack: vi.fn(), chat: { id: 's2', profile: 'carl' } })
    expect(chatState.workEnabled.at(-1)).toBe(true)
    expect(chatState.workLive.at(-1)).toBe(true)
    act(() => own.root.unmount())
  })
})

describe('a workstream in its Bot Chat’s Work panel (issue 3771)', () => {
  it('has Back and Open Chat in place of Swap and Close', async () => {
    const onBack = vi.fn()
    const onOpenChat = vi.fn()
    const { host, root } = await draw({ onBack, onOpenChat, onSwap: vi.fn(), onClose: vi.fn() })
    const names = [...host.querySelectorAll('button')].map(b => b.getAttribute('aria-label'))
    expect(names).toContain('Back')
    expect(names).toContain('Open Chat')
    expect(names).not.toContain('Swap Chats')
    expect(names).not.toContain('Close Chat Beside')
    await act(async () => (host.querySelector('button[aria-label="Back"]') as HTMLButtonElement).click())
    expect(onBack).toHaveBeenCalledOnce()
    await act(async () => (host.querySelector('button[aria-label="Open Chat"]') as HTMLButtonElement).click())
    expect(onOpenChat).toHaveBeenCalledOnce()
    act(() => root.unmount())
  })

  it('keeps Swap and Close as the pane beside a chat', async () => {
    const { host, root } = await draw({ onSwap: vi.fn(), onClose: vi.fn() })
    const names = [...host.querySelectorAll('button')].map(b => b.getAttribute('aria-label'))
    expect(names).toContain('Swap Chats')
    expect(names).toContain('Close Chat Beside')
    expect(names).not.toContain('Back')
    act(() => root.unmount())
  })
})

describe('the pane draws the same chat screen as the main column (Eric, 2026-12-19)', () => {
  it('gives its transcript the main column’s cards, actions, questions and older pages', async () => {
    const request = { id: 'req-1', sessionId: 'r1', method: 'clarify', params: { questions: [{ question: 'Ship it?' }] } }
    chatState.requests = [request]
    const { root } = await draw({ onBack: vi.fn() })
    const props = chatState.transcript.current!
    // Approvals and questions, the questions Hermes stopped waiting for, teammates, follow-ups: as in the column.
    expect(props.requests).toEqual([request])
    expect(props.expired).toBeDefined()
    expect(props.teammates).toBeDefined()
    expect(props.followedUp).toBeDefined()
    // Quote, Retry and Edit and resend, Branch, reactions, notes and pages through the chat's history.
    expect(typeof props.onQuote).toBe('function')
    expect(typeof props.onCommand).toBe('function')
    expect(typeof props.onBranch).toBe('function')
    expect(typeof props.onRemoveNote).toBe('function')
    expect(props.quoteDesk).toBeDefined()
    expect(props.onLoadOlder).toBe(loadOlderMock)
    expect(props.olderRows).toBe(true)
    expect(props.loadingOlder).toBe(false)
    // No 60-row cut: the pane keeps the chat's own state, paging through the transcript as the column does.
    expect(props.state).toBeUndefined()
    act(() => root.unmount())
  })

  it('gives its transcript the reads’ mark', async () => {
    const { root } = await draw({ onBack: vi.fn() })
    expect(chatState.transcript.current!.check).toBe(chatCheck.current)
    act(() => root.unmount())
  })

  it('supplies the contexts the main column gives the transcript', async () => {
    const { root } = await draw({ onBack: vi.fn() })
    // The providers wrap the transcript (the file links, work links, live pages, connection cards and review/card chats).
    expect(chatState.transcript.current).not.toBeNull()
    act(() => root.unmount())
  })
})

async function type(host: HTMLElement, value: string) {
  const field = host.querySelector<HTMLTextAreaElement>('#beside-composer-input')!
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, value)
    field.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await settle()
}

describe('the pane’s composer is the chat’s own (Eric 2026-12-05)', () => {
  it('draws the chat composer, with its own field id beside the main one', async () => {
    const { host, root } = await draw({ onBack: vi.fn(), onOpenChat: vi.fn() })
    expect(host.querySelector('.composer-wrap .composer')).not.toBeNull()
    expect(host.querySelector('#beside-composer-input')).not.toBeNull()
    expect(host.querySelector('#composer-input')).toBeNull()
    expect(host.querySelector('label[for="beside-composer-input"]')).not.toBeNull()
    expect(host.querySelector('.beside-box')).toBeNull()
    act(() => root.unmount())
  })

  it('sends into a running turn, where useChat’s send follows the busy mode', async () => {
    chatState.running = true
    const { host, root } = await draw({ onBack: vi.fn(), onOpenChat: vi.fn() })
    await type(host, 'i want #1334 in this')
    const button = host.querySelector<HTMLButtonElement>('.composer button.send')!
    expect(button.disabled).toBe(false)
    act(() => button.click())
    await settle()
    expect(chatState.send).toHaveBeenCalledOnce()
    expect((chatState.send as ReturnType<typeof vi.fn>).mock.calls[0][0]).toBe('i want #1334 in this')
    act(() => root.unmount())
  })

  it('tags its dashboard’s bots, less its own, and sends the tag’s note as the chat’s column does', async () => {
    chatState.bots = [{ name: 'carl', title: 'Carl' }, { name: 'raiden', title: 'Raiden' }]
    const { host, root } = await draw({ onBack: vi.fn(), onOpenChat: vi.fn() })
    await type(host, 'ask @raiden about it')
    const button = host.querySelector<HTMLButtonElement>('.composer button.send')!
    act(() => button.click())
    await settle()
    const sent = (chatState.send as ReturnType<typeof vi.fn>).mock.calls[0][0] as string
    expect(sent.startsWith('ask @raiden about it\n\n[@mentions')).toBe(true)
    expect(sent).toContain('raiden')
    expect(sent).not.toMatch(/carl/i)
    act(() => root.unmount())
  })

  it('offers its dashboard’s bots in the saved order, less the one it talks to', async () => {
    chatState.bots = [{ name: 'carl', title: 'Carl' }, { name: 'raiden', title: 'Raiden' }, { name: 'furina', title: 'Furina' }]
    localStorage.setItem('conduit.botOrder.h', JSON.stringify(['furina', 'carl', 'raiden']))
    const { host, root } = await draw({ onBack: vi.fn(), onOpenChat: vi.fn() })
    await type(host, '@')
    const tags = [...host.querySelectorAll('.mention-suggestions .slash-name')].map(n => n.textContent)
    expect(tags).toEqual(['@furina', '@raiden'])
    // Reordered in the main column while the pane is open: the pane follows.
    const { saveOrder } = await import('../src/renderer/src/state/botOrder')
    act(() => saveOrder('h', ['raiden', 'furina', 'carl'], 'bots'))
    await type(host, '')
    await type(host, '@')
    expect([...host.querySelectorAll('.mention-suggestions .slash-name')].map(n => n.textContent)).toEqual(['@raiden', '@furina'])
    act(() => root.unmount())
  })

  it('notes the tag in a queued message’s Edit, once', async () => {
    chatState.running = true
    chatState.bots = [{ name: 'carl', title: 'Carl' }, { name: 'raiden', title: 'Raiden' }]
    const row = { admissionId: 'adm-1', inputId: 'i1', text: 'later', status: 'queued', sequence: 1, canSendNow: true, canEdit: true, steering: false }
    chatState.queue = [row]
    const { host, root } = await draw({ onBack: vi.fn(), onOpenChat: vi.fn() })
    const edit = [...host.querySelectorAll<HTMLButtonElement>('.queue-dock button')].find(b => b.textContent === 'Edit')!
    act(() => edit.click())
    const field = host.querySelector<HTMLTextAreaElement>('.queue-row.editing textarea')!
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, 'later, ask @raiden')
      field.dispatchEvent(new Event('input', { bubbles: true }))
    })
    const save = [...host.querySelectorAll<HTMLButtonElement>('.queue-row.editing button')].find(b => b.textContent === 'Save')!
    act(() => save.click())
    await settle()
    const text = (chatState.editQueued as ReturnType<typeof vi.fn>).mock.calls[0][1] as string
    expect(text.startsWith('later, ask @raiden\n\n[@mentions')).toBe(true)
    expect(text.split('[@mentions').length).toBe(2)
    act(() => root.unmount())
  })

  it('puts a command’s words back in the box without the tag’s note', async () => {
    chatState.command = vi.fn(async () => ({ kind: 'prefill', text: 'ask @raiden\n\n[@mentions resolved from the Bot Mode roster — the user is referring to: raiden]' }))
    const { host, root } = await draw({ onBack: vi.fn(), onOpenChat: vi.fn() })
    await type(host, '/retry')
    act(() => host.querySelector<HTMLButtonElement>('.composer button.send')!.click())
    await settle()
    expect(chatState.command).toHaveBeenCalledOnce()
    const field = host.querySelector<HTMLTextAreaElement>('#beside-composer-input')!
    expect(field.value).toBe('ask @raiden')
    act(() => root.unmount())
  })

  it('offers its chat’s suggested replies, and a click sends one to that chat', async () => {
    chatState.replies = ['Ship it', 'Not yet']
    let now = 0
    const clock = vi.spyOn(performance, 'now').mockImplementation(() => now)
    try {
      // A chat of its own: an earlier test's words may still sit in s1's draft.
      const { host, root } = await draw({ onBack: vi.fn(), onOpenChat: vi.fn(), chat: { id: 's2', profile: 'carl' } })
      expect(chatState.predictedFor.at(-1)).toBe('r1')
      const chips = [...host.querySelectorAll<HTMLButtonElement>('.suggestion-tray.open .suggestion')]
      expect(chips.map(c => c.querySelector('.suggestion-text')?.textContent)).toEqual(['Ship it', 'Not yet'])
      now = 10_000
      act(() => chips[0].click())
      await settle()
      expect((chatState.send as ReturnType<typeof vi.fn>).mock.calls[0][0]).toBe('Ship it')
      act(() => root.unmount())
    } finally {
      clock.mockRestore()
    }
  })

  it('asks nothing while it can’t send', async () => {
    chatState.replies = ['Ship it']
    const { host, root } = await draw({ onBack: vi.fn(), onOpenChat: vi.fn(), connected: false })
    expect(chatState.predictedFor.at(-1)).toBeUndefined()
    expect(host.querySelector('.suggestion-tray.open')).toBeNull()
    act(() => root.unmount())
  })

  it('shows a queued message with Send now', async () => {
    chatState.running = true
    const row = { admissionId: 'adm-1', inputId: 'i1', text: 'later', status: 'queued', sequence: 1, canSendNow: true, canEdit: true, steering: false }
    chatState.queue = [row]
    const { host, root } = await draw({ onBack: vi.fn(), onOpenChat: vi.fn() })
    const sendNow = [...host.querySelectorAll<HTMLButtonElement>('.queue-dock button')].find(b => b.textContent === 'Send now')
    expect(sendNow).toBeDefined()
    act(() => sendNow!.click())
    expect(chatState.sendQueuedNow).toHaveBeenCalledWith(expect.objectContaining({ admissionId: 'adm-1' }))
    act(() => root.unmount())
  })
})

describe('the pane’s composer chips', () => {
  it('opens the chat’s Context panel from its ring', async () => {
    const { host, root } = await draw({ onBack: vi.fn(), onOpenChat: vi.fn() })
    const chip = host.querySelector<HTMLButtonElement>('.composer .context-chip')
    expect(chip).not.toBeNull()
    expect(chip?.tagName).toBe('BUTTON')
    expect(chip?.getAttribute('aria-haspopup')).toBe('dialog')
    expect(chip?.textContent).toContain('12%')
    expect(host.querySelector('[data-testid="context-panel"]')).toBeNull()
    act(() => chip!.click())
    const panel = host.querySelector('[data-testid="context-panel"]')
    expect(panel).not.toBeNull()
    // The pane's own chat, never the one that stays in the column.
    expect(panel?.getAttribute('data-chat')).toBe('s1')
    act(() => chip!.click())
    expect(host.querySelector('[data-testid="context-panel"]')).toBeNull()
    act(() => root.unmount())
  })

  it('opens the chat’s Model panel from its model chip, closing the Context panel', async () => {
    const { host, root } = await draw({ onBack: vi.fn(), onOpenChat: vi.fn() })
    const model = host.querySelector<HTMLButtonElement>('.composer .model-chip')
    const context = host.querySelector<HTMLButtonElement>('.composer .context-chip')
    expect(model).not.toBeNull()
    expect(model?.tagName).toBe('BUTTON')
    expect(model?.textContent).toContain('gpt-5.5')
    act(() => context!.click())
    expect(host.querySelector('[data-testid="context-panel"]')).not.toBeNull()
    act(() => model!.click())
    const panel = host.querySelector('[data-testid="model-picker"]')
    expect(panel).not.toBeNull()
    // The pane's own chat, never the one that stays in the column.
    expect(panel?.getAttribute('data-chat')).toBe('s1')
    expect(host.querySelector('[data-testid="context-panel"]')).toBeNull()
    act(() => root.unmount())
  })

  it('opens the chat’s Model panel from /model, as the chip does', async () => {
    chatState.command = vi.fn(async () => ({ kind: 'model', created: null }))
    const { host, root } = await draw({ onBack: vi.fn(), onOpenChat: vi.fn() })
    await type(host, '/model')
    act(() => host.querySelector<HTMLButtonElement>('.composer button.send')!.click())
    await settle()
    expect(host.querySelector('[data-testid="model-picker"]')).not.toBeNull()
    act(() => root.unmount())
  })

  it('keeps the context ring as a disabled button while disconnected, as the column does', async () => {
    const { host, root } = await draw({ onBack: vi.fn(), onOpenChat: vi.fn(), connected: false })
    const chip = host.querySelector<HTMLButtonElement>('.composer .context-chip')
    expect(chip).not.toBeNull()
    expect(chip?.tagName).toBe('BUTTON')
    expect(chip?.disabled).toBe(true)
    act(() => root.unmount())
  })

  it('closes its panels when the pane’s chat changes', async () => {
    const { host, root, BesideChatPane } = await draw({ onBack: vi.fn(), onOpenChat: vi.fn() })
    const pane = (id: string) => createElement(BesideChatPane, { chat: { id, profile: 'carl' }, host: 'h', sessionAuthority: false, connected: true, onBack: vi.fn(), onOpenChat: vi.fn() })
    act(() => host.querySelector<HTMLButtonElement>('.composer .model-chip')!.click())
    expect(host.querySelector('[data-testid="model-picker"]')).not.toBeNull()
    // Swap or open another chat in the pane: the panel was the old chat's.
    await act(async () => root.render(pane('s2')))
    expect(host.querySelector('[data-testid="model-picker"]')).toBeNull()
    expect(host.querySelector('[data-testid="context-panel"]')).toBeNull()
    act(() => host.querySelector<HTMLButtonElement>('.composer .context-chip')!.click())
    expect(host.querySelector('[data-testid="context-panel"]')).not.toBeNull()
    await act(async () => root.render(pane('s3')))
    expect(host.querySelector('[data-testid="model-picker"]')).toBeNull()
    expect(host.querySelector('[data-testid="context-panel"]')).toBeNull()
    act(() => root.unmount())
  })

  it('opens the chat’s folder menu from its workspace chip, closing a panel', async () => {
    const { host, root } = await draw({ onBack: vi.fn(), onOpenChat: vi.fn() })
    const chip = host.querySelector<HTMLButtonElement>('.composer .project-chip')
    const context = host.querySelector<HTMLButtonElement>('.composer .context-chip')
    expect(chip).not.toBeNull()
    expect(chip?.tagName).toBe('BUTTON')
    expect(chip?.textContent).toContain('hermes-conduit')
    expect(host.querySelector('[data-testid="folder-menus"]')).not.toBeNull()
    act(() => context!.click())
    expect(host.querySelector('[data-testid="context-panel"]')).not.toBeNull()
    act(() => chip!.click())
    expect(host.querySelector('[data-testid="context-panel"]')).toBeNull()
    expect(folderChip.onPick).toHaveBeenCalledOnce()
    act(() => root.unmount())
  })

  it('shows the ring at 0% before Hermes says how full the chat is', async () => {
    chatState.context = undefined
    try {
      const { host, root } = await draw({ onBack: vi.fn(), onOpenChat: vi.fn() })
      expect(host.querySelector('.composer .context-chip')?.textContent).toContain('0%')
      act(() => root.unmount())
    } finally {
      chatState.context = { used: 12, max: 100, percent: 12 }
    }
  })

  it('puts the provider dot and its line on the ring, as the chat’s column does', async () => {
    chatState.planAlert = { tone: 'low', text: 'Anthropic: 12% left' }
    try {
      const { host, root } = await draw({ onBack: vi.fn(), onOpenChat: vi.fn() })
      const chip = host.querySelector('.composer .context-chip')
      expect(chip?.querySelector('.plan-dot.low')).not.toBeNull()
      expect(chip?.getAttribute('title')).toContain('Anthropic: 12% left')
      act(() => root.unmount())
    } finally {
      chatState.planAlert = null
    }
  })

  it('shows the reply speed chip, as the chat’s column does', async () => {
    chatState.speed = { rate: 42, stale: false }
    try {
      const { host, root } = await draw({ onBack: vi.fn(), onOpenChat: vi.fn() })
      expect(host.querySelector('.composer .reply-speed-chip')).not.toBeNull()
      act(() => root.unmount())
    } finally {
      chatState.speed = undefined
    }
  })
})

describe('the pane’s folder chip (desktop#1447)', () => {
  it('reports its move to the main window, whose project tree then reads again', async () => {
    const onMoved = vi.fn()
    const { root } = await draw({ onBack: vi.fn(), onOpenChat: vi.fn(), onMoved })
    expect(folderChip.options?.onMoved).toBe(onMoved)
    act(() => (folderChip.options!.onMoved as () => void)())
    expect(onMoved).toHaveBeenCalledOnce()
    act(() => root.unmount())
  })

  it('keeps the chip offline, disabled by the composer, as the main column does', async () => {
    const { host, root } = await draw({ onBack: vi.fn(), onOpenChat: vi.fn(), connected: false })
    // The hook still has a made chat to offer; it guards its own reads and moves on `connected`.
    expect(folderChip.options?.on).toBe(true)
    expect(folderChip.options?.connected).toBe(false)
    const chip = host.querySelector<HTMLButtonElement>('.composer .project-chip')
    expect(chip).not.toBeNull()
    expect(chip!.disabled).toBe(true)
    act(() => root.unmount())
  })
})
