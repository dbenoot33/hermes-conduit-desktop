/**
 * What a guest message carries besides its words (guest access stage 3): the owner's files,
 * fetched by offer and checked in the main process (guestDownloads.ts), the cards a reply showed,
 * and a placeholder per picture the owner couldn't offer. Conduit on iPhone's twin is
 * GuestMessageMedia.swift.
 */
import { useEffect, useState } from 'react'
import { t } from '@shared/i18n'
import type { GuestCardsRow, GuestFileRow } from '@shared/guestFiles'
import type { GuestFileOutcome } from '@shared/guestTypes'
import { boardFrom } from '../../state/boards'
import { BoardFollowUps, BoardView } from '../BoardView'
import { BytesViewer, type ViewedBytes } from '../FileViewer'
import { Markdown } from '../Markdown'
import { Icon } from '../icons'
import { guestFileSize } from '../../state/guestCopy'
import { blobToBase64 } from '../../state/voice'

/** A fetched file's bytes for Conduit's viewer, read from the address it's served at. Someone else's file is shown, never run. */
function readFetched(url: string, file: GuestFileRow): () => Promise<ViewedBytes | null> {
  return async () => {
    const response = await fetch(url)
    if (!response.ok) return null
    return { name: file.name, mime: file.mime || 'application/octet-stream', base64: await blobToBase64(await response.blob()) }
  }
}

/** Each file's outcome, kept for the window's life: a chat opened again draws them at once. */
const outcomes = new Map<string, GuestFileOutcome>()
const running = new Map<string, Promise<GuestFileOutcome>>()

function fetchOnce(owner: string, file: GuestFileRow): Promise<GuestFileOutcome> {
  const key = `${owner}/${file.file}`
  const done = outcomes.get(key)
  if (done && done.kind !== 'failed') return Promise.resolve(done)
  let work = running.get(key)
  if (!work) {
    work = window.conduit.guest.file(owner, file).then((outcome) => {
      outcomes.set(key, outcome)
      return outcome
    }).finally(() => running.delete(key))
    running.set(key, work)
  }
  return work
}

/** A file's outcome; pictures, voice messages and videos fetch as they're drawn, other files on a click. */
function useGuestFile(owner: string, file: GuestFileRow, auto: boolean) {
  const [outcome, setOutcome] = useState<GuestFileOutcome | 'fetching' | null>(() => outcomes.get(`${owner}/${file.file}`) ?? null)
  const fetchNow = async (): Promise<GuestFileOutcome> => {
    setOutcome('fetching')
    const fetched = await fetchOnce(owner, file)
    setOutcome(fetched)
    return fetched
  }
  useEffect(() => {
    if (auto && outcome === null) void fetchNow()
  }, [owner, file.file]) // eslint-disable-line react-hooks/exhaustive-deps
  return { outcome, fetchNow }
}

function Unavailable({ failed, onRetry }: { failed: boolean; onRetry: () => void }) {
  return failed ? (
    <button type="button" className="guest-file-note link-button" onClick={() => onRetry()}>{t("This file couldn't be opened.")}</button>
  ) : (
    <span className="guest-file-note hint">{t('No longer available')}</span>
  )
}

function GuestPicture({ owner, file }: { owner: string; file: GuestFileRow }) {
  const { outcome, fetchNow } = useGuestFile(owner, file, true)
  const [viewing, setViewing] = useState(false)
  if (outcome && outcome !== 'fetching' && outcome.kind !== 'ready') return <Unavailable failed={outcome.kind === 'failed'} onRetry={() => void fetchNow()} />
  if (outcome && outcome !== 'fetching') {
    return (
      <>
        <button type="button" className="guest-picture" onClick={() => setViewing(true)} title={file.name}>
          <img src={outcome.url} alt={file.name} />
        </button>
        {viewing ? <BytesViewer read={readFetched(outcome.url, file)} name={file.name} onClose={() => setViewing(false)} /> : null}
      </>
    )
  }
  return <span className="guest-picture placeholder" role="img" aria-label={file.name} />
}

function GuestSound({ owner, file }: { owner: string; file: GuestFileRow }) {
  const { outcome, fetchNow } = useGuestFile(owner, file, true)
  if (outcome && outcome !== 'fetching' && outcome.kind !== 'ready') return <Unavailable failed={outcome.kind === 'failed'} onRetry={() => void fetchNow()} />
  if (outcome && outcome !== 'fetching') {
    return file.kind === 'video'
      ? <video className="guest-video" controls src={outcome.url} aria-label={file.name} />
      : <audio className="guest-audio" controls src={outcome.url} aria-label={file.name} />
  }
  return <span className="hint">{file.name}</span>
}

function GuestFileLine({ owner, file }: { owner: string; file: GuestFileRow }) {
  const { outcome, fetchNow } = useGuestFile(owner, file, false)
  const [viewing, setViewing] = useState<string | null>(null)
  const open = async () => {
    if (outcome === 'fetching') return
    const fetched = outcome?.kind === 'ready' ? outcome : await fetchNow()
    if (fetched.kind === 'ready') setViewing(fetched.url)
  }
  return (
    <div className="guest-file-row">
      <button type="button" className="guest-file" onClick={() => void open()} disabled={outcome === 'fetching'}>
        <Icon name="file" />
        <span className="guest-file-name">{file.name}</span>
        <span className="hint">{outcome === 'fetching' ? t('Opening…') : guestFileSize(file.size)}</span>
      </button>
      {outcome && outcome !== 'fetching' && outcome.kind === 'ready' ? (
        <button type="button" className="link-button guest-file-save" onClick={() => void window.conduit.guest.saveFile(owner, file)}>{t('Download')}</button>
      ) : null}
      {outcome && outcome !== 'fetching' && outcome.kind !== 'ready' ? <Unavailable failed={outcome.kind === 'failed'} onRetry={() => void open()} /> : null}
      {viewing ? <BytesViewer read={readFetched(viewing, file)} name={file.name} onClose={() => setViewing(null)} /> : null}
    </div>
  )
}

export function GuestFiles({ owner, files, missingPictures = 0 }: { owner: string; files: readonly GuestFileRow[]; missingPictures?: number }) {
  if (!files.length && !missingPictures) return null
  const pictures = files.filter((f) => f.kind === 'image')
  const sounds = files.filter((f) => f.kind === 'audio' || f.kind === 'video')
  const others = files.filter((f) => f.kind === 'file')
  return (
    <div className="guest-files">
      {pictures.length || missingPictures ? (
        <div className="guest-pictures">
          {pictures.map((file) => <GuestPicture key={file.file} owner={owner} file={file} />)}
          {Array.from({ length: missingPictures }, (_, i) => (
            <span key={`missing-${i}`} className="guest-picture missing" role="img" aria-label={t('Picture not available')}>
              <span className="hint">{t('Picture not available')}</span>
            </span>
          ))}
        </div>
      ) : null}
      {sounds.map((file) => <GuestSound key={file.file} owner={owner} file={file} />)}
      {others.map((file) => <GuestFileLine key={file.file} owner={owner} file={file} />)}
    </div>
  )
}

/** A reply's cards, drawn as the owner's chats draw them; a follow-up goes as a message from this guest. */
export function GuestCards({ cards, onFollowUp }: { cards: GuestCardsRow | null | undefined; onFollowUp?: (text: string) => void }) {
  if (!cards) return null
  const board = boardFrom('conduit_show', cards, null)
  if (board) return <BoardView board={board} onFollowUp={onFollowUp} />
  if (!cards.markdown) return null
  return (
    <div className="shown">
      <div className="shown-card assistant"><Markdown text={cards.markdown} sent /></div>
      {onFollowUp && cards.next?.length ? <BoardFollowUps next={cards.next.slice(0, 4)} onFollowUp={onFollowUp} /> : null}
    </div>
  )
}
