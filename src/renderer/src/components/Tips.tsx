/**
 * The one-time tips' cards (state/tips.ts has the rules): a themed card
 * beside what it teaches, the tooltip's colors at a card's size, with a ×
 * that retires it for good.
 */
import type { ReactNode } from 'react'
import { t } from '@shared/i18n'
import { FACE_SHAPES, applyFaceShape, faceRadius, faceShapeTitle, readFaceShape } from '../state/appearance'
import { retireTip, useTip, type TipId } from '../state/tips'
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
