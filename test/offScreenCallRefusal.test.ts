import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'

const source = (name: string) => readFileSync(new URL(`../src/renderer/src/${name}`, import.meta.url), 'utf8')

it('re-derives a call’s bot chat from the loaded roster', () => {
  const app = source('App.tsx')
  expect(app).toContain('roster.bots?.some(bot => bot.botChatId === callTarget.id)')
})

it('restores a refused send’s picture and skips the generic line', () => {
  const call = source('components/ChatCall.tsx')
  const body = call.match(/const sayToChat[\s\S]*?return sent !== false/)?.[0] ?? ''
  const refused = body.match(/if \(sent === SEND_REFUSED\) \{[\s\S]*?\n {4}\}/)?.[0] ?? ''
  expect(refused).toContain('restorePicture()')
  expect(refused).toContain('return false')
  expect(refused).not.toContain('tell(')
  // The refusal returns before the generic line.
  expect(body.indexOf('sent === SEND_REFUSED')).toBeLessThan(body.indexOf('That didn’t reach the chat'))
})

it('gives a refused send’s draft back in the composer', () => {
  const composer = source('components/Composer.tsx')
  expect(composer).toContain('if (sendDidNotGo(went)) composerDrafts.giveBack(out.key, sent)')
})

it('uses the shared reset rule at every send site (the main column, a chat window and the side panel)', () => {
  for (const file of ['App.tsx', 'components/ChatScreen.tsx'])
    expect(source(file)).toContain('botChatResetRefused(')
  expect(source('App.tsx')).toContain('return SEND_REFUSED')
})
