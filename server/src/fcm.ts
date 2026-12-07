import { readFile } from "node:fs/promises";
import { JWT } from "google-auth-library";

// FCM v1 sender for the Android app's native push (plans/android-app.md
// Phase 1). Credentials come from FCM_SERVICE_ACCOUNT_FILE — a path, so the
// key material stays out of `ps`/env listings — or, as a convenience for
// short-lived setups, FCM_SERVICE_ACCOUNT_JSON holding the same service
// account JSON inline. FILE wins when both are set. With neither set the
// module is a no-op: every send resolves "skipped" and nothing is written
// anywhere, so a server without Firebase configured behaves exactly as
// before native tokens existed.
//
// Credential or auth failures are treated as configuration errors, not
// per-message failures: they warn once per distinct cause, latch the
// offending credential set as bad, and skip future sends until the env
// changes (or, for auth rejections, until AUTH_RETRY_MS passes) — a revoked
// key shouldn't spam the log on every bell.

const FCM_SCOPE = "https://www.googleapis.com/auth/firebase.messaging";

// FCM's documented "this token will never work again" signals: the send is
// pointless to retry and the caller should drop the token. INVALID_ARGUMENT is
// deliberately absent: FCM also returns it for a bad *message* (payload over
// 4 KB, reserved key), and since the same payload goes to every token,
// treating it as dead would prune every registered device at once.
const DEAD_TOKEN_CODES = new Set(["UNREGISTERED", "NOT_FOUND"]);

// FCM rejects data payloads over 4096 bytes. Free-text fields are trimmed to
// this many characters before sending so a long extension message still
// arrives (shortened) instead of failing for every device.
const MAX_TEXT_FIELD_CHARS = 1000;

// How long a credential set that failed *authentication* (token mint or a
// 401/403 from FCM) stays disabled before the next send retries it. Fixing the
// cause outside Perch (enabling the FCM API, granting the role) then recovers
// without a restart, while a revoked key still only costs one try per window.
const AUTH_RETRY_MS = 10 * 60 * 1000;
// 401/403 (and their error.status spellings) mean our credentials are bad,
// not that this one message failed — same handling as a token-mint failure.
const AUTH_ERROR_CODES = new Set(["UNAUTHENTICATED", "PERMISSION_DENIED"]);

interface ServiceAccount {
  project_id?: unknown;
  client_email?: unknown;
  private_key?: unknown;
  [key: string]: unknown;
}

export type FcmSendResult = "sent" | "dead" | "skipped" | "failed";

type Resolved =
  | { kind: "unconfigured" }
  | { kind: "bad" }
  | { kind: "ok"; key: string; projectId: string; credentials: ServiceAccount };

// Warning keys (credential set + reason) already logged, so each distinct
// problem is reported once rather than on every send.
const warned = new Set<string>();
// The raw credential blob that failed auth, and when — sends for a
// *different* credential set (env fixed, or tests) are not suppressed by it,
// and the same set is retried after AUTH_RETRY_MS.
let badAuth: { key: string; at: number } | undefined;
let authCache: { key: string; auth: JWT } | undefined;

function warnBadConfig(key: string, reason: string): void {
  const warnKey = `${key}\u0000${reason}`;
  if (warned.has(warnKey)) return;
  warned.add(warnKey);
  console.warn(`perch push: FCM delivery disabled — ${reason}`);
}

// Unusable config (unreadable file, bad JSON, missing fields): resolveConfig
// re-reads it on every send, so fixing it takes effect on the next one.
function markBad(key: string, reason: string): Resolved {
  warnBadConfig(key, reason);
  return { kind: "bad" };
}

function markAuthBad(key: string, reason: string): void {
  badAuth = { key, at: Date.now() };
  warnBadConfig(key, reason);
}

function authLatched(key: string): boolean {
  if (badAuth?.key !== key) return false;
  if (Date.now() - badAuth.at < AUTH_RETRY_MS) return true;
  // Retry window passed — let this send try again (and re-latch on failure).
  badAuth = undefined;
  return false;
}

async function resolveConfig(): Promise<Resolved> {
  const file = process.env.FCM_SERVICE_ACCOUNT_FILE;
  const inline = process.env.FCM_SERVICE_ACCOUNT_JSON;
  if (!file && !inline) return { kind: "unconfigured" };

  let raw: string;
  if (file) {
    try {
      raw = await readFile(file, "utf8");
    } catch (err) {
      return markBad(file, `could not read FCM_SERVICE_ACCOUNT_FILE: ${(err as Error).message}`);
    }
  } else {
    raw = inline!;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return markBad(raw, "FCM service account is not valid JSON");
  }
  const credentials = parsed as ServiceAccount;
  if (
    typeof credentials.project_id !== "string" ||
    credentials.project_id === "" ||
    typeof credentials.client_email !== "string" ||
    typeof credentials.private_key !== "string"
  ) {
    return markBad(raw, "FCM service account JSON is missing project_id, client_email, or private_key");
  }
  return { kind: "ok", key: raw, projectId: credentials.project_id, credentials };
}

async function mintAccessToken(config: Extract<Resolved, { kind: "ok" }>): Promise<string | null> {
  if (authLatched(config.key)) return null;
  if (authCache?.key !== config.key) {
    authCache = {
      key: config.key,
      // JWT.getAccessToken caches the minted token internally until ~expiry,
      // so this is one OAuth2 round-trip per credential set, not per
      // notification.
      auth: new JWT({
        email: config.credentials.client_email as string,
        key: config.credentials.private_key as string,
        scopes: [FCM_SCOPE],
      }),
    };
  }
  try {
    const { token } = await authCache.auth.getAccessToken();
    if (!token) throw new Error("google-auth-library returned no access token");
    return token;
  } catch (err) {
    markAuthBad(config.key, `could not obtain an FCM access token: ${(err as Error).message}`);
    return null;
  }
}

// Error bodies look like {error: {code, message, status, details:
// [{errorCode}]}} — FCM puts the machine-readable code in `status` and/or
// in details' errorCode depending on the failure.
function errorCodes(body: unknown): string[] {
  const error = (body as { error?: { status?: unknown; details?: unknown } })?.error;
  if (!error || typeof error !== "object") return [];
  const codes: string[] = [];
  if (typeof error.status === "string") codes.push(error.status);
  if (Array.isArray(error.details)) {
    for (const detail of error.details) {
      const code = (detail as { errorCode?: unknown })?.errorCode;
      if (typeof code === "string") codes.push(code);
    }
  }
  return codes;
}

export async function sendFcmData(token: string, data: Record<string, string | number | boolean>): Promise<FcmSendResult> {
  const config = await resolveConfig();
  if (config.kind === "unconfigured") return "skipped";
  if (config.kind === "bad") return "skipped";

  const accessToken = await mintAccessToken(config);
  if (!accessToken) return "skipped";

  const stringData: Record<string, string> = {};
  for (const [key, value] of Object.entries(data)) {
    const text = String(value);
    stringData[key] = text.length > MAX_TEXT_FIELD_CHARS ? `${text.slice(0, MAX_TEXT_FIELD_CHARS - 1)}…` : text;
  }

  let res: Response;
  try {
    res = await fetch(`https://fcm.googleapis.com/v1/projects/${config.projectId}/messages:send`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${accessToken}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        message: {
          token,
          data: stringData,
          android: { priority: "HIGH" },
        },
      }),
    });
  } catch {
    // Network-level failure — transient, the token may still be good.
    return "failed";
  }

  if (res.ok) return "sent";

  const body: unknown = await res.json().catch(() => null);
  const codes = errorCodes(body);
  if (codes.some((code) => DEAD_TOKEN_CODES.has(code))) return "dead";
  if (res.status === 401 || res.status === 403 || codes.some((code) => AUTH_ERROR_CODES.has(code))) {
    markAuthBad(config.key, `FCM rejected the request as unauthorized (${res.status})`);
    return "skipped";
  }
  return "failed";
}
