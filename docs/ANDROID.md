# Perch for Android

An installable Android app that opens any Perch server in a WebView, with
agent and command notifications delivered as native Android notifications.
It is a debug-signed APK for internal use, built from `android/` with
Capacitor.

The app is a shell: every workspace feature — terminals, the key bar, touch
selection, the file tree, source control, ports, extensions, settings — is the
ordinary web client. The one thing that differs is push. Android's WebView has
no service worker, so browser Web Push can't work there; the app registers its
FCM token with the server and receives notifications natively instead.

## What you need

**For the phone app**

- Node.js 24+
- JDK 21 (the generated project targets Java 21)
- Android SDK: platform 37.0 and build-tools 37.0.0, pointed at by
  `android/android/local.properties` (`sdk.dir=/path/to/Android/Sdk`) or
  `ANDROID_HOME`. Android Studio 2026.1.4+ installs all of this.

**For notifications (both optional)**

- A Firebase project (recommended: one project per Perch server)
- `google-services.json` from that project, placed at
  `android/android/app/google-services.json` when building the app
- A service-account JSON key for the same project, on the Perch server
  (`FCM_SERVICE_ACCOUNT_FILE` or `FCM_SERVICE_ACCOUNT_JSON`)

Without any Firebase setup the app still builds and runs everything except
notifications.

## Build and install

From the repository root:

```bash
npm install
npm run android:sync      # npx cap sync — copies www/ into the Android project
npm run android:apk       # Gradle assembleDebug
adb install -r android/android/app/build/outputs/apk/debug/app-debug.apk
```

`npm run android:sync` must be re-run after changing `android/www/` or
`android/capacitor.config.ts`; Gradle alone uses the last synced copy. The
debug APK builds without `google-services.json` — it simply has push
disabled, and Settings → Behavior says so instead of pretending notifications
are on.

### From CI

`.github/workflows/android.yml` builds a debug APK on a manual run
(**Actions → Android app → Run workflow**) and uploads it as the
`perch-android-debug` artifact. To build with push enabled, add the
`google-services.json` contents as the repository secret
`GOOGLE_SERVICES_JSON`; the workflow validates that it parses as JSON before
the Gradle build.

## Configure the server for notifications

1. In the Firebase console, create a project (or reuse one dedicated to this
   server) and add an Android app with package name `dev.perch.app`.
2. Download `google-services.json` and put it at
   `android/android/app/google-services.json` for the APK build. It is
   gitignored — never commit it.
3. In **Project settings → Service accounts**, generate a new private key and
   save the JSON somewhere only the Perch server can read.
4. Start the server with that key configured:

   ```bash
   FCM_SERVICE_ACCOUNT_FILE=/path/to/service-account.json npm start
   ```

   `FCM_SERVICE_ACCOUNT_FILE` is preferred: a file path doesn't expose the key
   in process listings or a shell's environment. For a short-lived setup,
   `FCM_SERVICE_ACCOUNT_JSON` takes the same JSON inline instead. When both
   are set, the file wins.

A managed install puts these in the server's `.env`
(`~/.local/share/perch/server/.env`), then `perch restart`.

With credentials configured, the existing bell, finished-command and
extension notifications are also delivered to every registered Android
device. Without them, the server still accepts and stores the app's token,
never tries to send, and behaves exactly as before — no errors, and web push
is unchanged.

A server whose credentials are present but invalid logs one warning and
disables native delivery for that process; web push and the rest of Perch keep
working.

## Using the app

On first launch the app shows a connect screen:

- **Server name** — optional label for the top bar (`Home server` by default,
  or the first part of the host name)
- **Server URL** — `https://perch.example.com`, or a plain
  `http://192.168.1.20:3001` on a LAN (cleartext is intentionally allowed)
- **Auth token** — only if the server sets `AUTH_TOKEN`; it is passed through
  the normal `?token=` bootstrap and the session cookie persists across app
  restarts
- **Notifications** — on by default for a new server

Saved servers appear in the list with their name and URL; tap one to switch,
or remove it. The last-used server reconnects on launch. Once connected, a
compact top bar shows the active server's name and a **Change server** link
that returns to the connect screen; the hardware back chain and the
`perch://servers` link do the same. The chevron at the bar's right hides the
bar completely, leaving a small floating handle over the page — tap it to
bring the bar back, and the app remembers the choice across launches.

### Notifications

The app registers its FCM token with the **active** server only, when that
server's Notifications toggle is on. Switching servers or turning the toggle
off unregisters the old token once (a failed unregister is logged and then
left to the server's dead-token pruning). A notification carries the server
it belongs to and is subtitled with that server's saved name, so tapping it
opens the app on the right saved server; it falls back to the active server,
or the connect screen when there is none.

Each time the app comes to the foreground it retries a registration that
failed, and (at most every five minutes) asks the active server whether it
still has this device's token, registering again if the server lost it.

Inside the app, **Settings → Behavior → Push notifications** shows this
device's native state instead of the browser's "not supported" message.
Toggling it changes the per-server preference and waits for the app to
register or unregister.

### Limitations

- **No browser Web Push inside the app.** That's the reason native FCM
  exists; outside the app, browser push is unchanged.
- **No offline caching.** The app is useful only while the server is
  reachable, same as a terminal in a browser without a connection.
- **Cleartext HTTP is allowed**, so a LAN server needs no TLS. On an untrusted
  network that traffic is readable; use HTTPS when you can.
- **Debug signing.** This is not a Play Store build.

## Troubleshooting

- **App builds but Settings says push is unavailable** — the APK was built
  without `google-services.json`, or the Firebase project has no Android app
  with package `dev.perch.app`. Rebuild with the file in place without
  forgetting `npm run android:sync`.
- **No notification arrives** — check the server's credentials
  (`FCM_SERVICE_ACCOUNT_FILE` points at a readable JSON key for the same
  Firebase project as the app), then check the app's Notifications toggle for
  that server. The server logs one warning if its credentials are rejected.
- **"Can't reach server"** — the WebView shows its load-error view with
  **Back to servers**; confirm the phone can reach the URL in a browser and
  that `ALLOWED_HOSTS` (and, over HTTPS, `PROXY_DOMAIN`) names the host you
  entered.
- **Gradle can't find the SDK** — create
  `android/android/local.properties` with `sdk.dir=/path/to/Android/Sdk`, or
  export `ANDROID_HOME`.

## Security notes

- Never commit `google-services.json`, the service-account JSON, keystores or
  `local.properties`; the repository's `.gitignore` covers all of them.
- The app never returns stored auth tokens to the page — the bridge exposes
  only whether a token exists.
- `perchNative` is injected only into the app's own WebView, and the client
  uses it only to read the device ID and the per-server notifications flag.
  The WebView can still show other sites (a link tapped in a terminal), so
  every bridge call checks the calling page's origin: only the bundled
  connect page can list, add, remove or switch servers; the active server can
  read and toggle its own notifications; other saved servers can read the
  device ID; any other site is refused.
