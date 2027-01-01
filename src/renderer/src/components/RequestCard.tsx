import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import type { PendingRequest } from '@shared/ipc'
import { approvalView, clarifyQuestions, lockedAnswers, type ClarifyQuestion } from '../state/needsYou'
import { inputAnswer, inputPromptView, type InputPromptView } from '../state/inputPrompts'
import { answeredOnHermesCard, lockAnswer, WAITING_CHANGED } from '../state/lockAnswer'
import { answering, markExpired, noteLocked, type ExpiredQuestion } from '../state/expiredQuestions'
import { useScrollReach } from '../state/scrollReach'
import { useRequestArrival } from '../state/requestArrival'
import { HeldButton } from './HeldButton'
import { Icon } from './icons'
import { t } from '@shared/i18n'

type CardProps = {
  request: PendingRequest
  chatTitle?: string
  /**
   * The card is in the chat on screen: once it comes in it's said out loud and takes the keyboard when it may
   * (requestArrival.ts, issue 4602). Left out in the Needs you list and on the pet, where the user went to it.
   */
  arrives?: boolean
}

/** An approval or a question Hermes is waiting on, answered here. */
export function RequestCard({ request, chatTitle, arrives = false }: CardProps) {
  const input = inputPromptView(request)
  if (input) return <InputPromptCard request={request} view={input} chatTitle={chatTitle} arrives={arrives} />
  return request.method === 'approval' ? (
    <ApprovalCard request={request} chatTitle={chatTitle} arrives={arrives} />
  ) : (
    <ClarifyCard request={request} chatTitle={chatTitle} arrives={arrives} />
  )
}

/**
 * A card's title, which a screen reader lists with the page's headings and the keyboard goes to when the card
 * comes in, and its live line, which says the card once (issue 4602).
 */
function CardTitle({ request, arrives, children }: { request: PendingRequest; arrives: boolean; children: ReactNode }) {
  const title = useRef<HTMLSpanElement>(null)
  const said = useRequestArrival(request, title, arrives)
  return (
    <>
      <span className="ask-title" role="heading" aria-level={3} tabIndex={-1} ref={title}>
        {children}
      </span>
      {arrives ? (
        <span className="sr-only" role="alert">
          {said}
        </span>
      ) : null}
    </>
  )
}

function ApprovalCard({ request, chatTitle, arrives = false }: CardProps) {
  const view = approvalView(request.params)
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  // A reason or a command taller than its box scrolls; a keyboard reaches it only while it does (issue 1746).
  const reason = useScrollReach<HTMLParagraphElement>(t('Approval details'), view.description)
  const command = useScrollReach<HTMLPreElement>(t('Command'), view.command)

  const answer = async (choice: string) => {
    setBusy(choice)
    setError(null)
    try {
      const ok = await window.conduit.answerRequest(request.id, { choice })
      if (ok) {
        // A local answer only asks the waiting list to read again; a legacy send is not a host receipt.
        window.dispatchEvent(new Event(WAITING_CHANGED))
      } else setError(t('This was already answered somewhere else.'))
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    }
    setBusy(null)
  }

  return (
    <section className="ask" data-request aria-label={t('Approval needed')} aria-live="off">
      <header className="ask-head">
        <span className="ask-icon">
          <Icon name="code" />
        </span>
        <CardTitle request={request} arrives={arrives}>
          {t('Needs your OK')}
          {chatTitle ? <span className="ask-chat"> · {chatTitle}</span> : null}
        </CardTitle>
      </header>
      <p className="ask-text ask-reason" ref={reason.ref} {...reason.reach}>
        {view.description}
      </p>
      {view.command ? (
        <pre className="ask-command" ref={command.ref} {...command.reach}>
          {view.command}
        </pre>
      ) : null}
      <div className="ask-actions">
        {view.choices.map(c => (
          <HeldButton key={c.choice} className={`ask-btn ${c.tone}`} held={busy !== null} onClick={() => void answer(c.choice)}>
            {busy === c.choice ? '…' : c.label}
          </HeldButton>
        ))}
      </div>
      {error ? <p className="ask-error" role="alert">{error}</p> : null}
    </section>
  )
}

function ClarifyCard({ request, chatTitle, arrives = false }: CardProps) {
  const questions = clarifyQuestions(request.params)
  const [locked, setLocked] = useState<Record<string, string | null>>(() => lockedAnswers(request.params))
  const [error, setError] = useState<string | null>(null)
  const card = useRef<HTMLElement>(null)
  // An answered question's buttons leave the card, with the keyboard on them: it goes on to the next open question,
  // which a screen reader then reads, else to the card's title, so the card has it to give back (requestArrival.ts).
  const held = useRef(false)
  useLayoutEffect(() => {
    const doc = card.current?.ownerDocument
    if (!held.current || !doc) return
    held.current = false
    if (doc.activeElement && doc.activeElement !== doc.body) return
    const next = card.current?.querySelector<HTMLElement>('.ask-q:not(.done) .ask-text') ?? card.current?.querySelector<HTMLElement>('.ask-title')
    next?.focus()
  }, [locked])

  /** False once Hermes no longer waits on the request (or the answer failed), so a Skip all stops there. */
  const lock = async (question: ClarifyQuestion, answer: string | string[] | null): Promise<boolean> => {
    setError(null)
    try {
      const result = await lockAnswer(request, question.qid, answer)
      if (result?.status === 'gone') {
        // The card goes with the next read of the waiting list, which the answer asked for (lockAnswer.ts).
        setError(t('Already done'))
        return false
      }
      if (result?.status === 'expired') {
        // Kept in the chat with its choices, to answer in a message (expiredQuestions.ts).
        markExpired(request, locked)
        void window.conduit.dismissRequest(request.id)
        return false
      }
      const shown = answer === null ? null : Array.isArray(answer) ? answer.join(', ') : answer
      noteLocked(request.id, question.qid, shown)
      held.current = !!card.current?.contains(card.current.ownerDocument.activeElement)
      setLocked(current => ({ ...current, [question.qid]: shown }))
      // The last answer settles the request on the gateway.
      if (Array.isArray(result?.remaining) && result.remaining.length === 0) void window.conduit.dismissRequest(request.id)
      return true
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
      return false
    }
  }

  const skipAll = async () => {
    setError(null)
    // A relayed question's batch is left blank one question at a time, as the plugin takes it.
    if (request.relay) {
      for (const q of questions) if (!(q.qid in locked) && !(await lock(q, null))) break
      return
    }
    try {
      const open = questions.filter(q => !(q.qid in locked)).map(q => q.qid)
      if (await window.conduit.answerRequest(request.id, {})) answeredOnHermesCard(request, open)
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    }
  }

  return (
    <section className="ask" data-request aria-label={t('Question from Hermes')} aria-live="off" ref={card}>
      <header className="ask-head">
        <span className="ask-icon">
          <Icon name="chats" />
        </span>
        <CardTitle request={request} arrives={arrives}>
          {questions.length > 1 ? t('{count} questions', { count: questions.length }) : t('A question')}
          {chatTitle ? <span className="ask-chat"> · {chatTitle}</span> : null}
        </CardTitle>
      </header>
      {questions.map(q => (
        <Question key={q.qid} question={q} locked={q.qid in locked ? locked[q.qid] : undefined} onAnswer={a => void lock(q, a)} />
      ))}
      {/* As on the phone (ClarifyActivity.offersSkipAll): while two or more wait. A lone one has its own Skip. */}
      {questions.filter(q => !(q.qid in locked)).length > 1 ? (
        <div className="ask-actions end">
          <button className="ask-btn plain" onClick={() => void skipAll()}>
            {t('Skip all')}
          </button>
        </div>
      ) : null}
      {error ? <p className="ask-error" role="alert">{error}</p> : null}
    </section>
  )
}

/**
 * A question Hermes stopped waiting for, after the phone's (issue 2850): what
 * it asked and offered stay, and a tapped choice (or, for an open question,
 * Answer in a message) puts the question in the draft as a quote with the
 * choice under it. With no composer to fill, the choices are listed only.
 */
export function ExpiredClarifyCard({ expired, onAnswer }: { expired: ExpiredQuestion; onAnswer?: (text: string) => void }) {
  // A batch's dismissed questions leave the card; the rest stay to answer.
  const questions = clarifyQuestions(expired.request.params).filter(q => !expired.dismissed?.includes(q.question.trim()))
  const locked = { ...lockedAnswers(expired.request.params), ...expired.locked }
  const answer = (question: string, choice: string | null) => {
    const text = answering(question, choice)
    if (text) onAnswer?.(text)
  }
  return (
    <section className="ask expired" aria-label={t('Question from Hermes')}>
      <header className="ask-head">
        <span className="ask-icon">
          <Icon name="chats" />
        </span>
        <span className="ask-title">{questions.length > 1 ? t('{count} questions', { count: questions.length }) : t('A question')}</span>
      </header>
      {questions.map(q => {
        const done = q.qid in locked
        return (
          <div key={q.qid} className={`ask-q${done ? ' done' : ''}`}>
            <p className="ask-text">{q.question}</p>
            {done ? (
              <p className="ask-locked">
                <Icon name="check" /> {locked[q.qid] === null ? t('Skipped') : locked[q.qid]}
              </p>
            ) : (
              <>
                <p className="meta">{t('No longer active')}</p>
                {onAnswer ? (
                  q.choices.length ? (
                    <>
                      <p className="meta">{t('Tap one to answer in a message.')}</p>
                      <div className="ask-choices">
                        {q.choices.map(choice => (
                          <button key={choice} className="ask-choice" title={t('Answer in a message')} onClick={() => answer(q.question, choice)}>
                            {choice}
                          </button>
                        ))}
                      </div>
                    </>
                  ) : (
                    <div className="ask-actions">
                      <button className="ask-btn plain" onClick={() => answer(q.question, null)}>
                        {t('Answer in a message')}
                      </button>
                    </div>
                  )
                ) : q.choices.length ? (
                  <ul className="ask-choices-list">
                    {q.choices.map(choice => (
                      <li key={choice}>{choice}</li>
                    ))}
                  </ul>
                ) : null}
              </>
            )}
          </div>
        )
      })}
    </section>
  )
}

function Question({
  question,
  locked,
  onAnswer
}: {
  question: ClarifyQuestion
  /** The answer it locked; `null` skipped, undefined still open. */
  locked: string | null | undefined
  onAnswer: (answer: string | string[] | null) => void
}) {
  const [picked, setPicked] = useState<string[]>([])
  const [own, setOwn] = useState('')
  const done = locked !== undefined

  return (
    <div className={`ask-q${done ? ' done' : ''}`} role="group" aria-label={question.question}>
      <p className="ask-text" tabIndex={-1}>
        {question.question}
      </p>
      {done ? (
        <p className="ask-locked">
          <Icon name="check" /> {locked === null ? t('Skipped') : locked}
        </p>
      ) : (
        <>
          {question.choices.length ? (
            <div className="ask-choices">
              {question.choices.map(choice =>
                question.multiSelect ? (
                  <label key={choice} className={`ask-choice${picked.includes(choice) ? ' on' : ''}`}>
                    <input
                      type="checkbox"
                      checked={picked.includes(choice)}
                      onChange={e => setPicked(p => (e.target.checked ? [...p, choice] : p.filter(c => c !== choice)))}
                    />
                    {choice}
                  </label>
                ) : (
                  <button key={choice} className="ask-choice" onClick={() => onAnswer(choice)}>
                    {choice}
                  </button>
                )
              )}
            </div>
          ) : null}
          <form
            className="ask-own"
            onSubmit={e => {
              e.preventDefault()
              if (question.multiSelect && picked.length && !own.trim()) onAnswer(picked)
              else if (own.trim()) onAnswer(question.multiSelect ? [...picked, own.trim()] : own.trim())
            }}
          >
            <input
              value={own}
              onChange={e => setOwn(e.target.value)}
              placeholder={question.choices.length ? t('Or type your own answer') : t('Type your answer')}
              aria-label={t('Your answer')}
            />
            <button type="submit" className="ask-btn primary" disabled={!own.trim() && !(question.multiSelect && picked.length)}>
              {t('Answer')}
            </button>
            <button type="button" className="ask-btn plain" onClick={() => onAnswer(null)}>
              {t('Skip')}
            </button>
          </form>
        </>
      )}
    </div>
  )
}

/** A password, secret, login or code Hermes asks for: typed here and sent once to the request, never into the chat. */
function InputPromptCard({ request, view, chatTitle, arrives = false }: CardProps & { view: InputPromptView }) {
  const [value, setValue] = useState('')
  const [identifier, setIdentifier] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const answer = inputAnswer(view.kind, value, identifier)

  const respond = async (sent: string) => {
    setBusy(true)
    setError(null)
    const ok = await window.conduit.answerRequest(request.id, { value: sent }).catch(() => false)
    // What was typed goes with the card either way.
    setValue('')
    setIdentifier('')
    if (!ok) setError(t('This request is no longer active.'))
    setBusy(false)
  }

  return (
    <section className="ask input-ask" data-request aria-label={view.title} aria-live="off">
      <header className="ask-head">
        <span className="ask-icon">
          <Icon name="lock" />
        </span>
        <CardTitle request={request} arrives={arrives}>
          {t('Input needed')}
          {chatTitle ? <span className="ask-chat"> · {chatTitle}</span> : null}
        </CardTitle>
      </header>
      <p className="ask-text">
        <strong>{view.title}</strong>
      </p>
      {view.note ? <p className="meta">{view.note}</p> : null}
      {view.detail ? <pre className="ask-command">{view.detail}</pre> : null}
      <form
        className="input-ask-fields"
        onSubmit={e => {
          e.preventDefault()
          if (answer !== null && !busy) void respond(answer)
        }}
      >
        {view.login ? (
          <input
            className="input-ask-field"
            type="text"
            autoComplete="off"
            spellCheck={false}
            placeholder={t('Email or username')}
            aria-label={t('Email or username')}
            value={identifier}
            readOnly={busy}
            onChange={e => setIdentifier(e.target.value)}
          />
        ) : null}
        <input
          className="input-ask-field"
          type={view.masked ? 'password' : 'text'}
          autoComplete={view.kind === 'vault.code' ? 'one-time-code' : 'off'}
          spellCheck={false}
          placeholder={view.placeholder}
          aria-label={view.placeholder}
          value={value}
          readOnly={busy}
          onChange={e => setValue(e.target.value)}
        />
        <div className="ask-actions">
          <HeldButton type="button" className="ask-btn" held={busy} onClick={() => void respond('')}>
            {view.skip}
          </HeldButton>
          <HeldButton type="submit" className="ask-btn primary" held={busy || answer === null}>
            {busy ? '…' : view.send}
          </HeldButton>
        </div>
      </form>
      {error ? <p className="ask-error" role="alert">{error}</p> : null}
    </section>
  )
}
