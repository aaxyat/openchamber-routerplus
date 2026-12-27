// Hermetic tests for the OpenCode v2 plugin half. No OpenCode server is
// needed: a stand-in editor records providers/models, and the catalog cache is
// seeded so setup is deterministic.
// Run: node scripts/test-plugin.mjs

import assert from "node:assert/strict"
import { mkdtempSync, mkdirSync, readFileSync, rmSync, statSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

const home = mkdtempSync(join(tmpdir(), "routerplus-plugin-test-"))
process.env.HOME = home
delete process.env.TM_API_KEY
delete process.env.ROUTERPLUS_API_BASE
delete process.env.ROUTERPLUS_CATALOG_URL
mkdirSync(join(home, ".config", "opencode"), { recursive: true })

const core = await import("../plugin/core.js")
const paths = core.pathsForHome(home)
assert.equal(core.PATHS.settingsPath, paths.settingsPath)

const catalogModels = [
  {
    id: "gpt-6-luna",
    name: "GPT-6 Luna",
    context: 1050000,
    output: 128000,
    input: ["text", "image"],
    cost: { input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite: 0.125 },
    released: "2026-09-22",
  },
  {
    id: "deepseek/deepseek-v4.1-flash-1017",
    name: "DeepSeek V4.1 Flash 1017",
    context: 1048576,
    output: 32768,
    input: ["text"],
    cost: { input: 0.3, output: 1.2, cacheRead: 0.3, cacheWrite: 0.3 },
    released: "2026-10-17",
  },
  {
    id: "deepseek/deepseek-v4.1-flash-1214",
    name: "DeepSeek V4.1 Flash 1214",
    context: 1040000,
    output: 131072,
    input: ["text", "image"],
    cost: { input: 0.3, output: 1.2, cacheRead: 0.3, cacheWrite: 0.3 },
    released: "2026-12-01",
  },
]
core.writeCache({ fetchedAt: Date.now(), models: catalogModels }, paths)

const fetchCalls = []
let failFetch = false
globalThis.fetch = async (url, options = {}) => {
  fetchCalls.push({ url: String(url), headers: options.headers ?? {} })
  if (failFetch) throw new Error("offline")
  throw new Error(`unexpected fetch ${url}`)
}

const providers = new Map()
const modelSets = new Map()
const transformCallbacks = []
let reloadCount = 0
const removals = []
const editor = {
  update(id, fn) {
    const provider = providers.get(id) ?? { id }
    fn(provider)
    providers.set(id, provider)
  },
  models: {
    set(id, models) {
      modelSets.set(id, models)
    },
  },
  remove(id) {
    removals.push(id)
    providers.delete(id)
    modelSets.delete(id)
  },
}
const ctx = {
  provider: {
    transform(callback) {
      transformCallbacks.push(callback)
      callback(editor)
    },
    async reload() {
      reloadCount += 1
      for (const callback of transformCallbacks) callback(editor)
    },
  },
  session: {
    hooks: [],
    async hook(name, callback, options) {
      this.hooks.push({ name, callback, options })
    },
  },
}

const pluginModule = await import("../plugin/index.js")
const plugin = pluginModule.default
const ensureRouterPlusSessionHeader = pluginModule.ensureRouterPlusSessionHeader
assert.equal(plugin.id, "routerplus")
const cleanup = await plugin.setup(ctx)
// Let fs.watch start delivering directory events before the first write.
await new Promise((resolve) => setTimeout(resolve, 120))

const results = []
const check = async (name, fn) => {
  await fn()
  results.push(`  ok    ${name}`)
}

async function waitFor(predicate, timeoutMs = 4000) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    if (predicate()) return true
    await new Promise((resolve) => setTimeout(resolve, 40))
  }
  return predicate()
}

try {
  await check("registers the routerplus provider on the OpenAI-compatible runtime", async () => {
    assert.deepEqual([...providers.keys()], ["routerplus"])
    const provider = providers.get("routerplus")
    assert.equal(provider.name, "RouterPlus")
    assert.equal(provider.package, "@opencode/ai/providers/openai-compatible")
    assert.equal(provider.activation, "enabled")
    assert.equal(provider.canonical, undefined)
    assert.equal(provider.settings.baseURL, "https://api.routerplus.com/v1")
    assert.equal(provider.settings.apiKey, "")
    assert.equal(JSON.stringify(provider).includes("{file:"), false)
    assert.equal(fetchCalls.length, 0, "a fresh cache must not hit the network")
    assert.deepEqual(
      modelSets.get("routerplus").map((m) => m.id),
      [core.PASS_MODEL_ID],
      "default scope is Pass-only",
    )
  })

  await check("model metadata maps for every chat model in all scope", async () => {
    core.writeSettings({ version: 1, hiddenModels: [], modelScope: "all" }, paths)
    assert.equal(await waitFor(() => modelSets.get("routerplus")?.length === 3), true)
    const models = modelSets.get("routerplus")
    assert.deepEqual(models.map((m) => m.id), [
      "deepseek/deepseek-v4.1-flash-1017",
      "deepseek/deepseek-v4.1-flash-1214",
      "gpt-6-luna",
    ])
    const gpt = models.find((m) => m.id === "gpt-6-luna")
    assert.equal(gpt.providerID, "routerplus")
    assert.equal(gpt.modelID, "gpt-6-luna")
    assert.equal(gpt.name, "GPT-6 Luna")
    assert.deepEqual(gpt.capabilities, { tools: true, input: ["text", "image"], output: ["text"] })
    assert.deepEqual(gpt.limit, { context: 1050000, output: 128000 })
    assert.deepEqual(gpt.cost, [
      { input: 0.1, output: 0.5, cache: { read: 0.01, write: 0.125 } },
    ])
    assert.deepEqual(gpt.variants, [
      { id: "none", settings: { reasoningEffort: "none" } },
      { id: "low", settings: { reasoningEffort: "low" } },
      { id: "medium", settings: { reasoningEffort: "medium" } },
      { id: "high", settings: { reasoningEffort: "high" } },
      { id: "xhigh", settings: { reasoningEffort: "xhigh" } },
      { id: "max", settings: { reasoningEffort: "max" } },
    ])
    assert.equal(gpt.time.released, Date.parse("2026-09-22"))
    assert.equal(gpt.status, "active")
    assert.equal(gpt.enabled, true)

    const deepseek = models.find((m) => m.id === "deepseek/deepseek-v4.1-flash-1017")
    assert.deepEqual(deepseek.capabilities.input, ["text"])
    assert.deepEqual(deepseek.limit, { context: 1048576, output: 32768 })
    assert.deepEqual(deepseek.cost, [
      { input: 0.3, output: 1.2, cache: { read: 0.3, write: 0.3 } },
    ])

    const pass = models.find((m) => m.id === "deepseek/deepseek-v4.1-flash-1214")
    assert.equal(pass.name, "DeepSeek V4.1 Flash 1214")
    assert.deepEqual(pass.capabilities.input, ["text", "image"])
    assert.deepEqual(pass.limit, { context: 1040000, output: 131072 })
    assert.deepEqual(
      pass.variants,
      ["none", "low", "medium", "high", "max"].map((level) => ({
        id: level,
        settings: { reasoningEffort: level },
      })),
    )
    assert.deepEqual(
      deepseek.variants.map((variant) => variant.id),
      ["none", "low", "medium", "high", "max"],
    )
  })

  await check("Pass-only scope exposes only the Pass model; all scope exposes every visible chat model", async () => {
    core.writeSettings({ version: 1, hiddenModels: [], modelScope: "pass" }, paths)
    assert.equal(
      await waitFor(
        () =>
          modelSets.get("routerplus")?.length === 1 &&
          modelSets.get("routerplus")[0].id === core.PASS_MODEL_ID,
      ),
      true,
    )
    core.writeSettings({ version: 1, hiddenModels: [], modelScope: "all" }, paths)
    assert.equal(await waitFor(() => modelSets.get("routerplus")?.length === 3), true)
    core.writeSettings({ version: 1, hiddenModels: ["gpt-6-luna"], modelScope: "all" }, paths)
    assert.equal(await waitFor(() => modelSets.get("routerplus")?.length === 2), true)
    assert.deepEqual(modelSets.get("routerplus").map((m) => m.id), [
      "deepseek/deepseek-v4.1-flash-1017",
      "deepseek/deepseek-v4.1-flash-1214",
    ])
    core.writeSettings({ version: 1, hiddenModels: [], modelScope: "pass" }, paths)
    assert.equal(await waitFor(() => modelSets.get("routerplus")?.length === 1), true)
  })

  await check("registers a model.request hook that guarantees a consistent x-session-id header", async () => {
    const entry = ctx.session.hooks.find((hook) => hook.name === "model.request")
    assert.ok(entry, "model.request hook must be registered")
    assert.deepEqual(entry.options, { providerID: "routerplus" })

    // OpenCode already sends X-Session-Id and x-session-affinity (parent/fork
    // aware). The hook leaves that untouched.
    const builtIn = {
      sessionID: "ses_abc",
      model: { providerID: "routerplus" },
      headers: { "X-Session-Id": "ses_parent", "x-session-affinity": "ses_parent" },
    }
    entry.callback(builtIn)
    assert.equal(builtIn.headers["X-Session-Id"], "ses_parent")
    assert.equal("x-session-id" in builtIn.headers, false)

    // If x-session-id is missing, the affinity value wins over the raw session id.
    const affinityOnly = {
      sessionID: "ses_child",
      model: { providerID: "routerplus" },
      headers: { "x-session-affinity": "ses_parent" },
    }
    entry.callback(affinityOnly)
    assert.equal(affinityOnly.headers["x-session-id"], "ses_parent")

    const opencodeId = {
      sessionID: "ses_child",
      model: { providerID: "routerplus" },
      headers: { "x-opencode-session-id": "ses_child" },
    }
    ensureRouterPlusSessionHeader(opencodeId)
    assert.equal(opencodeId.headers["x-session-id"], "ses_child")

    // No headers at all → session id itself; repeated calls stay identical.
    const bare = { sessionID: "ses_abc", model: { providerID: "routerplus" } }
    ensureRouterPlusSessionHeader(bare)
    assert.equal(bare.headers["x-session-id"], "ses_abc")
    const again = { sessionID: "ses_abc", model: { providerID: "routerplus" }, headers: { ...bare.headers } }
    ensureRouterPlusSessionHeader(again)
    assert.equal(again.headers["x-session-id"], "ses_abc")

    // Other providers are untouched, and invalid characters are stripped.
    const other = { sessionID: "ses_abc", model: { providerID: "vibe" }, headers: {} }
    ensureRouterPlusSessionHeader(other)
    assert.deepEqual(other.headers, {})

    const dirty = { sessionID: "bad\nid\u0000", model: { providerID: "routerplus" }, headers: {} }
    ensureRouterPlusSessionHeader(dirty)
    assert.equal(dirty.headers["x-session-id"], "badid")

    const empty = { sessionID: "\n", model: { providerID: "routerplus" }, headers: {} }
    ensureRouterPlusSessionHeader(empty)
    assert.equal("x-session-id" in empty.headers, false)
  })

  await check("writing the key file triggers a reload and the transform reads the new key", async () => {
    core.writeSettings({ version: 1, hiddenModels: [], modelScope: "all" }, paths)
    assert.equal(await waitFor(() => modelSets.get("routerplus")?.length === 3), true)
    const before = reloadCount
    const key = "tm_vk_plugin_test_key"
    core.writeKey(key, paths)
    assert.equal(statSync(paths.keyPath).mode & 0o777, 0o600)
    assert.equal(
      await waitFor(() => reloadCount > before && providers.get("routerplus")?.settings.apiKey === key),
      true,
    )
    assert.equal(modelsWithKey().length, 3)
    assert.equal(readFileSync(paths.keyPath, "utf8"), key)
  })

  await check("hidden models are excluded from the registered inventory until shown again", async () => {
    core.writeSettings({ version: 1, hiddenModels: ["gpt-6-luna"], modelScope: "all" }, paths)
    assert.equal(await waitFor(() => modelSets.get("routerplus")?.length === 2), true)
    assert.deepEqual(modelSets.get("routerplus").map((m) => m.id), [
      "deepseek/deepseek-v4.1-flash-1017",
      "deepseek/deepseek-v4.1-flash-1214",
    ])
    core.writeSettings({ version: 1, hiddenModels: [], modelScope: "all" }, paths)
    assert.equal(await waitFor(() => modelSets.get("routerplus")?.length === 3), true)
  })

  await check("removing the key triggers a reload and clears the provider key", async () => {
    const before = reloadCount
    core.deleteKey(paths)
    assert.equal(
      await waitFor(() => reloadCount > before && providers.get("routerplus")?.settings.apiKey === ""),
      true,
    )
  })

  await check("without a cache and with the network down, the bundled catalog is registered", async () => {
    rmSync(paths.cachePath, { force: true })
    failFetch = true
    try {
      core.writeSettings({ version: 1, hiddenModels: [], modelScope: "all" }, paths)
      const bundled = core.readBundledCatalog()
      assert.ok(bundled.length >= 100)
      assert.ok(bundled.some((m) => m.id === core.PASS_MODEL_ID))
      assert.equal(
        await waitFor(() => modelSets.get("routerplus")?.length === bundled.length),
        true,
      )
      const gpt = modelSets.get("routerplus").find((m) => m.id === "gpt-6-luna")
      assert.deepEqual(gpt.capabilities.input, ["text", "image"])

      core.writeSettings({ version: 1, hiddenModels: [], modelScope: "pass" }, paths)
      assert.equal(
        await waitFor(
          () =>
            modelSets.get("routerplus")?.length === 1 &&
            modelSets.get("routerplus")[0].id === core.PASS_MODEL_ID,
        ),
        true,
      )
    } finally {
      failFetch = false
    }
  })
} finally {
  cleanup()
}

function modelsWithKey() {
  return modelSets.get("routerplus") ?? []
}

for (const line of results) console.log(line)
console.log(`\n${results.length} plugin checks passed`)
