/** A leaf is always a host terminal id. The tree describes geometry only:
 * React keeps each xterm mounted under the same parent, even on a split. */
export type Axis = 'right' | 'below'
export type Pane = string | { axis: Axis; ratio: number; first: Pane; second: Pane }
export type Box = { x: number; y: number; width: number; height: number }
export type Divider = { node: Exclude<Pane, string>; box: Box }

export function leaves(pane: Pane): string[] {
  return typeof pane === 'string' ? [pane] : [...leaves(pane.first), ...leaves(pane.second)]
}

export function replacePane(pane: Pane, target: Pane, next: Pane): Pane {
  if (pane === target) return next
  if (typeof pane === 'string') return pane
  return { ...pane, first: replacePane(pane.first, target, next), second: replacePane(pane.second, target, next) }
}

export function prunePane(pane: Pane, ids: string[]): Pane | null {
  if (typeof pane === 'string') return ids.includes(pane) ? pane : null
  const first = prunePane(pane.first, ids)
  const second = prunePane(pane.second, ids)
  if (!first || !second) return first ?? second
  return first === pane.first && second === pane.second ? pane : { ...pane, first, second }
}

export function joined(groups: Pane[], id: string, axis: Axis, sibling: string): Pane[] {
  const existing = groups.find(group => leaves(group).includes(id))
  const pair = { axis, ratio: 0.5, first: id, second: sibling }
  return existing ? groups.map(group => group === existing ? replacePane(group, id, pair) : group) : [...groups, pair]
}

export function layout(pane: Pane) {
  const boxes = new Map<string, Box>()
  const dividers: Divider[] = []
  function visit(node: Pane, box: Box) {
    if (typeof node === 'string') {
      boxes.set(node, box)
      return
    }
    dividers.push({ node, box })
    const { x, y, width, height } = box
    if (node.axis === 'right') {
      const cut = width * node.ratio
      visit(node.first, { ...box, width: cut })
      visit(node.second, { ...box, x: x + cut, width: width - cut })
    } else {
      const cut = height * node.ratio
      visit(node.first, { ...box, height: cut })
      visit(node.second, { ...box, y: y + cut, height: height - cut })
    }
  }
  visit(pane, { x: 0, y: 0, width: 100, height: 100 })
  return { boxes, dividers }
}

export function reorder(ids: string[], id: string, index: number) {
  const next = ids.filter(item => item !== id)
  next.splice(Math.max(0, index), 0, id)
  return next
}

const KEY = 'conduit.terminalTabs'
/** `account` is the user name signed in with: what a person saves for a folder isn't the next account's. */
export function terminalScope(host: string | null | undefined, profile: string | undefined, root: string, account?: string) {
  if (!host) return null
  try {
    const url = new URL(host)
    return JSON.stringify([url.origin, url.pathname, profile || '', root, ...(account ? [account] : [])])
  } catch {
    return null
  }
}

// Never persist output, clipboard contents or credentials. The host owns names.
function preferences(): Record<string, string[]> {
  const saved = JSON.parse(localStorage.getItem(KEY) || '{}')
  return saved && typeof saved === 'object' && !Array.isArray(saved) ? saved : {}
}
export function readOrder(scope: string | null): string[] {
  try {
    const ids = scope && preferences()[scope]
    return Array.isArray(ids) ? [...new Set(ids.filter(id => typeof id === 'string'))] : []
  } catch {
    return []
  }
}
export function saveOrder(scope: string | null, ids: string[]) {
  if (!scope) return
  try {
    const saved = preferences()
    delete saved[scope]
    saved[scope] = ids
    localStorage.setItem(KEY, JSON.stringify(Object.fromEntries(Object.entries(saved).slice(-30))))
  } catch {
    // Storage may be disabled.
  }
}
