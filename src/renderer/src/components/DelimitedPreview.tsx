import { useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { t } from '@shared/i18n'
import { isEnvironmentFile } from '../state/artifactEditing'
import { delimitedRows, tableRecords, type TableSort } from '../state/delimitedTable'
import './delimitedPreview.css'

const pageSize = 25

type TableShown = { columns: number; source: boolean; header: boolean; query: string; sort: TableSort; page: number }

/** What one open file's table showed, kept by its viewer while the editor or another tab takes its place. */
export type KeptTable = { current: TableShown | null }

type Props = { path: string; text: string; truncated?: boolean; kept?: KeptTable; children: ReactNode }

/** A view of the same read as Source. Edits and downloads still use the original file. */
export function DelimitedPreview({ path, text, truncated, kept, children }: Props) {
  const rows = useMemo(() => truncated || isEnvironmentFile(path) ? null : delimitedRows(path, text), [path, text, truncated])
  if (!rows) return children
  return <TableView key={path} rows={rows} kept={kept}>{children}</TableView>
}

function TableView({ rows, kept, children }: { rows: string[][]; kept?: KeptTable; children: ReactNode }) {
  const [before] = useState(() => (kept?.current?.columns === rows[0].length ? kept.current : null))
  const [source, setSource] = useState(before?.source ?? false)
  const [wantsHeader, setHeader] = useState(before?.header ?? true)
  const [query, setQuery] = useState(before?.query ?? '')
  const [sort, setSort] = useState<TableSort>(before?.sort ?? null)
  const [page, setPage] = useState(before?.page ?? 0)
  // A file of one row shows that row, whatever the switch says.
  const header = wantsHeader && rows.length > 1
  useLayoutEffect(() => {
    if (kept) kept.current = { columns: rows[0].length, source, header: wantsHeader, query, sort, page }
  }, [kept, rows, source, wantsHeader, query, sort, page])
  const scroll = useRef<HTMLDivElement>(null)
  const [previous, setPrevious] = useState(rows)
  // The same file read again: rows Hermes added keep the filter and the sort, and other columns start over.
  if (previous !== rows) {
    setPrevious(rows)
    if (previous[0].length !== rows[0].length) {
      setHeader(true)
      setQuery('')
      setSort(null)
      setPage(0)
    }
  }
  const records = useMemo(() => tableRecords(rows, header, query, sort), [rows, header, query, sort])
  const pages = Math.max(1, Math.ceil(records.length / pageSize))
  // A shorter reread can leave the page shown past the end.
  const shown = Math.min(page, pages - 1)
  const go = (index: number) => {
    if (scroll.current) scroll.current.scrollTop = 0
    setPage(index)
  }
  const toggle = (column: number) => {
    if (sort?.column !== column) setSort({ column, descending: false })
    else setSort(sort.descending ? null : { column, descending: true })
    go(0)
  }
  return (
    <>
      <div className="dt-tools">
        <button type="button" className="secondary" onClick={() => setSource(!source)}>{source ? t('Show Formatted') : t('Show Source')}</button>
        {!source && (
          <>
            <input type="search" aria-label={t('Filter')} placeholder={t('Filter')} value={query}
              onChange={e => { setQuery(e.target.value); go(0) }} />
            {rows.length > 1 && (
              <label>
                <input type="checkbox" checked={header} onChange={e => { setHeader(e.target.checked); go(0) }} />
                {t('First row is the header')}
              </label>
            )}
            <span role="status">{records.length} / {rows.length - Number(header)}</span>
          </>
        )}
      </div>
      {source ? children : (
        <>
          <div className="dt-scroll" role="region" tabIndex={0} aria-label={t('Table')} ref={scroll}>
            <table>
              <thead>
                <tr>
                  <th scope="col">#</th>
                  {rows[0].map((name, column) => {
                    const active = sort?.column === column
                    return (
                      <th key={column} scope="col" aria-sort={active ? sort.descending ? 'descending' : 'ascending' : undefined}>
                        <button type="button" className="link" onClick={() => toggle(column)}>
                          <span>{t('Column')} {column + 1}</span>
                          {header && name && <b dir="auto" title={name}>{name}</b>}
                          <span aria-hidden="true">{active ? sort.descending ? '↓' : '↑' : '↕'}</span>
                        </button>
                      </th>
                    )
                  })}
                </tr>
              </thead>
              <tbody>
                {records.slice(shown * pageSize, (shown + 1) * pageSize).map(index => (
                  <tr key={index}>
                    <th scope="row">{index + 1}</th>
                    {rows[index].map((value, column) => <td dir="auto" key={column}>{value}</td>)}
                  </tr>
                ))}
              </tbody>
            </table>
            {!records.length && <p className="meta">{t('No matches')}</p>}
          </div>
          {pages > 1 && (
            <div className="dt-tools">
              <button type="button" className="secondary" disabled={!shown} onClick={() => go(shown - 1)}>{t('Previous Page')}</button>
              <span>{t('Page')} {shown + 1} / {pages}</span>
              <button type="button" className="secondary" disabled={shown + 1 >= pages} onClick={() => go(shown + 1)}>{t('Next Page')}</button>
            </div>
          )}
        </>
      )}
    </>
  )
}
