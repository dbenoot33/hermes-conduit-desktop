// @vitest-environment happy-dom
import { expect, it } from 'vitest'
import { joined, layout, leaves, prunePane, readOrder, reorder, replacePane, saveOrder, terminalScope } from '../src/renderer/src/state/terminalPanes'

it('keeps layout edits scoped and collapses removed siblings without dropping the remaining panes', () => {
  const groups = joined(joined([], 'one', 'right', 'two'), 'two', 'below', 'three')
  const group = groups[0]!
  expect([...layout(group).boxes]).toEqual([
    ['one', { x: 0, y: 0, width: 50, height: 100 }],
    ['two', { x: 50, y: 0, width: 50, height: 50 }],
    ['three', { x: 50, y: 50, width: 50, height: 50 }]
  ])
  const trimmed = prunePane(group, ['one', 'three'])!
  const { node } = layout(trimmed).dividers[0]!
  const resized = replacePane(trimmed, node, { ...node, ratio: .6 })
  expect(layout(resized).boxes.get('three')).toEqual({ x: 60, y: 0, width: 40, height: 100 })
  expect(leaves(group)).toEqual(['one', 'two', 'three'])
  expect(prunePane(resized, ['three'])).toBe('three')
  expect(prunePane(resized, [])).toBeNull()
})

it('keeps order on this device by dashboard, profile and folder without storing URL credentials or query', () => {
  const scope = terminalScope('https://user:secret@example.test/base?token=sensitive#private', 'dev', '/repo')
  const ids = reorder(['a', 'b', 'c'], 'c', 0)
  expect(ids).toEqual(['c', 'a', 'b'])
  saveOrder(scope, ids)
  expect(localStorage.getItem('conduit.terminalTabs')).not.toMatch(/secret|sensitive|private/)
  expect(readOrder(terminalScope('https://example.test/base', 'dev', '/repo'))).toEqual(ids)
  expect(readOrder(terminalScope('https://other.test/base', 'dev', '/repo'))).toEqual([])
  expect(readOrder(terminalScope('https://example.test/base', 'prod', '/repo'))).toEqual([])
  expect(readOrder(terminalScope('https://example.test/base', 'dev', '/other'))).toEqual([])
  expect(readOrder(null)).toEqual([])
})
