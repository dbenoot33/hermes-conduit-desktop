import { describe, expect, it } from 'vitest'
import {
  arrangedProjects,
  canMoveProject,
  cleanProjectOrder,
  droppingProject,
  movingProject,
  projectKey,
  projectOrderValue,
  type ProjectOrder
} from '../src/renderer/src/state/projectOrder'
import type { Project } from '../src/renderer/src/state/projects'

const project = (id: string, title: string, extra: Partial<Project> = {}): Project => ({ id, title, isHome: false, isAuto: false, count: 0, previews: [], ...extra })
const home = project('__no_project__', 'Home', { isHome: true })
const alpha = project('p_a', 'alpha', { path: '/srv/alpha', lastActive: 100 })
const beta = project('p_b', 'Beta', { path: '/srv/beta/', lastActive: 300 })
const gamma = project('p_c', 'gamma', { lastActive: 200 })
const idle = project('p_d', 'Delta')
const ids = (list: Project[]) => list.map(p => p.id)

describe('Projects order (the phone’s ProjectOrder)', () => {
  it('starts Recent: Home, then the newest activity, then the ones with none by name', () => {
    expect(ids(arrangedProjects([alpha, idle, gamma, home, beta], { sort: 'recent', order: [] }))).toEqual(['__no_project__', 'p_b', 'p_c', 'p_a', 'p_d'])
  })

  it('reads a preview’s time when Hermes sends none for the project', () => {
    const echo = project('p_e', 'Echo', { previews: [{ id: 's', title: 'Chat', lastActive: 500 }] })
    expect(ids(arrangedProjects([alpha, echo], { sort: 'recent', order: [] }))).toEqual(['p_e', 'p_a'])
  })

  it('leaves a Private guest’s newer chat out of Recent', () => {
    const echo = project('p_e', 'Echo', { lastActive: 900, previews: [{ id: 'mei', title: 'Chat', lastActive: 900 }, { id: 'own', title: 'Chat', lastActive: 150 }] })
    const only = project('p_f', 'Foxtrot', { lastActive: 800, previews: [{ id: 'mei-2', title: 'Chat', lastActive: 800 }] })
    const recent: ProjectOrder = { sort: 'recent', order: [] }
    expect(ids(arrangedProjects([alpha, beta, echo, only], recent))).toEqual(['p_e', 'p_f', 'p_b', 'p_a'])
    expect(ids(arrangedProjects([alpha, beta, echo, only], recent, new Set(['mei', 'mei-2'])))).toEqual(['p_b', 'p_e', 'p_a', 'p_f'])
  })

  it('keeps one folder’s rows together under All, at its newest row’s place', () => {
    const work = project('p_w', 'Work', { path: '/srv/work', lastActive: 500, profile: 'default' })
    const workAtlas = project('p_x', 'Work', { path: '/srv/work', lastActive: 50, profile: 'atlas' })
    expect(ids(arrangedProjects([work, alpha, workAtlas, beta], { sort: 'recent', order: [] }))).toEqual(['p_w', 'p_x', 'p_b', 'p_a'])
  })

  it('sorts Name in any case, Home still first', () => {
    expect(ids(arrangedProjects([gamma, beta, home, idle, alpha], { sort: 'name', order: [] }))).toEqual(['__no_project__', 'p_a', 'p_b', 'p_d', 'p_c'])
  })

  it('picks Custom from the order on screen on a first move, so nothing else moves', () => {
    const order: ProjectOrder = { sort: 'name', order: [] }
    const shown = arrangedProjects([home, alpha, beta, gamma, idle], order)
    const moved = movingProject(order, gamma, -1, shown)
    expect(moved).toEqual({ sort: 'custom', order: ['/srv/alpha', '/srv/beta', 'p_c', 'p_d'] })
    expect(ids(arrangedProjects(shown, moved))).toEqual(['__no_project__', 'p_a', 'p_b', 'p_c', 'p_d'])
  })

  it('never moves Home, and leaves a project at either end in place', () => {
    const order: ProjectOrder = { sort: 'custom', order: ['/srv/alpha', '/srv/beta'] }
    const shown = arrangedProjects([home, alpha, beta], order)
    expect(canMoveProject(home, 1, shown)).toBe(false)
    expect(canMoveProject(alpha, -1, shown)).toBe(false)
    expect(canMoveProject(alpha, 1, shown)).toBe(true)
    expect(movingProject(order, beta, 1, shown)).toBe(order)
  })

  it('drops a dragged project in the place of the one it lands on', () => {
    const order: ProjectOrder = { sort: 'custom', order: ['/srv/alpha', '/srv/beta', 'p_c'] }
    const shown = arrangedProjects([home, alpha, beta, gamma], order)
    expect(ids(arrangedProjects(shown, droppingProject(order, 'p_c', '/srv/alpha', shown)))).toEqual(['__no_project__', 'p_c', 'p_a', 'p_b'])
    expect(ids(arrangedProjects(shown, droppingProject(order, '/srv/alpha', '/srv/beta', shown)))).toEqual(['__no_project__', 'p_b', 'p_a', 'p_c'])
  })

  it('puts a project Custom doesn’t name yet first, newest first', () => {
    const order: ProjectOrder = { sort: 'custom', order: ['/srv/alpha', '/srv/beta'] }
    expect(ids(arrangedProjects([alpha, beta, idle, gamma, home], order))).toEqual(['__no_project__', 'p_c', 'p_d', 'p_a', 'p_b'])
  })

  it('keys a project by its folder without a trailing slash, else its id', () => {
    expect(projectKey(beta)).toBe('/srv/beta')
    expect(projectKey(gamma)).toBe('p_c')
  })

  it('reads and writes the synced value as the phone does', () => {
    expect(projectOrderValue({ sort: 'recent', order: [] })).toBeNull()
    expect(cleanProjectOrder({ sort: 'newest', order: ['p_c', 3, '', 'p_c'] })).toEqual({ sort: 'recent', order: ['p_c'] })
    expect(cleanProjectOrder(projectOrderValue({ sort: 'custom', order: ['/srv/alpha'] }))).toEqual({ sort: 'custom', order: ['/srv/alpha'] })
  })
})
