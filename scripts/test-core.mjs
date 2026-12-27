// Hermetic tests for shared settings, key storage, catalog normalization,
// modality merging, cache fallback, API error extraction, and quota windows.
// Run: node scripts/test-core.mjs

import assert from "node:assert/strict"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

const home = mkdtempSync(join(tmpdir(), "routerplus-core-test-"))
process.env.HOME = home

const core = await import("../plugin/core.js")
const paths = core.pathsForHome(home)

const results = []
const check = async (name, fn) => {
  await fn()
  results.push(`  ok    ${name}`)
}

const catalogPayload = {
  gateway: "https://api.routerplus.com/v1",
  models: [
    {
      id: "gpt-6-luna",
      display_name: "GPT-6 Luna",
      context_length: 1050000,
      max_output_tokens: 128000,
      output_modalities: ["text"],
      pricing_usd_per_million: { prompt: "0.1", cached_prompt: "0.01", cache_write: "0.125", completion: "0.5" },
      input_modalities: ["text"],
      released: "2026-09-22",
    },
    {
      id: "other/chat",
      display_name: "Other Chat",
      context_length: 131072,
      max_output_tokens: null,
      output_modalities: ["text"],
      pricing_usd_per_million: { prompt: "0.3", completion: "1.2" },
      released: "2026-10-17",
    },
    {
      id: "krea/krea-3",
      display_name: "Krea 3",
      context_length: 1000,
      max_output_tokens: 1000,
      output_modalities: ["image"],
      input_modalities: ["text", "image"],
      pricing_usd_per_million: { prompt: "1", completion: "2" },
    },
    {
      id: "parallel/decisions",
      display_name: "Parallel Decisions",
      output_modalities: ["decisions"],
      pricing_usd_per_million: {},
    },
    {
      id: "gpt-6-luna",
      display_name: "Duplicate should be ignored",
      context_length: 1,
      output_modalities: ["text"],
    },
  ],
}

const livePayload = {
  data: [
    { id: "gpt-6-luna", architecture: { input_modalities: ["text", "image", "file"], output_modalities: ["text"] } },
    { id: "other/chat", architecture: { input_modalities: ["text"], output_modalities: ["text"] } },
    { id: "rp-luna", architecture: { input_modalities: ["text", "image"], output_modalities: ["text"] } },
    { id: "krea/krea-3", architecture: { input_modalities: ["text", "image"], output_modalities: ["image"] } },
  ],
}

function jsonResponse(payload, status = 200, headers = {}) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "content-type": "application/json", ...headers },
  })
}

function makeFetch({ catalog = catalogPayload, live = livePayload, failCatalog = false, failLive = false, calls = [] } = {}) {
  return async (url, options = {}) => {
    const href = String(url)
    calls.push({ url: href, headers: options.headers ?? {}, method: options.method ?? "GET" })
    if (href.endsWith("/api/models.json")) {
      if (failCatalog) throw new Error("network down")
      return jsonResponse(catalog)
    }
    if (href.endsWith("/v1/models")) {
      if (failLive) return jsonResponse({ error: { message: "nope" } }, 500)
      return jsonResponse(live)
    }
    if (href.endsWith("/v1/usage")) {
      return jsonResponse({ balance_usd: 12.5, credited_usd: 20, spent_usd: 7.5, recent_attempts: [] })
    }
    throw new Error(`unexpected fetch ${href}`)
  }
}

await check("pathsForHome places settings, key, and cache under the home directory", () => {
  assert.equal(paths.settingsPath, join(home, ".config", "opencode", "routerplus.json"))
  assert.equal(paths.keyPath, join(home, ".config", "opencode", "routerplus-key"))
  assert.equal(paths.cachePath, join(home, ".cache", "routerplus", "catalog.json"))
})

await check("settings default to empty and roundtrip normalized hidden models at mode 600", () => {
  assert.deepEqual(core.readSettings(paths), core.emptySettings())
  assert.equal(core.readSettings(paths).modelScope, "pass")
  core.writeSettings({ version: 1, hiddenModels: [" b ", "a", "a", "", 42] }, paths)
  assert.equal(statSync(paths.settingsPath).mode & 0o777, 0o600)
  assert.deepEqual(core.readSettings(paths).hiddenModels, ["a", "b"])
  assert.equal(core.readSettings(paths).modelScope, "pass")
  core.writeSettings({ version: 1, hiddenModels: [], modelScope: "all" }, paths)
  assert.equal(core.readSettings(paths).modelScope, "all")
  assert.equal(core.normalizeSettings({ modelScope: "bogus" }).modelScope, "pass")
  writeFileSync(paths.settingsPath, "{ broken")
  assert.throws(() => core.readSettings(paths), /not valid JSON/)
  assert.deepEqual(core.tryReadSettings(paths), core.emptySettings())
  core.writeSettings(core.emptySettings(), paths)
})

await check("selectPickerModels defaults to the Pass model and honors hidden models in all scope", () => {
  const models = [{ id: core.PASS_MODEL_ID }, { id: "gpt-6-luna" }, { id: "other/chat" }]
  assert.equal(core.PASS_MODEL_ID, "deepseek/deepseek-v4.1-flash-1214")
  assert.deepEqual(
    core.selectPickerModels(models, { hiddenModels: [], modelScope: "pass" }).map((m) => m.id),
    [core.PASS_MODEL_ID],
  )
  assert.deepEqual(
    core.selectPickerModels(models, { hiddenModels: [], modelScope: "all" }).map((m) => m.id),
    [core.PASS_MODEL_ID, "gpt-6-luna", "other/chat"],
  )
  assert.deepEqual(
    core
      .selectPickerModels(models, { hiddenModels: ["gpt-6-luna"], modelScope: "all" })
      .map((m) => m.id),
    [core.PASS_MODEL_ID, "other/chat"],
  )
  assert.deepEqual(
    core.selectPickerModels(models, { hiddenModels: [core.PASS_MODEL_ID], modelScope: "pass" }),
    [],
  )
  // A catalog without the Pass id falls back to every visible chat model.
  assert.deepEqual(
    core
      .selectPickerModels([{ id: "gpt-6-luna" }], { hiddenModels: [], modelScope: "pass" })
      .map((m) => m.id),
    ["gpt-6-luna"],
  )
})

await check("key storage trims, writes mode 600, masks, rejects invalid values, and supports env fallback", () => {
  assert.throws(() => core.sanitizeKey("  "), /must not be empty/)
  assert.throws(() => core.sanitizeKey("a\nb"), /single line/)
  assert.throws(() => core.sanitizeKey("x".repeat(600)), /too long/)
  assert.equal(core.readKey(paths), null)
  const key = "tm_vk_0123456789abcdef0123456789abcdef0123456789abcdef"
  core.writeKey(`  ${key}\n`, paths)
  assert.equal(statSync(paths.keyPath).mode & 0o777, 0o600)
  assert.equal(readFileSync(paths.keyPath, "utf8"), key)
  assert.equal(core.maskKey(key), `${key.slice(0, 6)}…${key.slice(-4)} (${key.length} chars)`)
  assert.equal(core.maskKey("short"), "••••• (5 chars)")
  assert.equal(core.maskKey(null), null)
  core.deleteKey(paths)
  assert.equal(core.readKey(paths), null)
  assert.equal(existsSync(paths.keyPath), false)
  process.env.TM_API_KEY = "env-key"
  assert.equal(core.readKey(paths), null)
  assert.equal(core.readKey(paths, { allowEnv: true }), "env-key")
  core.writeKey(key, paths)
  assert.equal(core.readKey(paths, { allowEnv: true }), key)
  delete process.env.TM_API_KEY
  core.deleteKey(paths)
})

await check("parseCatalog keeps only chat models and maps price, limits, and fallbacks", () => {
  const models = core.parseCatalog(catalogPayload)
  assert.deepEqual(models.map((m) => m.id), ["gpt-6-luna", "other/chat"])
  const gpt = models.find((m) => m.id === "gpt-6-luna")
  assert.equal(gpt.name, "GPT-6 Luna")
  assert.equal(gpt.context, 1050000)
  assert.equal(gpt.output, 128000)
  assert.deepEqual(gpt.input, ["text"])
  assert.deepEqual(gpt.cost, { input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite: 0.125 })
  assert.equal(gpt.released, "2026-09-22")
  assert.deepEqual(gpt.reasoning, ["none", "low", "medium", "high", "xhigh", "max"])

  const other = models.find((m) => m.id === "other/chat")
  assert.equal(other.output, core.DEFAULT_OUTPUT_LIMIT)
  assert.equal(other.output, 32768)
  // Absent cache SKUs bill at the base prompt rate, never $0.
  assert.deepEqual(other.cost, { input: 0.3, output: 1.2, cacheRead: 0.3, cacheWrite: 0.3 })
  assert.deepEqual(other.reasoning, [])

  assert.throws(() => core.parseCatalog({ nope: true }), /no models array/)
  const noPrice = core.parseCatalog({ models: [{ id: "x", output_modalities: ["text"] }] })
  assert.equal(noPrice[0].cost, null)
  assert.equal(noPrice[0].context, core.DEFAULT_CONTEXT_LIMIT)
})

await check("reasoningLevelsFor maps reasoning families and leaves non-reasoning models empty", () => {
  assert.deepEqual(core.reasoningLevelsFor("deepseek/deepseek-v4.1-flash-1214"), [
    "none",
    "low",
    "medium",
    "high",
    "max",
  ])
  assert.deepEqual(core.reasoningLevelsFor("claude-sonnet-5"), ["none", "low", "medium", "high", "max"])
  assert.deepEqual(core.reasoningLevelsFor("claude-sonnet-5-6"), ["low", "medium", "high", "max"])
  assert.deepEqual(core.reasoningLevelsFor("claude-haiku-4-5"), [])
  assert.deepEqual(core.reasoningLevelsFor("gpt-6-luna"), [
    "none",
    "low",
    "medium",
    "high",
    "xhigh",
    "max",
  ])
  assert.deepEqual(core.reasoningLevelsFor("gpt-4o"), [])
  assert.deepEqual(core.reasoningLevelsFor("z-ai/glm-5.3"), ["low", "high", "max"])
  assert.deepEqual(core.reasoningLevelsFor("qwen/qwen3-vl-32b-instruct"), [])
  assert.deepEqual(core.reasoningLevelsFor("meta-llama/llama-3.3-70b-instruct"), [])
  assert.deepEqual(core.reasoningLevelsFor(""), [])

  // A cache written before reasoning existed still gets levels from the model id.
  const rawCache = {
    version: 1,
    fetchedAt: 123,
    models: [
      {
        id: "deepseek/deepseek-v4.1-flash-1214",
        name: "DS",
        context: 1000,
        output: 100,
        input: ["text"],
        cost: null,
        released: null,
      },
    ],
  }
  const compat = core.pathsForHome(mkdtempSync(join(tmpdir(), "routerplus-core-compat-")))
  mkdirSync(compat.cacheDir, { recursive: true })
  writeFileSync(compat.cachePath, JSON.stringify(rawCache), { mode: 0o600 })
  assert.deepEqual(core.readCache(compat).models[0].reasoning, [
    "none",
    "low",
    "medium",
    "high",
    "max",
  ])
})

await check("parseLiveModels + mergeLiveModalities add vision only for matching models", () => {
  const live = core.parseLiveModels(livePayload)
  assert.deepEqual(live.get("gpt-6-luna"), ["text", "image"])
  assert.deepEqual(live.get("other/chat"), ["text"])
  const models = core.mergeLiveModalities(core.parseCatalog(catalogPayload), live)
  assert.deepEqual(models.find((m) => m.id === "gpt-6-luna").input, ["text", "image"])
  assert.deepEqual(models.find((m) => m.id === "other/chat").input, ["text"])
  assert.equal(models.length, 2, "live aliases not in the public catalog are ignored")
  assert.deepEqual(core.parseLiveModels({ nope: 1 }).size, 0)
})

await check("cache roundtrips at mode 600, is freshness-checked, and bundled catalog is chat-only", () => {
  assert.equal(core.readCache(paths), null)
  const models = core.parseCatalog(catalogPayload)
  const cache = core.writeCache({ fetchedAt: 1000, models }, paths)
  assert.equal(statSync(paths.cachePath).mode & 0o777, 0o600)
  assert.equal(cache.models.length, 2)
  const read = core.readCache(paths)
  assert.deepEqual(read.models, models)
  assert.equal(core.cacheIsFresh(read, 1000, 1500), true)
  assert.equal(core.cacheIsFresh(read, 1000, 3000), false)
  assert.equal(core.cacheIsFresh({ models: [], fetchedAt: 1000 }, 1000, 1000), false)

  const bundled = core.readBundledCatalog()
  assert.ok(bundled.length >= 100, `expected bundled chat models, got ${bundled.length}`)
  assert.ok(bundled.every((m) => m.input.length >= 1 && m.context > 0 && m.output > 0))
  assert.ok(bundled.some((m) => m.input.includes("image")))
  assert.ok(bundled.some((m) => m.id === "gpt-6-luna" && m.cost.input === 0.1))
  assert.ok(bundled.some((m) => m.id === core.PASS_MODEL_ID))
})

await check("loadCatalog serves fresh cache without network, merges modalities on refresh, and falls back on failure", async () => {
  const freshPaths = core.pathsForHome(mkdtempSync(join(tmpdir(), "routerplus-core-fresh-")))
  core.writeCache({ fetchedAt: 5000, models: core.parseCatalog(catalogPayload) }, freshPaths)
  const noNet = []
  const fresh = await core.loadCatalog({
    key: "k",
    paths: freshPaths,
    now: 6000,
    ttlMs: 10000,
    fetchImpl: makeFetch({ calls: noNet }),
  })
  assert.equal(fresh.stale, false)
  assert.equal(noNet.length, 0)
  assert.equal(fresh.models.find((m) => m.id === "gpt-6-luna").input.includes("image"), false)

  // Stale cache → live fetch merges modalities from /v1/models.
  const calls = []
  const refreshed = await core.loadCatalog({
    key: "k",
    paths: freshPaths,
    now: 50000,
    ttlMs: 10,
    fetchImpl: makeFetch({ calls }),
  })
  assert.equal(refreshed.stale, false)
  assert.deepEqual(refreshed.models.find((m) => m.id === "gpt-6-luna").input, ["text", "image"])
  assert.ok(calls.some((c) => c.url === core.CATALOG_URL_DEFAULT && c.headers.authorization === undefined))
  assert.ok(calls.some((c) => c.url === `${core.API_BASE_DEFAULT}/models` && c.headers.authorization === "Bearer k"))

  // Live /v1/models failing keeps previously discovered vision from the cache.
  const softFail = await core.loadCatalog({
    key: "k",
    paths: freshPaths,
    now: 60000,
    ttlMs: 10,
    fetchImpl: makeFetch({ failLive: true }),
  })
  assert.equal(softFail.stale, false)
  assert.deepEqual(softFail.models.find((m) => m.id === "gpt-6-luna").input, ["text", "image"])

  // Public catalog failing returns the stale cache with the error.
  const stale = await core.loadCatalog({
    key: "k",
    paths: freshPaths,
    now: 70000,
    ttlMs: 10,
    fetchImpl: makeFetch({ failCatalog: true }),
  })
  assert.equal(stale.stale, true)
  assert.match(stale.error, /network down/)
  assert.equal(stale.models.length, 2)

  // No cache and no network → bundled fallback.
  const emptyPaths = core.pathsForHome(mkdtempSync(join(tmpdir(), "routerplus-core-empty-")))
  const offline = await core.loadCatalog({
    paths: emptyPaths,
    fetchImpl: makeFetch({ failCatalog: true }),
  })
  assert.equal(offline.stale, true)
  assert.match(offline.error, /network down/)
  assert.equal(offline.fetchedAt, null)
  assert.ok(offline.models.length >= 100)
  assert.deepEqual(
    core.catalogSnapshot(emptyPaths).models.length,
    core.readBundledCatalog().length,
  )
})

await check("requestJson extracts RouterPlus error types from OpenAI and Anthropic shapes", async () => {
  const openai = async () =>
    jsonResponse(
      { error: { message: "Insufficient credits", metadata: { error_type: "insufficient_quota" } } },
      429,
      { "x-request-id": "req-1" },
    )
  await assert.rejects(
    () => core.requestJson("https://api.routerplus.com/v1/test", { fetchImpl: openai }),
    (error) => {
      assert.equal(error instanceof core.RouterPlusError, true)
      assert.equal(error.status, 429)
      assert.equal(error.errorType, "insufficient_quota")
      assert.equal(error.requestId, "req-1")
      assert.match(error.message, /Insufficient credits/)
      return true
    },
  )
  const anthropic = async () =>
    jsonResponse({ type: "error", error: { type: "authentication_error", message: "invalid key" } }, 401)
  await assert.rejects(
    () => core.requestJson("https://api.routerplus.com/v1/test", { fetchImpl: anthropic }),
    (error) => {
      assert.equal(error.errorType, "authentication_error")
      assert.equal(error.status, 401)
      assert.equal(error.requestId, null)
      return true
    },
  )
  const htmlError = async () => new Response("<html>bad gateway</html>", { status: 502 })
  await assert.rejects(
    () => core.requestJson("https://api.routerplus.com/v1/test", { fetchImpl: htmlError }),
    (error) => {
      assert.equal(error.status, 502)
      assert.equal(error.errorType, null)
      assert.match(error.message, /bad gateway/)
      return true
    },
  )
  const timeout = async () => {
    const error = new Error("aborted")
    error.name = "TimeoutError"
    throw error
  }
  await assert.rejects(
    () => core.requestJson("https://api.routerplus.com/v1/test", { fetchImpl: timeout, timeout: 1234 }),
    /timed out after 1234 ms/,
  )
})

await check("fetchUsage normalizes totals and rejects malformed payloads", async () => {
  const usage = await core.fetchUsage("k", { fetchImpl: makeFetch() })
  assert.deepEqual(usage, {
    balanceUsd: 12.5,
    creditedUsd: 20,
    spentUsd: 7.5,
    recentAttempts: 0,
    passRecentUsd: 0,
    passAttempts: 0,
  })
  await assert.rejects(
    () =>
      core.fetchUsage("k", {
        fetchImpl: async () => jsonResponse({ nope: true }),
      }),
    /unexpected usage payload/,
  )
})

await check("normalizeUsage sums Pass draw from recent_attempts inference_cost_usd", () => {
  const passUsage = core.normalizeUsage({
    balance_usd: 0,
    credited_usd: 0,
    spent_usd: 0,
    recent_attempts: [
      {
        request_id: "a",
        cost_usd: 0,
        billing_source: "house",
        model: core.PASS_MODEL_ID,
        inference_cost_usd: 0.000328,
        price_snapshot_id: "pass:deepseek-peak-2026-12",
      },
      {
        request_id: "b",
        cost_usd: 0,
        billing_source: "house",
        model: "gpt-6-luna",
        inference_cost_usd: 0.01,
        price_snapshot_id: "other",
      },
      {
        request_id: "c",
        cost_usd: 0.5,
        billing_source: "house",
        model: core.PASS_MODEL_ID,
        inference_cost_usd: 0.4,
        price_snapshot_id: "price-x",
      },
      {
        request_id: "d",
        cost_usd: 0,
        billing_source: "house",
        model: core.PASS_MODEL_ID,
        inference_cost_usd: 0.0001,
      },
      { request_id: "e" },
    ],
  })
  assert.equal(passUsage.recentAttempts, 5)
  assert.equal(passUsage.passAttempts, 2)
  assert.equal(passUsage.passRecentUsd, 0.000428)
  assert.deepEqual(passUsage, {
    balanceUsd: 0,
    creditedUsd: 0,
    spentUsd: 0,
    recentAttempts: 5,
    passRecentUsd: 0.000428,
    passAttempts: 2,
  })
})

await check("usageWindows and formatUsd map RouterPlus totals to OpenChamber quota windows", () => {
  assert.equal(core.formatUsd(0), "$0.00")
  assert.equal(core.formatUsd(12.5), "$12.50")
  assert.equal(core.formatUsd(0.0003), "$0.0003")
  assert.equal(core.usageWindows(null), null)
  assert.equal(core.usageWindows({ balanceUsd: null, creditedUsd: null, spentUsd: null }), null)
  const windows = core.usageWindows({ balanceUsd: 2.5, creditedUsd: 10, spentUsd: 7.5 })
  assert.deepEqual(windows.Spent, {
    usedPercent: 75,
    valueLabel: "$7.50 of $10.00",
    value: { kind: "spend", spent: 7.5, limit: 10 },
  })
  assert.deepEqual(windows.Balance, { usedPercent: null, valueLabel: "$2.50" })
  const noCredit = core.usageWindows({ balanceUsd: 0, creditedUsd: 0, spentUsd: 0 })
  assert.deepEqual(noCredit.Spent, {
    usedPercent: null,
    valueLabel: "$0.00",
    value: { kind: "spend", spent: 0, limit: null },
  })
  assert.deepEqual(noCredit.Balance, { usedPercent: null, valueLabel: "$0.00" })

  // A Pass-only account shows the Pass draw observed in the last 20 attempts,
  // not three $0.00 credit rows.
  const passOnly = core.usageWindows({
    balanceUsd: 0,
    creditedUsd: 0,
    spentUsd: 0,
    passRecentUsd: 0.029195,
    passAttempts: 14,
  })
  assert.equal(passOnly.Spent, undefined)
  assert.equal(passOnly.Balance, undefined)
  assert.deepEqual(passOnly["Pass (last 20)"], {
    usedPercent: null,
    valueLabel: "$0.03 drawn",
    value: { kind: "spend", spent: 0.029195, limit: null },
  })

  const both = core.usageWindows({
    balanceUsd: 2.5,
    creditedUsd: 10,
    spentUsd: 7.5,
    passRecentUsd: 0.5,
    passAttempts: 2,
  })
  assert.equal(both.Spent.usedPercent, 75)
  assert.equal(both.Balance.valueLabel, "$2.50")
  assert.equal(both["Pass (last 20)"].valueLabel, "$0.50 drawn")

  // null usage still yields null unless there is pass usage to show.
  assert.equal(
    core.usageWindows({ balanceUsd: null, creditedUsd: null, spentUsd: null, passRecentUsd: 0.02, passAttempts: 1 })[
      "Pass (last 20)"
    ].valueLabel,
    "$0.02 drawn",
  )
})

for (const line of results) console.log(line)
console.log(`\n${results.length} core checks passed`)
