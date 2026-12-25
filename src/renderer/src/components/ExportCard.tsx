import { useMemo, useRef, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { t } from '@shared/i18n'
import type { Card } from '../state/boards'
import { DrawnCardContext, dataIn, exportCard, exportName, picturePageOf, type ExportPost } from '../state/cardExport'
import { tell } from '../state/dialogs'
import { HeaderMenu, useHeaderMenu, type HeaderMenuItem } from './HeaderMenu'

/**
 * A card with Export under it: its picture, its words, and each of its tables and charts as a CSV file, all as the
 * card stands on screen, once it's whole (`offered`). `beside` goes in the same line. `post` reaches the card's host, null where its plugin
 * can't write the words and the tables.
 */
export function ExportableCard({ card, profile, post, offered = true, beside, children }: { card: Card; profile: string; post: ExportPost | null; offered?: boolean; beside?: ReactNode; children: ReactNode }) {
  const drawn = useRef<Card | null>(null)
  const place = useRef<HTMLDivElement>(null)
  const menu = useHeaderMenu()
  const title = typeof card.title === 'string' ? card.title : undefined
  const picture = async (): Promise<Uint8Array> => {
    const element = place.current?.querySelector<HTMLElement>('.shown-card')
    const page = element && picturePageOf(element, title)
    const png = page && (await window.conduit.cardPicture(page.html, page.width))
    if (!png) throw new Error('no picture')
    return png
  }
  const bytes = (data: Uint8Array) => data.slice().buffer as ArrayBuffer
  const save = (what: () => Promise<unknown>) => () => void what().catch(() => tell(t('Couldn’t export the card. Try again.')))
  const items = useMemo(() => {
    if (!menu.open) return []
    const now = () => drawn.current ?? card
    const lines: HeaderMenuItem[] = [
      { key: 'copy-picture', label: t('Copy Image'), feedback: async () => window.conduit.copyImage(bytes(await picture())) },
      { key: 'save-picture', label: t('Save Image…'), onClick: save(async () => window.conduit.saveBytes(exportName(title, 'png'), bytes(await picture()))) }
    ]
    if (!post) return lines
    lines.push({
      key: 'copy-text',
      label: t('Copy Text'),
      feedback: async () => {
        window.conduit.copyText((await exportCard(post, profile, now())).markdown)
        return true
      }
    })
    const names = dataIn(now())
    names.forEach((name, index) =>
      lines.push({
        key: `csv-${index}`,
        label: names.length > 1 ? t('Save “{name}” as CSV…', { name: name ?? String(index + 1) }) : t('Save as CSV…'),
        onClick: save(async () => {
          const table = (await exportCard(post, profile, now())).tables[index]
          if (!table) throw new Error('no table')
          await window.conduit.saveBytes(exportName(table.title ?? title, 'csv'), bytes(new TextEncoder().encode(table.csv)))
        })
      })
    )
    return lines
    // Read as the menu opens: the card under it may have changed since it was drawn.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [menu.open !== null, card, post, profile])
  return (
    <>
      <div ref={place}>
        <DrawnCardContext.Provider value={drawn}>{children}</DrawnCardContext.Provider>
      </div>
      {offered ? (
        <div className="meta shown-card-foot">
          {beside}
          <button
            className="link"
            aria-haspopup="menu"
            aria-expanded={!!menu.open}
            onClick={event => {
              event.stopPropagation()
              const box = event.currentTarget.getBoundingClientRect()
              menu.setOpen(current => (current ? null : { x: box.left, y: box.bottom + 6 }))
            }}
          >
            {t('Export')}
          </button>
          {/* On the window's body: the transcript is zoomed by the text size. */}
          {createPortal(<HeaderMenu menu={menu} title={t('Export')} items={items} />, document.body)}
        </div>
      ) : null}
    </>
  )
}
