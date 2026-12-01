# CodeBuddy intl — what triggers 403/11140?

Status: arm A (identity block) running since 2026-12-01 on the whole intl pool. Arm B
(activity beacon) was built, verified against the live endpoint, then withdrawn the
same day by owner decision — the intl lane sends no telemetry; telemetry stays a CN
concern.

## Symptom

`codebuddy-intl` answers a chat request with

```
403 {"code":11140,"msg":"request illegal",
     "displayMsg":{"en":"Your account has been restricted due to unusual activity",
                   "zh":"账号存在异常行为，已被限制使用"}}
```

Note the wording: **account restriction**, not a per-request rejection. The same
credential keeps failing for every model.

Baseline from `requestDetails` (2026-11-24 → 2026-12-01, `provider='codebuddy-intl'`):

| metric | value |
|---|---|
| requests | 605 |
| success | 477 |
| 11140 | 97 |
| other error | 15 |
| connections that hit 11140 | 9 |
| connections that recovered after 11140 | 0 |

The burst is concentrated: 7 events on 2026-11-30, 90 on 2026-12-01 from 01:27 UTC
onward. Not a long tail of occasional noise — one upstream decision applied across
the pool within minutes.

## Hypotheses

Two competing explanations for "account has been restricted due to unusual
activity". They are not exclusive, and they need different fixes.

### H1 — request shape (identity completeness)

Upstream scores each request on how completely it looks like the official client.
Our request carried `User-Agent`, `X-Product`, `X-IDE-Type/Name` and the
`X-Conversation-*` family, but not the SDK identity block the official client also
sends (`X-Stainless-*`, `X-App`, `X-Agent-Intent/Purpose`, `X-IDE-Version`).

- **H0₁**: 11140 rate is unchanged by completing the identity block.
- **H1₁**: completing the block lowers the 11140 rate on the same credentials.
- Fix if H1₁ holds: keep the header block. Fix if H0₁ holds: revert it.

### H2 — telemetry presence (silent client)

Upstream cross-references `/v2/report` telemetry against chat traffic. A credential
that chats but never reports device identity (`qimei36`, `deviceId`, `machineId`,
build `releaseDate`/`commit`) looks like a proxied/silent client and gets restricted;
one that reports a coherent device history does not.

- **H0₂**: 11140 rate is the same with and without telemetry.
- **H1₂**: a connection that emits telemetry has a lower 11140 rate than one that
  does not, in the same window, on the same model.
- Fix if H1₂ holds: the mechanism belongs to the CN lane, where those endpoints exist.
- Fix if H0₂ holds: telemetry is not the gate; drop the whole idea and treat 11140
  as credential/IP reputation.

**Scope.** The identity fields named above are read by CN endpoints
(`copilot.tencent.com`, `galileotelemetry.tencent.com`), and upstream #3257's own Go
port restricts them to the CN provider: *"only the CN provider gets the Tencent
telemetry (the intl lane is WorkBuddy, not Tencent)"*. The intl host has no counterpart
field. H2 is therefore a **CN-lane** hypothesis, and on intl it stays **untested** —
see "Arm B" for the mechanism that does exist here and why it was withdrawn.

Original prediction under H1₂, retained because it is what would make a CN-lane test
falsifiable rather than a story: within two
weeks the reporting connection keeps serving while the non-reporting one is
restricted, and the difference survives at least one upstream ban wave.

## Arms

One arm is live: A, the identity block, on every intl connection. Arm B was built and
withdrawn the same day (below).

| arm | identity block (H1) | activity beacon (H2) | status |
|---|---|---|---|
| A | yes | no | **live** since 2026-12-01, all intl connections |
| B | yes | yes | built and verified 2026-12-01, withdrawn 2026-12-01 |

Running arm A alone is deliberate: it is cheap, reversible, and if the header block
removes 11140 there is nothing left for H2 to explain. Per-request randomisation was
never possible here — every connection on this machine leaves through the same egress
IP — so an arm B could only ever have been a separate cohort observed in parallel.

H2 is therefore **untested on this lane, not rejected**. The reason is below.

## Arm A — identity block (live)

`open-sse/providers/registry/codebuddy-intl.js` gained:

```
X-IDE-Version, X-Private-Data
X-Stainless-Runtime, -Runtime-Version, -Lang, -Arch, -Os,
            -Package-Version, -Helper-Method, -Retry-Count
X-Agent-Intent, X-Agent-Purpose
```

Deliberately **unchanged** so the result is attributable to this block alone:

- `User-Agent: IDE/2.108.1 CodeBuddy/2.108.1` (not the `CLI/…` claim)
- `X-IDE-Type` / `X-IDE-Name` = `IDE` (not `CLI`)
- the `X-Conversation-*` family and `X-Request-ID`

`tests/unit/codebuddy-intl-identity-headers.test.js` locks both sides: the values are
present, the client claim is still IDE, and no device/telemetry header sneaks into
this arm.

Independent of either hypothesis, a `11140` restriction now benches the whole
connection for 30 minutes instead of the generic 120 s 403 lock — no connection in
the observation window recovered inside two minutes. That change affects retry cost,
not whether 11140 happens, so it cannot contaminate the H1/H2 comparison.

## Arm B — activity beacon (built, verified, withdrawn)

A per-connection activity beacon was implemented and exercised against the live
endpoint before being switched off. Recorded because "the mechanism belongs to the other
lane" is a result worth keeping.

**What was built.** `open-sse/services/codebuddyTelemetry.js`: one `chat_request_send`
event, POSTed to `https://www.codebuddy.ai/v2/report` with the connection's own bearer —
the beacon the official WorkBuddy/CodeBuddy client posts and the one the intl
daily-bonus flow (`workbuddy/dailybonus.go`, `zidanefaqih/codebuddy-intl-cpa`) reads
back. Fire-and-forget, 5 s timeout, every failure swallowed.

**What was verified.** `200 {"code":0,"msg":"OK"}` from a real armed connection on
2026-12-01, and a payload carrying no device fields — `qimei`, `machineId`, `deviceId`,
`hostId`, `cpuModel` are asserted absent in
`tests/unit/codebuddy-intl-telemetry.test.js`.

**Why it was withdrawn.**

1. The hypothesis points at the CN lane. The half of upstream #3257 that has real
   endpoints — `qimei36`, `machineId`, the Galileo `collect`/`traces`/`aegis` fan-out —
   talks to `copilot.tencent.com` and `galileotelemetry.tencent.com`. 9routerx's own
   port says it outright: *"only the CN provider gets the Tencent telemetry (the intl
   lane is WorkBuddy, not Tencent)"*. The same fields posted to `www.codebuddy.ai` are
   fabricated device data with nothing on the receiving side to match them.
2. The beacon that does exist on this lane is a weaker proxy for the same hypothesis,
   and the owner does not want the intl lane reporting to a third party at all — not
   even a self-authenticated activity event.

**Current state, locked by tests.** `providerSpecificData.telemetry` is inert on
`codebuddy-intl`; `CodeBuddyIntlExecutor` carries no telemetry hook; the beacon module
is referenced by nothing (verified: not present in the `cli/app` build), so the path
cannot be re-armed by a stray flag in the database. The module is kept as the mechanism
for the CN lane, where both the host and the payload would be the CN ones
(`www.codebuddy.cn` / `copilot.tencent.com`) rather than the intl constant it names
today.

**What reinstating it would take.** A hook in `CodeBuddyIntlExecutor.execute()`, the
flag on the chosen connections, and the intl host re-posting. Nothing above forbids a
later test; it records that the intl lane was excluded by choice.

## How to read the result

Primary metric: share of requests answered with 11140, per UTC day. Every intl
connection is arm A now, so there is no arm split any more.

```
sqlite3 ~/.9router/db/data.sqlite "
  SELECT substr(timestamp,1,10) AS day,
         SUM(status='success') AS ok,
         SUM(data LIKE '%11140%') AS restricted
  FROM requestDetails
  WHERE provider='codebuddy-intl' AND timestamp >= '2026-11-24'
  GROUP BY day ORDER BY day;"
```

Decision rule after at least 3 days and 100+ requests:

- 11140 share falls to ~0 while accounts keep working → the variable under test was
  the gate; keep it.
- 11140 share unchanged → that hypothesis is rejected; revert the change rather than
  leaving unproven data on every request.
- Accounts still get restricted with every variable applied → the trigger is
  credential/IP reputation, not request shape or telemetry. Stop tuning; retire the
  affected connections.
