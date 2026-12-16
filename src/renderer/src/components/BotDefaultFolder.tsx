import { useContext, useEffect, useMemo, useRef, useState } from 'react'
import { t } from '@shared/i18n'
import { gateway, shownHostHttp } from '../gateway'
import { readConfig, updateConfig, valueAt, withValue, type Http } from '../state/profileConfig'
import { folderStart } from '../state/projectFolders'
import { SummaryHost } from '../state/useStepSummaries'
import { ChooseFolder } from './NewProjectForm'

/**
 * Edit Bot's Default Folder, after the phone's: the bot's own `terminal.cwd`,
 * where its chats and workstreams work unless one is moved (the composer's
 * folder chip) or a workstream is given a folder. The same key as Settings >
 * Approvals & safety > Default working directory, for this bot's profile.
 */
export function BotDefaultFolder({ bot, botName, host }: { bot: string; botName: string; host?: string }) {
  const contextHost = useContext(SummaryHost)
  const pageHost = host ?? (contextHost || undefined)
  const http = useMemo<Http>(() => (pageHost ? shownHostHttp(pageHost) : gateway.http), [pageHost])
  const [folder, setFolder] = useState<string | null>(null)
  const [loadError, setLoadError] = useState(false)
  const [picking, setPicking] = useState(false)
  // Each read's number: an answer from before the last read (another bot's, or a retry's) shows nothing.
  const reads = useRef(0)
  const load = async () => {
    const read = ++reads.current
    setLoadError(false)
    try {
      const value = valueAt(await readConfig(http, bot), 'terminal.cwd')
      if (read === reads.current) setFolder(typeof value === 'string' ? value.trim() : '')
    } catch {
      if (read === reads.current) setLoadError(true)
    }
  }
  useEffect(() => {
    setFolder(null)
    setPicking(false)
    void load()
    // eslint-disable-next-line react-hooks/exhaustive-deps -- reads again for another bot
  }, [bot])
  // `.` and `auto` are Hermes' own: the folder it runs in.
  const set = folder && folder !== '.' && folder.toLowerCase() !== 'auto' ? folder : ''
  return (
    <section className="pset-section">
      <h2>{t('Default working directory')}</h2>
      <div className="pset-row">
        <span className="bot-default-folder" title={set || undefined}>
          {folder === null ? (loadError ? '—' : t('Loading…')) : set || t('Where Hermes runs')}
        </span>
        {loadError ? (
          <button className="secondary" onClick={() => void load()}>
            {t('Try Again')}
          </button>
        ) : (
          <button className="secondary" disabled={folder === null} onClick={() => setPicking(open => !open)} aria-expanded={picking}>
            {t('Change Folder…')}
          </button>
        )}
      </div>
      {picking ? (
        <ChooseFolder
          profile={bot}
          current={set}
          start={folderStart(set || undefined, null)}
          onPick={async path => {
            const read = reads.current
            await updateConfig(http, bot, config => withValue(config, 'terminal.cwd', path))
            if (read === reads.current) setFolder(path)
          }}
          onDone={() => setPicking(false)}
        />
      ) : null}
      <p className="meta">{t('{agent}’s new chats and workstreams work here unless you move a chat or a workstream is given a folder.', { agent: botName })}</p>
    </section>
  )
}
