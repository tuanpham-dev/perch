// Route-level tests for the FCM token endpoints (plans/android-app.md
// T1.3): register round-trips through the push store, rejects malformed
// bodies and serverUrls whose host this server doesn't recognize, and
// status/unregister answer from the same store. Mounted the way index.ts
// mounts it — express.json() ahead of the api router — but WITHOUT the
// index.ts auth-gate middleware: the gate is shared by every /api route
// and is verified against a live server (AUTH_TOKEN + curl) rather than
// re-implemented here. PERCH_CONFIG_DIR points at a temp dir before import
// because configDir resolves once at module scope.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import express from "express";

const configHome = await mkdtemp(path.join(tmpdir(), "perch-fcm-routes-"));
process.env.PERCH_CONFIG_DIR = path.join(configHome, "perch");

const { api } = await import("./api.js");
const { hasFcmToken } = await import("./push.js");

let server: Server;
let base: string;

beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use("/api", api);
  server = await new Promise<Server>((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
});

afterAll(async () => {
  server.closeAllConnections();
  await new Promise((r) => server.close(r));
  await rm(configHome, { recursive: true, force: true });
});

const post = (url: string, body: unknown) =>
  fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

describe("POST /api/push/fcm/register", () => {
  it("stores a token and reports it via status", async () => {
    const res = await post(`${base}/push/fcm/register`, {
      token: "fcm-tok-1",
      serverUrl: "http://localhost:3001",
      deviceId: "device-1",
    });
    expect(res.status).toBe(204);
    expect(await hasFcmToken("device-1")).toBe(true);
    const status = await (await fetch(`${base}/push/fcm/status?deviceId=device-1`)).json();
    expect(status).toEqual({ registered: true });
  });

  it("rejects a body with missing or empty fields", async () => {
    for (const body of [
      {},
      { token: "t", serverUrl: "http://localhost", deviceId: "" },
      { token: "t", serverUrl: "", deviceId: "d" },
      { token: 42, serverUrl: "http://localhost", deviceId: "d" },
      "not-an-object",
    ]) {
      const res = await post(`${base}/push/fcm/register`, body);
      expect(res.status).toBe(400);
    }
  });

  it("rejects a serverUrl that is not a valid URL", async () => {
    const res = await post(`${base}/push/fcm/register`, {
      token: "fcm-tok-bad",
      serverUrl: "not a url",
      deviceId: "device-2",
    });
    expect(res.status).toBe(400);
    expect(await hasFcmToken("device-2")).toBe(false);
  });

  it("rejects a serverUrl whose host this server doesn't recognize", async () => {
    const res = await post(`${base}/push/fcm/register`, {
      token: "fcm-tok-bad",
      serverUrl: "https://evil.example.com",
      deviceId: "device-2",
    });
    expect(res.status).toBe(400);
    expect(await hasFcmToken("device-2")).toBe(false);
  });

  it("accepts the public host a reverse proxy forwarded", async () => {
    // cloudflared/Caddy rewrite Host to localhost; the public name the app
    // used only shows up in X-Forwarded-Host and is not in ALLOWED_HOSTS.
    const res = await fetch(`${base}/push/fcm/register`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-forwarded-host": "perch.example.com" },
      body: JSON.stringify({ token: "fcm-tok-proxy", serverUrl: "https://perch.example.com", deviceId: "device-proxy" }),
    });
    expect(res.status).toBe(204);
    expect(await hasFcmToken("device-proxy")).toBe(true);
  });

  it("survives concurrent registrations writing push.json", async () => {
    const results = await Promise.all(
      Array.from({ length: 8 }, (_, i) =>
        post(`${base}/push/fcm/register`, { token: `fcm-tok-c${i}`, serverUrl: "http://localhost:3001", deviceId: `device-c${i}` }),
      ),
    );
    expect(results.map((r) => r.status)).toEqual(Array(8).fill(204));
  });

  it("rejects a non-http(s) serverUrl even with a recognized host", async () => {
    const res = await post(`${base}/push/fcm/register`, {
      token: "fcm-tok-bad",
      serverUrl: "ws://localhost:3001",
      deviceId: "device-2",
    });
    expect(res.status).toBe(400);
  });
});

describe("POST /api/push/fcm/unregister", () => {
  it("removes the token and status reports unregistered", async () => {
    const res = await post(`${base}/push/fcm/unregister`, { token: "fcm-tok-1" });
    expect(res.status).toBe(204);
    expect(await hasFcmToken("device-1")).toBe(false);
  });

  it("rejects a missing token", async () => {
    const res = await post(`${base}/push/fcm/unregister`, {});
    expect(res.status).toBe(400);
  });
});

describe("GET /api/push/fcm/status", () => {
  it("reports registered:false for an unknown deviceId and 400 without one", async () => {
    expect(await (await fetch(`${base}/push/fcm/status?deviceId=nobody`)).json()).toEqual({
      registered: false,
    });
    expect((await fetch(`${base}/push/fcm/status`)).status).toBe(400);
  });
});
