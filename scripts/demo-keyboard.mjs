#!/usr/bin/env node
/**
 * Uses the website demo (`pnpm build:demo`, out/demo) in Chromium by keyboard
 * alone, and fails when a screen reader would hear too much or too little, or
 * when an action leaves the keyboard nowhere. axe reads names and roles in
 * markup (test/accessibilitySetup.ts); this covers what only happens once
 * something is pressed. CI runs it on every PR.
 *
 *   pnpm build:demo && node scripts/demo-keyboard.mjs
 *
 * What it counts as heard is each change inside a live region: what the page
 * offers a screen reader, not the words one speaks. NVDA, JAWS, Narrator and
 * VoiceOver still have to be tried by ear. CHROMIUM_PATH points at another
 * Chromium than Playwright's own.
 */
import { chromium } from 'playwright'
import { serveDemo } from './demo-server.mjs'

const demo = await serveDemo()
const browser = await chromium.launch(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {})
const page = await browser.newPage({ viewport: { width: 1280, height: 820 } })
const problems = []
page.on('pageerror', e => problems.push(`page error: ${e.message}`))

let step = 0
async function check(name, run) {
  step++
  try {
    await run()
    console.log(`ok ${step} ${name}`)
  } catch (e) {
    problems.push(`${name}: ${e.message.split('\n')[0]}`)
    console.log(`not ok ${step} ${name}: ${e.message.split('\n')[0]}`)
  }
}
const expect = (ok, why) => {
  if (!ok) throw new Error(why)
}
const press = async (key, times = 1) => {
  for (let i = 0; i < times; i++) await page.keyboard.press(key)
  await page.waitForTimeout(150)
}
/** The element with the keyboard, as "tag: its name"; "nowhere" when that's the page itself. */
const focus = () =>
  page.evaluate(() => {
    const el = document.activeElement
    if (!el || el === document.body) return 'nowhere'
    const by = el.getAttribute('aria-labelledby')
    const name = el.getAttribute('aria-label') ?? (by ? document.getElementById(by)?.textContent : null) ?? el.getAttribute('placeholder') ?? el.textContent
    return `${el.tagName.toLowerCase()}: ${name?.trim().slice(0, 80)}`
  })
/** What the live regions took in since the last call. */
const heard = () => page.evaluate(() => window.__heard.splice(0))

await page.addInitScript(() => {
  window.__heard = []
  const region = node => {
    for (let el = node.nodeType === 1 ? node : node.parentElement; el; el = el.parentElement) {
      if (el.getAttribute('aria-hidden') === 'true') return null
      const live = el.getAttribute('aria-live')
      if (live) return live === 'off' ? null : el
      if (['alert', 'status', 'log'].includes(el.getAttribute('role'))) return el
      if (el.getAttribute('role') === 'timer') return null
    }
    return null
  }
  new MutationObserver(changes => {
    for (const change of changes)
      for (const node of change.type === 'characterData' ? [change.target] : change.addedNodes) {
        const words = node.textContent?.trim()
        if (words && region(node)) window.__heard.push(words)
      }
  }).observe(document, { subtree: true, childList: true, characterData: true })
})
await page.goto(demo.url)
await page.getByText('Good morning! Three things').first().waitFor()
const box = page.locator('textarea').first()
const ask = list => page.evaluate(requests => window.conduitDemoAsks.set(requests), list)
const chat = 'demo-hermes-botchat'

await check('a streamed reply is heard once, without its tools’ details, and leaves the draft the keyboard', async () => {
  await box.focus()
  await page.waitForTimeout(500)
  await heard()
  await page.keyboard.type('Plan a day trip for Saturday')
  await press('Enter')
  await page.keyboard.type('and a')
  await page.getByText('Want me to put it in your calendar').first().waitFor({ timeout: 25000 })
  await page.waitForTimeout(1500)
  const all = await heard()
  const replies = all.filter(words => words.includes('Want me to put it in your calendar'))
  expect(replies.length === 1, `the reply was offered ${replies.length} times: ${JSON.stringify(all).slice(0, 400)}`)
  expect(all.length <= 4, `${all.length} announcements for one short reply: ${JSON.stringify(all).slice(0, 400)}`)
  expect(!all.some(words => /"query"|Input|Output/.test(words)), `a tool's raw details were announced: ${JSON.stringify(all).slice(0, 400)}`)
  expect((await focus()).startsWith('textarea') && (await box.inputValue()) === 'and a', `the draft lost the keyboard or its words: ${await focus()}`)
  await box.fill('')
})

await check('an approval says itself once, and answering it gives the keyboard back', async () => {
  await box.focus()
  await heard()
  await ask([{ id: 'a1', method: 'approval', sessionId: chat, receivedAt: Date.now(), params: { description: 'Delete the old logs', command: 'rm -r logs' } }])
  await page.locator('.ask').waitFor()
  await page.waitForTimeout(300)
  const said = await heard()
  expect(said.filter(words => words.includes('Delete the old logs')).length === 1, `heard ${JSON.stringify(said)}`)
  expect(!said.some(words => words.includes('rm -r logs')), 'the command itself was announced')
  await press('Tab')
  expect((await focus()) === 'button: Allow once', `the first stop is ${await focus()}`)
  await page.evaluate(() => window.conduitDemoAsks.refuse(true))
  await press('Enter')
  await page.locator('.ask-error').waitFor()
  expect((await heard()).some(words => words.includes('already answered')), 'the refusal was not announced')
  expect((await focus()) === 'button: Allow once', `after a refusal the keyboard is on ${await focus()}`)
  await page.evaluate(() => window.conduitDemoAsks.refuse(false))
  await press('Enter')
  await page.locator('.ask').waitFor({ state: 'detached' })
  await page.waitForTimeout(100)
  expect((await focus()).startsWith('textarea'), `after the answer the keyboard is on ${await focus()}`)
})

await check('a card that comes in while a message is being written leaves the keyboard in it', async () => {
  await box.focus()
  await page.keyboard.type('half a sentence')
  await ask([{ id: 'a2', method: 'approval', sessionId: chat, receivedAt: Date.now(), params: { description: 'Push the branch', command: 'git push' } }])
  await page.locator('.ask').waitFor()
  await page.waitForTimeout(300)
  expect((await heard()).some(words => words.includes('Push the branch')), 'the card was not announced')
  expect((await focus()).startsWith('textarea'), `the keyboard went to ${await focus()}`)
  await ask([])
  await box.fill('')
})

await check('moving to another bot reads none of its history aloud', async () => {
  await page.locator('.bot-side-bot', { hasText: 'Atlas' }).first().focus()
  await heard()
  await press('Enter')
  await page.getByText('four shops every morning').last().waitFor()
  await page.waitForTimeout(800)
  const said = await heard()
  expect(!said.some(words => /Northline|four shops/.test(words)), `heard ${JSON.stringify(said).slice(0, 300)}`)
  expect((await focus()) === 'textarea: Message Atlas…', `the keyboard is on ${await focus()}`)
})

await check('back to Hermes, whose chat and messages are headings to jump between', async () => {
  await page.locator('.bot-side-bot', { hasText: 'Hermes' }).first().focus()
  await press('Enter')
  await page.getByText('Good morning! Three things').first().waitFor()
  const said = await page.locator('main.chat').evaluate(main => ({
    name: main.getAttribute('aria-label'),
    headings: [...main.querySelectorAll('[role="heading"]')].map(el => `${el.getAttribute('aria-level')} ${el.textContent}`)
  }))
  expect(said.name === 'Hermes', `the chat is called ${said.name}`)
  expect(said.headings.includes('3 You') && said.headings.includes('3 Hermes'), `the headings are ${said.headings.join(', ')}`)
})

/** Opens a menu from `button` with Enter, goes through it, and leaves it with Escape. */
async function throughMenu(button) {
  await button.focus()
  const from = await focus()
  await press('Enter')
  const lines = await page.locator('[role="menu"] [role^="menuitem"]:enabled').allInnerTexts()
  expect(lines.length > 1, 'no menu opened')
  const on = async (line, key) => {
    const at = await focus()
    expect(at === `button: ${line.trim()}`, `after ${key} the keyboard is on ${at}, not ${line}`)
  }
  await on(lines[0], 'opening it')
  await press('ArrowDown')
  await on(lines[1], 'Down')
  await press('End')
  await on(lines.at(-1), 'End')
  await press('ArrowDown')
  await on(lines[0], 'Down on the last line')
  await press('Escape')
  expect((await page.locator('[role="menu"]').count()) === 0, 'Escape left the menu open')
  expect((await focus()) === from, `Escape left the keyboard on ${await focus()}, not ${from}`)
}
await check("the chat's menu and a message's menu work by the arrow keys, and Escape goes back to their buttons", async () => {
  await throughMenu(page.locator('main.chat .chat-head-toggle[aria-label="More"]').first())
  await throughMenu(page.locator('.assistant button[aria-haspopup="menu"][aria-label="More"]').last())
})

await check("a menu's second page keeps the keyboard", async () => {
  await page.locator('main.chat .chat-head-toggle[aria-label="More"]').first().focus()
  await press('Enter')
  await press('c')
  expect((await focus()).startsWith('button: Category'), `"c" went to ${await focus()}`)
  await press('Enter')
  expect((await focus()).startsWith('button: ‹ Category'), `inside it the keyboard is on ${await focus()}`)
  await press('Escape')
  expect((await focus()) === 'button: More', `Escape left the keyboard on ${await focus()}`)
})

await check('the suggestions name the choice the keys are on', async () => {
  await box.focus()
  await page.keyboard.type('/')
  const choice = () => box.evaluate(el => document.getElementById(el.getAttribute('aria-activedescendant') ?? '')?.textContent ?? null)
  await page.locator('.slash-suggestions').waitFor()
  const first = await choice()
  await press('ArrowDown')
  const second = await choice()
  expect(first && second && first !== second, `the field names ${first}, then ${second}`)
  await press('Escape')
  expect((await choice()) === null, 'the field still names a choice with the list closed')
  await box.fill('')
})

await check('a workstream opened from the Work panel goes back to its card, and closing the panel to the message box', async () => {
  await page.locator('button[aria-label^="Show side panel"]').first().focus()
  await press('Enter')
  const card = page.getByRole('button', { name: /^W1/ }).first()
  await card.focus()
  const from = await focus()
  await press('Enter')
  const back = page.locator('aside.beside-chat').getByRole('button', { name: 'Back' })
  await back.waitFor()
  await page.waitForTimeout(500)
  await back.focus()
  await press('Enter')
  await page.waitForTimeout(500)
  expect((await focus()) === from, `the keyboard is on ${await focus()}, not ${from}`)
  await page.locator('.work-panel').getByRole('button', { name: /^Close/ }).first().focus()
  await press('Enter')
  await page.waitForTimeout(500)
  expect((await focus()).startsWith('textarea'), `with the panel closed the keyboard is on ${await focus()}`)
})

await check('the introduction to workstreams says itself when asked for, and gives the keyboard back', async () => {
  await page.locator('main.chat .chat-head-toggle[aria-label="More"]').first().focus()
  await press('Enter')
  await press('End')
  await press('Enter')
  await page.locator('.discovery h2').first().waitFor()
  await page.waitForTimeout(400)
  expect((await focus()) === 'section: Discover Workstreams', `the keyboard is on ${await focus()}`)
  await heard()
  await page.getByRole('button', { name: 'Not now' }).focus()
  await press('Enter')
  expect((await heard()).some(words => words.includes('Discover Workstreams')), 'where it went was not announced')
  expect((await focus()).startsWith('textarea'), `after Not now the keyboard is on ${await focus()}`)
})

await check('a section opened by its shortcut has the keyboard', async () => {
  await box.focus()
  await press('Control+,')
  await page.waitForTimeout(300)
  expect((await focus()) === 'main: Settings', `the keyboard is on ${await focus()}`)
  await press('Control+2')
  await page.waitForTimeout(500)
  expect((await focus()).startsWith('textarea'), `back in Chats the keyboard is on ${await focus()}`)
})

const row = page.locator('.chatlist .row-wrap').first()
const rowMenu = row.locator('button[aria-haspopup="menu"][aria-label="More"]')
await check('a chat’s row: its menu, a rename left by Escape, and Delete’s question all give the keyboard back', async () => {
  await throughMenu(rowMenu)
  const pick = async name => {
    await rowMenu.focus()
    await press('Enter')
    await page.getByRole('menuitem', { name }).first().focus()
    await press('Enter')
  }
  await pick(/^Rename/)
  expect((await focus()) === 'input: Rename', `Rename put the keyboard on ${await focus()}`)
  await press('Escape')
  expect(await row.locator('button.row').evaluate(el => el === document.activeElement), `after the rename the keyboard is on ${await focus()}`)
  await pick(/^Delete/)
  const sheet = page.locator('[role="dialog"][aria-modal="true"]')
  await sheet.waitFor()
  const about = await sheet.evaluate(el => (el.getAttribute('aria-describedby') ?? '').split(' ').map(id => document.getElementById(id)?.textContent).join(' '))
  expect(about.includes('cannot be undone'), `the question is described by "${about}"`)
  for (let i = 0; i < 5; i++) {
    await press('Tab')
    expect(await sheet.evaluate(el => el.contains(document.activeElement)), `Tab left the question for ${await focus()}`)
  }
  await press('Escape')
  expect((await focus()) === 'button: More', `after Cancel the keyboard is on ${await focus()}`)
})

await check('Keyboard Shortcuts keeps Tab inside and goes back to the message box', async () => {
  await box.focus()
  await press('Control+/')
  await page.locator('[role="dialog"][aria-modal="true"]').waitFor()
  await press('Tab', 3)
  expect(await page.evaluate(() => !!document.activeElement?.closest('[aria-modal="true"]')), `Tab went to ${await focus()}`)
  await press('Escape')
  expect((await focus()).startsWith('textarea'), `after it the keyboard is on ${await focus()}`)
})

await check('the command palette runs what Enter picks, stays off another sheet and gives the keyboard back', async () => {
  const palette = page.getByRole('dialog', { name: 'Command Palette' })
  await box.focus()
  await press('Control+k')
  await palette.waitFor()
  expect((await focus()).startsWith('input'), `it opened with the keyboard on ${await focus()}`)
  await press('Tab', 3)
  expect(await page.evaluate(() => !!document.activeElement?.closest('[aria-modal="true"]')), `Tab went to ${await focus()}`)
  await press('Escape')
  await palette.waitFor({ state: 'detached' })
  expect((await focus()).startsWith('textarea'), `after Escape the keyboard is on ${await focus()}`)
  await press('Control+k')
  await palette.waitFor()
  // Nothing found is said, and Enter on it does nothing.
  await page.keyboard.type('zzqqxx')
  await palette.getByRole('status').filter({ hasText: 'No matching commands' }).waitFor()
  await press('Enter')
  expect(await palette.isVisible(), 'Enter on no match closed the palette')
  await press('Backspace', 6)
  await page.keyboard.type('keyboard shortcuts')
  await press('Enter')
  const sheet = page.getByRole('dialog', { name: 'Keyboard Shortcuts' })
  await sheet.waitFor()
  expect(await page.evaluate(() => !!document.activeElement?.closest('[aria-modal="true"]')), `the command's sheet left the keyboard on ${await focus()}`)
  // From the shortcut sheet the palette takes its place, so nothing acts behind it.
  await press('Control+k')
  await palette.waitFor()
  await sheet.waitFor({ state: 'detached' })
  await press('Escape')
  await palette.waitFor({ state: 'detached' })
  expect((await focus()).startsWith('textarea'), `after both the keyboard is on ${await focus()}`)
})

await check('selection quick-reply popover traps Tab, closes on Escape, and puts focus in the message box on Enter', async () => {
  const para = page.locator('.assistant p', { hasText: 'Want me to put it in your calendar' }).first()
  await para.scrollIntoViewIfNeeded()
  await para.waitFor()
  const rect = await para.boundingBox()
  if (!rect) throw new Error('reply paragraph has no bounding box')
  await page.mouse.dblclick(rect.x + 40, rect.y + 10)
  const pill = page.locator('.selection-reply-pill')
  await pill.waitFor()
  await pill.getByRole('button', { name: 'Reply to selection' }).click()
  const popover = page.locator('.selection-reply-popover')
  await popover.waitFor()
  expect((await focus()).startsWith('textarea: Comment on selection'), `popover opened with focus on ${await focus()}`)
  await press('Tab', 6)
  expect(await page.evaluate(() => !!document.activeElement?.closest('.selection-reply-popover')), `Tab left quick-reply popover for ${await focus()}`)
  await press('Escape')
  await popover.waitFor({ state: 'detached' })
  expect((await focus()).startsWith('textarea'), `after Escape the keyboard is on ${await focus()}`)
  // Re-open, add a comment, press Enter -> quote accumulates and focus lands in the composer textarea.
  const rect2 = await para.boundingBox()
  if (!rect2) throw new Error('reply paragraph has no bounding box on reopen')
  await page.mouse.dblclick(rect2.x + 40, rect2.y + 10)
  await pill.waitFor()
  await pill.getByRole('button', { name: 'Reply to selection' }).click()
  await popover.waitFor()
  await page.keyboard.type('Quick note')
  await press('Enter')
  await popover.waitFor({ state: 'detached' })
  expect((await focus()).startsWith('textarea'), `after Enter the keyboard is on ${await focus()}`)
  await page.locator('.quote-chip .staged-remove').first().click()
})

await check('a file opened over the window takes the keyboard, keeps Tab in it with its text and controls, and leaves it in the message box', async () => {
  await box.focus()
  const pixel = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='
  const files = [
    { name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('A line of notes\n'.repeat(200)) },
    { name: 'chime.wav', mimeType: 'audio/wav', buffer: Buffer.from('UklGRiQAAABXQVZFZm10IBAAAAABAAEARKwAAIhYAQACABAAZGF0YQAAAAA=', 'base64') },
    { name: 'dot.png', mimeType: 'image/png', buffer: Buffer.from(pixel, 'base64') }
  ]
  await page.locator('.composer-wrap input[type="file"]').first().setInputFiles(files)
  for (const [name, stop] of [['notes.txt', 'pre'], ['chime.wav', 'audio'], ['dot.png', null]]) {
    const chip = page.locator('.staged-chip', { hasText: name }).locator('.staged-open')
    await chip.focus()
    await press('Enter')
    const viewer = page.locator('.file-viewer')
    await viewer.waitFor()
    await page.waitForTimeout(200)
    expect(await viewer.evaluate(el => el === document.activeElement && el.getAttribute('aria-modal') === 'true'), `${name} opened with the keyboard on ${await focus()}`)
    const stops = new Set()
    for (let i = 0; i < 14; i++) {
      await press('Tab')
      const at = await viewer.evaluate(el => (el.contains(document.activeElement) ? document.activeElement.tagName.toLowerCase() : document.activeElement === document.body ? null : 'out'))
      expect(at !== 'out', `Tab left ${name} for ${await focus()}`)
      if (at) stops.add(at)
    }
    expect(stops.has('button') && (!stop || stops.has(stop)), `Tab in ${name} reached only ${[...stops].join(', ')}`)
    if (stop === 'pre') {
      await viewer.locator('pre').focus()
      await press('PageDown')
      await page.waitForTimeout(300)
      expect(await viewer.locator('pre').evaluate(el => el.scrollTop > 0), 'the keys don’t scroll the text')
    }
    await viewer.getByRole('button', { name: 'Done' }).focus()
    await press('Enter')
    await viewer.waitFor({ state: 'detached' })
    expect((await focus()).startsWith('textarea'), `after ${name} the keyboard is on ${await focus()}`)
  }
})

await check("Code's bot picker shows another bot's terminals and keeps the keyboard, there and back", async () => {
  await page.locator('nav button[aria-label^="Code"]').first().focus()
  await press('Enter')
  const field = page.locator('.code-bot button')
  await field.waitFor()
  const own = (await field.innerText()).trim()
  await field.focus()
  for (const [key, back] of [['ArrowDown', false], ['ArrowUp', true]]) {
    await press('Enter')
    await page.locator('[role="listbox"][aria-label="Bot"]').waitFor()
    await press(key)
    await press('Enter')
    await page.waitForTimeout(300)
    const shown = (await field.innerText()).trim()
    expect((shown === own) === back, `the picker shows ${shown}`)
    expect(await field.evaluate(el => el === document.activeElement), `after the pick the keyboard is on ${await focus()}`)
  }
})

await browser.close()
demo.close()
if (problems.length) {
  console.error(`\nThe keyboard check found ${problems.length} problem(s):\n${problems.map(p => `- ${p}`).join('\n')}`)
  process.exit(1)
}
console.log('\nThe demo works by keyboard.')
