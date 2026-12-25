// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from 'vitest'
import {
  isStarred,
  loadMarks,
  markKey,
  mergeStars,
  migrateStarKeys,
  saveMarks,
  starKey,
  toggleStar,
  type ChatMarks
} from '../src/renderer/src/state/chatMarks'

const marks = (extra: Partial<ChatMarks> = {}): ChatMarks => ({ stars: [], seen: {}, baseline: 1000, unread: [], ...extra })
const row = (id: string, profile?: string, lineageRoot?: string) => ({ id, profile, lineageRoot, title: id, pinned: false })

beforeEach(() => localStorage.clear())

describe('star keys and timestamps', () => {
  it('keys a star by its lineage root and records when it changed', () => {
    const compacted = row('tip-2', 'work', 'root-1')
    expect(starKey(compacted)).toBe('work\troot-1')
    let m = toggleStar(marks(), compacted, 1234)
    expect(m.stars).toEqual(['work\troot-1'])
    expect(m.starTimes?.['work\troot-1']).toBe(1234)
    expect(isStarred(m, row('tip-2', 'work', 'root-1'))).toBe(true)
    expect(isStarred(m, row('tip-2', 'work'))).toBe(false)
    // Unstarring keeps the timestamp so the toggle uploads.
    m = toggleStar(m, compacted, 2000)
    expect(m.stars).toEqual([])
    expect(m.starTimes?.['work\troot-1']).toBe(2000)
    expect(isStarred(m, compacted)).toBe(false)
  })

  it('loads legacy stars with time 0 and migrates own-id keys to their lineage root', () => {
    localStorage.setItem(
      'conduit.chatMarks.host',
      JSON.stringify({ stars: ['work\ttip-2', 'work\talone'], seen: {}, baseline: 1000, unread: [] })
    )
    let m = loadMarks('host')
    expect(m.starTimes).toEqual({ 'work\ttip-2': 0, 'work\talone': 0 })
    m = migrateStarKeys(m, [row('tip-2', 'work', 'root-1')])
    expect(m.stars).toEqual(['work\troot-1', 'work\talone'])
    expect(m.starTimes).toEqual({ 'work\troot-1': 0, 'work\talone': 0 })
    expect(isStarred(m, row('tip-2', 'work', 'root-1'))).toBe(true)
    // Read-state keys are left as they were.
    expect(markKey(row('tip-2', 'work', 'root-1'))).toBe('work\ttip-2')
    saveMarks('host', m)
    expect(loadMarks('host').starTimes?.['work\troot-1']).toBe(0)
  })

  it('migrates an own-id star while keeping its timestamp', () => {
    const m = migrateStarKeys(
      marks({ stars: ['default\ttip'], starTimes: { 'default\ttip': 777 } }),
      [row('tip', undefined, 'root')]
    )
    expect(m.stars).toEqual(['default\troot'])
    expect(m.starTimes).toEqual({ 'default\troot': 777 })
  })
})

describe('star sync merge', () => {
  it('uploads local stars newer than the host, and applies host stars newer here', () => {
    const m = marks({
      stars: ['work\ta', 'work\tb', 'work\td'],
      starTimes: { 'work\ta': 100, 'work\tb': 100, 'work\tc': 400 }
    })
    const { marks: next, uploads } = mergeStars(m, 'work', {
      a: { starred: false, updatedAt: 50 },
      b: { starred: false, updatedAt: 200 },
      e: { starred: true, updatedAt: 300 },
      c: { starred: false, updatedAt: 100 }
    })
    // Local a is newer and uploads its current state; host b and e are newer and apply.
    expect(uploads).toEqual({
      a: { starred: true, updatedAt: 100 },
      d: { starred: true, updatedAt: 0 },
      c: { starred: false, updatedAt: 400 }
    })
    expect(next.stars).toEqual(['work\ta', 'work\td', 'work\te'])
    expect(next.starTimes).toEqual({
      'work\ta': 100,
      'work\tb': 200,
      'work\tc': 400,
      'work\td': 0,
      'work\te': 300
    })
  })

  it('ignores a stale host entry and uploads an unstar tombstone when the host is older or lacks the chat', () => {
    const m = marks({ stars: [], starTimes: { 'work\ta': 500 } })
    const older = mergeStars(m, 'work', { a: { starred: true, updatedAt: 400 } })
    expect(older.marks).toBe(m)
    expect(older.uploads).toEqual({ a: { starred: false, updatedAt: 500 } })
    const missing = mergeStars(m, 'work', {})
    expect(missing.uploads).toEqual({ a: { starred: false, updatedAt: 500 } })
  })

  it('keeps each profile apart', () => {
    const m = marks({ stars: ['work\ta', 'default\tb'], starTimes: { 'work\ta': 100, 'default\tb': 200 } })
    const { marks: next, uploads } = mergeStars(m, 'work', { a: { starred: false, updatedAt: 50 }, b: { starred: false, updatedAt: 999 } })
    expect(uploads).toEqual({ a: { starred: true, updatedAt: 100 } })
    expect(next.stars).toEqual(['work\ta', 'default\tb'])
    expect(next.starTimes?.['default\tb']).toBe(200)
  })
})
