// The extension notification seam's one non-obvious guarantee: a per-window
// cooldown, and that asking to notify never creates push.json on a machine
// where no browser ever subscribed. PERCH_CONFIG_DIR points at a temp dir
// before import, because configDir resolves once at module scope (and
// XDG_CONFIG_HOME would mean nothing on Windows).
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

// FCM fan-out is exercised with sendFcmData mocked — same seam style as
// faking the SSE stream above: push.ts's contract is *which* tokens get
// *what* payload and how results are handled, not the HTTP call itself
// (fcm.test.ts owns that).
vi.mock("./fcm.js", () => ({ sendFcmData: vi.fn() }));

const configHome = await mkdtemp(path.join(tmpdir(), "perch-push-test-"));
process.env.PERCH_CONFIG_DIR = path.join(configHome, "perch");

const {
  EXTENSION_RATE_LIMIT_MS,
  addFcmToken,
  fcmTokenCount,
  hasFcmToken,
  notifyBell,
  notifyExtension,
  removeFcmToken,
  resetExtensionNotifyCooldowns,
  shouldNotifyExtension,
} = await import("./push.js");
const { sendFcmData } = await import("./fcm.js");
const sendFcmDataMock = vi.mocked(sendFcmData);
const { subscribeOpenUrl } = await import("./openUrl.js");

// A stand-in SSE response that records every frame written to it.
function fakeStream(): { frames: string[]; close: () => void } {
  const frames: string[] = [];
  let onClose = () => {};
  const res = {
    writeHead: () => res,
    write: (chunk: string) => {
      frames.push(chunk);
      return true;
    },
    on: (event: string, cb: () => void) => {
      if (event === "close") onClose = cb;
      return res;
    },
  };
  subscribeOpenUrl(res as never);
  return { frames, close: () => onClose() };
}

afterAll(async () => {
  await rm(configHome, { recursive: true, force: true });
});

beforeEach(() => resetExtensionNotifyCooldowns());

describe("shouldNotifyExtension", () => {
  it("allows the first notification for a window", () => {
    expect(shouldNotifyExtension("w1", 1_000)).toBe(true);
  });

  it("suppresses a second one inside the cooldown", () => {
    expect(shouldNotifyExtension("w1", 1_000)).toBe(true);
    expect(shouldNotifyExtension("w1", 2_000)).toBe(false);
  });

  it("allows one again once the cooldown has passed", () => {
    expect(shouldNotifyExtension("w1", 1_000)).toBe(true);
    expect(shouldNotifyExtension("w1", 1_000 + EXTENSION_RATE_LIMIT_MS + 1_000)).toBe(true);
  });

  it("keeps windows independent", () => {
    expect(shouldNotifyExtension("w1", 1_000)).toBe(true);
    expect(shouldNotifyExtension("w2", 1_500)).toBe(true);
  });
});

describe("notifyExtension", () => {
  it("resolves without creating push.json when push was never set up", async () => {
    await expect(notifyExtension("w3", "title", "body")).resolves.toBeUndefined();
    expect(existsSync(path.join(configHome, "perch", "push.json"))).toBe(false);
  });
});

describe("notify alerts on the open-url stream", () => {
  it("broadcasts an extension alert even with no push.json, once per cooldown", async () => {
    const stream = fakeStream();
    try {
      await notifyExtension("w4", "Claude", "needs input");
      await notifyExtension("w4", "Claude", "needs input again");
      const alerts = stream.frames.filter((f) => f.startsWith("event: notify\n"));
      expect(alerts).toHaveLength(1);
      expect(JSON.parse(alerts[0]!.split("data: ")[1]!)).toEqual({ title: "Claude", body: "needs input", windowId: "w4" });
      expect(existsSync(path.join(configHome, "perch", "push.json"))).toBe(false);
    } finally {
      stream.close();
    }
  });
});

// FCM token store (plans/android-app.md T1.1). The store memoizes its doc on
// first load, so the load-compat case must run before any other case that
// touches the store — it writes a pre-fcmTokens push.json fixture and is the
// first thing that makes loadOrInit read the file.
describe("fcm token store", () => {
  const pushFile = path.join(configHome, "perch", "push.json");

  it("loads a pre-fcmTokens push.json and normalizes the field to []", async () => {
    await rm(pushFile, { force: true });
    await mkdir(path.dirname(pushFile), { recursive: true });
    await writeFile(
      pushFile,
      JSON.stringify({
        vapidPublicKey: "legacy-public",
        vapidPrivateKey: "legacy-private",
        subscriptions: [],
      }),
    );
    expect(await fcmTokenCount()).toBe(0);
    expect(await hasFcmToken("dev-1")).toBe(false);
  });

  it("adds tokens, dedupes on token, and refreshes the record on re-register", async () => {
    await addFcmToken({ token: "tok-1", serverUrl: "https://perch.example.com", deviceId: "dev-1" });
    // Same token, different device/server — an update, not a second record.
    await addFcmToken({ token: "tok-1", serverUrl: "https://other.example.com", deviceId: "dev-2" });
    await addFcmToken({ token: "tok-2", serverUrl: "https://perch.example.com", deviceId: "dev-3" });
    expect(await fcmTokenCount()).toBe(2);
    expect(await hasFcmToken("dev-2")).toBe(true);
    expect(await hasFcmToken("dev-1")).toBe(false);
    expect(await hasFcmToken("dev-3")).toBe(true);

    const written = JSON.parse(await readFile(pushFile, "utf8")) as {
      fcmTokens: { token: string; serverUrl: string; deviceId: string; createdAt: number }[];
    };
    expect(written.fcmTokens).toHaveLength(2);
    expect(written.fcmTokens[0]).toMatchObject({
      token: "tok-1",
      serverUrl: "https://other.example.com",
      deviceId: "dev-2",
    });
    expect(typeof written.fcmTokens[0]!.createdAt).toBe("number");
  });

  it("removes tokens and no-ops on unknown ones", async () => {
    await removeFcmToken("tok-missing");
    expect(await fcmTokenCount()).toBe(2);
    await removeFcmToken("tok-1");
    expect(await fcmTokenCount()).toBe(1);
    expect(await hasFcmToken("dev-2")).toBe(false);
    expect(await hasFcmToken("dev-3")).toBe(true);
  });
});

// FCM fan-out (plans/android-app.md T1.4): sendToAll must reach native-only
// devices — zero web subscriptions — and prune only tokens FCM calls dead.
describe("FCM fan-out", () => {
  const pushFile = path.join(configHome, "perch", "push.json");

  beforeAll(async () => {
    // The store tests above leave "tok-2" behind; start from an empty
    // token list so the written-file assertions below are exact.
    await removeFcmToken("tok-2");
  });

  beforeEach(() => {
    sendFcmDataMock.mockReset();
    sendFcmDataMock.mockResolvedValue("sent");
  });

  it("delivers {title, body, pane, server} to every token with zero web subscriptions, pruning only dead ones", async () => {
    await addFcmToken({ token: "fcm-live", serverUrl: "https://a.example.com", deviceId: "dev-a" });
    await addFcmToken({ token: "fcm-dead", serverUrl: "https://b.example.com", deviceId: "dev-b" });
    await addFcmToken({ token: "fcm-failed", serverUrl: "https://c.example.com", deviceId: "dev-c" });
    sendFcmDataMock.mockImplementation(async (token: string) =>
      token === "fcm-dead" ? "dead" : token === "fcm-failed" ? "failed" : "sent",
    );

    // Zero web subscriptions throughout — notifyExtension is the path that
    // used to early-return on subscriptions.length === 0.
    await notifyExtension("w-fcm-1", "Build finished", "all green");

    expect(sendFcmDataMock).toHaveBeenCalledTimes(3);
    expect(sendFcmDataMock).toHaveBeenCalledWith("fcm-live", {
      title: "Build finished",
      body: "all green",
      pane: "w-fcm-1",
      server: "https://a.example.com",
    });
    expect(sendFcmDataMock).toHaveBeenCalledWith("fcm-dead", {
      title: "Build finished",
      body: "all green",
      pane: "w-fcm-1",
      server: "https://b.example.com",
    });
    expect(sendFcmDataMock).toHaveBeenCalledWith("fcm-failed", {
      title: "Build finished",
      body: "all green",
      pane: "w-fcm-1",
      server: "https://c.example.com",
    });

    // "dead" is pruned and persisted; "sent" and "failed" tokens stay.
    expect(await hasFcmToken("dev-b")).toBe(false);
    expect(await hasFcmToken("dev-a")).toBe(true);
    expect(await hasFcmToken("dev-c")).toBe(true);
    const written = JSON.parse(await readFile(pushFile, "utf8")) as {
      subscriptions: unknown[];
      fcmTokens: { token: string }[];
    };
    expect(written.subscriptions).toHaveLength(0);
    expect(written.fcmTokens.map((t) => t.token).sort()).toEqual(["fcm-failed", "fcm-live"]);
  });

  it("notifyBell also fans out to FCM tokens when no web subscriptions exist", async () => {
    await notifyBell("fcm-pane-bell");
    // Two tokens remain from the previous test — assert the bell-shaped
    // payload reached each of them.
    expect(sendFcmDataMock).toHaveBeenCalledWith("fcm-live", {
      title: "perch",
      body: "fcm-pane-bell is waiting for input",
      pane: "fcm-pane-bell",
      server: "https://a.example.com",
    });
    expect(sendFcmDataMock).toHaveBeenCalledWith("fcm-failed", expect.objectContaining({
      pane: "fcm-pane-bell",
      server: "https://c.example.com",
    }));
  });

  it("leaves tokens in place and resolves quietly when every send is skipped (no FCM env)", async () => {
    await addFcmToken({ token: "fcm-skip", serverUrl: "https://d.example.com", deviceId: "dev-d" });
    // Unconfigured credentials make the real sendFcmData resolve
    // "skipped" without any network call — same result the mock returns.
    sendFcmDataMock.mockResolvedValue("skipped");

    await expect(notifyBell("fcm-pane-skip")).resolves.toBeUndefined();

    expect(sendFcmDataMock).toHaveBeenCalledWith(
      "fcm-skip",
      expect.objectContaining({ server: "https://d.example.com", pane: "fcm-pane-skip" }),
    );
    expect(await hasFcmToken("dev-d")).toBe(true);
    expect(await hasFcmToken("dev-a")).toBe(true);
    expect(await hasFcmToken("dev-c")).toBe(true);
  });
});
