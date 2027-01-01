// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { readFileSync } from 'node:fs'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Bot } from '../src/renderer/src/state/bots'
import { codeBotOver, otherCodeBot } from '../src/renderer/src/state/codeBot'

// Read at run time: the tests' type check has no JSX.
const path = '../src/renderer/src/components/CodeBotPicker.tsx'
const { CodeBotPicker } = await import(/* @vite-ignore */ path)

const bot = (name: string, title = name, previousNames?: string[]) => ({ name, title, previousNames }) as Bot
const bots = [bot('default', 'Hermes'), bot('dev', 'Development'), bot('research', 'Research', ['reader'])]
const over = codeBotOver('https://studio.example', 'eve', 'password', 'dev')

describe('the bot picked in Code', () => {
  it('shows the picked bot only over the chat, dashboard and sign-in it was picked on', () => {
    const choice = { over, profile: 'research' }
    expect(otherCodeBot(choice, over, 'dev', bots)).toBe('research')
    for (const elsewhere of [
      codeBotOver('https://air.example', 'eve', 'password', 'dev'),
      codeBotOver('https://studio.example', 'sam', 'password', 'dev'),
      codeBotOver('https://studio.example', 'eve', 'token', 'dev'),
      codeBotOver('https://studio.example', 'eve', 'password', undefined)
    ]) expect(otherCodeBot(choice, elsewhere, 'dev', bots)).toBeNull()
    expect(otherCodeBot(null, over, 'dev', bots)).toBeNull()
  })

  it("is the chat's own bot again once the picked one is gone, and follows a rename", () => {
    expect(otherCodeBot({ over, profile: 'gone' }, over, 'dev', bots)).toBeNull()
    expect(otherCodeBot({ over, profile: 'reader' }, over, 'dev', bots)).toBe('research')
    // The chat's bot, by its old name too, is no other bot.
    expect(otherCodeBot({ over, profile: 'research' }, over, 'reader', bots)).toBeNull()
    expect(otherCodeBot({ over, profile: 'default' }, over, undefined, bots)).toBeNull()
  })
})

describe('the bot picker in Code', () => {
  let div: HTMLElement
  beforeEach(() => {
    document.body.innerHTML = ''
    div = document.body.appendChild(document.createElement('div'))
  })
  const draw = (props: Record<string, unknown> = {}) => {
    const root = createRoot(div)
    const onPick = vi.fn()
    act(() => root.render(createElement(CodeBotPicker, { bots, hidden: [bot('quiet', 'Quiet')], profile: 'dev', own: 'dev', focused: false, onPick, ...props })))
    const field = div.querySelector('button')!
    const options = () => [...document.querySelectorAll<HTMLButtonElement>('[role="option"]')]
    return { root, onPick, field, options }
  }

  it('names the bot shown and says which one was picked', () => {
    const { root, onPick, field, options } = draw()
    expect(field.getAttribute('aria-label')).toBe('Agent')
    expect(field.textContent).toContain('Development')
    act(() => field.click())
    expect(options().map(o => o.textContent)).toEqual(['Hermes', 'Development', 'Research'])
    act(() => options()[2].click())
    expect(onPick.mock.calls).toEqual([['research']])
    act(() => root.unmount())
  })

  it("lists a hidden bot only while it's the one shown or the chat's", () => {
    const { root, field, options } = draw({ profile: 'quiet' })
    expect(field.textContent).toContain('Quiet')
    act(() => field.click())
    expect(options().map(o => o.textContent)).toEqual(['Hermes', 'Development', 'Research', 'Quiet'])
    act(() => root.unmount())
  })

  it('keeps the way back when the picked bot is the only one the list shows', () => {
    const { root, onPick, field, options } = draw({ bots: [bots[2]], hidden: [bots[1]], profile: 'research' })
    act(() => field.click())
    act(() => options().find(o => o.textContent === 'Development')!.click())
    expect(onPick.mock.calls).toEqual([['dev']])
    act(() => root.unmount())
  })

  it('takes the focus only when a pick drew it', () => {
    const still = draw()
    expect(document.activeElement).not.toBe(still.field)
    act(() => still.root.unmount())
    const picked = draw({ focused: true })
    expect(document.activeElement).toBe(picked.field)
    act(() => picked.root.unmount())
  })

  it("puts the picked bot's terminals in place of the chat's folder", () => {
    const app = readFileSync('src/renderer/src/App.tsx', 'utf8')
    expect(app).toContain('!resumeCode && !codeBot ? (chatFolder')
    expect(app).toContain('profile={codeBot ?? selected.profile}')
    expect(app).toContain('codeBotPicker={codeRoot ? codeBotPicker : undefined}')
  })
})
