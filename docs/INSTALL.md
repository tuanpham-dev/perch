# Installing Perch

The managed install, and everything the `perch` command can do once it is on
your `PATH`. To run straight from a clone instead, see
[Development](DEVELOPMENT.md).

## Requirements

- Node.js 24+
- A C/C++ toolchain (`node-pty` compiles a native addon on install)

## Install

```bash
curl -fsSL https://raw.githubusercontent.com/tuanpham-dev/perch/main/install.sh | bash
```

Clones the repo to `~/.local/share/perch`, builds it, and symlinks a `perch` command into `~/.local/bin`. It also installs and starts a user service, so it survives logout and starts on boot: a systemd user unit (`~/.config/systemd/user/perch.service`, with linger enabled) on Linux, carrying the `PATH` of the shell that ran the installer so a Node installed under your home (nvm, a tarball) is found, a launchd agent (`~/Library/LaunchAgents/dev.perch.plist`) on macOS. No `sudo`, nothing written outside `$HOME`. Re-running the same command later updates an existing install instead of failing.

The installer checks for Node 24+, `git`, and a C/C++ toolchain up front and exits with distro-specific hints if anything's missing, rather than trying to install them itself.

### Windows

```powershell
irm https://raw.githubusercontent.com/tuanpham-dev/perch/main/install.ps1 | iex
```

Clones to `%LOCALAPPDATA%\perch\app`, builds it, adds its `bin` folder to your user `PATH`, and adds a Task Scheduler task that starts Perch when you sign in (hidden, logging to `%LOCALAPPDATA%\perch\perch.log`). Needs Node 24+ and Git for Windows; no administrator rights. Terminals run PowerShell 7 (`pwsh`) when it's installed, else Windows PowerShell; pick another shell in Settings → Terminal Backend. Command history and prompt jumps work in those terminals out of the box (the shell integration is loaded automatically). Search works without ripgrep, but installing it (`winget install BurntSushi.ripgrep.MSVC`) makes it faster and adds full glob support.

To run the Linux server inside WSL instead, use `install.sh` in your distro; Windows reaches it at `http://localhost:3001` and the desktop app lists it as Installed. WSL2 stops the distro a few seconds after its last `wsl.exe` session ends, taking the service with it, so keep a session open (for example `wsl.exe -e sleep infinity` in the background) or set `vmIdleTimeout` in `.wslconfig`.

### Versions and updates

Perch has one version number for the server, the web app and the desktop app (`0.2.0`, or `0.3.0-rc.1` for a pre-release). The installers install the latest **Stable** release, not whatever is on `main`. To pick something else, set a variable before running the same command:

```bash
curl -fsSL https://raw.githubusercontent.com/tuanpham-dev/perch/main/install.sh | PERCH_CHANNEL=beta bash   # newest release, pre-releases included
curl -fsSL https://raw.githubusercontent.com/tuanpham-dev/perch/main/install.sh | PERCH_REF=main bash       # the main branch
```

On Windows, set `$env:PERCH_CHANNEL = 'beta'` or `$env:PERCH_REF = 'main'` first. If the repository has no release yet, the installer falls back to `main` and says so.

`perch update` moves an install to the latest release on its channel, then reinstalls, rebuilds and restarts it (your terminals keep running). It says what it does: `updating 0.1.0 -> 0.2.0`, or `already on 0.2.0, the latest stable release`. The channel is the one picked in **Settings → About**, Stable unless you change it.

- `perch update --main` follows `main` instead, and later plain `perch update`s keep following it, until `perch update --release` switches back to releases.
- `--beta` or `--stable` overrides the channel for one update.
- It never moves an install backwards. An install that's ahead of the latest release (on `main`, or on a pre-release after switching back to Stable) stays where it is until a newer release arrives, and says how to switch with `--main` / `--release`.

To see what you're running, use `perch --version` (also `perch version`, `perch status` and `perch doctor`), **Manage → About Perch**, or **Settings → About**. The server checks GitHub for a newer release every 6 hours. When there is one, the page shows a notice with the update command, which you can dismiss until a still newer version appears. Turn the check off with **Automatically check for updates** in Settings → About; **Check for updates** there still checks once. Beta channel includes pre-releases in the check.

Every server also answers `GET /version.json` without signing in, with only its version, commit and the oldest desktop app it supports:

```json
{ "version": "0.2.0", "commit": "3e0ad42", "minDesktopVersion": "0.1.0" }
```

## Desktop app

Perch also comes as a desktop app for macOS, Windows and Linux. It opens any Perch server in its own window, and it carries a Perch server of its own, so it works with no Node, toolchain or `install.sh` on the machine.

Download it from the [Releases page](https://github.com/tuanpham-dev/perch/releases); every release (`v0.2.0` and so on) carries the app for each platform:

| Platform | File |
|---|---|
| macOS (Apple silicon only) | `.dmg` |
| Windows | `-setup.exe` |
| Linux (x64, arm64) | `.AppImage`, `.deb` (Debian, Ubuntu) or `.rpm` (Fedora) |

The builds aren't signed yet, so each OS warns the first time:

- **macOS** says the app "can't be opened" or is "damaged". Right-click Perch in Applications and choose **Open**, or run `xattr -dr com.apple.quarantine /Applications/Perch.app` once.
- **Windows** SmartScreen shows "Windows protected your PC". Choose **More info**, then **Run anyway**.
- **Linux**: make the AppImage executable (`chmod +x Perch_*.AppImage`) and run it, or install the package: `sudo apt install ./Perch_*.deb` on Debian and Ubuntu, `sudo dnf install ./Perch-*.rpm` on Fedora.

### Servers

The app opens on a list of servers. Each one opens in its own window, which remembers its size and position:

- **Local** - the server bundled with the app, on `127.0.0.1:3101` (or the next free port). It starts the first time you open it and keeps running after you quit the app, so its terminals survive just as they do for an installed Perch. Its settings, extensions and terminals are kept apart from any installed Perch, under the app's data folder (`~/.local/share/dev.perch.desktop/perch` on Linux, `~/Library/Application Support/dev.perch.desktop/perch` on macOS, `%APPDATA%\dev.perch.desktop\perch` on Windows).
- **Installed** - a Perch already running on this machine (from `install.sh` or `install.ps1`), listed while it answers.
- **Remote servers** you add with **+ Add server**: a name and an address, such as `https://perch.example.com`. A server with `AUTH_TOKEN` shows its sign-in page once; the window keeps the sign-in after that. Editing a server's address closes its window; the next Open uses the new address.

Inside a server window, Perch looks as it does in a browser, with its own title bar in place of the OS one (Settings → UI → Use custom title bar turns that off). On macOS the title bar keeps the usual traffic lights, and Cmd+W closes the current tab rather than the window. On Windows the minimize, maximize and close buttons sit at the right; on Linux they follow your desktop's button layout setting (GNOME Tweaks, KDE's window decorations and the like), and move when you change it. Links to other sites open in your browser. The Local window can also do a few things a browser can't: **Reveal in Finder / File Explorer / Files** and **Open with Default App** in the FILES menu, and the OS folder picker for Open Folder. Remote servers never get those.

### App updates

The app checks for a newer version of itself at launch and every 6 hours. It has its own switches for this, apart from any server's Settings: **Updates** at the bottom of the launcher, and **Updates** in the tray menu, hold **Automatically check for updates**, the **Stable** / **Beta** channel and **Check for updates now**. The launcher's footer shows the app's version.

- **macOS, Windows and the AppImage** download a new version in the background. The launcher and the tray then show "Perch X.Y.Z is ready - Restart to update". Restarting installs it and reopens the server windows you had open. The Local server restarts on the new version too, and its terminals keep running. On Windows the installer runs briefly before the app comes back.
- **The `.deb` and `.rpm`** belong to your package manager, so the app doesn't replace itself. It shows "Perch X.Y.Z is available" with a **Download** button that opens the release page. Install the new package the same way as the first one.

Updates are signed. The app installs only an update signed with the project's update key; anything else is refused, and the launcher says why. Builds from before automatic updates (the first `0.1.0` downloads) need one manual install of a newer release.

Each server row in the launcher shows that server's version while it answers. The app supports servers from a minimum version up, and a server can require a minimum app version. When the two don't fit, the row says so with a ⚠, and the server's window still opens, with a banner naming both versions and the fix: `perch update` on the server, or an app update. A server from before versions (no `/version.json`) counts as too old. The Local server always matches the app.

### Tray and notifications

Closing a window leaves Perch in the tray (the menu bar on macOS), where you can open any server, start or stop the local server, and quit. Alerts, such as an agent waiting for input or a long command finishing, arrive as OS notifications from every server whose **Notify** is on, even with its window closed. Local and Installed have it on by default; turn it on for a remote server from its **...** menu. On Linux and macOS, clicking a notification opens that server on the terminal it's about.

### `perch-desktop` and `perch://` links

Choose **Install perch-desktop Command** in the tray menu to get a command that talks to the app. It never replaces an installed `perch` command.

```bash
perch-desktop src/index.ts:42           # open a file at a line in the Local window
perch-desktop . --server "build box"    # open a folder in another server's window (a path on that machine)
perch-desktop start | stop | status     # the bundled local server
```

On Linux and macOS it goes in `~/.local/bin`, and the app tells you if that folder isn't on your `PATH`; on Windows it goes in `%LOCALAPPDATA%\Perch\bin`, which is added to your `PATH` (open a new terminal to use it). Links do the same from anywhere: `perch://open?path=/home/me/app/main.rs&line=12` (add `&server=<name>` for another server, `&action=editor` or `&action=preview` to choose how a file opens).

### Known limitations

- **Linux:** H.264 video in the media viewer needs `gstreamer1.0-libav` (the `.deb` installs it; install it yourself for the AppImage). On Fedora it comes from RPM Fusion (`gstreamer1-libav`), so the `.rpm` can't install it for you. Dragging files in from a file manager hasn't been confirmed yet. Typing through an input method (IME) needs `GTK_IM_MODULE` set the way your desktop normally sets it.
- **Windows:** clicking a notification doesn't open the terminal it's about yet; open the server from the tray instead.

### The `perch` command

| Command | What it does |
|---|---|
| `perch start` / `stop` / `restart` | Start, stop, or restart the service |
| `perch status` | Whether it's running, and whether it's actually responding |
| `perch instances` | List every running instance — any port, any launch method (`npm run dev`, `npm start`, the service, or a `start --port` one-off) |
| `perch logs` | Follow the server's logs |
| `perch enable` / `disable` | Install and enable (or disable) the system service (systemd or launchd) |
| `perch update` | Move to the latest release (or `main` with `--main`), reinstall, rebuild, and restart - see [Versions and updates](#versions-and-updates) |
| `perch --version` | The installed version and commit (also `perch version`) |
| `perch doctor` | Check dependencies and install health, and troubleshoot problems |
| `perch open [path]` | Open a folder or file in the app, like `code`/`code-server` — see below |
| `perch ext <cmd>` | Install and manage extensions: `install`, `ls`, `uninstall`, `enable`, `disable` — see below |
| `perch settings <cmd>` | `export` your settings to a shareable file, or `import` one — see below |
| `perch mcp` | Serve Perch to Claude Code and other MCP clients over stdio: `claude mcp add perch -- perch mcp` - see [Features](FEATURES.md) |
| `perch ls` | List terminal sessions |
| `perch attach <session>` | Attach this terminal to a session (`work`) or one window (`work:1`); detach with `Ctrl+\` twice |
| `perch tui` | Browse projects and terminals in a terminal UI and attach to them - see [The terminal UI](TUI.md) |
| `perch daemon status` / `stop` | The terminal daemon. Restarting or updating the server never touches it; `daemon stop` ends every terminal, and sessions come back the next time it starts |

Config (`PORT`, `AUTH_TOKEN`, `ALLOWED_HOSTS`, `NEW_SESSION_CWD`, `APP_NAME`, `PROXY_DOMAIN`, `EXTENSION_REGISTRY`) goes in `~/.local/share/perch/server/.env` — see [Deployment](DEPLOYMENT.md#production) for what each does. Without a service manager, `start`/`stop`/`restart` fall back to running the server in the background directly.

#### Flags instead of env vars

`start` and `restart` also accept the same config as flags — `perch start --help` shows the full list (`--port`, `--app-name`, `--allowed-hosts`, `--auth-token`, `--new-session-cwd`, `--proxy-domain`; both `--flag value` and `--flag=value` work):

```bash
perch start --port=8040 --app-name="Perch - Work"
```

- **With a service** (the default managed install): flags are written into `server/.env` and the service is restarted — they persist across future restarts, same as editing `server/.env` by hand.
- **Without one** (background mode): flags start an *additional* background instance on the given port, alongside anything already running — handy for running a second, differently-configured instance (e.g. a "work" one on another port) without disturbing the main one. Starting on a port that's already in use is refused.

`perch stop` stops the only running instance automatically; if more than one instance is running, it lists them and asks which to stop (or pass `--port <n>` or `--all` to skip the prompt). See `perch stop --help`.

#### Opening a folder or file

`perch open [path[:line]] [editor|preview]` opens a folder as a project, or a file in the editor — like `code`/`code-server`, but for every browser tab currently connected to that instance. With no path, opens the current directory; a bare `perch <path>` works the same as `perch open <path>`. A file's default action mirrors a click in the FILES panel (nvim, or its preview viewer when one applies); pass `editor` or `preview` as a second argument to force one or the other. Run from inside a terminal this app created (e.g. a `claude` session opened as a project), `open` targets that terminal's own instance automatically — otherwise it auto-detects the running instance, or asks which one if more than one is up (`--port <n>` skips that).

If no browser tab is connected, `open` prints a link (`?folder=`/`?file=`) you can open manually instead — note that link carries no auth token, so on an `AUTH_TOKEN`-protected instance it only works in a browser that's already logged in.

#### The terminal UI

`perch tui` browses the instance's projects and terminals in a full-screen list and attaches to any of them, with no browser; press `Ctrl+\` twice to come back to the list. It also reaches other machines with `--url` and `--token`. See [The terminal UI](TUI.md) for the keys and everything else.

#### Extensions from the terminal

`perch ext install <target>` installs an extension, where the target is a registry entry's id, a path to a local `.perch` file, or an `https` URL to one:

```bash
perch ext install perch.github          # from a configured registry
perch ext install ./my-extension.perch  # from a file
perch ext ls                            # id, version, state, and where each came from
perch ext disable perch.github          # keeps it installed and its settings
perch ext uninstall perch.github
```

An id is resolved against the registries this instance has configured; if two of them offer the same id, `ext install` says so and asks you to pass a file instead rather than guessing.

These commands go through the running instance rather than writing `~/.config/perch` directly, so a newly installed extension's server hook starts working immediately with no restart. That does mean an instance has to be running (`perch start`), and on an `AUTH_TOKEN`-protected instance the CLI reads the token from `server/.env` or `$AUTH_TOKEN` — installing an extension runs its code as your user, so it stays behind the gate.

#### Sharing settings

`perch settings export` writes a bundle — preferences, keybindings, extension settings, the sidebar and status bar arrangement, registry sources, and the list of installed extensions with the registry each came from:

```bash
perch settings export my-setup.json     # or omit the file to write to stdout
perch settings import my-setup.json     # prints what would change, changes nothing
perch settings import my-setup.json --yes            # apply it and install its extensions
perch settings import my-setup.json --no-extensions  # apply the settings only
```

A bundle never contains API keys, extension credentials, project paths or command usage stats, so it is safe to hand to someone else. Importing **merges** over what you have: a setting the bundle does not mention keeps its current value. With neither `--yes` nor `--no-extensions`, `import` only reports — a settings import is not something to do by accident inside a script.

The same two actions are in the app under Settings, where the import shows a preview first and lists each extension with a checkbox. An extension with no recorded registry source (installed from a file, or before Perch tracked this) is listed but has to be installed by hand.

## Android app

Perch also has an installable Android app that opens any Perch server in a
native WebView shell, with agent and command notifications delivered as
Android notifications through Firebase Cloud Messaging. It is distributed as
a debug-signed APK built from this repository; it needs JDK 21, Android SDK
platform 37 and Node.js 24+ to build, and Firebase is optional on both the app
and server sides.

```bash
npm install
npm run android:sync
npm run android:apk
adb install -r android/android/app/build/outputs/apk/debug/app-debug.apk
```

See [Android app](ANDROID.md) for the Firebase setup (`google-services.json`
for the APK, `FCM_SERVICE_ACCOUNT_FILE` for the server), the connect screen,
and the CI workflow that uploads the APK as an artifact.
