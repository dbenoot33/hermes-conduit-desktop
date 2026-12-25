import { t } from '@shared/i18n'
import { Select } from './Select'
import { applyDensity, applySecondLine, useChatRowLook, type ChatRowDensity, type SecondLine } from '../state/chatRows'

/**
 * Settings › Chat › Chat list rows and Second line shows: how the Chats list draws its rows
 * (state/chatRows.ts). Kept on this computer; the controls follow a change another window makes.
 */
export function ChatRowsSetting() {
  const { compact, secondLine } = useChatRowLook()
  return (
    <>
      <dt data-setting="chat.listRows">{t('Chat list rows')}</dt>
      <dd>
        <Select segments value={compact ? 'compact' : 'comfortable'} onChange={picked => applyDensity(picked as ChatRowDensity)} aria-label={t('Chat list rows')}>
          <option value="comfortable">{t('Comfortable')}</option>
          <option value="compact">{t('Compact')}</option>
        </Select>
        <p className="meta">{t('Compact shows only the title and the time on one line, so more chats fit.')}</p>
      </dd>
      <dt data-setting="chat.secondLine">{t('Second line shows')}</dt>
      <dd>
        <Select value={secondLine} disabled={compact} onChange={picked => applySecondLine(picked as SecondLine)} aria-label={t('Second line shows')}>
          <option value="message">{t('Last message')}</option>
          <option value="tokens">{t('Tokens used')}</option>
          <option value="cost">{t('Cost')}</option>
          <option value="model">{t('Model')}</option>
          <option value="nothing">{t('Nothing')}</option>
        </Select>
        <p className="meta">{compact ? t('Compact rows have no second line.') : t('What goes under each chat title.')}</p>
      </dd>
    </>
  )
}
