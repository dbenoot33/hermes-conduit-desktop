import { useState } from 'react'
import { t } from '@shared/i18n'
import { timeLabel } from '../state/chats'
import { coordinationCaption, coordinationHeadline, coordinationSaidBy, coordinationState, type CoordinationItem } from '../state/coordination'
import { Icon } from './icons'

/** What the bot did to keep its work in step, newest first, after the phone's; a row opens what was behind it. */
export function CoordinationList({ items, botName }: { items: CoordinationItem[]; botName: string }) {
  const [open, setOpen] = useState<string | null>(null)
  if (!items.length) return <p className="meta">{t('Nothing in the last day.')}</p>
  return (
    <>
      {items.map(item => {
        const shown = open === item.id
        const state = coordinationState(item)
        const caption = coordinationCaption(item, botName)
        return (
          <div key={item.id} className="work-card coord-card">
            <button className="coord-head" aria-expanded={shown} onClick={() => setOpen(shown ? null : item.id)}>
              <span className="coord-top">
                <strong>{coordinationHeadline(item)}</strong>
                <span className="meta">{timeLabel(item.at)}</span>
                <Icon name="chevron" />
              </span>
              <span className={shown ? 'coord-text' : 'coord-text clipped'}>{item.text}</span>
              {state ? <span className={item.state === 'not_arrived' ? 'coord-state late' : 'coord-state'}>{state}</span> : null}
            </button>
            {shown ? (
              <div className="coord-why">
                {item.title ? <p className="meta">{[item.ref, item.title].filter(Boolean).join(' · ')}</p> : null}
                {caption ? <p className="meta">{caption}</p> : null}
                {item.why.map((line, n) => (
                  <div key={n} className="coord-line">
                    <span className="meta">
                      {coordinationSaidBy(line)} · {timeLabel(line.at)}
                    </span>
                    <p>{line.text}</p>
                  </div>
                ))}
              </div>
            ) : null}
          </div>
        )
      })}
    </>
  )
}
