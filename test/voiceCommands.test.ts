import { describe, expect, it } from 'vitest'
import { parseVoiceAnswer, parseVoiceRequest, yesWord } from '../src/shared/voiceCommands'
import { voiceKeyClashes, voiceYesKey, validAccelerator } from '../src/shared/accelerator'

const kind = (words: string, languages = ['en']) => parseVoiceRequest(words, languages).kind

describe('what a voice request asks for', () => {
  it('scrolls for a whole phrase it knows, in the language spoken', () => {
    expect(parseVoiceRequest('Scroll down.', ['en'])).toEqual({ kind: 'scroll', text: 'scroll down', up: false })
    expect(parseVoiceRequest('scroll up three', ['en'])).toEqual({ kind: 'scroll', text: 'scroll up 3', up: true })
    expect(parseVoiceRequest('Nach oben scrollen!', ['de'])).toEqual({ kind: 'scroll', text: 'scroll up', up: true })
    expect(parseVoiceRequest('下に スクロール。', ['ja'])).toEqual({ kind: 'scroll', text: 'scroll down', up: false })
    // The offline model's own name for Chinese.
    expect(kind('向下 滚动', ['cn'])).toBe('scroll')
    expect(kind('keep scrolling')).toBe('keep')
    expect(parseVoiceRequest('keep scrolling up', ['en'])).toEqual({ kind: 'keep', up: true })
  })

  it('never scrolls for its opposite, or for words around it', () => {
    for (const words of ["don't scroll down", 'Don’t scroll down', 'do not scroll down', 'never scroll up']) expect(kind(words)).toBe('not')
    for (const words of ['scroll down and delete everything', 'tell Anna to scroll down', 'nicht nach unten scrollen']) expect(kind(words, ['de'])).toBe('hermes')
  })

  it('sends every other instant command to Hermes, clicks and app names included', () => {
    for (const words of ['click', 'click delete', 'open safari', 'press enter', 'delete everything']) expect(kind(words)).toBe('hermes')
  })

  it('takes silence and stop for what they are', () => {
    expect(kind(' ... ')).toBe('empty')
    expect(kind('Stop.')).toBe('stop')
    expect(kind('abbrechen', ['de'])).toBe('stop')
  })

  it('takes only a plain yes for a yes', () => {
    expect(parseVoiceAnswer('Yes.', ['en'])).toBe('yes')
    expect(parseVoiceAnswer('ja', ['de'])).toBe('yes')
    expect(parseVoiceAnswer('no', ['en'])).toBe('no')
    expect(parseVoiceAnswer('stop', ['en'])).toBe('no')
    for (const words of ['yes but not today', 'yesterday', 'not yes', '']) expect(parseVoiceAnswer(words, ['en'])).toBeNull()
    for (const language of ['de', 'pt-BR', 'zh-Hant', 'nl']) expect(parseVoiceAnswer(yesWord(language), [language])).toBe('yes')
  })
})

describe('its keys', () => {
  it('asks with the talk key’s modifiers and Enter, never with Enter alone', () => {
    expect(voiceYesKey('Ctrl+Shift+Space')).toBe('Ctrl+Shift+Return')
    expect(voiceYesKey('Ctrl+Shift+Return')).toBe('Ctrl+Shift+Backspace')
    for (const talk of ['F8', 'Ctrl+K']) expect(voiceYesKey(talk)).toBe('Ctrl+Shift+Return')
    expect(validAccelerator(voiceYesKey('F8'))).toBe(true)
  })

  it('leaves screen readers and AltGr their keys', () => {
    expect(voiceKeyClashes('Ctrl+Alt+K')).toBe(true)
    expect(voiceKeyClashes('Ctrl+Insert')).toBe(true)
    expect(voiceKeyClashes('Ctrl+Shift+Space')).toBe(false)
  })
})
