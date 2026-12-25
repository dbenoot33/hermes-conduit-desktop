import { describe, expect, it } from 'vitest'
import { cleanChanges, type DraftChange } from '../src/shared/composerDrafts'

const draft = { text: 'half a thought', attachments: [], quotes: [] }

describe('a window’s draft changes at the IPC boundary (desktop#1588)', () => {
  it('refuses a change with no key to keep it under, as it refuses an empty host', () => {
    expect(cleanChanges([{ kind: 'set', key: '', draft }])).toEqual([])
    expect(cleanChanges([{ kind: 'drop', key: '' }])).toEqual([])
    expect(cleanChanges([{ kind: 'dropHost', host: '' }])).toEqual([])
    expect(cleanChanges([{ kind: 'moveHost', from: '', to: 'https://new' }])).toEqual([])
    // A move to no address names no host either: the drafts would land where no later dropHost reaches them.
    expect(cleanChanges([{ kind: 'moveHost', from: 'https://one', to: '' }])).toEqual([])
  })

  it('keeps the changes that name a real key or host', () => {
    expect(cleanChanges([{ kind: 'set', key: 'k', draft }])).toEqual([{ kind: 'set', key: 'k', draft }])
    expect(cleanChanges([{ kind: 'drop', key: 'k' }])).toEqual([{ kind: 'drop', key: 'k' }])
    expect(cleanChanges([{ kind: 'dropHost', host: 'https://one' }])).toEqual([{ kind: 'dropHost', host: 'https://one' }])
    expect(cleanChanges([{ kind: 'moveHost', from: 'https://one', to: 'https://new' }])).toEqual([{ kind: 'moveHost', from: 'https://one', to: 'https://new' }])
  })

  it('keeps a room quote’s thread id through the boundary, and drops one that names no thread (desktop#2259)', () => {
    const quote = { author: 'Ada', text: 'in the thread', threadId: 't1' }
    const kept = cleanChanges([{ kind: 'set', key: 'k', draft: { text: '', attachments: [], quotes: [quote] } }])
    expect(kept).toEqual([{ kind: 'set', key: 'k', draft: { text: '', attachments: [], quotes: [quote] } }])
    const bare = cleanChanges([{ kind: 'set', key: 'k', draft: { text: '', attachments: [], quotes: [{ ...quote, threadId: '' }] } }])
    expect((bare[0] as Extract<DraftChange, { kind: 'set' }>).draft.quotes).toEqual([{ author: 'Ada', text: 'in the thread' }])
  })
})
