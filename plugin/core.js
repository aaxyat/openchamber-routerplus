// Shared settings, key, catalog, and RouterPlus API logic for both halves of
// the RouterPlus extension (host service and OpenCode plugin).

import {
  chmodSync,
  mkdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs"
import { homedir } from "node:os"
import { dirname, join } from "node:path"

export const PROVIDER_ID = "routerplus"
export const PROVIDER_NAME = "RouterPlus"
// RouterPlus Pass covers this model only; every other catalog model needs
// account credit. There is no entitlement endpoint, so this is the one id
// the gateway's admission error names for Pass-only balances.
export const PASS_MODEL_ID = "deepseek/deepseek-v4.1-flash-1214"
export const MODEL_SCOPES = ["pass", "all"]
export const API_BASE_DEFAULT = "https://api.routerplus.com/v1"
export const CATALOG_URL_DEFAULT = "https://app.routerplus.com/api/models.json"
export const SETTINGS_VERSION = 1
export const CACHE_TTL_MS = 6 * 60 * 60 * 1000
export const SERVICE_TIMEOUT_MS = 7000
export const PLUGIN_TIMEOUT_MS = 3500
export const DEFAULT_CONTEXT_LIMIT = 128000
// RouterPlus docs: when a model declares no maximum output, the maximum is 32,768.
export const DEFAULT_OUTPUT_LIMIT = 32768

export function pathsForHome(home = homedir()) {
  const configDir = join(home, ".config", "opencode")
  const cacheDir = join(home, ".cache", "routerplus")
  return {
    configDir,
    settingsPath: join(configDir, "routerplus.json"),
    keyPath: join(configDir, "routerplus-key"),
    cacheDir,
    cachePath: join(cacheDir, "catalog.json"),
  }
}

export const PATHS = pathsForHome()
export const SETTINGS_PATH = PATHS.settingsPath
export const KEY_PATH = PATHS.keyPath
export const CACHE_DIR = PATHS.cacheDir
export const CACHE_PATH = PATHS.cachePath
export const BUNDLED_CATALOG_PATH = new URL("./models.json", import.meta.url)

function atomicWrite(path, text, mode = 0o600) {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
  const temp = `${path}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`
  writeFileSync(temp, text, { mode })
  chmodSync(temp, mode)
  renameSync(temp, path)
  chmodSync(path, mode)
}

// ---------------------------------------------------------------------------
// Settings (~/.config/opencode/routerplus.json) — non-secret, mode 600.

export function emptySettings() {
  return { version: SETTINGS_VERSION, hiddenModels: [], modelScope: "pass" }
}

export function normalizeSettings(parsed) {
  const settings = emptySettings()
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return settings
  const list = Array.isArray(parsed.hiddenModels) ? parsed.hiddenModels : []
  settings.hiddenModels = [
    ...new Set(list.filter((id) => typeof id === "string" && id.trim()).map((id) => id.trim())),
  ].sort()
  settings.modelScope = parsed.modelScope === "all" ? "all" : "pass"
  return settings
}

// Which catalog chat models the OpenCode provider exposes.
// - "pass" (default): only PASS_MODEL_ID, because a Pass key with $0 credit
//   gets 429 insufficient_quota for every other model.
// - "all": every non-hidden catalog chat model (needs RouterPlus credit for
//   models outside Pass).
// If a catalog no longer carries the Pass id, "pass" falls back to all
// visible models instead of stranding an empty picker.
export function selectPickerModels(models, settings) {
  const hidden = new Set(Array.isArray(settings?.hiddenModels) ? settings.hiddenModels : [])
  const visible = (Array.isArray(models) ? models : []).filter((model) => !hidden.has(model.id))
  if (settings?.modelScope === "all") return visible
  const pass = visible.find((model) => model.id === PASS_MODEL_ID)
  if (pass) return [pass]
  return (Array.isArray(models) ? models : []).some((model) => model.id === PASS_MODEL_ID) ? [] : visible
}

export function readSettings(paths = PATHS) {
  let text
  try {
    text = readFileSync(paths.settingsPath, "utf8")
  } catch (error) {
    if (error?.code === "ENOENT") return emptySettings()
    throw error
  }
  try {
    return normalizeSettings(JSON.parse(text))
  } catch (error) {
    throw new Error(`${paths.settingsPath} is not valid JSON: ${error.message}`)
  }
}

export function tryReadSettings(paths = PATHS) {
  try {
    return readSettings(paths)
  } catch {
    return emptySettings()
  }
}

export function writeSettings(settings, paths = PATHS) {
  const next = normalizeSettings(settings)
  atomicWrite(paths.settingsPath, `${JSON.stringify(next, null, 2)}\n`, 0o600)
  return next
}

// ---------------------------------------------------------------------------
// API key (~/.config/opencode/routerplus-key) — mode 600, one line.

export function sanitizeKey(raw) {
  const value = String(raw ?? "").trim()
  if (!value) throw new Error("API key must not be empty")
  if (/[\r\n]/.test(value)) throw new Error("API key must be a single line")
  if (value.length > 512) throw new Error("API key is too long")
  return value
}

export function readKey(paths = PATHS, { allowEnv = false } = {}) {
  try {
    const value = readFileSync(paths.keyPath, "utf8").trim()
    if (value.length > 0) return value
  } catch {}
  if (allowEnv) {
    const fromEnv = String(process.env.TM_API_KEY ?? "").trim()
    if (fromEnv.length > 0) return fromEnv
  }
  return null
}

export function writeKey(key, paths = PATHS) {
  const value = sanitizeKey(key)
  atomicWrite(paths.keyPath, value, 0o600)
  return paths.keyPath
}

export function deleteKey(paths = PATHS) {
  try {
    unlinkSync(paths.keyPath)
  } catch (error) {
    if (error?.code !== "ENOENT") throw error
  }
}

export function maskKey(key) {
  if (!key) return null
  if (key.length <= 8) return `${"•".repeat(key.length)} (${key.length} chars)`
  return `${key.slice(0, 6)}…${key.slice(-4)} (${key.length} chars)`
}

// ---------------------------------------------------------------------------
// Catalog — public catalog has context, output, prices, and names but no input
// modalities for chat models; /v1/models adds architecture.input_modalities.

function positiveInt(...values) {
  for (const value of values) {
    const number = Number(value)
    if (Number.isFinite(number) && number > 0) return Math.max(1, Math.floor(number))
  }
  return null
}

function finiteNonNegative(value) {
  if (value === null || value === undefined || value === "") return null
  const number = Number(value)
  return Number.isFinite(number) && number >= 0 ? number : null
}

export function normalizeModalities(list) {
  const values = new Set(Array.isArray(list) ? list : [])
  const out = ["text"]
  if (values.has("image")) out.push("image")
  return out
}

export function isCatalogChatModel(raw) {
  return (
    Array.isArray(raw?.output_modalities) &&
    raw.output_modalities.length === 1 &&
    raw.output_modalities[0] === "text"
  )
}

// RouterPlus publishes context, prices, and modalities, but not reasoning
// capability or effort levels. Map known reasoning families to the
// `reasoning_effort` values they accept, so OpenCode can offer thinking levels
// as model variants. RouterPlus forwards `reasoning_effort` on OpenAI-dialect
// routes and maps it to Claude's output_config.effort (low..max; minimal ->
// low; none disables thinking where supported, else runs at the lowest level).
// Non-reasoning models stay empty: no thinking-level selector.
const EFFORT_NONE_LOW_MEDIUM_HIGH = ["none", "low", "medium", "high"]
const EFFORT_NONE_LOW_MEDIUM_HIGH_MAX = ["none", "low", "medium", "high", "max"]
const EFFORT_LOW_MEDIUM_HIGH = ["low", "medium", "high"]
const EFFORT_LOW_MEDIUM_HIGH_MAX = ["low", "medium", "high", "max"]

export function reasoningLevelsFor(rawId) {
  const id = String(rawId ?? "").trim().toLowerCase()
  if (!id) return []

  // Claude: RouterPlus maps reasoning_effort to output_config.effort.
  // Haiku 4.5 ignores effort; Haiku 5.5, Sonnet 5, and Opus 5 accept none.
  if (id.startsWith("claude-")) {
    if (id === "claude-haiku-4-5") return []
    if (id === "claude-haiku-5-5" || id === "claude-sonnet-5" || id === "claude-opus-5") {
      return ["none", ...EFFORT_LOW_MEDIUM_HIGH_MAX]
    }
    if (id.startsWith("claude-fable-") || /^claude-(opus|sonnet|haiku)-5/.test(id)) {
      return [...EFFORT_LOW_MEDIUM_HIGH_MAX]
    }
    if (/^claude-(opus|sonnet)-4-[678]$/.test(id)) return [...EFFORT_LOW_MEDIUM_HIGH_MAX]
    return []
  }

  // DeepSeek hybrid chat (V3.1) and V4.x. Verified on V4.1 Flash 1214:
  // none -> 0 reasoning tokens; low/medium/high/max -> graded reasoning.
  if (id.startsWith("deepseek/")) return [...EFFORT_NONE_LOW_MEDIUM_HIGH_MAX]

  if (id.startsWith("gpt-")) {
    if (id.startsWith("gpt-4")) return []
    if (id.startsWith("gpt-5.4") || id.startsWith("gpt-5.5")) {
      return ["none", "low", "medium", "high", "xhigh"]
    }
    if (id.startsWith("gpt-5.6") || id.startsWith("gpt-6")) {
      return ["none", "low", "medium", "high", "xhigh", "max"]
    }
    if (id.startsWith("gpt-5")) return ["minimal", "low", "medium", "high"]
    return []
  }
  if (id === "openai/gpt-oss-120b" || id === "openai/gpt-oss-20b") {
    return [...EFFORT_LOW_MEDIUM_HIGH]
  }

  if (id.startsWith("google/gemini-2.5")) return [...EFFORT_LOW_MEDIUM_HIGH]
  if (id === "google/gemini-3-flash-preview" || id === "google/gemini-3.1-flash-lite") {
    return ["none", "minimal", "low", "medium", "high"]
  }
  if (id === "google/gemini-3.5-flash" || id === "google/gemini-3.5-flash-lite") {
    return ["minimal", "low", "medium", "high"]
  }
  if (id.startsWith("google/gemini-3")) return [...EFFORT_LOW_MEDIUM_HIGH]
  if (id.startsWith("google/gemma-4")) return [...EFFORT_NONE_LOW_MEDIUM_HIGH]

  if (id.startsWith("z-ai/glm-5.3") || id === "z-ai/glm-5.4") return ["low", "high", "max"]
  if (id.startsWith("z-ai/glm-5")) return [...EFFORT_NONE_LOW_MEDIUM_HIGH_MAX]

  if (id.startsWith("moonshotai/kimi-") || id.startsWith("morph/kimi-")) {
    if (id.includes("k3")) return ["none", "low", "high", "max"]
    return [...EFFORT_NONE_LOW_MEDIUM_HIGH_MAX]
  }

  if (id === "minimax/minimax-m3") return [...EFFORT_NONE_LOW_MEDIUM_HIGH_MAX]
  if (id === "minimax/minimax-m3.1-flash") return ["low", "medium", "high", "xhigh", "max"]

  if (id === "x-ai/grok-4.5") return [...EFFORT_LOW_MEDIUM_HIGH]
  if (id === "x-ai/grok-4.6") return ["low", "medium", "high", "xhigh"]
  if (id.startsWith("x-ai/grok-")) return [...EFFORT_LOW_MEDIUM_HIGH]

  if (id.startsWith("qwen/qwen3-vl-")) return [] // instruct models do not think
  if (id === "qwen/qwen3.8-27b") return ["none", "low", "medium", "xhigh"]
  if (id === "qwen/qwen4-35b-a3b") return ["none", "low", "high", "xhigh"]
  if (id.startsWith("qwen/qwen3") || id.startsWith("qwen/qwen4")) {
    return [...EFFORT_NONE_LOW_MEDIUM_HIGH_MAX]
  }

  if (id.startsWith("meta/muse-")) return ["low", "medium", "high", "xhigh"]
  if (id === "mistral-large-4") return [...EFFORT_LOW_MEDIUM_HIGH]

  if (id === "tencent/hy4") return ["none", "low", "high"]
  if (id.startsWith("inclusionai/ling-")) return [...EFFORT_NONE_LOW_MEDIUM_HIGH_MAX]
  if (id.startsWith("xiaomi/mimo-")) return [...EFFORT_NONE_LOW_MEDIUM_HIGH_MAX]
  if (id === "nvidia/nemotron-3-ultra-550b-a55b") return ["none", "medium", "high"]
  if (id.startsWith("nvidia/nemotron-3.5")) return [...EFFORT_NONE_LOW_MEDIUM_HIGH_MAX]
  if (id === "reflection/beam-1.0-501b-a23b") return ["low", "medium", "high", "xhigh", "max"]
  if (
    id === "thinkingmachines/inkling-2-mini" ||
    id === "harness-hub/inkling-2-mini-pi-adapted"
  ) {
    return ["none", "minimal", "low", "medium", "high", "max"]
  }
  if (id === "thinkingmachines/inkling-2-small") {
    return ["minimal", "low", "medium", "high", "max"]
  }
  if (id === "particle-ai/particle-1") {
    return ["none", "minimal", "low", "medium", "high", "xhigh", "max"]
  }
  if (id === "ibm-granite/granite-4.2-8b") return ["none", "low", "high"]
  return []
}

export function normalizeCatalogModel(raw) {
  const id = typeof raw?.id === "string" ? raw.id.trim() : ""
  if (!id) return null
  const context = positiveInt(raw.context_length) ?? DEFAULT_CONTEXT_LIMIT
  const output = positiveInt(raw.max_output_tokens) ?? DEFAULT_OUTPUT_LIMIT
  const pricing =
    raw.pricing_usd_per_million && typeof raw.pricing_usd_per_million === "object"
      ? raw.pricing_usd_per_million
      : {}
  const prompt = finiteNonNegative(pricing.prompt)
  const completion = finiteNonNegative(pricing.completion)
  const base = prompt ?? 0
  const cost =
    prompt === null && completion === null
      ? null
      : {
          input: base,
          output: completion ?? 0,
          // Absent SKUs bill at the base rate, never $0 (RouterPlus pricing docs).
          cacheRead: finiteNonNegative(pricing.cached_prompt) ?? base,
          cacheWrite: finiteNonNegative(pricing.cache_write) ?? base,
        }
  const released =
    typeof raw.released === "string" && Number.isFinite(Date.parse(raw.released))
      ? raw.released
      : null
  return {
    id,
    name:
      typeof raw.display_name === "string" && raw.display_name.trim()
        ? raw.display_name.trim()
        : id,
    context,
    output,
    input: normalizeModalities(raw.input),
    reasoning: reasoningLevelsFor(id),
    cost,
    released,
  }
}

export function parseCatalog(payload) {
  if (!payload || !Array.isArray(payload.models)) {
    throw new Error("RouterPlus catalog payload has no models array")
  }
  const byId = new Map()
  for (const raw of payload.models) {
    if (!isCatalogChatModel(raw)) continue
    const model = normalizeCatalogModel(raw)
    if (model && !byId.has(model.id)) byId.set(model.id, model)
  }
  return [...byId.values()].sort((a, b) => a.id.localeCompare(b.id))
}

export function parseLiveModels(payload) {
  const map = new Map()
  if (!payload || !Array.isArray(payload.data)) return map
  for (const raw of payload.data) {
    if (!raw || typeof raw.id !== "string" || !raw.id) continue
    map.set(raw.id, normalizeModalities(raw.architecture?.input_modalities))
  }
  return map
}

export function mergeLiveModalities(models, liveMap) {
  if (!liveMap || liveMap.size === 0) return models
  return models.map((model) => {
    const live = liveMap.get(model.id)
    return live ? { ...model, input: live } : model
  })
}

// Normalizes the compact model shape used by the cache and bundled snapshot
// (as opposed to the raw public catalog shape handled by normalizeCatalogModel).
export function normalizeStoredModel(raw) {
  const id = typeof raw?.id === "string" ? raw.id.trim() : ""
  if (!id) return null
  const input = normalizeModalities(raw.input)
  const costRaw = raw.cost && typeof raw.cost === "object" ? raw.cost : null
  const base = costRaw ? finiteNonNegative(costRaw.input) ?? 0 : 0
  const cost = costRaw
    ? {
        input: base,
        output: finiteNonNegative(costRaw.output) ?? 0,
        cacheRead: finiteNonNegative(costRaw.cacheRead) ?? base,
        cacheWrite: finiteNonNegative(costRaw.cacheWrite) ?? base,
      }
    : null
  const released =
    typeof raw.released === "string" && Number.isFinite(Date.parse(raw.released))
      ? raw.released
      : null
  return {
    id,
    name: typeof raw.name === "string" && raw.name.trim() ? raw.name.trim() : id,
    context: positiveInt(raw.context) ?? DEFAULT_CONTEXT_LIMIT,
    output: positiveInt(raw.output) ?? DEFAULT_OUTPUT_LIMIT,
    input,
    reasoning: reasoningLevelsFor(id),
    cost,
    released,
  }
}

export function normalizeCatalogList(rawModels) {
  const byId = new Map()
  for (const raw of Array.isArray(rawModels) ? rawModels : []) {
    const model = normalizeStoredModel(raw)
    if (model && !byId.has(model.id)) byId.set(model.id, model)
  }
  return [...byId.values()].sort((a, b) => a.id.localeCompare(b.id))
}

export function readCache(paths = PATHS) {
  try {
    const parsed = JSON.parse(readFileSync(paths.cachePath, "utf8"))
    const models = normalizeCatalogList(parsed?.models)
    if (models.length === 0) return null
    return {
      version: 1,
      fetchedAt: Number.isFinite(parsed.fetchedAt) ? parsed.fetchedAt : 0,
      models,
    }
  } catch {
    return null
  }
}

export function writeCache(cache, paths = PATHS) {
  const payload = {
    version: 1,
    fetchedAt: Number.isFinite(cache?.fetchedAt) ? cache.fetchedAt : Date.now(),
    models: normalizeCatalogList(cache?.models),
  }
  atomicWrite(paths.cachePath, `${JSON.stringify(payload)}\n`, 0o600)
  return payload
}

export function cacheIsFresh(cache, ttlMs = CACHE_TTL_MS, now = Date.now()) {
  return Boolean(
    cache && cache.models.length > 0 && cache.fetchedAt > 0 && now - cache.fetchedAt <= ttlMs,
  )
}

export function readBundledCatalog(path = BUNDLED_CATALOG_PATH) {
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8"))
    return normalizeCatalogList(Array.isArray(parsed) ? parsed : parsed?.models)
  } catch {
    return []
  }
}

// ---------------------------------------------------------------------------
// RouterPlus HTTP

export class RouterPlusError extends Error {
  constructor(message, { status = null, errorType = null, requestId = null } = {}) {
    super(message)
    this.name = "RouterPlusError"
    this.status = status
    this.errorType = errorType
    this.requestId = requestId
  }
}

export function extractApiError(payload, status = null, requestId = null) {
  const detail =
    payload?.error && typeof payload.error === "object" ? payload.error : null
  const errorType =
    detail?.metadata?.error_type ??
    detail?.error_type ??
    payload?.error_type ??
    detail?.type ??
    null
  const message =
    detail?.message ??
    (typeof payload?.error === "string" ? payload.error : null) ??
    payload?.message ??
    (status ? `HTTP ${status}` : "request failed")
  return new RouterPlusError(String(message), {
    status: status ?? null,
    errorType: errorType ? String(errorType) : null,
    requestId: requestId ?? null,
  })
}

function trimBase(url) {
  return String(url ?? "").replace(/\/+$/, "")
}

export async function requestJson(
  url,
  { key = null, method = "GET", body = undefined, headers = {}, timeout = SERVICE_TIMEOUT_MS, fetchImpl = fetch } = {},
) {
  const requestHeaders = { accept: "application/json", ...headers }
  if (key) requestHeaders.authorization = `Bearer ${key}`
  if (body !== undefined) requestHeaders["content-type"] = "application/json"
  let response
  try {
    response = await fetchImpl(url, {
      method,
      headers: requestHeaders,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(timeout),
    })
  } catch (error) {
    const timedOut = error?.name === "TimeoutError" || error?.name === "AbortError"
    throw new RouterPlusError(
      timedOut ? `timed out after ${timeout} ms` : `connection failed: ${error?.message ?? String(error)}`,
    )
  }
  const requestId = response.headers?.get?.("x-request-id") ?? null
  const text = await response.text()
  let payload = null
  if (text) {
    try {
      payload = JSON.parse(text)
    } catch {
      payload = null
    }
  }
  if (!response.ok) {
    if (payload) throw extractApiError(payload, response.status, requestId)
    const snippet = text.trim().replace(/\s+/g, " ").slice(0, 200)
    throw new RouterPlusError(`HTTP ${response.status}${snippet ? `: ${snippet}` : ""}`, {
      status: response.status,
      requestId,
    })
  }
  if (payload === null && text.trim()) {
    throw new RouterPlusError("RouterPlus returned invalid JSON", {
      status: response.status,
      requestId,
    })
  }
  return { payload: payload ?? {}, headers: response.headers ?? null, status: response.status }
}

function roundUsd(value) {
  return Math.round(value * 1_000_000) / 1_000_000
}

export function normalizeUsage(payload) {
  if (!payload || typeof payload !== "object") return null
  if (!("balance_usd" in payload) && !("credited_usd" in payload) && !("spent_usd" in payload)) {
    return null
  }
  const attempts = Array.isArray(payload.recent_attempts) ? payload.recent_attempts : []
  // RouterPlus Pass requests bill $0 (cost_usd 0) but draw their list price from
  // the monthly allowance: /v1/usage recent_attempts[].inference_cost_usd has
  // the amount taken from the Pass (price_snapshot_id starts with "pass:").
  // The API returns only the 20 most recent attempts; there is no documented
  // endpoint for the allowance balance or renewal date.
  let passRecentUsd = 0
  let passAttempts = 0
  for (const attempt of attempts) {
    if (!attempt || typeof attempt !== "object") continue
    const snapshot =
      typeof attempt.price_snapshot_id === "string" ? attempt.price_snapshot_id : ""
    const inference = finiteNonNegative(attempt.inference_cost_usd)
    const cost = finiteNonNegative(attempt.cost_usd)
    const isPass =
      snapshot.startsWith("pass:") ||
      (attempt.billing_source === "house" &&
        attempt.model === PASS_MODEL_ID &&
        cost === 0 &&
        inference !== null &&
        inference > 0)
    if (!isPass || inference === null) continue
    passRecentUsd += inference
    passAttempts += 1
  }
  return {
    balanceUsd: finiteNonNegative(payload.balance_usd),
    creditedUsd: finiteNonNegative(payload.credited_usd),
    spentUsd: finiteNonNegative(payload.spent_usd),
    recentAttempts: attempts.length,
    passRecentUsd: roundUsd(passRecentUsd),
    passAttempts,
  }
}

export async function fetchUsage(
  key,
  { apiBase = API_BASE_DEFAULT, timeout = SERVICE_TIMEOUT_MS, fetchImpl = fetch } = {},
) {
  const { payload } = await requestJson(`${trimBase(apiBase)}/usage`, { key, timeout, fetchImpl })
  const usage = normalizeUsage(payload)
  if (!usage) throw new RouterPlusError("RouterPlus returned an unexpected usage payload")
  return usage
}

export async function fetchPublicCatalog({
  catalogUrl = CATALOG_URL_DEFAULT,
  timeout = SERVICE_TIMEOUT_MS,
  fetchImpl = fetch,
} = {}) {
  const { payload } = await requestJson(catalogUrl, { timeout, fetchImpl })
  return parseCatalog(payload)
}

export async function fetchLiveModalities(
  key,
  { apiBase = API_BASE_DEFAULT, timeout = SERVICE_TIMEOUT_MS, fetchImpl = fetch } = {},
) {
  const { payload } = await requestJson(`${trimBase(apiBase)}/models`, { key, timeout, fetchImpl })
  return parseLiveModels(payload)
}

export async function refreshCatalog({
  key = null,
  paths = PATHS,
  apiBase = API_BASE_DEFAULT,
  catalogUrl = CATALOG_URL_DEFAULT,
  timeout = SERVICE_TIMEOUT_MS,
  fetchImpl = fetch,
  now = Date.now(),
} = {}) {
  const [publicModels, liveMap] = await Promise.all([
    fetchPublicCatalog({ catalogUrl, timeout, fetchImpl }),
    key
      ? fetchLiveModalities(key, { apiBase, timeout, fetchImpl }).catch(() => null)
      : Promise.resolve(null),
  ])
  let models = publicModels
  if (liveMap) {
    models = mergeLiveModalities(models, liveMap)
  } else {
    // Keep vision support discovered on an earlier refresh with a key.
    const previous = readCache(paths)
    if (previous) {
      const priorInputs = new Map(previous.models.map((model) => [model.id, model.input]))
      models = models.map((model) =>
        priorInputs.has(model.id) ? { ...model, input: priorInputs.get(model.id) } : model,
      )
    }
  }
  return writeCache({ fetchedAt: now, models }, paths)
}

export async function loadCatalog({
  key = null,
  paths = PATHS,
  apiBase = API_BASE_DEFAULT,
  catalogUrl = CATALOG_URL_DEFAULT,
  timeout = SERVICE_TIMEOUT_MS,
  ttlMs = CACHE_TTL_MS,
  force = false,
  now = Date.now(),
  fetchImpl = fetch,
} = {}) {
  const cached = readCache(paths)
  if (!force && cacheIsFresh(cached, ttlMs, now)) {
    return { models: cached.models, fetchedAt: cached.fetchedAt, stale: false, error: null }
  }
  try {
    const fresh = await refreshCatalog({ key, paths, apiBase, catalogUrl, timeout, fetchImpl, now })
    return { models: fresh.models, fetchedAt: fresh.fetchedAt, stale: false, error: null }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    if (cached) return { models: cached.models, fetchedAt: cached.fetchedAt, stale: true, error: message }
    return {
      models: readBundledCatalog(),
      fetchedAt: null,
      stale: true,
      error: message,
    }
  }
}

// Read-only view of the catalog for synchronous handlers: fresh cache, else
// stale cache, else the bundled snapshot. Never hits the network.
export function catalogSnapshot(paths = PATHS) {
  const cached = readCache(paths)
  if (cached) {
    return {
      models: cached.models,
      fetchedAt: cached.fetchedAt,
      stale: !cacheIsFresh(cached),
      error: null,
    }
  }
  return { models: readBundledCatalog(), fetchedAt: null, stale: true, error: null }
}

// Usage helpers live in quota.js so the browser bundle can import them.
export { formatUsd, usageWindows } from "./quota.js"
