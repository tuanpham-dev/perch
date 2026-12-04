# Perch

**Your terminals, in a browser tab.** Perch turns the machine your code
actually runs on into a VS Code-style workspace you can open from any
browser - laptop, tablet, or phone.

Open a folder as a project and it gets its own terminal session. Run
`nvim`, `git`, a dev server, an AI agent. Close the laptop; the terminals
keep running in a daemon of their own, and come back with their history,
working directories and names after a server restart, a redeploy, a crash,
or a reboot.

![The PROJECTS and FILES panels, nvim with inline git blame, and SOURCE CONTROL in the right sidebar](docs/screenshots/overview.png)

<details>
<summary>More screenshots</summary>

| | |
|---|---|
| ![A dev server's colored log in a terminal tab, with its port in the PORTS panel below](docs/screenshots/tabs-and-logs.png) | ![git log and status beside nvim in a split editor](docs/screenshots/git-shell.png) |
| ![The installed extensions, and the Git extension's page](docs/screenshots/extensions.png) | ![Ctrl+P quick switcher for tabs, terminals, and projects](docs/screenshots/quick-switcher.png) |

![perch tui: projects and their terminals in a terminal, with the Ports box open](docs/screenshots/tui.png)

</details>

## Why you'd want it

- **Terminals that outlive the browser.** A bundled daemon owns every
  terminal, so restarts, dropped connections and sleeping laptops cost you
  nothing. Scrollback replays exactly as it was written.
- **A real workspace, not just a shell.** Tabbed and split terminals, a file
  tree with drag-and-drop upload, source control, project-wide search,
  image/PDF/Markdown/CSV viewers, and `Ctrl+P` to jump anywhere.
- **Good on a phone.** Touch selection, a key bar for the keys phones don't
  have, swipe gestures, and zero-lag local echo when you're typing to an
  agent over a slow link.
- **Your editor, your keys, your theme.** `nvim` by default, VS Code color
  and icon themes installed unchanged, and every shortcut rebindable.
- **Ports, reachable.** The server lists what's listening and opens it in a
  tab, proxies it, or forwards it to your machine with one command - and
  while that tunnel runs, links your server's programs open come up in
  your own browser.
- **Or no browser at all.** `perch tui` lists your projects and terminals in
  any terminal - over SSH, or against a remote server - and attaches to them
  full screen, with the same ports and tunnel at hand.
- **An app if you want one.** The desktop app for macOS, Windows and Linux
  runs its own server or opens remote ones, and keeps itself up to date.
- **AI agents as first-class citizens.** Claude Code and Codex are
  configured once and reused everywhere, with hooks written for you and
  push notifications when an agent needs an answer. Run Claude Code against
  `perch mcp` and ask it what your agents are doing, hand them work, or open
  a preview, from any terminal. With a relay you host, agents on your
  other machines are reachable the same way.
- **Extensible on purpose.** Nearly every surface above is itself a bundled
  extension, built on the same API your own extensions get.

See [docs/FEATURES.md](docs/FEATURES.md) for the full tour.

## Install

Prefer an app? The **desktop app** for macOS, Windows and Linux carries its
own Perch server, so it needs no Node or toolchain, and it opens remote Perch
servers too. Download it from the
[Releases page](https://github.com/tuanpham-dev/perch/releases) - see
[Desktop app](docs/INSTALL.md#desktop-app).

There is also an installable **Android app** that opens any Perch server in a
native shell and delivers notifications through Firebase Cloud Messaging —
see [Android app](docs/ANDROID.md).

To install Perch as a service on the machine your code runs on:

```bash
curl -fsSL https://raw.githubusercontent.com/tuanpham-dev/perch/main/install.sh | bash
```

On Windows, in PowerShell:

```powershell
irm https://raw.githubusercontent.com/tuanpham-dev/perch/main/install.ps1 | iex
```

This builds the app, installs a `perch` command, and starts a user service
that survives logout and comes back on boot. Perch is then at
<http://127.0.0.1:3001>. You need Node.js 24+ and a C/C++ toolchain; the
installer checks first and tells you what's missing.

It installs the latest release; `perch update` moves it to newer ones as they
come out (see [Versions and updates](docs/INSTALL.md#versions-and-updates)).
Manage it with `perch start` / `stop` / `status` / `logs` / `update`, and
run `perch doctor` if anything looks wrong. `perch tui` browses and attaches
to your projects' terminals without a browser (see [Terminal UI](docs/TUI.md)).

## Documentation

| | |
|---|---|
| [Features](docs/FEATURES.md) | What everything does, in detail |
| [Keyboard & mouse](docs/KEYBINDINGS.md) | Default shortcuts and terminal gestures |
| [Install](docs/INSTALL.md) | Requirements, the installer, the desktop app, and the `perch` CLI |
| [Android app](docs/ANDROID.md) | Building the APK, Firebase setup, and native notifications |
| [Deployment](docs/DEPLOYMENT.md) | Production, nginx, and authentication |
| [Relay](docs/RELAY.md) | Agents on different machines reaching each other through a relay you host |
| [Terminal UI](docs/TUI.md) | `perch tui`: projects and terminals without a browser |
| [Port forwarding](docs/PORT_FORWARDING.md) | The tunnel CLI and the built-in port proxy |
| [Extensions](docs/EXTENSIONS.md) | Installing, bundling, and writing extensions |
| [Extension API](docs/EXTENSION_API.md) | The complete API reference |
| [Architecture](docs/ARCHITECTURE.md) | Why the core stays small |
| [Development](docs/DEVELOPMENT.md) | Running from a clone, and the repo layout |

## License

MIT - see [LICENSE](LICENSE).
