import { t } from '@shared/i18n'
import { setLiveActivity, useLiveActivity, type LiveActivity } from '../state/liveLine'
import { Select } from './Select'

/**
 * Settings > Chat > While it works (issue 1160): each step of a running turn as a card (Cards), or one row
 * that changes as Hermes works (One line). Kept on this computer. Open tool cards on Always keeps the cards
 * open, so the choice is greyed there.
 */
export function LiveActivitySetting({ cardsStayOpen }: { cardsStayOpen: boolean }) {
  const choice = useLiveActivity()
  return (
    <section className="pset-section">
      <div className="mem-row" data-setting="chat.liveActivity">
        <div className="mem-text">
          <span>{t('While it works')}</span>
          <span className="meta">
            {t(
              'Cards draws every step as its own card. One line shows a single row that changes as Hermes works; click it for the cards. Open tool cards set to Always keeps the cards open.'
            )}
          </span>
        </div>
        <Select segments value={cardsStayOpen ? 'cards' : choice} disabled={cardsStayOpen} aria-label={t('While it works')} onChange={picked => setLiveActivity(picked as LiveActivity)}>
          <option value="cards">{t('Cards')}</option>
          <option value="line">{t('One line')}</option>
        </Select>
      </div>
    </section>
  )
}
