// Regenerates plugin/models.json, the offline fallback catalog the OpenCode
// plugin registers when both the cache and the live catalog are unreachable.
//
// Source: RouterPlus's public catalog (https://app.routerplus.com/api/models.json)
// filtered to chat models. If a local key exists at ~/.config/opencode/routerplus-key
// the script also merges input modalities from GET /v1/models.
//
// Run: node scripts/gen-models.mjs

import { readFileSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

import {
  API_BASE_DEFAULT,
  CATALOG_URL_DEFAULT,
  fetchLiveModalities,
  fetchPublicCatalog,
  mergeLiveModalities,
} from "../plugin/core.js"

const outputPath = fileURLToPath(new URL("../plugin/models.json", import.meta.url))
const apiBase = String(process.env.ROUTERPLUS_API_BASE ?? "").trim() || API_BASE_DEFAULT
const catalogUrl = String(process.env.ROUTERPLUS_CATALOG_URL ?? "").trim() || CATALOG_URL_DEFAULT

let key = null
try {
  key = readFileSync(join(homedir(), ".config", "opencode", "routerplus-key"), "utf8").trim() || null
} catch {}

let models = await fetchPublicCatalog({ catalogUrl, timeout: 15000 })
let visionKnown = false
if (key) {
  try {
    const live = await fetchLiveModalities(key, { apiBase, timeout: 15000 })
    models = mergeLiveModalities(models, live)
    visionKnown = true
  } catch (error) {
    console.warn(`models: /v1/models merge skipped: ${error instanceof Error ? error.message : error}`)
  }
}

const payload = {
  version: 1,
  generatedAt: new Date().toISOString(),
  source: catalogUrl,
  models,
}
writeFileSync(outputPath, `${JSON.stringify(payload)}\n`)
const vision = models.filter((model) => model.input.includes("image")).length
console.log(
  `plugin/models.json: ${models.length} chat models (${vision} with image input${visionKnown ? "" : ", modalities not merged"})`,
)
