import { describe, expect, it } from 'vitest'
import { delimitedRows, tableRecords } from '../src/renderer/src/state/delimitedTable'

describe('a complete CSV or TSV read', () => {
  it('keeps quoted delimiters and newlines, escaped quotes, blanks and the last empty field', () => {
    expect(delimitedRows('/r/file.CSV', '\uFEFF,,Title\r\n"one, two","x\r\ny","""ok"""\r  ,🌱,\n')).toEqual([
      ['', '', 'Title'], ['one, two', 'x\r\ny', '"ok"'], ['  ', '🌱', '']
    ])
    expect(delimitedRows('C:\\a.tsv', '"a\tb"\tx,y\n1\t')).toEqual([['a\tb', 'x,y'], ['1', '']])
    expect(delimitedRows('x.csv', ',')).toEqual([['', '']])
  })

  it('never guesses from the body or silently repairs a damaged record', () => {
    expect(delimitedRows('csv.txt', 'a,b')).toBeNull()
    for (const text of ['', 'a;b', 'a\tb', 'a,b\nx', 'a,b\nx,y,z', 'a,b\n\nx,y', '"a","x', '"a"b,c', 'a,b"', 'a,\0', 'a,\ufffd', 'a,\ud800']) {
      expect(delimitedRows('x.csv', text)).toBeNull()
    }
  })

  it('falls back as a whole at the record, column, cell, field and input bounds', () => {
    expect(delimitedRows('x.csv', 'a,b\n'.repeat(5000))).toHaveLength(5000)
    for (const text of ['a,b\n'.repeat(5001), ','.repeat(64), (','.repeat(10) + '\n').repeat(5000),
      'a,' + 'x'.repeat(16_385), ('a,' + 'x'.repeat(8192) + '\n').repeat(64)]) {
      expect(delimitedRows('x.csv', text)).toBeNull()
    }
  })

  it('orders simple signed decimals without changing their spelling or stripping mixed text', () => {
    const rows = delimitedRows('x.csv', 'n,label\n-2,Bay 20\n-10,Bay 3\n1.2,Bay 1\n1.10,Bay 2')!
    expect(tableRecords(rows, true, '', { column: 0, descending: false })).toEqual([2, 1, 4, 3])
    expect(tableRecords(rows, true, '', { column: 1, descending: false })).toEqual([3, 4, 2, 1])
    expect(rows[4]).toEqual(['1.10', 'Bay 2'])
  })

  it('keeps exact decimal order, equal spellings stable and blanks last in either direction', () => {
    const large = '9'.repeat(64)
    const values = ['', '-2', '-10', '2', '10', '0.2', '0.11', '-0.00', '+00', '0', '  ',
      '-1' + large, '-2' + large, '02.000', '1' + large, '1' + large.slice(1) + '8',
      '-0.01', '-0.001', '0.' + '0'.repeat(63) + '1']
    const rows = [['Amount', 'Key'], ...values.map(value => [value, value.trim() ? 'keep' : ''])]
    const order = (descending: boolean, query = '') => tableRecords(rows, true, query, { column: 0, descending })
    const ascending = [13, 12, 3, 2, 17, 18, 8, 9, 10, 19, 7, 6, 4, 14, 5, 16, 15, 1, 11]
    expect(order(false)).toEqual(ascending)
    expect(order(false, 'keep')).toEqual(ascending.slice(0, -2))
    expect(order(true)).toEqual([15, 16, 5, 4, 14, 6, 7, 19, 8, 9, 10, 18, 17, 2, 3, 12, 13, 1, 11])
    expect(rows.slice(1).map(row => row[0])).toEqual(values)
  })

  it('keeps a natural text column even when filtering out its only non-decimal value', () => {
    for (const label of ['Bay 1', '1e3', '=10+1', '.5', '1.', ' 3', '+']) {
      const rows = [[label, ''], ['0.2', 'keep'], ['0.11', 'keep']]
      const sort = { column: 0, descending: false }
      expect(tableRecords(rows, false, 'keep', sort)).toEqual([1, 2])
      expect(tableRecords(rows, true, 'keep', sort)).toEqual([2, 1])
    }
  })

  it('filters literal substrings and sorts naturally with stable ties and original record identity', () => {
    const rows = delimitedRows('x.csv', 'a,a\n10,A.*\n2,b\n10,a.*\n1,c')!
    expect(tableRecords(rows, true, 'A.*', null)).toEqual([1, 3])
    expect(tableRecords(rows, true, '', { column: 0, descending: false })).toEqual([4, 2, 1, 3])
    expect(tableRecords(rows, true, '', { column: 0, descending: true })).toEqual([1, 3, 2, 4])
    expect(tableRecords(rows, false, '', null)).toEqual([0, 1, 2, 3, 4])
  })
})
