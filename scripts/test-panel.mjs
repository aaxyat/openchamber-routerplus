// Panel controller and package-shape tests. The controller is exercised
// against an in-memory stand-in for the service; the built panel asset is
// checked for freshness and validity against the OpenChamber manifest schema.
// Run: node scripts/test-panel.mjs

import assert from "node:assert/strict"
import { existsSync, readFileSync, statSync } from "node:fs"
import { resolve } from "node:path"
import { fileURLToPath } from "node:url"

import { parseManifestJson } from "@openchamber/sdk/schemas"

import { createPanelController } from "../panel/src/controller.js"

const projectDir = fileURLToPath(new URL("..", import.meta.url))

const results = []
const check = async (name, fn) => {
  await fn()
  results.push(`  ok    ${name}`)
}

const clone = (value) => JSON.parse(JSON.stringify(value))

const usage = {
  balanceUsd: 2.5,
  creditedUsd: 10,
  spentUsd: 7.5,
  recentAttempts: 2,
  passRecentUsd: 0,
  passAttempts: 0,
}

const modelGpt = {
  id: "gpt-6-luna",
  name: "GPT-6 Luna",
  context: 1050000,
  output: 128000,
  input: ["text", "image"],
  vision: true,
  pass: false,
  hidden: false,
  registered: false,
  cost: { input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite: 0.125 },
  released: "2026-09-22",
}
const modelDeepseek = {
  id: "deepseek/deepseek-v4.1-flash-1017",
  name: "DeepSeek V4.1 Flash 1017",
  context: 1048576,
  output: 32768,
  input: ["text"],
  vision: false,
  pass: false,
  hidden: true,
  registered: false,
  cost: { input: 0.3, output: 1.2, cacheRead: 0.3, cacheWrite: 0.3 },
  released: "2026-10-17",
}
const modelPass = {
  id: "deepseek/deepseek-v4.1-flash-1214",
  name: "DeepSeek V4.1 Flash 1214",
  context: 1040000,
  output: 131072,
  input: ["text", "image"],
  vision: true,
  pass: true,
  hidden: false,
  registered: true,
  cost: { input: 0.3, output: 1.2, cacheRead: 0.3, cacheWrite: 0.3 },
  released: "2026-12-01",
}
const modelOther = {
  id: "other/chat",
  name: "Other Chat",
  context: 131072,
  output: 32768,
  input: ["text"],
  vision: false,
  pass: false,
  hidden: false,
  registered: false,
  cost: null,
  released: null,
}

function baseBacking(overrides = {}) {
  return {
    providerID: "routerplus",
    providerName: "RouterPlus",
    baseURL: "https://api.routerplus.com/v1",
    configured: true,
    modelScope: "pass",
    passModelID: "deepseek/deepseek-v4.1-flash-1214",
    key: { present: true, mask: "tm_vk_…abcd (54 chars)", path: "/tmp/routerplus-key" },
    usage,
    usageError: null,
    models: [modelGpt, modelDeepseek, modelPass, modelOther],
    catalog: {
      fetchedAt: Date.now(),
      stale: false,
      error: null,
      count: 4,
      hiddenCount: 1,
      registeredCount: 1,
    },
    paths: { settings: "/tmp/routerplus.json", key: "/tmp/routerplus-key", cache: "/tmp/catalog.json" },
    ...overrides,
  }
}

let backing = baseBacking()
let calls = []
let failState = false
let verifyFail = false
let refreshFail = false
let testFail = false
let keyReject = false

function recompute() {
  const hasPass = backing.models.some((model) => model.id === backing.passModelID)
  let registered = 0
  for (const model of backing.models) {
    const inScope = backing.modelScope === "all" || model.id === backing.passModelID || !hasPass
    model.registered = !model.hidden && inScope
    if (model.registered) registered += 1
  }
  backing.catalog.count = backing.models.length
  backing.catalog.hiddenCount = backing.models.filter((model) => model.hidden).length
  backing.catalog.registeredCount = registered
}

async function fakeCall(path, options = {}) {
  const method = options.method ?? "GET"
  const body = options.body ? JSON.parse(options.body) : undefined
  calls.push({ path, method, body })
  if (failState && path === "/state") throw new Error("service unavailable")
  if (path === "/state" && method === "GET") return clone(backing)
  if (path === "/key" && method === "POST") {
    if (keyReject) throw new Error("RouterPlus rejected the key (HTTP 401 auth): invalid api key")
    backing.configured = true
    backing.key = { present: true, mask: "tm_vk_…wxyz (54 chars)", path: "/tmp/routerplus-key" }
    backing.usage = usage
    backing.usageError = null
    return { ok: true, usage, state: clone(backing) }
  }
  if (path === "/key" && method === "DELETE") {
    backing.configured = false
    backing.key = { present: false, mask: null, path: "/tmp/routerplus-key" }
    backing.usage = null
    backing.usageError = null
    return { ok: true, state: clone(backing) }
  }
  if (path === "/verify" && method === "POST") {
    if (verifyFail) {
      backing.usage = null
      backing.usageError = "ledger unavailable"
      return {
        ok: false,
        error: "ledger unavailable",
        status: 500,
        errorType: "gateway_error",
        requestId: null,
        state: clone(backing),
      }
    }
    backing.usage = usage
    return { ok: true, usage, state: clone(backing) }
  }
  if (path === "/catalog/refresh" && method === "POST") {
    if (refreshFail) throw new Error("Catalog refresh failed: HTTP 503")
    if (!backing.models.some((model) => model.id === "fresh/model")) {
      backing.models.push({ ...modelOther, id: "fresh/model", name: "Fresh Model" })
    }
    recompute()
    backing.catalog.stale = false
    return { ok: true, state: clone(backing) }
  }
  if (path === "/models/hidden" && method === "PUT") {
    const model = backing.models.find((item) => item.id === body.modelId)
    model.hidden = body.hidden
    recompute()
    return { ok: true, hidden: body.hidden, state: clone(backing) }
  }
  if (path === "/models/scope" && method === "PUT") {
    backing.modelScope = body.mode === "all" ? "all" : "pass"
    recompute()
    return { ok: true, modelScope: backing.modelScope, state: clone(backing) }
  }
  if (path === "/test" && method === "POST") {
    const model = body?.model ?? "gpt-6-luna"
    if (testFail) {
      return {
        ok: false,
        model,
        error: "Insufficient credits",
        errorType: "insufficient_quota",
        status: 429,
        requestId: "req-chat-fail",
        latencyMs: 21,
      }
    }
    return {
      ok: true,
      model,
      text: "ROUTERPLUS OK",
      costUsd: 0.000012,
      promptTokens: 12,
      completionTokens: 3,
      provider: "openai",
      attempts: 1,
      upstreamModel: model,
      requestId: "req-chat-ok",
      latencyMs: 123,
    }
  }
  throw new Error(`unexpected fake call ${method} ${path}`)
}

const snapshots = []
const controller = createPanelController({
  call: fakeCall,
  onChange: (state) => snapshots.push(state),
})

try {
  await check("refresh loads state and clears loading", async () => {
    await controller.refresh()
    assert.equal(controller.snapshot().loading, false)
    assert.equal(controller.snapshot().data.models.length, 4)
    assert.equal(controller.snapshot().data.modelScope, "pass")
    assert.equal(controller.snapshot().data.key.present, true)
  })

  await check("visibleModels applies hidden and text filters", async () => {
    assert.deepEqual(controller.visibleModels().map((m) => m.id), [
      "gpt-6-luna",
      "deepseek/deepseek-v4.1-flash-1214",
      "other/chat",
    ])
    controller.setFilter("deep")
    assert.deepEqual(controller.visibleModels().map((m) => m.id), [
      "deepseek/deepseek-v4.1-flash-1214",
    ])
    controller.setFilter("gpt")
    assert.deepEqual(controller.visibleModels().map((m) => m.id), ["gpt-6-luna"])
    controller.setFilter("")
    controller.setShowHidden(true)
    assert.deepEqual(
      controller.visibleModels().map((m) => m.id),
      [
        "gpt-6-luna",
        "deepseek/deepseek-v4.1-flash-1017",
        "deepseek/deepseek-v4.1-flash-1214",
        "other/chat",
      ],
    )
    controller.setShowHidden(false)
  })

  await check("saveKey validates client-side, posts the key, and reports rejection", async () => {
    calls = []
    assert.equal(await controller.saveKey("   "), false)
    assert.equal(calls.length, 0)
    assert.match(controller.snapshot().error, /Paste a RouterPlus API key/)
    controller.clearMessages()

    keyReject = true
    assert.equal(await controller.saveKey("tm_vk_bad"), false)
    keyReject = false
    assert.equal(calls[0].method, "POST")
    assert.equal(calls[0].path, "/key")
    assert.deepEqual(calls[0].body, { key: "tm_vk_bad" })
    assert.match(controller.snapshot().error, /rejected the key/)

    controller.setKeyFormOpen(true)
    assert.equal(controller.snapshot().keyFormOpen, true)
    assert.equal(await controller.saveKey("tm_vk_good"), true)
    assert.deepEqual(calls[1].body, { key: "tm_vk_good" })
    assert.equal(controller.snapshot().busy, null)
    assert.equal(controller.snapshot().keyFormOpen, false)
    assert.match(controller.snapshot().notice, /Key verified and saved · balance \$2\.50/)
    assert.equal(controller.snapshot().data.key.present, true)
  })

  await check("verifyKey reports success and surfaces RouterPlus error types on failure", async () => {
    calls = []
    assert.equal(await controller.verifyKey(), true)
    assert.equal(calls[0].path, "/verify")
    assert.equal(calls[0].method, "POST")
    assert.match(controller.snapshot().notice, /Key verified · balance \$2\.50/)

    verifyFail = true
    assert.equal(await controller.verifyKey(), false)
    verifyFail = false
    assert.equal(controller.snapshot().busy, null)
    assert.match(controller.snapshot().error, /Key check failed \(gateway_error\): ledger unavailable/)
  })

  await check("toggleHidden sends the patch and updates state", async () => {
    calls = []
    controller.clearMessages()
    assert.equal(await controller.toggleHidden("deepseek/deepseek-v4.1-flash-1017", false), true)
    assert.equal(calls[0].method, "PUT")
    assert.equal(calls[0].path, "/models/hidden")
    assert.deepEqual(calls[0].body, { modelId: "deepseek/deepseek-v4.1-flash-1017", hidden: false })
    assert.equal(controller.snapshot().data.catalog.hiddenCount, 0)
    assert.match(controller.snapshot().notice, /Shown deepseek/)
    assert.equal(await controller.toggleHidden("gpt-6-luna", true), true)
    assert.equal(controller.snapshot().data.models.find((m) => m.id === "gpt-6-luna").hidden, true)
    await controller.toggleHidden("gpt-6-luna", false)
  })

  await check("setModelScope switches between Pass-only and all catalog models", async () => {
    calls = []
    controller.clearMessages()
    assert.equal(await controller.setModelScope("all"), true)
    assert.equal(calls[0].method, "PUT")
    assert.equal(calls[0].path, "/models/scope")
    assert.deepEqual(calls[0].body, { mode: "all" })
    assert.equal(controller.snapshot().data.modelScope, "all")
    assert.equal(controller.snapshot().data.catalog.registeredCount, 4)
    assert.match(controller.snapshot().notice, /Picker now shows all 4 chat models/)

    assert.equal(await controller.setModelScope("pass"), true)
    assert.deepEqual(calls[1].body, { mode: "pass" })
    assert.equal(controller.snapshot().data.modelScope, "pass")
    assert.equal(controller.snapshot().data.catalog.registeredCount, 1)
    assert.match(controller.snapshot().notice, /Pass model/)
  })

  await check("refreshCatalog updates the inventory and surfaces failures", async () => {
    calls = []
    assert.equal(await controller.refreshCatalog(), true)
    assert.equal(calls[0].path, "/catalog/refresh")
    assert.equal(controller.snapshot().data.catalog.count, 5)
    assert.match(controller.snapshot().notice, /Catalog refreshed · 5 chat models/)

    refreshFail = true
    assert.equal(await controller.refreshCatalog(), false)
    refreshFail = false
    assert.match(controller.snapshot().error, /Catalog refresh failed/)
  })

  await check("runTest stores the test result and clears busy", async () => {
    calls = []
    controller.clearMessages()
    const ok = await controller.runTest("gpt-6-luna")
    assert.equal(ok.ok, true)
    assert.equal(calls[0].path, "/test")
    assert.deepEqual(calls[0].body, { model: "gpt-6-luna" })
    assert.equal(controller.snapshot().busy, null)
    assert.equal(controller.snapshot().testResult.text, "ROUTERPLUS OK")
    assert.equal(controller.snapshot().testResult.costUsd, 0.000012)

    testFail = true
    const failed = await controller.runTest()
    testFail = false
    assert.equal(failed.ok, false)
    assert.equal(controller.snapshot().testResult.errorType, "insufficient_quota")
    assert.equal(controller.snapshot().testResult.requestId, "req-chat-fail")
    assert.deepEqual(calls[1].body, {})
    assert.equal(controller.snapshot().error, null, "a failed test call belongs in the test card, not the global banner")
  })

  await check("clearKey resets key, usage, and the test result", async () => {
    calls = []
    assert.equal(await controller.clearKey(), true)
    assert.equal(calls[0].method, "DELETE")
    assert.equal(calls[0].path, "/key")
    assert.equal(controller.snapshot().data.key.present, false)
    assert.equal(controller.snapshot().data.usage, null)
    assert.equal(controller.snapshot().testResult, null)
    assert.match(controller.snapshot().notice, /Key removed/)
  })

  await check("refresh errors are surfaced and recover on the next refresh", async () => {
    failState = true
    await controller.refresh()
    assert.match(controller.snapshot().error, /service unavailable/)
    failState = false
    await controller.refresh()
    assert.equal(controller.snapshot().error, null)
    assert.equal(controller.snapshot().data.providerID, "routerplus")
  })

  await check("package manifest parses and the built panel, service, plugin, and logo are present", async () => {
    const manifestText = readFileSync(resolve(projectDir, "package.json"), "utf8")
    const parsed = parseManifestJson(manifestText)
    assert.equal(parsed.ok, true, parsed.ok ? "" : parsed.message)
    const manifest = parsed.manifest
    const pkg = JSON.parse(manifestText)
    assert.equal(pkg.openchamber.id, "routerplus")
    assert.equal(pkg.openchamber.name, "RouterPlus")
    assert.equal(manifest.contributes.panel.id, "routerplus")
    assert.equal(manifest.contributes.opencodePlugin, "plugin")
    assert.equal(manifest.contributes.service.entry, "service/main.js")
    assert.equal(manifest.contributes.service.runtime, "host")
    assert.deepEqual(manifest.contributes.service.provides, ["quota"])
    assert.equal(manifest.contributes.panel.entry, "panel/index.html")
    assert.ok(manifest.contributes.providerLogos.routerplus)
    assert.ok(manifest.contributes.filesystem.includes("~/.config/opencode/routerplus-key"))
    assert.ok(manifest.contributes.filesystem.includes("~/.config/opencode/routerplus.json"))

    assert.equal(pkg.name, "openchamber-routerplus")
    assert.equal(pkg.version, "1.0.0")
    assert.equal(pkg.scripts.build, "bun scripts/build-panel.mjs")

    assert.match(
      readFileSync(resolve(projectDir, "panel/index.html"), "utf8"),
      /<script src="main\.js"><\/script>/,
    )
    const builtPath = resolve(projectDir, "panel/main.js")
    const built = readFileSync(builtPath, "utf8")
    assert.ok(statSync(builtPath).size > 1000)
    assert.ok(built.includes("RouterPlus"))
    assert.ok(!built.includes("import "), "panel/main.js must be a classic IIFE without ESM imports")
    assert.ok(statSync(builtPath).mtimeMs >= statSync(resolve(projectDir, "panel/src/main.js")).mtimeMs)
    assert.ok(statSync(builtPath).mtimeMs >= statSync(resolve(projectDir, "panel/src/controller.js")).mtimeMs)

    for (const file of ["logos/routerplus.svg", "plugin/index.js", "plugin/core.js", "service/main.js", "plugin/models.json"]) {
      assert.equal(existsSync(resolve(projectDir, file)), true, `${file} should exist`)
    }
    const logo = readFileSync(resolve(projectDir, "logos/routerplus.svg"), "utf8")
    assert.match(logo, /viewBox="0 0 24 24"/)
    assert.match(logo, /fill="currentColor"/, "rail icon is painted as a currentColor mask")
    assert.doesNotMatch(logo, /<rect/, "rail icon must have a transparent background")
  })
} finally {
  // no resources to close
}

for (const line of results) console.log(line)
console.log(`\n${results.length} panel checks passed`)
