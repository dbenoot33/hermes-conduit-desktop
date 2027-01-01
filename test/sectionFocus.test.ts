// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { usePanelFocus, useSectionFocus, useWorkWayBack } from '../src/renderer/src/state/sectionFocus'

/** Where the keyboard goes when what had it is put away: another section, a closed side panel, Back from a workstream. */

let root: Root
let way: ReturnType<typeof useWorkWayBack>

function Screen({ section, panel }: { section: string; panel: boolean }) {
  useSectionFocus(section)
  usePanelFocus(panel)
  way = useWorkWayBack()
  return null
}
const draw = (section: string, panel = false) => act(() => root.render(createElement(Screen, { section, panel })))
const wait = () => act(async () => void (await new Promise(done => setTimeout(done, 5))))
const el = (id: string) => document.getElementById(id)!

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  document.body.innerHTML =
    '<main class="chat" aria-label="Herta"><a id="link" href="#">W2</a><div class="composer-wrap"><textarea id="box" aria-label="Message"></textarea></div></main>' +
    '<aside class="work-panel"><button id="tab">Work</button><button id="w1" class="work-card-head">W1</button><button id="w2" class="work-card-head">W2</button></aside><button id="gone">x</button><div id="at"></div>'
  root = createRoot(el('at'))
  draw('chats', true)
})
afterEach(() => {
  act(() => root.unmount())
  document.body.innerHTML = ''
})

it('Back from a workstream goes to the card or link it was opened from, and each time to its own', async () => {
  for (const from of ['w2', 'link']) {
    el(from).focus()
    way.opened()
    ;(document.activeElement as HTMLElement).blur()
    way.back()
    await wait()
    expect(document.activeElement?.id).toBe(from)
  }
  // Opened with nothing holding the keyboard, or from something gone since: the list's first card, not an earlier one.
  ;(document.activeElement as HTMLElement).blur()
  way.opened()
  way.back()
  await wait()
  expect(document.activeElement?.id).toBe('w1')
})

it('a side panel closed from inside gives the keyboard to the message box, and takes it from nothing else', async () => {
  el('gone').focus()
  el('gone').remove()
  draw('chats', false)
  await wait()
  expect(document.activeElement?.id).toBe('box')
  draw('chats', true)
  el('link').focus()
  draw('chats', false)
  await wait()
  expect(document.activeElement?.id).toBe('link')
})

it('a section with no message box gets the keyboard itself', async () => {
  el('box').focus()
  document.querySelector('main')!.outerHTML = '<main id="settings" aria-label="Settings"></main>'
  draw('settings', true)
  await wait()
  expect(document.activeElement?.id).toBe('settings')
})

it('with no card left in the list, Back goes to the panel’s first button', async () => {
  for (const card of document.querySelectorAll('.work-card-head')) card.remove()
  way.opened()
  way.back()
  await wait()
  expect(document.activeElement?.id).toBe('tab')
})

it('the main window and a chat’s own window both go back this way', () => {
  for (const file of ['App.tsx', 'components/ChatScreen.tsx']) {
    const source = readFileSync(join(__dirname, '../src/renderer/src', file), 'utf8')
    expect(source.match(/workWay\.opened\(\)/g)?.length, file).toBe(2)
    expect(source.match(/workWay\.back\(\)/g)?.length, file).toBe(1)
    expect(source, file).toMatch(/usePanelFocus\(!!shownTab/)
  }
})
