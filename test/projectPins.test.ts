import { describe, expect, it } from 'vitest'
import { MAX_URL, actionPath, base64Of, draftBody, hasPinboard, listPath, parsePins, pinSubtitle } from '../src/renderer/src/state/projectPins'

describe('project pinboard', () => {
  it('reads the board, dropping rows it cannot use', () => {
    const items = parsePins({
      ok: true,
      items: [
        { id: 'a1b2c3', kind: 'note', title: 'This week', text: 'Shadows\nonly', path: '/p/.conduit/pinned/notes/a1b2c3.md', pinned_at: 2, updated_at: 3 },
        { id: 'd4e5f6', kind: 'link', title: 'Spec', url: 'https://example.com', line: 'the spec' },
        { id: 'zz', kind: 'nope' },
        null
      ]
    })
    expect(items?.map(item => item.kind)).toEqual(['note', 'link'])
    expect(items?.[0]?.updatedAt).toBe(3)
    expect(pinSubtitle(items![0]!)).toBe('Shadows only')
    expect(pinSubtitle(items![1]!)).toBe('the spec')
    expect(parsePins({ ok: false })).toBeNull()
  })

  it('asks for the folder, with the profile unless it is the default', () => {
    expect(listPath('/src/my game', 'work')).toBe('/api/plugins/conduit_push/project-pins?folder=%2Fsrc%2Fmy%20game&profile=work')
    expect(listPath('/src/game', 'default')).toBe('/api/plugins/conduit_push/project-pins?folder=%2Fsrc%2Fgame')
    expect(actionPath('add', 'work')).toBe('/api/plugins/conduit_push/project-pins/add?profile=work')
  })

  it('offers a pinboard only to a project with a folder of its own', () => {
    expect(hasPinboard({ path: '/src/game', isHome: false })).toBe(true)
    expect(hasPinboard({ path: '/home/me', isHome: true })).toBe(false)
    expect(hasPinboard({ isHome: false })).toBe(false)
  })

  it('sends a note only with text and a link only with a web address', () => {
    expect(draftBody('note', { title: ' Rules ', text: ' keep it ', line: '' })).toEqual({ title: 'Rules', text: 'keep it' })
    expect(draftBody('note', { title: 'x', text: '  ', line: '' })).toBeNull()
    expect(draftBody('link', { title: 'x', text: `https://example.com/${'a'.repeat(2048)}`, line: '' })).toBeNull()
    const atCap = `https://example.com/${'a'.repeat(MAX_URL - 'https://example.com/'.length)}`
    expect(draftBody('link', { title: '', text: atCap, line: '' })).toEqual({ title: '', url: atCap, line: '' })
    expect(draftBody('link', { title: '', text: `${atCap}a`, line: '' })).toBeNull()
    expect(draftBody('link', { title: '', text: 'https://example.com/a', line: ' why ' })).toEqual({ title: '', url: 'https://example.com/a', line: 'why' })
    expect(draftBody('link', { title: '', text: 'javascript:alert(1)', line: '' })).toBeNull()
  })

  it('encodes a file for the add route', () => {
    expect(base64Of(new TextEncoder().encode('png').buffer)).toBe('cG5n')
  })
})
