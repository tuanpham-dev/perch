// Native-shell bridge detection for the Android app (plans/android-app.md
// Phase 3). `window.perchNative` is the JavascriptInterface injected by
// android/android/app/src/main/java/dev/perch/app/PerchBridge.kt. It only
// exists inside the app's WebView, so every consumer must degrade to the
// ordinary web behavior when it's absent.
//
// The bridge methods return JSON strings (JavaBridge can't hand back objects),
// and the registration work itself happens asynchronously in Kotlin — this
// module only detects the bridge, normalizes its return values, and stringifies
// the boolean toggle. Pure functions with an injectable scope keep it
// node-testable without a browser.

/** The subset of `window.perchNative` the client uses (PerchBridge.kt). */
export interface NativeBridge {
  /** Stable UUID for this app install (FCM registration key). */
  deviceId(): string;
  /** JSON `{enabled: boolean, serverUrl: string | null}` for the active server. */
  notificationsEnabled(): string;
  /** Persists the per-server flag; native code then registers/unregisters.
   *  Accepts a boolean here and stringifies it for the JavaBridge signature. */
  setNotificationsEnabled(enabled: boolean): string;
}

/** Parsed form of `notificationsEnabled()`. */
export interface NativeNotificationState {
  enabled: boolean;
  serverUrl: string | null;
}

interface BridgeCandidate {
  deviceId: () => unknown;
  notificationsEnabled: () => unknown;
  setNotificationsEnabled: (enabled: string) => unknown;
}

function isBridgeCandidate(value: unknown): value is BridgeCandidate {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.deviceId === "function" &&
    typeof candidate.notificationsEnabled === "function" &&
    typeof candidate.setNotificationsEnabled === "function"
  );
}

/**
 * Returns the app bridge, or null when running in a normal browser (or when a
 * page exposes a partial/malformed `perchNative`). [scope] is injectable for
 * tests; production calls omit it and read `globalThis`.
 */
export function getNativeBridge(scope: unknown = globalThis): NativeBridge | null {
  if (typeof scope !== "object" || scope === null) return null;
  const candidate = (scope as { perchNative?: unknown }).perchNative;
  if (!isBridgeCandidate(candidate)) return null;

  // Bind through the bridge object: JavaBridge methods are not guaranteed to
  // survive being detached from `window.perchNative`.
  return {
    deviceId: () => String(candidate.deviceId.call(candidate)),
    notificationsEnabled: () => String(candidate.notificationsEnabled.call(candidate)),
    setNotificationsEnabled: (enabled: boolean) =>
      String(candidate.setNotificationsEnabled.call(candidate, enabled ? "true" : "false")),
  };
}

/**
 * Parses `notificationsEnabled()`'s JSON. Returns null for malformed output
 * rather than throwing, so an older/newer shell can't break Settings.
 */
export function parseNativeNotificationState(raw: unknown): NativeNotificationState | null {
  if (typeof raw !== "string") return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null) return null;
  const obj = parsed as { enabled?: unknown; serverUrl?: unknown };
  if (typeof obj.enabled !== "boolean") return null;
  return {
    enabled: obj.enabled,
    serverUrl: typeof obj.serverUrl === "string" && obj.serverUrl !== "" ? obj.serverUrl : null,
  };
}
