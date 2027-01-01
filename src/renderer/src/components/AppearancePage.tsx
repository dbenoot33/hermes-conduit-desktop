import { useEffect, useState, type ReactNode } from 'react'
import { t } from '@shared/i18n'
import type { ThemeChoice } from '@shared/ipc'
import { $contributions, contributionsIn } from '../plugins/contributions'
import { APPEARANCE_AREAS, useValue } from '../plugins/sdk'
import { PluginPiece } from './PluginPiece'
import { $pluginTheme, $themeChoice, chooseThemeMode, choosePluginTheme, listedThemes } from '../plugins/themes'
import {
  ACCENTS,
  CHAT_FONTS,
  FACE_SHAPES,
  accentTitle,
  applyAccent,
  customSwatchColor,
  applyChatFont,
  applyFaceShape,
  chatFontTitle,
  faceRadius,
  faceShapeTitle,
  readFaceShape,
  fontFamily,
  readAccent,
  readChatFont,
  swatchColor,
  markColor,
  isHex,
  type Accent,
  type ChatFontStyle,
  type FaceShape
} from '../state/appearance'
import { sectionTitle } from '../state/shortcuts'
import type { RailSection } from '@shared/ipc'
import { LAUNCH_CHOICES, TABS_SYNC_KEY, keepTabs, keptTabs, launchPage, withFirstTab, type LaunchPage } from '../state/launchTab'
import { DEVICE_NAME, PREFS_PATH, installationId } from '../state/pinnedOrder'
import { gateway } from '../gateway'
import { Icon } from './icons'
import { APP_ICONS, appIconUrl, chooseAppIcon, useAppIcon } from '../state/appIcon'
import { useMouseBack } from '../state/mouseBack'
import type { PersonPicture } from '../state/useRoomLooks'
import { YourPicture } from './YourPicture'
import { BackgroundSetting, type BackgroundBot } from './BackgroundSetting'
import { InterfaceSizeSetting } from './InterfaceSizeSetting'
import { SettingsBack } from './SettingsBack'
import { PetsSetting } from './PetPicker'
import { PageScope, ScopeLabel, ScopeNote } from './SettingsScope'

const pageTitle = (page: LaunchPage) =>
  page === 'bots'
    ? t('Agents')
    : page === 'chats'
      ? t('Chats')
      : page === 'tasks'
        ? t('Tasks')
        : page === 'pulse'
          ? t('Pulse')
          : page === 'inbox'
            ? t('Inbox')
            : page === 'pages'
              ? t('Live Pages')
              : t('Artifacts')

const THEMES: ThemeChoice[] = ['dark', 'light', 'system']
const themeTitle = (theme: ThemeChoice) => (theme === 'dark' ? t('Dark') : theme === 'light' ? t('Light') : t('System'))

function useDark(): boolean {
  const query = () => window.matchMedia('(prefers-color-scheme: dark)')
  const [dark, setDark] = useState(() => query().matches)
  useEffect(() => {
    const media = query()
    const changed = () => setDark(media.matches)
    media.addEventListener('change', changed)
    return () => media.removeEventListener('change', changed)
  }, [])
  return dark
}

const LAST_CUSTOM_KEY = 'conduit.accentLastCustomColor'
/** The phone's first pick for a color of your own. */
const FIRST_PICK = '#E36140'
function readLastCustom(): string {
  try {
    const value = localStorage.getItem(LAST_CUSTOM_KEY)
    return value && isHex(value) ? value : FIRST_PICK
  } catch {
    return FIRST_PICK
  }
}

const rgb = (hex: string): [number, number, number] => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255) as [number, number, number]

/**
 * Settings > Appearance, after the phone's: theme, accent color and chat text
 * style, all kept on this computer, and the page Conduit opens on, kept with
 * the dashboard as the first tab of the phone's layout (launchTab.ts).
 */
export function AppearancePage({
  host,
  onBack,
  onOpensOn,
  opensHere,
  personPicture,
  bot = null,
  bots = [],
  children
}: {
  host: string
  /** The bot picked at the top of Settings: Window background's Applies to can give it its own (desktop#1265). */
  bot?: BackgroundBot | null
  /** This dashboard's bots, for the line naming those with their own background. */
  bots?: readonly BackgroundBot[]
  /** Rows Settings draws here itself: Language, which reloads the window. */
  children?: ReactNode
  /** Your picture on this Hermes, drawn at the top of the rail (and in rooms); none where Hermes doesn't keep one. */
  personPicture?: PersonPicture
  onBack: () => void
  /** A page was chosen to open on: the window pins its section in the rail, where an unpinned one wouldn't open. */
  onOpensOn?: (page: LaunchPage) => void
  /** The section a launch on `page` opens instead on this computer, when the rail has `page` unpinned; null when `page` opens. */
  opensHere?: (page: LaunchPage) => RailSection | null
}) {
  useMouseBack(onBack)
  const [opensOn, setOpensOn] = useState<LaunchPage>(() => launchPage(host))
  const [openFailed, setOpenFailed] = useState(false)
  const opensInstead = opensHere?.(opensOn) ?? null
  const chooseOpensOn = (page: LaunchPage) => {
    const tabs = withFirstTab(keptTabs(host), page)
    setOpensOn(page)
    setOpenFailed(false)
    onOpensOn?.(page)
    keepTabs(host, tabs)
    gateway
      .http('PUT', PREFS_PATH, { installation_id: installationId(), device: DEVICE_NAME, changes: { [TABS_SYNC_KEY]: tabs } })
      .catch(() => setOpenFailed(true))
  }
  const theme = useValue($themeChoice)
  // The themes Hermes Desktop plugins bring (plugins/themes.ts), and the one in use.
  const pluginTheme = useValue($pluginTheme)
  const contributions = useValue($contributions)
  const themes = listedThemes(contributions, pluginTheme)
  const extras = contributionsIn(contributions, APPEARANCE_AREAS.extra).filter(each => typeof each.render === 'function')
  const [accent, setAccent] = useState<Accent>(readAccent)
  const [lastCustom, setLastCustom] = useState(readLastCustom)
  const [font, setFont] = useState<ChatFontStyle>(readChatFont)
  const [faceShape, setFaceShape] = useState<FaceShape>(readFaceShape)
  const dark = useDark()
  const icon = useAppIcon()

  return (
    <div className="pset">
      <div className="pulse-head">
        <SettingsBack onBack={onBack} />
        <h1>{t('Appearance')}</h1>
      </div>
      <PageScope page="appearance" />

      {host ? (
        <section className="pset-section">
          <h2 data-setting="appearance.openOn">{t('Open on')}</h2>
          {openFailed ? null : <ScopeNote setting="appearance.openOn" />}
          <p className="meta">{t('The page CollaborativeIA shows when it starts. It’s kept with this dashboard, so a phone signed in to it opens on the same tab.')}</p>
          <div className="segmented" role="group" aria-label={t('Open on')}>
            {LAUNCH_CHOICES.map(page => (
              <button key={page} aria-pressed={opensOn === page} onClick={() => chooseOpensOn(page)}>
                {pageTitle(page)}
              </button>
            ))}
          </div>
          {opensInstead ? (
            <p className="meta">
              {t('{page} is unpinned from the rail on this computer, so CollaborativeIA opens on {other} here.', {
                page: pageTitle(opensOn),
                other: sectionTitle(opensInstead)
              })}
            </p>
          ) : null}
          {openFailed ? <p className="meta warns">{t('Kept on this computer. Hermes didn’t take it, so other devices still open where they did.')}</p> : null}
        </section>
      ) : null}

      <section className="pset-section">
        <h2 data-setting="appearance.theme">{t('Theme')}</h2>
        <p className="meta">{t('Choose how CollaborativeIA appears across this device.')}</p>
        <div className="segmented" role="group" aria-label={t('Theme')}>
          {THEMES.map(choice => (
            <button
              key={choice}
              aria-pressed={theme === choice}
              onClick={() => {
                chooseThemeMode(choice)
              }}
            >
              {themeTitle(choice)}
            </button>
          ))}
        </div>
      </section>

      <InterfaceSizeSetting />

      {themes.length ? (
        <section className="pset-section" data-plugin-themes>
          <h2 data-setting="appearance.pluginTheme">{t('Theme from a plugin')}</h2>
          <p className="meta">{t('Colors from a Hermes Desktop plugin you turned on. Pick CollaborativeIA to go back to CollaborativeIA’s own.')}</p>
          <div className="segmented wraps" role="group" aria-label={t('Theme from a plugin')}>
            <button aria-pressed={!pluginTheme} onClick={() => choosePluginTheme(null)}>
              Conduit
            </button>
            {themes.map(({ theme: each, pluginId }) => (
              <button
                key={each.name}
                aria-pressed={pluginTheme?.name === each.name}
                title={pluginId ? each.description || undefined : t('Its plugin is off')}
                onClick={() => choosePluginTheme(each)}
              >
                {each.label}
              </button>
            ))}
          </div>
        </section>
      ) : null}

      <BackgroundSetting dark={dark} host={host} bot={bot} bots={bots} />

      <section className="pset-section">
        <h2 data-setting="appearance.icon">{t('App icon')}</h2>
        <p className="meta">
          {window.conduit.platform === 'darwin'
            ? t('Choose the icon shown in the Dock and the title bar.')
            : t('Choose the icon shown on the taskbar, in the notification area and in the title bar.')}
        </p>
        <div className="app-icon-choices" role="group" aria-label={t('App icon')}>
          {APP_ICONS.map(choice => (
            <button key={choice} className="app-icon-choice" aria-pressed={icon === choice} onClick={() => chooseAppIcon(choice)}>
              <img src={appIconUrl(choice)} alt="" draggable={false} />
              <span>
                {choice === 'light' ? t('Light') : choice === 'mark' ? t('CollaborativeIA Mark') : t('Dark')}
                {icon === choice ? <Icon name="check" /> : null}
              </span>
            </button>
          ))}
        </div>
      </section>

      {personPicture?.served ? (
        <YourPicture
          picture={personPicture}
          title={t('You')}
          scope={<ScopeLabel scope="host" />}
          caption={t('Shown at the top of the sidebar for this Hermes, in place of the app icon, and beside your messages in group chats with other people.')}
        />
      ) : null}

      <section className="pset-section">
        <h2 data-setting="appearance.accent">{t('Accent color')}</h2>
        <p className="meta">{t('Choose the color of your own messages and CollaborativeIA’s highlights.')}</p>
        <div className="accent-swatches" role="radiogroup" aria-label={t('Accent color')}>
          {ACCENTS.map(choice => {
            const fill = swatchColor(choice, dark)
            const selected = accent === choice
            return (
              <button
                key={choice}
                role="radio"
                aria-checked={selected}
                aria-label={accentTitle(choice)}
                title={accentTitle(choice)}
                className={selected ? 'accent-swatch on' : 'accent-swatch'}
                style={{ background: fill, color: markColor(rgb(fill)) }}
                onClick={() => {
                  setAccent(choice)
                  applyAccent(choice)
                }}
              >
                {selected ? <Icon name="check" /> : null}
              </button>
            )
          })}
          <label
            className={isHex(accent) ? 'accent-swatch custom on' : 'accent-swatch custom'}
            title={t('Custom color')}
            style={isHex(accent) ? { background: customSwatchColor(accent, dark) } : undefined}
          >
            <input
              type="color"
              aria-label={t('Custom color')}
              value={(isHex(accent) ? accent : lastCustom).toLowerCase()}
              onChange={e => {
                const pick = e.target.value.toUpperCase() as Accent
                setAccent(pick)
                setLastCustom(pick)
                applyAccent(pick)
                try {
                  localStorage.setItem(LAST_CUSTOM_KEY, pick)
                } catch {
                  // The first pick next time.
                }
              }}
            />
          </label>
        </div>
        {isHex(accent) ? (
          <>
            <p className="meta">{t('Your color is adjusted where needed so text stays readable in light and dark mode.')}</p>
            <div className="accent-preview">
              <span className="accent-preview-highlight">{t('Highlights')}</span>
              <span className="accent-preview-bubble">{t('Your messages')}</span>
            </div>
          </>
        ) : null}
      </section>

      <section className="pset-section">
        <h2 data-setting="appearance.faceShape">{t('Avatar shape')}</h2>
        <p className="meta">{t('Choose the shape of agent and profile pictures and group chat icons. People’s own pictures stay round.')}</p>
        <div className="face-shape-choices" role="group" aria-label={t('Avatar shape')}>
          {FACE_SHAPES.map(shape => (
            <button
              key={shape}
              className="face-shape-choice"
              aria-pressed={faceShape === shape}
              onClick={() => {
                setFaceShape(shape)
                applyFaceShape(shape)
              }}
            >
              <span className="face-shape-sample" style={{ borderRadius: faceRadius(shape) }} aria-hidden="true" />
              {faceShapeTitle(shape)}
            </button>
          ))}
        </div>
      </section>

      <PetsSetting bot={bot} host={host} />

      {children}

      <section className="pset-section">
        <h2 data-setting="appearance.textStyle">{t('Chat text style')}</h2>
        <p className="meta">{t('The typeface of messages in a chat. Code stays monospaced, and the rest of the interface keeps the system font.')}</p>
        <div className="segmented" role="group" aria-label={t('Chat text style')}>
          {CHAT_FONTS.map(style => (
            <button
              key={style}
              aria-pressed={font === style}
              onClick={() => {
                setFont(style)
                applyChatFont(style)
              }}
            >
              {chatFontTitle(style)}
            </button>
          ))}
        </div>
        <p className="chat-font-preview" style={{ fontFamily: fontFamily(font) ?? undefined }}>
          {t('Hermes replies like this.')}
        </p>
      </section>

      {/* What Hermes Desktop plugins add to Appearance (`APPEARANCE_AREAS.extra`), each in its own card. */}
      {extras.map(extra => (
        <section key={extra.id} className="pset-section" data-plugin-appearance={extra.pluginId}>
          <PluginPiece pluginId={extra.pluginId} pieceKey={extra.id} render={() => extra.render?.()} what="its Appearance card" />
        </section>
      ))}
    </div>
  )
}
