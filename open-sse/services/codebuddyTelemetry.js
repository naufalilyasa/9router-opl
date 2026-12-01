// CodeBuddy activity beacon — mechanism kept for the CN lane, NOT wired into the
// intl executor. Decision 2026-12-01: the intl lane (`codebuddy-intl`,
// www.codebuddy.ai / WorkBuddy) sends no telemetry at all; `providerSpecificData
// .telemetry` is inert there. See docs/experiments/codebuddy-intl-11140.md.
//
// Background: the hypothesis was that upstream cross-references chat traffic with
// the activity reports the official client posts, and restricts a credential that
// chats but never reports as a silent / proxied client (403 {"code":11140,
// "msg":"request illegal"} carrying "Your account has been restricted due to
// unusual activity"). That hypothesis is a CN-lane question: the device-fingerprint
// half of upstream PR #3257 (`qimei36`, `machineId`, the Galileo
// report/collect/traces fan-out) talks to copilot.tencent.com and
// galileotelemetry.tencent.com, which the intl host does not have.
//
// What this module sends: one `chat_request_send` event, to the growth endpoint on
// the host the chat gateway lives on, authenticated with the connection's own
// bearer. Nothing device-shaped is in the payload.
//
// If the CN lane ever uses it, the caller supplies the CN host; the constant below
// names the intl host and must not be reused there as-is.
//
// Fail-open by contract: every entry point swallows its own errors and resolves.
// The caller never awaits this on the request path.

import { randomUUID } from "node:crypto";
import {
  CODEBUDDY_INTL_REPORT_URL,
  CODEBUDDY_TELEMETRY_INPUT_LENGTH,
  CODEBUDDY_TELEMETRY_MODEL,
  CODEBUDDY_TELEMETRY_TIMEOUT_MS,
} from "../config/codebuddyShared.js";

/**
 * Per-connection opt-in. Nothing is sent unless the connection itself carries
 * `providerSpecificData.telemetry === "on"`, so one arm of the experiment can be
 * armed without the rest of the pool reporting.
 */
export function isCodeBuddyTelemetryEnabled(credentials) {
  const flag = credentials?.providerSpecificData?.telemetry;
  return flag === "on" || flag === true;
}

// `sub` is the user id the gateway already trusts on chat requests (it becomes
// X-User-Id there). Best-effort: an opaque or non-JWT bearer yields "".
function userIdFromToken(token) {
  if (typeof token !== "string" || !token) return "";
  const parts = token.split(".");
  if (parts.length < 2) return "";
  try {
    const payload = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"));
    return typeof payload?.sub === "string" ? payload.sub.trim() : "";
  } catch {
    return "";
  }
}

/**
 * One `chat_request_send` entry, matching the field set the official client
 * posts. Model fields are the fixed "experience this model" pair rather than the
 * model the caller happens to be using, because upstream judges that task from
 * these fields and a per-request model would describe a task that did not happen.
 */
export function buildChatActivityEvent({ credentials, timestamp = Date.now() } = {}) {
  const id = randomUUID();
  return {
    eventCode: "chat_request_send",
    timestamp,
    mode: "craft",
    conversationId: id,
    requestId: id,
    inputLength: CODEBUDDY_TELEMETRY_INPUT_LENGTH,
    requestModelId: CODEBUDDY_TELEMETRY_MODEL.id,
    requestModelName: CODEBUDDY_TELEMETRY_MODEL.name,
    mentionContexts: [],
    knowledgeId: [],
    knowledgeName: [],
    presentAt: timestamp,
    rootRequestId: id,
    parentConversationId: id,
    agentName: "default",
    agentType: "conversation",
    userId: userIdFromToken(credentials?.accessToken),
  };
}

/**
 * POST the beacon. Returns a promise that always resolves (never rejects) so a
 * caller can fire it and forget it. `fetchImpl` exists for tests; the default is
 * the (proxy-patched) global fetch.
 */
export function reportChatActivity({ credentials, fetchImpl = globalThis.fetch, timestamp = Date.now() } = {}) {
  try {
    if (!isCodeBuddyTelemetryEnabled(credentials)) return Promise.resolve(false);
    const token = typeof credentials?.accessToken === "string" ? credentials.accessToken.trim() : "";
    if (!token || typeof fetchImpl !== "function") return Promise.resolve(false);

    const body = JSON.stringify([buildChatActivityEvent({ credentials, timestamp })]);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), CODEBUDDY_TELEMETRY_TIMEOUT_MS);
    // A beacon must never hold the process open during shutdown.
    timer.unref?.();

    return fetchImpl(CODEBUDDY_INTL_REPORT_URL, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/json",
        "Content-Type": "application/json",
        "X-Domain": "www.codebuddy.ai",
      },
      body,
      signal: controller.signal,
    })
      .then(() => true)
      .catch(() => false)
      .finally(() => clearTimeout(timer));
  } catch {
    return Promise.resolve(false);
  }
}
