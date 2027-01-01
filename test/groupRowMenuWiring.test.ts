import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * The group chat row menu's gates and the Group Settings request are set in App, where a mounted BotsHome test cannot
 * reach them (it passes the props in by hand). These source pins keep the wiring honest (desktop#1171).
 */
const app = () => readFileSync(join(__dirname, '../src/renderer/src/App.tsx'), 'utf8')
const groups = () => readFileSync(join(__dirname, '../src/renderer/src/state/groups.ts'), 'utf8')
const squash = (text: string) => text.replace(/\s+/g, ' ')

describe('the App-side wiring of the group chat row menu (desktop#1171)', () => {
  it('reads App (positive control)', () => {
    expect(app()).toContain('onMoveRoom: roomOrder.drop')
    expect(app()).toContain('const showRoom = useCallback(')
  })

  it('offers Delete Group Chat only while connected and when the host has groups.disband', () => {
    const source = squash(app())
    expect(source).toContain('roomDisband: connected && groupRooms.capabilities?.canDisband === true ?')
    expect(squash(groups())).toContain("canDisband: methods.has('groups.disband')")
  })

  it('deletes another dashboard’s group chat through that dashboard’s own connection', () => {
    expect(squash(app())).toContain('await disbandOn(keptGateway(host), room.roomId)')
  })

  it('offers Group Settings only while connected and when the host can edit room context', () => {
    expect(squash(app())).toContain('onRoomSettings: connected && groupRooms.capabilities?.context === true ?')
  })

  it('clears the Group Settings request when the section changes, and when another room shows', () => {
    const source = squash(app())
    expect(source).toContain("if (section !== 'room') setRoomSettingsFor(null)")
    expect(source).toContain('setRoomSettingsFor(current => (current === room.roomId ? current : null))')
    expect(source).toContain('openSettingsRequest={roomSettingsFor === openRoom.roomId}')
  })
})
