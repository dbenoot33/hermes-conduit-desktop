import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { beforeAll, describe, expect, it } from 'vitest'

beforeAll(() => {
  const store = new Map<string, string>()
  Object.assign(globalThis, {
    window: Object.assign(globalThis.window ?? {}, { conduit: new Proxy({ platform: 'linux' } as Record<string, unknown>, { get: (t, k: string) => (k in t ? t[k] : () => () => {}) }), addEventListener() {}, removeEventListener() {} }),
    localStorage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) }
  })
})

// Paths the node typecheck doesn't follow: the components are the renderer's, checked by tsconfig.web.json.
const load = async <T>(path: string) => (await import(/* @vite-ignore */ path)) as T

describe('guest screens', () => {
  it('the join card names the owner, the bots and who can read them', async () => {
    const { GuestJoinCard } = await load<{ GuestJoinCard: unknown }>('../src/renderer/src/components/guest/GuestJoin.tsx')
    const html = renderToStaticMarkup(createElement(GuestJoinCard as never, {
      preview: { ownerName: 'Eric', bots: [{ id: 'f', name: 'Furina' }, { id: 'z', name: 'Zhongli' }], expired: false, alreadyJoined: false },
    }))
    expect(html).toContain('Eric is sharing 2 agents with you')
    expect(html).toContain('Zhongli')
    expect(html).toContain('Only join if you trust who runs Hermes.')
    expect(html).toContain('Guest Access is for family members who trust each other.')
    expect(html).toContain('Private keeps your chats out of the host&#x27;s chat list in CollaborativeIA.')
    expect(html).toContain('The host administrator can still read messages and files their machine processes.')
    expect(html).toContain('If the host uses a hosted AI model, its provider may also process what you send.')
    expect(html).not.toContain('read anything you send them')
  })

  it('join is held for an expired invite, a joined owner and no safe storage', async () => {
    const { joinBlocked } = await load<{ joinBlocked: (p: unknown, a: boolean) => string | null }>('../src/renderer/src/components/guest/GuestJoin.tsx')
    const preview = { ownerName: 'Eric', bots: [], expired: false, alreadyJoined: false }
    expect(joinBlocked(preview, true)).toBeNull()
    expect(joinBlocked({ ...preview, expired: true }, true)).toContain('expired')
    expect(joinBlocked({ ...preview, alreadyJoined: true }, true)).toContain('already joined')
    expect(joinBlocked(null, false)).toContain("can't keep your guest sign-in safe")
  })

  it('an approval offers Always allow only when Hermes does', async () => {
    const { GuestPromptCard } = await load<{ GuestPromptCard: unknown }>('../src/renderer/src/components/guest/GuestChat.tsx')
    const draw = (choices: string[]) => renderToStaticMarkup(createElement(GuestPromptCard as never, {
      prompt: { id: 'p', kind: 'approval', text: 'Run ls?', choices, answered: null }, onAnswer: () => {},
    }))
    expect(draw(['once', 'deny'])).not.toContain('Always allow')
    const offered = draw(['once', 'always', 'deny'])
    expect(offered).toContain('Always allow')
    expect(offered).toContain('Allow once')
    expect(offered).toContain('Deny')
    expect(offered).toContain('APPROVAL NEEDED')
  })

  it('a reply that stopped short says so with its tools and Retry', async () => {
    const { GuestTurn } = await load<{ GuestTurn: unknown }>('../src/renderer/src/components/guest/GuestChat.tsx')
    const snapshot = { turn: 't', text: '', tools: [], prompts: [], openPrompt: null, lastContiguous: -1, state: { kind: 'lost', tools: [{ name: 'send_email', state: 'unknown' }] } }
    const html = renderToStaticMarkup(createElement(GuestTurn as never, {
      row: { chat: 'c', bot: 'f', text: 'Email Ana', sentAt: 0, retryOf: null, gone: false, snapshot }, bot: { id: 'f', name: 'Furina' }, now: 0, retried: false,
      onRetry: () => {}, onCheckAgain: () => {}, onAnswer: () => {},
    }))
    expect(html).toContain("This reply didn&#x27;t finish.")
    expect(html).toContain('Furina started send_email.')
    expect(html).toContain('>Retry<')
    expect(html).toContain('Email Ana')
    // The page above already shows the message: only the reply is drawn.
    const below = renderToStaticMarkup(createElement(GuestTurn as never, {
      row: { chat: 'c', bot: 'f', text: 'Email Ana', sentAt: 0, retryOf: null, gone: false, snapshot, wordsOnPage: true }, bot: { id: 'f', name: 'Furina' }, now: 0, retried: false,
      onRetry: () => {}, onCheckAgain: () => {}, onAnswer: () => {},
    }))
    expect(below).not.toContain('Email Ana')
    expect(below).toContain('>Retry<')
  })

  it('a Classic turn offers Retry as text, not a spoken retry', async () => {
    const { GuestTurn } = await load<{ GuestTurn: unknown }>('../src/renderer/src/components/guest/GuestChat.tsx')
    const snapshot = { turn: 't', text: '', tools: [], prompts: [], openPrompt: null, lastContiguous: -1, state: { kind: 'lost', tools: [] } }
    const draw = (classic?: boolean) => renderToStaticMarkup(createElement(GuestTurn as never, {
      row: { chat: 'c', bot: 'f', text: 'Email Ana', sentAt: 0, retryOf: null, gone: false, ...(classic ? { classic } : {}), snapshot },
      bot: { id: 'f', name: 'Furina' }, now: 0, retried: false,
      onRetry: () => {}, onCheckAgain: () => {}, onAnswer: () => {},
    }))
    expect(draw(true)).toContain('>Retry as text<')
    expect(draw(true)).not.toContain('>Retry<')
    expect(draw()).toContain('>Retry<')
    expect(draw()).not.toContain('Retry as text')
  })

  it('a message that never reached the bot says so, with Retry', async () => {
    const { GuestTurn } = await load<{ GuestTurn: unknown }>('../src/renderer/src/components/guest/GuestChat.tsx')
    const snapshot = { turn: 't', text: '', tools: [], prompts: [], openPrompt: null, lastContiguous: -1, state: { kind: 'failed', code: 'not_sent', tools: null } }
    const html = renderToStaticMarkup(createElement(GuestTurn as never, {
      row: { chat: 'c', bot: 'f', text: 'Hi', sentAt: 0, retryOf: null, gone: false, snapshot }, bot: { id: 'f', name: 'Furina' }, now: 0, retried: false,
      onRetry: () => {}, onCheckAgain: () => {}, onAnswer: () => {},
    }))
    expect(html).toContain('This message didn&#x27;t reach the agent. Retry to send it again.')
    expect(html).not.toContain('This reply didn&#x27;t finish.')
    expect(html).toContain('>Retry<')
  })

  it('a reply from the owner\'s Hermes is drawn as an outside sender\'s text: nothing fetched', async () => {
    const { GuestTurn } = await load<{ GuestTurn: unknown }>('../src/renderer/src/components/guest/GuestChat.tsx')
    const text = 'Here ![a cat](https://example.com/cat.png)'
    const draw = (state: unknown) => renderToStaticMarkup(createElement(GuestTurn as never, {
      row: { chat: 'c', bot: 'f', text: 'Show me', sentAt: 0, retryOf: null, gone: false,
        snapshot: { turn: 't', text, tools: [], prompts: [], openPrompt: null, lastContiguous: 0, state } },
      bot: { id: 'f', name: 'Furina' }, now: 0, retried: false, onRetry: () => {}, onCheckAgain: () => {}, onAnswer: () => {},
    }))
    for (const html of [draw({ kind: 'done', usage: {} }), draw({ kind: 'arriving' })]) {
      expect(html).not.toContain('<img')
      expect(html).toContain('href="https://example.com/cat.png"')
    }
  })

  it('a dead bot reply asks for a repair or fresh invite, never setup or network', async () => {
    const { GuestTurn } = await load<{ GuestTurn: unknown }>('../src/renderer/src/components/guest/GuestChat.tsx')
    const html = renderToStaticMarkup(createElement(GuestTurn as never, {
      row: { chat: 'c', bot: 'f', text: '', sentAt: 0, retryOf: null, gone: false,
        snapshot: { turn: 't', text: '', tools: [], prompts: [], openPrompt: null, lastContiguous: -1, state: { kind: 'failed', code: 'stale_bot', tools: null } } },
      bot: { id: 'f', name: 'Furina' }, now: 0, retried: false, onRetry: () => {}, onCheckAgain: () => {}, onAnswer: () => {},
    }))
    expect(html).toContain('Furina is no longer available. Ask whoever shared it to remove or replace it, or send you a fresh invite.')
    expect(html).not.toContain('Set up')
    expect(html).not.toContain('Check your connection')
  })

  it('an owner with no current bots shows repair or fresh-invite advice, not a gone fallback name', async () => {
    const { GuestApp } = await load<{ GuestApp: unknown }>('../src/renderer/src/components/guest/GuestApp.tsx')
    const html = renderToStaticMarkup(createElement(GuestApp as never, {
      owners: [{ inbox: 'i', ownerName: 'Eric', guestName: 'Mei', guestId: 'g', bots: [], joined: true, features: [], notify: true }],
      onJoinAnother: () => undefined,
    }))
    expect(html).toContain('Ask Eric to remove or replace an agent, or send you a fresh invite.')
    expect(html).not.toContain('Furina')
  })
})
