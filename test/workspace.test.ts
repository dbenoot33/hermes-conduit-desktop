import { describe, expect, it } from 'vitest'
import { baseName, listPath, parentPath, parseListing, parseSearch, partialNote, pathForDraft, relativePath, validName } from '../src/renderer/src/state/workspace'

describe('the Folder', () => {
  it('reads the plugin’s and Hermes’ listings, and Hermes’ error codes', () => {
    const listed = parseListing({ entries: [{ name: 'src', path: '/w/src', isDirectory: true }, { path: '/w/a.ts', size: 12, mtime: 1795000000.5 }, { name: 'no path' }], truncated: true })
    expect(listed.entries).toEqual([
      { name: 'src', path: '/w/src', isDirectory: true, size: undefined, mtime: undefined },
      { name: 'a.ts', path: '/w/a.ts', isDirectory: false, size: 12, mtime: 1795000000500 }
    ])
    expect(listed.truncated).toBe(true)
    expect(() => parseListing({ entries: [], error: 'ENOENT' })).toThrow("That folder isn't on the server.")
  })

  it('makes each matching line of a search a hit', () => {
    const found = parseSearch({ names: [{ path: '/w/readme.md', name: 'readme.md' }], matches: [{ path: '/w/a.ts', lines: [{ line: 3, text: 'const a' }, { line: 9, text: 'a()' }] }] })
    expect(found.names.map(e => e.name)).toEqual(['readme.md'])
    expect(found.matches).toEqual([
      { path: '/w/a.ts', line: 3, text: 'const a' },
      { path: '/w/a.ts', line: 9, text: 'a()' }
    ])
  })

  it('says when a search stopped early, and whether narrowing it helps', () => {
    const many = (count: number) => Array.from({ length: count }, (_, n) => ({ path: `/w/${n}.ts`, lines: [{ line: 1, text: 'a' }, { line: 2, text: 'a' }] }))
    const note = (names: unknown[], matches: unknown[], truncated: boolean) => partialNote(parseSearch({ names, matches, truncated }))
    expect(note([], [], false)).toBeNull()
    expect(note([], many(200), false)).toBeNull()
    expect(note([], [], true)).toMatch(/stopped before it reached the whole folder/)
    // 199 files are 398 lines here: files are what the host counts.
    expect(note([], many(199), true)).toMatch(/stopped before it reached the whole folder/)
    expect(note([], many(200), true)).toMatch(/first matches/)
    expect(note(many(200), [], true)).toMatch(/first matches/)
  })

  it('splits paths, POSIX and Windows', () => {
    expect(baseName('/w/src/')).toBe('src')
    expect(baseName('C:\\w\\a.ts')).toBe('a.ts')
    expect(parentPath('/w/src/a.ts')).toBe('/w/src')
    expect(parentPath('/a')).toBe('/')
    expect(relativePath('/w', '/w/src/a.ts')).toBe('src/a.ts')
    expect(relativePath('/w', '/wx/a.ts')).toBe('/wx/a.ts')
  })

  it('names the profile and the root in its routes', () => {
    expect(listPath('/w', '/w/src', 'work')).toBe('/api/plugins/conduit_push/workspace/list?root=%2Fw&path=%2Fw%2Fsrc&profile=work')
    expect(listPath('/w', '/w', 'default')).toBe('/api/plugins/conduit_push/workspace/list?root=%2Fw&path=%2Fw')
  })

  it('takes a plain name for a new file, and quotes a path with a space', () => {
    expect([validName('a.ts'), validName(' '), validName('..'), validName('a/b')]).toEqual([true, false, false, false])
    expect(pathForDraft('/w/a b.ts')).toBe('`/w/a b.ts`')
    expect(pathForDraft('/w/a.ts')).toBe('/w/a.ts')
  })
})

describe('file paths in replies', () => {
  it('links what names a file, and leaves other code alone', async () => {
    const { looksLikePath, absolutePath } = await import('../src/renderer/src/state/workspace')
    for (const path of ['/etc/hosts', '~/notes.md', 'C:\\w\\a.ts', 'README.md', 'src/app.ts', 'docs/', 'a/b/c', './build.sh']) expect([path, looksLikePath(path)]).toEqual([path, true])
    for (const code of ['owner/repo', 'npm install', 'github.com/a/b', 'https://x.dev/a.md', '1.2.3', 'v2.0', 'x', 'node:18/slim', 'a  b', 'ubuntu/22.04']) expect([code, looksLikePath(code)]).toEqual([code, false])
    expect(absolutePath('src/app.ts', '/w/')).toBe('/w/src/app.ts')
    expect(absolutePath('./a.ts', 'C:\\w')).toBe('C:\\w\\a.ts')
    expect(absolutePath('/etc/hosts', '/w')).toBe('/etc/hosts')
  })

  it('reads a link a reply makes as the path it names, and leaves every other link alone (issue 1809)', async () => {
    const { replyFilePath } = await import('../src/renderer/src/state/workspace')
    for (const path of [
      'docs/design.md',
      'report.xlsx',
      '~/notes.md',
      './build.sh',
      '/Users/me/design.md',
      '/home/me/a b.png',
      'C:\\site\\index.html'
    ])
      expect([path, replyFilePath(path)]).toEqual([path, path])
    // A `#L12` after the file isn't part of its name.
    expect(replyFilePath('docs/design.md#L10')).toBe('docs/design.md')
    // A `file://` URL of this computer is the path it holds, its escapes undone and its drive freed of the leading slash.
    expect(replyFilePath('file:///Users/me/design.md')).toBe('/Users/me/design.md')
    expect(replyFilePath('file://localhost/Users/me/design.md')).toBe('/Users/me/design.md')
    expect(replyFilePath('file:///Users/me/a%20b.png')).toBe('/Users/me/a b.png')
    expect(replyFilePath('file:///C:/site/index.html')).toBe('C:/site/index.html')
    // A fragment or a query names no file, and an escaped `#` is still one.
    expect(replyFilePath('file:///Users/me/report.xlsx#page=3')).toBe('/Users/me/report.xlsx')
    expect(replyFilePath('file:///Users/me/a%23b.png')).toBe('/Users/me/a#b.png')
    // A web or mail link, an anchor, an owner/repo name, another machine's file and an empty address name no file;
    // nor does a bare domain, a site written without its scheme, a relative name with no known file type or a folder.
    for (const link of [
      'https://example.com/a.md',
      'http://example.com',
      'mailto:a@example.com',
      '#a-heading',
      'owner/repo',
      'github.com/a/b',
      'example.com',
      'example.com/a.html',
      '//example.com/a.md',
      'guide',
      'docs/',
      'a/b/c',
      'file://nas/share/a.md',
      'file:///',
      ''
    ])
      expect([link, replyFilePath(link)]).toEqual([link, null])
    expect(replyFilePath(undefined)).toBeNull()
    // A rooted path needs no letters and no file type (`/2024/12/25`), and an escaped `//` is still no file.
    expect(replyFilePath('/2024/12/25')).toBe('/2024/12/25')
    expect(replyFilePath('%2F%2Fexample.com%2Fa.md')).toBeNull()
    expect(replyFilePath(String.raw`\\nas\share\a.md`)).toBeNull()
    // A picture's gate stays as wide as a link's was before its destination needed a known type (issue 1809).
    const { replyPicturePath } = await import('../src/renderer/src/state/workspace')
    for (const picture of ['shots/shot.bmp', 'shot.tiff', 'docs/design.md'])
      expect([picture, replyPicturePath(picture)]).toEqual([picture, picture])
    expect(replyPicturePath('file:///Users/me/shot.png')).toBe('/Users/me/shot.png')
    // A `#` or a `?` after the name isn't part of it here either.
    expect(replyPicturePath('scans/scan.bmp?v=2')).toBe('scans/scan.bmp')
    expect(replyPicturePath('docs/diagram.tiff#page=2')).toBe('docs/diagram.tiff')
    for (const picture of ['https://example.com/a.png', '', undefined])
      expect([picture, replyPicturePath(picture)]).toEqual([picture, null])
  })
})
