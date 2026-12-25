import { useEffect, useRef, useState } from 'react'
import { t } from '@shared/i18n'
import { gateway } from '../gateway'
import { linksMessage } from '../state/roomLinks'
import { ownPeerName, ownPeersClient, type RoomOwnPeer } from '../state/roomOwnPeers'
import { refreshOpenRoomPeople } from '../state/roomPeopleRefresh'

const client = ownPeersClient((method, path, body, timeoutMs) => gateway.http(method, path, body, timeoutMs))

/**
 * Settings > Multiplayer's Your other Hermes (the phone's OwnPeersSection,
 * notifier#1644): the Hermes peers in rooms this Hermes hosts, each marked as
 * yours or not, one change at a time. Hidden while there are none.
 */
export function OwnPeersSection({ host }: { host: string }) {
  const [loaded, setLoaded] = useState<{ key: string; peers: RoomOwnPeer[] } | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const [changing, setChanging] = useState<string | null>(null)
  const current = useRef(host)
  current.current = host
  const alive = useRef(true)
  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
    }
  }, [])
  // Bumped by each read and each saved mark, so a read that started before a mark was saved can't put the old
  // mark back.
  const generation = useRef(0)
  // The save that holds the switches now (zero when none): a save a dashboard switch let go of neither frees a
  // newer save's hold nor writes its mark or error; it reads instead.
  const saveSeq = useRef(0)
  const changingSave = useRef(0)

  const load = async (at: string): Promise<RoomOwnPeer[] | null> => {
    setLoadError(null)
    const started = ++generation.current
    try {
      const peers = await client.list()
      if (at === current.current && started === generation.current) {
        setLoaded({ key: at, peers })
        return peers
      }
    } catch (error) {
      if (at === current.current && started === generation.current) setLoadError(t('Could not read your other Hermes: {reason}', { reason: linksMessage(error) }))
    }
    return null
  }

  useEffect(() => {
    // Another Hermes: the last one's error and its save in flight aren't this one's.
    setActionError(null)
    changingSave.current = 0
    setChanging(null)
    void load(host)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [host])

  const change = async (peer: RoomOwnPeer, own: boolean) => {
    if (changing || own === peer.own) return
    const at = host
    const save = ++saveSeq.current
    changingSave.current = save
    setChanging(peer.id)
    setActionError(null)
    try {
      const marked = await client.set(peer.id, own)
      if (!alive.current) {
        // The user left Settings while the save was out: a room that opened meanwhile on this host still reads the mark.
        refreshOpenRoomPeople(at)
        return
      }
      // A save a dashboard switch let go of may land after a newer one: read what the plugin keeps.
      if (changingSave.current !== save) {
        if (at === current.current) {
          await load(at)
          // The old save's mark is news to the open room only when no newer save owns the switches now.
          if (alive.current && changingSave.current === 0 && at === current.current) refreshOpenRoomPeople(at)
        }
        return
      }
      // Only a save that still owns the view: one for another Hermes must not drop that Hermes' read.
      if (at !== current.current) return
      generation.current++
      setLoaded(prior => (prior && prior.key === at ? { key: at, peers: prior.peers.map(p => (p.id === peer.id ? { ...p, own: marked } : p)) } : prior))
      // A room open meanwhile reads who's yours again: its owner chips and Group Info follow the mark (issue 4795).
      refreshOpenRoomPeople(at)
    } catch (error) {
      if (!alive.current || at !== current.current) return
      if (changingSave.current !== save) {
        await load(at)
        if (alive.current && changingSave.current === 0 && at === current.current) refreshOpenRoomPeople(at)
        return
      }
      setActionError(t('Could not change {name}: {reason}', { name: ownPeerName(peer), reason: linksMessage(error) }))
      // The mark may have been saved before the answer was lost: show what the plugin keeps now, with the
      // switches held until it's read, so another save can't drop that read.
      const reread = await load(at)
      // The re-read shows the mark saved after all: the error no longer holds, unless a newer save owns it now.
      if (alive.current && changingSave.current === save && at === current.current && reread?.some(p => p.id === peer.id && p.own === own)) {
        setActionError(null)
        refreshOpenRoomPeople(at)
      }
    } finally {
      if (changingSave.current === save) {
        changingSave.current = 0
        if (alive.current && at === current.current) setChanging(prior => (prior === peer.id ? null : prior))
      }
    }
  }

  const shown = loaded?.key === host ? loaded.peers : null
  if (shown && !shown.length && !loadError) return null

  return (
    <section className="pset-section">
      <h2>{t('Your other Hermes')}</h2>
      <p className="meta">
        {t("Hermes that joined rooms this Hermes hosts through Hermes' own peering. Mark the ones that are yours: a room with only your own Hermes runs here without your room rules. Each Hermes keeps its own marks.")}
      </p>
      {shown ? (
        shown.map(peer => (
          <div key={peer.id} className="link-row">
            <label className="toggle">
              <input
                type="checkbox"
                role="switch"
                checked={peer.own}
                disabled={!!changing}
                aria-description={t('Marks this Hermes as yours')}
                onChange={e => void change(peer, e.target.checked)}
              />
              <span>
                <strong>{ownPeerName(peer)}</strong>
                {changing === peer.id ? <span className="meta"> {t('Working…')}</span> : null}
                {peer.rooms.length ? <span className="meta"> {t('In {rooms}', { rooms: peer.rooms.join(', ') })}</span> : null}
              </span>
            </label>
          </div>
        ))
      ) : loadError ? null : (
        <p className="meta">{t('Loading…')}</p>
      )}
      {loadError ? (
        <>
          <p className="error-text">{loadError}</p>
          <button className="secondary" disabled={!!changing} onClick={() => void load(host)}>
            {t('Try again')}
          </button>
        </>
      ) : null}
      {actionError ? <p className="error-text">{actionError}</p> : null}
    </section>
  )
}
