// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { settle } from './hookHarness'
import { namesHostFile } from '../src/renderer/src/state/text'
import { attachmentLimitBytes, joinedWithPaste, pastePreview, restagePaste, setAttachmentLimitMB, stagePaste } from '../src/renderer/src/state/attachments'

vi.mock('../src/renderer/src/gateway', () => ({ gateway: { http: async () => ({}) } }))

beforeEach(() => {
  localStorage.clear()
  document.body.replaceChildren()
  ;(window as unknown as { conduit: unknown }).conduit = {}
})

const LONG = `  \nFirst line of the paste\n${'word '.repeat(700)}`

let chats = 0

async function draw() {
  // Each test's own chat: a draft is kept per chat.
  const focusKey = `chat-paste-${++chats}`
  const path = '../src/renderer/src/components/Composer'
  const { Composer } = (await import(/* @vite-ignore */ path)) as { Composer: unknown }
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  const sent: { text: string; attachments: { pastedText?: string; base64: string }[] }[] = []
  const onSend = vi.fn(async (text: string, attachments: never[]) => {
    sent.push({ text, attachments })
    return true
  })
  const render = (disabled = false) =>
    act(() =>
      root.render(
        createElement(Composer as never, { placeholder: 'Message', running: false, disabled, onSend, onStop: () => undefined, focusKey, canAttach: true } as never)
      )
    )
  render()
  await settle()
  const field = () => host.querySelector<HTMLTextAreaElement>('#composer-input')!
  const type = (el: HTMLTextAreaElement, value: string) =>
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(el, value)
      el.dispatchEvent(new Event('input', { bubbles: true }))
    })
  const paste = (text: string) => {
    const event = new Event('paste', { bubbles: true, cancelable: true }) as Event & { clipboardData: unknown }
    event.clipboardData = { files: [], getData: (kind: string) => (kind === 'text/plain' ? text : '') }
    act(() => field().dispatchEvent(event))
  }
  const chips = () => [...host.querySelectorAll('.staged-chip')]
  // The editor is drawn over the window, on the page.
  const editor = () => document.body.querySelector<HTMLElement>('.pasted-text-editor')
  const area = () => editor()!.querySelector<HTMLTextAreaElement>('textarea')!
  const press = (label: string) => act(() => [...editor()!.querySelectorAll('button')].find(b => b.textContent === label)!.click())
  const open = () => act(() => chips()[0].querySelector<HTMLButtonElement>('.staged-open')!.click())
  return { host, root, render, field, type, paste, chips, editor, area, press, open, sent }
}

describe('a long paste in the composer can be opened and read', () => {
  it('shows its first words on the chip and opens to read without touching the message', async () => {
    const c = await draw()
    c.type(c.field(), 'See below')
    c.paste(LONG)
    await settle()
    expect(c.chips()).toHaveLength(1)
    expect(c.chips()[0].querySelector('.staged-name')?.textContent).toBe('First line of the paste')
    expect(c.chips()[0].querySelector('.staged-open')?.getAttribute('aria-label')).toBe('Pasted text: First line of the paste')
    c.open()
    await settle()
    expect(c.editor()?.getAttribute('role')).toBe('dialog')
    expect(c.area().value).toBe(LONG)
    c.press('Done')
    await settle()
    expect(c.editor()).toBeNull()
    // Read and closed: the paste is still attached, the words typed are as they were.
    expect(c.chips()).toHaveLength(1)
    expect(c.field().value).toBe('See below')
    act(() => c.root.unmount())
  })

  it('keeps edits as the attachment that is sent', async () => {
    const c = await draw()
    c.paste(LONG)
    await settle()
    c.open()
    await settle()
    c.type(c.area(), `Edited start\n${LONG}`)
    // Esc closes it as Done does, keeping the edits.
    act(() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })))
    await settle()
    expect(c.editor()).toBeNull()
    expect(c.chips()[0].querySelector('.staged-name')?.textContent).toBe('Edited start')
    act(() => c.host.querySelector<HTMLButtonElement>('button[aria-label="Send"]')!.click())
    await settle()
    expect(c.sent).toHaveLength(1)
    const file = c.sent[0].attachments[0]
    expect(file.pastedText).toBe(`Edited start\n${LONG}`)
    expect(new TextDecoder().decode(Uint8Array.from(atob(file.base64), ch => ch.charCodeAt(0)))).toBe(`Edited start\n${LONG}`)
    act(() => c.root.unmount())
  })

  it('puts the words back in the message with Paste as text, edits included', async () => {
    const c = await draw()
    c.type(c.field(), 'See below')
    c.paste(LONG)
    await settle()
    c.open()
    await settle()
    c.type(c.area(), 'short now')
    c.press('Paste as text')
    await settle()
    expect(c.editor()).toBeNull()
    expect(c.chips()).toHaveLength(0)
    expect(c.field().value).toBe('See below\n\nshort now')
    act(() => c.root.unmount())
  })

  it('removes a paste whose words were cleared', async () => {
    const c = await draw()
    c.paste(LONG)
    await settle()
    c.open()
    await settle()
    c.type(c.area(), '  \n')
    c.press('Done')
    await settle()
    expect(c.chips()).toHaveLength(0)
    expect(c.field().value).toBe('')
    act(() => c.root.unmount())
  })

  it('opens to read only while the composer takes no changes', async () => {
    const c = await draw()
    c.paste(LONG)
    await settle()
    c.render(true)
    await settle()
    c.open()
    await settle()
    expect(c.area().readOnly).toBe(true)
    expect([...c.editor()!.querySelectorAll('button')].map(b => b.textContent)).toEqual(['Done'])
    act(() => c.root.unmount())
  })
})

// hermes-conduit#5326: a huge paste never fills the message box.
describe('a huge paste in the composer', () => {
  it('goes as one attachment, every character of it, on one line or many', async () => {
    const c = await draw()
    c.type(c.field(), 'See below')
    const line = '{"symbol":"größe 漢 👩‍👩‍👧","offset":4096},'
    const report = line.repeat(Math.ceil(790_608 / line.length))
    const timeline = `${'t'.repeat(46)}\n`.repeat(616)
    c.paste(report)
    c.paste(timeline)
    await settle()
    expect(c.chips()).toHaveLength(2)
    expect(c.field().value).toBe('See below')
    act(() => c.host.querySelector<HTMLButtonElement>('button[aria-label="Send"]')!.click())
    await settle()
    const words = c.sent[0].attachments.map(a => new TextDecoder().decode(Uint8Array.from(atob(a.base64), ch => ch.charCodeAt(0))))
    expect(words[0] === report).toBe(true)
    expect(words[1] === timeline).toBe(true)
    act(() => c.root.unmount())
  })

  it('is left out with a notice over the attachment limit, the message as it was', async () => {
    setAttachmentLimitMB(8)
    const c = await draw()
    c.type(c.field(), 'See below')
    c.paste('x'.repeat(attachmentLimitBytes() + 3))
    await settle()
    expect(c.field().value.length).toBe('See below'.length)
    expect(c.chips()).toHaveLength(0)
    expect(c.host.querySelector('.composer-notice')?.textContent).toContain('Pasted text is larger than the 8 MB attachment limit.')
    // One that fits goes in as ever, and the notice goes.
    c.paste(LONG)
    await settle()
    expect(c.chips()).toHaveLength(1)
    expect(c.host.querySelector('.composer-notice')).toBeNull()
    act(() => c.root.unmount())
  })

  it('leaves a short one to the field', async () => {
    const c = await draw()
    c.paste('a'.repeat(3000))
    await settle()
    expect(c.chips()).toHaveLength(0)
    act(() => c.root.unmount())
  })
})

describe('a paste’s chip and its way back into the message', () => {
  it('previews the first line that says anything, cut at 80 characters', () => {
    expect(pastePreview('\n\n   hello there  \nmore')).toBe('hello there')
    expect(pastePreview('x'.repeat(200))).toBe(`${'x'.repeat(80)}…`)
    expect(pastePreview(' \n ')).toBe('')
  })

  it('restages edited words under the same id and name', () => {
    const paste = stagePaste('a'.repeat(4000), 'p1')
    const edited = restagePaste(paste, 'héllo')
    expect(edited.id).toBe('p1')
    expect(edited.name).toBe(paste.name)
    expect(edited.pastedText).toBe('héllo')
    expect(edited.size).toBe(6)
    expect(new TextDecoder().decode(Uint8Array.from(atob(edited.base64), c => c.charCodeAt(0)))).toBe('héllo')
  })

  it('joins after what was typed, on a line of its own, as the phone does', () => {
    expect(joinedWithPaste('', 'paste')).toBe('paste')
    expect(joinedWithPaste('  \n', 'paste')).toBe('paste')
    expect(joinedWithPaste('typed', 'paste')).toBe('typed\n\npaste')
    expect(joinedWithPaste('typed\n', 'paste')).toBe('typed\n\npaste')
    expect(joinedWithPaste('typed', '')).toBe('typed')
  })
})

it('opens a sent file from the host only when its reference is a path', () => {
  expect(namesHostFile('/home/me/.hermes/uploads/pasted_content_2026-12-09_03-00-00-000_00ab12.txt')).toBe(true)
  expect(namesHostFile('.hermes/attachments/notes.txt')).toBe(true)
  expect(namesHostFile('C:\\Users\\me\\notes.txt')).toBe(true)
  expect(namesHostFile('notes.txt')).toBe(false)
})
