## What's new in 0.3.1

- **Windows with Smart App Control:** one command updates the app: `windows\install.ps1 -Update`. (From 0.3.0, unzip this version over the folder once and run `install.ps1`.)

## What's new in 0.3.0

- **Windows with Smart App Control:** `Better-Notes-windows.zip` runs the whole desktop app, Claude Code panel included, where Windows blocks the installer. [Set up](https://github.com/IshanG7240/better-notes#windows-with-smart-app-control).
- **Claude Code terminals stay running on Windows** when you switch boards or close the panel, as on Linux (until the app is closed).
- **Tidier tool lines** in the Claude chat on Windows.

## What's new in 0.2.2

- **Duplicate a board:** point at it in the list and click the copy icon (or Ctrl+K → Duplicate this board).

## What's new in 0.2.1

- **Tidier account settings:** what you rarely need is under **More**.
- **The API key is asked for once**, not at every start.
- **No more old copies** of synced boards in Settings.

## What's new in 0.2.0

- **Work together:** sign in (sidebar), choose a username, and invite people with **Share**. Everyone sees edits and cursors live, on Linux, Windows, macOS and in the browser.
- **Spaces:** boards for a team, with people who can edit or only view.
- **Works offline too:** edits are kept on your device and merged when you're back online.
- **Simpler:** one list of boards, fewer hints, one name for each thing (connections, snapshots, frames).
- **Settings follow your account** (never the API key).
- **Updates by itself** from now on (Windows installer, Linux AppImage).
- **Synced to your devices** when you're signed in. Only you see them until you share one.

## What's new in 0.1.5

- **Shared pages open instantly:** a board with **bold**, *italic* or ~~struck~~ text no longer freezes the browser. Pages shared from older versions still have the problem, so share them again.
- **Easier to move around a shared page:** two-finger scroll on a touchpad pans, like in the app (pinch or a mouse wheel zooms), and dragging on a frame moves the board instead of selecting its title.

## What's new in 0.1.4

- **Drag cards into frames:** the frame under your mouse pointer lights up as a drop zone; let go and the card lands inside, the frame grows and nearby cards step aside. Let go outside a frame to take a card out.
- **More room in frames:** wider padding around the edges and bigger gaps between cards.
- **Assistant cards stay where they belong:** new cards go next to the card they came from, inside its frame, never on top of other cards.
- **Frames are easy to select:** click the title or the empty inside; double-click the title to rename. A selection box started outside a frame selects the frame too.

## What's new in 0.1.3

- **Getting started board:** opens on first launch and walks you through everything by doing it (also in the sidebar).
- **Guide:** press **?** or **F1**, or click **?** in the toolbar: basics, notes, links and frames, layout tools, the AI assistant, all shortcuts.
- **Works without an API key:** the settings window can be skipped; everything except the AI works.
- **Undo:** 200 steps, kept per board while the app is open; a layout tool or an assistant answer is one step.
- Light theme by default; empty boards show what to do next.

## What's new in 0.1.2

- **Frames fit their cards** after every layout tool (Space out, Line up, Pack), also frames that hold a pinned card.
- **Assistant follows instructions better:**
  - it can put the cards it just made into a frame in the same turn;
  - Arrange listens to what you type ("only these cards", "put them in the X frame") and leaves everything else where it is;
  - follow-ups like "those cards" remember your full earlier request.

## Download

| System | File |
| --- | --- |
| **Windows** (installer) | `Better-Notes-Setup.exe` |
| **Windows** (no install, run from anywhere) | `Better-Notes-portable.exe` |
| **Windows** that blocks unsigned apps | `Better-Notes-windows.zip` ([set up](https://github.com/IshanG7240/better-notes#windows-with-smart-app-control)) |
| **Linux** | `.AppImage` (any distro) or `.deb` (Ubuntu/Debian) |
| **macOS** | `.dmg` (`arm64` = Apple Silicon, `x64` = Intel) |

The builds are not code-signed, so Windows and macOS will warn the first time:

- **Windows:** "Windows protected your PC" → **More info** → **Run anyway**.
- **macOS:** right-click the app → **Open** → **Open** (or System Settings → Privacy & Security → Open Anyway).

Signed out, boards stay on your computer. Signed in, they also sync to your account, except ones you make "only on this computer" (Ctrl+K). AI features need your own Anthropic API key (⚙ Settings in the app).
See the [README](https://github.com/IshanG7240/better-notes#readme) for details.
