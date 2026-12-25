import { useId, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react'
import { t } from '@shared/i18n'
import { list, number, strings, text } from '../state/boards'

/**
 * A chart Hermes shows (card-schema.json's `chart`), as a card of its own or inside a composed card, where its values
 * may follow the card's state. After the phone's RichChartView. Pointing at a chart, or the arrow keys once it has
 * the focus, reads out the values under a label; its accessible name says them all.
 */

type Series = { name: string; values: number[] }
type Chart = { kind: string; labels: string[]; series: Series[]; unit: string }

const WIDTH = 480
const HEIGHT = 200
const LEFT = 44
const RIGHT = 10
const TOP = 12
const BOTTOM = 24
/** app.css's --chart-1 to --chart-8, in that order; a slice past them is drawn in the neutral one. */
const COLORS = 8

/** Four decimals, or three digits where they'd all be zeros. */
const written = (value: number) => value.toLocaleString(undefined, value !== 0 && Math.abs(value) < 0.0001 ? { maximumSignificantDigits: 3 } : { maximumFractionDigits: 4 })
const axis = (value: number, most: number) =>
  most >= 10_000 ? value.toLocaleString(undefined, { notation: 'compact', maximumFractionDigits: 1 }) : value.toLocaleString(undefined, { maximumFractionDigits: 6 })
const color = (at: number) => (at < COLORS ? `var(--chart-${at + 1})` : 'var(--chart-rest)')

export function readChart(value: unknown): Chart | null {
  const chart = (value ?? {}) as Record<string, unknown>
  const labels = strings(chart.labels)
  const series = list(chart.series).map(line => {
    const values = Array.isArray(line.values) ? line.values : []
    return { name: text(line.name), values: labels.map((_, index) => number(values[index]) ?? 0) }
  })
  // A scatter needs an x and a y; one series alone is drawn as bars.
  const kind = chart.kind === 'scatter' && series.length < 2 ? 'bar' : text(chart.kind)
  return labels.length && series.length ? { kind, labels, series, unit: text(chart.unit) } : null
}

/** Round numbers across a span, zero among them when the span holds it: 0, 50, 100. */
export function ticks(low: number, high: number, about = 4): number[] {
  const span = high - low
  if (!(span > 0)) return [low]
  const raw = span / about
  const power = 10 ** Math.floor(Math.log10(raw))
  const step = ([1, 2, 5, 10].find(each => each * power >= raw) ?? 10) * power
  const first = Math.ceil(low / step - 1e-9)
  const count = Math.floor(high / step + 1e-9) - first
  return Array.from({ length: count + 1 }, (_, index) => Number(((first + index) * step).toPrecision(12)))
}

/** Where each change of a waterfall starts and ends. */
const running = (changes: number[]): [number, number][] => {
  let at = 0
  return changes.map(change => [at, (at += change)])
}

/** The least and the most a chart's marks reach; bars stand on zero, so theirs always holds it. */
function reach({ kind, labels, series }: Chart): [number, number] {
  const all =
    kind === 'waterfall'
      ? running(series[0]!.values).flat()
      : kind === 'stacked'
        ? labels.flatMap((_, index) => {
            const parts = series.map(line => line.values[index]!)
            return [parts.reduce((sum, part) => sum + Math.max(part, 0), 0), parts.reduce((sum, part) => sum + Math.min(part, 0), 0)]
          })
        : (kind === 'scatter' ? series.slice(1) : series).flatMap(line => line.values)
  const loose = kind === 'range' || kind === 'scatter'
  let low = Math.min(...all, ...(loose ? [] : [0]))
  let high = Math.max(...all, ...(loose ? [] : [0]))
  if (low === high) [low, high] = low === 0 ? [0, 1] : [Math.min(low, 0), Math.max(high, 0)]
  const room = loose ? (high - low) * 0.06 : 0
  return [low - room, high + room]
}

/** A bar from its base to its end, the end rounded. */
function Bar({ x, width, from, to, fill, square = false }: { x: number; width: number; from: number; to: number; fill: string; square?: boolean }) {
  const height = Math.abs(to - from)
  if (height < 0.1) return null
  const r = square ? 0 : Math.min(4, width / 2, height)
  const way = to < from ? 1 : -1
  return (
    <path
      fill={fill}
      d={`M${x},${from}V${to + way * r}Q${x},${to} ${x + r},${to}H${x + width - r}Q${x + width},${to} ${x + width},${to + way * r}V${from}Z`}
    />
  )
}

export function CardChart({ value, label }: { value: unknown; label?: string }) {
  const chart = readChart(value)
  if (!chart) return null
  if ((chart.kind === 'pie' || chart.kind === 'donut') && chart.series[0]!.values.some(each => each > 0)) return <Pie chart={chart} label={label} />
  if (chart.kind === 'heatmap') return <Heatmap chart={chart} label={label} />
  return <Plot chart={chart} label={label} />
}

/** Every value with its label, for a screen reader. */
function spoken({ labels, series, unit }: Chart, label?: string): string {
  const lines = series.map(line => {
    const values = labels.map((each, index) => `${each} ${written(line.values[index]!)}${unit ? ` ${unit}` : ''}`).join(', ')
    return line.name ? `${line.name}: ${values}` : values
  })
  return [label, lines.join('; ')].filter(Boolean).join('. ')
}

/** Which label the pointer or the arrow keys are at. */
function usePointed(count: number, find: (x: number, y: number) => number) {
  const [at, setAt] = useState<number | null>(null)
  const box = useRef<SVGSVGElement>(null)
  const pointed = at === null || at >= count ? null : at
  return {
    pointed,
    handlers: {
      ref: box,
      tabIndex: 0,
      onPointerMove: (event: PointerEvent) => {
        const bounds = box.current?.getBoundingClientRect()
        const view = box.current?.viewBox.baseVal
        if (!bounds?.width || !view) return
        setAt(find(((event.clientX - bounds.left) / bounds.width) * view.width, ((event.clientY - bounds.top) / bounds.height) * view.height))
      },
      onPointerLeave: () => setAt(null),
      onBlur: () => setAt(null),
      onKeyDown: (event: KeyboardEvent) => {
        const step = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0
        if (!step) return
        event.preventDefault()
        setAt(pointed === null ? (step > 0 ? 0 : count - 1) : Math.min(count - 1, Math.max(0, pointed + step)))
      }
    }
  }
}

/** The values under the pointed label, beside it. */
function Readout({ left, title, rows }: { left: number; title: string; rows: { fill?: string; name: string; value: string }[] }) {
  return (
    <div className="shown-chart-readout" style={left > 0.5 ? { right: `${(1 - left) * 100 + 2}%` } : { left: `${left * 100 + 2}%` }} aria-hidden="true">
      <span className="meta">{title}</span>
      {rows.map((row, index) => (
        <span key={index}>
          {row.fill ? <span className="shown-chart-dot" style={{ background: row.fill }} /> : null}
          {row.name ? <span className="meta">{row.name}</span> : null}
          <strong>{row.value}</strong>
        </span>
      ))}
    </div>
  )
}

function Legend({ names, unit }: { names: string[]; unit: string }) {
  if (names.length < 2 && !unit) return null
  return (
    <div className="shown-chart-legend meta">
      {names.length > 1
        ? names.map((name, index) => (
            <span key={index}>
              <span className="shown-chart-dot" style={{ background: color(index) }} />
              {name || t('Value')}
            </span>
          ))
        : null}
      {unit ? <span>{unit}</span> : null}
    </div>
  )
}

function Plot({ chart, label }: { chart: Chart; label?: string }) {
  const { kind, labels, series, unit } = chart
  const scatter = kind === 'scatter' && series.length > 1
  const [low, high] = reach(chart)
  const y = (value: number) => TOP + (HEIGHT - TOP - BOTTOM) * (1 - (value - low) / (high - low))
  const band = (WIDTH - LEFT - RIGHT) / labels.length
  const across = scatter ? series[0]!.values : []
  const [least, most] = scatter ? spread(across) : [0, 1]
  const x = (index: number) => (scatter ? LEFT + ((across[index]! - least) / (most - least)) * (WIDTH - LEFT - RIGHT) : LEFT + band * (index + 0.5))
  // One line wears the app's accent; several, colors told apart in either theme.
  const drawn = scatter ? series.slice(1) : series
  const fill = (at: number) => (drawn.length === 1 ? 'var(--accent)' : color(at))
  const { pointed, handlers } = usePointed(labels.length, (px, py) => {
    if (!scatter) return Math.min(labels.length - 1, Math.max(0, Math.floor((px - LEFT) / band)))
    let near = 0
    let least = Infinity
    labels.forEach((_, index) => {
      for (const line of drawn) {
        const far = Math.hypot(x(index) - px, y(line.values[index]!) - py)
        if (far < least) [near, least] = [index, far]
      }
    })
    return near
  })
  const shown = ticks(low, high)
  const size = Math.max(...shown.map(Math.abs))
  const every = Math.ceil(labels.length / 8)
  const zero = low <= 0 && high >= 0 ? y(0) : y(low)
  const slot = Math.min(24, Math.max(1, band * 0.7))
  const changes = kind === 'waterfall' ? running(series[0]!.values) : []

  const bars = (): ReactNode => {
    switch (kind) {
      case 'stacked':
        return labels.map((_, index) => {
          let up = 0
          let down = 0
          const parts = drawn.map((line, at) => {
            const value = line.values[index]!
            const from = value < 0 ? down : up
            const to = from + value
            if (value < 0) down = to
            else up = to
            return { at, from, to }
          })
          // Two pixels between parts; the last one drawn each way is the end of the bar.
          const ends = [parts.filter(part => part.to > part.from).at(-1), parts.filter(part => part.to < part.from).at(-1)]
          return parts.map(part => {
            const gap = part.from === 0 ? 0 : part.to > part.from ? -2 : 2
            const from = y(part.from) + (Math.abs(y(part.to) - y(part.from)) > 3 ? gap : 0)
            return <Bar key={`${index}-${part.at}`} x={x(index) - slot / 2} width={slot} from={from} to={y(part.to)} fill={fill(part.at)} square={!ends.includes(part)} />
          })
        })
      case 'waterfall':
        return changes.map(([from, to], index) => (
          <Bar key={index} x={x(index) - slot / 2} width={slot} from={y(from)} to={y(to)} fill={to < from ? color(1) : color(0)} />
        ))
      case 'range':
        return labels.map((_, index) => {
          const [one, other] = [y(series[0]!.values[index]!), y((series[1] ?? series[0]!).values[index]!)]
          const width = Math.min(12, slot)
          return <rect key={index} x={x(index) - width / 2} width={width} y={Math.min(one, other)} height={Math.max(2, Math.abs(one - other))} rx={Math.min(4, width / 2)} fill="var(--accent)" />
        })
      case 'histogram':
        return labels.map((_, index) => (
          <Bar key={index} x={x(index) - band / 2 + 1} width={Math.max(1, band - 2)} from={zero} to={y(series[0]!.values[index]!)} fill="var(--accent)" />
        ))
      case 'line':
      case 'area':
      case 'scatter':
        return null
      default: {
        // bar, a combo's first series, and any kind this app doesn't know yet.
        const beside = kind === 'combo' ? drawn.slice(0, 1) : drawn
        const width = Math.min(24, Math.max(1, (band * 0.8) / beside.length - (beside.length > 1 ? 2 : 0)))
        const whole = beside.length * (width + 2) - 2
        return beside.map((line, at) =>
          line.values.map((value, index) => <Bar key={`${at}-${index}`} x={x(index) - whole / 2 + at * (width + 2)} width={width} from={zero} to={y(value)} fill={fill(at)} />)
        )
      }
    }
  }

  const lined = kind === 'line' || kind === 'area' ? drawn.map((line, at) => ({ line, at })) : kind === 'combo' ? drawn.map((line, at) => ({ line, at })).slice(1) : []
  const reads = (index: number) => {
    const end = (value: number) => `${written(value)}${unit ? ` ${unit}` : ''}`
    if (kind === 'waterfall') return [{ name: '', value: `${changes[index]![1] >= changes[index]![0] ? '+' : ''}${end(series[0]!.values[index]!)}` }, { name: '=', value: end(changes[index]![1]) }]
    if (kind === 'range') return [{ name: '', value: series.map(line => written(line.values[index]!)).join(' – ') + (unit ? ` ${unit}` : '') }]
    return series.map((line, at) => {
      const place = scatter ? at - 1 : at
      return { name: line.name, value: end(line.values[index]!), fill: drawn.length > 1 && place >= 0 ? fill(place) : undefined }
    })
  }

  return (
    <div className="shown-chart">
      <div className="shown-chart-plot">
        <svg {...handlers} role="img" aria-label={spoken(chart, label)} viewBox={`0 0 ${WIDTH} ${HEIGHT}`}>
          {shown.map(tick => (
            <g key={tick}>
              <line className={tick === 0 ? 'shown-chart-axis zero' : 'shown-chart-axis'} x1={LEFT} x2={WIDTH - RIGHT} y1={y(tick)} y2={y(tick)} />
              <text className="shown-chart-label" textAnchor="end" x={LEFT - 6} y={y(tick) + 3.5}>
                {axis(tick, size)}
              </text>
            </g>
          ))}
          {pointed !== null ? <line className="shown-chart-at" x1={x(pointed)} x2={x(pointed)} y1={TOP} y2={HEIGHT - BOTTOM} /> : null}
          {bars()}
          {lined.map(({ line, at }) => {
            const points = line.values.map((value, index) => `${x(index)},${y(value)}`).join(' ')
            return (
              <g key={at}>
                {kind === 'area' ? <polygon fill={fill(at)} opacity={drawn.length > 1 ? 0.1 : 0.18} points={`${x(0)},${zero} ${points} ${x(labels.length - 1)},${zero}`} /> : null}
                {labels.length > 1 ? <polyline fill="none" stroke={fill(at)} strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" points={points} /> : null}
                {line.values.map((value, index) =>
                  index === pointed || labels.length === 1 ? <circle key={index} className="shown-chart-point" cx={x(index)} cy={y(value)} r={4} fill={fill(at)} /> : null
                )}
              </g>
            )
          })}
          {kind === 'scatter'
            ? drawn.map((line, at) =>
                line.values.map((value, index) => <circle key={`${at}-${index}`} className="shown-chart-point" cx={x(index)} cy={y(value)} r={index === pointed ? 7 : 5} fill={fill(at)} />)
              )
            : null}
          {scatter
            ? ticks(least, most, 6).map(tick => (
                <text key={tick} className="shown-chart-label" textAnchor="middle" x={LEFT + ((tick - least) / (most - least)) * (WIDTH - LEFT - RIGHT)} y={HEIGHT - 7}>
                  {axis(tick, Math.max(Math.abs(least), Math.abs(most)))}
                </text>
              ))
            : labels.map((each, index) =>
                index % every ? null : (
                  <text key={index} className="shown-chart-label" textAnchor="middle" x={x(index)} y={HEIGHT - 7}>
                    {fitted(each, band * every)}
                  </text>
                )
              )}
        </svg>
        {pointed !== null ? <Readout left={x(pointed) / WIDTH} title={labels[pointed]!} rows={reads(pointed)} /> : null}
      </div>
      {scatter && series[0]!.name ? <div className="shown-chart-legend meta shown-chart-across">{[series[0]!.name, drawn.length === 1 ? drawn[0]!.name : ''].filter(Boolean).join(' × ')}</div> : null}
      <Legend names={kind === 'range' || kind === 'waterfall' ? [] : drawn.map(line => line.name)} unit={unit} />
    </div>
  )
}

/** The span of a scatter's x values, with a little room at each end. */
function spread(values: number[]): [number, number] {
  const [low, high] = [Math.min(...values), Math.max(...values)]
  const room = (high - low || Math.abs(low) || 1) * 0.06
  return [low - room, high + room]
}

/** A label cut to the room it has under the plot. */
const fitted = (label: string, room: number): string => {
  const most = Math.max(2, Math.floor(room / 5.6))
  return label.length > most ? `${label.slice(0, most - 1).trimEnd()}…` : label
}

function Pie({ chart, label }: { chart: Chart; label?: string }) {
  const { labels, unit } = chart
  const values = chart.series[0]!.values.map(value => Math.max(value, 0))
  const total = values.reduce((sum, value) => sum + value, 0)
  let turned = 0
  const slices = values.map(value => {
    const from = turned
    turned += value / total
    return { from, to: turned }
  })
  const at = (turn: number, radius: number) => `${60 + radius * Math.sin(turn * 2 * Math.PI)},${60 - radius * Math.cos(turn * 2 * Math.PI)}`
  const inner = chart.kind === 'donut' ? 33 : 0
  return (
    <div className="shown-chart shown-chart-pie">
      <svg role="img" aria-label={spoken(chart, label)} viewBox="0 0 120 120">
        {slices.map(({ from, to }, index) => {
          if (to - from <= 0) return null
          // A whole circle can't be one arc, and has no neighbor to stand apart from.
          const whole = to - from > 0.99999
          const end = whole ? from + 0.99999 : to
          const large = end - from > 0.5 ? 1 : 0
          return (
            <path
              key={index}
              className={whole ? undefined : 'shown-chart-slice'}
              fill={color(index)}
              d={`M${at(from, 58)}A58,58 0 ${large} 1 ${at(end, 58)}L${inner ? at(end, inner) : '60,60'}${inner ? `A${inner},${inner} 0 ${large} 0 ${at(from, inner)}` : ''}Z`}
            >
              <title>{`${labels[index]}: ${written(values[index]!)}${unit ? ` ${unit}` : ''}`}</title>
            </path>
          )
        })}
      </svg>
      <div className="shown-chart-slices">
        {labels.map((each, index) => (
          <div key={index}>
            <span className="shown-chart-dot" style={{ background: color(index) }} />
            <span>{each}</span>
            <span className="meta">
              {written(values[index]!)}
              {unit ? ` ${unit}` : ''} · {Math.round((values[index]! / total) * 100)}%
            </span>
          </div>
        ))}
      </div>
    </div>
  )
}

function Heatmap({ chart, label }: { chart: Chart; label?: string }) {
  const id = useId()
  const { labels, series, unit } = chart
  const all = series.flatMap(line => line.values)
  const [low, high] = [Math.min(...all), Math.max(...all)]
  const row = Math.min(28, Math.max(16, 200 / series.length))
  // Rows told apart by their place where they have no name; one alone needs none.
  const names = series.map((line, index) => line.name || (series.length > 1 ? String(index + 1) : ''))
  const left = series.some(line => line.name) ? 72 : series.length > 1 ? 24 : 4
  const cell = (WIDTH - left - 4) / labels.length
  const height = row * series.length + 20
  const every = Math.ceil(labels.length / 12)
  // One hue, from a wash to full: more is stronger.
  const strength = (value: number) => (high === low ? 0.6 : 0.08 + 0.92 * ((value - low) / (high - low)))
  return (
    <div className="shown-chart">
      <svg role="img" aria-label={spoken(chart, label)} viewBox={`0 0 ${WIDTH} ${height}`}>
        {series.map((line, r) => (
          <g key={r}>
            {left > 4 ? (
              <text className="shown-chart-label" textAnchor="end" x={left - 6} y={r * row + row / 2 + 3}>
                {fitted(names[r]!, left - 6)}
              </text>
            ) : null}
            {line.values.map((value, index) => (
              <rect key={index} x={left + index * cell + 1} y={r * row + 1} width={Math.max(1, cell - 2)} height={row - 2} rx={3} fill="var(--accent)" fillOpacity={strength(value)}>
                <title>{`${names[r] ? `${names[r]}, ` : ''}${labels[index]}: ${written(value)}${unit ? ` ${unit}` : ''}`}</title>
              </rect>
            ))}
          </g>
        ))}
        {labels.map((each, index) =>
          index % every ? null : (
            <text key={index} className="shown-chart-label" textAnchor="middle" x={left + (index + 0.5) * cell} y={height - 6}>
              {fitted(each, cell * every)}
            </text>
          )
        )}
      </svg>
      <div className="shown-chart-legend meta">
        <span>
          {written(low)}
          <svg className="shown-chart-scale" viewBox="0 0 60 8" aria-hidden="true">
            <linearGradient id={id}>
              <stop offset="0" stopColor="var(--accent)" stopOpacity={0.08} />
              <stop offset="1" stopColor="var(--accent)" />
            </linearGradient>
            <rect width={60} height={8} rx={4} fill={`url(#${id})`} />
          </svg>
          {written(high)}
          {unit ? ` ${unit}` : ''}
        </span>
      </div>
    </div>
  )
}
