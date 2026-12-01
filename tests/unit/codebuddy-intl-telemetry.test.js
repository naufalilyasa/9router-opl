import { afterEach, describe, expect, it, vi } from "vitest";
import {
  buildChatActivityEvent,
  isCodeBuddyTelemetryEnabled,
  reportChatActivity,
} from "open-sse/services/codebuddyTelemetry.js";
import { CODEBUDDY_INTL_REPORT_URL } from "open-sse/config/codebuddyShared.js";
import { CodeBuddyIntlExecutor } from "open-sse/executors/codebuddy-intl.js";
import { DefaultExecutor } from "open-sse/executors/default.js";

// The activity beacon for codebuddy, kept for the CN lane and deliberately NOT
// wired into the intl executor (decision 2026-12-01). The point of these tests is
// that it is (a) off unless one connection asks for it, (b) fire-and-forget, (c)
// free of device-fingerprint data, and (d) unreachable from the intl chat path
// even when a connection still carries the flag.

function jwt(claims) {
  const enc = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
  return `${enc({ alg: "none" })}.${enc(claims)}.sig`;
}

const CREDS = {
  accessToken: jwt({ sub: "user-123" }),
  providerSpecificData: { telemetry: "on" },
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe("telemetry opt-in", () => {
  it("is off when the connection carries no flag", () => {
    expect(isCodeBuddyTelemetryEnabled({ accessToken: "t" })).toBe(false);
    expect(isCodeBuddyTelemetryEnabled({ accessToken: "t", providerSpecificData: {} })).toBe(false);
    expect(isCodeBuddyTelemetryEnabled({ providerSpecificData: { telemetry: "off" } })).toBe(false);
    expect(isCodeBuddyTelemetryEnabled(null)).toBe(false);
  });

  it("is on for the explicit per-connection opt-in only", () => {
    expect(isCodeBuddyTelemetryEnabled({ providerSpecificData: { telemetry: "on" } })).toBe(true);
    expect(isCodeBuddyTelemetryEnabled({ providerSpecificData: { telemetry: true } })).toBe(true);
  });
});

describe("reportChatActivity", () => {
  it("sends nothing when the connection is not flagged", async () => {
    const fetchImpl = vi.fn();
    await expect(reportChatActivity({ credentials: { accessToken: "t" }, fetchImpl })).resolves.toBe(false);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("sends nothing without a usable bearer", async () => {
    const fetchImpl = vi.fn();
    await expect(reportChatActivity({ credentials: { providerSpecificData: { telemetry: "on" } }, fetchImpl }))
      .resolves.toBe(false);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("posts one chat_request_send event to the growth endpoint", async () => {
    const fetchImpl = vi.fn().mockResolvedValue({ ok: true });
    await expect(reportChatActivity({ credentials: CREDS, fetchImpl, timestamp: 1700000000000 }))
      .resolves.toBe(true);

    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [url, init] = fetchImpl.mock.calls[0];
    expect(url).toBe(CODEBUDDY_INTL_REPORT_URL);
    expect(init.method).toBe("POST");
    expect(init.headers.Authorization).toBe(`Bearer ${CREDS.accessToken}`);
    expect(init.headers["X-Domain"]).toBe("www.codebuddy.ai");

    const events = JSON.parse(init.body);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      eventCode: "chat_request_send",
      timestamp: 1700000000000,
      mode: "craft",
      userId: "user-123",
      agentType: "conversation",
      requestModelId: "deepseek-v4-flash",
      requestModelName: "DeepSeek V4 Flash",
      mentionContexts: [],
      knowledgeId: [],
      knowledgeName: [],
    });
    expect(events[0].conversationId).toBe(events[0].requestId);
    expect(events[0].rootRequestId).toBe(events[0].conversationId);
  });

  it("never rejects when the upstream call fails", async () => {
    const fetchImpl = vi.fn().mockRejectedValue(new Error("network down"));
    await expect(reportChatActivity({ credentials: CREDS, fetchImpl })).resolves.toBe(false);
  });

  it("never rejects when the fetch implementation throws synchronously", async () => {
    const fetchImpl = vi.fn(() => { throw new Error("boom"); });
    await expect(reportChatActivity({ credentials: CREDS, fetchImpl })).resolves.toBe(false);
  });

  it("carries no device-fingerprint fields", () => {
    const event = buildChatActivityEvent({ credentials: CREDS });
    const serialized = JSON.stringify(event).toLowerCase();
    for (const forbidden of ["qimei", "machineid", "deviceid", "hostid", "vcsrepo", "cpumodel"]) {
      expect(serialized.includes(forbidden), `must not send ${forbidden}`).toBe(false);
    }
  });
});

describe("CodeBuddyIntlExecutor has no telemetry hook", () => {
  // Decision 2026-12-01: the intl lane sends no telemetry. The flag is inert on
  // this provider, so a connection left with `telemetry: "on"` in the DB after a
  // reverted experiment still cannot reach the network.
  it("never reaches the report endpoint, even for a connection explicitly flagged", async () => {
    vi.spyOn(DefaultExecutor.prototype, "execute").mockResolvedValue({ ok: true });
    const fetchImpl = vi.fn();
    vi.stubGlobal("fetch", fetchImpl);

    await new CodeBuddyIntlExecutor().execute({
      model: "deepseek-v4.1-flash",
      body: {},
      stream: true,
      credentials: CREDS,
    });

    expect(fetchImpl).not.toHaveBeenCalled();
  });
});
