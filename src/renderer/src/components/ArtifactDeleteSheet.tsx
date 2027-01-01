import { useEffect, useRef } from 'react'
import { t } from '@shared/i18n'
import { sizeText } from '../state/workspace'
import { hostId, statusText, type CheckedFile, type FileStatus } from '../state/artifactRemoval'
import type { ArtifactItem } from '../state/artifacts'

/** Delete from Host, from the host's check to what stayed: `files` is null while the host is asked. */
export interface ArtifactDeletion {
  files: CheckedFile[] | null
  /** Everything saved in the list's profiles, read as the files were checked; null when it couldn't be. */
  saved?: ArtifactItem[] | null
  deleting?: boolean
  /** Everything that didn't go, once it ran and something meant to stayed. */
  left?: { file: CheckedFile; status: FileStatus }[]
}

/**
 * What Delete from Host is about to do, file by file: each one's real place on the host, and which of those picked
 * stay and why. Cancel has the focus, so a stray Enter deletes nothing.
 */
export function ArtifactDeleteSheet({ deletion, onDelete, onClose }: { deletion: ArtifactDeletion; onDelete: () => void; onClose: () => void }) {
  const { files, saved, deleting = false, left } = deletion
  /** Saved, but with no copy kept: once its file goes, the saved row has nothing to open. */
  const savedWithoutCopy = (file: CheckedFile) => !!saved?.some(pin => hostId(pin) === hostId(file.item) && !pin.keptPath)
  const cancel = useRef<HTMLButtonElement>(null)
  const settled = files === null ? 'asking' : left ? 'left' : 'ready'
  useEffect(() => cancel.current?.focus(), [settled])
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      if (!deleting) onClose()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [deleting, onClose])

  const go = left ? [] : (files ?? []).filter(file => !file.stays)
  const stay = left ?? (files ?? []).flatMap(file => (file.stays ? [{ file, status: file.stays }] : []))
  const line = (file: CheckedFile, detail: string | null, warning?: string) => (
    <li key={`${file.profile}\u0000${file.item.id}`}>
      <strong>{file.item.name}</strong>
      <span className="meta">{file.path ?? file.item.path ?? file.item.url}</span>
      {detail ? <span className="meta">{detail}</span> : null}
      {warning ? <span className="artifact-delete-warning">{warning}</span> : null}
    </li>
  )
  const title = files === null ? t('Checking which files would go…') : left ? (left.some(({ status }) => status === 'unknown') && left.every(({ file, status }) => file.stays || status === 'unknown') ? t('Couldn’t confirm the deletion') : t('Some files weren’t deleted')) : go.length ? t('Delete these files from your Hermes host?') : t('Nothing here can be deleted from the host')
  return (
    <div className="shortcuts-backdrop dialog-backdrop" onMouseDown={e => e.stopPropagation()} onClick={() => !deleting && onClose()}>
      <div className="shortcuts-sheet consent-sheet conduit-dialog artifact-delete-sheet" role="dialog" aria-modal="true" aria-labelledby="artifact-delete-title" aria-busy={files === null || deleting} onClick={e => e.stopPropagation()}>
        <h2 id="artifact-delete-title">{title}</h2>
        <div className="artifact-delete-body">
          {go.length ? (
            <>
              <p>{t('The files themselves go from the host, for every chat and app that uses them. This can’t be undone. Copies kept in Saved stay.')}</p>
              {saved ? null : <p className="artifact-delete-warning">{t('Couldn’t check Saved. A file saved without a copy won’t open from there any more.')}</p>}
              <ul className="artifact-delete-list">
                {go.map(file =>
                  line(
                    file,
                    file.link ? t('A link on the host. Only the link goes, and the file it points to stays.') : file.size !== undefined ? sizeText(file.size) : null,
                    savedWithoutCopy(file) ? t('Saved without a copy, so it won’t open from Saved any more.') : undefined
                  )
                )}
              </ul>
            </>
          ) : null}
          {stay.length ? (
            <>
              {go.length ? <h3>{t('These stay')}</h3> : null}
              <ul className="artifact-delete-list">{stay.map(({ file, status }) => line(file, statusText(status)))}</ul>
            </>
          ) : null}
        </div>
        <div className="consent-actions">
          <button ref={cancel} className="secondary" disabled={deleting} onClick={onClose}>
            {go.length || files === null ? t('Cancel') : t('OK')}
          </button>
          {go.length ? (
            <button className="primary destructive" disabled={deleting} onClick={onDelete}>
              {deleting ? t('Deleting…') : t('Delete from Host')}
            </button>
          ) : null}
        </div>
      </div>
    </div>
  )
}
