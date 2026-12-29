import { describe, expect, it, vi } from 'vitest'
import { withMentionNote } from '../src/renderer/src/state/botMentions'
import { queueFrom } from '../src/renderer/src/state/chatQueue'
import { applyQueuePlan, planQueueSlash } from '../src/renderer/src/state/queueSlash'

describe('/queue words on rows that carry a bot-mention note', () => {
  const roster = [{ name: 'Scout', tag: 'scout', profile: 'scout' }] as unknown as Parameters<typeof withMentionNote>[1]
  const noted = withMentionNote('@scout look at the logs', roster, 'default')
  const rows = queueFrom([{ admission_id: 'a', input_id: 'i', text: noted, status: 'queued', sequence: 1, controls: ['steer', 'replace'] }])!
  const run = (arg: string, edit = vi.fn(async () => {}), cancel = vi.fn(async () => {})) => {
    const plan = planQueueSlash(arg)
    if (plan.kind === 'enqueue') throw new Error('not a queue word')
    return applyQueuePlan(plan, { rows, cancel, edit })
  }

  it('lists and removes with the words the dock shows, not the note', async () => {
    expect(noted).not.toBe('@scout look at the logs')
    expect(await run('list')).toBe('Queued (1):\n1. @scout look at the logs')
    expect(await run('rm 1')).toBe('Removed queue item 1: @scout look at the logs')
  })

  it('reads the same words again as no change, and sends nothing', async () => {
    const edit = vi.fn(async () => {})
    expect(await run('edit 1 @scout look at the logs', edit)).toBe('Queue item 1 already says that.')
    expect(edit).not.toHaveBeenCalled()
  })
})

describe('/queue edit judges the same words as the dock’s Edit does', () => {
  const roster = [{ name: 'Scout', tag: 'scout', profile: 'scout' }] as unknown as Parameters<typeof withMentionNote>[1]
  it('reads a call’s request as the dock shows it, so its same words change nothing', async () => {
    const edit = vi.fn(async () => {})
    const text = '(voice) look\n\n[Recent voice conversation, for context only. Do just the request above.]\nUser: look'
    const rows = queueFrom([{ admission_id: 'a', input_id: 'i', text, status: 'queued', sequence: 1, controls: ['steer', 'replace'] }])!
    const plan = planQueueSlash('edit 1 (voice) look')
    if (plan.kind === 'enqueue') throw new Error('not a queue word')
    expect(await applyQueuePlan(plan, { rows, cancel: vi.fn(async () => {}), edit, sends: text => text })).toBe('Queue item 1 already says that.')
    expect(edit).not.toHaveBeenCalled()
  })

  it('sends the edit when the note it would add differs from the row’s', async () => {
    // Queued before the roster loaded: no note. The same words now gain one, so the dock's Edit sends them.
    const rows = queueFrom([{ admission_id: 'a', input_id: 'i', text: '@scout look', status: 'queued', sequence: 1, controls: ['steer', 'replace'] }])!
    const edit = vi.fn(async () => {})
    const sends = (text: string) => withMentionNote(text, roster, 'default')
    const plan = planQueueSlash('edit 1 @scout look')
    if (plan.kind === 'enqueue') throw new Error('not a queue word')
    expect(await applyQueuePlan(plan, { rows, cancel: vi.fn(async () => {}), edit, sends })).toContain('Updated queue item 1')
    expect(edit).toHaveBeenCalledOnce()
  })
})

describe('/queue clear', () => {
  const rows = queueFrom([1, 2, 3].map(n => ({ admission_id: `a${n}`, input_id: `i${n}`, text: `message ${n}`, status: 'queued', sequence: n, controls: ['steer', 'replace'] })))!

  it('goes on past a refused row and says why once (issue 1824)', async () => {
    const tried: string[] = []
    const cancel = vi.fn(async (row: (typeof rows)[number]) => {
      tried.push(row.text)
      if (row.text === 'message 1') throw new Error('refused')
    })
    const note = await applyQueuePlan({ kind: 'clear' }, { rows, cancel, edit: vi.fn(async () => {}) })
    expect(tried).toEqual(['message 1', 'message 2', 'message 3'])
    expect(note.split('\n')).toEqual(['Removed from the queue: 2', 'Hermes couldn’t be reached. Check the queue before you try again.'])
  })

  it('says only the count when every row went', async () => {
    const note = await applyQueuePlan({ kind: 'clear' }, { rows, cancel: vi.fn(async () => {}), edit: vi.fn(async () => {}) })
    expect(note).toBe('Removed from the queue: 3')
  })
})
