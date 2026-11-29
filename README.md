# Better Notes

An AI-native freeform thinking canvas. Put ideas on cards, connect them, put them in frames, and let Claude help
you expand, restructure and tidy your thinking. Boards are files on your own computer: no account needed. Sign
in only if you want to: then boards sync to your devices and can be edited by several people at once, on Linux, Windows, macOS and
in the browser. See [Working together](#working-together), and [docs/web-setup.md](docs/web-setup.md) to host it.

## Download

Grab the latest build from the **[Releases page](https://github.com/IshanG7240/better-notes/releases/latest)**:

| System | File |
| --- | --- |
| Windows | `Better-Notes-Setup.exe` (installer) or `Better-Notes-portable.exe` (no install) |
| Linux | `.AppImage` (any distro: `chmod +x` it, then run) or `.deb` (Ubuntu/Debian) |
| macOS | `.dmg` (`arm64` for Apple Silicon, `x64` for Intel) |

The builds are not code-signed, so the first launch shows a warning:

- **Windows:** "Windows protected your PC" → **More info** → **Run anyway**.
- **macOS:** right-click the app → **Open** → **Open**.
- **Linux AppImage:** if it exits straight away with a sandbox error, run it with `--no-sandbox`.

## What works

| Feature | Needs |
| --- | --- |
| Boards, cards, connections, frames, search, outline view, undo, autosave, version history, snapshots (web page export) | nothing |
| Assistant: expand ideas (Ctrl+J), brain-dump paste → cards, auto-arrange, condense | an [Anthropic API key](https://console.anthropic.com/settings/keys), entered in ⚙ Settings |
| Claude Code panel: chat about your board | [Claude Code](https://claude.com/claude-code) installed and logged in (`claude` works in a terminal) |
| Claude Code panel: terminal (full session) | Claude Code. On Linux/macOS sessions survive board switches if `tmux` is installed; on Windows a session lasts while the panel is open |

The API key is stored encrypted with your OS keychain (DPAPI on Windows, Keychain on macOS, libsecret on Linux)
and is only ever sent to Anthropic. Assistant usage is billed to your own key; the app shows the running cost.

## Your data

Everything lives in one local folder. Back it up (or copy it to another computer) to keep your boards:

| System | Folder |
| --- | --- |
| Windows | `%APPDATA%\better-notes` |
| Linux | `~/.config/better-notes` |
| macOS | `~/Library/Application Support/better-notes` |

Inside: `boards/*.json` (one file per board, with older versions in `boards/.history`), `settings.json`, `chats/`.

## Keys

New here? Open the **Getting started** board (it opens on first launch) or press **?** / **F1** in the app for the full guide.


Double-click canvas = new card · Alt+double-click or F = new frame · Tab = child card · Ctrl+J = assistant · Ctrl+K = command palette ·
Enter / Esc = accept / reject assistant suggestions · Del = delete · Ctrl +/−/0 = zoom the UI ·
1–5 = set the type of selected cards (idea, question, risk, task, note) · in a card's notes: Tab / Shift+Tab = nest / un-nest points.

Layout tools, gentlest first:

- **Space out** (Ctrl+E): evens out the gaps between neighbouring cards and frames (too close: pushed apart, too far: pulled together), keeping their order and shape; frames fit snugly around their cards.
- **Line up** (Ctrl+L): Space out, plus connections read forwards (a connected card sitting before the card it comes from moves just after it); nothing is redrawn as a tree.
- **Pack** (Ctrl+Shift+L): rearranges everything in reading order (top to bottom, left to right) in neat columns; works on the selection, or the whole board.

Pinned cards never move.

## Working together

Needs a hosted setup (the installers include it once its addresses are configured; see [docs/web-setup.md](docs/web-setup.md)).

- **Sign in** from the sidebar and choose a username. Your boards then sync to all your devices; only you see them until you share one. (Ctrl+K → *New board only on this computer* makes one that never syncs.)
- **Share** invites people by `@username` (they accept in their app) or with an invite link, to edit or only to view. **Spaces** hold boards for a team: everyone in a space can open all of its boards.
- You see each other's cursors, selections and edits live; click someone's picture to follow their view. Two people can type in the same note.
- Undo takes back only your own changes. Assistant suggestions stay private until you accept them; everyone uses their own API key.
- Offline, edits stay on your device and are merged when you're back.
- Text size, font and default card width belong to a synced board, so it looks the same to everyone.

## Build from source

Needs Node.js 22+.

    npm install
    npm run dev      # hot-reload development
    npm start        # build the UI and run
    npm run dist     # build installers for the current OS into release/

Releases: push a tag like `v0.2.0` and GitHub Actions builds Windows, Linux and macOS installers and publishes them.

## Web version

The same app in a browser: `npm run web` runs it locally with boards kept in the browser. Hosted, boards live in each
user's account (the same one as in the desktop app) and AI calls go from the browser straight to Anthropic with the user's own key. The Claude Code
panel is desktop-only. Setup (all free tiers): [docs/web-setup.md](docs/web-setup.md).

## License

MIT
