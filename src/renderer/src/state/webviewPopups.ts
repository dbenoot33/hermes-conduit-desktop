/**
 * Spread on every <webview>: `allowpopups`. Without it Electron drops a link's new window (a left click on a
 * `target="_blank"` link) before the main process's setWindowOpenHandler hears of it, so a link in a chat docked
 * from another dashboard did nothing; the main process's handlers (navigation.ts, hostPages.ts) decide where it
 * opens. Written as text: React 19 leaves out a `true` it doesn't know as a boolean attribute, and React's types
 * call it a boolean.
 */
export const WEBVIEW_POPUPS = { allowpopups: 'true' } as unknown as { allowpopups?: boolean }
