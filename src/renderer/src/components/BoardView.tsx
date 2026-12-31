import { memo, useContext, useEffect, useRef, useState, type ReactNode, type RefObject } from 'react'
import { t } from '@shared/i18n'
import { dialable, drawnImage, hostImage, list, mailtoLink, number, people, sectionTree, share, smsLink, strings, text, textRecipient, type Board, type Card, type Person, type SectionNode } from '../state/boards'
import { Icon } from './icons'
import { Markdown } from './Markdown'
import { GatewayPicture } from './Picture'
import { CardButtons, CardField } from './CardActions'
import { CardChatContext, keepFieldValues, keptFieldValues, startingValue } from '../state/cardActions'
import { checklistGroups, tickKey, useChecklist } from '../state/checklists'
import { DrawnCardContext, withFieldValues } from '../state/cardExport'
import { runsCode, useCardProgram } from '../state/cardRuntime'
import { CardChart } from './CardChart'
import { CardSource, ComparisonCard, DiffCard, MediaCard, PlacesCard, WeatherCard } from './RichCards'
import { ReviewCard } from './ReviewCards'

/**
 * The cards a conduit_show call showed: drawn here for the plainer kinds,
 * stacked or as tabs, else the board's Markdown. Its follow-ups, while it's
 * the last turn's last board, send as the user's next message. Drawn again
 * only for another board (boards are made new, never changed in place), so a
 * board placed in a streaming reply isn't rebuilt every frame (desktop#542).
 */
export const BoardView = memo(function BoardView({ board, onFollowUp }: { board: Board; onFollowUp?: (text: string) => void }) {
  const [tab, setTab] = useState(0)
  const shown = board.tabs ? [board.cards[Math.min(tab, board.cards.length - 1)]!] : board.cards
  // Every card was brought up to date by a later board under its live name (withCurrentLiveCards).
  if (!board.cards.length && !board.markdown && !board.next.length) return null
  return (
    <div className="shown">
      {board.cards.length ? (
        <>
          {board.tabs ? (
            <div className="segmented shown-tabs" role="tablist">
              {board.cards.map((card, index) => (
                <button key={index} role="tab" aria-selected={index === tab} className={index === tab ? 'on' : undefined} onClick={() => setTab(index)}>
                  {card.title || t('Card {number}', { number: index + 1 })}
                </button>
              ))}
            </div>
          ) : null}
          {shown.map((card, index) => (
            <CardView key={`${tab}-${index}`} card={card} titled={!board.tabs} />
          ))}
        </>
      ) : board.markdown ? (
        <div className="shown-card assistant">
          <Markdown text={board.markdown} />
        </div>
      ) : null}
      {onFollowUp && board.next.length ? <BoardFollowUps next={board.next} onFollowUp={onFollowUp} /> : null}
    </div>
  )
})

/** A board's follow-ups: under the board at its own row, or under the reply that placed it. */
export function BoardFollowUps({ next, onFollowUp }: { next: string[]; onFollowUp: (text: string) => void }) {
  return (
    <div className="shown-next">
      {next.map(text => (
        <button key={text} className="chip" onClick={() => onFollowUp(text)}>
          {text}
        </button>
      ))}
    </div>
  )
}

/** One card. `growing`: a card a reply is still writing, whose values stay the user's as the rest of it arrives (ReplyCard). `filled`: its values a tool's answer gives. */
export function CardView({ card, titled, growing, filled }: { card: Card; titled: boolean; growing?: boolean; filled?: string[] }) {
  return (
    <section className={`shown-card kind-${card.type}`}>
      {titled && card.title && card.type !== 'callout' ? <h4>{card.title}</h4> : null}
      {card.type === 'composed' ? (
        <Composed card={card} growing={growing} filled={filled} />
      ) : (
        <>
          <CardBody card={card} />
          <CardButtons card={card} buttons={list(card.actions)} />
        </>
      )}
      <CardSource card={card} />
    </section>
  )
}

const TONES: Record<string, string> = { good: 'good', bad: 'bad', warning: 'warning', accent: 'accent' }
const ROLES = new Set(['heading', 'body', 'caption', 'mono'])

/**
 * A composed card, after the phone's: its sections of elements, each section's buttons under them, and the card's
 * own buttons at its foot. The fields' values are kept for the chat while the window is open, so a board's tab
 * switched back to keeps what was typed (a changed card starts over).
 */
function Composed({ card, growing, filled }: { card: Card; growing?: boolean; filled?: string[] }) {
  // What's put in a growing card's fields before its code is written, for that code to hear once it is.
  const early = useRef<EarlyChanges>({})
  return runsCode(card) ? <ComposedWithCode card={card} growing={growing} filled={filled} early={early} /> : <ComposedPlain card={card} early={growing ? early : undefined} />
}

type EarlyChanges = Record<string, { path: string; value: string }>

/** A composed card with no code: its fields keep what the user put in them for the chat, while the window is open. */
function ComposedPlain({ card, early }: { card: Card; early?: RefObject<EarlyChanges> }) {
  const chat = useContext(CardChatContext)?.chat ?? null
  const [values, setValues] = useState<Record<string, string>>(() => keptFieldValues(card, chat) ?? {})
  // Another chat's card in this place starts from that chat's values.
  const [shownFor, setShownFor] = useState(chat)
  if (shownFor !== chat) {
    setShownFor(chat)
    setValues(keptFieldValues(card, chat) ?? {})
  }
  useEffect(() => keepFieldValues(card, chat, values), [card, chat, values])
  const set = (path: string, id: string, value: string) => {
    if (early) early.current[id] = { path, value }
    setValues(current => ({ ...current, [id]: value }))
  }
  return <ComposedLayout card={card} values={values} set={set} />
}

/**
 * A composed card with state or code: drawn as its code answers (state/cardRuntime.ts). A field shows what the
 * user put in it until the code has answered that change; a run button calls the code. Stopped code leaves the card
 * as it came, its run buttons off, and says so.
 */
function ComposedWithCode({ card, growing = false, filled, early }: { card: Card; growing?: boolean; filled?: string[]; early: RefObject<EarlyChanges> }) {
  const context = useContext(CardChatContext)
  const program = useCardProgram(card, context, growing, filled)
  const [typed, setTyped] = useState<Record<string, { value: string; at: number }>>({})
  const count = useRef(0)
  // A new card starts its code again, so what was typed into the old one goes with it.
  const [typedFor, setTypedFor] = useState(card)
  if (typedFor !== card) {
    setTypedFor(card)
    if (!growing) setTyped({})
  }
  const shown = program.drawn ?? card
  const values = Object.fromEntries(Object.entries(typed).map(([id, entry]) => [id, entry.value]))
  const set = (path: string, id: string, value: string) => {
    const at = ++count.current
    setTyped(current => ({ ...current, [id]: { value, at } }))
    // Once the code answered the newest change to the field, the field shows what the code drew.
    void program.change(path, value).then(() =>
      setTyped(current => {
        if (current[id]?.at !== at) return current
        const { [id]: _answered, ...rest } = current
        return rest
      })
    )
  }
  useEffect(() => {
    const changes = Object.entries(early.current)
    early.current = {}
    for (const [id, { path, value }] of changes) set(path, id, value)
    // Once, as the card gets its code.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  const run = program.stopped || !program.drawn ? undefined : (path: string) => void program.run(path)
  return (
    <>
      <ComposedLayout card={shown} values={values} set={set} run={run} />
      {program.stopped ? <div className="meta">{t("This card's code stopped, so it shows as it came.")}</div> : null}
    </>
  )
}

/** A composed card's sections, nested as they ask, and its actions. */
function ComposedLayout({
  card,
  values,
  set,
  run
}: {
  card: Card
  values: Record<string, string>
  set: (path: string, id: string, value: string) => void
  run?: (path: string) => void
}) {
  const drawn = useContext(DrawnCardContext)
  useEffect(() => {
    if (drawn) drawn.current = withFieldValues(card, values)
  })
  return (
    <>
      <div className="shown-composed">
        {sectionTree(card).map((node, index) => (
          <ComposedSection key={index} card={card} node={node} values={values} set={set} run={run} />
        ))}
      </div>
      <CardButtons card={card} buttons={list(card.actions)} values={values} onRun={run && (index => run(`actions.${index}`))} />
    </>
  )
}

const SECTION_CLASS: Record<string, string> = { row: 'shown-composed-row', grid: 'shown-composed-grid', tabs: 'shown-composed-tabs' }

/** One section: its own elements and buttons, then the sections inside it, laid out as it asks. */
function ComposedSection({
  card,
  node,
  values,
  set,
  run
}: {
  card: Card
  node: SectionNode
  values: Record<string, string>
  set: (path: string, id: string, value: string) => void
  run?: (path: string) => void
}) {
  const { section, index: place, inside } = node
  const layout = text(section.layout)
  const items = list(section.items)
  const path = (at: number) => `sections.${place}.items.${at}`
  const own = items.flatMap((item, at) =>
    item.kind === 'button'
      ? []
      : [
          item.kind === 'field' ? (
            <CardField key={at} field={item} value={values[text(item.id)] ?? startingValue(item)} onChange={value => set(path(at), text(item.id), value)} />
          ) : (
            <ComposedElement key={at} element={item} />
          )
        ]
  )
  const sectionButtons = items.flatMap((item, at) => (item.kind === 'button' ? [{ item, at }] : []))
  const buttons = (
    <CardButtons
      card={card}
      buttons={sectionButtons.map(entry => entry.item)}
      values={values}
      onRun={run && (index => run(path(sectionButtons[index]!.at)))}
    />
  )
  const nested = (child: SectionNode, index: number) => <ComposedSection key={`in-${index}`} card={card} node={child} values={values} set={set} run={run} />
  if (layout === 'tabs') {
    return (
      <div className="shown-composed-section">
        {own}
        {buttons}
        <ComposedTabs inside={inside} render={nested} />
      </div>
    )
  }
  const columns = typeof section.columns === 'number' ? Math.min(4, Math.max(2, Math.round(section.columns))) : 2
  return (
    <div className={SECTION_CLASS[layout] ?? 'shown-composed-section'} style={layout === 'grid' ? { gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` } : undefined}>
      {own}
      {buttons}
      {inside.map(nested)}
    </div>
  )
}

/** A tabs section's sections, one at a time under its label (or its number, when it has none). */
function ComposedTabs({ inside, render }: { inside: SectionNode[]; render: (child: SectionNode, index: number) => ReactNode }) {
  const [shown, setShown] = useState(0)
  if (!inside.length) return null
  const at = Math.min(shown, inside.length - 1)
  return (
    <>
      <div className="shown-composed-tab-bar" role="tablist">
        {inside.map((child, index) => (
          <button key={index} type="button" role="tab" aria-selected={index === at} className={index === at ? 'chip on' : 'chip'} onClick={() => setShown(index)}>
            {text(child.section.label) || String(index + 1)}
          </button>
        ))}
      </div>
      <div role="tabpanel">{render(inside[at]!, at)}</div>
    </>
  )
}

function ComposedElement({ element }: { element: Record<string, unknown> }) {
  const tone = TONES[text(element.tone)]
  switch (element.kind) {
    case 'text': {
      const asked = text(element.role)
      const role = ROLES.has(asked) ? asked : 'body'
      return <div className={[`shown-composed-${role}`, tone].filter(Boolean).join(' ')}>{text(element.text)}</div>
    }
    case 'metric':
      return (
        <div className="shown-stat">
          {element.label ? <span className="meta">{text(element.label)}</span> : null}
          <strong className={tone}>{text(element.value)}</strong>
          {element.change ? <span className="meta">{text(element.change)}</span> : null}
        </div>
      )
    case 'badge':
      return <span className={['shown-composed-badge', tone].filter(Boolean).join(' ')}>{text(element.text)}</span>
    case 'image': {
      const path = hostImage(element.url)
      if (path) {
        const name = text(element.label) || path.split(/[\\/]/).pop()!
        const waiting = (
          <span className="shown-composed-image waiting" role="img" aria-label={text(element.label) || undefined}>
            <Icon name="image" />
          </span>
        )
        return <GatewayPicture path={path} name={name} className="shown-composed-image" fallback={waiting} />
      }
      return drawnImage(element.url) ? <img className="shown-composed-image" src={text(element.url)} alt={text(element.label)} referrerPolicy="no-referrer" /> : null
    }
    case 'progress':
      return (
        <div className="shown-progress">
          {element.label ? <span className="meta">{text(element.label)}</span> : null}
          <div className="shown-bar">
            <span style={{ width: `${share(element.progress, 1) * 100}%` }} />
          </div>
        </div>
      )
    case 'chart':
      return (
        <div className="shown-composed-data">
          {element.label ? <span className="meta">{text(element.label)}</span> : null}
          <CardChart value={element.chart} label={text(element.label)} />
        </div>
      )
    case 'table':
      return (
        <div className="shown-composed-data">
          {element.label ? <span className="meta">{text(element.label)}</span> : null}
          <CardTable value={element.table} />
        </div>
      )
    case 'divider':
      return <hr className="shown-composed-divider" />
    default:
      // An icon names an SF Symbol, which a computer doesn't have.
      return null
  }
}

function CardBody({ card }: { card: Card }) {
  switch (card.type) {
    case 'chart':
      return <CardChart value={card.chart} label={text(card.title)} />
    case 'weather':
      return <WeatherCard card={card} />
    case 'comparison':
      return <ComparisonCard card={card} />
    case 'media':
      return <MediaCard card={card} />
    case 'map':
    case 'place':
    case 'places':
      return <PlacesCard card={card} />
    case 'diff':
      return <DiffCard card={card} />
    case 'review':
      return <ReviewCard card={card} />
    case 'contact':
      return (
        <div className="shown-people">
          {people(card).map((person, index) => (
            <PersonRow key={index} person={person} />
          ))}
        </div>
      )
    case 'stats':
      return (
        <div className="shown-stats">
          {list(card.stats).map((stat, index) => (
            <div key={index} className="shown-stat">
              <span className="meta">{text(stat.label)}</span>
              <strong className={stat.tone === 'good' ? 'good' : stat.tone === 'bad' ? 'bad' : undefined}>{text(stat.value)}</strong>
              {stat.change ? (
                <span className={`shown-change ${text(stat.trend)}`}>
                  {stat.trend === 'up' ? '▲ ' : stat.trend === 'down' ? '▼ ' : ''}
                  {text(stat.change)}
                </span>
              ) : null}
              {stat.detail ? <span className="meta">{text(stat.detail)}</span> : null}
            </div>
          ))}
        </div>
      )
    case 'table':
      return <CardTable value={card.table} />
    case 'checklist':
      return <Checklist card={card} />
    case 'steps':
      return (
        <ol className="shown-steps">
          {list(card.steps).map((step, index) => (
            <li key={index}>
              <span>{text(step.text)}</span>
              {number(step.timer) ? <span className="meta">{'\u00a0· '}{timerText(number(step.timer)!)}</span> : null}
            </li>
          ))}
        </ol>
      )
    case 'list':
      return (
        <ul className="shown-list">
          {list(card.list).map((row, index) => (
            <li key={index}>
              <div>
                {row.url ? (
                  <a href={text(row.url)} target="_blank" rel="noreferrer">
                    {text(row.title)}
                  </a>
                ) : (
                  <strong>{text(row.title)}</strong>
                )}
                {row.detail ? <div className="meta">{text(row.detail)}</div> : null}
              </div>
              {row.value ? <span className="shown-value">{text(row.value)}</span> : null}
            </li>
          ))}
        </ul>
      )
    case 'progress':
      return (
        <div className="shown-progress">
          {list(card.progress).map((row, index) => {
            const goal = number(row.goal)
            const value = number(row.value) ?? 0
            const unit = text(row.unit)
            return (
              <div key={index}>
                <div className="shown-progress-top">
                  <span>{text(row.label)}</span>
                  <span className="meta">
                    {goal ? `${value.toLocaleString()} / ${goal.toLocaleString()}` : `${Math.round(share(value, goal) * 100)}%`}
                    {unit ? ` ${unit}` : ''}
                  </span>
                </div>
                <div className="shown-bar">
                  <span style={{ width: `${share(value, goal) * 100}%` }} />
                </div>
              </div>
            )
          })}
        </div>
      )
    case 'callout':
      return <Callout card={card} />
    case 'status': {
      const status = (card.status ?? {}) as Record<string, unknown>
      const progress = number(status.progress)
      return (
        <div className={`shown-status ${text(status.phase)}`}>
          <strong>{text(status.state)}</strong>
          {status.detail ? <span className="meta">{text(status.detail)}</span> : null}
          {progress !== undefined ? (
            <div className="shown-bar">
              <span style={{ width: `${share(progress, 1) * 100}%` }} />
            </div>
          ) : null}
          {status.eta ? <span className="meta">{text(status.eta)}</span> : null}
          {list(status.milestones).length ? (
            <ul className="shown-milestones">
              {list(status.milestones).map((step, index) => (
                <li key={index} className={step.done === true ? 'done' : undefined}>
                  <Icon name={step.done === true ? 'check' : 'clock'} />
                  {text(step.label)}
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      )
    }
    case 'timeline':
      return (
        <div className="shown-timeline">
          {list(card.timeline).map((day, index) => (
            <div key={index} className="shown-day">
              <div className="shown-day-head">
                <strong>{text(day.label)}</strong>
                {day.title ? <span className="meta">{'\u00a0· '}{text(day.title)}</span> : null}
              </div>
              <ul>
                {list(day.stops).map((stop, stopIndex) => (
                  <li key={stopIndex}>
                    {stop.time ? <span className="shown-time">{text(stop.time)}</span> : null}
                    <span>
                      {text(stop.text)}
                      {stop.place ? <span className="meta">{'\u00a0· '}{text(stop.place)}</span> : null}
                      {stop.note ? <div className="meta">{text(stop.note)}</div> : null}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      )
    default:
      return null
  }
}

function timerText(seconds: number): string {
  if (seconds < 60) return t('{count} s', { count: seconds })
  if (seconds < 3600) return t('{count} min', { count: Math.round(seconds / 60) })
  return t('{count} h', { count: Math.round((seconds / 3600) * 10) / 10 })
}

/** A table to sort: a column's header sorts by it, numbers as numbers. */
function CardTable({ value }: { value: unknown }) {
  const table = (value ?? {}) as { columns?: unknown; rows?: unknown }
  return <SortableTable columns={strings(table.columns)} rows={Array.isArray(table.rows) ? table.rows.map(strings) : []} />
}

function SortableTable({ columns, rows }: { columns: string[]; rows: string[][] }) {
  const [sort, setSort] = useState<{ column: number; up: boolean } | null>(null)
  const sorted = sort
    ? [...rows].sort((a, b) => {
        const x = a[sort.column] ?? ''
        const y = b[sort.column] ?? ''
        const nx = Number(x.replace(/[^0-9.-]/g, ''))
        const ny = Number(y.replace(/[^0-9.-]/g, ''))
        const order = x.trim() && y.trim() && Number.isFinite(nx) && Number.isFinite(ny) && /\d/.test(x) && /\d/.test(y) ? nx - ny : x.localeCompare(y)
        return sort.up ? order : -order
      })
    : rows
  return (
    <div className="shown-table">
      <table>
        <thead>
          <tr>
            {columns.map((column, index) => (
              <th key={index}>
                <button onClick={() => setSort(current => ({ column: index, up: current?.column === index ? !current.up : true }))}>
                  {column}
                  {sort?.column === index ? (sort.up ? ' ▲' : ' ▼') : ''}
                </button>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {sorted.map((row, index) => (
            <tr key={index}>
              {columns.map((_, cell) => (
                <td key={cell}>{row[cell] ?? ''}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

/** A checklist the user ticks: how many are done, then its items under their groups (state/checklists.ts keeps the ticks). */
function Checklist({ card }: { card: Card }) {
  const { ticked, toggle } = useChecklist(card)
  const items = list(card.checklist)
  const done = items.filter(item => ticked.has(tickKey(text(item.text)))).length
  return (
    <div className="shown-checklist">
      <div className="meta">{t('{done} of {total} done', { done, total: items.length })}</div>
      {checklistGroups(items).map(group => (
        <div key={group.name}>
          {group.name ? <div className="shown-group">{group.name}</div> : null}
          <ul aria-label={group.name || undefined}>
            {group.items.map((item, index) => (
              <li key={index}>
                <label>
                  <input type="checkbox" checked={ticked.has(tickKey(item))} disabled={!toggle} onChange={() => toggle?.(item)} />
                  <span>{item}</span>
                </label>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </div>
  )
}

/** A callout, after the phone's: its tone's mark, its title or else its tone's name, and what it says. */
function Callout({ card }: { card: Card }) {
  const callout = (card.callout ?? {}) as { text?: unknown; tone?: unknown }
  const tone = callout.tone === 'tip' || callout.tone === 'warning' ? callout.tone : 'note'
  const names = { tip: t('Tip'), note: t('Note'), warning: t('Warning') }
  return (
    <div className={`shown-callout ${tone}`}>
      <Icon name={tone === 'tip' ? 'lightbulb' : tone === 'warning' ? 'warning' : 'info'} />
      <div>
        <h4>{card.title || names[tone]}</h4>
        <Markdown text={text(callout.text)} />
      </div>
    </div>
  )
}

/**
 * A contact card's person, after the phone's RichPersonRow: who they are,
 * how to reach them, and a text Hermes wrote for the user. Send text copies
 * it and opens Messages to them, where the user pastes and sends it:
 * nothing is sent for them.
 */
function PersonRow({ person }: { person: Person }) {
  const [copied, setCopied] = useState(false)
  const [photoFailed, setPhotoFailed] = useState(false)
  const recipient = textRecipient(person)
  const phone = dialable(person.phone)
  const initials = person.name
    .split(/\s+/)
    .slice(0, 2)
    .map(word => word.charAt(0))
    .join('')
    .toUpperCase()
  const open = (link: string) => window.open(link, '_blank', 'noopener')
  return (
    <div className="shown-person">
      <div className="shown-person-head">
        <span className="shown-person-avatar" aria-hidden="true">
          {person.photo && !photoFailed ? <img src={person.photo} alt="" referrerPolicy="no-referrer" onError={() => setPhotoFailed(true)} /> : initials}
        </span>
        <div>
          <strong>{person.name}</strong>
          {person.detail ? <div className="meta">{person.detail}</div> : null}
        </div>
      </div>
      {person.phone ? <div className="shown-person-line">{person.phone}</div> : null}
      {person.email ? <div className="shown-person-line">{person.email}</div> : null}
      {person.address ? <div className="shown-person-line">{person.address}</div> : null}
      {person.note ? <div className="meta shown-person-note">{person.note}</div> : null}
      {person.message ? (
        <div className="shown-person-message" aria-label={t('Text to send')}>
          {person.message}
        </div>
      ) : null}
      <div className="shown-person-actions">
        {recipient && person.message ? (
          <button
            className="primary"
            onClick={() => {
              void navigator.clipboard.writeText(person.message!).then(
                () => setCopied(true),
                () => undefined
              )
              open(smsLink(recipient))
            }}
          >
            {copied ? t('Copied') : t('Send text')}
          </button>
        ) : null}
        {phone ? <button onClick={() => open(`tel:${phone}`)}>{t('Call')}</button> : null}
        {phone && !person.message ? <button onClick={() => open(smsLink(phone))}>{t('Message')}</button> : null}
        {person.email ? <button onClick={() => open(mailtoLink(person.email!))}>{t('Email')}</button> : null}
        {person.url ? <button onClick={() => open(person.url!)}>{t('Website')}</button> : null}
      </div>
      {copied ? <p className="meta">{t('The text is copied: paste it in Messages and send it there.')}</p> : null}
    </div>
  )
}
