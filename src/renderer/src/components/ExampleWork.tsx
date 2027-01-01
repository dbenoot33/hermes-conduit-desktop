/**
 * The Workstreams guide's two examples: their rows under the bot in the Bots
 * list, and a look inside one over the chat. Made-up words, drawn here only.
 */
import { useEffect, useRef, type ReactNode } from 'react'
import { t } from '@shared/i18n'
import { openExample, useExampleWork } from '../state/exampleWork'
import { storyJobs } from '../state/orbitStory'
import { Icon } from './icons'

/** Newest first, as the bot's own rows are. The drawing opens the box and brings each row in as its name lands. */
export function ExampleRows({ bot, face }: { bot: string; face?: ReactNode }) {
  const example = useExampleWork()
  if (example?.bot !== bot) return null
  const jobs = storyJobs()
  return (
    <div className="example-work" data-example-work={face ? 'pinned' : 'list'}>
      <div className={`bot-side-kids${face ? ' with-face' : ''}`} role="group" aria-label={t('Example')}>
        {[1, 0].map(n => (
          <button key={n} data-example={n} className="row bot-side-kid" aria-current={example.open === n ? 'true' : undefined} aria-label={`${t('Example')}: ${jobs[n]!.name}`} onClick={() => openExample(n)}>
            {face}
            <span className="bot-side-kid-mark" aria-hidden="true">
              <Icon name="check" />
            </span>
            <span className="bot-side-kid-name">{jobs[n]!.name}</span>
            <span className="bot-side-kid-note">{t('Example')}</span>
          </button>
        ))}
      </div>
    </div>
  )
}

/** What each example's own chat holds: the request, and what came of it. */
const threads = (): { me: boolean; text: string }[][] => [
  [
    { me: true, text: t('Compare home internet plans for my address.') },
    { me: false, text: t('Fiber is $45 a month, with no contract. Cable is $50, then $80 after the first year. I’d take fiber.') }
  ],
  [
    { me: true, text: t('Also, help me draft a toast for my sister’s wedding.') },
    { me: false, text: t('Here’s a first draft. Read out loud, it takes about two minutes.') },
    { me: true, text: t('Keep it under a minute.') },
    { me: false, text: t('“When we were kids, Mia pushed me off the dock, then jumped in to save me. That’s how she loves people: first the surprise, then the rescue. To Mia and Dan.”') }
  ]
]

/**
 * One example's chat, over the bot's own: the chat under it stays as it was,
 * draft included, and out of reach until this closes.
 */
export function ExampleThread({ botName }: { botName: string }) {
  const example = useExampleWork()
  const back = useRef<HTMLButtonElement>(null)
  const open = example?.open ?? null
  useEffect(() => {
    if (open === null) return
    const was = document.activeElement as HTMLElement | null
    back.current?.focus()
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      event.preventDefault()
      openExample(null)
    }
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('keydown', onKey)
      if (was?.isConnected) was.focus()
    }
  }, [open])
  if (open === null) return null
  return (
    <section className="example-thread" aria-label={`${t('Example')}: ${storyJobs()[open]!.name}`}>
      <header>
        <button ref={back} className="link" onClick={() => openExample(null)}>
          {t('Back to {bot}', { bot: botName })}
        </button>
        <strong>{storyJobs()[open]!.name}</strong>
        <span className="meta">{t('Example')}</span>
      </header>
      <div className="transcript-inner">
        {threads()[open]!.map((line, n) => (
          <div key={n} className={line.me ? 'user' : 'assistant'}>
            <div className={line.me ? 'bubble md-bubble' : 'example-reply'}>{line.text}</div>
          </div>
        ))}
      </div>
    </section>
  )
}
