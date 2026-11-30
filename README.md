# Better Notes

**Thinking isn't a list. Your notes don't have to be one either.**

Better Notes gives your ideas an open canvas. Drop them on cards, draw the connections, frame what belongs together,
and watch a messy thought turn into a plan you can see. Stuck? Ask Claude to find the gaps, challenge a decision or
turn a wall of text into a board. Not alone? Send a link and think on the same board, live.

**[Open in the browser](https://better-notes.pages.dev)** · **[Download the desktop app](https://github.com/IshanG7240/better-notes/releases/latest)**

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

## Download

| System | File |
| --- | --- |
| Windows | `Better-Notes-Setup.exe`, or `Better-Notes-portable.exe` (no install) |
| Windows with Smart App Control | `Better-Notes-windows.zip` ([set up](#windows-with-smart-app-control)) |
| Linux | `.AppImage` (any distro: `chmod +x`, then run) or `.deb` (Ubuntu/Debian) |
| macOS | `.dmg`: `arm64` for Apple Silicon, `x64` for Intel |

The apps aren't code-signed, so the first launch shows a warning:

- **Windows:** **More info** → **Run anyway**
- **macOS:** right-click the app → **Open** → **Open**
- **Linux:** if the AppImage closes with a sandbox error, run it with `--no-sandbox`

The Windows installer and the AppImage are set up to update themselves. For the others, download the new version.

### Windows with Smart App Control

Some Windows 11 PCs block unsigned apps outright ("An Application Control policy has blocked this file"), with no
**Run anyway**. There, the same desktop app runs on parts Windows already trusts: [Node.js](https://nodejs.org) 22.15 or
newer, with Microsoft Edge as its window. It has the same features, the Claude Code panel included, and keeps boards in
the same folder.

Unzip `Better-Notes-windows.zip` somewhere you'll keep it, then in that folder:

```powershell
powershell -ExecutionPolicy Bypass -File windows\install.ps1
```

It adds **Better Notes** to the desktop and Start menu. `-Uninstall` removes them. To update, unzip the new version over
the folder and run it again. (It also works in a clone of this repository.) If Windows blocks the terminal component,
everything else still works.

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
