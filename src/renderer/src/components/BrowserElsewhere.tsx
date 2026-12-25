import { t } from '@shared/i18n'
import type { BrowserAwayTask } from '@shared/sharedBrowser'
import { awayLine } from '../state/sharedBrowser'
import { Orb } from './Orb'

/**
 * A bot at work in its browser while the user is in another chat (desktop issue 2007), above the message box as a
 * call left in another chat is: who it is and what it's doing, Pause, and the way back to its chat and the page.
 * `here` is the browser whose own bar already says so beside this chat.
 */
export function BrowserElsewhere({ tasks, here }: { tasks: readonly BrowserAwayTask[]; here: string | null }) {
  return tasks
    .filter(task => task.key !== here)
    .map(task => (
      <div key={task.key} className="call-elsewhere browser-elsewhere" role="status">
        {task.state === 'working' ? <Orb state="searching" /> : <span className={task.state === 'asking' ? 'sb-working-dot' : `sb-working-dot ${task.state === 'paused' ? 'paused' : 'resting'}`} />}
        <span className="browser-elsewhere-text">{awayLine(task)}</span>
        {task.state === 'asking' ? null : (
          <button type="button" className="link" onClick={() => window.conduit.browser.command(task.key, { kind: 'pause', paused: task.state !== 'paused' })}>
            {task.state === 'paused' ? t('Resume') : t('Pause')}
          </button>
        )}
        <button type="button" className="link" onClick={() => window.conduit.browser.showAway(task.key)}>
          {t('Open chat')}
        </button>
      </div>
    ))
}
