/**
 * The one-time tips' cards (state/tips.ts has the rules): a themed card
 * beside what it teaches, the tooltip's colors at a card's size, with a ×
 * that retires it for good.
 */
import { useEffect, useState, type ReactNode } from 'react'
import { t } from '@shared/i18n'
import { FACE_SHAPES, applyFaceShape, faceRadius, faceShapeTitle, readFaceShape } from '../state/appearance'
import { doneTips, retireTip, useTip, type TipId } from '../state/tips'
import { WORK, workPath } from '../state/work'
import { helperUse, parseWorkSettings, wantsHelperTip, type WorkSettings } from '../state/workSettings'
import { gateway } from '../gateway'
import { Icon, type IconName } from './icons'

export function TipCard({ id, icon, title, message, children }: { id: TipId; icon?: IconName; title: string; message: string; children?: ReactNode }) {
  return (
    <aside className="tip-card" aria-label={title} data-tip={id}>
      {icon ? (
        <span className="tip-card-icon" aria-hidden="true">
          <Icon name={icon} />
        </span>
      ) : null}
      <div className="tip-card-body">
        <strong>{title}</strong>
        <p>{message}</p>
        {children}
      </div>
      <button className="tip-card-close" aria-label={t('Close')} title={t('Close')} onClick={() => retireTip(id)}>
        <Icon name="close" />
      </button>
    </aside>
  )
}

/**
 * Bots' one tip on its gestures, under the bots (the phone's
 * BotsHomeGesturesTip, #1850): right-click for the menu, drag to move, drop
 * on another bot for a group chat. `wanted`: two or more bots to arrange and
 * no search. It goes for good when closed, a bot is dragged, Move Earlier or
 * Later is used, or a group chat is begun (BotsHome retires it).
 */
export function BotsGesturesTip({ wanted, rooms }: { wanted: boolean; rooms: boolean }) {
  if (!useTip('botsGestures', wanted)) return null
  return (
    <TipCard
      id="botsGestures"
      icon="hand"
      title={t('Arrange your agents')}
      message={rooms ? t('Right-click an agent for its menu. Drag it to move it, or drop it on another agent to start a group chat.') : t('Right-click an agent for its menu. Drag it to move it.')}
    />
  )
}

/**
 * The avatar shape's tip at the top of Bots, whose faces it's about (the
 * phone's AvatarShapeTip under the Chats bar, Eric 2026-12-05): both shapes,
 * a click switching at once, and Open Appearance. It goes for good when
 * closed, a shape is picked (here or in Settings: applyFaceShape retires it),
 * or Appearance opens from it.
 */
export function AvatarShapeTip({ wanted, onOpenAppearance }: { wanted: boolean; onOpenAppearance?: () => void }) {
  if (!useTip('avatarShape', wanted)) return null
  // A pick retires the tip, so the card goes as the faces change.
  const picked = readFaceShape()
  return (
    <TipCard
      id="avatarShape"
      icon="smile"
      title={t('Pick a shape for avatars')}
      message={t('Agent and profile pictures and group chat icons can be squircles or circles. Click one to try it.')}
    >
      <div className="tip-card-actions">
        <div className="tip-shape-choices" role="group" aria-label={t('Avatar shape')}>
          {FACE_SHAPES.map(shape => (
            <button
              key={shape}
              className="face-shape-choice"
              aria-pressed={picked === shape}
              onClick={() => applyFaceShape(shape)}
            >
              <span className="face-shape-sample" style={{ borderRadius: faceRadius(shape) }} aria-hidden="true" />
              {faceShapeTitle(shape)}
            </button>
          ))}
        </div>
        {onOpenAppearance ? (
          <button
            className="link"
            onClick={() => {
              retireTip('avatarShape')
              onOpenAppearance()
            }}
          >
            {t('Open Appearance')}
          </button>
        ) : null}
      </div>
    </TipCard>
  )
}

/**
 * The work panel's tip on the bot's coordination helper (the phone's HelperModelTip): with two or more workstreams open
 * and no helper picked, what it does, what does it now, and the way to its model list. The settings are read only then,
 * and nothing shows until they say so: a host that doesn't answer, or an older plugin, shows no tip. It goes for good,
 * for every bot, when closed, put off, or the list has opened from it. It changes nothing itself.
 */
export function HelperModelTip({ profile, botName, openWork, onChoose }: { profile?: string; botName: string; openWork: number; onChoose: () => void }) {
  const [settings, setSettings] = useState<WorkSettings | null>(null)
  const several = openWork >= 2
  useEffect(() => {
    if (!several || doneTips().has('helperModel')) return
    let left = false
    let again = 0
    // A read that fails is tried again, further apart each time: the panel can stay open past it.
    const read = (wait: number) => {
      gateway.http('GET', workPath(`${WORK}/settings`, profile)).then(
        answer => {
          if (!left) setSettings(parseWorkSettings(answer))
        },
        (e: { code?: unknown }) => {
          // 404: a plugin that has no such settings. Nor once the tip is done.
          if (!left && e?.code !== 404 && !doneTips().has('helperModel')) again = window.setTimeout(() => read(Math.min(wait * 2, 60_000)), wait)
        }
      )
    }
    read(5000)
    return () => {
      left = true
      window.clearTimeout(again)
      // Asked anew next time: a pick made meanwhile counts.
      setSettings(null)
    }
  }, [several, profile])
  if (!useTip('helperModel', wantsHelperTip(settings, openWork))) return null
  const decides = settings !== null && helperUse(settings) === 'decides'
  return (
    <TipCard
      id="helperModel"
      icon="branch"
      title={t('Pick a helper for {bot}’s workstreams', { bot: botName })}
      message={
        decides
          ? t('With several workstreams open, a helper model decides which of them should hear about a new finding. Until you pick one, that’s normally {bot}’s main chat model. A decision model such as Jev or a small, fast chat model is enough: it doesn’t write replies or do the work.', { bot: botName })
          : t('With several workstreams open, a helper model reads what they report and tells {bot} when one may affect another. Until you pick one, that’s normally {bot}’s main chat model. A small, fast chat model is enough: it doesn’t do the work itself.', { bot: botName })
      }
    >
      <div className="tip-card-actions tip-card-choices">
        <button
          className="primary"
          // The list retires the tip once it opens, so a read that fails on the way leaves the tip to try again.
          onClick={onChoose}
        >
          {t('Choose a helper model')}
        </button>
        <button className="secondary" onClick={() => retireTip('helperModel')}>
          {t('Not now')}
        </button>
      </div>
    </TipCard>
  )
}
