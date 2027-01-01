import { locale, t } from '@shared/i18n'
import type { LiveBar } from '../state/liveDoing'
import type { StepLimit } from '../state/stepLimit'
import { spanText } from '../state/runs'
import { useElapsed } from './Elapsed'

/** Most commands end long before their limit: a bar for each would only flash by. */
const COMMAND_SHOWS_AFTER_S = 5

const shows = (elapsed: number, limit: StepLimit) => !!limit.wait || elapsed >= COMMAND_SHOWS_AFTER_S

const percents = new Map<string | undefined, Intl.NumberFormat>()
function percentText(fraction: number): string {
  const language = locale()
  const format = percents.get(language) ?? new Intl.NumberFormat(language, { style: 'percent' })
  percents.set(language, format)
  return format.format(fraction)
}

/** Beside a running step's count: "· 40%" by its own word, else "· up to 1m 30s". */
export function StepBarText({ bar }: { bar: LiveBar }) {
  if (bar.fraction !== undefined) return <span className="time"> · {percentText(bar.fraction)}</span>
  return bar.limit && bar.since !== undefined ? <LimitText since={bar.since} limit={bar.limit} /> : null
}

function LimitText({ since, limit }: { since: number; limit: StepLimit }) {
  const elapsed = useElapsed(since)
  const time = spanText(limit.seconds, locale())
  return time && shows(elapsed, limit) ? <span className="time"> · {t('up to {time}', { time })}</span> : null
}

/**
 * How far a running step is: what the tool itself reports, else how much of the longest it can last has gone
 * (state/stepLimit.ts). Drawn only: the words beside the step's count say the same.
 */
export function StepBar({ bar }: { bar: LiveBar }) {
  if (bar.fraction !== undefined) return <Track fraction={bar.fraction} />
  return bar.limit && bar.since !== undefined ? <LimitTrack since={bar.since} limit={bar.limit} /> : null
}

/** Full past the limit, as the host can take a moment to answer. */
function LimitTrack({ since, limit }: { since: number; limit: StepLimit }) {
  const elapsed = useElapsed(since)
  return shows(elapsed, limit) ? <Track fraction={Math.min(1, elapsed / limit.seconds)} quiet={!limit.wait} /> : null
}

function Track({ fraction, quiet }: { fraction: number; quiet?: boolean }) {
  return (
    <span className={`step-bar${quiet ? ' command' : ''}`} aria-hidden="true">
      <span style={{ width: `${fraction * 100}%` }} />
    </span>
  )
}
