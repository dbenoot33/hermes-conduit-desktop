import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { KeptScroll } from '../state/keptScroll'
import { t } from '@shared/i18n'
import { gateway } from '../gateway'
import { timeLabel } from '../state/chats'
import { gatherProjects, matchingProjects, parseProjectChats, parseProjects, type Project, type ProjectChat, type ProjectDetail } from '../state/projects'
import { NO_GUEST_CHATS, guestStarterLine, isGuestPrivate, withGuestStarter, type GuestChats } from '../state/guests'
import { HideListButton } from './HideListButton'
import { ProjectForm } from './NewProjectForm'
import { folderStart } from '../state/projectFolders'
import { Icon } from './icons'
import { ProjectPins } from './ProjectPins'
import { hasPinboard } from '../state/projectPins'
import { HeaderMenu, useHeaderMenu, type HeaderMenuItem } from './HeaderMenu'
import { ask, askText, tell } from '../state/dialogs'
import { includedInAll, readLeftOut } from '../state/profileGroups'
import { SortableButton, SortableList, onlyVertical } from './Sortable'
import {
  PROJECT_SORTS,
  arrangedProjects,
  canMoveProject,
  droppingProject,
  movingProject,
  projectKey,
  sortTitle,
  useProjectOrder
} from '../state/projectOrder'

interface Props {
  /** The dashboard on screen, whose Projects order (Recent, Name or Custom) this keeps. */
  host?: string
  /** The chat list's profile; null reads the active one. */
  profile: string | null
  /** This dashboard's profiles: under All the page lists each one's projects, named by its profile. */
  profiles?: readonly { name: string; title: string }[]
  connected: boolean
  selectedId: string | null
  onSelect: (chat: ProjectChat) => void
  /** A new chat working in the project's folder. */
  onNewChat: (folder: string | undefined, project: Project) => void
  onClose: () => void
  /** Whether a chat draws its unread dot, as its chat row does: the open chat only when marked unread by hand. */
  isUnread?: (chat: ProjectChat) => boolean
  /** Chats with a turn running. */
  runningIds?: Set<string>
  /** Private guests' chats stay out of a project too, and a Shared one says which guest started it. */
  guestChats?: GuestChats
  /** Hides the list: the « at its top. */
  onHide?: () => void
  /** A chat's menu lines, as its row in the chat list has them: right-click on a chat in a project. */
  menuFor?: (chat: ProjectChat, projectId: string) => HeaderMenuItem[]
  /** Changes when a chat is deleted, renamed, archived or moved elsewhere in the app: the lists read again. */
  reloadKey?: number
}

const reason = (e: unknown) => (e instanceof Error ? e.message : String(e))
/** The host's synced preferences, for Projects' order. */
const prefsHttp = (method: 'GET' | 'PUT', path: string, body?: unknown) => gateway.http(method, path, body)
/** A project row's own key: under All two profiles can list one project id. */
const rowKey = (project: Project) => (project.profile ? `${project.profile}:${project.id}` : project.id)

/** The phone's Chats › Projects: Hermes' projects, then one project's chats by folder. */
export function ProjectsPane({ host = '', profile, profiles, connected, selectedId, onSelect, onNewChat, onClose, isUnread, runningIds, guestChats = NO_GUEST_CHATS, onHide, menuFor, reloadKey = 0 }: Props) {
  const [projects, setProjects] = useState<Project[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [open, setOpen] = useState<Project | null>(null)
  const [creating, setCreating] = useState(false)
  const [reload, setReload] = useState(0)
  // A project's right-click menu (issue 1172), where its row is.
  const projectMenu = useHeaderMenu()
  const [menuProject, setMenuProject] = useState<Project | null>(null)
  // The remembered project goes with its menu, so a later re-read never leaves it pointing at a removed one.
  useEffect(() => {
    if (!projectMenu.open) setMenuProject(null)
  }, [projectMenu.open])
  // Recent, Name or Custom, from the heading's sort button (Reinhard's request, Eric 2026-12-05), synced as projects.order.
  const projectOrder = useProjectOrder(host, connected, prefsHttp)
  const sortMenu = useHeaderMenu()
  // The search field filters the rows; while it does, the order is a lookup and nothing moves (the phone's Projects search).
  const [query, setQuery] = useState('')
  const searchRef = useRef<HTMLInputElement>(null)
  const searching = query.trim() !== ''
  const arranged = useMemo(() => (projects ? arrangedProjects(projects, projectOrder.order, guestChats.hidden) : null), [projects, projectOrder.order, guestChats.hidden])
  // A Private guest's chat gives its project no dot, no Running line and no match in the search.
  const previewsOf = useCallback((project: Project) => project.previews.filter(chat => !isGuestPrivate([chat.id, chat.lineageRoot], guestChats.hidden)), [guestChats.hidden])
  const shown = useMemo(() => (arranged && searching ? matchingProjects(arranged, query, previewsOf) : arranged), [arranged, searching, query, previewsOf])
  // The open project's own profile under All, the list's otherwise.
  const scope = open?.profile ?? profile
  const withProfile = useCallback((params: Record<string, unknown>) => (scope ? { ...params, profile: scope } : params), [scope])
  // Under All, the profiles All shows (Show in All), when there is more than one.
  const names = (profiles ?? []).map(p => `${p.name}\u0000${p.title}`).join('\u0001')
  const gathered = useMemo(() => {
    if (profile !== null || !profiles || profiles.length < 2) return null
    const shown = new Set(includedInAll(profiles.map(p => p.name), readLeftOut()).map(name => name.toLowerCase()))
    const list = profiles.filter(p => shown.has(p.name.toLowerCase()))
    return list.length > 1 ? list : null
  }, [profile, names])
  // Back from a project lands where the list was: the list draws afresh, so it restores its kept spot.
  const listScroll = useRef<KeptScroll | null>(null)
  listScroll.current ??= new KeptScroll()
  const listScroller = useRef<HTMLDivElement>(null)
  const wasOpen = useRef(false)
  useLayoutEffect(() => {
    const kept = listScroll.current
    if (!kept) return
    if (open) {
      wasOpen.current = true
      return
    }
    if (wasOpen.current) kept.opened()
    wasOpen.current = false
    if (listScroller.current) kept.drew(listScroller.current)
  })

  useEffect(() => {
    if (!connected) return
    let live = true
    if (gathered) {
      void Promise.allSettled(gathered.map(p => gateway.rpc('projects.tree', { preview_limit: 3, profile: p.name }))).then(answers => {
        if (!live) return
        const read = answers.flatMap((answer, i) =>
          answer.status === 'fulfilled' ? [{ profile: gathered[i]!.name, title: gathered[i]!.title, projects: parseProjects(answer.value, gathered[i]!.name) }] : []
        )
        const failed = answers.find(answer => answer.status === 'rejected')
        if (!read.length && failed?.status === 'rejected') return setError(reason(failed.reason))
        setProjects(gatherProjects(read))
        setError(null)
      })
      return () => {
        live = false
      }
    }
    gateway
      .rpc('projects.tree', profile ? { preview_limit: 3, profile } : { preview_limit: 3 })
      .then(response => {
        if (!live) return
        // Home, the chats in no project, leads the list as on the phone, with its own dot.
        const list = parseProjects(response, profile ?? undefined)
        setProjects([...list.filter(p => p.isHome), ...list.filter(p => !p.isHome)])
        setError(null)
      })
      .catch(e => live && setError(reason(e)))
    return () => {
      live = false
    }
  }, [connected, profile, gathered, reload, reloadKey])

  // Another profile's projects are its own.
  useEffect(() => setOpen(null), [profile])

  // Under All a project's calls name its own profile.
  const paramsOf = (project: Project, params: Record<string, unknown>) => {
    const own = project.profile ?? profile
    return own ? { ...params, profile: own } : params
  }
  const projectMenuItems = (project: Project): HeaderMenuItem[] => {
    const items: HeaderMenuItem[] = []
    // Any project but Home moves; a move picks Custom from the order on screen. A search's rows are a lookup, so they don't move.
    const list = shown ?? []
    if (!searching && canMoveProject(project, -1, list))
      items.push({ key: 'earlier', label: t('Move Earlier'), onClick: () => projectOrder.change(current => movingProject(current, project, -1, list)) })
    if (!searching && canMoveProject(project, 1, list))
      items.push({ key: 'later', label: t('Move Later'), onClick: () => projectOrder.change(current => movingProject(current, project, 1, list)) })
    // As on the phone: only a project made in Hermes has Rename and Delete.
    if (project.isAuto || project.isHome) return items
    items.push({
      key: 'rename',
      label: t('Rename'),
      onClick: async () => {
        const title = (await askText(t('Rename'), project.title))?.trim()
        if (!title || title === project.title) return
        try {
          await gateway.rpc('projects.update', paramsOf(project, { id: project.id, name: title }))
          setReload(n => n + 1)
        } catch (e) {
          void tell(t('Couldn’t rename the project: {reason}', { reason: reason(e) }))
        }
      }
    })
    items.push({
      key: 'delete',
      label: t('Delete'),
      danger: true,
      onClick: async () => {
        if (!(await ask(`${t('Delete project?')}\n\n${project.title}\n${t('Its folders, files and chats stay where they are.')}`, { confirm: t('Delete'), destructive: true }))) return
        try {
          await gateway.rpc('projects.delete', paramsOf(project, { id: project.id }))
          setReload(n => n + 1)
        } catch (e) {
          void tell(t('Couldn’t delete the project: {reason}', { reason: reason(e) }))
        }
      }
    })
    return items
  }

  if (open) {
    return (
      <ProjectPage
        project={open}
        connected={connected}
        selectedId={selectedId}
        withProfile={withProfile}
        pinsProfile={scope}
        isUnread={isUnread}
        runningIds={runningIds}
        guestChats={guestChats}
        menuFor={menuFor}
        reloadKey={reloadKey}
        onSelect={onSelect}
        onNewChat={() => onNewChat(open.path, open)}
        onBack={() => setOpen(null)}
        onHide={onHide}
        onChanged={project => {
          setOpen(project)
          setReload(n => n + 1)
        }}
      />
    )
  }
  const menuItems = projectMenu.open && menuProject ? projectMenuItems(menuProject) : []
  return (
    <section className="chatlist projects" aria-label={t('Projects')}>
      <div className="chatlist-head">
        <button className="round" aria-label={t('Chats')} title={t('Chats')} onClick={onClose}>
          <Icon name="back" />
        </button>
        <h1>{t('Projects')}</h1>
        <button
          className="round"
          aria-label={t('Sort Projects')}
          aria-haspopup="menu"
          title={`${t('Sort Projects')}: ${sortTitle(projectOrder.order.sort)}`}
          onClick={e => {
            const box = e.currentTarget.getBoundingClientRect()
            sortMenu.setOpen({ x: box.left, y: box.bottom + 4 })
          }}
        >
          <Icon name="sort" />
        </button>
        <button className="round" aria-label={t('New Project')} title={t('New Project')} onClick={() => setCreating(true)}>
          <Icon name="plus" />
        </button>
        {onHide ? <HideListButton onHide={onHide} /> : null}
      </div>
      <div className="chatlist-searchrow">
        <div
          className="chatlist-search"
          onMouseDown={e => {
            const target = e.target as HTMLElement
            if (target === searchRef.current || target.closest('button')) return
            e.preventDefault()
            searchRef.current?.focus()
          }}
        >
          <Icon name="search" />
          <input
            ref={searchRef}
            aria-label={t('Search projects')}
            value={query}
            onChange={e => setQuery(e.target.value)}
            placeholder={t('Search projects')}
          />
          {query ? (
            <button
              className="chatlist-search-clear"
              aria-label={t('Clear search')}
              title={t('Clear search')}
              // Clearing unmounts this button, which would drop focus to the body: keep it in the field.
              onClick={() => {
                setQuery('')
                searchRef.current?.focus()
              }}
            >
              <Icon name="close" />
            </button>
          ) : null}
        </div>
      </div>
      {creating ? (
        <ProjectForm
          withProfile={withProfile}
          profile={scope}
          start={folderStart(undefined, projects)}
          onDone={project => {
            setCreating(false)
            if (project) {
              setReload(n => n + 1)
              setOpen(project)
            }
          }}
        />
      ) : null}
      <div
        ref={listScroller}
        className="chatlist-scroll"
        onScroll={e => listScroll.current?.scrolled(e.currentTarget)}
        onWheel={() => listScroll.current?.touched()}
        onPointerDown={() => listScroll.current?.touched()}
        onKeyDown={() => listScroll.current?.touched()}
      >
        {projects === null && !error ? <div className="empty">{t('Loading projects…')}</div> : null}
        {error ? <div className="empty">{`${t('Couldn’t Load Projects')} ${error}`}</div> : null}
        {shown && !searching && !shown.some(p => !p.isHome) && !creating ? (
          <div className="empty">{t('Projects you make here or in Hermes Desktop show here.')}</div>
        ) : null}
        {shown && searching && !shown.length ? (
          <div className="empty">
            {t('No Matching Projects')}
            <br />
            {t('Try a different search.')}
          </div>
        ) : null}
        {shown ? (
          <SortableList
            ids={shown.map(rowKey)}
            modifiers={[onlyVertical]}
            onStart={() => projectMenu.setOpen(null)}
            onMove={({ active, over }) => {
              // A search's rows are a lookup: dropping one there would write an order from a subset.
              if (searching) return
              const moved = shown.find(p => rowKey(p) === active.id)
              const target = shown.find(p => rowKey(p) === over?.id)
              // Home leads every order, so nothing lands above it.
              if (!moved || !target || moved.isHome || target.isHome) return
              projectOrder.change(current => droppingProject(current, projectKey(moved), projectKey(target), shown))
            }}
          >
            {shown.map(project => {
              // The dot while any chat the tree lists for it is unread, and the Running line beside it (issue 1496).
              const unread = !!isUnread && previewsOf(project).some(chat => isUnread(chat))
              const running = !!runningIds && previewsOf(project).some(chat => runningIds.has(chat.id))
              return (
                <SortableButton
                  id={rowKey(project)}
                  key={rowKey(project)}
                  disabled={project.isHome || searching}
                  className="row project-row"
                  onClick={() => setOpen(project)}
                  onContextMenu={e => {
                    // Home, or a lone folder project with nothing to offer, keeps no menu.
                    if (project.isHome || projectMenuItems(project).length === 0) return
                    e.preventDefault()
                    setMenuProject(project)
                    projectMenu.setOpen({ x: e.clientX, y: e.clientY })
                  }}
                >
                  <span className="row-top">
                    <span className="row-title">
                      <span className="project-icon">
                        <Icon name={project.isHome ? 'house' : 'folder'} className="row-pin" />
                        {unread ? <span className="unread-dot project-dot" role="img" aria-label={t('Unread')} /> : null}
                      </span>
                      {project.title}
                    </span>
                    {/* Hermes' number counts Private guests' chats too, so there's none while the host has any. */}
                    {guestChats.hidden.size ? null : <span className="meta row-time">{project.count}</span>}
                  </span>
                  {project.profileTitle ? <span className="meta project-row-profile">{project.profileTitle}</span> : null}
                  {running ? <span className="running">{t('Running')}</span> : null}
                  {project.path ? <span className="meta project-path">{project.path}</span> : null}
                </SortableButton>
              )
            })}
          </SortableList>
        ) : null}
      </div>
      {/* A menu whose lines went away while it was open (a reload took the projects it moved among) isn't drawn empty. */}
      {menuItems.length ? <HeaderMenu menu={projectMenu} items={menuItems} /> : null}
      <HeaderMenu
        menu={sortMenu}
        items={PROJECT_SORTS.map(sort => ({
          key: sort,
          label: sort === projectOrder.order.sort ? `✓ ${sortTitle(sort)}` : sortTitle(sort),
          onClick: () => projectOrder.change({ ...projectOrder.order, sort })
        }))}
      />
    </section>
  )
}

function ProjectPage({
  project,
  connected,
  selectedId,
  withProfile,
  pinsProfile = null,
  isUnread,
  runningIds,
  guestChats = NO_GUEST_CHATS,
  menuFor,
  reloadKey,
  onSelect,
  onNewChat,
  onBack,
  onChanged,
  onHide
}: {
  project: Project
  connected: boolean
  selectedId: string | null
  withProfile: (p: Record<string, unknown>) => Record<string, unknown>
  /** The profile the page reads in, for its pinboard's host checks (the board is the folder's, every profile's). */
  pinsProfile?: string | null
  isUnread?: (chat: ProjectChat) => boolean
  runningIds?: Set<string>
  /** Private guests' chats stay out of a project too, and a Shared one says which guest started it. */
  guestChats?: GuestChats
  menuFor?: (chat: ProjectChat, projectId: string) => HeaderMenuItem[]
  reloadKey: number
  onSelect: (chat: ProjectChat) => void
  onNewChat: () => void
  onBack: () => void
  onChanged: (project: Project | null) => void
  onHide?: () => void
}) {
  const [detail, setDetail] = useState<ProjectDetail | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [closed, setClosed] = useState<Set<string>>(new Set())
  const [renaming, setRenaming] = useState<string | null>(null)
  // A chat's right-click menu (issue 1172): the lines its row has in the chat list.
  const chatMenu = useHeaderMenu()
  const [menuChat, setMenuChat] = useState<ProjectChat | null>(null)
  useEffect(() => {
    if (!chatMenu.open) setMenuChat(null)
  }, [chatMenu.open])

  // A reload (a chat changed elsewhere) keeps the page drawn until the new read lands; another project starts blank.
  const shownFor = useRef('')
  useEffect(() => {
    if (!connected) return
    let live = true
    const key = `${project.id}\u0000${project.profile ?? ''}`
    if (shownFor.current !== key) setDetail(null)
    shownFor.current = key
    gateway
      .rpc('projects.project_sessions', withProfile({ project_id: project.id }))
      .then(response => {
        if (!live) return
        setDetail(parseProjectChats(response, project.profile ?? project.previews[0]?.profile))
        setError(null)
      })
      .catch(e => live && setError(reason(e)))
    return () => {
      live = false
    }
  }, [connected, project.id, project.previews, withProfile, reloadKey])

  async function rename(name: string) {
    setRenaming(null)
    const title = name.trim()
    if (!title || title === project.title) return
    try {
      await gateway.rpc('projects.update', withProfile({ id: project.id, name: title }))
      onChanged({ ...project, title })
    } catch (e) {
      void tell(t('Couldn’t rename the project: {reason}', { reason: reason(e) }))
    }
  }
  async function remove() {
    if (!(await ask(`${t('Delete project?')}\n\n${project.title}\n${t('Its folders, files and chats stay where they are.')}`, { confirm: t('Delete'), destructive: true }))) return
    try {
      await gateway.rpc('projects.delete', withProfile({ id: project.id }))
      onChanged(null)
    } catch (e) {
      void tell(t('Couldn’t delete the project: {reason}', { reason: reason(e) }))
    }
  }

  const toggle = (id: string) =>
    setClosed(current => {
      const next = new Set(current)
      if (!next.delete(id)) next.add(id)
      return next
    })
  const lanes = (detail?.lanes ?? []).map(lane => ({ ...lane, chats: lane.chats.filter(chat => !isGuestPrivate([chat.id, chat.lineageRoot], guestChats.hidden)) })).filter(lane => lane.chats.length)
  // A chat that names no profile is the page's own.
  const starterOf = (chat: ProjectChat) => guestStarterLine(withGuestStarter({ ...chat, profile: chat.profile ?? pinsProfile ?? undefined }, guestChats))
  const chatLine = (chat: ProjectChat) =>
    [starterOf(chat), chat.preview !== chat.title ? chat.preview : null].filter(Boolean).join(' · ')
  return (
    <section className="chatlist projects" aria-label={project.title}>
      <div className="chatlist-head">
        <button className="round" aria-label={t('Projects')} title={t('Projects')} onClick={onBack}>
          <Icon name="back" />
        </button>
        {renaming !== null ? (
          <input
            className="row-rename project-rename"
            aria-label={t('Rename')}
            autoFocus
            value={renaming}
            onChange={e => setRenaming(e.target.value)}
            onKeyDown={e => {
              if (e.key === 'Enter') void rename(renaming)
              else if (e.key === 'Escape') setRenaming(null)
            }}
            onBlur={() => void rename(renaming)}
          />
        ) : (
          <h1 className="project-title" title={project.path}>
            {project.title}
          </h1>
        )}
        <button
          className="round"
          aria-label={t('New chat in this project')}
          title={t('New chat in this project')}
          disabled={!project.path && !project.isHome}
          onClick={onNewChat}
        >
          <Icon name="plus" />
        </button>
        {onHide ? <HideListButton onHide={onHide} /> : null}
      </div>
      <div className="project-meta">
        {project.profileTitle ? <span className="meta project-profile">{project.profileTitle}</span> : null}
        {project.path ? <span className="meta project-path">{project.path}</span> : null}
        {!project.isAuto && !project.isHome ? (
          <span className="project-actions">
            <button className="link" onClick={() => setRenaming(project.title)}>
              {t('Rename')}
            </button>
            <button className="link danger" onClick={() => void remove()}>
              {t('Delete')}
            </button>
          </span>
        ) : null}
      </div>
      <div className="chatlist-scroll">
        {hasPinboard(project) ? <ProjectPins folder={project.path!} profile={pinsProfile} connected={connected} /> : null}
        {!detail && !error ? <div className="empty">{t('Loading chats…')}</div> : null}
        {error ? <div className="empty">{t('Couldn’t load your chats: {error}', { error })}</div> : null}
        {detail && !lanes.length ? <div className="empty">{t('This project does not have any conversations yet.')}</div> : null}
        {lanes.map(lane => {
          const shut = closed.has(lane.id)
          return (
            <div key={lane.id} role="group" aria-label={lane.title}>
              <button className="sect project-lane" aria-expanded={!shut} title={lane.path} onClick={() => toggle(lane.id)}>
                <Icon name={shut ? 'chevron' : 'chevronDown'} />
                <span>{lane.title}</span>
                <span className="meta">{lane.chats.length}</span>
              </button>
              {shut
                ? null
                : lane.chats.map(chat => (
                    <button
                      key={chat.id}
                      className="row"
                      aria-current={chat.id === selectedId ? 'true' : undefined}
                      aria-description={(runningIds?.has(chat.id) && starterOf(chat)) || undefined}
                      onClick={() => onSelect(chat)}
                      onContextMenu={
                        menuFor
                          ? e => {
                              e.preventDefault()
                              setMenuChat(chat)
                              chatMenu.setOpen({ x: e.clientX, y: e.clientY })
                            }
                          : undefined
                      }
                    >
                      <span className="row-top">
                        <span className="row-title">
                          {isUnread && isUnread(chat) ? <span className="unread-dot" role="img" aria-label={t('Unread')} /> : null}
                          {chat.title}
                        </span>
                        {chat.lastActive ? <span className="meta row-time">{timeLabel(chat.lastActive)}</span> : null}
                      </span>
                      {runningIds?.has(chat.id) ? (
                        <span className="running">{t('Running')}</span>
                      ) : chatLine(chat) ? (
                        <span className="meta">{chatLine(chat)}</span>
                      ) : null}
                    </button>
                  ))}
            </div>
          )
        })}
      </div>
      {menuFor ? <HeaderMenu menu={chatMenu} items={chatMenu.open && menuChat ? menuFor(menuChat, project.id) : []} /> : null}
    </section>
  )
}
