import { afterEach, describe, expect, it, vi } from 'vitest'
import type { PendingRequest } from '../src/shared/ipc'
import { answerApproval, answerQuestion, answerWords, delegatedAnswer, isApprove, isDeny, pickedChoices, plainDecision, questionOpen, requestUpdate, severalWaiting, unmarkedAnswer, unmarkedApproval } from '../src/renderer/src/state/liveRequests'

const approval = (id = 'a1'): PendingRequest => ({
  id,
  method: 'approval',
  sessionId: 's',
  params: { description: 'Delete the build folder', command: 'rm -rf build' },
  receivedAt: 0
})
const clarify = (id = 'q1'): PendingRequest => ({
  id,
  method: 'clarify',
  sessionId: 's',
  params: {
    questions: [
      { qid: 'one', question: 'Which city?', choices: ['Paris', 'Rome'] },
      { qid: 'two', question: 'Which toppings?', choices: ['Ham', 'Olives', 'Basil'], multi_select: true }
    ]
  },
  receivedAt: 0
})

function stubConduit(rpc: (method: string, params: Record<string, unknown>) => unknown = () => ({ status: 'ok', remaining: ['two'] })) {
  const conduit = {
    answerRequest: vi.fn(async () => true),
    dismissRequest: vi.fn(async () => undefined),
    rpcOutcome: vi.fn(async (method: string, params: Record<string, unknown>) => ({ ok: true, result: rpc(method, params) }))
  }
  // An answer on Hermes' card asks the waiting lists to read again (issue 1011).
  vi.stubGlobal('window', { conduit, dispatchEvent: () => true })
  return conduit
}

afterEach(() => vi.unstubAllGlobals())

describe('answering the chat by voice', () => {
  it('tells the model what Hermes waits on', () => {
    expect(requestUpdate(approval(), [approval()])).toBe(
      "[Conduit] Hermes needs the user's OK to go on: Delete the build folder (rm -rf build). Tell them what it asks to do and ask whether to allow it once."
    )
    expect(requestUpdate(clarify(), [clarify()])).toBe('[Conduit] Hermes asks the user: Which city? Choices: 1. Paris; 2. Rome. Ask them, then answer with what they say.')
  })

  it('sends the user to the cards when a second approval or question joins one already waiting (#957)', () => {
    const [first, second] = [approval('a1'), approval('a2')]
    expect(requestUpdate(second, [first, second])).toBe(
      "[Conduit] Hermes needs the user's OK to go on: Delete the build folder (rm -rf build). More than one approval is waiting in this chat, so a yes or no can't say which. Tell them what it asks to do and that they answer each on its card in the chat."
    )
    expect(requestUpdate(clarify('q2'), [clarify('q1'), clarify('q2')])).toBe(
      "[Conduit] Hermes asks the user: Which city? More than one question is waiting in this chat, so an answer can't say which. Tell them what it asks and that they answer each on its card in the chat."
    )
    // An approval beside one question is still asked as usual.
    expect(requestUpdate(first, [clarify(), first])).toBe(requestUpdate(first, [first]))
  })

  it('reads choice numbers, and words that are no number as the answer itself', () => {
    const [city, toppings] = [
      { qid: 'one', question: 'q', choices: ['Paris', 'Rome'], multiSelect: false },
      { qid: 'two', question: 'q', choices: ['Ham', 'Olives', 'Basil'], multiSelect: true }
    ]
    expect(pickedChoices('2', city)).toEqual(['Rome'])
    expect(pickedChoices('1, 2', city)).toBeNull()
    expect(pickedChoices('1 and 3', toppings)).toEqual(['Ham', 'Basil'])
    expect(pickedChoices('4', city)).toBeNull()
    expect(pickedChoices('Berlin', city)).toBeNull()
  })

  it("takes an unmarked GPT-Live delegation as the answer while a question waits", () => {
    expect(questionOpen([clarify()])).toBe(true)
    expect(questionOpen([approval()])).toBe(false)
    expect(delegatedAnswer('Answer: 2', 'the second', [clarify()], false)).toBe('2')
    expect(delegatedAnswer('Answer:', ' Rome please ', [clarify()], false)).toBe('Rome please')
    expect(delegatedAnswer('', 'Rome please', [clarify()], true)).toBe('Rome please')
    expect(delegatedAnswer('The user picks Rome', 'Rome', [clarify()], true)).toBe('Rome')
    expect(delegatedAnswer('', 'yes', [approval()], true)).toBeNull()
    expect(delegatedAnswer('', '', [clarify()], true)).toBeNull()
    expect(delegatedAnswer('check the weather', 'check the weather', [], true)).toBeNull()
  })

  it("reads GPT-Live's markers", () => {
    expect(isApprove('Approve: yes')).toBe(true)
    expect(isDeny(' deny:')).toBe(true)
    expect(answerWords('Answer: 2')).toBe('2')
    expect(answerWords('Check my mail')).toBeNull()
  })

  it("answers the chat's approval only with once or deny", async () => {
    const conduit = stubConduit()
    expect(await answerApproval([], 'once')).toMatchObject({ status: 'error' })
    expect(await answerApproval([approval()], 'always')).toMatchObject({ status: 'error' })
    expect(conduit.answerRequest).not.toHaveBeenCalled()
    expect(await answerApproval([clarify(), approval()], 'once')).toMatchObject({ status: 'sent' })
    expect(conduit.answerRequest).toHaveBeenCalledWith('a1', { choice: 'once' })
    conduit.answerRequest.mockResolvedValueOnce(false)
    expect(await answerApproval([approval()], 'deny')).toMatchObject({ status: 'error', error: 'It was already answered somewhere else.' })
  })

  it('locks one question at a time and hands back the next', async () => {
    const locks: Record<string, unknown>[] = []
    const conduit = stubConduit((_m, params) => {
      locks.push(params)
      return { status: 'ok', remaining: locks.length === 1 ? ['two'] : [] }
    })
    const request = clarify('q2')
    const first = await answerQuestion([request], '2')
    expect(first.status).toBe('answered')
    expect(first.next_question).toContain('Which toppings?')
    expect(await answerQuestion([request], '1, 3')).toEqual({ status: 'answered', message: 'Hermes has the answer and goes on.' })
    expect(locks).toEqual([
      { request_id: 'q2', question_id: 'one', answer: 'Rome' },
      { request_id: 'q2', question_id: 'two', answer: ['Ham', 'Basil'] }
    ])
    expect(conduit.dismissRequest).toHaveBeenCalledWith('q2')
    expect(await answerQuestion([request], '1')).toMatchObject({ status: 'error' })
    const other = clarify('q3')
    await answerQuestion([other], 'skip')
    expect(locks.at(-1)).toEqual({ request_id: 'q3', question_id: 'one', answer: null })
  })
})

describe('two approvals or two questions in one chat (#957)', () => {
  // A held shared-browser press asks with Hermes' approval shape, so it waits beside Hermes' own approval.
  const press = approval('conduit-ask-guard1')
  const command = approval('authority-1')

  it('answers neither approval, in either order, and says why', async () => {
    const conduit = stubConduit()
    for (const waiting of [
      [press, command],
      [command, press]
    ]) {
      const result = await answerApproval(waiting, 'once')
      expect(conduit.answerRequest).not.toHaveBeenCalled()
      expect(result.status).toBe('error')
      expect(result.error).toContain('more than one approval is waiting')
      expect(severalWaiting(waiting, 'approval')).toBe(true)
    }
  })

  it('still answers a lone approval beside a question', async () => {
    const conduit = stubConduit()
    expect(await answerApproval([clarify(), command], 'deny')).toMatchObject({ status: 'sent' })
    expect(conduit.answerRequest).toHaveBeenCalledWith('authority-1', { choice: 'deny' })
    expect(severalWaiting([clarify(), command], 'approval')).toBe(false)
  })

  it('answers neither of two open questions', async () => {
    const conduit = stubConduit()
    const waiting = [clarify('q4'), clarify('q5')]
    const result = await answerQuestion(waiting, '2')
    expect(conduit.rpcOutcome).not.toHaveBeenCalled()
    expect(conduit.answerRequest).not.toHaveBeenCalled()
    expect(result.status).toBe('error')
    expect(result.error).toContain('more than one question is waiting')
    expect(severalWaiting(waiting, 'clarify')).toBe(true)
  })

  it('counts only questions still open', async () => {
    stubConduit(() => ({ status: 'ok', remaining: [] }))
    const done = clarify('q6')
    await answerQuestion([done], '1')
    await answerQuestion([done], '1')
    expect(severalWaiting([done, clarify('q7')], 'clarify')).toBe(false)
  })
})

describe('a question beside two approvals (#1017)', () => {
  const press = approval('conduit-ask-guard2')
  const command = approval('authority-2')

  it("doesn't take words that marked nothing as the answer: a yes there likely meant an approval", async () => {
    const conduit = stubConduit()
    const result = await answerQuestion([press, command, clarify('q8')], 'yes', { unmarked: true })
    expect(result.status).toBe('error')
    expect(result.error).toContain('more than one approval is waiting')
    expect(conduit.rpcOutcome).not.toHaveBeenCalled()
    expect(conduit.answerRequest).not.toHaveBeenCalled()
  })

  it('still files an answer the model marked as one, as on the phone', async () => {
    const conduit = stubConduit()
    expect(await answerQuestion([press, command, clarify('q9')], '2')).toMatchObject({ status: 'answered' })
    expect(conduit.rpcOutcome).toHaveBeenCalledTimes(1)
  })

  it('still takes unmarked words beside a lone approval, as before #957', async () => {
    const conduit = stubConduit()
    expect(await answerQuestion([command, clarify('q10')], 'Rome', { unmarked: true })).toMatchObject({ status: 'answered' })
    expect(conduit.rpcOutcome).toHaveBeenCalledTimes(1)
  })
})

describe("the session authority's question (issue 3626)", () => {
  const prompt = (id = 'clr-1'): PendingRequest => ({
    id,
    method: 'clarify',
    sessionId: 's',
    authority: true,
    params: { questions: [{ qid: id, question: 'Which toppings?', choices: ['Ham', 'Olives', 'Basil'], multi_select: true }] },
    receivedAt: 0
  })

  it('is answered whole through the main process, never clarify.lock', async () => {
    const conduit = stubConduit()
    expect(await answerQuestion([prompt()], '1, 3')).toEqual({ status: 'answered', message: 'Hermes has the answer and goes on.' })
    expect(conduit.answerRequest).toHaveBeenCalledWith('clr-1', { answer: ['Ham', 'Basil'] })
    expect(conduit.rpcOutcome).not.toHaveBeenCalled()
  })

  it('says so when Hermes no longer waits for it', async () => {
    const conduit = stubConduit()
    conduit.answerRequest.mockResolvedValueOnce(false)
    expect(await answerQuestion([prompt('clr-2')], 'skip')).toEqual({ status: 'error', error: 'Hermes stopped waiting for this question.' })
    expect(conduit.answerRequest).toHaveBeenCalledWith('clr-2', { answer: '' })
  })
})

describe("a relayed question's card, answered by voice (issue 1011)", () => {
  const relayCard = (): PendingRequest => ({
    id: 'relay-conduit-push-v',
    method: 'clarify',
    sessionId: 's',
    relay: { profile: 'furina', requestId: 'conduit-push-v' },
    params: { questions: [{ qid: 'q0', question: 'Ship it?', choices: ['Yes', 'No'] }] },
    receivedAt: 0
  })
  const stubHttp = (reply: unknown) => {
    const conduit = {
      dismissRequest: vi.fn(async () => undefined),
      httpOutcome: vi.fn(async () => ({ ok: true, result: reply }))
    }
    vi.stubGlobal('window', { conduit, dispatchEvent: () => true })
    return conduit
  }

  it('says Hermes stopped waiting when the plugin no longer does, and does not count the question as answered', async () => {
    stubHttp({ status: 'not_waiting' })
    const card = relayCard()
    expect(await answerQuestion([card], '1')).toEqual({ status: 'error', error: 'Hermes stopped waiting for this question.' })
    expect(questionOpen([card])).toBe(true)
  })

  it('goes on once the plugin took the answer', async () => {
    stubHttp({ status: 'answered', remaining: [] })
    expect(await answerQuestion([relayCard()], '1')).toEqual({ status: 'answered', message: 'Hermes has the answer and goes on.' })
  })
})

describe('a delegation that marks nothing while a question waits (#602, #609)', () => {
  const base = { text: '', said: 'yes', held: false, answers: true, background: false }
  it('answers the question with the user’s words', () => {
    expect(unmarkedAnswer(base, [clarify()])).toBe('yes')
    expect(unmarkedAnswer(base, [approval()])).toBeNull()
  })
  it('leaves the question open while a request waits for the user’s OK: their yes is about the request', () => {
    expect(unmarkedAnswer({ ...base, held: true }, [clarify()])).toBeNull()
    expect(unmarkedAnswer({ ...base, held: true, text: 'Send:' }, [clarify()])).toBeNull()
  })
  it('keeps Call me work and work sent to the background as requests', () => {
    expect(unmarkedAnswer({ ...base, answers: false }, [clarify()])).toBeNull()
    expect(unmarkedAnswer({ ...base, text: 'check the logs in the background', background: true }, [clarify()])).toBeNull()
    // The user's words mentioning the background are still an answer.
    expect(unmarkedAnswer({ ...base, said: 'the job in the background failed' }, [clarify()])).toBe('the job in the background failed')
  })
})

describe('a GA approval answered by the user’s own words (#2057)', () => {
  const base = { text: '', said: 'yes', held: false, answers: true, background: false }
  it('takes a plain yes or no for the waiting approval when the delegation carries no text', () => {
    expect(unmarkedApproval(base, [approval()])).toBe('once')
    expect(unmarkedApproval({ ...base, said: 'No thanks.' }, [approval()])).toBe('deny')
    expect(unmarkedApproval({ ...base, said: 'um, okay' }, [approval()])).toBe('once')
  })
  it('leaves other words, other waits, marked delegations, and held or Call me work alone', () => {
    expect(unmarkedApproval({ ...base, said: 'what does it do?' }, [approval()])).toBeNull()
    expect(unmarkedApproval({ ...base, said: 'no, delete the other one instead' }, [approval()])).toBeNull()
    expect(unmarkedApproval(base, [clarify()])).toBeNull()
    expect(unmarkedApproval(base, [])).toBeNull()
    expect(unmarkedApproval({ ...base, text: 'Approve: yes' }, [approval()])).toBeNull()
    expect(unmarkedApproval({ ...base, held: true }, [approval()])).toBeNull()
    expect(unmarkedApproval({ ...base, answers: false }, [approval()])).toBeNull()
    // Beside a question its unmarked answer goes first (unmarkedAnswer).
    expect(unmarkedApproval(base, [clarify(), approval()])).toBeNull()
  })
  it('is the same plain yes or no Local Live answers approvals with', () => {
    expect(plainDecision('Yes.')).toBe('once')
    expect(plainDecision('Go ahead!')).toBe('once')
    expect(plainDecision('no, delete the other one instead')).toBeNull()
  })
})
