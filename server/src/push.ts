import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import webpush from "web-push";
import { configDir } from "./configDir.js";
import { sendFcmData } from "./fcm.js";
import { broadcastAlert } from "./openUrl.js";

// VAPID keys + push subscriptions, stored beside settings.json in the same
// config dir (settingsStore.ts's convention) — a separate file rather than
// folded into the synced settings doc, since a PushSubscription is
// inherently device/browser-specific (tied to that browser's own service
// worker registration), unlike settings.json's cross-device-synced fields.
const pushPath = path.join(configDir, "push.json");

export interface PushSubscriptionRecord {
  endpoint: string;
  keys: { p256dh: string; auth: string };
}

// A native (Android/FCM) device registered against this server. `serverUrl`
// is the Perch server URL the app connected to — it goes into the FCM data
// payload so a tapped notification re-opens the right saved server, and it
// survives reverse proxies where the request Host may be internal.
export interface FcmTokenRecord {
  token: string;
  serverUrl: string;
  deviceId: string;
  createdAt: number;
}

interface PushDoc {
  vapidPublicKey: string;
  vapidPrivateKey: string;
  subscriptions: PushSubscriptionRecord[];
  fcmTokens: FcmTokenRecord[];
}

function isPushDoc(value: unknown): value is PushDoc {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as PushDoc).vapidPublicKey === "string" &&
    typeof (value as PushDoc).vapidPrivateKey === "string" &&
    Array.isArray((value as PushDoc).subscriptions)
  );
}

// Writes are queued: subscription changes, FCM register/unregister and
// dead-token pruning inside sendToAll can overlap, and two concurrent
// temp-then-rename writes sharing one temp path would race (the second
// rename finds the file already moved and throws ENOENT).
let writeQueue: Promise<void> = Promise.resolve();
let writeSeq = 0;

function writeDoc(doc: PushDoc): Promise<void> {
  const run = writeQueue.then(async () => {
    await mkdir(configDir, { recursive: true });
    // Temp-then-rename so a crash mid-write can't leave a truncated file —
    // same pattern as settingsStore.ts.
    const tmp = `${pushPath}.${process.pid}.${++writeSeq}.tmp`;
    await writeFile(tmp, JSON.stringify(doc, null, 2));
    await rename(tmp, pushPath);
  });
  // Keep the queue alive after a failed write; the caller still sees the error.
  writeQueue = run.catch(() => {});
  return run;
}

// Memoized across calls within this process — subsequent calls read the
// cached doc instead of hitting disk, mutated in place and persisted on
// every write below.
let cached: PushDoc | undefined;

async function loadOrInit(): Promise<PushDoc> {
  if (cached) return cached;
  try {
    const parsed: unknown = JSON.parse(await readFile(pushPath, "utf8"));
    if (isPushDoc(parsed)) {
      // push.json files written before native tokens existed have no
      // fcmTokens field — normalize rather than reject, so old installs
      // keep working (same for a hand-edited non-array value).
      if (!Array.isArray(parsed.fcmTokens)) parsed.fcmTokens = [];
      cached = parsed;
      return cached;
    }
  } catch {
    // Missing or corrupt file — generate fresh VAPID keys below.
  }
  const keys = webpush.generateVAPIDKeys();
  const doc: PushDoc = {
    vapidPublicKey: keys.publicKey,
    vapidPrivateKey: keys.privateKey,
    subscriptions: [],
    fcmTokens: [],
  };
  await writeDoc(doc);
  cached = doc;
  return doc;
}

export async function getVapidPublicKey(): Promise<string> {
  return (await loadOrInit()).vapidPublicKey;
}

export async function addSubscription(sub: PushSubscriptionRecord): Promise<void> {
  const doc = await loadOrInit();
  if (doc.subscriptions.some((s) => s.endpoint === sub.endpoint)) return;
  doc.subscriptions.push(sub);
  await writeDoc(doc);
}

export async function removeSubscription(endpoint: string): Promise<void> {
  const doc = await loadOrInit();
  const next = doc.subscriptions.filter((s) => s.endpoint !== endpoint);
  if (next.length === doc.subscriptions.length) return;
  doc.subscriptions = next;
  await writeDoc(doc);
}

// Native-token CRUD for the Android app (plans/android-app.md T1.1). The
// FCM fan-out itself is wired into sendToAll separately; these are the
// store operations the /api/push/fcm/* routes call.
export async function addFcmToken(input: { token: string; serverUrl: string; deviceId: string }): Promise<void> {
  const doc = await loadOrInit();
  const existing = doc.fcmTokens.find((t) => t.token === input.token);
  if (existing) {
    // Re-registration (app reinstall, token refresh, server switch): refresh
    // the mutable fields rather than duplicating the record.
    if (existing.serverUrl === input.serverUrl && existing.deviceId === input.deviceId) return;
    existing.serverUrl = input.serverUrl;
    existing.deviceId = input.deviceId;
    existing.createdAt = Date.now();
    await writeDoc(doc);
    return;
  }
  doc.fcmTokens.push({ ...input, createdAt: Date.now() });
  await writeDoc(doc);
}

export async function removeFcmToken(token: string): Promise<void> {
  const doc = await loadOrInit();
  const next = doc.fcmTokens.filter((t) => t.token !== token);
  if (next.length === doc.fcmTokens.length) return;
  doc.fcmTokens = next;
  await writeDoc(doc);
}

export async function hasFcmToken(deviceId: string): Promise<boolean> {
  const doc = await loadOrInit();
  return doc.fcmTokens.some((t) => t.deviceId === deviceId);
}

export async function fcmTokenCount(): Promise<number> {
  const doc = await loadOrInit();
  return doc.fcmTokens.length;
}

// Per-pane cooldown so a pane bouncing the bell repeatedly (a busy build
// script, not just Claude's permission-prompt bell) doesn't spam a push per
// ring — in-memory only, resets on server restart, which is fine since a
// restart is rare and the cost of one extra push after it is negligible.
const RATE_LIMIT_MS = 30_000;
const lastNotifiedAt = new Map<string, number>();

export async function notifyBell(pane: string, windowId?: string): Promise<void> {
  const now = Date.now();
  const last = lastNotifiedAt.get(pane) ?? 0;
  if (now - last < RATE_LIMIT_MS) return;
  lastNotifiedAt.set(pane, now);
  const body = `${pane} is waiting for input`;
  broadcastAlert({ title: "perch", body, windowId });
  await sendToAll(JSON.stringify({ title: "perch", body, pane }));
}

// Finished-command notifications (plans/warp-features.md Phase 2), fed by
// commandEvents end events (wired in index.ts). Its own cooldown map — a
// bell and a completed command are different signals, and one suppressing
// the other would hide real information.
const COMMAND_DONE_RATE_LIMIT_MS = 10_000;
const lastCommandDoneAt = new Map<string, number>();

function humanDuration(ms: number): string {
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  return `${m}m ${s - m * 60}s`;
}

export async function notifyCommandDone(
  pane: string,
  sessionName: string,
  command: string,
  exitCode: number,
  durationMs: number,
): Promise<void> {
  const now = Date.now();
  const last = lastCommandDoneAt.get(pane) ?? 0;
  if (now - last < COMMAND_DONE_RATE_LIMIT_MS) return;
  lastCommandDoneAt.set(pane, now);
  const shortCommand = command.length > 60 ? `${command.slice(0, 59)}…` : command;
  const status = exitCode === 0 ? "finished" : `failed (exit ${exitCode})`;
  const body = `${shortCommand} ${status} after ${humanDuration(durationMs)} in ${sessionName}`;
  // `pane` here is the shell's PERCH_WINDOW: a window id already.
  broadcastAlert({ title: "perch", body, windowId: pane });
  await sendToAll(JSON.stringify({ title: "perch", body, pane }));
}

// Extension-initiated notifications (host.notifications.push). A shorter
// cooldown than the bell's, keyed per window, because an extension reports a
// discrete event (a prompt appeared) rather than a bell that can ring in a
// loop. Kept apart from the bell's map so neither signal hides the other.
export const EXTENSION_RATE_LIMIT_MS = 5_000;
const lastExtensionNotifiedAt = new Map<string, number>();

// Pure cooldown check, split out so it is testable without web-push. Records
// the send when it allows one.
export function shouldNotifyExtension(windowId: string, now: number): boolean {
  const last = lastExtensionNotifiedAt.get(windowId);
  if (last !== undefined && now - last < EXTENSION_RATE_LIMIT_MS) return false;
  lastExtensionNotifiedAt.set(windowId, now);
  return true;
}

export function resetExtensionNotifyCooldowns(): void {
  lastExtensionNotifiedAt.clear();
}

// Never creates push.json: an extension asking to notify must not be what
// generates VAPID keys on a machine where nobody has subscribed a browser.
// No file, no subscriptions, or a send failure all resolve quietly.
export async function notifyExtension(windowId: string, title: string, body: string): Promise<void> {
  if (!shouldNotifyExtension(windowId, Date.now())) return;
  broadcastAlert({ title, body, windowId });
  if (!cached) {
    try {
      const parsed: unknown = JSON.parse(await readFile(pushPath, "utf8"));
      if (!isPushDoc(parsed)) return;
      // Same normalization loadOrInit does — a pre-fcmTokens push.json
      // must not leave cached.fcmTokens undefined for the check below.
      if (!Array.isArray(parsed.fcmTokens)) parsed.fcmTokens = [];
      cached = parsed;
    } catch {
      return;
    }
  }
  // A device with only native tokens and no browser subscriptions still
  // gets extension pushes — the store being "empty" of web subscriptions
  // says nothing about FCM reachability.
  if (cached.subscriptions.length === 0 && cached.fcmTokens.length === 0) return;
  try {
    await sendToAll(JSON.stringify({ title, body, pane: windowId }));
  } catch {
    // A push service outage is not the caller's problem.
  }
}

async function sendToAll(payload: string): Promise<void> {
  const doc = await loadOrInit();
  if (doc.subscriptions.length === 0 && doc.fcmTokens.length === 0) return;

  if (doc.subscriptions.length > 0) {
    webpush.setVapidDetails("mailto:perch@localhost", doc.vapidPublicKey, doc.vapidPrivateKey);

    const stale: string[] = [];
    await Promise.all(
      doc.subscriptions.map(async (sub) => {
        try {
          await webpush.sendNotification(sub, payload);
        } catch (err) {
          // 404/410: the push service says this subscription is gone
          // (unsubscribed elsewhere, expired) — drop it rather than retrying
          // it forever on every future notification.
          const statusCode = (err as { statusCode?: number }).statusCode;
          if (statusCode === 404 || statusCode === 410) stale.push(sub.endpoint);
        }
      }),
    );
    if (stale.length > 0) {
      doc.subscriptions = doc.subscriptions.filter((s) => !stale.includes(s.endpoint));
      await writeDoc(doc);
    }
  }

  // Native fan-out (plans/android-app.md T1.4): every stored FCM token gets
  // the same notification payload plus `server` — that token's own
  // serverUrl — so a tapped notification on the device re-opens the right
  // Perch server. With no FCM credentials configured sendFcmData resolves
  // "skipped" without touching the network, so this is a silent no-op.
  let data: Record<string, string | number | boolean> = {};
  try {
    const parsed: unknown = JSON.parse(payload);
    if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
      data = parsed as Record<string, string | number | boolean>;
    }
  } catch {
    // Payloads are built by the notify* callers as JSON; a non-JSON one
    // still reaches web push above and FCM with just the server field.
  }

  const dead: string[] = [];
  await Promise.all(
    doc.fcmTokens.map(async (t) => {
      // Only "dead" prunes — "skipped" (unconfigured/bad credentials) and
      // "failed" (transient) leave the token for the next notification,
      // mirroring how non-404/410 webpush errors are tolerated.
      const result = await sendFcmData(t.token, { ...data, server: t.serverUrl });
      if (result === "dead") dead.push(t.token);
    }),
  );
  if (dead.length > 0) {
    doc.fcmTokens = doc.fcmTokens.filter((t) => !dead.includes(t.token));
    await writeDoc(doc);
  }
}
