# Perch for Android

Capacitor shell that hosts the Perch web client. The bundled connect page
(`www/`) runs on the app origin; connecting navigates the WebView to a
user-entered Perch server URL.

## Requirements

- Node.js 24+ (Capacitor 9 requirement)
- JDK 21 (the Capacitor 9 template targets Java 21; JDK 17 can't target that)
- Android SDK with platform 37 / build-tools (via Android Studio 2026.1.4+
  or cmdline-tools), pointed at by `android/local.properties` (`sdk.dir=...`)
  or `ANDROID_HOME`

This dev machine has no JDK or Android SDK — `./gradlew` cannot run here.
The APK build is verified through CI (`.github/workflows/android.yml`,
Phase 4) or any machine with the toolchain above.

## Build

```sh
npm install          # at repo root (workspace)
npm run android:sync # cap sync — copies www/ + config into android/android/
cd android/android
./gradlew assembleDebug   # produces app/build/outputs/apk/debug/app-debug.apk
```

## Configuration notes

- `capacitor.config.ts`: `server.allowNavigation: ["*"]` keeps arbitrary
  user-entered `http(s)` origins inside the WebView (matched by host);
  `server.cleartext: true` generates `network_security_config.xml` allowing
  plain-HTTP LAN servers.
- `google-services.json` (placed at `android/android/app/`) enables FCM
  push; it is gitignored and optional — the app builds without it.
