/** The signed-in hosts, kept in memory and handed whole to `persist` on every change. */
import type { ConnectionStore, SavedConnection } from './connection'
import { cleanHostName, hostDisplayName } from '../shared/hostNames'
import { certificateCard } from './clientCertificates'

export function createHostList(persist: (hosts: SavedConnection[], active: string | null) => void, initial: { hosts: SavedConnection[]; active: string | null }) {
  let hosts = initial.hosts
  let active = initial.active && hosts.some(h => h.url === initial.active) ? initial.active : (hosts[0]?.url ?? null)
  const write = () => persist(hosts, active)
  /**
   * What a host keeps through a sign-in again, a cookie refresh or a new
   * address: its group and its names as the list has them, since only
   * Combine Dashboards (and a group of two losing one), Rename and the
   * plugin's answer change those, and a connection's copy of the host can
   * be older than any of them.
   */
  const keep = (connection: SavedConnection, before: SavedConnection | undefined): SavedConnection =>
    before
      ? {
          ...connection,
          combined: before.combined,
          name: before.name,
          hermesName: before.hermesName
        }
      : connection
  /**
   * The list without this host. A combined group of two that loses one is
   * no group: the one left is out of it, its switch off, rather than
   * joining whatever is combined next (hermes-conduit#4707). A larger group
   * keeps the rest, and a switch turned on alone stays on.
   */
  const without = (url: string): SavedConnection[] => {
    const gone = hosts.find(h => h.url === url)
    const rest = hosts.filter(h => h.url !== url)
    if (!gone?.combined || rest.filter(h => h.combined).length !== 1) return rest
    return rest.map(h => (h.combined ? { ...h, combined: undefined } : h))
  }
  const store: ConnectionStore = {
    load: () => hosts.find(h => h.url === active) ?? null,
    save(connection) {
      const at = hosts.findIndex(h => h.url === connection.url)
      // A sign-in again keeps the host in the combined group, and its name.
      const kept = at >= 0 ? keep(connection, hosts[at]) : connection
      hosts = at >= 0 ? hosts.map((h, i) => (i === at ? kept : h)) : [...hosts, kept]
      active = connection.url
      write()
    },
    clear() {
      hosts = active ? without(active) : hosts
      active = hosts[0]?.url ?? null
      write()
    },
    list: () =>
      hosts.map(h => ({
        url: h.url,
        method: h.method,
        username: h.username,
        ...(h.combined ? { combined: true } : {}),
        name: hostDisplayName(h),
        ...(cleanHostName(h.name) ? { named: true } : {}),
        ...(h.certificate ? { certificate: certificateCard(h.certificate) } : {})
      })),
    get: url => hosts.find(h => h.url === url) ?? null,
    update(connection) {
      const at = hosts.findIndex(h => h.url === connection.url)
      if (at < 0) return
      hosts = hosts.map((h, i) => (i === at ? keep(connection, h) : h))
      write()
    },
    setCombined(url, on) {
      if (!hosts.some(h => h.url === url)) return
      hosts = hosts.map(h => (h.url === url ? { ...h, combined: on || undefined } : h))
      write()
    },
    rename(url, name) {
      if (!hosts.some(h => h.url === url)) return
      const given = cleanHostName(name)
      hosts = hosts.map(h => (h.url === url ? { ...h, name: given || undefined } : h))
      write()
    },
    setHermesName(url, name) {
      const at = hosts.findIndex(h => h.url === url)
      const reported = cleanHostName(name) || undefined
      if (at < 0 || hosts[at]!.hermesName === reported) return false
      hosts = hosts.map((h, i) => (i === at ? { ...h, hermesName: reported } : h))
      write()
      return true
    },
    activate(url) {
      if (!hosts.some(h => h.url === url)) return false
      active = url
      write()
      return true
    },
    replace(from, connection) {
      const at = hosts.findIndex(h => h.url === from)
      if (at < 0) return store.save(connection)
      const moved = keep(connection, hosts[at])
      // Never two entries for one address: another one saved there was refused before this.
      hosts = hosts.filter((h, i) => i === at || h.url !== connection.url).map(h => (h.url === from ? moved : h))
      active = connection.url
      write()
    },
    remove(url) {
      hosts = without(url)
      if (active === url) active = hosts[0]?.url ?? null
      write()
    }
  }
  return store
}

