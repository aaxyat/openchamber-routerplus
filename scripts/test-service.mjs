// Service-side tests: the real service process talks over HTTP to a mock
// RouterPlus gateway and asserts key files, settings, catalog cache, test
// calls, and OpenChamber's quota protocol.
// Run: node scripts/test-service.mjs

import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import http from "node:http"
import { existsSync, mkdtempSync, mkdirSync, readFileSync, statSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

import { quotaProviderSchemasV1 } from "@openchamber/sdk/schemas"

const usageReadSchema = quotaProviderSchemasV1.data["usage.read"]
const projectDir = fileURLToPath(new URL("..", import.meta.url))
const home = mkdtempSync(join(tmpdir(), "routerplus-service-test-"))
const configDir = join(home, ".config", "opencode")
mkdirSync(configDir, { recursive: true })

const KEY = "tm_vk_0123456789abcdef0123456789abcdef0123456789abcdef"
const KEY_TWO = "tm_vk_fedcba9876543210fedcba9876543210fedcba9876543210"

const catalog = {
  models: [
    {
      id: "deepseek/deepseek-v4.1-flash-1214",
      display_name: "DeepSeek V4.1 Flash 1214",
      context_length: 1040000,
      max_output_tokens: 131072,
      output_modalities: ["text"],
      pricing_usd_per_million: { prompt: "0.3", completion: "1.2" },
      released: "2026-12-01",
    },
    {
      id: "gpt-6-luna",
      display_name: "GPT-6 Luna",
      context_length: 1050000,
      max_output_tokens: 128000,
      output_modalities: ["text"],
      pricing_usd_per_million: { prompt: "0.1", cached_prompt: "0.01", cache_write: "0.125", completion: "0.5" },
      released: "2026-09-22",
    },
    {
      id: "deepseek/deepseek-v4.1-flash-1017",
      display_name: "DeepSeek V4.1 Flash 1017",
      context_length: 1048576,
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
  ],
}

const liveModels = {
  data: [
    { id: "deepseek/deepseek-v4.1-flash-1214", architecture: { input_modalities: ["text", "image", "file"], output_modalities: ["text"] } },
    { id: "gpt-6-luna", architecture: { input_modalities: ["text", "image", "file"], output_modalities: ["text"] } },
    { id: "deepseek/deepseek-v4.1-flash-1017", architecture: { input_modalities: ["text"], output_modalities: ["text"] } },
    { id: "rp-luna", architecture: { input_modalities: ["text", "image"], output_modalities: ["text"] } },
  ],
}

const stub = {
  catalogFail: false,
  catalogCalls: 0,
  modelsCalls: 0,
  usageCalls: 0,
  usageMode: "ok",
  lastAuth: null,
  lastChat: null,
}

const goodUsage = { balance_usd: 2.5, credited_usd: 10, spent_usd: 7.5, recent_attempts: [{ request_id: "r0" }] }
const passUsage = {
  balance_usd: 0,
  credited_usd: 0,
  spent_usd: 0,
  recent_attempts: [
    {
      request_id: "p1",
      cost_usd: 0,
      billing_source: "house",
      model: "deepseek/deepseek-v4.1-flash-1214",
      inference_cost_usd: 0.0123,
      price_snapshot_id: "pass:deepseek-peak-2026-12",
    },
    {
      request_id: "p2",
      cost_usd: 0,
      billing_source: "house",
      model: "deepseek/deepseek-v4.1-flash-1214",
      inference_cost_usd: 0.0004,
      price_snapshot_id: "pass:deepseek-peak-2026-12",
    },
  ],
}

const stubServer = http.createServer((req, res) => {
  const url = new URL(req.url ?? "/", "http://127.0.0.1")
  const send = (status, body, headers = {}) => {
    if (typeof body === "string") {
      res.writeHead(status, { "content-type": "text/html", ...headers })
      res.end(body)
      return
    }
    res.writeHead(status, { "content-type": "application/json", ...headers })
    res.end(JSON.stringify(body))
  }
  let raw = ""
  req.on("data", (chunk) => (raw += chunk))
  req.on("end", () => {
    if (url.pathname === "/api/models.json") {
      stub.catalogCalls += 1
      if (stub.catalogFail) return send(503, "<html>maintenance</html>")
      return send(200, catalog)
    }
    const auth = req.headers.authorization ?? null
    if (url.pathname.startsWith("/v1/")) {
      const token = auth?.startsWith("Bearer ") ? auth.slice(7) : null
      if (token !== KEY && token !== KEY_TWO) {
        return send(401, { error: { message: "invalid api key", metadata: { error_type: "auth" } } }, { "x-request-id": "req-unauth" })
      }
    }
    if (url.pathname === "/v1/models") {
      stub.modelsCalls += 1
      stub.lastAuth = auth
      return send(200, liveModels)
    }
    if (url.pathname === "/v1/usage") {
      stub.usageCalls += 1
      stub.lastAuth = auth
      if (stub.usageMode === "fail") {
        return send(500, { error: { message: "ledger unavailable", metadata: { error_type: "gateway_error" } } })
      }
      if (stub.usageMode === "null") {
        return send(200, { balance_usd: null, credited_usd: null, spent_usd: null, recent_attempts: [] })
      }
      if (stub.usageMode === "pass") return send(200, passUsage)
      return send(200, goodUsage)
    }
    if (url.pathname === "/v1/chat/completions" && req.method === "POST") {
      let body = null
      try {
        body = JSON.parse(raw)
      } catch {}
      stub.lastChat = body
      if (stub.chatFail) {
        return send(
          429,
          { error: { message: "Insufficient credits", metadata: { error_type: "insufficient_quota" } } },
          { "x-request-id": "req-chat-fail" },
        )
      }
      return send(
        200,
        {
          id: "chatcmpl-1",
          object: "chat.completion",
          model: body?.model,
          choices: [{ index: 0, message: { role: "assistant", content: "ROUTERPLUS OK" }, finish_reason: "stop" }],
          usage: { prompt_tokens: 12, completion_tokens: 3, total_tokens: 15, cost: 0.000012 },
        },
        {
          "x-request-id": "req-chat-ok",
          "x-tm-provider": "openai",
          "x-tm-attempts": "1",
          "x-tm-upstream-model": body?.model,
        },
      )
    }
    return send(404, { error: "unexpected" })
  })
})
stub.chatFail = false
await new Promise((resolve) => stubServer.listen(0, "127.0.0.1", resolve))
const stubPort = stubServer.address().port
const apiBase = `http://127.0.0.1:${stubPort}/v1`
const catalogURL = `http://127.0.0.1:${stubPort}/api/models.json`

const PORT = 59000 + Math.floor(Math.random() * 1500)
const TOKEN = "routerplus-test-token"
const child = spawn(process.execPath, ["service/main.js"], {
  cwd: projectDir,
  env: {
    ...process.env,
    HOME: home,
    OPENCHAMBER_SERVICE_PORT: String(PORT),
    OPENCHAMBER_SERVICE_TOKEN: TOKEN,
    ROUTERPLUS_API_BASE: apiBase,
    ROUTERPLUS_CATALOG_URL: catalogURL,
    ROUTERPLUS_TIMEOUT_MS: "1500",
    ROUTERPLUS_TEST_TIMEOUT_MS: "3000",
  },
  stdio: ["ignore", "pipe", "pipe"],
})
let stderr = ""
child.stderr.on("data", (chunk) => {
  stderr += chunk.toString()
})
let exited = null
child.on("exit", (code, signal) => {
  exited = { code, signal }
})

async function waitForHealth() {
  for (let attempt = 0; attempt < 80; attempt += 1) {
    if (exited) throw new Error(`service exited early (${exited.code}/${exited.signal}). stderr: ${stderr}`)
    try {
      const response = await fetch(`http://127.0.0.1:${PORT}/health`, {
        headers: { authorization: `Bearer ${TOKEN}` },
      })
      if (response.ok) return
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  throw new Error(`service never became healthy. stderr: ${stderr}`)
}

const call = async (path, { method = "GET", body, token = TOKEN } = {}) => {
  const response = await fetch(`http://127.0.0.1:${PORT}${path}`, {
    method,
    headers: {
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
    },
    body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
  })
  const text = await response.text()
  let json = null
  try {
    json = text ? JSON.parse(text) : null
  } catch {}
  return { status: response.status, json, text }
}

const results = []
const check = async (name, fn) => {
  await fn()
  results.push(`  ok    ${name}`)
}

const settingsPath = join(configDir, "routerplus.json")
const keyPath = join(configDir, "routerplus-key")
const cachePath = join(home, ".cache", "routerplus", "catalog.json")

try {
  await waitForHealth()

  await check("health and state require the service bearer token", async () => {
    assert.equal((await fetch(`http://127.0.0.1:${PORT}/health`)).status, 401)
    assert.equal((await call("/state", { token: null })).status, 401)
    const health = await call("/health")
    assert.equal(health.status, 200)
    assert.equal(health.json.ok, true)
  })

  await check("empty state reports not configured and lists chat models from the catalog", async () => {
    const state = await call("/state")
    assert.equal(state.status, 200)
    assert.equal(state.json.providerID, "routerplus")
    assert.equal(state.json.baseURL, apiBase)
    assert.equal(state.json.configured, false)
    assert.equal(state.json.key.present, false)
    assert.equal(state.json.key.path, keyPath)
    assert.equal(state.json.usage, null)
    assert.equal(state.json.usageError, null)
    assert.equal(state.json.paths.settings, settingsPath)
    assert.equal(state.json.paths.cache, cachePath)
    assert.equal(state.json.modelScope, "pass")
    assert.equal(state.json.passModelID, "deepseek/deepseek-v4.1-flash-1214")
    assert.deepEqual(state.json.models.map((m) => m.id), [
      "deepseek/deepseek-v4.1-flash-1017",
      "deepseek/deepseek-v4.1-flash-1214",
      "gpt-6-luna",
    ])
    const gpt = state.json.models.find((m) => m.id === "gpt-6-luna")
    assert.equal(gpt.context, 1050000)
    assert.equal(gpt.output, 128000)
    assert.equal(gpt.vision, false, "no key yet, so /v1/models modalities are unknown")
    assert.equal(gpt.hidden, false)
    assert.equal(gpt.pass, false)
    assert.equal(gpt.registered, false, "Pass-only scope registers only the Pass model")
    const pass = state.json.models.find((m) => m.id === "deepseek/deepseek-v4.1-flash-1214")
    assert.equal(pass.pass, true)
    assert.equal(pass.registered, true)
    assert.deepEqual(pass.reasoning, ["none", "low", "medium", "high", "max"])
    const deepseek = state.json.models.find((m) => m.id === "deepseek/deepseek-v4.1-flash-1017")
    assert.equal(deepseek.output, 32768)
    assert.equal(deepseek.registered, false)
    assert.equal(state.json.catalog.count, 3)
    assert.equal(state.json.catalog.registeredCount, 1)
    assert.equal(state.json.catalog.stale, false)
    assert.equal(stub.modelsCalls, 0)
    assert.equal(statSync(cachePath).mode & 0o777, 0o600)
  })

  await check("saving a key rejects bad input, refuses a key RouterPlus rejects, and validates a good one", async () => {
    const empty = await call("/key", { method: "POST", body: { key: "   " } })
    assert.equal(empty.status, 400)
    assert.equal(existsSync(keyPath), false)

    const bad = await call("/key", { method: "POST", body: { key: "tm_vk_wrong" } })
    assert.equal(bad.status, 400)
    assert.match(bad.json.error, /rejected the key/i)
    assert.match(bad.json.error, /auth/)
    assert.equal(existsSync(keyPath), false, "a refused key must not be stored")
    assert.equal(bad.text.includes("tm_vk_wrong"), false)

    const saved = await call("/key", { method: "POST", body: { key: ` ${KEY} ` } })
    assert.equal(saved.status, 200)
    assert.equal(saved.json.ok, true)
    assert.equal(saved.json.usage.balanceUsd, 2.5)
    assert.equal(statSync(keyPath).mode & 0o777, 0o600)
    assert.equal(readFileSync(keyPath, "utf8"), KEY)
    assert.equal(saved.json.state.configured, true)
    assert.equal(saved.json.state.key.present, true)
    assert.match(saved.json.state.key.mask, /\(54 chars\)$/)
    assert.equal(saved.text.includes(KEY), false, "raw key must never appear in a response")
    assert.equal(stub.lastAuth, `Bearer ${KEY}`)
    assert.ok(stub.modelsCalls >= 1, "saving a key refreshes modalities from /v1/models")
    const gpt = saved.json.state.models.find((m) => m.id === "gpt-6-luna")
    assert.equal(gpt.vision, true)
    const deepseek = saved.json.state.models.find((m) => m.id === "deepseek/deepseek-v4.1-flash-1017")
    assert.equal(deepseek.vision, false)
    assert.equal(saved.json.state.usage.balanceUsd, 2.5)
    assert.equal(saved.json.state.usage.creditedUsd, 10)
    assert.equal(saved.json.state.usage.spentUsd, 7.5)
    assert.equal(JSON.stringify(saved.json.state).includes(KEY), false)
  })

  await check("hidden-model toggles persist to settings mode 600 and update state", async () => {
    const hidden = await call("/models/hidden", {
      method: "PUT",
      body: { modelId: "deepseek/deepseek-v4.1-flash-1017", hidden: true },
    })
    assert.equal(hidden.status, 200)
    assert.equal(hidden.json.hidden, true)
    assert.equal(statSync(settingsPath).mode & 0o777, 0o600)
    assert.deepEqual(JSON.parse(readFileSync(settingsPath, "utf8")), {
      version: 1,
      hiddenModels: ["deepseek/deepseek-v4.1-flash-1017"],
      modelScope: "pass",
    })
    assert.equal(hidden.json.state.catalog.hiddenCount, 1)
    assert.equal(
      hidden.json.state.models.find((m) => m.id === "deepseek/deepseek-v4.1-flash-1017").hidden,
      true,
    )

    const unknown = await call("/models/hidden", { method: "PUT", body: { modelId: "nope/nope", hidden: true } })
    assert.equal(unknown.status, 400)
    const badBody = await call("/models/hidden", {
      method: "PUT",
      body: { modelId: "gpt-6-luna", hidden: "yes" },
    })
    assert.equal(badBody.status, 400)

    const shown = await call("/models/hidden", {
      method: "PUT",
      body: { modelId: "deepseek/deepseek-v4.1-flash-1017", hidden: false },
    })
    assert.equal(shown.status, 200)
    assert.equal(shown.json.state.catalog.hiddenCount, 0)
  })

  await check("model scope switches between Pass-only (1 model) and all catalog chat models", async () => {
    const bad = await call("/models/scope", { method: "PUT", body: { mode: "everything" } })
    assert.equal(bad.status, 400)

    const all = await call("/models/scope", { method: "PUT", body: { mode: "all" } })
    assert.equal(all.status, 200)
    assert.equal(all.json.ok, true)
    assert.equal(all.json.modelScope, "all")
    assert.equal(all.json.state.modelScope, "all")
    assert.equal(all.json.state.catalog.registeredCount, 3)
    assert.equal(all.json.state.models.every((model) => model.registered), true)
    assert.equal(JSON.parse(readFileSync(settingsPath, "utf8")).modelScope, "all")

    // Hiding still removes a model from the picker in all scope.
    const hidden = await call("/models/hidden", {
      method: "PUT",
      body: { modelId: "gpt-6-luna", hidden: true },
    })
    assert.equal(hidden.json.state.catalog.registeredCount, 2)
    assert.equal(
      hidden.json.state.models.find((m) => m.id === "gpt-6-luna").registered,
      false,
    )
    await call("/models/hidden", {
      method: "PUT",
      body: { modelId: "gpt-6-luna", hidden: false },
    })

    const pass = await call("/models/scope", { method: "PUT", body: { mode: "pass" } })
    assert.equal(pass.status, 200)
    assert.equal(pass.json.state.modelScope, "pass")
    assert.equal(pass.json.state.catalog.registeredCount, 1)
    assert.equal(
      pass.json.state.models.find((m) => m.id === "deepseek/deepseek-v4.1-flash-1214").registered,
      true,
    )
    assert.equal(
      pass.json.state.models.find((m) => m.id === "deepseek/deepseek-v4.1-flash-1017").registered,
      false,
    )
  })

  await check("catalog refresh picks up new chat models and surfaces failures", async () => {
    catalog.models.push({
      id: "new/model-x",
      display_name: "New Model X",
      context_length: 200000,
      max_output_tokens: 16000,
      output_modalities: ["text"],
      pricing_usd_per_million: { prompt: "0.5", completion: "1.5" },
    })
    try {
      const refreshed = await call("/catalog/refresh", { method: "POST" })
      assert.equal(refreshed.status, 200)
      assert.equal(refreshed.json.ok, true)
      assert.equal(refreshed.json.state.catalog.count, 4)
      assert.ok(refreshed.json.state.models.some((m) => m.id === "new/model-x"))

      stub.catalogFail = true
      const failed = await call("/catalog/refresh", { method: "POST" })
      assert.equal(failed.status, 502)
      assert.match(failed.json.error, /Catalog refresh failed/)
      assert.match(failed.json.error, /503/)
    } finally {
      stub.catalogFail = false
      catalog.models = catalog.models.filter((m) => m.id !== "new/model-x")
    }
  })

  await check("test call sends a 64-token request and reports cost, route, and request id", async () => {
    const result = await call("/test", { method: "POST", body: {} })
    assert.equal(result.status, 200)
    assert.equal(result.json.ok, true)
    assert.equal(result.json.model, "deepseek/deepseek-v4.1-flash-1214")
    assert.equal(result.json.text, "ROUTERPLUS OK")
    assert.equal(result.json.costUsd, 0.000012)
    assert.equal(result.json.promptTokens, 12)
    assert.equal(result.json.completionTokens, 3)
    assert.equal(result.json.provider, "openai")
    assert.equal(result.json.attempts, 1)
    assert.equal(result.json.requestId, "req-chat-ok")
    assert.ok(result.json.latencyMs >= 0)
    assert.equal(stub.lastChat.model, "deepseek/deepseek-v4.1-flash-1214")
    assert.equal(stub.lastChat.max_tokens, 64)
    assert.equal(stub.lastChat.messages.length, 1)
    assert.equal(result.text.includes(KEY), false)

    const explicit = await call("/test", { method: "POST", body: { model: "deepseek/deepseek-v4.1-flash-1017" } })
    assert.equal(explicit.json.ok, true)
    assert.equal(stub.lastChat.model, "deepseek/deepseek-v4.1-flash-1017")

    const unknown = await call("/test", { method: "POST", body: { model: "nope/nope" } })
    assert.equal(unknown.status, 400)
  })

  await check("test call surfaces RouterPlus error types without throwing", async () => {
    stub.chatFail = true
    const failed = await call("/test", { method: "POST", body: {} })
    stub.chatFail = false
    assert.equal(failed.status, 200)
    assert.equal(failed.json.ok, false)
    assert.equal(failed.json.model, "deepseek/deepseek-v4.1-flash-1214")
    assert.equal(failed.json.errorType, "insufficient_quota")
    assert.equal(failed.json.status, 429)
    assert.equal(failed.json.requestId, "req-chat-fail")
    assert.match(failed.json.error, /Insufficient credits/)
  })

  await check("quota wire maps RouterPlus balance and spend into OpenChamber's schema", async () => {
    const ok = await call("/quota", {
      method: "POST",
      body: { v: 1, requestId: "q1", method: "usage.read", provider: "routerplus", input: {} },
    })
    assert.equal(ok.status, 200)
    assert.equal(ok.json.ok, true)
    const parsed = usageReadSchema.parse(ok.json.data)
    assert.equal(parsed.ok, true)
    assert.equal(parsed.configured, true)
    assert.equal(parsed.planLabel, "RouterPlus")
    assert.equal(parsed.usage.windows.Spent.value.kind, "spend")
    assert.equal(parsed.usage.windows.Spent.value.spent, 7.5)
    assert.equal(parsed.usage.windows.Spent.value.limit, 10)
    assert.equal(parsed.usage.windows.Spent.usedPercent, 75)
    assert.equal(parsed.usage.windows.Spent.valueLabel, "$7.50 of $10.00")
    assert.equal(parsed.usage.windows.Balance.valueLabel, "$2.50")
    assert.equal(stub.lastAuth, `Bearer ${KEY}`)

    stub.usageMode = "null"
    const nulls = await call("/quota", {
      method: "POST",
      body: { v: 1, requestId: "q2", method: "usage.read", provider: "routerplus", input: {} },
    })
    stub.usageMode = "ok"
    const parsedNulls = usageReadSchema.parse(nulls.json.data)
    assert.equal(parsedNulls.ok, true)
    assert.equal(parsedNulls.configured, true)
    assert.equal(parsedNulls.usage, null)
    assert.match(parsedNulls.error, /no org-level balance/)

    stub.usageMode = "pass"
    const passQuota = await call("/quota", {
      method: "POST",
      body: { v: 1, requestId: "q-pass", method: "usage.read", provider: "routerplus", input: {} },
    })
    stub.usageMode = "ok"
    const parsedPass = usageReadSchema.parse(passQuota.json.data)
    assert.equal(parsedPass.ok, true)
    assert.equal(parsedPass.usage.windows.Spent, undefined)
    assert.equal(parsedPass.usage.windows.Balance, undefined)
    assert.equal(parsedPass.usage.windows["Pass (last 20)"].valueLabel, "$0.01 drawn")
    assert.equal(parsedPass.usage.windows["Pass (last 20)"].value.spent, 0.0127)

    stub.usageMode = "fail"
    const down = await call("/quota", {
      method: "POST",
      body: { v: 1, requestId: "q3", method: "usage.read", provider: "routerplus", input: {} },
    })
    stub.usageMode = "ok"
    const parsedDown = usageReadSchema.parse(down.json.data)
    assert.equal(parsedDown.ok, true)
    assert.equal(parsedDown.configured, true)
    assert.equal(parsedDown.usage, null)
    assert.match(parsedDown.error, /usage read failed/)
    assert.match(parsedDown.error, /HTTP 500/)

    const malformed = await call("/quota", { method: "POST", body: "{" })
    assert.equal(malformed.status, 200)
    assert.equal(malformed.json.ok, false)
    const unsupported = await call("/quota", { method: "POST", body: { v: 1, method: "other" } })
    assert.equal(unsupported.json.ok, false)
  })

  await check("verify reports success, then surfaces a rejected key check", async () => {
    const ok = await call("/verify", { method: "POST" })
    assert.equal(ok.status, 200)
    assert.equal(ok.json.ok, true)
    assert.equal(ok.json.usage.balanceUsd, 2.5)
    assert.equal(ok.json.state.configured, true)

    stub.usageMode = "fail"
    const failed = await call("/verify", { method: "POST" })
    stub.usageMode = "ok"
    assert.equal(failed.status, 200)
    assert.equal(failed.json.ok, false)
    assert.equal(failed.json.status, 500)
    assert.match(failed.json.error, /ledger unavailable/)
    assert.equal(failed.json.state.usage, null)
    assert.match(failed.json.state.usageError, /ledger unavailable/)
  })

  await check("removing the key clears state and disables key-dependent routes", async () => {
    const removed = await call("/key", { method: "DELETE" })
    assert.equal(removed.status, 200)
    assert.equal(removed.json.ok, true)
    assert.equal(existsSync(keyPath), false)
    assert.equal(removed.json.state.configured, false)
    assert.equal(removed.json.state.key.present, false)
    assert.equal(removed.json.state.usage, null)
    assert.equal(removed.json.state.usageError, null)
    assert.equal(removed.text.includes(KEY), false)

    const noKeyTest = await call("/test", { method: "POST", body: {} })
    assert.equal(noKeyTest.status, 400)
    assert.match(noKeyTest.json.error, /Add a RouterPlus API key/)

    const noKeyVerify = await call("/verify", { method: "POST" })
    assert.equal(noKeyVerify.status, 400)

    const noKeyQuota = await call("/quota", {
      method: "POST",
      body: { v: 1, requestId: "q4", method: "usage.read", provider: "routerplus", input: {} },
    })
    const parsed = usageReadSchema.parse(noKeyQuota.json.data)
    assert.equal(parsed.ok, true)
    assert.equal(parsed.configured, false)
    assert.equal(parsed.usage, null)
  })

  await check("a replacement key is validated and stored", async () => {
    const saved = await call("/key", { method: "POST", body: { key: KEY_TWO } })
    assert.equal(saved.status, 200)
    assert.equal(readFileSync(keyPath, "utf8"), KEY_TWO)
    assert.equal(stub.lastAuth, `Bearer ${KEY_TWO}`)
    assert.equal(saved.text.includes(KEY_TWO), false)
  })

  for (const line of results) console.log(line)
  console.log(`\n${results.length} service checks passed`)
} finally {
  child.kill("SIGTERM")
  stubServer.close()
}
