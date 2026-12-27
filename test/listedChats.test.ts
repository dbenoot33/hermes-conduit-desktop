import { describe, expect, it } from 'vitest'
import { inListScope, listHides, unreadListedIds, wantsProjectTree, type ListHiding } from '../src/renderer/src/state/listedChats'
import type { ChatRow } from '../src/renderer/src/state/chats'
import type { ChatSource } from '../src/renderer/src/state/chatSources'

const row = (id: string, profile: string, extra: Partial<ChatRow> = {}): ChatRow =>
  ({ id, profile, title: id, pinned: false, ...extra }) as ChatRow

const nothingHidden: ListHiding = { projects: new Set(), projectsIndex: new Map(), sources: () => new Set(), host: 'h' }

describe('what the chat list holds, shared with the app icon badge (hermes-conduit issue 4295)', () => {
  const rows = [row('a', 'default'), row('b', 'atlas'), row('c', 'nyx')]
  const botNames = ['default', 'atlas', 'nyx']

  it('lists the profile picked, or All less the profiles Show in All leaves out', () => {
    expect(inListScope(rows, { profile: 'Atlas', botNames, leftOut: [] }).map(r => r.id)).toEqual(['b'])
    expect(inListScope(rows, { botNames, leftOut: ['nyx'] }).map(r => r.id)).toEqual(['a', 'b'])
    expect(inListScope(rows, { profile: 'nyx', botNames, leftOut: ['nyx'] }).map(r => r.id)).toEqual(['c'])
    expect(inListScope(rows, { otherProfile: true, botNames, leftOut: [] })).toEqual([])
  })

  it('leaves out what Filter › Projects and Filter › Sources hide, but never a pinned chat', () => {
    const hiding: ListHiding = {
      projects: new Set(['p1']),
      projectsIndex: new Map([['a', 'p1']]),
      sources: (host, profile) => new Set<ChatSource>(host === 'h' && profile === 'atlas' ? ['telegram'] : []),
      host: 'h'
    }
    expect(listHides(row('a', 'default'), hiding)).toBe(true)
    expect(listHides(row('a', 'default', { pinned: true }), hiding)).toBe(false)
    expect(listHides(row('b', 'atlas', { sourceKind: 'telegram' }), hiding)).toBe(true)
    expect(listHides(row('b', 'atlas', { sourceKind: 'telegram' }), hiding, false, new Set(['telegram']))).toBe(false)
    expect(listHides(row('c', 'nyx', { sourceKind: 'telegram' }), hiding)).toBe(false)
  })

  it('counts only the unread chats the list shows', () => {
    const unread = new Set(['a', 'b', 'c'])
    expect(unreadListedIds(rows, { botNames, leftOut: ['nyx'] }, nothingHidden, r => unread.has(r.id))).toEqual(['a', 'b'])
    const hiding = { ...nothingHidden, projects: new Set(['p1']), projectsIndex: new Map([['b', 'p1']]) }
    expect(unreadListedIds(rows, { botNames, leftOut: ['nyx'] }, hiding, r => unread.has(r.id))).toEqual(['a'])
  })

  it('reads the project tree off Chats only when the badge counts Unread and Filter › Projects hides some', () => {
    const hiddenIn = (profile: string) => (profile === 'atlas' ? ['p1'] : [])
    expect(wantsProjectTree(true, 'nyx', hiddenIn)).toBe(true)
    expect(wantsProjectTree(false, 'atlas', hiddenIn)).toBe(true)
    expect(wantsProjectTree(false, 'nyx', hiddenIn)).toBe(false)
    expect(wantsProjectTree(true, null, hiddenIn)).toBe(false)
  })
})
