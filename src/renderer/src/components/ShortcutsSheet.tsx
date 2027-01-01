import { useEffect, useRef, useState } from 'react'
import { acceleratorLabel } from '@shared/accelerator'
import { t } from '@shared/i18n'
import type { HotkeyState } from '@shared/ipc'
import { comboLabel, pluginCommands } from '../plugins/commands'
import { $contributions } from '../plugins/contributions'
import { useValue } from '../plugins/sdk'
import { reservedCombos, shortcutGroups, type GoTo } from '../state/shortcuts'
import { inSelectMenu } from './Select'

/**
 * ⌘/ (Ctrl+/) and Settings > Keys & Quick Ask > Keyboard: every shortcut, grouped as the phone's sheet is. Esc, Done or ⌘/ again closes it.
 * The commands of Hermes Desktop plugins that are turned on come last, under Plugins: a click runs one, and its key is shown when it has one here.
 */
export function ShortcutsSheet({ sections, onClose }: { sections?: readonly GoTo[]; onClose: () => void }) {
  const done = useRef<HTMLButtonElement>(null)
  // Focus once on open: a rerender with a new close callback must not pull focus back.
  useEffect(() => {
    done.current?.focus()
  }, [])

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !inSelectMenu(event)) {
        event.preventDefault()
        event.stopPropagation()
        onClose()
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [onClose])
  const [hotkeys, setHotkeys] = useState<{ quickAsk: string | null; liveCall: string | null; liveCallHere: string | null; voiceControl: string | null }>({
    quickAsk: null,
    liveCall: null,
    liveCallHere: null,
    voiceControl: null
  })
  useEffect(() => {
    let live = true
    // The keys held now, not their glyphs: the sheet both lists them and keeps them from a plugin's shortcut.
    const held = ({ accelerator, registered }: HotkeyState) => (accelerator && registered ? accelerator : null)
    void Promise.all([window.conduit.hotkey('quickAsk'), window.conduit.hotkey('liveCall'), window.conduit.hotkey('liveCallHere'), window.conduit.hotkey('voiceControl')]).then(
      ([quickAsk, liveCall, liveCallHere, voiceControl]) =>
        live && setHotkeys({ quickAsk: held(quickAsk), liveCall: held(liveCall), liveCallHere: held(liveCallHere), voiceControl: held(voiceControl) })
    )
    return () => {
      live = false
    }
  }, [])
  const mac = window.conduit.platform === 'darwin'
  const label = (accelerator: string | null) => (accelerator ? acceleratorLabel(accelerator, window.conduit.platform) : null)
  const contributions = useValue($contributions)
  const commands = pluginCommands(contributions, reservedCombos(mac, [hotkeys.quickAsk, hotkeys.liveCall, hotkeys.liveCallHere, hotkeys.voiceControl]), mac)
  const groups = shortcutGroups(mac, sections, label(hotkeys.quickAsk), label(hotkeys.liveCall), label(hotkeys.liveCallHere), label(hotkeys.voiceControl))
  return (
    <div className="shortcuts-backdrop" onClick={onClose}>
      <div className="shortcuts-sheet" role="dialog" aria-modal="true" aria-label={t('Keyboard Shortcuts')} onClick={e => e.stopPropagation()}>
        <header>
          <h2>{t('Keyboard Shortcuts')}</h2>
          <span className="spacer" />
          <button ref={done} className="link" onClick={onClose}>
            {t('Done')}
          </button>
        </header>
        {groups.map((group, i) => (
          <section key={i}>
            {group.title ? <h3 className="meta">{group.title}</h3> : null}
            <ul>
              {group.rows.map(row => (
                <li key={row.title}>
                  <span>{row.title}</span>
                  <span className="spacer" />
                  {row.keys.map(key => (
                    <kbd key={key}>{key}</kbd>
                  ))}
                </li>
              ))}
            </ul>
          </section>
        ))}
        {commands.length ? (
          <section data-plugin-commands>
            <h3 className="meta">{t('Plugins')}</h3>
            <ul>
              {commands.map(command => (
                <li key={command.key}>
                  <button
                    className="shortcut-run"
                    onClick={() => {
                      onClose()
                      try {
                        command.run()
                      } catch (error) {
                        console.error(`[plugin ${command.pluginId}] a command threw`, error)
                      }
                    }}
                  >
                    {command.label}
                  </button>
                  <span className="spacer" />
                  {command.combo ? <kbd>{comboLabel(command.combo, mac)}</kbd> : null}
                </li>
              ))}
            </ul>
          </section>
        ) : null}
      </div>
    </div>
  )
}
