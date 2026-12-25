import { describe, expect, it } from 'vitest'
import { canEditArtifact, canEditPath, editVersion, hasUnsavedWords, isConfiguration, isEnvironmentFile, unsettledAfter, saveOutcome, saveRefused } from '../src/renderer/src/state/artifactEditing'

// After the phone's WorkspaceDocumentPolicy (hermes-conduit #4046), for desktop issue 1043.
describe('which artifact files can be edited', () => {
  it('never an environment file or a room’s stored file, however the path is spelled', () => {
    expect(canEditPath('/home/me/notes.md')).toBe(true)
    expect(canEditPath('/home/me/.env')).toBe(false)
    expect(canEditPath('/home/me/.env.local')).toBe(false)
    expect(canEditPath('/home/me/.envrc')).toBe(false)
    expect(canEditPath('/home/me/.env/../x/.env')).toBe(false)
    expect(canEditPath('C:\\Users\\me\\.ENV')).toBe(false)
    expect(canEditPath('/srv/hermes/conduit/room-files/room1/plan.md')).toBe(false)
    expect(canEditPath('/srv/hermes/conduit/room-files/room1/sub/plan.md')).toBe(true)
  })

  it('names configuration files, whose text stays hidden and whose save asks first', () => {
    expect(isConfiguration('/a/config.yaml')).toBe(true)
    expect(isConfiguration('/a/package.json')).toBe(true)
    expect(isConfiguration('/a/.env')).toBe(true)
    expect(isConfiguration('/a/notes.md')).toBe(false)
    expect(isEnvironmentFile('/a/.env.production')).toBe(true)
  })

  it('offers Edit only on a whole original on the host', () => {
    const file = { id: 'a', path: '/r/notes.md', name: 'notes.md', kind: 'document', exists: true } as never
    const whole = { truncated: false }
    expect(canEditArtifact(file, whole, false)).toBe(true)
    expect(canEditArtifact(file, whole, true)).toBe(false)
    expect(canEditArtifact(file, { truncated: true }, false)).toBe(false)
    expect(canEditArtifact(file, undefined, false)).toBe(false)
    expect(canEditArtifact({ ...(file as object), source: 'attached' } as never, whole, false)).toBe(false)
    expect(canEditArtifact({ ...(file as object), kind: 'page' } as never, whole, false)).toBe(false)
    // The original is gone and the viewer reads the kept copy: nothing on the host to save over.
    expect(canEditArtifact({ ...(file as object), exists: false, keptPath: '/kept/notes.md' } as never, whole, false)).toBe(false)
    expect(canEditArtifact({ ...(file as object), path: '/r/.env' } as never, whole, false)).toBe(false)
  })

  it('reads the version only from the file’s own row in its folder', () => {
    const listing = { truncated: false, entries: [{ name: 'notes.md', path: '/r/notes.md', isDirectory: false, mtime: 5 }, { name: 'notes.md', path: '/r/notes.md/', isDirectory: true, mtime: 9 }] }
    expect(editVersion('/r/notes.md', listing)).toBe(5)
    expect(editVersion('/r/other.md', listing)).toBeUndefined()
  })
})

// hermes-conduit#5372: a save that times out may have written the file all the same.
describe('a save that failed', () => {
  it('counts a draft as unsaved while a save that carries other words may be on the host', () => {
    expect(hasUnsavedWords(undefined, 'a')).toBe(false)
    expect(hasUnsavedWords('a', 'a')).toBe(false)
    expect(hasUnsavedWords('b', 'a')).toBe(true)
    expect(hasUnsavedWords('a', 'a', undefined, 'b')).toBe(true)
    expect(hasUnsavedWords('a', 'a', 'a', undefined)).toBe(false)
  })

  it('is refused only by an answer that says so', () => {
    for (const code of [400, 403, 404, 409, 413]) expect(saveRefused(Object.assign(new Error(), { code }))).toBe(true)
    for (const code of [408, 500, 502, 504, 'ETIMEDOUT', undefined]) expect(saveRefused(Object.assign(new Error(), { code }))).toBe(false)
    expect(saveRefused(null)).toBe(false)
  })

  it('is settled by the text the host has now', () => {
    expect(saveOutcome('new', 'old', 'new')).toBe('landed')
    expect(saveOutcome('new', 'old', 'old')).toBe('lost')
    expect(saveOutcome('new', 'old', 'someone else’s')).toBe('unknown')
    expect(saveOutcome('new', 'old', undefined)).toBe('unknown')
    // The words the host may still have: this save's when it can't be told, an earlier one's after a refusal, and that
    // one's too while putting the original back can't be told either.
    expect(unsettledAfter('unknown', 'new', 'old', undefined)).toBe('new')
    expect(unsettledAfter('refused', 'newer', 'old', 'new')).toBe('new')
    expect(unsettledAfter('unknown', 'old', 'old', 'new')).toBe('new')
    expect(unsettledAfter('lost', 'newer', 'old', 'new')).toBeUndefined()
    expect(unsettledAfter('landed', 'newer', 'old', 'new')).toBeUndefined()
  })
})
