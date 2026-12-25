import { useContext, useEffect, useState } from 'react'
import { t } from '@shared/i18n'
import { drawnButton, runButton, text, type Card } from '../state/boards'
import {
  CardChatContext,
  MAX_FIELD_TEXT,
  fieldValues,
  numberRange,
  numberText,
  numbersFit,
  startingValue,
  plainMessage,
  sendTap,
  setTapState,
  tapKey,
  tapMessage,
  tapState,
  useTapStates,
  TapNotSent,
  type Field
} from '../state/cardActions'
import { usePageDialogs } from '../state/dialogs'

/**
 * A card's buttons, after the phone's RichCardButtonRow: Open opens the link and Copy puts its text on the
 * clipboard anywhere; Send and a tap only in a chat that can send (CardChatContext), and only while it can. A tap
 * waits while a number field is out of range, shows its spinner on the way and Sent once it went. A button with
 * `confirm` (or a destructive tap) asks first, and the answer is checked again before it goes.
 */
export function CardButtons({
  card,
  buttons,
  values = {},
  onRun
}: {
  card: Card
  buttons: Record<string, unknown>[]
  values?: Record<string, string>
  /** A run button tapped (its place in `buttons`): the card's code runs it. Without it, run buttons are off. */
  onRun?: (index: number) => void
}) {
  const place = useContext(CardChatContext)
  // A kept card is on a page, not in a chat: open, copy and run only.
  const context = place?.page ? null : place
  const dialogs = usePageDialogs()
  const [copied, setCopied] = useState<number | null>(null)
  const [failed, setFailed] = useState<'unreached' | 'unsent' | null>(null)
  // Copied says so for a moment, so a later click still tells the user something.
  useEffect(() => {
    if (copied === null) return
    const timer = window.setTimeout(() => setCopied(null), 2000)
    return () => window.clearTimeout(timer)
  }, [copied])
  useTapStates()
  const shown = buttons.filter(
    button =>
      drawnButton(button) ||
      runButton(button) ||
      // As the phone's schema: a card never sends a command, a reference or a shell line as the user's message.
      (context && typeof button.label === 'string' && button.action === 'send' && typeof button.target === 'string' && plainMessage(button.target)) ||
      (context?.taps && typeof button.label === 'string' && plainMessage(button.label) && button.action === 'tap' && typeof button.id === 'string')
  )
  if (!shown.length) return null
  const fit = numbersFit(card, values)
  const stateOf = (button: Record<string, unknown>) =>
    context && button.action === 'tap' ? tapState(tapKey(card, text(button.id), context.chat)) : null
  const disabled = (button: Record<string, unknown>) => {
    if (button.action === 'open' || button.action === 'copy') return false
    // A run button changes only the card, here: it waits on nothing but the card's code.
    if (button.action === 'run') return !onRun
    if (!context?.canSend) return true
    return button.action === 'tap' && (stateOf(button) !== null || !fit)
  }
  const run = (button: Record<string, unknown>, index: number) => {
    if (button.action === 'open') return void window.open(text(button.target), '_blank', 'noopener')
    if (button.action === 'copy') return void navigator.clipboard.writeText(text(button.target)).then(() => setCopied(index), () => undefined)
    if (button.action === 'run') return void onRun?.(buttons.indexOf(button))
    // Asked first, the chat may have turned busy or a draft been typed meanwhile: checked again.
    const now = context?.latest()
    if (!context || !now || now.chat !== context.chat || !now.canSend) return
    if (button.action === 'send') return void context.send(text(button.target))
    if (!numbersFit(card, values) || stateOf(button)) return
    const key = tapKey(card, text(button.id), context.chat)
    setTapState(key, 'sending')
    setFailed(null)
    sendTap(context, card, text(button.id), fieldValues(card, values), tapMessage(text(button.label), card.title)).then(
      () => setTapState(key, 'sent'),
      error => {
        setTapState(key, null)
        setFailed(error instanceof TapNotSent && error.reached ? 'unsent' : 'unreached')
      }
    )
  }
  return (
    <>
      <div className="shown-person-actions shown-card-actions">
        {shown.map((button, index) => {
          const state = stateOf(button)
          const label = text(button.label)
          return (
            <button
              key={index}
              className={button.style === 'primary' ? 'primary' : button.style === 'destructive' ? 'destructive' : undefined}
              disabled={disabled(button)}
              aria-label={state === 'sent' ? `${label}, ${t('Sent')}` : undefined}
              onClick={() => {
                const asks = typeof button.confirm === 'string' || (button.style === 'destructive' && button.action === 'tap')
                if (!asks) return run(button, index)
                const asked = context?.chat
                void dialogs
                  .ask(text(button.confirm) || label, { confirm: label, destructive: button.style === 'destructive' })
                  .then(ok => ok && context?.latest()?.chat === asked && run(button, index))
              }}
            >
              {state === 'sending' ? '…' : state === 'sent' ? `✓ ${t('Sent')}` : copied === index ? t('Copied') : label}
            </button>
          )
        })}
      </div>
      {failed ? (
        <div className="meta bad">
          {failed === 'unsent' ? t("The tap's message didn't go, so Hermes didn't hear it. Try again.") : t("The tap didn't reach Hermes. Try again.")}
        </div>
      ) : null}
    </>
  )
}

/**
 * A composed card's field, after the phone's RichFieldView: text (up to the host's 2,000 characters), a number
 * (with its range under it while it's out of it), a choice, a toggle, or a date that stays Not set until a day is
 * picked, so a tap never sends a day the user didn't choose.
 */
export function CardField({ field, value, onChange }: { field: Field; value: string; onChange: (value: string) => void }) {
  const label = text(field.label)
  const name = label || text(field.id)
  const placeholder = text(field.placeholder) || undefined
  const control = (() => {
    switch (field.input) {
      case 'number': {
        const fits = numberText(field, value) !== null
        return (
          <>
            <input type="text" inputMode="decimal" aria-label={name} aria-invalid={!fits} placeholder={placeholder} value={value} onChange={e => onChange(e.target.value)} />
            {fits ? null : <span className="meta bad">{numberRange(field)}</span>}
          </>
        )
      }
      case 'slider': {
        const number = numberOr(value, field)
        // With no max it goes to 100, as a web page's slider does, or to its value when that's past 100.
        const { min, max, step } = numberBounds(field, Math.max(100, number))
        const shown = String(Math.min(max, Math.max(min, number)))
        return (
          <span className="shown-field-slider">
            <input type="range" aria-label={name} min={min} max={max} step={step} value={shown} onChange={e => onChange(e.target.value)} />
            <span className="meta">{shown}</span>
          </span>
        )
      }
      case 'stepper': {
        const { min, max, step } = numberBounds(field)
        const number = numberOr(value, field)
        const less = stepped(number, -step, step, min)
        const more = stepped(number, step, step, min)
        return (
          <span className="shown-field-stepper" role="group" aria-label={name}>
            <button type="button" className="chip" aria-label={t('Decrease')} disabled={Number(less) < min} onClick={() => onChange(less)}>
              −
            </button>
            <span aria-live="polite">{String(number)}</span>
            <button type="button" className="chip" aria-label={t('Increase')} disabled={Number(more) > max} onClick={() => onChange(more)}>
              +
            </button>
          </span>
        )
      }
      case 'segmented':
        // Buttons that say which is chosen: each is its own tab stop, as a row of buttons is.
        return (
          <span className="shown-field-segmented" role="group" aria-label={name}>
            {optionsOf(field).map(option => (
              <button key={option} type="button" aria-pressed={option === value} className={option === value ? 'chip on' : 'chip'} onClick={() => onChange(option)}>
                {option}
              </button>
            ))}
          </span>
        )
      case 'choice': {
        const options = optionsOf(field)
        return (
          <select aria-label={name} value={value} onChange={e => onChange(e.target.value)}>
            {options.includes(value) ? null : <option value={value}>–</option>}
            {options.map(option => (
              <option key={option} value={option}>
                {option}
              </option>
            ))}
          </select>
        )
      }
      case 'toggle':
        return (
          <label className="shown-field-toggle">
            <input type="checkbox" checked={value === 'on'} onChange={e => onChange(e.target.checked ? 'on' : 'off')} />
            <span>{name}</span>
          </label>
        )
      case 'date': {
        if (!value) {
          return (
            <button type="button" className="chip" aria-label={name} onClick={() => onChange(today())}>
              {t('Not set')}
            </button>
          )
        }
        const timed = value.includes('T')
        return (
          <span className="shown-field-date">
            <input type={timed ? 'datetime-local' : 'date'} aria-label={name} value={value} onChange={e => e.target.value && onChange(e.target.value.slice(0, timed ? 16 : 10))} />
            {/* A field Hermes left without a day can go back to none. */}
            {typeof field.value === 'string' ? null : (
              <button type="button" className="chip" onClick={() => onChange('')}>
                {t('Clear')}
              </button>
            )}
          </span>
        )
      }
      default: {
        const lines = typeof field.lines === 'number' ? field.lines : 1
        // The host keeps this much, counted in code points, so the card holds no more than reaches Hermes.
        const kept = (next: string) => onChange([...next].slice(0, MAX_FIELD_TEXT).join(''))
        return lines > 1 ? (
          <textarea aria-label={name} rows={lines} placeholder={placeholder} value={value} onChange={e => kept(e.target.value)} />
        ) : (
          <input type="text" aria-label={name} placeholder={placeholder} value={value} onChange={e => kept(e.target.value)} />
        )
      }
    }
  })()
  return (
    <div className="shown-field">
      {label && field.input !== 'toggle' ? <span className="meta">{label}</span> : null}
      {control}
    </div>
  )
}

const optionsOf = (field: Field): string[] => (Array.isArray(field.options) ? field.options.filter((o): o is string => typeof o === 'string') : [])

/** A slider's or a stepper's range and step: a slider with no max goes to 100, as a web page's does; a step of 1. */
function numberBounds(field: Field, max = Infinity) {
  const step = typeof field.step === 'number' && field.step > 0 ? field.step : 1
  return { min: typeof field.min === 'number' ? field.min : max === Infinity ? -Infinity : 0, max: typeof field.max === 'number' ? field.max : max, step }
}

/** A value as a number, or where the field starts with none (its min, or 0) when it isn't one, so it never sticks. */
function numberOr(value: string, field: Field): number {
  const number = Number(value.trim() === '' ? NaN : value)
  return Number.isFinite(number) ? number : Number(startingValue({ ...field, value: undefined }))
}

/** How many decimals a number is written with, an exponent's (1e-7) counted. */
function decimals(number: number): number {
  const written = String(number)
  const exponent = written.match(/e-(\d+)$/)
  const fraction = (written.split('e')[0]!.split('.')[1] ?? '').length
  return Math.min(20, exponent ? Number(exponent[1]) + fraction : fraction)
}

/**
 * A stepper's next value, written with no more decimals than its step and its min have, so 0.1 + 0.2 reads 0.3
 * and a stepper from 0.05 by 0.1 goes 0.15, 0.25.
 */
function stepped(number: number, by: number, step: number, min = 0): string {
  const places = Math.max(decimals(step), Number.isFinite(min) ? decimals(min) : 0)
  return String(Number((number + by).toFixed(places)))
}

/** Today as a date field writes it, on this computer's calendar. */
function today(): string {
  const now = new Date()
  const two = (n: number) => String(n).padStart(2, '0')
  return `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}`
}

