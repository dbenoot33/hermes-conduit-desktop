# Terminals in Code

Choose **Code** in the sidebar. With a chat folder open, check the host,
profile and folder in the header, then choose **+ New Session** to start a
shell. Without a chat folder, **Sessions** shows running shells across
the selected profile. Choose **+ New Session**, enter an absolute folder
on that Hermes host or select a recent folder, then **Use This Folder**.
This opens the folder’s tabs. Choose **+ New Session** there to start a
shell. If Claude Code is installed there, type `claude` to start it.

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

## Return to a shell

In Code, **Close Tab** removes the tab and leaves the host shell running.
Choose **Resume last terminal** to reconnect to the most recently used or
closed shell. **Sessions** lets you search terminal names, pin a favorite,
or reopen another shell. **Hide terminal** puts it in Hidden and skips it
during quick resume. Choose **Restore terminal** to bring it back.
**Forget shortcut** removes the pin and recent entry while keeping the
shell and its tab visibility unchanged. These preferences stay on this
device, separately for each dashboard, profile, folder and the user name
you signed in with. Hermes doesn't name the account of some browser
sign-ins, and those share one set per dashboard on this computer.

To stop a host process, right-click its tab and confirm **End terminal**.
In Workbench the existing close control still ends the shell. Reconnecting
checks the current host list. If the host has lost the shell, start a new
terminal yourself. Saved shortcuts cannot restore a terminated process.

Code checks the host list on opening a folder and selects the last used
surviving shell unless you closed or hid it. Missing pinned and recent
IDs stay under **Sessions → Not connected** until you forget them or
they age out. **Refresh** checks for returning shells. This device stores
up to 64 entries per list in 30 folders, without saving terminal output.

## Working across restarts

A Hermes update or restart can end an ordinary shell. Before starting a
long task, open **Sessions** and enter a name such as `project-1` beside
`tmux new-session -A -s`. Choose **Insert**, review the command at a clean
shell prompt and press Return. Run your task inside tmux. After a restart,
open a shell on the same host and check `tmux ls`. In **Sessions → Attach to an
existing tmux session**, enter the exact name. Check the command, then
choose **Insert** at an empty shell prompt and press Return yourself.
`tmux -N attach-session -t '=project-1'` requires a running tmux server
with support for -N and exact targets. It won't create a session or match
a longer name by prefix. The separate new-session command can create one.

This shortcut inserts text. It cannot verify the session behind a name
or detect name reuse. tmux sessions belong to the host's tmux server and
can be in a different directory from the selected shell. Use simple ASCII
names starting with a letter, digit or underscore, up to 64 characters,
with hyphens allowed after the first character. Avoid terminal device
and client names. A host reboot or a stopped tmux server can lose work.
`claude --resume` opens saved Claude conversations independently of tmux.

## Command shortcuts

Open **Sessions** and type part of a name or command. Enter opens the first
matching available session or copies the first matching command. Choose
**Copy** for the clipboard or **Insert** to paste into the live pane you
had selected when opening Sessions. Check the prompt and any existing
input first. Insert sends no Return key. Reopen Sessions if the connection
changes.

The built-ins include `claude --resume`, `claude --continue`, `tmux ls`,
`tmux attach` and `tmux attach -t ` with a trailing space for a name.
These commands require the respective tools on your host.

Use **Add** to save up to 32 single-line commands per workspace, and
**Edit** or **Delete** to maintain them. The labels and commands are
stored in plain text on this device. Never include credentials or secrets.

When Hermes refuses **End terminal**, the tab stays and Code says so — on the page that asked, or once on the next Code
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
| Sessions | ⌘Shift+O | Ctrl+Shift+O |
| Resume last terminal | ⌘Shift+T | Ctrl+Alt+T |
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
