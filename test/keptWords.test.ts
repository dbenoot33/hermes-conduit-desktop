import { describe, expect, it } from 'vitest'
import { KeptWords } from '../src/renderer/src/state/keptWords'
import { CALL_CONTEXT_MARKER, modelWords } from '../src/renderer/src/state/requestWords'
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
