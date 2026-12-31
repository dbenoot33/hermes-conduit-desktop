import { describe, expect, it } from 'vitest'
import { CALL_CONTEXT_CHARACTERS, KeptWords, type CallLine } from '../src/renderer/src/state/keptWords'
import { CALL_CONTEXT_MARKER, modelWords } from '../src/renderer/src/state/requestWords'
import { fitWorkstreamSend } from '../src/renderer/src/state/workstreamCall'
import { cleanUserText } from '../src/renderer/src/state/text'

describe('words of a GPT-Live call Hermes never got', () => {
  it('go with the next request, once', () => {
    const kept = new KeptWords()
    kept.keep('The garden plan:\n raised beds, two metres.')
    const next = kept.take('Save a brief.')
    expect(next.text).toBe(`Save a brief.${CALL_CONTEXT_MARKER}User (handled separately): The garden plan: raised beds, two metres.\n`)
    expect(kept.take('And the roof.').text).toBe('And the roof.')
  })

  it('come back with the request when it is refused, in the order they were said', () => {
    const kept = new KeptWords()
    kept.keep('One.')
    const refused = kept.take('Two.').refused
    kept.keep('Three.')
    refused()
    expect(kept.take('Try again.').text.split('\n').slice(-4)).toEqual([
      'User (handled separately): One.', 'User (handled separately): Two.', 'User (handled separately): Three.', ''
    ])
  })

  it('come back without the request when only that went', () => {
    const kept = new KeptWords()
    kept.keep('One.')
    kept.take('The second one.').leftBehind()
    expect(kept.take('Go.').text).toContain('One.')
    expect(kept.take('Go.').text).toBe('Go.')
  })

  it('leaves out a bare yes, no or wait, but not what comes with it', () => {
    const kept = new KeptWords()
    for (const said of ['Yes.', 'No thanks.', 'Wait.', '']) kept.keep(said)
    expect(kept.take('Go.').text).toBe('Go.')
    kept.keep('Yes, and make it blue.')
    expect(kept.take('Go.').text).toContain('make it blue')
  })

  it("aren't in the chat's bubble or a job's title", () => {
    const kept = new KeptWords()
    kept.keep('Raised beds.')
    const { text } = kept.take('Save a brief.')
    expect(modelWords(text)).toBe('Save a brief.')
    expect(cleanUserText(`(voice) ${text}`).text).toBe('(voice) Save a brief.')
  })
})

describe('the conversation since the last request (Eric, 2026-12-30)', () => {
  const user = (text: string): CallLine => ({ role: 'user', text })
  const voice = (text: string): CallLine => ({ role: 'assistant', text })
  const context = (text: string) => (text.split(CALL_CONTEXT_MARKER)[1] ?? '').split('\n').filter(Boolean)

  it('goes with the next request, both sides, once', () => {
    const kept = new KeptWords()
    const turns = Array.from({ length: 15 }, (_, i) => [user(`Idea ${i}.`), voice(`Thought ${i}.`)]).flat()
    const ask = user('Save a brief.')
    const said = [...Array.from({ length: 15 }, (_, i) => `Idea ${i}.`), 'Save a brief.'].join(' ')
    const lines = context(kept.take(said, [...turns, ask]).text)
    expect(lines).toHaveLength(30)
    expect(lines.slice(0, 2)).toEqual(['User: Idea 0.', 'Assistant: Thought 0.'])
    const later = [...turns, ask, voice('Saved.'), user('And the roof.')]
    expect(context(kept.take('And the roof.', later).text)).toEqual(['Assistant: Saved.'])
    expect(kept.take('Go.', later).text).toBe('Go.')
  })

  it('comes back when the request is refused, or went alone', () => {
    const kept = new KeptWords()
    const turns = [user('Raised beds.'), voice('How many?'), user('Three. Save it.')]
    kept.take('Raised beds. Three. Save it.', turns).refused()
    const retry = kept.take('Try again.', [...turns, user('Try again.')])
    expect(context(retry.text)).toEqual(['User (handled separately): Raised beds.', 'Assistant: How many?', 'User (handled separately): Three. Save it.'])
    retry.leftBehind()
    const next = context(kept.take('Now.', [...turns, user('Try again.')]).text)
    expect(next).toContain('Assistant: How many?')
    expect(next).toContain('User (handled separately): Raised beds.')
  })

  it('says what was kept once when its turn is there too', () => {
    const kept = new KeptWords()
    kept.keep('Did we talk about the garden?')
    expect(context(kept.take('Save it.', [user('Did we talk about the garden?'), user('Save it.')]).text)).toEqual(['User (handled separately): Did we talk about the garden?'])
  })

  it("leaves out the last request's own words when their turn is finished after it went", () => {
    const kept = new KeptWords()
    kept.take('Check the roof.', [])
    expect(kept.take('And the pond.', [user('Check the roof.'), user('And the pond.')]).text).toBe('And the pond.')
  })

  it('keeps the newest of a very long talk, and all that was kept', () => {
    const kept = new KeptWords()
    kept.keep('The very first detail.')
    const turns = Array.from({ length: 100 }, (_, i) => voice(`${i} ${'word '.repeat(100)}`))
    const lines = context(kept.take('Save it.', turns).text)
    expect(lines[0]).toBe('User (handled separately): The very first detail.')
    expect(lines.at(-1)).toMatch(/^Assistant: 99 /)
    expect(lines.slice(1).join('').length).toBeLessThanOrEqual(CALL_CONTEXT_CHARACTERS)
    expect(lines.length).toBeGreaterThan(40)
    // What had no room waits for the next request; what went doesn't go again.
    const next = context(kept.take('Go on.', turns).text)
    expect(next.at(-1)).toBe(`Assistant: ${99 - (lines.length - 1)} ${'word '.repeat(100).trim()}`)
    expect(next).not.toContain(lines.at(-1))
  })

  it('brings the lines a workstream had no room for next time, and only those', () => {
    const kept = new KeptWords()
    kept.keep('Three raised beds.')
    const turns = [voice('How deep?'), voice('And how wide?')]
    kept.take('Save it.', turns).leftBehind(['User (handled separately): Three raised beds.', 'Assistant: How deep?'])
    expect(context(kept.take('Now.', turns).text)).toEqual(['User (handled separately): Three raised beds.', 'Assistant: How deep?'])
    expect(kept.take('Go.', turns).text).toBe('Go.')
  })
})

describe('what a workstream takes', () => {
  it('leaves out the oldest lines past what its send holds, never the request', () => {
    const lines = Array.from({ length: 200 }, (_, i) => `Assistant: ${i} ${'é'.repeat(100)}`)
    const { text: sent, left } = fitWorkstreamSend(`Save it.${CALL_CONTEXT_MARKER}${lines.join('\n')}\n`)
    expect(new TextEncoder().encode(JSON.stringify({ text: sent })).length).toBeLessThan(16 * 1024)
    expect(sent.startsWith(`Save it.${CALL_CONTEXT_MARKER}`)).toBe(true)
    expect(sent).toContain('Assistant: 199 ')
    expect(sent).not.toContain('Assistant: 0 ')
    expect(left[0]).toBe(lines[0]!.trim())
    expect(left).not.toContain(lines.at(-1))
    expect(fitWorkstreamSend('Save it.')).toEqual({ text: 'Save it.', left: [] })

    // Words Hermes never got aren't pushed out by newer talk.
    const unsent = 'User (handled separately): the raised beds'
    const retry = fitWorkstreamSend(`Try again.${CALL_CONTEXT_MARKER}${[unsent, ...lines].join('\n')}\n`).text
    expect(retry.startsWith(`Try again.${CALL_CONTEXT_MARKER}${unsent}\n`)).toBe(true)
    expect(retry.trim().endsWith(lines.at(-1)!)).toBe(true)
    expect(new TextEncoder().encode(JSON.stringify({ text: retry })).length).toBeLessThan(16 * 1024)

    // Two long ones don't fit together: the older waits, a short one goes.
    const long = ['a', 'b'].map(letter => `User (handled separately): ${letter.repeat(8000)}`)
    const both = fitWorkstreamSend(`Try again.${CALL_CONTEXT_MARKER}${[unsent, ...long].join('\n')}\n`)
    expect(both.left).toEqual([long[0]])
    expect(both.text).toContain(`${unsent}\n${long[1]}`)
  })
})
