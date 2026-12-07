// FCM sender tests: credentials resolve from env (FILE preferred over
// inline JSON), sends hit the v1 messages:send endpoint with the expected
// shape, dead-token codes come back "dead" for the caller to prune, and
// credential/auth failures warn once then skip. google-auth-library is
// mocked wholesale; fetch is stubbed per test. Env vars are set before each
// dynamic import and vi.resetModules gives every test a fresh module
// instance (the warn-once latch is module state).
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

const authMock = vi.hoisted(() => ({
  token: "test-access-token" as string | null,
  tokenError: null as Error | null,
  tokenCalls: 0,
}));

vi.mock("google-auth-library", () => ({
  JWT: class {
    async getAccessToken() {
      authMock.tokenCalls++;
      if (authMock.tokenError) throw authMock.tokenError;
      return { token: authMock.token };
    }
  },
}));

const SERVICE_ACCOUNT = {
  project_id: "test-project",
  client_email: "perch@test.iam.gserviceaccount.com",
  private_key: "-----BEGIN PRIVATE KEY-----\nfake\n-----END PRIVATE KEY-----\n",
};

const tmp = await mkdtemp(path.join(tmpdir(), "perch-fcm-test-"));

async function loadFcm() {
  vi.resetModules();
  return import("./fcm.js");
}

function stubFetch(status = 200, body: unknown = { name: "projects/test-project/messages/1" }) {
  const fn = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => new Response(JSON.stringify(body), { status }));
  vi.stubGlobal("fetch", fn);
  return fn;
}

function fcmError(status: string, httpStatus: number, errorCode?: string) {
  return {
    error: {
      code: httpStatus,
      message: "boom",
      status,
      details: errorCode ? [{ "@type": "type.googleapis.com/google.firebase.fcm.v1.FcmError", errorCode }] : [],
    },
  };
}

beforeEach(async () => {
  // afterEach removes the whole temp dir, so recreate it for tests that
  // write a service-account file.
  await mkdir(tmp, { recursive: true });
  delete process.env.FCM_SERVICE_ACCOUNT_FILE;
  delete process.env.FCM_SERVICE_ACCOUNT_JSON;
  authMock.token = "test-access-token";
  authMock.tokenError = null;
  authMock.tokenCalls = 0;
});

afterEach(async () => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  await rm(tmp, { recursive: true, force: true });
});

describe("sendFcmData", () => {
  it("is a no-op when no credentials are configured", async () => {
    const fetchMock = stubFetch();
    const { sendFcmData } = await loadFcm();
    await expect(sendFcmData("tok", { title: "t" })).resolves.toBe("skipped");
    expect(fetchMock).not.toHaveBeenCalled();
    expect(authMock.tokenCalls).toBe(0);
  });

  it("prefers FCM_SERVICE_ACCOUNT_FILE over the inline JSON", async () => {
    const saFile = path.join(tmp, "sa.json");
    await writeFile(saFile, JSON.stringify({ ...SERVICE_ACCOUNT, project_id: "file-project" }));
    process.env.FCM_SERVICE_ACCOUNT_FILE = saFile;
    process.env.FCM_SERVICE_ACCOUNT_JSON = JSON.stringify({ ...SERVICE_ACCOUNT, project_id: "json-project" });

    const fetchMock = stubFetch();
    const { sendFcmData } = await loadFcm();
    await expect(sendFcmData("tok", { title: "t" })).resolves.toBe("sent");
    expect(fetchMock.mock.calls[0]![0]).toBe("https://fcm.googleapis.com/v1/projects/file-project/messages:send");
  });

  it("POSTs the v1 messages:send shape with stringified data and HIGH priority", async () => {
    process.env.FCM_SERVICE_ACCOUNT_JSON = JSON.stringify(SERVICE_ACCOUNT);
    const fetchMock = stubFetch();
    const { sendFcmData } = await loadFcm();

    await expect(sendFcmData("device-token", { title: "perch", pane: "w1", count: 3 })).resolves.toBe("sent");

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const call = fetchMock.mock.calls[0]!;
    expect(call[0]).toBe("https://fcm.googleapis.com/v1/projects/test-project/messages:send");
    const init = call[1]!;
    expect(init.method).toBe("POST");
    expect((init.headers as Record<string, string>).authorization).toBe("Bearer test-access-token");
    const body = JSON.parse(init.body as string);
    expect(body).toEqual({
      message: {
        token: "device-token",
        data: { title: "perch", pane: "w1", count: "3" },
        android: { priority: "HIGH" },
      },
    });
  });

  it("reports dead tokens for UNREGISTERED / NOT_FOUND", async () => {
    process.env.FCM_SERVICE_ACCOUNT_JSON = JSON.stringify(SERVICE_ACCOUNT);
    const { sendFcmData } = await loadFcm();

    for (const [status, httpStatus, errorCode] of [
      ["NOT_FOUND", 404, "UNREGISTERED"],
      ["NOT_FOUND", 404, undefined],
    ] as const) {
      vi.stubGlobal(
        "fetch",
        vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => new Response(JSON.stringify(fcmError(status, httpStatus, errorCode)), { status: httpStatus })),
      );
      await expect(sendFcmData("tok", {})).resolves.toBe("dead");
    }
  });

  it("treats INVALID_ARGUMENT as a failed message, not a dead token", async () => {
    // FCM returns INVALID_ARGUMENT for an oversized or malformed message too;
    // the same payload goes to every token, so pruning on it would drop
    // every registered device at once.
    process.env.FCM_SERVICE_ACCOUNT_JSON = JSON.stringify(SERVICE_ACCOUNT);
    const { sendFcmData } = await loadFcm();
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(fcmError("INVALID_ARGUMENT", 400)), { status: 400 })));
    await expect(sendFcmData("tok", {})).resolves.toBe("failed");
  });

  it("shortens long text fields so the payload stays under FCM's 4 KB limit", async () => {
    process.env.FCM_SERVICE_ACCOUNT_JSON = JSON.stringify(SERVICE_ACCOUNT);
    const fetchMock = stubFetch();
    const { sendFcmData } = await loadFcm();

    await sendFcmData("tok", { title: "perch", body: "x".repeat(5000) });
    const body = JSON.parse(fetchMock.mock.calls[0]![1]!.body as string);
    expect(body.message.data.title).toBe("perch");
    expect(body.message.data.body.length).toBe(1000);
    expect(body.message.data.body.endsWith("…")).toBe(true);
  });

  it("warns once and skips future sends when credentials can't mint a token", async () => {
    process.env.FCM_SERVICE_ACCOUNT_JSON = JSON.stringify(SERVICE_ACCOUNT);
    authMock.tokenError = new Error("invalid_grant");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const fetchMock = stubFetch();
    const { sendFcmData } = await loadFcm();

    await expect(sendFcmData("tok", {})).resolves.toBe("skipped");
    await expect(sendFcmData("tok", {})).resolves.toBe("skipped");

    expect(warn).toHaveBeenCalledTimes(1);
    expect(fetchMock).not.toHaveBeenCalled();
    // The bad credential set is latched — no second token-mint attempt.
    expect(authMock.tokenCalls).toBe(1);
  });

  it("treats a malformed inline credential as a bad config, not a crash", async () => {
    process.env.FCM_SERVICE_ACCOUNT_JSON = "{not json";
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const fetchMock = stubFetch();
    const { sendFcmData } = await loadFcm();

    await expect(sendFcmData("tok", {})).resolves.toBe("skipped");
    expect(fetchMock).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it("marks the config bad when FCM rejects the bearer token", async () => {
    process.env.FCM_SERVICE_ACCOUNT_JSON = JSON.stringify(SERVICE_ACCOUNT);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { sendFcmData } = await loadFcm();

    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(fcmError("UNAUTHENTICATED", 401)), { status: 401 })));
    await expect(sendFcmData("tok", {})).resolves.toBe("skipped");
    // Latched: the next send doesn't even reach fetch.
    await expect(sendFcmData("tok", {})).resolves.toBe("skipped");
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it("retries a credential set that failed auth once the retry window passes", async () => {
    process.env.FCM_SERVICE_ACCOUNT_JSON = JSON.stringify(SERVICE_ACCOUNT);
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const now = vi.spyOn(Date, "now").mockReturnValue(1_000_000);
    const { sendFcmData } = await loadFcm();

    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(fcmError("PERMISSION_DENIED", 403)), { status: 403 })));
    await expect(sendFcmData("tok", {})).resolves.toBe("skipped");

    // The cause was fixed outside Perch (e.g. the FCM role granted).
    const fetchMock = stubFetch();
    now.mockReturnValue(1_000_000 + 60_000);
    await expect(sendFcmData("tok", {})).resolves.toBe("skipped");
    expect(fetchMock).not.toHaveBeenCalled();

    now.mockReturnValue(1_000_000 + 11 * 60_000);
    await expect(sendFcmData("tok", {})).resolves.toBe("sent");
  });

  it("warns again for a different credential problem", async () => {
    process.env.FCM_SERVICE_ACCOUNT_JSON = "{not json";
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { sendFcmData } = await loadFcm();

    await sendFcmData("tok", {});
    process.env.FCM_SERVICE_ACCOUNT_JSON = JSON.stringify({ project_id: "p" });
    await sendFcmData("tok", {});
    expect(warn).toHaveBeenCalledTimes(2);
  });
});
