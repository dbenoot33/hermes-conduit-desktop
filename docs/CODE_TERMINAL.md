# Terminals in Code

Open a chat with a folder, then choose **Code** in the sidebar. Check the
host, profile and folder in the header. Choose **New Terminal** (+) to start
a shell on that Hermes host in the chat’s folder. If Claude Code is installed
there, type `claude` to start it.

- **Arrange shells.** Choose **Split right** or **Split below** to start
  another shell alongside the active one, up to four panes. Drag a divider
  to resize, or focus it and use the arrow keys. Double-click it to reset.
  **Zoom pane** fills the view. **Restore panes** brings the others back.
- **Organize tabs.** Each shell has a tab. Double-click a tab to rename it
  or drag it to reorder. The host shares names with other clients. **Reset
  name** restores the folder name. Tab order stays on this device for this
  dashboard, profile and folder. Split layouts last while this drawer stays
  mounted. Right-click a tab and choose **Move to its own tab**
  to take a pane out of a split without ending its shell.
- **Read earlier output.** Scroll with the trackpad or mouse over the
  terminal, or use the **Scroll up** and **Scroll down** buttons to move a
  page at a time. In a fullscreen terminal program the buttons send Page Up
  and Page Down to that program instead; the program owns its own history.
  In Claude Code, use `/tui default` if you prefer normal terminal scrollback.
- **Find output.** Choose **Search** in the active terminal. Enter moves to
  the next match and Shift+Enter to the previous one. Search ignores case
  and wraps through the text still in the terminal’s buffer. Choose **Move
  to Bottom** from the tab menu to return to live output.

To leave a shell running, switch away from Code. **Close Tab → End terminal**
stops the shell and its running processes on the host. If Hermes refuses, the
tab stays and Code says so — on the page that asked, or once on the next Code
page that shows that shell; while the host answers, a fresh Code view leaves
that shell out.

## Pick up a running shell on another device

Start the shell on the shared Hermes host (for example, the Mac Studio),
then leave it running. In **Code** on the other computer, choose **Resume
terminal** and pick the existing shell by name and folder. If no chat
folder is selected, Code shows the running terminals directly. The
devices must be connected to the same dashboard and profile. The list
comes from the host, not from another computer's tab layout.

Choose **Running terminals** or leave Code to detach without stopping the
shell. If a shell's socket drops, **Reconnect** opens the same shell again
from the last byte it drew, keeping its scrollback; when the dashboard
connection goes and returns, the view does this by itself. If the shell is
gone it says so; choose a different shell or return to folder Code to start
one on purpose. To take over from another device,
leave its terminal view before typing here. Device-local tab ordering
and unsent input do not follow the shell.

The resume terminal has folder Code's **Scroll up** and **Scroll down**,
**Search** and text-size controls (and the same ⌘F / ⌘+/⌘− shortcuts).
Tabs, splits, **Rename** and **End terminal** stay in folder Code: a
resumed view attaches one shell and never ends it.

## Keyboard controls

| Action | Mac | Windows and Linux |
| --- | --- | --- |
| New terminal | ⌘T | Ctrl+Shift+T |
| Rename | ⌘I | Ctrl+Shift+I |
| Split right | ⌘D | Ctrl+Shift+D |
| Split below | ⌘Shift+D | Ctrl+Shift+Alt+D |
| Zoom or restore pane | ⌘Shift+Return | Ctrl+Shift+Enter |
| Previous or next pane | ⌘[ or ⌘] | Ctrl+Shift+[ or Ctrl+Shift+] |
| Find | ⌘F | Ctrl+Shift+F |

Ctrl+Tab and Ctrl+Shift+Tab cycle through tabs. On a focused tab, use F2
to rename, Shift+Left or Shift+Right to reorder, and Delete or Backspace
to request a close. Esc dismisses an open edit, confirmation or search.
