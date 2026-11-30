# Better Notes

**Thinking isn't a list. Your notes don't have to be one either.**

Better Notes gives your ideas an open canvas. Drop them on cards, draw the connections, frame what belongs together,
and watch a messy thought turn into a plan you can see. Stuck? Ask Claude to find the gaps, challenge a decision or
turn a wall of text into a board. Not alone? Send a link and think on the same board, live.

**[Open in the browser](https://better-notes.pages.dev)** · **[Install the desktop app](#get-it)**

## What you can do

- **Untangle a messy idea.** Paste your raw notes and get cards, frames and connections.
- **Plan a project or a system.** See the parts, how they depend on each other, and what's still undecided.
- **Learn something hard.** Map it out and keep the whole picture in view.
- **Think with others.** Invite people by username or link, and see edits and cursors as they happen.
- **Keep it tidy.** One key evens out the gaps, lines things up or packs the board.
- **Turn it into words.** Make a document, a summary or an outline from any board.
- **Carry on anywhere.** Sign in and your boards follow you between desktop and browser, and edits made offline merge later.

The canvas needs nothing but the app. The assistant uses your own
[Anthropic API key](https://console.anthropic.com/settings/keys), and every change it makes can wait for your OK.
On the desktop you can also chat about a board with [Claude Code](https://claude.com/claude-code).

## Get it

| Where | How |
| --- | --- |
| **Any browser, iPad, phone** | Open **[better-notes.pages.dev](https://better-notes.pages.dev)**. Nothing to install. |
| **Windows** | [Steps](#windows) |
| **Mac** | [Steps](#mac) |
| **Linux** | [Steps](#linux) |

The browser version has everything except the Claude Code panel. On an iPad or phone, add it to your Home Screen
(Safari: Share → **Add to Home Screen**) to open it like an app.

### Windows

1. Download **Better-Notes-Setup.exe** from the [latest release](https://github.com/IshanG7240/better-notes/releases/latest) and run it.
2. Windows warns that the app isn't signed: click **More info** → **Run anyway**.

It updates itself. Prefer no install? Use `Better-Notes-portable.exe` instead.

**Blocked, with no Run anyway?** ("An Application Control policy has blocked this file": that's Smart App Control.)
Use this version instead; it's the same app, with the Claude Code panel:

1. Install Node.js: open **Terminal** and run `winget install OpenJS.NodeJS.LTS` (or get it from [nodejs.org](https://nodejs.org)).
2. Download **Better-Notes-windows.zip** from the [latest release](https://github.com/IshanG7240/better-notes/releases/latest)
   and unzip it somewhere you'll keep it, for example `C:\Users\you\Apps\better-notes`.
3. Open **Terminal** in that folder (right-click inside it → **Open in Terminal**) and run:

   ```powershell
   powershell -ExecutionPolicy Bypass -File windows\install.ps1
   ```

**Better Notes** is now on your desktop and in the Start menu. It opens in an Edge window.

| To | Run in that folder |
| --- | --- |
| Update | `powershell -ExecutionPolicy Bypass -File windows\install.ps1 -Update` |
| Uninstall | `powershell -ExecutionPolicy Bypass -File windows\install.ps1 -Uninstall` (your boards stay) |

### Mac

1. Download the `.dmg` from the [latest release](https://github.com/IshanG7240/better-notes/releases/latest):
   `arm64` for Apple Silicon (M1 and newer), `x64` for Intel.
2. Open it and drag Better Notes to **Applications**.
3. The first time: right-click the app → **Open** → **Open** (it isn't signed).

To update, download the new version.

### Linux

- **Any distro:** download the `.AppImage`, make it executable (`chmod +x Better-Notes-*.AppImage`) and run it. It
  updates itself. If it closes with a sandbox error, run it with `--no-sandbox`.
- **Ubuntu, Debian:** download the `.deb` and install it (`sudo apt install ./Better-Notes-*.deb`).

## First steps

1. **Sign in** (bottom of the sidebar) to sync your boards between devices and work with others. Optional.
2. **Add your Anthropic API key** for the assistant: **Settings → Assistant**. Get one at
   [console.anthropic.com](https://console.anthropic.com/settings/keys). Optional.
3. **Claude Code panel** (desktop): install [Claude Code](https://claude.com/claude-code), then click **Claude Code**
   at the top right.

Press **?** for the full guide.

## Your data

- **Signed out:** boards stay on your computer, or in your browser on a website you host without accounts.
- **Signed in:** boards and settings sync to your devices. Only you can open a board until you share it or put it in a shared space.
- **Assistant:** what it needs from your board goes straight to Anthropic. Your API key stays on your device and is sent only to Anthropic.

The desktop app keeps its files here:

| System | Folder |
| --- | --- |
| Windows | `%APPDATA%\better-notes` |
| Linux | `~/.config/better-notes` |
| macOS | `~/Library/Application Support/better-notes` |

## Shortcuts

| Keys | |
| --- | --- |
| Double-click | New card |
| Alt+double-click, or F | New frame |
| Tab | Child card |
| 1–5 | Type of the selected cards |
| Ctrl+E / Ctrl+L / Ctrl+Shift+L | Space out / Line up / Pack |
| Ctrl+J | Assistant |
| Ctrl+K | All commands |
| ? or F1 | Full guide |

## Build from source

Needs Node.js 22 or newer.

```sh
npm install
npm run dev     # desktop app with hot reload
npm run web     # browser version
npm start       # build and run the desktop app
npm test        # tests
npm run dist    # installers for this system, in release/
```

Pushing a tag like `v0.2.2` builds and publishes installers for all three systems.
To host your own website and sync server, see [docs/web-setup.md](docs/web-setup.md).

## License

[MIT](LICENSE)
