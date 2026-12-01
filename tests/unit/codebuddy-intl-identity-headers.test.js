import { describe, it, expect } from "vitest";
import { PROVIDERS } from "open-sse/config/providers.js";
import { getExecutor } from "open-sse/executors/index.js";

// CodeBuddy intl answers 403 {"code":11140,"msg":"request illegal"} with
// "Your account has been restricted due to unusual activity" when it decides a
// caller is a silent/bot client. This test locks the client-identity block that
// was added on 2026-12-01 to test that hypothesis, and keeps it a single-variable
// experiment: the UA and X-IDE-Type/Name must NOT switch to the CLI client,
// otherwise a change in the 11140 rate can no longer be attributed to this set.
//
// Protocol: docs/experiments/codebuddy-intl-11140.md
const EXPECTED = {
  "User-Agent": "IDE/2.108.1 CodeBuddy/2.108.1",
  "X-Product": "SaaS",
  "X-IDE-Type": "IDE",
  "X-IDE-Name": "IDE",
  "X-IDE-Version": "2.108.1",
  "X-Private-Data": "false",
  "X-Stainless-Runtime": "node",
  "X-Stainless-Runtime-Version": "v24.11.1",
  "X-Stainless-Lang": "js",
  "X-Stainless-Arch": "x64",
  "X-Stainless-Os": "Windows",
  "X-Stainless-Package-Version": "6.25.0",
  "X-Stainless-Helper-Method": "stream",
  "X-Stainless-Retry-Count": "0",
  "X-Agent-Intent": "craft",
  "X-Agent-Purpose": "conversation",
  "x-requested-with": "XMLHttpRequest",
  "x-codebuddy-request": "1",
};

function buildHeaders() {
  const executor = getExecutor("codebuddy-intl");
  return executor.buildHeaders(
    { accessToken: "TESTTOKEN", apiKey: null },
    true,
    PROVIDERS["codebuddy-intl"].baseUrl,
    "deepseek-v4.1-flash",
    {},
  );
}

describe("codebuddy-intl client identity headers", () => {
  it("declares the whole identity block in the provider registry", () => {
    expect(PROVIDERS["codebuddy-intl"].headers).toMatchObject(EXPECTED);
  });

  it("sends every identity header on the wire", () => {
    const headers = buildHeaders();
    for (const [key, value] of Object.entries(EXPECTED)) {
      const actual = headers[key] ?? headers[key.toLowerCase()];
      expect(actual, `missing ${key}`).toBe(value);
    }
  });

  it("keeps the IDE client claim so the experiment stays single-variable", () => {
    const headers = buildHeaders();
    expect(headers["User-Agent"]).toContain("IDE/");
    expect(headers["User-Agent"]).not.toContain("CLI/");
    expect(headers["X-IDE-Type"]).toBe("IDE");
    expect(headers["X-IDE-Name"]).toBe("IDE");
  });

  it("does not send device-fingerprint or telemetry payloads", () => {
    // Rejected on purpose: qimei36/machineId/telemetry replication (upstream
    // PR #3257) sends fabricated device data to a third-party anti-fraud system
    // from a gateway we do not control. See the experiment doc for the reasoning.
    const keys = Object.keys(buildHeaders()).map((k) => k.toLowerCase());
    for (const forbidden of ["qimei", "qimei36", "x-device-id", "x-machine-id", "x-telemetry"]) {
      expect(keys.some((k) => k.includes(forbidden)), `must not send ${forbidden}`).toBe(false);
    }
  });
});
