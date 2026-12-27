// RouterPlus — OpenCode v2 plugin half.
//
// Registers provider `routerplus` on the OpenAI-compatible runtime pointed at
// https://api.routerplus.com/v1. The API key is read from the 0600 key file at
// transform time (OpenCode never resolves {file:...} for providers added
// through ctx.provider.transform). Models come from RouterPlus's public
// catalog merged with /v1/models input modalities; plugin/models.json is the
// offline fallback.

import { existsSync, watch } from "node:fs"
import { basename, dirname } from "node:path"

import {
  API_BASE_DEFAULT,
  CACHE_DIR,
  CATALOG_URL_DEFAULT,
  KEY_PATH,
  PLUGIN_TIMEOUT_MS,
  PROVIDER_ID,
  PROVIDER_NAME,
  SETTINGS_PATH,
  loadCatalog,
  readKey,
  selectPickerModels,
  tryReadSettings,
} from "./core.js"

const OPENAI_COMPATIBLE_PACKAGE = "@opencode/ai/providers/openai-compatible"
const RELOAD_DEBOUNCE_MS = 150

async function loadSdk() {
  try {
    return await import("@opencode/plugin")
  } catch {
    return null
  }
}

function modelInfo(sdk, model) {
  const capabilities = {
    tools: true,
    input: model.input,
    output: ["text"],
  }
  const limit = { context: model.context, output: model.output }
  // OpenCode variants merge their settings into the model request options;
  // the OpenAI-compatible runtime sends reasoningEffort as reasoning_effort.
  const variants = (model.reasoning ?? []).map((level) => ({
    id: level,
    settings: { reasoningEffort: level },
  }))
  const cost = model.cost
    ? [
        {
          input: model.cost.input ?? 0,
          output: model.cost.output ?? 0,
          cache: {
            read: model.cost.cacheRead ?? 0,
            write: model.cost.cacheWrite ?? 0,
          },
        },
      ]
    : []
  const time = { released: model.released ? Date.parse(model.released) : 0 }

  if (!sdk) {
    return {
      id: model.id,
      providerID: PROVIDER_ID,
      modelID: model.id,
      name: model.name,
      capabilities,
      limit,
      variants,
      cost,
      time,
      status: "active",
      enabled: true,
    }
  }

  return {
    ...sdk.Model.Info.default(sdk.Provider.ID.make(PROVIDER_ID), sdk.Model.ID.make(model.id)),
    name: model.name,
    capabilities,
    limit,
    variants,
    cost,
    time,
  }
}

function providerInfo(sdk, apiKey, apiBase) {
  const overlay = {
    id: PROVIDER_ID,
    name: PROVIDER_NAME,
    package: OPENAI_COMPATIBLE_PACKAGE,
    activation: "enabled",
    settings: {
      baseURL: apiBase,
      apiKey: apiKey ?? "",
    },
  }
  if (!sdk) return overlay
  return {
    ...sdk.Provider.Info.empty(sdk.Provider.ID.make(PROVIDER_ID)),
    ...overlay,
  }
}

function findHeader(headers, name) {
  if (!headers || typeof headers !== "object") return undefined
  const lower = name.toLowerCase()
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === lower && typeof value === "string" && value.trim()) return value.trim()
  }
  return undefined
}

// RouterPlus reads the session id from `session_id`, `x-session-id`,
// `x-session-affinity`, or `x-claude-code-session-id`, in that order, and uses
// it for provider prompt-cache affinity (`prompt_cache_key` on OpenAI routes,
// `x-session-id` on MorphLLM). A valid value is 1-256 printable ASCII chars.
//
// OpenCode v2 already sets `X-Session-Id` and `x-session-affinity` on every
// session model request to the session's stable SessionAffinity id
// (parentID ?? fork.sessionID ?? id). This hook guarantees the canonical
// lowercase `x-session-id` reaches RouterPlus even if a host stops sending it.
export function ensureRouterPlusSessionHeader(request) {
  if (!request || typeof request !== "object") return request
  const providerID = request.model?.providerID
  if (providerID !== undefined && providerID !== PROVIDER_ID) return request
  const headers =
    request.headers && typeof request.headers === "object"
      ? request.headers
      : (request.headers = {})
  if (findHeader(headers, "x-session-id")) return request
  const preferred =
    findHeader(headers, "x-session-affinity") ??
    findHeader(headers, "x-opencode-session-id") ??
    (typeof request.sessionID === "string" ? request.sessionID : "")
  const clean = String(preferred).replace(/[^\x20-\x7e]/g, "").slice(0, 256)
  if (!clean) return request
  headers["x-session-id"] = clean
  return request
}

export default {
  id: PROVIDER_ID,
  async setup(ctx) {
    const apiBase = String(process.env.ROUTERPLUS_API_BASE ?? "").trim() || API_BASE_DEFAULT
    const catalogUrl = String(process.env.ROUTERPLUS_CATALOG_URL ?? "").trim() || CATALOG_URL_DEFAULT
    const sdk = await loadSdk()

    const load = () =>
      loadCatalog({
        key: readKey(undefined, { allowEnv: true }),
        apiBase,
        catalogUrl,
        timeout: PLUGIN_TIMEOUT_MS,
      })

    let catalog = await load()

    await ctx.provider.transform((editor) => {
      const settings = tryReadSettings()
      const key = readKey(undefined, { allowEnv: true }) ?? ""
      const info = providerInfo(sdk, key, apiBase)

      editor.update(PROVIDER_ID, (provider) => {
        provider.name = info.name
        provider.package = info.package
        provider.activation = "enabled"
        provider.canonical = undefined
        provider.settings = {
          ...(provider.settings ?? {}),
          baseURL: info.settings.baseURL,
          apiKey: info.settings.apiKey,
        }
      })

      const models = selectPickerModels(catalog.models, settings).map((model) => modelInfo(sdk, model))
      editor.models.set(PROVIDER_ID, models)
    })

    // Sticky routing: every request for a session carries one stable session
    // id header so RouterPlus keeps prompt caches on the same provider.
    if (typeof ctx.session?.hook === "function") {
      try {
        await ctx.session.hook(
          "model.request",
          (request) => {
            ensureRouterPlusSessionHeader(request)
          },
          { providerID: PROVIDER_ID },
        )
      } catch {
        // Hosts without the session hook keep OpenCode's built-in headers.
      }
    }

    // A transform only replays when the registry changes. The panel writes the
    // key, settings, and catalog cache without touching the registry, so watch
    // those files and reload so edits take effect on the next request.
    let reloadTimer = null
    const watchers = []
    const watched = new Set()
    const watchFilters = new Map()

    const scheduleReload = () => {
      if (reloadTimer) clearTimeout(reloadTimer)
      reloadTimer = setTimeout(() => {
        reloadTimer = null
        void (async () => {
          armWatchers()
          catalog = await load()
          await ctx.provider.reload().catch(() => {})
        })()
      }, RELOAD_DEBOUNCE_MS)
      reloadTimer.unref?.()
    }

    const armWatch = (dir, matcher) => {
      if (!dir) return
      let filters = watchFilters.get(dir)
      if (!filters) {
        filters = new Set()
        watchFilters.set(dir, filters)
      }
      filters.add(matcher)
      if (watched.has(dir) || !existsSync(dir)) return
      try {
        const watcher = watch(dir, { persistent: false }, (_event, filename) => {
          const name = filename ? String(filename) : ""
          if (!name) {
            scheduleReload()
            return
          }
          for (const match of watchFilters.get(dir) ?? []) {
            if (match(name)) {
              scheduleReload()
              return
            }
          }
        })
        watcher.on("error", () => {
          try {
            watcher.close()
          } catch {}
          watched.delete(dir)
        })
        watched.add(dir)
        watchers.push(watcher)
      } catch {}
    }

    const armWatchers = () => {
      armWatch(
        dirname(SETTINGS_PATH),
        (name) => name === "routerplus.json" || name.startsWith("routerplus.json.tmp-"),
      )
      armWatch(
        dirname(KEY_PATH),
        (name) => name === basename(KEY_PATH) || name.startsWith(`${basename(KEY_PATH)}.tmp-`),
      )
      armWatch(dirname(CACHE_DIR), (name) => name === basename(CACHE_DIR))
      armWatch(
        CACHE_DIR,
        (name) => name === "catalog.json" || name.startsWith("catalog.json.tmp-"),
      )
    }

    armWatchers()

    return () => {
      if (reloadTimer) clearTimeout(reloadTimer)
      for (const watcher of watchers) {
        try {
          watcher.close()
        } catch {}
      }
    }
  },
}
