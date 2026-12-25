#!/usr/bin/env node
/**
 * Fails when Conduit for desktop's copy of the card runtime was never the plugin's. An interactive card's code
 * runs in hermes-conduit-notifier's cards/runtime.js on every Conduit (main/cardRuntime.ts here); this app ships a
 * byte-for-byte copy, src/shared/cards/runtime.js, compared here with the plugin's main. Change the runtime in the
 * plugin first, merge it, then copy it here. A copy that is an earlier version of the plugin's is only behind: the
 * check warns and passes, since every runtime change would otherwise turn main and every open PR red until its copy
 * lands here. A copy that matches no version on the plugin's main fails, as does a file missing there. If GitHub
 * can't be reached the check warns and passes, so an outage doesn't block every PR. The phone's
 * scripts/check-card-schema.py follows the same rules.
 */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const RUNTIME = 'cards/runtime.js'
export const rawAt = ref => `https://raw.githubusercontent.com/kaishi00/hermes-conduit-notifier/${ref}/${RUNTIME}`
/** The commits on main that changed the runtime, newest first. A copy more than 100 changes behind reads as one the plugin never had. */
export const COMMITS = `https://api.github.com/repos/kaishi00/hermes-conduit-notifier/commits?sha=main&per_page=100&path=${RUNTIME}`
export const COPY = 'src/shared/cards/runtime.js'

/** The file's bytes, null when it isn't there. Throws when GitHub can't be reached. */
async function read(url, attempts = 3) {
  // GitHub's API allows a shared runner few requests without a token.
  const token = url === COMMITS && process.env.GH_TOKEN
  for (let attempt = 0; ; attempt++) {
    try {
      const response = await fetch(url, {
        signal: AbortSignal.timeout(15000),
        headers: token ? { authorization: `Bearer ${token}` } : {}
      })
      if (response.status === 404) return null
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      return Buffer.from(await response.arrayBuffer())
    } catch (error) {
      if (attempt === attempts - 1) throw error
      await new Promise(resolve => setTimeout(resolve, 2 ** attempt * 1000))
    }
  }
}

/** What to report about the copy, and how: an `error` fails the check. */
export async function check(local, get = read) {
  try {
    const plugin = await get(rawAt('main'))
    if (!plugin) return { level: 'error', text: `${RUNTIME} isn't on hermes-conduit-notifier main.` }
    if (local.equals(plugin)) return { level: 'ok', text: `${COPY} matches hermes-conduit-notifier main.` }
    const commits = JSON.parse(String(await get(COMMITS)))
    for (const [behind, { sha }] of commits.entries()) {
      if (!(await get(rawAt(sha)))?.equals(local)) continue
      // GitHub serves main's raw file up to five minutes old.
      if (behind === 0) return { level: 'ok', text: `${COPY} matches the plugin's newest version.` }
      return {
        level: 'warning',
        text: `${COPY} is behind ${RUNTIME} on hermes-conduit-notifier main (changes to copy: ${behind}). Copy the plugin's file here byte for byte.`
      }
    }
  } catch (error) {
    return { level: 'warning', text: `Couldn't read ${RUNTIME} from GitHub (${error}); the card runtime copy isn't checked.` }
  }
  return {
    level: 'error',
    text: `${COPY} matches no version of ${RUNTIME} on hermes-conduit-notifier main. Change the plugin's file first, merge it, then copy it here byte for byte.`
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { level, text } = await check(readFileSync(COPY))
  console.log(level === 'ok' ? text : `::${level} file=${COPY}::${text}`)
  if (level === 'error') process.exit(1)
}
