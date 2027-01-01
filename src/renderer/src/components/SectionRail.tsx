import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { t } from '@shared/i18n'
import type { RailSection } from '@shared/ipc'
import {
  canUnpinSection,
  isDefaultRailLayout,
  moveRailSection,
  nudgeRailSection,
  pinnedSections,
  resetRailLayout,
  setSectionPinned,
  shownRailSections,
  type RailLayout
} from '../state/railSections'
import { glyphs, sectionTitle, shortcutForSection } from '../state/shortcuts'
import { closestPathMatch, type PluginNavItem } from '../plugins/contributions'
import { $pluginRail, arrangePluginPages, movePluginPage, nudgePluginPage, setPluginPagePinned, setPluginRail, shownPluginPages } from '../plugins/railOrder'
import { useValue } from '../plugins/sdk'
import { PluginBarButton } from './PluginBarButton'
import { ScrollHints } from './ScrollHints'
import { Icon } from './icons'
import { NavGlyph } from './navGlyphs'
import { SortableList, droppedBeside, onlyVertical, useSortableItem } from './Sortable'


export interface SectionRailProps {
  layout: RailLayout
  /** Which top-rail section is currently active on screen (null when Settings is open). */
  activeSection: RailSection | null
  settingsSelected: boolean
  showSidebarButton: boolean
  onShowSidebar: () => void
  pulseUnseen: number
  inboxUnread?: number
  inboxAvailable?: boolean
  /** Whether a dashboard in reach keeps Live Pages; the section stands in the rail only then. */
  pagesAvailable?: boolean
  /** CollaborativeIA Studio's opt-in: off, Studio leaves the rail and its line in this menu points to Settings. */
  studioOn?: boolean
  /** The Workbench's switch: off, Code leaves the rail and its line in this menu points to Settings. */
  workbenchOn?: boolean
  /** Opens Settings on the Workbench's switch, from Code's line while it is off. */
  onWorkbenchSettings?: () => void
  needsCount: number
  /** A Bot Chat or group chat wears the bots list's unread dot. */
  botsUnread?: boolean
  /** The Chats list shows an unread chat. */
  chatsUnread?: boolean
  /** Tasks in Blocked, on every board: each waits on the user. */
  blockedTasks?: number
  onSelect: (section: RailSection) => void
  onSettings: () => void
  /** A Conduit update is downloaded and waits for Restart to Update. */
  settingsDot?: boolean
  /** What a bot is doing in its browser while its chat is off screen, when no chat here says so: Chats has a dot for it. */
  browserLine?: string
  onChangeLayout: (next: RailLayout) => void
  /** Pages Hermes Desktop plugins put in the sidebar, shown under the sections. */
  pluginPages?: readonly PluginNavItem[]
  activePluginPath?: string | null
  onPluginPage?: (path: string) => void
  /** The app's mark and Hermes switcher, at the top of the island (Brand with `inRail`). */
  brand?: ReactNode
  /** The bots' faces under the sections while the list is hidden (RailFaces). */
  faces?: ReactNode
}

interface MenuState {
  x: number
  y: number
  target: RailSection | null
  /** A plugin page's button the menu was opened on: its item id. */
  plugin: string | null
}

/**
 * The window's leading section rail: right-clicking anywhere on the rail opens
 * an Activity Bar–style checklist to pin or unpin sections (Chats and Settings
 * stay anchored), and dragging icons rearranges their order and ⌘1–⌘7 keys.
 * A button's own menu has Move up and Move down, so the keyboard reorders too.
 */
export function SectionRail({
  layout,
  activeSection,
  settingsSelected,
  showSidebarButton,
  onShowSidebar,
  pulseUnseen,
  inboxUnread = 0,
  inboxAvailable = true,
  pagesAvailable = true,
  studioOn = true,
  workbenchOn = true,
  onWorkbenchSettings,
  needsCount,
  botsUnread = false,
  chatsUnread = false,
  blockedTasks = 0,
  onSelect,
  onSettings,
  settingsDot,
  browserLine,
  onChangeLayout,
  pluginPages = [],
  activePluginPath = null,
  onPluginPage,
  brand,
  faces
}: SectionRailProps) {
  const mac = window.conduit.platform === 'darwin'
  const offered = (section: RailSection) =>
    section === 'inbox' ? inboxAvailable : section === 'pages' ? pagesAvailable : section === 'studio' ? studioOn : section === 'code' ? workbenchOn : true
  const pinned = pinnedSections(layout).filter(offered)
  const shown = shownRailSections(layout, activeSection).filter(section => offered(section) || activeSection === section)
  // Plugin pages sort among themselves under the sections, and pin and unpin like them (plugins/railOrder.ts).
  const pluginRail = useValue($pluginRail)
  // The open page is the one whose path the open route sits under most closely, as routes are matched.
  const openPage = activePluginPath ? closestPathMatch(pluginPages, activePluginPath, page => page.path) : null
  const pageOpen = (page: PluginNavItem) => page.id === openPage?.id
  const allPluginPages = arrangePluginPages(pluginPages, pluginRail)
  const presentPluginIds = allPluginPages.map(page => page.id)
  const shownPlugins = shownPluginPages(pluginPages, pluginRail, pageOpen)
  const shownPluginIds = shownPlugins.map(page => page.id)
  const pluginHidden = new Set(pluginRail.hidden)

  const [menu, setMenu] = useState<MenuState | null>(null)
  const [menuPos, setMenuPos] = useState<{ left: number; top: number } | null>(null)
  const railRef = useRef<HTMLElement>(null)
  const opener = useRef<HTMLElement | null>(null)
  const restoreFocus = useRef(false)
  const menuRef = useRef<HTMLDivElement>(null)
  const pluginsRef = useRef<HTMLDivElement>(null)


  useLayoutEffect(() => {
    if (!menu) {
      if (restoreFocus.current) {
        restoreFocus.current = false
        const target = opener.current?.isConnected ? opener.current : railRef.current?.querySelector<HTMLButtonElement>('button[aria-current="page"]')
        target?.focus()
      }
      setMenuPos(null)
      return
    }
    const el = menuRef.current
    el?.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus()
    const width = el?.offsetWidth || 220
    const height = el?.offsetHeight || 280
    setMenuPos({
      left: Math.max(8, Math.min(menu.x, window.innerWidth - width - 8)),
      top: Math.max(8, Math.min(menu.y, window.innerHeight - height - 8))
    })
  }, [menu])

  useEffect(() => {
    if (!menu) return
    const onDown = (e: MouseEvent) => {
      if (!menuRef.current?.contains(e.target as Node)) setMenu(null)
    }
    const close = () => setMenu(null)
    window.addEventListener('mousedown', onDown)
    window.addEventListener('blur', close)
    window.addEventListener('resize', close)
    return () => {
      window.removeEventListener('mousedown', onDown)
      window.removeEventListener('blur', close)
      window.removeEventListener('resize', close)
    }
  }, [menu])

  const openMenu = (element: HTMLElement, x?: number, y?: number) => {
    const rect = element.getBoundingClientRect()
    opener.current = element.closest('button') ?? railRef.current?.querySelector('button[aria-current="page"]') ?? null
    setMenu({ x: x ?? rect.right + 4, y: y ?? rect.top, target: (element.dataset.section as RailSection) || null, plugin: element.closest<HTMLElement>('[data-plugin-id]')?.dataset.pluginId ?? null })
  }

  const finishMenu = () => {
    restoreFocus.current = true
    setMenu(null)
  }

  const ariaLabelFor = (section: RailSection): string => {
    if (section === 'pulse' && pulseUnseen) return t('Pulse, new cards')
    if (section === 'inbox' && inboxUnread) return t('Inbox, {count}', { count: inboxUnread })
    if (section === 'needs' && needsCount) return t('Needs you, {count}', { count: needsCount })
    if (section === 'tasks' && blockedTasks) return `${sectionTitle(section)}, ${t('{count} blocked', { count: blockedTasks })}`
    const parts = [sectionTitle(section)]
    if ((section === 'bots' && botsUnread) || (section === 'chats' && chatsUnread)) parts.push(t('Unread'))
    if (section === 'chats' && browserLine) parts.push(browserLine)
    if (parts.length > 1) return parts.join(', ')
    return sectionTitle(section)
  }


  const settingsKey = glyphs('settings', mac)
  const menuPluginPage = menu?.plugin ? allPluginPages.find(page => page.id === menu.plugin) : undefined
  const customized = !isDefaultRailLayout(layout) || pluginRail.order.length > 0 || pluginRail.hidden.length > 0

  return (
    <>
      <nav
        ref={railRef}
        className="rail"
        aria-label={t('Sections')}
        onContextMenu={e => {
          e.preventDefault()
          const element = (e.target as Element).closest('button') ?? e.currentTarget
          if (e.clientX || e.clientY) openMenu(element, e.clientX, e.clientY)
          else openMenu(element)
        }}
        onKeyDown={e => {
          if (e.key !== 'ContextMenu' && !(e.shiftKey && e.key === 'F10')) return
          // A face and the brand have no section menu, by keyboard as by mouse (RailFaces, Brand).
          if ((e.target as Element).closest('.rail-face, .rail-brand')) return
          e.preventDefault()
          openMenu(e.target as HTMLElement)
        }}
      >
        {brand}
        {showSidebarButton ? (
          <button
            className="railbtn rail-show-list"
            aria-label={t('Show Sidebar')}
            title={t('Show Sidebar')}
            data-tip-keys={glyphs('toggle-sidebar', mac)}
            onClick={onShowSidebar}
          >
            <Icon name="chevronsRight" />
          </button>
        ) : null}
        <SortableList ids={shown} modifiers={[onlyVertical]} onStart={() => setMenu(null)} onMove={event => {
          const drop = droppedBeside(shown, event)
          if (!drop) return
          const next = moveRailSection(layout, drop.from, drop.target, drop.position)
          if (next !== layout) onChangeLayout(next)
        }}>
          <div className="rail-sections">
            {shown.map(section => (
              <RailSectionButton
                key={section}
                section={section}
                label={ariaLabelFor(section)}
                title={section === 'chats' && browserLine ? browserLine : sectionTitle(section)}
                keys={shortcutForSection(section, pinned, mac)}
                current={activeSection === section}
                onSelect={() => onSelect(section)}
              >
                <NavGlyph name={section} />
                {(section === 'chats' && (browserLine || chatsUnread)) || (section === 'bots' && botsUnread) ? <span className="rail-dot" aria-hidden="true" /> : null}
                {section === 'tasks' && blockedTasks > 0 ? <span className="rail-dot needs" aria-hidden="true" /> : null}
                {section === 'pulse' && pulseUnseen > 0 && activeSection !== 'pulse' ? (
                  <span className="badge">{pulseUnseen > 99 ? '99+' : pulseUnseen}</span>
                ) : null}
                {section === 'inbox' && inboxUnread > 0 ? (
                  <span className="badge">{inboxUnread > 99 ? '99+' : inboxUnread}</span>
                ) : null}
                {section === 'needs' && needsCount > 0 ? (
                  <span className="badge">{needsCount > 99 ? '99+' : needsCount}</span>
                ) : null}
              </RailSectionButton>
            ))}
          </div>
        </SortableList>
        {shownPlugins.length ? (
          <SortableList ids={shownPluginIds} modifiers={[onlyVertical]} onStart={() => setMenu(null)} onMove={event => {
            const drop = droppedBeside(shownPluginIds, event)
            if (drop) setPluginRail(movePluginPage(pluginRail, presentPluginIds, drop.from, drop.target, drop.position))
          }}>
            {/* Many pages scroll in their own frame, with chevrons that say more are past an end, so the
                sections above and Settings below stay in reach (issue 1960). */}
            <div className="rail-plugins-frame">
              <div ref={pluginsRef} className="rail-sections rail-plugins" role="group" aria-label={t('Plugin pages')}>
                {shownPlugins.map(page => (
                  <PluginRailButton key={page.id} page={page} current={pageOpen(page)} onSelect={() => onPluginPage?.(page.path)} />
                ))}
              </div>
              <ScrollHints scroller={pluginsRef} />
            </div>
          </SortableList>
        ) : null}
        {faces}
        <span className="spacer" />
        <PluginBarButton />
        <button
          className="railbtn"
          aria-label={settingsDot ? t('Settings, an update is ready') : t('Settings')}
          title={t('Settings')}
          data-tip-keys={settingsKey}
          aria-current={settingsSelected ? 'page' : undefined}
          onClick={onSettings}
        >
          <NavGlyph name="settings" />
          {settingsDot ? <span className="rail-dot" aria-hidden="true" /> : null}
        </button>
      </nav>
      {menu ? (
        <div
          ref={menuRef}
          className="host-menu row-menu rail-menu"
          role="menu"
          aria-label={t('Sections')}
          onBlur={e => {
            if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget)) setMenu(null)
          }}
          onKeyDown={e => {
            if (e.key === 'Escape') {
              e.preventDefault()
              e.stopPropagation()
              finishMenu()
              return
            }
            if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return
            e.preventDefault()
            e.stopPropagation()
            const items = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'))
            const index = items.indexOf(document.activeElement as HTMLButtonElement)
            const next = e.key === 'Home' ? 0 : e.key === 'End' ? items.length - 1 : index + (e.key === 'ArrowDown' ? 1 : -1)
            items[(next + items.length) % items.length]?.focus()
          }}
          onContextMenu={e => e.preventDefault()}
          style={{
            left: menuPos?.left ?? Math.max(8, Math.min(menu.x, window.innerWidth - 228)),
            top: menuPos?.top ?? Math.max(8, Math.min(menu.y, window.innerHeight - 288))
          }}
        >
          {menuPluginPage ? (
            <>
              <button
                role="menuitem"
                onClick={() => {
                  setPluginRail(setPluginPagePinned(pluginRail, menuPluginPage.id, pluginHidden.has(menuPluginPage.id)))
                  finishMenu()
                }}
              >
                {pluginHidden.has(menuPluginPage.id) ? t('Pin {name}', { name: menuPluginPage.label }) : t('Unpin {name}', { name: menuPluginPage.label })}
              </button>
              {([-1, 1] as const).map(by => {
                const next = nudgePluginPage(pluginRail, shownPluginIds, presentPluginIds, menuPluginPage.id, by)
                return (
                  <button
                    key={by}
                    role="menuitem"
                    disabled={next === pluginRail}
                    className="rail-menu-item"
                    onClick={() => {
                      setPluginRail(next)
                      finishMenu()
                    }}
                  >
                    {by < 0 ? t('Move up') : t('Move down')}
                  </button>
                )
              })}
              <div className="rail-menu-sep" role="separator" />
            </>
          ) : null}
          {menu.target && canUnpinSection(menu.target) ? (
            <button
              role="menuitem"
              onClick={() => {
                const isPinned = !layout.hidden.has(menu.target!)
                onChangeLayout(setSectionPinned(layout, menu.target!, !isPinned))
                finishMenu()
              }}
            >
              {!layout.hidden.has(menu.target)
                ? t('Unpin {name}', { name: sectionTitle(menu.target) })
                : t('Pin {name}', { name: sectionTitle(menu.target) })}
            </button>
          ) : null}
          {menu.target
            ? ([-1, 1] as const).map(by => {
                const next = nudgeRailSection(layout, menu.target!, by, activeSection)
                return (
                  <button
                    key={by}
                    role="menuitem"
                    disabled={next === layout}
                    className="rail-menu-item"
                    onClick={() => {
                      onChangeLayout(next)
                      finishMenu()
                    }}
                  >
                    {by < 0 ? t('Move up') : t('Move down')}
                  </button>
                )
              })
            : null}
          {menu.target ? <div className="rail-menu-sep" role="separator" /> : null}
          {layout.order.map(section => {
            // Studio or Code while its switch is off: the line says so and opens Settings on that switch
            if ((section === 'studio' && !studioOn) || (section === 'code' && !workbenchOn))
              return (
                <button
                  key={section}
                  role="menuitem"
                  className="rail-menu-item"
                  onClick={() => {
                    if (section === 'studio') onSelect('studio')
                    else onWorkbenchSettings?.()
                    finishMenu()
                  }}
                >
                  <span className="host-check" aria-hidden="true" />
                  <span className="rail-menu-label">{sectionTitle(section)}</span>
                  <span className="rail-menu-key">{t('Off · Settings')}</span>
                </button>
              )
            const isPinned = !layout.hidden.has(section)
            const locked = !canUnpinSection(section)
            const key = shortcutForSection(section, pinned, mac)
            return (
              <button
                key={section}
                role="menuitemcheckbox"
                aria-checked={isPinned}
                disabled={locked}
                className="rail-menu-item"
                onClick={() => {
                  if (locked) return
                  onChangeLayout(setSectionPinned(layout, section, !isPinned))
                  finishMenu()
                }}
              >
                <span className="host-check" aria-hidden="true">
                  {isPinned ? <Icon name="check" /> : null}
                </span>
                <span className="rail-menu-label">{sectionTitle(section)}</span>
                {key ? <span className="rail-menu-key">{key}</span> : null}
              </button>
            )
          })}
          {allPluginPages.length ? <div className="rail-menu-sep" role="separator" /> : null}
          {allPluginPages.map(page => {
            const isPinned = !pluginHidden.has(page.id)
            return (
              <button
                key={page.id}
                role="menuitemcheckbox"
                aria-checked={isPinned}
                className="rail-menu-item"
                onClick={() => {
                  setPluginRail(setPluginPagePinned(pluginRail, page.id, !isPinned))
                  finishMenu()
                }}
              >
                <span className="host-check" aria-hidden="true">
                  {isPinned ? <Icon name="check" /> : null}
                </span>
                <span className="rail-menu-label">{page.label}</span>
              </button>
            )
          })}
          <div className="rail-menu-sep" role="separator" />
          <button role="menuitemcheckbox" aria-checked={true} disabled className="rail-menu-item">
            <span className="host-check" aria-hidden="true">
              <Icon name="check" />
            </span>
            <span className="rail-menu-label">{t('Settings')}</span>
            <span className="rail-menu-key">{settingsKey}</span>
          </button>
          {customized ? (
            <>
              <div className="rail-menu-sep" role="separator" />
              <button
                role="menuitem"
                onClick={() => {
                  onChangeLayout(resetRailLayout())
                  setPluginRail({ order: [], hidden: [] })
                  finishMenu()
                }}
              >
                {t('Reset Sections')}
              </button>
            </>
          ) : null}
        </div>
      ) : null}
    </>
  )
}

/** A plugin page's button: a press opens its page, a drag sorts it among the other plugin pages. */
function PluginRailButton({ page, current, onSelect }: { page: PluginNavItem; current: boolean; onSelect: () => void }) {
  const { ref, listeners, style, isDragging } = useSortableItem(page.id)
  return (
    <button
      ref={ref}
      style={style}
      className={isDragging ? 'railbtn rail-plugin dragging' : 'railbtn rail-plugin'}
      data-plugin-nav={page.path}
      data-plugin-id={page.id}
      aria-label={page.label}
      title={page.label}
      aria-current={current ? 'page' : undefined}
      onClick={onSelect}
      {...listeners}
    >
      {/^[a-z0-9-]+$/.test(page.codicon) ? (
        <span className={`codicon codicon-${page.codicon} rail-plugin-icon`} aria-hidden="true" />
      ) : (
        <span className="rail-plugin-glyph" aria-hidden="true">
          {page.label.slice(0, 1).toUpperCase()}
        </span>
      )}
    </button>
  )
}

/** One section's button: a press opens it, a drag lifts it and the others slide aside (Sortable.tsx). */
function RailSectionButton({
  section,
  label,
  title,
  keys,
  current,
  onSelect,
  children
}: {
  section: RailSection
  label: string
  title: string
  /** Its ⌘1 to ⌘7 (Ctrl+1 to Ctrl+7), shown in its tooltip; none for a section past the seventh. */
  keys: string | null
  current: boolean
  onSelect: () => void
  children: ReactNode
}) {
  const { ref, listeners, style, isDragging } = useSortableItem(section)
  return (
    <button
      ref={ref}
      style={style}
      data-section={section}
      className={isDragging ? 'railbtn dragging' : 'railbtn'}
      aria-label={label}
      title={title}
      data-tip-keys={keys ?? undefined}
      aria-current={current ? 'page' : undefined}
      onClick={onSelect}
      {...listeners}
    >
      {children}
    </button>
  )
}
