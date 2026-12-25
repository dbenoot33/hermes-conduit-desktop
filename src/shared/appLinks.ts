/**
 * Links to another app on this computer (`obsidian://open?…`,
 * `vscode://file/…`): a reply draws them as links (Markdown.tsx), and a
 * click asks before it opens the app (main/navigation.ts, desktop issue
 * 2257), as a browser does.
 */

/**
 * Never opened, asked or not: this computer's files and shares, what a page
 * runs or holds, Conduit's and Chromium's own, a remote shell, and Windows'
 * and the Mac's handlers for system tools, which a link shouldn't start.
 */
const NEVER =
  /^(https?|wss?|file|filesystem|smb|cifs|afp|nfs|s?ftp|ftps|dav|davs|webdavs?|javascript|vbscript|data|blob|about|chrome[a-z-]*|devtools|view-source|electron|conduit[a-z-]*|ssh|telnet|rlogin|vnc|rdp|x-man-page|applescript|x-apple[a-z.-]*|shell|search|search-ms|ms-[a-z-]*|hcp|mk|res|jar|ldaps?)$/i

/** The longest one taken: a longer link is a payload, and Windows cuts it anyway. */
const MAX = 2_000

/** Whether `url` names another app by its scheme. A web, mail or phone link isn't one, nor is `localhost:3000` or a file's `C:\`. */
export function isAppLink(url: string): boolean {
  const scheme = /^([a-z][a-z0-9+.-]+):\/\//i.exec(url)?.[1]
  return !!scheme && url.length <= MAX && !NEVER.test(scheme)
}

/**
 * The app's name for the question, from what the system calls it: `Obsidian.app` or `Todoist.exe`, and on Linux its
 * .desktop file, whose name can be an id (`org.obsidian.Obsidian.desktop`, or a whole path).
 */
export function appTitle(name: string): string {
  const file = /^(?:.*\/)?([^/]+)\.desktop$/i.exec(name)?.[1]
  return file ? (file.split('.').at(-1) ?? file) : name.replace(/\.(app|exe)$/i, '')
}
