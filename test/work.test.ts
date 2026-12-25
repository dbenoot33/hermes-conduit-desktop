import { describe, expect, it } from 'vitest'
import { noteDashboardProfiles, setDashboardProfilesHost } from '../src/renderer/src/state/dashboardProfile'
import { workChat } from '../src/renderer/src/state/workSide'
import { doing, parseItem, parseWork, sections, statusText, workPath, needsYou, sameWork, workTone, manageTitle, handOverCaption, workMenuItems, parseQuestions, questionButtons, questionHeadline, answerRequest, goingAheadText, answersInWords, canDismiss, canAnswerInOwnWords, readWork, forgetHeldSessions, HELD_SESSIONS_MAX } from '../src/renderer/src/state/work'

it('shows managed waits without changing work controls or inferring a turn from late snapshots', () => {
  for (const phase of ['waiting', 'working', 'recovering', 'waiting']) {
    const item = parseItem({ ref: 'W1', kind: 'workstream', status: 'running', assignment_state: phase, actions: ['send', 'stop'] })!
    expect(statusText(item)).toBe(phase === 'working' ? 'Working' : 'Waiting')
    expect(item.actions).toEqual(['send', 'stop'])
    expect(statusText({ ...item, closed: true })).toBe('Resolved')
  }
})

it('names no activity on work put away while it needed the user', () => {
  const item = parseItem({ ref: 'W1', kind: 'workstream', status: 'needs_you', checklist: [{ step: 'Ask which region', state: 'doing' }] })!
  expect(doing(item)).toBe('Ask which region')
  expect(doing({ ...item, closed: true })).toBeNull()
  expect(statusText({ ...item, closed: true })).toBe('Resolved')
})

it('says when its bot still has to read what it left, never as waiting or a question for the user', () => {
  const row = { ref: 'W1', kind: 'workstream', session_id: 's', status: 'waiting', assignment_state: 'blocked' }
  const item = parseItem(row)!
  expect(statusText(item)).toBe('Agent will check')
  expect(workChat(item).note).toBe('Agent will check')
  expect(needsYou(item)).toBe(false)
  for (const other of [{ assignment_state: '' }, { status: 'running', assignment_state: 'waiting' }, { status: 'running', assignment_state: 'recovering' }])
    expect(statusText(parseItem({ ...row, ...other })!)).toBe('Waiting')
  expect(statusText(parseItem({ ...row, status: 'done' })!)).toBe('Done')
  expect(statusText(parseItem({ ...row, status: 'interrupted' })!)).toBe('Interrupted')
  expect(statusText({ ...item, closed: true })).toBe('Resolved')
  expect(statusText(parseItem({ ...row, kind: 'ask_out', bot: 'Nahida' })!)).not.toBe('Agent will check')
})

const answer = {
  policy: 'on',
  counts: { working: 2, needs_you: 1, ready: 0 },
  resolved_count: 4,
  workstream_sessions: ['s1', 's2', 's9', 3],
  work: [
    {
      ref: 'W1',
      kind: 'workstream',
      status: 'running',
      title: 'Login bug',
      session_id: 's1',
      checklist: [
        { step: 'Read logs', state: 'done' },
        { step: 'Patch', state: 'doing' },
        { step: '', state: 'todo' }
      ],
      actions: ['send', 'stop', 'fly'],
      manage: ['pin'],
      updated_at: 100
    },
    { ref: 'W2', kind: 'workstream', status: 'needs_you', goal: 'Deploy', session_id: 's2', approval: { request_id: 'r1', command: 'rm -rf build', approvable: true } },
    { ref: 'W3', kind: 'workstream', status: 'done', title: 'Old', pinned: true },
    { ref: 'A1', kind: 'ask_out', status: 'waiting', bot: 'Nahida' },
    { ref: 'W4', kind: 'workstream', status: 'done', title: 'Older' },
    { ref: 'W1', kind: 'workstream', status: 'done' },
    { kind: 'workstream' }
  ]
}

describe('workstreams', () => {
  const snapshot = parseWork(answer)

  it('reads the rows once each, with only the actions it knows', () => {
    expect(snapshot.items.map(i => i.ref)).toEqual(['W1', 'W2', 'W3', 'A1', 'W4'])
    expect(snapshot.items[0]!.actions).toEqual(['send', 'stop'])
    expect(snapshot.items[0]!.checklist).toEqual([
      { text: 'Read logs', state: 'done' },
      { text: 'Patch', state: 'doing' }
    ])
    expect(snapshot.items[1]!.approval).toEqual({ requestId: 'r1', command: 'rm -rf build', description: '', approvable: true })
    expect(snapshot.sessionIds).toEqual(['s1', 's2', 's9'])
  })

  it('counts background processes the bot’s chats left running, none from an older plugin (app issue 4125)', () => {
    expect(snapshot.background).toBe(0)
    expect(snapshot.items.map(i => i.processes)).toEqual([0, 0, 0, 0, 0])
    const later = parseWork({
      ...answer,
      counts: { ...answer.counts, background: 3 },
      work: [{ ...answer.work[0], processes: 1 }, { ...answer.work[2], processes: 2 }, { ...answer.work[3], processes: 4 }]
    })
    expect(later.background).toBe(3)
    // A finished workstream can leave one running; an ask out has no chat of its own here.
    expect(later.items.map(i => i.processes)).toEqual([1, 2, 0])
    // A kind this app doesn't know yet is drawn as a workstream, so its processes count.
    const unknown = parseWork({ ...answer, work: [{ ...answer.work[0], kind: 'routine', processes: 2 }] })
    expect(unknown.items.map(i => i.processes)).toEqual([2])
  })

  it('prefers the work_progress step while still accepting text-only rows', () => {
    const item = parseItem({ ref: 'W1', checklist: [{ step: ' Primary ', text: 'Alternate' }, { text: 'Older' }] })
    expect(item?.checklist.map(row => row.text)).toEqual(['Primary', 'Older'])
    // A malformed host's empty or non-string step falls back to its text.
    const odd = parseItem({ ref: 'W1', checklist: [{ step: ' ', text: 'Blank step' }, { step: 7, text: ' Number step ' }, { step: '' }] })
    expect(odd?.checklist.map(row => row.text)).toEqual(['Blank step', 'Number step'])
  })

  it('says what it is doing and where it stands', () => {
    expect(doing(snapshot.items[0]!)).toBe('Patch')
    expect(statusText(snapshot.items[1]!)).toBe('Needs you')
    expect(statusText(snapshot.items[3]!)).toBe('Waiting on Nahida')
    expect(needsYou(snapshot.items[1]!)).toBe(true)
  })

  it('lists pinned, then active with what needs you first, then recent', () => {
    const lists = sections(snapshot.items)
    expect(lists.pinned.map(i => i.ref)).toEqual(['W3'])
    expect(lists.active.map(i => i.ref)).toEqual(['W2', 'W1', 'A1'])
    expect(lists.recent.map(i => i.ref)).toEqual(['W4'])
  })

  it('names a secondary bot with conduit_profile', () => {
    // A plugin that reads ?conduit_profile=; until it answers, ?profile= goes.
    setDashboardProfilesHost('https://usage-test')
    noteDashboardProfiles('https://usage-test', ['dashboard-profiles'])
    expect(workPath('/x')).toBe('/x')
    expect(workPath('/x', 'default')).toBe('/x')
    expect(workPath('/x?resolved=1', 'nahida')).toBe('/x?resolved=1&conduit_profile=nahida')
  })
})

describe('a workstream on a model the bot named (app issue 2788)', () => {
  it('names the model and its reasoning, and nothing for the Workstream Model', () => {
    const named = parseItem({ ref: 'W1', kind: 'workstream', model: { model: 'claude-opus-5-5', provider: 'anthropic', reasoning_effort: 'xhigh' } })
    expect(named?.model).toBe('claude-opus-5-5 · xhigh')
    expect(parseItem({ ref: 'W2', kind: 'workstream', model: { model: 'gpt-5.5' } })?.model).toBe('gpt-5.5')
    const levels = ['none', 'minimal', 'low', 'medium', 'high', 'max'].map(reasoning_effort => parseItem({ ref: 'W5', kind: 'workstream', model: { model: 'claude-x', reasoning_effort } })?.model)
    expect(levels).toEqual(['claude-x · Off', 'claude-x · minimal', 'claude-x · low', 'claude-x · medium', 'claude-x · high', 'claude-x · max'])
    expect(parseItem({ ref: 'W3', kind: 'workstream', model: null })?.model).toBe('')
    expect(parseItem({ ref: 'W4', kind: 'workstream' })?.model).toBe('')
  })
})

describe('a work read that says the same', () => {
  it('keeps the state', () => {
    const current = { sessions: new Set(['a', 'b']), byBot: new Map([['atlas', { working: 1, needsYou: 0 }]]) }
    expect(sameWork(current, new Set(['b', 'a']), new Map([['atlas', { working: 1, needsYou: 0 }]]))).toBe(true)
    expect(sameWork(current, new Set(['a']), new Map([['atlas', { working: 1, needsYou: 0 }]]))).toBe(false)
    // A new step under the same counts is a change: the row says what the bot is on now.
    const doingNow = { sessions: new Set(['a']), byBot: new Map([['atlas', { working: 1, needsYou: 0, doing: 'Running a command' }]]) }
    expect(sameWork(doingNow, new Set(['a']), new Map([['atlas', { working: 1, needsYou: 0, doing: 'Thinking…' }]]))).toBe(false)
    expect(sameWork(doingNow, new Set(['a']), new Map([['atlas', { working: 1, needsYou: 0, doing: 'Running a command' }]]))).toBe(true)
    expect(sameWork(current, new Set(['a', 'b']), new Map([['atlas', { working: 1, needsYou: 1 }]]))).toBe(false)
  })
})

describe('workTone', () => {
  it('gives each status its own colour', () => {
    const tone = (o: Record<string, unknown>) => workTone(parseItem({ ref: 'W9', kind: 'workstream', ...o })!)
    expect(tone({ status: 'needs_you', session_id: 's' })).toBe('needs')
    expect(tone({ status: 'interrupted' })).toBe('needs')
    expect(tone({ status: 'running' })).toBe('working')
    expect(tone({ status: 'starting' })).toBe('working')
    expect(tone({ status: 'ready' })).toBe('ready')
    expect(tone({ status: 'failed' })).toBe('failed')
    expect(tone({ status: 'done' })).toBe('done')
    expect(tone({ status: 'running', closed: true })).toBe('done')
    expect(tone({ status: 'waiting' })).toBe('working')
    expect(tone({ status: 'stopped' })).toBe('done')
    expect(workTone(parseItem({ ref: 'A1', kind: 'ask_out', status: 'waiting', bot: 'Nahida' })!)).toBe('working')
    expect(workTone(parseItem({ ref: 'A2', kind: 'ask_in', status: 'needs_you', bot: 'Nahida' })!)).toBe('needs')
    expect(workTone(parseItem({ ref: 'A3', kind: 'ask_out', status: 'answered' })!)).toBe('done')
  })
})

describe('the hand-off', () => {
  it('says who is kept out and what that means', () => {
    expect(manageTitle('leave_alone', 'Furina')).toBe('Keep Furina out of this')
    expect(manageTitle('coordinate', 'Furina')).toBe('Let Furina coordinate this')
    expect(handOverCaption('leave_alone', 'Furina')).toBe('Furina won’t message or stop it. You still can.')
    expect(handOverCaption('coordinate', 'Furina')).toBe('Furina can message or stop it again.')
  })
})

describe('questions that wait past their turn', () => {
  const card = (extra: Record<string, unknown>) => ({
    id: 'P7', kind: 'proposal', ref: 'W1', refs: ['W1', 'W2'], title: 'Login · Deploy', at: 100, text: 'Roll back the deploy?',
    status: 'open', answer: '', why: [], actions: ['approve', 'decline'], choices: [], recommended: '', going_ahead: false, chat: '', ...extra
  })

  it('reads the open ones from the coordination list, and nothing else there', () => {
    const snapshot = parseWork({
      ...answer,
      coordination: {
        mode: 'ask',
        items: [card({}), card({ id: 'P8', status: 'approved', actions: [] }), { id: 'E3', kind: 'flag', ref: 'W1' }, card({})]
      }
    })
    expect(snapshot.questions.map(q => q.id)).toEqual(['P7'])
    expect(snapshot.questions[0]).toMatchObject({ refs: ['W1', 'W2'], title: 'Login · Deploy', at: 100_000, chat: '' })
    expect(questionHeadline(snapshot.questions[0])).toBe('Asked you about W1, W2')
    expect(parseWork(answer).questions).toEqual([])
  })

  it('keeps a question time already in milliseconds', () => {
    expect(parseQuestions([card({ at: 1_700_000_000_000 })])[0].at).toBe(1_700_000_000_000)
    expect(parseQuestions([card({ at: 100 })])[0].at).toBe(100_000)
  })

  it('answers a yes-or-no question with Approve or Decline', () => {
    const question = parseQuestions([card({})])[0]
    expect(questionButtons(question).map(b => b.label)).toEqual(['Approve', 'Decline'])
    expect(answerRequest({ kind: 'decline' })).toEqual({ action: 'decline', body: {} })
    expect(goingAheadText(question)).toBeNull()
  })

  it('answers one with choices with one of them, and says what the bot goes ahead with', () => {
    const question = parseQuestions([
      card({ actions: ['answer'], choices: ['Roll back', 'Hotfix', ' '], recommended: 'Hotfix', going_ahead: true, chat: 's4', refs: [] })
    ])[0]
    expect(questionButtons(question).map(b => [b.label, b.recommended])).toEqual([
      ['Roll back', false],
      ['Hotfix', true]
    ])
    expect(answerRequest({ kind: 'choice', choice: 'Hotfix' })).toEqual({ action: 'answer', body: { choice: 'Hotfix' } })
    expect(goingAheadText(question)).toBe('Going ahead with “Hotfix” unless you pick another')
    expect(questionHeadline(question)).toBe('Asked you')
    expect(answersInWords(question)).toBe(false)
  })

  it('leaves a kept clarify question with no choices to its chat, in words', () => {
    const question = parseQuestions([card({ actions: ['answer'], source: 'clarify', going_ahead: true })])[0]
    expect(answersInWords(question)).toBe(true)
    expect(questionButtons(question)).toEqual([])
    expect(goingAheadText(question)).toBe('Going ahead unless you say no')
  })

  it('takes the user’s own words when the plugin lists words, past the choices or a yes or no', () => {
    // hermes-conduit issue 4965: a question with choices took only one of them.
    expect(canAnswerInOwnWords(parseQuestions([card({ actions: ['answer', 'dismiss'], choices: ['A', 'B'] })])[0])).toBe(false)
    const picked = parseQuestions([card({ actions: ['answer', 'words', 'dismiss'], choices: ['A', 'B'] })])[0]
    expect(canAnswerInOwnWords(picked)).toBe(true)
    expect(questionButtons(picked).map(b => b.label)).toEqual(['A', 'B'])
    const yesNo = parseQuestions([card({ actions: ['approve', 'decline', 'words', 'dismiss'] })])[0]
    expect(canAnswerInOwnWords(yesNo)).toBe(true)
    expect(answerRequest({ kind: 'words', text: 'B, but another payee' })).toEqual({ action: 'words', body: { text: 'B, but another payee' } })
  })

  it('offers Dismiss when the plugin lists it, which answers nothing', () => {
    // hermes-conduit issue 3105: clearing a kept question by answering it fed the bot a made-up answer.
    expect(canDismiss(parseQuestions([card({})])[0])).toBe(false)
    const question = parseQuestions([card({ actions: ['answer', 'dismiss'], source: 'clarify' })])[0]
    expect(canDismiss(question)).toBe(true)
    expect(questionButtons(question)).toEqual([])
    expect(answerRequest({ kind: 'dismiss' })).toEqual({ action: 'dismiss', body: {} })
  })
})

describe('workMenuItems', () => {
  it('lists manage actions, run actions (without send), open chat, and copy branch for a workstream', () => {
    const item = parseItem({
      ref: 'W37',
      kind: 'workstream',
      status: 'running',
      session_id: 's37',
      branch: 'work/w37',
      actions: ['send', 'stop'],
      manage: ['pin', 'leave_alone']
    })!
    expect(workMenuItems(item, 'Infra')).toEqual([
      { kind: 'manage', action: 'pin', label: 'Pin' },
      { kind: 'manage', action: 'leave_alone', label: 'Keep Infra out of this' },
      { kind: 'action', action: 'stop', label: 'Stop' },
      { kind: 'open', label: 'Open W37’s chat' },
      { kind: 'copy-branch', branch: 'work/w37', label: 'Copy Branch' }
    ])
  })

  it('lists Pin and Mark as resolved for an answered ask card', () => {
    const item = parseItem({
      ref: 'A94',
      kind: 'ask_in',
      status: 'done',
      bot: 'Network',
      manage: ['pin', 'resolve']
    })!
    expect(workMenuItems(item, 'Infra')).toEqual([
      { kind: 'manage', action: 'pin', label: 'Pin' },
      { kind: 'manage', action: 'resolve', label: 'Mark as resolved' }
    ])
  })

  it('lists Reopen and Open chat for a resolved workstream, and nothing for a non-manageable ask', () => {
    const resolvedWs = parseItem({
      ref: 'W38',
      kind: 'workstream',
      status: 'done',
      closed: true,
      session_id: 's38',
      manage: ['reopen']
    })!
    expect(workMenuItems(resolvedWs, 'Infra')).toEqual([
      { kind: 'manage', action: 'reopen', label: 'Reopen' },
      { kind: 'open', label: 'Open W38’s chat' }
    ])
    const closedAsk = parseItem({
      ref: 'A95',
      kind: 'ask_out',
      status: 'stopped',
      closed: true,
      manage: []
    })!
    expect(workMenuItems(closedAsk, 'Infra')).toEqual([])
  })
})

describe('the workstream chats list (notifier issue 1732)', () => {
  const W = '/api/plugins/conduit_push/workstreams'
  it('asks for it only when it changed since the list held, and puts the held one back', async () => {
    forgetHeldSessions()
    const asked: string[] = []
    const answers: unknown[] = []
    const get = async (path: string) => {
      asked.push(path)
      return answers.shift()
    }
    answers.push({ work: [], workstream_sessions: ['s1', 's2'], workstream_sessions_rev: 'abc' })
    expect(parseWork(await readWork('h\u0000p', W, get)).sessionIds).toEqual(['s1', 's2'])
    expect(asked.at(-1)).toBe(W)
    answers.push({ work: [], workstream_sessions_rev: 'abc' })
    expect(parseWork(await readWork('h\u0000p', W, get)).sessionIds).toEqual(['s1', 's2'])
    expect(asked.at(-1)).toBe(`${W}?sessions_rev=abc`)
    // Another bot's route holds its own.
    answers.push({ work: [], workstream_sessions: ['n1'], workstream_sessions_rev: 'nah' })
    await readWork('h\u0000q', `${W}?conduit_profile=nahida`, get)
    expect(asked.at(-1)).toBe(`${W}?conduit_profile=nahida`)
    answers.push({ work: [], workstream_sessions_rev: 'nah' })
    expect(parseWork(await readWork('h\u0000q', `${W}?conduit_profile=nahida`, get)).sessionIds).toEqual(['n1'])
    expect(asked.at(-1)).toBe(`${W}?conduit_profile=nahida&sessions_rev=nah`)
    // A changed list comes whole and is held instead.
    answers.push({ work: [], workstream_sessions: ['s1', 's2', 's3'], workstream_sessions_rev: 'def' })
    expect(parseWork(await readWork('h\u0000p', W, get)).sessionIds).toEqual(['s1', 's2', 's3'])
    answers.push({ work: [], workstream_sessions_rev: 'def' })
    await readWork('h\u0000p', W, get)
    expect(asked.at(-1)).toBe(`${W}?sessions_rev=def`)
  })

  it('asks plainly again for a list left out that it does not hold, and refuses one left out twice', async () => {
    forgetHeldSessions()
    const asked: string[] = []
    const answers: unknown[] = [
      { work: [], workstream_sessions: ['s1'], workstream_sessions_rev: 'abc' },
      { work: [], workstream_sessions_rev: 'zzz' },
      { work: [], workstream_sessions: ['s1', 's2'], workstream_sessions_rev: 'zzz' },
      { work: [], workstream_sessions_rev: 'nope' },
      { work: [], workstream_sessions: ['s1'] }
    ]
    const get = async (path: string) => {
      asked.push(path)
      return answers.shift()
    }
    await readWork('k', W, get)
    expect(parseWork(await readWork('k', W, get)).sessionIds).toEqual(['s1', 's2'])
    expect(asked).toEqual([W, `${W}?sessions_rev=abc`, W])
    // Nothing held now for 'j': a plain ask that leaves it out is refused.
    await expect(readWork('j', W, get)).rejects.toThrow()
    // A plugin before the revision: the list every time, nothing held.
    expect(parseWork(await readWork('j', W, get)).sessionIds).toEqual(['s1'])
    expect(asked.slice(3)).toEqual([W, W])
  })

  it('holds a bounded number of lists', async () => {
    forgetHeldSessions()
    const asked: string[] = []
    const get = async (path: string) => {
      asked.push(path)
      return { work: [], workstream_sessions: ['s'], workstream_sessions_rev: 'r' }
    }
    for (let i = 0; i <= HELD_SESSIONS_MAX; i++) await readWork(`k${i}`, W, get)
    await readWork('k0', W, get)
    expect(asked.at(-1)).toBe(W)
    await readWork(`k${HELD_SESSIONS_MAX}`, W, get)
    expect(asked.at(-1)).toBe(`${W}?sessions_rev=r`)
  })
})
