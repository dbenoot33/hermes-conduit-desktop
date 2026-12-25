import { describe, expect, it } from 'vitest'
import { DelegatedTurn, directedJobChange, type Dialect } from '../src/renderer/src/state/gptLive'

// Mirror the call's provider boundary: a replay must not even flush an
// open turn; a new id must still reserve fresh words before dispatch.
function call(dialect: Dialect) {
  const turn = new DelegatedTurn()
  const words = { done: '', open: '' }
  return {
    turn,
    input(text: string, at = 0) {
      if (!turn.input(dialect, at)) words.open += text
    },
    finish(text: string) {
      if (!turn.userDone()) {
        words.done = [words.done, text || words.open].join(' ').trim()
        words.open = ''
      }
    },
    delegate(id: string, at = 0) {
      return turn.receiveDelegation(id) ? turn.take(words, dialect, at) : null
    }
  }
}

describe('GPT-Live utterance reservations', () => {
  it('a signalled second utterance beats the spent GA tail and its paraphrased early call uses only fresh words', () => {
    const turn = new DelegatedTurn()
    turn.delegated('ga', 100)
    turn.speechStarted(200)
    expect(turn.waitForWords('early', 'Estimate travel time', 210)).toBe(true)
    expect(turn.input('ga', 250)).toBe(false)
    expect(turn.retry('How long is the route?', 300)).toEqual({ id: 'early', text: '' })
    expect(turn.userDone()).toBe(false)
    expect(turn.retry('How long is the route?', 400)).toBeNull()
  })

  it('ignores an expired speech blip before a fresh exact echo', () => {
    const turn = new DelegatedTurn()
    turn.speechStarted(1)
    expect(turn.waitForWords('echo', 'Check the route', 6000)).toBe(true)
    turn.speechStarted(6100)
    expect(turn.retry('Check the route', 6500)).toEqual({ id: 'echo', text: '' })
  })

  it('expires early calls at a boundary, timeout, reconnect or mismatching final', () => {
    const turn = new DelegatedTurn()
    expect(turn.waitForWords('stale', '', 0)).toBe(false)
    turn.speechStarted(1)
    expect(turn.waitForWords('a', '', 2)).toBe(true)
    turn.speechStarted(3)
    expect(turn.retry('room talk', 4)).toBeNull()
    expect(turn.waitForWords('b', 'send the file', 4)).toBe(true)
    expect(turn.retry('do not send the file', 5)).toBeNull()
    expect(turn.retry('send the file', 6)).toBeNull()
    expect(turn.waitForWords('c', 'send the file', 7)).toBe(true)
    expect(turn.retry('send the file', 6000)).toBeNull()
    expect(turn.waitForWords('d', 'send the file', 6001)).toBe(true)
    turn.reset()
    expect(turn.retry('send the file', 6002)).toBeNull()
  })

  it('keeps the job an early correction names, and only the words the user then says', () => {
    const turn = new DelegatedTurn()
    expect(turn.waitForWords('unheard', 'Job 2: make it Alex', 0)).toBe(false)
    const early = (text: string, said: string) => {
      turn.speechStarted(10)
      expect(turn.waitForWords('a', text, 20)).toBe(true)
      return turn.retry(said, 30)
    }
    expect(early('Job 2: change the name to Alex', 'Actually, make it Alex.')).toEqual({ id: 'a', text: 'Job 2: Actually, make it Alex.' })
    expect(early('Add to job 2: parking', 'Also check parking')).toEqual({ id: 'a', text: 'Add to job 2: Also check parking' })
    // The model's number and wording never stand in for the user's.
    expect(early('Job 2: cancel that', 'Pass the salt')).toBeNull()
    expect(early('Job 2: cancel that', 'Cancel job 1')).toBeNull()
    expect(early('Add to job 2: parking', 'Cancel that')).toBeNull()
    expect(early('Send: the note', 'Yes')).toBeNull()
  })

  it('does not revive search results across speech, timeout or reconnect', () => {
    const turn = new DelegatedTurn()
    const search = turn.generation
    turn.input('frameless')
    turn.foundChats(2, search, 1)
    expect(turn.takeChat('1', 2)).toBe(false)
    turn.foundChats(2, turn.generation, 3)
    expect(turn.takeChat('1', 31_000)).toBe(false)
    turn.foundChats(2, turn.generation, 32_000)
    turn.reset()
    expect(turn.takeChat('1', 32_001)).toBe(false)
  })

  it('reserves all parts before dispatch and rejects fresh ids even long after completion', () => {
    const live = call('frameless')
    live.finish('Which format?')
    live.input('How long is the route?')
    expect(live.delegate('one')).toBe('Which format? How long is the route?')
    live.turn.output('frameless')
    live.input(' Please.', 4_000)
    live.finish('How long is the route? Please.')
    expect(live.delegate('rephrased', 17_000)).toBeNull()
    expect(live.delegate('another', 31_000)).toBeNull()
    live.turn.reset()
    live.input('Which format? How long is the route?')
    expect(live.delegate('one')).toBeNull()
    expect(live.delegate('repeat')).toBe('Which format? How long is the route?')
  })

  it('excludes GA tails, but admits an intentional identical new utterance', () => {
    const live = call('ga')
    live.input('Compare them')
    live.finish('Compare them')
    expect(live.delegate('a')).toBe('Compare them')
    live.input(' now', 150)
    live.finish(' now')
    expect(live.delegate('b')).toBeNull()
    live.turn.output('ga')
    expect(live.delegate('c')).toBeNull()
    live.input('Compare them', 500)
    live.finish('Compare them')
    expect(live.delegate('d')).toBe('Compare them')
  })

  it('does not let a model-supplied target redirect incidental speech', () => {
    for (const words of ['', 'Can you pass the salt?', 'Sam said cancel that', 'Do not cancel that', 'Cancel job 3', 'Job 2 is still running?']) {
      expect(directedJobChange(words, 'job-2', false)).toBe(false)
    }
    expect(directedJobChange('Never mind.', 'job-2', false)).toBe(true)
    expect(directedJobChange('Actually, cancel it please.', 'job-2', false)).toBe(true)
    expect(directedJobChange('Annule cette tâche.', 'job-2', false)).toBe(true)
    expect(directedJobChange('No wait, the door is open', 'job-2', false)).toBe(false)
    expect(directedJobChange('Cancel job 2.', 'job-2', false)).toBe(true)
    expect(directedJobChange('Wait, make it for Alex.', 'job-2', false)).toBe(true)
    expect(directedJobChange('Also ask for a quiet table', 'job-2', true)).toBe(true)
    expect(directedJobChange('Add parking', 'job-2', true)).toBe(true)
    expect(directedJobChange('And parking too.', 'job-2', true)).toBe(true)
    expect(directedJobChange('And include parking too.', 'job-2', true)).toBe(true)
    expect(directedJobChange('And stop it too.', 'job-2', true)).toBe(false)
    expect(directedJobChange('And cancel it too.', 'job-2', true)).toBe(false)
    // Rescheduling verbs in "and … too" are corrections, never additive steers (#2250).
    expect(directedJobChange('And move it to Friday too.', 'job-2', true)).toBe(false)
    expect(directedJobChange('And set it for eight too.', 'job-2', true)).toBe(false)
    expect(directedJobChange('And delay it by an hour too.', 'job-2', true)).toBe(false)
    expect(directedJobChange('And move it to Friday too.', 'job-2', false)).toBe(true)
    expect(directedJobChange('And set it for eight too.', 'job-2', false)).toBe(true)
    expect(directedJobChange('And delay it by an hour too.', 'job-2', false)).toBe(true)
    expect(directedJobChange('And set the job for eight too.', 'job-2', false)).toBe(true)
    expect(directedJobChange('And make it for eight too.', 'job-2', true)).toBe(false)
    expect(directedJobChange('And make it for eight too.', 'job-2', false)).toBe(true)
    // A rescheduling verb without a job object is withheld, not a redirect (review leftover).
    for (const words of ['And bring wine too.', 'And book flights too.', 'And schedule a follow-up too.', "And it's set for eight too."]) {
      expect(directedJobChange(words, 'job-2', true)).toBe(false)
      expect(directedJobChange(words, 'job-2', false)).toBe(false)
    }
    expect(directedJobChange('And include parking too.', 'job-2', false)).toBe(false)
    expect(directedJobChange('And cancel it too.', 'job-2', false)).toBe(true)
    // Model-only changes stay refused without the user's own directed words.
    expect(directedJobChange('Can you pass the salt?', 'job-2', true)).toBe(false)
    expect(directedJobChange('Can you pass the salt?', 'job-2', false)).toBe(false)
  })
})
