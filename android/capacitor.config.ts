import type { CapacitorConfig } from '@capacitor/cli';

/**
 * Perch Android shell.
 *
 * The bundled connect page lives on the app origin; connecting navigates the
 * WebView to a user-entered Perch server URL. `server.allowNavigation` is
 * matched by host only (Capacitor's HostMask), and a bare "*" entry matches
 * every host, so arbitrary http(s) server origins stay inside the WebView
 * instead of being handed to the external browser.
 *
 * `server.cleartext` sets android:usesCleartextTraffic so plain-HTTP LAN
 * servers (e.g. http://192.168.x.x:3001) load. This is intentional for
 * self-hosted use — see docs/ANDROID.md.
 */
const config: CapacitorConfig = {
  appId: 'dev.perch.app',
  appName: 'Perch',
  webDir: 'www',
  server: {
    androidScheme: 'https',
    allowNavigation: ['*'],
    cleartext: true,
  },
};

export default config;
