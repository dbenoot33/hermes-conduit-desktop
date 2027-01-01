// Only render complete rectangular files. A partial table can hide records or
// put values under the wrong heading. On any doubt keep the original text view.
export function delimitedRows(path: string, text: string): string[][] | null {
  const extension = /\.(csv|tsv)$/i.exec(path)?.[1].toLowerCase()
  if (!extension || !text || text.length > 512 * 1024 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffd\uD800-\uDFFF]/u.test(text)) return null
  const separator = extension === 'csv' ? ',' : '\t'
  const rows: string[][] = []
  let row: string[] = []
  let cells = 0
  let i = text.startsWith('\uFEFF') ? 1 : 0
  while (i <= text.length) {
    if (row.length >= 64 || rows.length >= 5000 || ++cells > 50_000) return null
    let value: string
    if (text[i] === '"') {
      const start = ++i
      while (true) {
        i = text.indexOf('"', i)
        if (i < 0) return null
        if (text[i + 1] !== '"') break
        i += 2
      }
      value = text.slice(start, i++).replaceAll('""', '"')
    } else {
      const start = i
      while (i < text.length && text[i] !== separator && text[i] !== '\r' && text[i] !== '\n') {
        if (text[i] === '"') return null
        i++
      }
      value = text.slice(start, i)
    }
    if (value.length > 16_384) return null
    row.push(value)
    if (text[i] === separator) {
      i++
      continue
    }
    if (row.length < 2 || (rows.length && row.length !== rows[0].length)) return null
    rows.push(row)
    row = []
    if (i === text.length) break
    if (text[i] === '\r') {
      i++
      if (text[i] === '\n') i++
    } else if (text[i] === '\n') i++
    else return null
    if (i === text.length) break
  }
  return rows
}

export type TableSort = { column: number; descending: boolean } | null

type Decimal = { negative: boolean; whole: string; fraction: string }

// Blank cells sort last. Any other text makes the entire column a text column.
function decimalKey(value: string): Decimal | 'blank' | 'text' {
  if (!value.trim()) return 'blank'
  const match = /^([+-]?)(\d+)(?:\.(\d+))?$/.exec(value)
  if (!match) return 'text'
  const whole = match[2].replace(/^0+/, '')
  const digits = match[3] ?? ''
  let end = digits.length
  while (end && digits[end - 1] === '0') end--
  const negative = match[1] === '-' && (whole.length > 0 || end > 0)
  return { negative, whole, fraction: digits.slice(0, end) }
}

function compareDigits(a: string, b: string): number {
  return a === b ? 0 : a < b ? -1 : 1
}

function compareDecimals(a: Decimal, b: Decimal): number {
  if (a.negative !== b.negative) return a.negative ? -1 : 1
  // Equal-width integers and fractions without trailing zeros compare digit by digit.
  const magnitude = a.whole.length - b.whole.length ||
    compareDigits(a.whole, b.whole) || compareDigits(a.fraction, b.fraction)
  return a.negative ? -magnitude : magnitude
}

// Keep source record numbers through filtering and stable sorting, including
// when a quoted field spans several source lines. Never rewrite cell contents.
export function tableRecords(rows: string[][], header: boolean, query: string, sort: TableSort): number[] {
  const needle = query.toLowerCase()
  const records: number[] = []
  for (let i = header ? 1 : 0; i < rows.length; i++) {
    if (!needle || rows[i].some(value => value.toLowerCase().includes(needle))) records.push(i)
  }
  // A reread can remove the sorted column before the viewer resets its state.
  if (sort && rows[0]?.[sort.column] !== undefined) {
    const { column, descending } = sort
    // Parse once per cell before comparing. Filtering must not change the column type.
    const keys = rows.map((row, index) => header && index === 0 ? 'blank' : decimalKey(row[column]))
    const mixed = keys.includes('text')
    const natural = new Intl.Collator(undefined, { numeric: true })
    records.sort((a, b) => {
      const left = keys[a], right = keys[b]
      if (left === 'blank') return right === 'blank' ? 0 : 1
      if (right === 'blank') return -1
      const order = mixed || left === 'text' || right === 'text'
        ? natural.compare(rows[a][column], rows[b][column])
        : compareDecimals(left, right)
      return descending ? -order : order
    })
  }
  return records
}
