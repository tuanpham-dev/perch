import { describe, expect, it, vi } from "vitest";
import {
  getNativeBridge,
  parseNativeNotificationState,
  type NativeBridge,
} from "./nativeApp";

// A minimal stand-in for PerchBridge.kt's JavascriptInterface: every method
// returns a JSON string.
function fakeScope(overrides: Partial<Record<string, unknown>> = {}): unknown {
  const bridge = {
    deviceId: () => "device-123",
    notificationsEnabled: () => JSON.stringify({ enabled: true, serverUrl: "https://perch.example" }),
    setNotificationsEnabled: (value: string) => JSON.stringify({ ok: true, value }),
    ...overrides,
  };
  return { perchNative: bridge };
}

describe("getNativeBridge", () => {
  it("returns null outside the app", () => {
    expect(getNativeBridge(globalThis)).toBeNull();
    expect(getNativeBridge({})).toBeNull();
    expect(getNativeBridge(null)).toBeNull();
  });

  it("returns null for a malformed or partial bridge", () => {
    expect(getNativeBridge({ perchNative: "nope" })).toBeNull();
    expect(getNativeBridge({ perchNative: { deviceId: () => "x" } })).toBeNull();
    expect(
      getNativeBridge({
        perchNative: {
          deviceId: () => "x",
          notificationsEnabled: () => "{}",
          // setNotificationsEnabled missing
        },
      }),
    ).toBeNull();
  });

  it("exposes the bridge methods", () => {
    const bridge = getNativeBridge(fakeScope());
    expect(bridge).not.toBeNull();
    expect(bridge!.deviceId()).toBe("device-123");
    expect(bridge!.notificationsEnabled()).toBe(
      JSON.stringify({ enabled: true, serverUrl: "https://perch.example" }),
    );
  });

  it("keeps the bridge object as the method receiver", () => {
    const scope = {
      perchNative: {
        prefix: "perch",
        deviceId() {
          return `${this.prefix}-device`;
        },
        notificationsEnabled: () => "{}",
        setNotificationsEnabled: () => "{}",
      },
    };
    expect(getNativeBridge(scope)!.deviceId()).toBe("perch-device");
  });

  it("stringifies the boolean toggle for the JavaBridge signature", () => {
    const set = vi.fn((value: string) => JSON.stringify({ ok: true, value }));
    const bridge: NativeBridge = getNativeBridge(
      fakeScope({ setNotificationsEnabled: set }),
    )!;

    bridge.setNotificationsEnabled(true);
    bridge.setNotificationsEnabled(false);

    expect(set).toHaveBeenNthCalledWith(1, "true");
    expect(set).toHaveBeenNthCalledWith(2, "false");
  });
});

describe("parseNativeNotificationState", () => {
  it("parses the native shape", () => {
    expect(
      parseNativeNotificationState('{"enabled":true,"serverUrl":"https://perch.example"}'),
    ).toEqual({ enabled: true, serverUrl: "https://perch.example" });
    expect(parseNativeNotificationState('{"enabled":false,"serverUrl":null}')).toEqual({
      enabled: false,
      serverUrl: null,
    });
  });

  it("treats a missing/blank server URL as no active server", () => {
    expect(parseNativeNotificationState('{"enabled":false}')).toEqual({
      enabled: false,
      serverUrl: null,
    });
    expect(parseNativeNotificationState('{"enabled":false,"serverUrl":""}')).toEqual({
      enabled: false,
      serverUrl: null,
    });
  });

  it("returns null instead of throwing on bad output", () => {
    expect(parseNativeNotificationState("not json")).toBeNull();
    expect(parseNativeNotificationState("")).toBeNull();
    expect(parseNativeNotificationState(null)).toBeNull();
    expect(parseNativeNotificationState({ enabled: true })).toBeNull();
    expect(parseNativeNotificationState('{"serverUrl":"https://perch.example"}')).toBeNull();
    expect(parseNativeNotificationState('{"enabled":"yes"}')).toBeNull();
  });
});
