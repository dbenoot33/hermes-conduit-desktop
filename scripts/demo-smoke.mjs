#!/usr/bin/env node
/**
 * Clicks through the website demo (`pnpm build:demo`, out/demo) in Chromium:
 * the bots draw, a typed message gets its streamed reply and card, and the
 * task board, Pulse, Artifacts, Settings and a call each open, with no error
 * on the page. CI runs it on every PR, so a change that breaks the demo
 * fails there and not on hermesconduit.app.
 *
 *   pnpm build:demo && node scripts/demo-smoke.mjs [--shots dir]
 *
 * CHROMIUM_PATH points at another Chromium than Playwright's own. DEMO_AT runs
 * the page at another time (an ISO date, such as 2026-12-10T00:00:05Z: the
 * demo's counts change just after midnight UTC, which once broke main).
 */
import { join, resolve } from 'node:path'
import { chromium } from 'playwright'
import { serveDemo } from './demo-server.mjs'

const shotsAt = process.argv.indexOf('--shots')
const shots = shotsAt > 0 ? resolve(process.argv[shotsAt + 1]) : null

// DEMO_AT is read before anything starts, so a bad one leaves no browser or server behind.
const at = process.env.DEMO_AT ? new Date(process.env.DEMO_AT) : null
if (at && (!/^\d{4}-\d{2}-\d{2}T/.test(process.env.DEMO_AT) || Number.isNaN(at.getTime()))) {
  console.error(`DEMO_AT isn't an ISO date and time (such as 2026-12-10T00:00:05Z): ${process.env.DEMO_AT}`)
  process.exit(2)
}

const { url, close } = await serveDemo()

const browser = await chromium.launch(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {})
const page = await browser.newPage({ viewport: { width: 1280, height: 820 } })
const problems = []
if (at) {
  await page.clock.install({ time: at })
  await page.clock.resume()
}
page.on('pageerror', e => problems.push(`page error: ${e.message}`))
page.on('console', m => m.type() === 'error' && !/Failed to load resource/.test(m.text()) && problems.push(`console error: ${m.text()}`))
page.on('response', r => r.status() >= 400 && problems.push(`${r.status()} for ${r.url()}`))

let step = 0
async function check(name, run) {
  step++
  try {
    await run()
    console.log(`ok ${step} ${name}`)
  } catch (e) {
    problems.push(`${name}: ${e.message.split('\n')[0]}`)
    console.log(`not ok ${step} ${name}`)
  }
  if (shots) await page.screenshot({ path: join(shots, `${String(step).padStart(2, '0')}.png`) })
}
const see = (text, timeout = 8000) => page.getByText(text, { exact: false }).first().waitFor({ timeout })
const rail = name => page.locator(`nav button[aria-label^="${name}"]`).first().click()

if (shots) await import('node:fs/promises').then(fs => fs.mkdir(shots, { recursive: true }))
await page.goto(url)

await check('the bots and the Bot Chat draw', async () => {
  for (const bot of ['Hermes', 'Atlas', 'Forge', 'Juniper']) await see(bot)
  await see('Good morning! Three things')
})
await check('a workstream in the Work panel keeps the chat screen, its tasks line above the composer', async () => {
  await rail('Bots')
  await page.locator('button[aria-label^="Show side panel"]').first().click()
  await page.getByRole('button', { name: /^W1/ }).first().click()
  const pane = page.locator('aside.beside-chat')
  await pane.getByText('Conduit work progress', { exact: false }).first().waitFor({ timeout: 8000 })
  const dock = pane.locator('.plan-dock')
  await dock.waitFor()
  await dock.getByText('1 of 3', { exact: false }).first().waitFor()
  const composer = pane.locator('.composer-wrap')
  await composer.waitFor()
  // The tasks line sits above the pane's composer, as in the chat column.
  const above = await dock.evaluate((el, other) => !!(el.compareDocumentPosition(other) & Node.DOCUMENT_POSITION_FOLLOWING), await composer.elementHandle())
  if (!above) throw new Error('the tasks line is not above the composer')
  // Back returns to the work list.
  await pane.getByRole('button', { name: 'Back' }).click()
  await page.getByRole('button', { name: /^W1/ }).first().waitFor()
  await page.locator('button[aria-label^="Hide side panel"]').first().click()
})
await check('coming back to a bot with a workstream open beside its chat leaves the window where it is', async () => {
  const bot = name => page.locator('.bot-side-bot', { hasText: name }).first()
  const pane = page.locator('aside.beside-chat')
  await page.locator('button[aria-label^="Show side panel"]').first().click()
  await page.getByRole('button', { name: /^W1/ }).first().click()
  await pane.locator('textarea').waitFor()
  // Every frame's place of the rail: its panel slides in, with its message box focused, and nothing else moves.
  await page.evaluate(() => {
    const rail = document.querySelector('nav')
    window.__railAt = new Set()
    const look = () => {
      window.__railAt.add(Math.round(rail.getBoundingClientRect().x))
      window.__railLook = requestAnimationFrame(look)
    }
    look()
  })
  for (let i = 0; i < 3; i++) {
    await bot('Atlas').click()
    await pane.waitFor({ state: 'detached' })
    await page.waitForTimeout(400)
    await bot('Hermes').click()
    await pane.locator('textarea').waitFor()
    await page.waitForTimeout(400)
  }
  const places = await page.evaluate(() => {
    cancelAnimationFrame(window.__railLook)
    return [...window.__railAt]
  })
  if (places.length !== 1) throw new Error(`the rail moved with the side panel: x was ${places.join(', ')}`)
  await pane.getByRole('button', { name: 'Back' }).click()
  await page.locator('button[aria-label^="Hide side panel"]').first().click()
})
await check('a typed message streams its reply and card', async () => {
  await page.locator('textarea').first().click()
  await page.keyboard.type('Plan a day trip for Saturday')
  await page.keyboard.press('Enter')
  await see('Saturday by the coast', 15000)
  await see('Want me to put it in your calendar', 15000)
})
await check('selecting text in a reply offers quick reply: Enter accumulates and Cmd/Ctrl+Enter sends right away', async () => {
  // Wait for the previous turn's streamed reply to finish so auto-scroll doesn't move the selection.
  await page.locator('button[aria-label="Send"]').waitFor({ timeout: 15000 })
  const para = page.locator('.assistant p', { hasText: 'Saturday looks perfect' }).first()
  await para.waitFor()
  // Double-click selects a word and shows the floating pill.
  const box = await para.boundingBox()
  if (!box) throw new Error('reply paragraph has no bounding box')
  await page.mouse.dblclick(box.x + 24, box.y + 10)
  const pill = page.locator('.selection-reply-pill')
  await pill.waitFor()
  if (shots) await page.screenshot({ path: join(shots, 'selection-quick-reply-pill.png') })
  // Clicking Reply opens the inline quick-reply popover right at the selection.
  await pill.getByRole('button', { name: 'Reply to selection' }).click()
  const popover = page.locator('.selection-reply-popover')
  await popover.waitFor()
  await page.keyboard.type('Tell me more about this')
  if (shots) await page.screenshot({ path: join(shots, 'selection-quick-reply-popover.png') })
  // Enter accumulates the quote + comment to the composer.
  await page.keyboard.press('Enter')
  await popover.waitFor({ state: 'detached' })
  await page.locator('.quote-chip').first().waitFor()
  if (shots) await page.screenshot({ path: join(shots, 'selection-quick-reply-accumulated.png') })
  // Triple-click selects the whole paragraph, opens Reply, and Ctrl+Enter sends right away.
  const box2 = await para.boundingBox()
  if (!box2) throw new Error('reply paragraph has no bounding box after quote chip')
  await page.mouse.click(box2.x + 80, box2.y + 10, { clickCount: 3 })
  await pill.waitFor()
  await pill.getByRole('button', { name: 'Reply to selection' }).click()
  await popover.waitFor()
  await page.keyboard.type('Yes, add it to my calendar!')
  await page.keyboard.press('Control+Enter')
  await popover.waitFor({ state: 'detached' })
  await page.locator('.quoted-part').first().waitFor({ timeout: 8000 })
  if (shots) await page.screenshot({ path: join(shots, 'selection-quick-reply-sent.png') })
})
await check('the chat list opens a chat with its card', async () => {
  await rail('Chats')
  // A day and two hours old: just after midnight that's two days back, in
  // Previous 7 days, which starts folded.
  await page.getByText(/^(Today|Yesterday|Previous 7 days)$/).first().waitFor()
  const ebikes = page.getByText('Compare e-bikes', { exact: false }).first()
  if (!(await ebikes.isVisible())) await page.getByText('Previous 7 days', { exact: true }).first().click()
  await ebikes.click()
  await see('Three commuters for a hilly 12 km')
})
await check('the task board draws its lanes', async () => {
  await rail('Tasks')
  await see('Draft the Q3 newsletter')
  await see('Renew car insurance')
})
await check('Pulse shows its cards', async () => {
  await rail('Pulse')
  await see('Tables for two at 20:30')
})
await check('Artifacts lists the shared links', async () => {
  await rail('Artifacts')
  await see('Lisbon tram 28 guide')
})
await check('Settings opens', async () => {
  await rail('Settings')
  await see('Connection')
})
await check('Settings > Updates shows Conduit and Hermes, and Windows & startup and Connection link to it', async () => {
  const open = name => page.getByRole('button', { name }).first().click()
  await open('Windows & startup')
  await page.getByRole('button', { name: 'Open Updates' }).click()
  await see('Conduit for desktop')
  await see('Up to date')
  await open('Connection')
  await see('Hermes updates are on the Updates page.')
  await page.getByRole('button', { name: 'Open Updates' }).click()
  await see('Installed')
})
await check('Conduit Studio, off in the demo (no computer to run it): not on the rail, and its switch is in Settings > Browser & this computer', async () => {
  if (await page.locator('nav button[aria-label^="Studio"]').count()) throw new Error('Studio is on the rail while its mode is off')
  await page.getByRole('button', { name: 'Browser & this computer' }).first().click()
  await see('Conduit Studio')
  await see('Use Conduit Studio')
})
await check('a call hears the made-up caller and answers', async () => {
  await rail('Bots')
  await page.locator('button[aria-label^="Voice call"]').first().click()
  await see("What's on my calendar this afternoon?", 15000)
  await see('Two things this afternoon', 15000)
})

// A Hermes Desktop plugin, served only when the address asks for it (demo/plugins/tide-table.js): its page, its
// styles, its settings page, its Appearance card, its theme, its command and its shortcut, in the built app.
await page.goto(`${url}?plugins`)
const backdrop = () => page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--backdrop').trim())
await check('a Hermes Desktop plugin is listed off, and turns on', async () => {
  await see('Hermes')
  await rail('Settings')
  await page.getByRole('button', { name: 'Skills & tools' }).first().click()
  await page.getByRole('tab', { name: 'Plugins' }).first().click()
  const toggle = page.getByRole('switch', { name: 'Run tide-table in Conduit' })
  await toggle.waitFor({ timeout: 15000 })
  if (await toggle.isChecked()) throw new Error('a plugin was on before it was turned on')
  await toggle.click({ force: true })
  await page.locator('nav button[aria-label^="Tide Table"]').first().waitFor()
})
await check('its page draws, styled, and answers a click', async () => {
  await rail('Tide Table')
  await see('Listening for the harbor gauge')
  await see('For default')
  // Tailwind's classes took, inside the plugin's page: the title is the size `text-2xl` gives.
  const size = await page.getByRole('heading', { name: 'Tide table' }).evaluate(el => getComputedStyle(el).fontSize)
  if (size !== '24px') throw new Error(`the page's title is ${size}, so its Tailwind classes did not style it`)
  await page.getByRole('button', { name: 'Mark a tide' }).click()
  await see('Marked 1')
})
await check("its settings page is in Settings, drawn with Hermes Desktop's own controls", async () => {
  await rail('Settings')
  // By the Settings button on its row, then by its place in the sidebar.
  await page.getByRole('button', { name: 'Skills & tools' }).first().click()
  await page.getByRole('tab', { name: 'Plugins' }).first().click()
  await page.locator('.hp-row-settings').first().click()
  await page.locator('[data-tide-settings]').waitFor()
  // The row's ask was taken once: coming back to Settings doesn't open the plugin's page again.
  await rail('Chats')
  await rail('Settings')
  await page.getByRole('heading', { name: 'Skills & tools' }).waitFor()
  if (await page.locator('[data-tide-settings]').count()) throw new Error("coming back to Settings opened the plugin's page again")
  await page.locator('[data-plugin-settings-nav]').getByRole('button', { name: 'Tide Table' }).click()
  await page.locator('[data-tide-settings]').waitFor()
  await page.getByRole('switch', { name: 'Tide alerts' }).click()
  await page.getByRole('button', { name: 'Feet' }).click()
  await page.getByRole('combobox', { name: 'Port' }).click()
  await page.getByRole('option', { name: 'Lighthouse' }).click()
  await page.getByRole('button', { name: 'More' }).click()
  // A menu opens outside the plugin's page, and is styled there too: its panel has the padding `p-1` gives.
  const menu = page.getByRole('menu')
  const padding = await menu.evaluate(el => getComputedStyle(el).paddingTop)
  if (padding !== '4px') throw new Error(`the menu's padding is ${padding}, so a control outside the page is not styled`)
  await page.getByRole('menuitem', { name: 'Recalibrate' }).click()
  await see('Last: Recalibrated')
  await page.getByRole('button', { name: 'About the gauge' }).click()
  // So is a dialog, whose panel carries its classes itself.
  const position = await page.getByRole('dialog').evaluate(el => getComputedStyle(el).position)
  if (position !== 'fixed') throw new Error(`the dialog is ${position}, so its own classes did not style it`)
  await see('Reads the water level every ten minutes.')
  await page.keyboard.press('Escape')
  await page.getByRole('dialog').waitFor({ state: 'detached' })
  // A plugin's button is the size its class gives, not the size Conduit gives every button.
  const size = await page.getByRole('button', { name: 'More' }).evaluate(el => getComputedStyle(el).fontSize)
  if (size !== '12px') throw new Error(`a plugin's button is ${size}, so Conduit's own rules won over its classes`)
  await page.getByRole('button', { name: 'About', exact: true }).click()
  await see('Tide times for the harbor.')
})
await check('its card is at the end of Appearance', async () => {
  await page.getByRole('button', { name: 'Appearance' }).first().click()
  await page.locator('[data-plugin-appearance="tide-table"] [data-tide-look]').waitFor()
  await see('High tides are drawn in the accent color.')
})
await check("its status bar and title bar items are behind a button at the rail's foot", async () => {
  const button = page.locator('[data-plugin-bar]')
  await button.waitFor()
  // The title bar tool's count is on the button.
  if ((await button.locator('.badge').textContent()) !== '2') throw new Error("the rail button doesn't carry the item's count")
  await button.click()
  const list = page.locator('.plugin-bar-list')
  await list.getByRole('button', { name: 'Harbor gauge' }).click()
  await list.getByRole('button', { name: 'Read it now' }).waitFor()
  if (await list.getByText('Never shown').count()) throw new Error('a hidden menu line is listed')
  await list.getByRole('button', { name: 'Next high tide' }).click()
  await see('Listening for the harbor gauge')
  if (await list.isVisible()) throw new Error('the list stayed open after an item was picked')
  await rail('Settings')
  await page.getByRole('button', { name: 'Appearance' }).first().click()
})
await check("its theme recolors Conduit, and Conduit's own look comes back", async () => {
  const own = await backdrop()
  await page.getByRole('button', { name: 'Harbor' }).click()
  const themed = await backdrop()
  if (!['#071a1c', '#eef5f3'].includes(themed)) throw new Error(`the backdrop is ${themed} under the plugin's theme`)
  await page.locator('[data-plugin-themes]').getByRole('button', { name: 'Conduit' }).click()
  if ((await backdrop()) !== own) throw new Error("Conduit's own backdrop did not come back")
})
await check('its command is in Keyboard Shortcuts and its shortcut opens its page', async () => {
  await page.keyboard.press('Control+/')
  const command = page.locator('[data-plugin-commands]').getByRole('button', { name: 'Open Tide Table' })
  await command.waitFor()
  await page.locator('[data-plugin-commands] kbd', { hasText: 'Ctrl+Alt+T' }).waitFor()
  await command.click()
  await see('Listening for the harbor gauge')
  await rail('Chats')
  await page.keyboard.press('Control+Alt+t')
  await see('Listening for the harbor gauge')
})
await check("its pieces sit around the message box and on the chat list's rows", async () => {
  await rail('Chats')
  // Under the composer, and a mark on every chat row.
  await page.locator('[data-plugin-composer="underside"] [data-tide-hint]').first().waitFor()
  if (!(await page.locator('[data-plugin-row="trailing"] [data-tide-tag]').count())) throw new Error('no chat row carries the plugin\'s mark')
  // Its attach entry is a button beside Attach, and puts words in the draft.
  const box = page.locator('textarea').first()
  await page.getByRole('button', { name: 'Insert the next tide' }).first().click()
  if ((await box.inputValue()) !== 'Next high tide: 10:31, 3.1 m.') throw new Error(`the draft is "${await box.inputValue()}" after the plugin's insert`)
  // The box takes the caret a frame after an insert; typing waits for that, as a person's hands would.
  await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))))
  // Its middleware stops one draft, which stays in the box, and rewrites another on its way out.
  await box.fill('!hold')
  await page.keyboard.press('Enter')
  await page.waitForTimeout(400)
  if ((await box.inputValue()) !== '!hold') throw new Error(`a draft the plugin stopped left the box, which holds "${await box.inputValue()}"`)
  await box.fill('tide?')
  await page.keyboard.press('Enter')
  await see('When is the next high tide?')
  if ((await box.inputValue()) !== '') throw new Error('the sent draft stayed in the box')
})
await check("its pane is a tab of the side panel beside a chat", async () => {
  await rail('Chats')
  const panel = page.locator('[data-plugin-pane="tide-table:log"]')
  if (!(await panel.count())) {
    await page.getByRole('button', { name: 'Show side panel' }).first().click()
    await page.getByRole('tab', { name: 'Tide log' }).click()
  }
  await panel.locator('[data-tide-log]').waitFor()
  // `host.paneVisibility` says so to the plugin, and its Tailwind classes took in the panel.
  await see('On screen beside the chat.')
  const size = await panel.getByRole('heading', { name: 'Tide log' }).evaluate(el => getComputedStyle(el).fontSize)
  if (size !== '18px') throw new Error(`the pane's title is ${size}, so its Tailwind classes did not style it`)
  await panel.getByRole('button', { name: 'Add a note' }).click()
  await see('Notes: 1')
  // Another tab takes its place, the pane comes back by its tab, and Close hides the panel.
  await page.getByRole('tab', { name: 'In This Chat' }).click()
  await panel.waitFor({ state: 'detached' })
  await page.getByRole('tab', { name: 'Tide log' }).click()
  await panel.locator('[data-tide-log]').waitFor()
  // Another section covers the chats: the plugin is told its pane is off screen.
  await rail('Settings')
  await page.waitForFunction(() => document.querySelector('[data-tide-log]')?.textContent?.includes('Not on screen.'))
  await rail('Chats')
  await see('On screen beside the chat.')
  await panel.getByRole('button', { name: 'Close' }).click()
  await panel.waitFor({ state: 'detached' })
})
await check("a pane whose plugin is turned off closes, and stays closed when the plugin comes back", async () => {
  const panel = page.locator('[data-plugin-pane="tide-table:log"]')
  await page.getByRole('button', { name: 'Show side panel' }).first().click()
  await page.getByRole('tab', { name: 'Tide log' }).click()
  await panel.waitFor()
  // The switch is named by the plugin's folder until it has run, then by the name it gave.
  const toggle = page.getByRole('switch', { name: /^Run tide.table in Conduit$/i })
  const flip = async () => {
    await rail('Settings')
    await page.getByRole('button', { name: 'Skills & tools' }).first().click()
    await page.getByRole('tab', { name: 'Plugins' }).first().click()
    await toggle.click({ force: true })
  }
  await flip()
  // The chats are held as they were while Settings shows, so the pane is looked for once they are back.
  await rail('Chats')
  await panel.waitFor({ state: 'detached' })
  await flip()
  await page.locator('nav button[aria-label^="Tide Table"]').first().waitFor()
  await rail('Chats')
  await page.locator('textarea').first().waitFor()
  if (await panel.count()) throw new Error('the pane came back unasked when its plugin was turned on again')
})

await browser.close()
close()
if (problems.length) {
  console.error(`\nThe demo has ${problems.length} problem(s):\n${problems.map(p => `- ${p}`).join('\n')}`)
  process.exit(1)
}
console.log('\nThe demo works.')
