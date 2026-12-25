import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({}))

const { browserChoiceTemplate, editMenuTemplate, pageMenuTemplate } = await import('../src/main/editMenu')

const flags = { canUndo: false, canRedo: false, canCut: true, canCopy: true, canPaste: true, canSelectAll: true, canDelete: true, canEditRichly: false }
const params = (over: Partial<Parameters<typeof pageMenuTemplate>[0]> = {}) => ({
  isEditable: false,
  selectionText: '',
  misspelledWord: '',
  dictionarySuggestions: [] as string[],
  editFlags: flags,
  linkURL: '',
  ...over
})
const actions = () => ({ replaceMisspelling: vi.fn(), addToDictionary: vi.fn(), copyText: vi.fn(), copyImage: vi.fn() })
const labels = (items: ReturnType<typeof editMenuTemplate>) => items.map(i => (i.type === 'separator' ? '—' : i.label))

describe('the right-click menu on text', () => {
  it('gives a text field the edit commands, each enabled as the field allows', () => {
    const items = editMenuTemplate(params({ isEditable: true }), actions())
    expect(labels(items)).toEqual(['Undo', 'Redo', '—', 'Cut', 'Copy', 'Paste', '—', 'Select All'])
    expect(items.find(i => i.label === 'Undo')?.enabled).toBe(false)
    expect(items.find(i => i.label === 'Paste')).toMatchObject({ role: 'paste', enabled: true })
  })

  it('puts spelling suggestions for a misspelled word first, and adds it to the dictionary', () => {
    const run = actions()
    const items = editMenuTemplate(params({ isEditable: true, misspelledWord: 'teh', dictionarySuggestions: ['the', 'tech'] }), run)
    expect(labels(items).slice(0, 4)).toEqual(['the', 'tech', 'Add to Dictionary', '—'])
    items[0].click?.({} as never, undefined, {} as never)
    expect(run.replaceMisspelling).toHaveBeenCalledWith('the')
    items[2].click?.({} as never, undefined, {} as never)
    expect(run.addToDictionary).toHaveBeenCalledWith('teh')
  })

  it('offers both browsers for a web link beside a chat that has CollaborativeIA’s browser', () => {
    // Desktop issue 882, Eric 2026-11-29: "a way to choose open with in-app browser or normal computer one".
    const run = { ...actions(), openLinkInConduit: vi.fn(), openLinkOutside: vi.fn() }
    const items = editMenuTemplate(params({ linkURL: 'https://example.com/a?b=1' }), run)
    expect(labels(items)).toEqual(['Open in CollaborativeIA’s Browser', 'Open in Default Browser', 'Copy Link'])
    items[0].click?.({} as never, undefined, {} as never)
    items[1].click?.({} as never, undefined, {} as never)
    expect(run.openLinkInConduit).toHaveBeenCalledWith('https://example.com/a?b=1')
    expect(run.openLinkOutside).toHaveBeenCalledWith('https://example.com/a?b=1')
    // A mail link is no page, and a page with no chat beside it has no browser of Conduit's to offer.
    expect(labels(editMenuTemplate(params({ linkURL: 'mailto:a@example.com' }), run))).toEqual(['Copy Link'])
    expect(labels(editMenuTemplate(params({ linkURL: 'https://example.com/a' }), actions()))).toEqual(['Copy Link'])
  })

  it('offers both browsers for a page Hermes drew, the one links open in first', () => {
    const picked: string[] = []
    const computerFirst = browserChoiceTemplate('computer', where => picked.push(where))
    expect(labels(computerFirst)).toEqual(['Open in Default Browser', 'Open in CollaborativeIA’s Browser'])
    expect(labels(browserChoiceTemplate('conduit', () => undefined))).toEqual(['Open in CollaborativeIA’s Browser', 'Open in Default Browser'])
    computerFirst[1].click?.({} as never, undefined, {} as never)
    computerFirst[0].click?.({} as never, undefined, {} as never)
    expect(picked).toEqual(['conduit', 'computer'])
  })

  it('says so when a misspelled word has no suggestions', () => {
    const items = editMenuTemplate(params({ isEditable: true, misspelledWord: 'qzx' }), actions())
    expect(items[0]).toMatchObject({ label: 'No Suggestions', enabled: false })
  })

  it('offers Copy for text selected outside a field, and nothing with no selection', () => {
    expect(labels(editMenuTemplate(params({ selectionText: 'a passage' }), actions()))).toEqual(['Copy'])
    expect(editMenuTemplate(params({ selectionText: '  ' }), actions())).toEqual([])
    expect(editMenuTemplate(params(), actions())).toEqual([])
  })

  it('copies a web link whole, and a mail link as its address', () => {
    const run = actions()
    const web = editMenuTemplate(params({ linkURL: 'https://example.com/a' }), run)
    expect(labels(web)).toEqual(['Copy Link'])
    web[0].click?.({} as never, undefined, {} as never)
    expect(run.copyText).toHaveBeenCalledWith('https://example.com/a')
    const mail = editMenuTemplate(params({ linkURL: 'mailto:a@b.co', selectionText: 'a@b.co' }), run)
    expect(labels(mail)).toEqual(['Copy', '—', 'Copy Link'])
    mail[2].click?.({} as never, undefined, {} as never)
    expect(run.copyText).toHaveBeenLastCalledWith('a@b.co')
    editMenuTemplate(params({ linkURL: 'mailto:a@b.co?subject=Hi' }), run)[0].click?.({} as never, undefined, {} as never)
    expect(run.copyText).toHaveBeenLastCalledWith('a@b.co')
    editMenuTemplate(params({ linkURL: 'sms:+15551234?body=Hey' }), run)[0].click?.({} as never, undefined, {} as never)
    expect(run.copyText).toHaveBeenLastCalledWith('+15551234')
    editMenuTemplate(params({ linkURL: 'sms:+15551234&body=Hey' }), run)[0].click?.({} as never, undefined, {} as never)
    expect(run.copyText).toHaveBeenLastCalledWith('+15551234')
    expect(editMenuTemplate(params({ linkURL: 'mailto:?subject=Share' }), run)).toEqual([])
    expect(editMenuTemplate(params({ linkURL: 'conduit-page://x' }), run)).toEqual([])
  })

  it('gives a picture Copy Image, which copies the picture itself, beside a selection and a link', () => {
    const run = actions()
    const picture = editMenuTemplate(params({ mediaType: 'image', hasImageContents: true }), run)
    expect(labels(picture)).toEqual(['Copy Image'])
    picture[0].click?.({} as never, undefined, {} as never)
    expect(run.copyImage).toHaveBeenCalledOnce()
    expect(labels(editMenuTemplate(params({ mediaType: 'image', hasImageContents: true, selectionText: 'hi', linkURL: 'https://x.dev' }), run))).toEqual([
      'Copy',
      '—',
      'Copy Image',
      '—',
      'Copy Link'
    ])
    // A picture that hasn't loaded has nothing to copy.
    expect(editMenuTemplate(params({ mediaType: 'image', hasImageContents: false }), run)).toEqual([])
  })
})

describe('the right-click menu in a page of the shared browser', () => {
  // Eric, 2026-11-29: "there's no right-click menu for the user in the browser". The page's menu and the
  // app's text menu were both asked for at one click on a link, a picture, selected text or a field, and
  // two menus at once cancel each other on Windows and Linux. The page now has the one menu, with both in it.
  const page = (over: Partial<Parameters<typeof pageMenuTemplate>[1]> = {}) => ({ bot: 'Furina', linkOpensHere: false, canGoBack: true, canGoForward: false, hasAddress: true, ...over })
  const run = () => ({ ...actions(), openLink: vi.fn(), ask: vi.fn(), back: vi.fn(), forward: vi.fn(), reload: vi.fn(), openOutside: vi.fn() })

  it('gives a bare spot of the page Ask and the page’s own commands', () => {
    const did = run()
    const items = pageMenuTemplate(params(), page(), did)
    expect(labels(items)).toEqual(['Ask Furina About This Page', '—', 'Back', 'Forward', 'Reload', '—', 'Open in Browser'])
    expect(items.find(i => i.label === 'Forward')?.enabled).toBe(false)
    items.find(i => i.label === 'Ask Furina About This Page')?.click?.({} as never, undefined as never, {} as never)
    expect(did.ask).toHaveBeenCalledWith({})
  })

  // Eric, 2026-11-30: "i can't even figure out how to mark something". Mark has a way in where he looked for one.
  it('offers Mark This under Ask where the page can be marked', () => {
    const did = { ...run(), mark: vi.fn() }
    const items = pageMenuTemplate(params(), page({ canMark: true }), did)
    expect(labels(items)).toEqual(['Ask Furina About This Page', 'Mark This for Furina', '—', 'Back', 'Forward', 'Reload', '—', 'Open in Browser'])
    items.find(i => i.label === 'Mark This for Furina')?.click?.({} as never, undefined as never, {} as never)
    expect(did.mark).toHaveBeenCalledTimes(1)
    expect(did.ask).not.toHaveBeenCalled()
    // On a link, a picture or selected words too, each under its own Ask.
    expect(labels(pageMenuTemplate(params({ linkURL: 'https://example.com/a' }), page({ canMark: true }), did))).toContain('Mark This for Furina')
    // Not where the bar has no Mark (an older plugin, a page Hermes drew), nor where nothing takes an Ask.
    expect(labels(pageMenuTemplate(params(), page(), did))).not.toContain('Mark This for Furina')
    expect(labels(pageMenuTemplate(params(), page({ bot: undefined, canMark: true }), did))).not.toContain('Mark This for Furina')
    expect(labels(pageMenuTemplate(params(), page({ canMark: true }), run()))).not.toContain('Mark This for Furina')
  })

  it('gives a link its tab, Ask and Copy Link in one menu', () => {
    const did = run()
    const items = pageMenuTemplate(params({ linkURL: 'https://example.com/a' }), page({ linkOpensHere: true }), did)
    expect(labels(items)).toEqual(['Open Link in New Tab', '—', 'Ask Furina About This Link', '—', 'Copy Link', '—', 'Back', 'Forward', 'Reload', '—', 'Open in Browser'])
    items.find(i => i.label === 'Open Link in New Tab')?.click?.({} as never, undefined as never, {} as never)
    items.find(i => i.label === 'Copy Link')?.click?.({} as never, undefined as never, {} as never)
    expect(did.openLink).toHaveBeenCalledWith('https://example.com/a')
    expect(did.copyText).toHaveBeenCalledWith('https://example.com/a')
    // A link the page couldn't follow in place (a file, the app's own pages) gets no tab.
    expect(labels(pageMenuTemplate(params({ linkURL: 'file:///etc/hosts' }), page(), run()))).not.toContain('Open Link in New Tab')
  })

  it('asks about the selection before a picture or a link, and copies it', () => {
    const did = run()
    const items = pageMenuTemplate(params({ selectionText: ' the price ', linkURL: 'https://example.com/a' }), page(), did)
    expect(labels(items).slice(0, 3)).toEqual(['Ask Furina About This', '—', 'Copy'])
    items[0]?.click?.({} as never, undefined as never, {} as never)
    expect(did.ask).toHaveBeenCalledWith({ selection: 'the price' })
  })

  it('gives a picture Ask, Copy Image and its address', () => {
    const did = run()
    const items = pageMenuTemplate(params({ mediaType: 'image', hasImageContents: true, srcURL: 'https://example.com/p.png' }), page(), did)
    expect(labels(items)).toEqual(['Ask Furina About This Picture', '—', 'Copy Image', 'Copy Picture Address', '—', 'Back', 'Forward', 'Reload', '—', 'Open in Browser'])
    items.find(i => i.label === 'Copy Picture Address')?.click?.({} as never, undefined as never, {} as never)
    expect(did.copyText).toHaveBeenCalledWith('https://example.com/p.png')
    expect(did.ask).not.toHaveBeenCalled()
  })

  it('gives a text field spelling and the edit commands, as every other field in the app has', () => {
    const items = pageMenuTemplate(params({ isEditable: true, misspelledWord: 'teh', dictionarySuggestions: ['the'] }), page(), run())
    expect(labels(items)).toEqual(['Ask Furina About This Page', '—', 'the', 'Add to Dictionary', '—', 'Undo', 'Redo', '—', 'Cut', 'Copy', 'Paste', '—', 'Select All', '—', 'Back', 'Forward', 'Reload', '—', 'Open in Browser'])
  })

  it('leaves Ask out where nothing takes one, and Open in Browser out of a blank tab', () => {
    expect(labels(pageMenuTemplate(params(), page({ bot: undefined, hasAddress: false }), run()))).toEqual(['Back', 'Forward', 'Reload'])
  })
})
