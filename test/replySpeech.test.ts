import { describe, expect, it } from 'vitest'
import { PartWords, replyParts, sayable } from '../src/renderer/src/state/replySpeech'
import { addPendingUser, applyEvent, emptyTranscript, type TranscriptState } from '../src/renderer/src/state/transcript'
import { spokenText } from '../src/renderer/src/state/voice'

/** `text` written `step` characters at a time: the pieces to say, in order. */
function pieces(text: string, step = 1): string[] {
  const words = new PartWords()
  const out: string[] = []
  for (let at = step; at < text.length; at += step) out.push(words.next(text.slice(0, at), false))
  out.push(words.next(text, true))
  return out.filter(Boolean)
}
const flat = (text: string) => text.replace(/\s+/g, ' ').trim()

const REPLIES: Record<string, string> = {
  prose: 'It took 3.5 hours. Did it work? Yes! "It did." (Mostly.) See the rest below.',
  marks: 'This is **very. important** and *so is. this*. Use `a. b` or snake_case_name. ~~Not. this~~ either.',
  link: 'Read [the guide. Part 2](https://example.com/a.b?c=d) first. Then https://example.com/x. and go on.',
  list: 'Three things:\n\n1. Milk. Two litres.\n2. Eggs\n- Bread\n* Butter. Salted.\n\nThat is all.',
  code: 'Run this.\n\n```sh\necho "One. Two. Three."\n\nls. \n```\n\nThen restart it.',
  tilde: 'Here.\n~~~\nsecret. words.\n~~~\nDone. Really.',
  table: 'The sizes. Look:\n\n| Disk | Use |\n|---|---|\n| One. A | 40% |\n| Two | 9% |\n\nNothing is full.',
  heading: '# The plan. Part one\n\nWe start. Now.\n\n> Quoted. Words.\n\nEnd.',
  page: 'A page for you.\n\n<div class="a">\n<p>Hidden. words.</p>\n</div>\n\nOpen it. Enjoy.',
  card: 'A card.\n\n```ui\n<Card title="Dinner. Tonight">\n<Text>Hidden. words.</Text>\n</Card>\n```\n\nTell me. Please.',
  tag: 'Press <kbd title="a. b">Enter</kbd> now. Then wait.',
  chinese: '备份完成了。一个文件被锁定！要重试吗？“好的。”再见。',
  windows: 'One line.\r\nAnother one. And more.\r\n\r\nThe end.',
  unclosed: 'It is 5 * 3. A lone ` mark. Then more. And [a bracket. Still. open'
}

describe('a reply said as it is written', () => {
  it.each(Object.keys(REPLIES))('says the words of the finished reply, once and in order: %s', name => {
    const text = REPLIES[name]!
    for (const step of [1, 2, 7, 40, 1000]) {
      // Hermes strips a lone mark itself, so only the words are compared.
      const words = (said: string) => flat(said.replace(/[*_`~]/g, ''))
      expect(words(pieces(text, step).join(''))).toBe(words(spokenText(text)))
    }
  })

  it("never says half of a code block, a page, a card or a mark's words", () => {
    for (const name of ['code', 'page', 'card']) expect(pieces(REPLIES[name]!).join('')).not.toMatch(/Hidden|echo|Two\. Three/)
    expect(pieces(REPLIES.marks!)[0]).toBe('This is very. important and so is. this. ')
  })

  it('says a sentence once the space after it comes, and keeps a number or a list mark whole', () => {
    expect(sayable('It took 3.')).toBe(0)
    expect(sayable('It took 3.5 hours.')).toBe(0)
    expect(sayable('It took 3.5 hours. A')).toBe('It took 3.5 hours.'.length)
    expect(sayable('1. Milk')).toBe(0)
    expect(sayable('Milk\nEg')).toBe('Milk'.length)
    expect(sayable('```\ncode\n``')).toBe(0)
    expect(sayable('A ::richui{id="a. b')).toBe(0)
  })

  it("leaves out a model's own thinking left in its words, closed or not", () => {
    expect(flat(pieces('<think>Private. Thoughts.</think>\nHello there. Bye.').join(''))).toBe('Hello there. Bye.')
    expect(pieces('Hello there.\n<think>Private. Thoughts. On and on').join('')).not.toContain('Private')
    expect(flat(pieces('The `<think>` tag. It hides words.').join(''))).toContain('It hides words.')
  })

  it('goes on past words held back or respaced meanwhile, and says the rest as written when they change', () => {
    const words = new PartWords()
    expect(words.next('One done. Two', false)).toBe('One done. ')
    expect(words.next('One', false)).toBe('')
    expect(words.next('One  done.\nTwo done. Th', false)).toBe('Two done. ')
    expect(words.next('Something else entirely.', true)).toBe('Th')
  })
})

describe('the rows of a reply', () => {
  const run = (...events: [string, Record<string, unknown>?][]): TranscriptState =>
    events.reduce((state, [type, payload = {}]) => applyEvent(state, { type, payload }), addPendingUser(emptyTranscript, 'hello'))
  const parts = (state: TranscriptState) => replyParts(state.items, state.items.find(item => item.kind === 'user')!.key)

  it('are cut where thinking or a tool comes between, and hold neither', () => {
    const state = run(['message.start'], ['reasoning.delta', { text: 'Hm.' }], ['message.delta', { text: 'Checking.' }],
      ['tool.start', { tool_id: 'a', name: 'terminal', context: 'ls' }], ['message.delta', { text: 'Done' }])
    expect(parts(state)).toEqual([{ text: 'Checking.', closed: true }, { text: 'Done', closed: false }])
  })

  it('go on through a message sent meanwhile', () => {
    let state = run(['message.start'], ['message.delta', { text: 'Hel' }])
    state = applyEvent(addPendingUser(state, 'wait'), { type: 'message.delta', payload: { text: 'lo there.' } })
    expect(parts(state)).toEqual([{ text: 'Hello there.', closed: false }])
  })

  it('leave out progress notes and earlier replies', () => {
    const state = run(['message.start'], ['message.delta', { text: 'Now.' }])
    const items = [{ kind: 'assistant' as const, key: 'old', text: 'Earlier.', streaming: false }, ...state.items]
    items.splice(2, 0, { kind: 'assistant', key: 'note', commentaryOf: 'x', text: 'A note.', streaming: false })
    expect(replyParts(items, state.items[0]!.key)).toEqual([{ text: 'Now.', closed: false }])
    expect(replyParts(items, 'gone')).toEqual([{ text: 'Now.', closed: false }])
  })
})
