// RouterPlus — host service half.
//
// Owns the API key (~/.config/opencode/routerplus-key, mode 0600), non-secret
// settings (~/.config/opencode/routerplus.json), the catalog cache
// (~/.cache/routerplus/catalog.json), key verification, a one-shot billable
// test call, and OpenChamber's quota protocol.
//
// The host spawns this on the first serviceRequest with
// OPENCHAMBER_SERVICE_PORT and OPENCHAMBER_SERVICE_TOKEN in the env. The
// sandboxed panel reaches it only through the host's loopback proxy.

import http from "node:http"

import {
  API_BASE_DEFAULT,
  CACHE_PATH,
  CACHE_TTL_MS,
  CATALOG_URL_DEFAULT,
  KEY_PATH,
  MODEL_SCOPES,
  PASS_MODEL_ID,
  PROVIDER_ID,
  PROVIDER_NAME,
  RouterPlusError,
  SERVICE_TIMEOUT_MS,
  SETTINGS_PATH,
  catalogSnapshot,
  deleteKey,
  fetchUsage,
  loadCatalog,
  maskKey,
  readKey,
  readSettings,
  refreshCatalog,
  requestJson,
  sanitizeKey,
  selectPickerModels,
  usageWindows,
  writeKey,
  writeSettings,
} from "../plugin/core.js"

const PORT = Number(process.env.OPENCHAMBER_SERVICE_PORT)
const TOKEN = process.env.OPENCHAMBER_SERVICE_TOKEN ?? ""

if (!Number.isInteger(PORT) || PORT <= 0 || !TOKEN) {
  console.error("OPENCHAMBER_SERVICE_PORT and OPENCHAMBER_SERVICE_TOKEN are required")
  process.exit(1)
}

const API_BASE = String(process.env.ROUTERPLUS_API_BASE ?? "").trim().replace(/\/+$/, "") || API_BASE_DEFAULT
const CATALOG_URL = String(process.env.ROUTERPLUS_CATALOG_URL ?? "").trim() || CATALOG_URL_DEFAULT
const TIMEOUT_MS = Number(process.env.ROUTERPLUS_TIMEOUT_MS) || SERVICE_TIMEOUT_MS
const TEST_TIMEOUT_MS = Number(process.env.ROUTERPLUS_TEST_TIMEOUT_MS) || 30000
const USAGE_CACHE_MS = 10_000
// RouterPlus Pass includes deepseek/deepseek-v4.1-flash-1214; prefer it for
// the test call so a Pass account gets a working check without credit.
const DEFAULT_TEST_MODEL = "deepseek/deepseek-v4.1-flash-1214"
const FALLBACK_TEST_MODEL = "gpt-6-luna"
const TEST_PROMPT = "Reply with exactly: ROUTERPLUS OK"
// 64 tokens leaves room for the reasoning trace of open models (the Pass
// model spends ~39 tokens thinking before it prints its answer).
const TEST_MAX_TOKENS = 64
const MAX_ERROR_TEXT = 240

class RequestError extends Error {
  constructor(status, message) {
    super(message)
    this.status = status
  }
}

function messageOf(error) {
  return error instanceof Error ? error.message : String(error)
}

// Short-lived memo so state reads triggered by model toggles do not hammer
// /v1/usage. Failures are memoized too; force bypasses it.
let usageCache = null

async function readUsage(key, { force = false } = {}) {
  if (
    !force &&
    usageCache &&
    usageCache.key === key &&
    Date.now() - usageCache.at < USAGE_CACHE_MS
  ) {
    if (usageCache.error) throw usageCache.error
    return usageCache.usage
  }
  try {
    const usage = await fetchUsage(key, { apiBase: API_BASE, timeout: TIMEOUT_MS })
    usageCache = { key, at: Date.now(), usage, error: null }
    return usage
  } catch (error) {
    usageCache = { key, at: Date.now(), usage: null, error }
    throw error
  }
}

function headerValue(headers, name) {
  try {
    return headers?.get?.(name) ?? null
  } catch {
    return null
  }
}

function finiteOrNull(value) {
  if (value === null || value === undefined || value === "") return null
  const number = Number(value)
  return Number.isFinite(number) ? number : null
}

async function stateResponse() {
  const settings = readSettings()
  const key = readKey()
  const hidden = new Set(settings.hiddenModels)

  const catalog = await loadCatalog({
    key,
    apiBase: API_BASE,
    catalogUrl: CATALOG_URL,
    timeout: TIMEOUT_MS,
    ttlMs: CACHE_TTL_MS,
  })

  let usage = null
  let usageError = null
  if (key) {
    try {
      usage = await readUsage(key)
    } catch (error) {
      usageError = messageOf(error)
    }
  }

  const picker = new Set(selectPickerModels(catalog.models, settings).map((model) => model.id))
  const models = catalog.models.map((model) => ({
    ...model,
    vision: model.input.includes("image"),
    pass: model.id === PASS_MODEL_ID,
    hidden: hidden.has(model.id),
    registered: picker.has(model.id),
  }))

  return {
    version: 1,
    providerID: PROVIDER_ID,
    providerName: PROVIDER_NAME,
    baseURL: API_BASE,
    configured: Boolean(key),
    modelScope: settings.modelScope,
    passModelID: PASS_MODEL_ID,
    key: {
      present: Boolean(key),
      mask: maskKey(key),
      path: KEY_PATH,
    },
    usage,
    usageError,
    models,
    catalog: {
      fetchedAt: catalog.fetchedAt,
      stale: catalog.stale,
      error: catalog.error,
      count: models.length,
      hiddenCount: models.filter((model) => model.hidden).length,
      registeredCount: picker.size,
    },
    paths: {
      settings: SETTINGS_PATH,
      key: KEY_PATH,
      cache: CACHE_PATH,
    },
  }
}

async function saveKey(body) {
  let candidate
  try {
    candidate = sanitizeKey(body.key)
  } catch (error) {
    throw new RequestError(400, messageOf(error))
  }

  let usage
  try {
    usage = await fetchUsage(candidate, { apiBase: API_BASE, timeout: TIMEOUT_MS })
  } catch (error) {
    if (error instanceof RouterPlusError) {
      const code = error.errorType ? ` ${error.errorType}` : ""
      const status = error.status ? ` (HTTP ${error.status}${code})` : ""
      const rejected = error.status === 401 || error.status === 403
      throw new RequestError(
        rejected ? 400 : 502,
        rejected
          ? `RouterPlus rejected the key${status}: ${error.message}`
          : `Could not verify the key with RouterPlus${status}: ${error.message}`,
      )
    }
    throw new RequestError(502, `Could not verify the key: ${messageOf(error)}`)
  }

  writeKey(candidate)
  usageCache = { key: candidate, at: Date.now(), usage, error: null }

  // Best effort: populate input modalities from /v1/models right away.
  await refreshCatalog({
    key: candidate,
    apiBase: API_BASE,
    catalogUrl: CATALOG_URL,
    timeout: TIMEOUT_MS,
  }).catch(() => {})

  return { ok: true, usage, state: await stateResponse() }
}

async function verifyKey() {
  const key = readKey()
  if (!key) throw new RequestError(400, "No API key saved")
  try {
    const usage = await readUsage(key, { force: true })
    return { ok: true, usage, state: await stateResponse() }
  } catch (error) {
    return {
      ok: false,
      error: messageOf(error),
      status: error instanceof RouterPlusError ? error.status : null,
      errorType: error instanceof RouterPlusError ? error.errorType : null,
      requestId: error instanceof RouterPlusError ? error.requestId : null,
      state: await stateResponse(),
    }
  }
}

async function removeKey() {
  deleteKey()
  usageCache = null
  return { ok: true, state: await stateResponse() }
}

async function refreshCatalogRoute() {
  const key = readKey()
  try {
    await refreshCatalog({
      key,
      apiBase: API_BASE,
      catalogUrl: CATALOG_URL,
      timeout: TIMEOUT_MS,
    })
  } catch (error) {
    throw new RequestError(502, `Catalog refresh failed: ${messageOf(error)}`)
  }
  return { ok: true, state: await stateResponse() }
}

async function setModelHidden(body) {
  const modelId = typeof body.modelId === "string" ? body.modelId.trim() : ""
  if (!modelId) throw new RequestError(400, "modelId is required")
  if (typeof body.hidden !== "boolean") throw new RequestError(400, "hidden must be a boolean")
  const known = catalogSnapshot().models
  if (!known.some((model) => model.id === modelId)) {
    throw new RequestError(400, `Unknown model "${modelId}"`)
  }
  const settings = readSettings()
  const hidden = new Set(settings.hiddenModels)
  if (body.hidden) hidden.add(modelId)
  else hidden.delete(modelId)
  writeSettings({ ...settings, hiddenModels: [...hidden] })
  return { ok: true, hidden: body.hidden, state: await stateResponse() }
}

async function setModelScope(body) {
  const mode = typeof body.mode === "string" ? body.mode.trim() : ""
  if (!MODEL_SCOPES.includes(mode)) {
    throw new RequestError(400, 'mode must be "pass" or "all"')
  }
  const settings = readSettings()
  writeSettings({ ...settings, modelScope: mode })
  return { ok: true, modelScope: mode, state: await stateResponse() }
}

function pickTestModel(requested) {
  const known = catalogSnapshot().models
  if (typeof requested === "string" && requested.trim()) {
    const id = requested.trim()
    if (!known.some((model) => model.id === id)) {
      throw new RequestError(400, `Unknown model "${id}"`)
    }
    return id
  }
  if (known.some((model) => model.id === DEFAULT_TEST_MODEL)) return DEFAULT_TEST_MODEL
  if (known.some((model) => model.id === FALLBACK_TEST_MODEL)) return FALLBACK_TEST_MODEL
  return known[0]?.id ?? FALLBACK_TEST_MODEL
}

async function testCall(body) {
  const key = readKey()
  if (!key) throw new RequestError(400, "Add a RouterPlus API key first")
  const model = pickTestModel(body.model)
  const started = Date.now()
  try {
    const { payload, headers } = await requestJson(`${API_BASE}/chat/completions`, {
      key,
      method: "POST",
      timeout: TEST_TIMEOUT_MS,
      headers: { "x-title": "OpenChamber RouterPlus" },
      body: {
        model,
        max_tokens: TEST_MAX_TOKENS,
        messages: [{ role: "user", content: TEST_PROMPT }],
      },
    })
    const message = payload?.choices?.[0]?.message?.content
    const usage = payload?.usage ?? {}
    return {
      ok: true,
      model,
      text: typeof message === "string" ? message.trim().slice(0, 500) : "",
      costUsd: finiteOrNull(usage.cost),
      promptTokens: finiteOrNull(usage.prompt_tokens),
      completionTokens: finiteOrNull(usage.completion_tokens),
      provider: headerValue(headers, "x-tm-provider"),
      attempts: finiteOrNull(headerValue(headers, "x-tm-attempts")),
      upstreamModel: headerValue(headers, "x-tm-upstream-model"),
      requestId: headerValue(headers, "x-request-id"),
      latencyMs: Date.now() - started,
    }
  } catch (error) {
    if (error instanceof RouterPlusError) {
      return {
        ok: false,
        model,
        error: error.message,
        errorType: error.errorType,
        status: error.status,
        requestId: error.requestId,
        latencyMs: Date.now() - started,
      }
    }
    throw error
  }
}

async function quotaResponse(raw) {
  let wire
  try {
    wire = JSON.parse(raw)
  } catch {
    return { ok: false, error: { message: "malformed quota request", status: 400 } }
  }
  if (wire?.v !== 1 || wire?.method !== "usage.read") {
    return { ok: false, error: { message: "unsupported quota method", status: 400 } }
  }
  const key = readKey()
  if (!key) {
    return {
      ok: true,
      data: { ok: true, configured: false, planLabel: PROVIDER_NAME, usage: null },
    }
  }
  try {
    const usage = await readUsage(key, { force: true })
    const windows = usageWindows(usage)
    if (!windows) {
      return {
        ok: true,
        data: {
          ok: true,
          configured: true,
          error: "This RouterPlus key has no org-level balance (workspace or principal key)",
          planLabel: PROVIDER_NAME,
          usage: null,
        },
      }
    }
    return {
      ok: true,
      data: { ok: true, configured: true, planLabel: PROVIDER_NAME, usage: { windows } },
    }
  } catch (error) {
    const status = error instanceof RouterPlusError && error.status ? ` (HTTP ${error.status})` : ""
    return {
      ok: true,
      data: {
        ok: true,
        configured: true,
        error: `RouterPlus usage read failed${status}: ${messageOf(error)}`.slice(0, MAX_ERROR_TEXT),
        planLabel: PROVIDER_NAME,
        usage: null,
      },
    }
  }
}

// ---------------------------------------------------------------------------
// HTTP

function json(res, status, payload) {
  const body = JSON.stringify(payload)
  res.writeHead(status, { "content-type": "application/json", "content-length": Buffer.byteLength(body) })
  res.end(body)
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0
    const chunks = []
    req.on("data", (chunk) => {
      size += chunk.length
      if (size > 256 * 1024) {
        reject(new RequestError(413, "body too large"))
        req.destroy()
        return
      }
      chunks.push(chunk)
    })
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")))
    req.on("error", reject)
  })
}

async function parseJsonBody(req) {
  const raw = await readBody(req)
  if (!raw.trim()) return {}
  try {
    const parsed = JSON.parse(raw)
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("expected object")
    return parsed
  } catch {
    throw new RequestError(400, "Invalid JSON body")
  }
}

const server = http.createServer(async (req, res) => {
  if (req.headers.authorization !== `Bearer ${TOKEN}`) {
    json(res, 401, { error: "unauthorized" })
    return
  }
  const url = new URL(req.url ?? "/", "http://127.0.0.1")
  const parts = url.pathname.split("/").filter(Boolean).map((part) => decodeURIComponent(part))

  try {
    if (parts.length === 1 && parts[0] === "health" && req.method === "GET") {
      json(res, 200, { ok: true, pid: process.pid })
      return
    }
    if (parts.length === 1 && parts[0] === "state" && req.method === "GET") {
      json(res, 200, await stateResponse())
      return
    }
    if (parts.length === 1 && parts[0] === "key") {
      if (req.method === "POST") {
        json(res, 200, await saveKey(await parseJsonBody(req)))
        return
      }
      if (req.method === "DELETE") {
        json(res, 200, await removeKey())
        return
      }
    }
    if (parts.length === 1 && parts[0] === "verify" && req.method === "POST") {
      json(res, 200, await verifyKey())
      return
    }
    if (parts.length === 2 && parts[0] === "catalog" && parts[1] === "refresh" && req.method === "POST") {
      json(res, 200, await refreshCatalogRoute())
      return
    }
    if (parts.length === 2 && parts[0] === "models" && parts[1] === "hidden" && req.method === "PUT") {
      json(res, 200, await setModelHidden(await parseJsonBody(req)))
      return
    }
    if (parts.length === 2 && parts[0] === "models" && parts[1] === "scope" && req.method === "PUT") {
      json(res, 200, await setModelScope(await parseJsonBody(req)))
      return
    }
    if (parts.length === 1 && parts[0] === "test" && req.method === "POST") {
      json(res, 200, await testCall(await parseJsonBody(req)))
      return
    }
    if (parts.length === 1 && parts[0] === "quota" && req.method === "POST") {
      json(res, 200, await quotaResponse(await readBody(req)))
      return
    }
    json(res, 404, { error: "not-found" })
  } catch (error) {
    if (error instanceof RequestError) {
      json(res, error.status, { error: error.message })
      return
    }
    const message = error instanceof Error ? error.message : "service error"
    const status = /already exists|must|required|cannot be changed|invalid/i.test(message) ? 400 : 500
    json(res, status, { error: message })
  }
})

server.listen(PORT, "127.0.0.1")

const shutdown = () => server.close(() => process.exit(0))
process.on("SIGTERM", shutdown)
process.on("SIGINT", shutdown)
