// OpenAI-compatible error types mapping (client-facing)
export const ERROR_TYPES = {
  400: { type: "invalid_request_error", code: "bad_request" },
  401: { type: "authentication_error", code: "invalid_api_key" },
  402: { type: "billing_error", code: "payment_required" },
  403: { type: "permission_error", code: "insufficient_quota" },
  404: { type: "invalid_request_error", code: "model_not_found" },
  406: { type: "invalid_request_error", code: "model_not_supported" },
  429: { type: "rate_limit_error", code: "rate_limit_exceeded" },
  500: { type: "server_error", code: "internal_server_error" },
  502: { type: "server_error", code: "bad_gateway" },
  503: { type: "server_error", code: "service_unavailable" },
  504: { type: "server_error", code: "gateway_timeout" }
};

// Default error messages per status code (client-facing)
export const DEFAULT_ERROR_MESSAGES = {
  400: "Bad request",
  401: "Invalid API key provided",
  402: "Payment required",
  403: "You exceeded your current quota",
  404: "Model not found",
  406: "Model not supported",
  429: "Rate limit exceeded",
  500: "Internal server error",
  502: "Bad gateway - upstream provider error",
  503: "Service temporarily unavailable",
  504: "Gateway timeout"
};

// Exponential backoff config for rate limits
export const BACKOFF_CONFIG = {
  base: 2000,
  max: 5 * 60 * 1000,
  maxLevel: 15
};

// Default cooldown for transient/unknown errors
export const TRANSIENT_COOLDOWN_MS = 30 * 1000;

// Hard cap for provider-reported rate limit cooldown (e.g. codex resets_at can be 5-6h)
export const MAX_RATE_LIMIT_COOLDOWN_MS = 30 * 60 * 1000;

// Cooldown durations (ms)
const COOLDOWN = {
  long: 2 * 60 * 1000,
  short: 5 * 1000,
};

/**
 * Unified error classification rules.
 * Checked top-to-bottom: text rules first (by order), then status rules.
 * Each rule: { text?, status?, cooldownMs?, backoff?, scope? }
 *   - text: substring match (case-insensitive) on error message
 *   - status: HTTP status code match
 *   - cooldownMs: fixed cooldown duration
 *   - backoff: true = use exponential backoff (rate limit)
 *   - scope: "account" = lock every model on this connection, not just the one
 *     that failed. Only for failures that live on the credential itself.
 */
export const ERROR_RULES = [
  // --- Text-based rules (checked first, order = priority) ---
  { provider: "codex", text: "model is not supported when using codex with a chatgpt account", cooldownMs: MAX_RATE_LIMIT_COOLDOWN_MS },
  // NVIDIA NIM returns 400 with "degraded" when specific model cluster is unhealthy.
  // Lock only the degraded model (modelScoped: true) without locking the API key.
  { provider: "nvidia", text: "degraded", cooldownMs: 15 * 60 * 1000, modelScoped: true },
  { text: "no credentials",           cooldownMs: COOLDOWN.long },
  { text: "request not allowed",      cooldownMs: COOLDOWN.short },
  { text: "improperly formed request", cooldownMs: COOLDOWN.long },
  { text: "rate limit",               backoff: true },
  { text: "too many requests",        backoff: true },
  { text: "quota exceeded",           backoff: true },
  { text: "insufficient credit",      backoff: true },
  { text: "credit balance is too low", backoff: true },
  { text: "capacity",                 backoff: true },
  { text: "overloaded",               backoff: true },

  // CodeBuddy intl answers 403 {"code":11140,"msg":"request illegal"} carrying
  // displayMsg "Your account has been restricted due to unusual activity" — an
  // account restriction, not a per-request rejection. Observed 2026-11-30..12-01:
  // nine connections entered this state and none recorded another success inside
  // the observation window, so the generic 120s 403 account lock retried them far
  // too early. Matched on the numeric code so 400/11128 channel-verification
  // blocks (a body-shape problem, not a ban) keep their 120s cooldown.
  // ponytail: fixed 30 min; revisit when a 11140 restriction is observed to lift.
  { provider: "codebuddy-intl", text: "11140", cooldownMs: 30 * 60 * 1000, scope: "account" },

  // --- Status-based rules (fallback when text doesn't match) ---
  // 401/403 describe the credential, not the model: a rejected key, a revoked
  // grant, an exhausted plan or an account ban answers the same way for every
  // model. Locking only the model that happened to fail leaves the account first
  // in the rotation, so each request pays the upstream round-trip before failing
  // over. scope:"account" makes the lock cover the whole connection.
  { status: 401, cooldownMs: COOLDOWN.long, scope: "account" },
  { status: 402, cooldownMs: COOLDOWN.long },
  { status: 403, cooldownMs: COOLDOWN.long, scope: "account" },
  { status: 404, cooldownMs: COOLDOWN.long },
  { status: 429, backoff: true },

  // --- Post-status provider-scoped text rules ---
  // Placed after status rules so account-scoped statuses keep their own cooldown
  // rather than hitting this rule. Matches codebuddy-intl 400 11128 WAF blocks.
  // ponytail: fixed 120s cooldown, upgrade to IP-scoped backoff if upstream block frequency spikes
  { provider: "codebuddy-intl", text: "request illegal", cooldownMs: COOLDOWN.long },
  // FreePI informational errors — not a model/account failure. Locking the model
  // here would needlessly pull the only FreePI connection out of rotation.
  { provider: "freepi", text: "belongs to another free-pi account", cooldownMs: 0, lock: false },
  { provider: "freepi", text: "model_requires_credits", cooldownMs: 0, lock: false },
];

// Text fragments (from the rules above) that identify an upstream failure when it
// appears inside a 200/SSE payload instead of a proper HTTP error status. Some
// gateways (e.g. AgentRouter token rate limit) deliver errors this way.
export const FALLBACK_TEXT_PATTERNS = ERROR_RULES.filter(r => r.text && !r.provider).map(r => r.text);

// Backward compat: COOLDOWN_MS object (used by index.js re-export)
export const COOLDOWN_MS = {
  unauthorized: COOLDOWN.long,
  paymentRequired: COOLDOWN.long,
  notFound: COOLDOWN.long,
  transient: TRANSIENT_COOLDOWN_MS,
  requestNotAllowed: COOLDOWN.short,
};
