/**
 * The picture a `vision_analyze` call looked at (hermes-conduit issue 5279, issue 2425), read from the call's own
 * arguments: its result doesn't name it. A file on the Hermes host by its absolute path, or a web address, which the
 * step links to and never loads, as the phone does.
 */
const HOST_PATH = /^(?:\/|~\/|[A-Za-z]:[\\/])/
const WEB_ADDRESS = /^https?:\/\/[^\s/]/i

export function lookedAt(name: string, args: unknown): string | undefined {
  if (name.trim().toLowerCase() !== 'vision_analyze') return undefined
  let given = args
  if (typeof args === 'string') {
    try {
      given = JSON.parse(args)
    } catch {
      return undefined
    }
  }
  const address = (given as { image_url?: unknown } | null | undefined)?.image_url
  if (typeof address !== 'string') return undefined
  const picture = address.trim().replace(/^file:\/\/(?=\/|~)/i, '')
  // A picture sent whole (a data URL) or named from a folder the step doesn't know isn't drawn.
  return !/[\r\n]/.test(picture) && (HOST_PATH.test(picture) || WEB_ADDRESS.test(picture)) ? picture : undefined
}

export const isWebPicture = (picture: string): boolean => WEB_ADDRESS.test(picture)

/** Whether a call's result (as the card shows it) is a failure: its picture may never have been read. */
export function lookFailed(result: string | undefined): boolean {
  if (!result?.startsWith('{')) return false
  try {
    return !!(JSON.parse(result) as { error?: unknown }).error
  } catch {
    // Cut short to be shown (toolDetail): its own keys stand two spaces in.
    return /^ {2}"error": (?!""|null|false)/m.test(result)
  }
}
