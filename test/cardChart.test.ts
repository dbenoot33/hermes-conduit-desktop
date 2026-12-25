// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { describe, expect, it } from 'vitest'
import { drawnCard, type Card } from '../src/renderer/src/state/boards'
import { checkedCard } from '../src/renderer/src/state/cardRuntime'

// The tests are type-checked without JSX, so the component is loaded as it runs.
const { CardChart, ticks } = (await import('../src/renderer/src/components/CardChart' as string)) as {
  CardChart: (props: { value: unknown; label?: string }) => null
  ticks: (low: number, high: number) => number[]
}

const render = (element: ReturnType<typeof createElement>) => {
  const container = document.createElement('div')
  document.body.append(container)
  const root = createRoot(container)
  act(() => root.render(element))
  return {
    container,
    unmount: () => {
      act(() => root.unmount())
      container.remove()
    }
  }
}

const draw = (kind: string, series: number[][], labels = series[0]!.map((_, index) => `L${index}`), unit?: string) =>
  render(createElement(CardChart, { value: { kind, labels, series: series.map((values, at) => ({ name: `S${at}`, values })), unit }, label: 'Runs' }))

describe('a chart Hermes shows', () => {
  it('draws each kind with a mark for each value', () => {
    const marks: [string, number[][], string, number][] = [
      ['line', [[1, 2, 3], [3, 2, 1]], 'polyline', 2],
      ['area', [[1, 2, 3]], 'polygon', 1],
      ['bar', [[1, -2, 3], [3, 2, 1]], 'path', 6],
      ['stacked', [[1, 2, 3], [3, -2, 1]], 'path', 6],
      ['combo', [[1, 2, 3], [3, 2, 1]], 'path', 3],
      ['waterfall', [[5, -2, 1]], 'path', 3],
      ['histogram', [[1, 4, 2]], 'path', 3],
      ['range', [[1, 2, 3], [4, 5, 6]], 'rect', 3],
      ['scatter', [[1, 2, 3], [4, 5, 6], [7, 8, 9]], 'circle', 6],
      ['scatter', [[1, 2, 3]], 'path', 3],
      ['pie', [[1, 2, 0]], 'path', 2],
      ['donut', [[7, 0, 0]], 'path', 1],
      ['a kind to come', [[1, 2, 3]], 'path', 3]
    ]
    for (const [kind, series, mark, count] of marks) {
      const view = draw(kind, series)
      expect([kind, view.container.querySelectorAll(`svg[role=img] ${mark}`).length]).toEqual([kind, count])
      // Every coordinate is a number, whatever the values.
      expect(view.container.innerHTML).not.toMatch(/NaN|Infinity/)
      view.unmount()
    }
    const heat = draw('heatmap', [[1, 2, 3], [4, 5, 6]])
    expect(heat.container.querySelectorAll('svg[role=img] rect').length).toBe(6)
    heat.unmount()
  })

  it('tells a heatmap’s unnamed rows apart, and shows a tiny value’s digits', () => {
    const view = render(createElement(CardChart, { value: { kind: 'heatmap', labels: ['a'], series: [{ values: [0.00001234] }, { values: [2] }] } }))
    expect([...view.container.querySelectorAll('svg[role=img] title')].map(each => each.textContent)).toEqual(['1, a: 0.0000123', '2, a: 2'])
    view.unmount()
  })

  it('draws a single point, all zeros and a flat line', () => {
    for (const kind of ['line', 'area', 'bar', 'pie', 'donut', 'heatmap', 'waterfall', 'histogram', 'stacked']) {
      for (const values of [[0], [0, 0], [5, 5], [5]]) {
        const view = draw(kind, [values])
        expect(view.container.querySelector('svg')).toBeTruthy()
        expect(view.container.innerHTML).not.toMatch(/NaN|Infinity/)
        view.unmount()
      }
    }
    const same = draw('scatter', [[3, 3], [4, 4]])
    expect(same.container.innerHTML).not.toMatch(/NaN|Infinity/)
    same.unmount()
  })

  it('says every value, with its title and unit', () => {
    const view = draw('line', [[1, 2], [3, 4]], ['Mon', 'Tue'], 'km')
    expect(view.container.querySelector('svg')!.getAttribute('aria-label')).toBe('Runs. S0: Mon 1 km, Tue 2 km; S1: Mon 3 km, Tue 4 km')
    view.unmount()
  })

  it('puts round numbers on its axis', () => {
    expect(ticks(0, 1500)).toEqual([0, 500, 1000, 1500])
    expect(ticks(-2, 5)).toEqual([-2, 0, 2, 4])
    expect(ticks(0, 0.3)).toEqual([0, 0.1, 0.2, 0.3])
  })
})

describe('charts and tables in a composed card', () => {
  const chart = { kind: 'line', labels: ['a', 'b'], series: [{ name: 'S', values: [1, 2] }], unit: 'km' }
  const table = { columns: ['A', 'B'], rows: [['x', '1']] }
  const card = {
    type: 'composed',
    code: 'x',
    sections: [{ items: [
      { kind: 'chart', chart, bind: [{ to: 'labels', expr: 'l' }, { to: 'values', expr: 'v' }] },
      { kind: 'table', table, bind: [{ to: 'rows', expr: 'r' }] },
      { kind: 'chart', chart }
    ] }]
  } as unknown as Card
  const drawn = (first: unknown, second: unknown = table) =>
    (checkedCard(card, { sections: [{ items: [{ chart: first }, { table: second }, { chart: { ...chart, labels: ['no'], series: [{ values: [9] }] } }] }] }).sections as { items: Record<string, unknown>[] }[])[0]!.items

  it('are drawn here', () => expect(drawnCard(card)).toBe(true))

  it('take the values the code worked out, and keep what no bind sets', () => {
    const items = drawn({ kind: 'pie', labels: ['a', 'b', 'c'], series: [{ name: 'other', values: [1, 2, 3] }] }, { columns: ['no'], rows: [['y', '2'], ['z', '3']] })
    expect(items[0]!.chart).toEqual({ ...chart, labels: ['a', 'b', 'c'], series: [{ name: 'S', values: [1, 2, 3] }] })
    expect(items[1]!.table).toEqual({ columns: ['A', 'B'], rows: [['y', '2'], ['z', '3']] })
    expect(items[2]!.chart).toEqual(chart)
    expect(drawn(chart, { rows: [] })[1]!.table).toEqual({ columns: ['A', 'B'], rows: [] })
  })

  it('stay as they came when what the code worked out does not fit', () => {
    for (const bad of [null, { labels: ['a'], series: [{ values: [1, 2] }] }, { labels: ['a', 'b'], series: [{ values: [1, 'x'] }] }, { labels: ['a', 'b'], series: [] }, { labels: Array(61).fill('a'), series: [{ values: Array(61).fill(1) }] }]) {
      expect(drawn(bad)[0]!.chart).toEqual(chart)
    }
    for (const bad of [{ rows: [['x']] }, { rows: 'x' }, { rows: [['x', 1]] }, { rows: Array(51).fill(['x', '1']) }]) expect(drawn(chart, bad)[1]!.table).toEqual(table)
  })
})
