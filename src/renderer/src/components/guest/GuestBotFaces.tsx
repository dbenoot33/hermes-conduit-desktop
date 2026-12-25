/** Shared bots: their own pictures where the owner's plugin offers them (stage 3), else a starter face (a colored circle with the first letter). */
import { useEffect, useState } from 'react'
import type { GuestBotRow } from '@shared/guestTypes'

/** Each bot picture's address by owner, bot and revision: fetched once per revision for the window's life. */
const pictures = new Map<string, Promise<string | null>>()

function useBotPicture(owner: string | undefined, bot: GuestBotRow): string | null {
  const key = owner && bot.avatar ? `${owner}/${bot.id}/${bot.avatar.revision}` : null
  const [url, setUrl] = useState<string | null>(null)
  useEffect(() => {
    setUrl(null)
    if (!key || !owner) return
    let picture = pictures.get(key)
    if (!picture) {
      picture = window.conduit.guest.avatar(owner, bot.id).catch(() => null)
      pictures.set(key, picture)
      // One that couldn't be fetched is asked for again the next time it's drawn.
      void picture.then((got) => { if (!got) pictures.delete(key) })
    }
    let live = true
    void picture.then((got) => { if (live) setUrl(got) })
    return () => { live = false }
  }, [key]) // eslint-disable-line react-hooks/exhaustive-deps
  return url
}

const HUES = [212, 152, 28, 280, 340, 188, 48, 100]

export function GuestBotFace({ bot, index, size = 40, owner }: { bot: GuestBotRow; index: number; size?: number; owner?: string }) {
  const picture = useBotPicture(owner, bot)
  if (picture) return <img className="guest-face" src={picture} alt="" aria-hidden style={{ width: size, height: size, objectFit: 'cover' }} />
  const letter = [...bot.name.trim()][0]?.toUpperCase() ?? '?'
  return (
    <span className="guest-face" aria-hidden style={{ width: size, height: size, fontSize: size * 0.45, background: `hsl(${HUES[index % HUES.length]} 55% 45%)` }}>
      {letter}
    </span>
  )
}

export function GuestBotFaces({ bots, selected, onPick, owner }: { bots: readonly GuestBotRow[]; selected?: string; onPick?: (bot: GuestBotRow) => void; owner?: string }) {
  return (
    <div className="guest-faces">
      {bots.map((bot, index) =>
        onPick ? (
          <button key={bot.id} type="button" className={`guest-face-button${selected === bot.id ? ' selected' : ''}`} aria-pressed={selected === bot.id}
            onClick={() => onPick(bot)}>
            <GuestBotFace bot={bot} index={index} owner={owner} />
            <span>{bot.name}</span>
          </button>
        ) : (
          <span key={bot.id} className="guest-face-button">
            <GuestBotFace bot={bot} index={index} size={48} owner={owner} />
            <span>{bot.name}</span>
          </span>
        )
      )}
    </div>
  )
}
