import { connectHost } from "@openchamber/sdk"
import { applyHostReady } from "@openchamber/sdk/ui"

import { formatUsd } from "../../plugin/quota.js"
import { createPanelController } from "./controller.js"

const host = connectHost()
const root = document.querySelector("#root")
if (!root) throw new Error("missing #root")

const el = (tag, className, text) => {
  const node = document.createElement(tag)
  if (className) node.className = className
  if (text !== undefined) node.textContent = text
  return node
}

const style = document.createElement("style")
style.textContent = `
  :root { color-scheme: light dark; }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    padding: 16px 18px 28px;
    background: var(--oc-bg, #fff);
    color: var(--oc-fg, #111);
    font: 13px/1.5 var(--oc-font, ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif);
  }
  h1 { margin: 0; font-size: 16px; font-weight: 650; letter-spacing: -0.01em; }
  h2 { margin: 0; font-size: 11px; font-weight: 600; text-transform: uppercase; letter-spacing: 0.07em; color: var(--oc-muted, #666); }
  .muted { color: var(--oc-muted, #666); }
  .small { font-size: 11.5px; }
  .mono { font-family: var(--oc-mono, ui-monospace, SFMono-Regular, Menlo, monospace); font-size: 11.5px; }
  .row { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
  .spread { justify-content: space-between; }
  .stack { display: flex; flex-direction: column; gap: 8px; }
  .hero { display: flex; align-items: center; gap: 10px; margin-bottom: 4px; }
  .logo { width: 28px; height: 28px; border-radius: 7px; flex: none; display: inline-flex; }
  .logo svg { width: 100%; height: 100%; display: block; }
  .lede { margin: 0 0 14px; color: var(--oc-muted, #666); max-width: 66ch; }
  .btn {
    appearance: none; border: 1px solid var(--oc-border, #d8d8d8); background: var(--oc-elevated, #fafafa);
    color: inherit; font: inherit; font-weight: 500; padding: 5px 10px; border-radius: var(--oc-radius, 7px);
    cursor: pointer; white-space: nowrap;
  }
  .btn:hover:not(:disabled) { background: var(--oc-hover, #f0f0f0); }
  .btn:disabled { opacity: 0.55; cursor: default; }
  .btn.primary { background: var(--oc-primary, #315CDA); border-color: transparent; color: var(--oc-primary-fg, #fff); }
  .btn.primary:hover:not(:disabled) { background: var(--oc-primary, #315CDA); filter: brightness(1.06); }
  .btn.danger { color: var(--oc-error-text, #b42318); }
  .btn.subtle { background: transparent; }
  .btn.small-btn { padding: 3px 8px; font-size: 11.5px; }
  input[type="password"], input[type="text"], select {
    flex: 1 1 180px; min-width: 0; font: inherit; padding: 5px 8px; border-radius: var(--oc-radius, 7px);
    border: 1px solid var(--oc-border, #d8d8d8); background: var(--oc-elevated, #fff); color: inherit;
  }
  input[type="checkbox"] { accent-color: var(--oc-primary, #315CDA); }
  input:focus-visible, select:focus-visible, .btn:focus-visible { outline: 2px solid var(--oc-focus, #315CDA); outline-offset: 1px; }
  .card { border: 1px solid var(--oc-border, #e6e6e6); border-radius: var(--oc-radius, 10px); padding: 12px; background: var(--oc-surface, transparent); }
  .card + .card { margin-top: 10px; }
  .card-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin-bottom: 8px; }
  .badge {
    display: inline-flex; align-items: center; border-radius: 999px; padding: 1px 7px; font-size: 10.5px;
    font-weight: 600; letter-spacing: 0.01em; background: var(--oc-elevated, #f4f4f4); color: var(--oc-muted, #555);
    white-space: nowrap;
  }
  .badge.good { background: color-mix(in srgb, var(--oc-success, #157f3d) 14%, transparent); color: var(--oc-success-text, #157f3d); }
  .badge.warn { background: color-mix(in srgb, var(--oc-warning, #b54708) 14%, transparent); color: var(--oc-warning-text, #b54708); }
  .badge.bad { background: color-mix(in srgb, var(--oc-error, #b42318) 12%, transparent); color: var(--oc-error-text, #b42318); }
  .badge.vision { background: color-mix(in srgb, var(--oc-primary, #315CDA) 13%, transparent); }
  .banner { padding: 9px 11px; border-radius: var(--oc-radius, 7px); border: 1px solid; margin-bottom: 10px; }
  .banner.error { border-color: var(--oc-error, #b42318); color: var(--oc-error-text, #b42318); }
  .banner.notice { border-color: var(--oc-success, #157f3d); color: var(--oc-success-text, #157f3d); }
  .stats { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 8px; }
  .stat { border: 1px solid var(--oc-border, #e6e6e6); border-radius: var(--oc-radius, 8px); padding: 8px 10px; min-width: 0; }
  .stat .k { font-size: 10.5px; text-transform: uppercase; letter-spacing: 0.06em; color: var(--oc-muted, #666); }
  .stat .v { font-size: 18px; font-weight: 650; font-variant-numeric: tabular-nums; margin-top: 1px; overflow-wrap: anywhere; }
  .keyline { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
  .keymask { padding: 4px 8px; border-radius: var(--oc-radius, 6px); background: var(--oc-elevated, #f4f4f4); }
  .model-tools { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; margin-bottom: 8px; }
  .model-tools input[type="text"] { flex: 1 1 160px; }
  .check { display: inline-flex; align-items: center; gap: 5px; font-size: 12px; white-space: nowrap; }
  .model-list { max-height: 340px; overflow: auto; border: 1px solid var(--oc-border, #e6e6e6); border-radius: var(--oc-radius, 8px); }
  .model { padding: 8px 10px; border-bottom: 1px solid var(--oc-border, #e6e6e6); display: flex; gap: 10px; align-items: flex-start; justify-content: space-between; }
  .model:last-child { border-bottom: 0; }
  .model.is-hidden, .model.is-unregistered { opacity: 0.62; }
  .scope-box { border: 1px solid var(--oc-border, #e6e6e6); border-radius: var(--oc-radius, 8px); padding: 8px 10px; margin-bottom: 8px; }
  .scope-box p { margin: 4px 0 0; }
  .model-main { min-width: 0; flex: 1; }
  .model-name { font-weight: 600; }
  .model-id { color: var(--oc-muted, #666); font-family: var(--oc-mono, ui-monospace, SFMono-Regular, Menlo, monospace); font-size: 11px; overflow-wrap: anywhere; }
  .model-meta { margin-top: 3px; display: flex; gap: 5px; flex-wrap: wrap; }
  .result { margin-top: 10px; padding: 9px 11px; border-radius: var(--oc-radius, 8px); border: 1px solid var(--oc-border, #e6e6e6); background: var(--oc-elevated, #fafafa); }
  .result.good { border-color: color-mix(in srgb, var(--oc-success, #157f3d) 45%, var(--oc-border, #e6e6e6)); }
  .result.bad { border-color: color-mix(in srgb, var(--oc-error, #b42318) 50%, var(--oc-border, #e6e6e6)); }
  .result-title { font-weight: 600; margin-bottom: 4px; }
  .kv { display: grid; grid-template-columns: 88px minmax(0, 1fr); gap: 3px 10px; font-size: 12px; }
  .kv dt { color: var(--oc-muted, #666); }
  .kv dd { margin: 0; overflow-wrap: anywhere; }
  .footer { margin-top: 12px; color: var(--oc-muted, #666); font-size: 11px; line-height: 1.6; overflow-wrap: anywhere; }
  code { background: var(--oc-elevated, #f4f4f4); border-radius: 4px; padding: 1px 5px; font: 11px/1.4 var(--oc-mono, ui-monospace, SFMono-Regular, Menlo, monospace); overflow-wrap: anywhere; }
  a { color: var(--oc-primary, #315CDA); }
  .hidden { display: none !important; }
`
document.head.append(style)

const LOGO_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32" aria-hidden="true"><rect width="32" height="32" rx="7" fill="#315CDA"/><g transform="translate(-265 -140)"><path fill-rule="evenodd" clip-rule="evenodd" d="M285.537 155.527C283.322 155.527 281.527 153.731 281.527 151.516L281.527 146L280.524 146L280.524 151.516C280.524 153.731 278.728 155.527 276.513 155.527L271 155.527L271 156.529L276.513 156.529C278.728 156.529 280.524 158.325 280.524 160.54L280.524 166.053L281.527 166.053L281.527 160.54C281.527 158.325 283.322 156.529 285.537 156.529L291.053 156.529V155.527L285.537 155.527Z" fill="white"/><path d="M278.649 158.715C279.043 159.176 279.288 159.764 279.317 160.41L276.524 165.25L275.289 164.537L278.649 158.715ZM290.249 160.529L289.536 161.765L283.714 158.403C284.088 158.083 284.547 157.862 285.052 157.774L289.96 160.607L285.053 157.774C285.17 157.754 285.289 157.74 285.41 157.735L290.249 160.529ZM281.869 153.138C282.055 153.557 282.31 153.937 282.62 154.266L281.71 155.844L283.684 156.984C283.29 157.19 282.934 157.459 282.631 157.778L281.286 157.001L280.181 158.916C279.965 158.429 279.655 157.994 279.274 157.632L280.051 156.289L278.137 155.183C278.624 154.967 279.059 154.658 279.421 154.277L280.765 155.053L281.869 153.138ZM282.621 154.267C282.671 154.32 282.722 154.371 282.774 154.421L281.999 155.766L283.915 156.873C283.837 156.907 283.76 156.944 283.685 156.984L281.711 155.844L282.621 154.267ZM278.338 153.652C277.877 154.046 277.289 154.292 276.643 154.321L271.803 151.527L272.516 150.291L278.338 153.652ZM286.763 147.516L283.399 153.339C283.35 153.282 283.304 153.221 283.26 153.16L286.474 147.594L286.473 147.593L283.26 153.159C282.949 152.728 282.758 152.208 282.732 151.643L285.527 146.803L286.763 147.516Z" fill="white"/><path d="M291.195 156.671L285.538 156.671C283.401 156.671 281.668 158.403 281.668 160.54L281.668 166.194L280.383 166.194L280.383 160.54C280.383 158.403 278.651 156.671 276.514 156.671L270.859 156.671L270.859 155.386L276.514 155.386C278.651 155.386 280.383 153.653 280.383 151.517L280.383 145.858L281.668 145.858L281.668 151.517C281.669 153.653 283.401 155.386 285.538 155.386L291.195 155.386L291.195 156.671Z" fill="white" stroke="white" stroke-width="0.282283"/></g></svg>`

let controller = null
const ui = {
  draftKey: "",
  testModel: "gpt-6-luna",
  testModelTouched: false,
}

function fmtTokens(value) {
  if (!Number.isFinite(value)) return "—"
  if (value >= 1_000_000) {
    const m = value / 1_000_000
    return `${Number.isInteger(m) ? m : m.toFixed(1)}M`
  }
  if (value >= 1_000) return `${Math.round(value / 1_000)}k`
  return String(value)
}

function fmtRate(value) {
  if (!Number.isFinite(value)) return "—"
  if (value === 0) return "$0"
  return `$${Number(value.toPrecision(3))}`
}

function fmtTime(ms) {
  if (!ms) return "never"
  try {
    const diff = Date.now() - ms
    if (diff < 60_000) return "just now"
    if (diff < 3_600_000) return `${Math.floor(diff / 60_000)}m ago`
    if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)}h ago`
    return new Date(ms).toLocaleDateString()
  } catch {
    return "unknown"
  }
}

function button(label, className, onClick, disabled = false) {
  const node = el("button", className, label)
  node.type = "button"
  node.disabled = disabled
  node.addEventListener("click", onClick)
  return node
}

function badge(label, tone = "") {
  return el("span", `badge${tone ? ` ${tone}` : ""}`, label)
}

function banner(className, text) {
  return el("div", `banner ${className}`, text)
}

function renderKeyCard(state) {
  const data = state.data
  const card = el("section", "card")
  const head = el("div", "card-head")
  head.append(el("h2", null, "API key"))
  const present = Boolean(data.key?.present)
  if (!present) head.append(badge("Not set"))
  else if (data.usage) head.append(badge("Verified", "good"))
  else head.append(badge("Check failed", "bad"))
  card.append(head)

  const busy = state.busy === "key"
  if (!present || state.keyFormOpen) {
    const row = el("div", "row")
    const input = document.createElement("input")
    input.type = "password"
    input.id = "key-input"
    input.autocomplete = "off"
    input.spellcheck = false
    input.placeholder = "tm_vk_…"
    input.value = ui.draftKey
    input.addEventListener("input", () => {
      ui.draftKey = input.value
    })
    input.addEventListener("keydown", (event) => {
      if (event.key === "Enter") {
        event.preventDefault()
        void submit()
      }
    })
    const submit = async () => {
      const ok = await controller.saveKey(ui.draftKey)
      if (ok) ui.draftKey = ""
    }
    row.append(input)
    row.append(button(busy ? "Verifying…" : "Save key", "btn primary", () => void submit(), busy))
    if (present) {
      row.append(button("Cancel", "btn subtle", () => controller.setKeyFormOpen(false), busy))
    }
    card.append(row)
    const hint = el("p", "muted small")
    hint.style.margin = "8px 0 0"
    hint.append(
      "Create a key in the RouterPlus console → API keys. It is checked against ",
      el("code", null, "GET /v1/usage"),
      " before saving and stored only at ",
      el("code", null, data.key?.path ?? "~/.config/opencode/routerplus-key"),
      " (mode 600).",
    )
    card.append(hint)
    return card
  }

  const line = el("div", "keyline")
  line.append(el("code", "keymask", data.key.mask ?? "stored"))
  line.append(
    button(state.busy === "verify" ? "Verifying…" : "Verify", "btn", () => void controller.verifyKey(), state.busy === "verify"),
    button("Replace key", "btn", () => controller.setKeyFormOpen(true), state.busy === "verify"),
    button("Remove key", "btn danger", () => void controller.clearKey(), state.busy === "verify"),
  )
  card.append(line)
  return card
}

function renderUsageCard(state) {
  const data = state.data
  const card = el("section", "card")
  const head = el("div", "card-head")
  head.append(el("h2", null, "Usage"))
  if (data.usage) head.append(el("span", "muted small", "$USD · GET /v1/usage"))
  card.append(head)
  if (!data.usage) {
    card.append(banner("error", `Could not read usage: ${data.usageError ?? "unknown error"}`))
    return card
  }
  const usage = data.usage
  const hasCreditActivity =
    (usage.creditedUsd ?? 0) > 0 || (usage.spentUsd ?? 0) > 0 || (usage.balanceUsd ?? 0) > 0
  const passAttempts = usage.passAttempts ?? 0
  const stats = el("div", "stats")
  const entries = []
  if (hasCreditActivity || passAttempts === 0) {
    entries.push(
      ["Balance", formatUsd(usage.balanceUsd)],
      ["Credited", formatUsd(usage.creditedUsd)],
      ["Spent", formatUsd(usage.spentUsd)],
    )
  }
  if (passAttempts > 0) {
    entries.push(
      ["Pass drawn (last 20)", formatUsd(usage.passRecentUsd)],
      ["Pass requests (last 20)", String(passAttempts)],
    )
  }
  for (const [label, value] of entries) {
    const stat = el("div", "stat")
    stat.append(el("div", "k", label), el("div", "v", value))
    stats.append(stat)
  }
  card.append(stats)
  const note = el(
    "p",
    "muted small",
    passAttempts > 0
      ? `${usage.recentAttempts ?? 0} recent attempt${usage.recentAttempts === 1 ? "" : "s"} recorded; ${passAttempts} drew ${formatUsd(usage.passRecentUsd)} from your RouterPlus Pass allowance. RouterPlus's API exposes only the last 20 attempts and credit balance; the monthly Pass allowance and renewal are in RouterPlus Billing.`
      : `${usage.recentAttempts ?? 0} recent attempt${usage.recentAttempts === 1 ? "" : "s"} recorded on this account.`,
  )
  note.style.margin = "8px 0 0"
  card.append(note)
  return card
}

function defaultTestModel(data) {
  if (ui.testModelTouched && ui.testModel) return ui.testModel
  const models = data.models ?? []
  for (const preferred of ["deepseek/deepseek-v4.1-flash-1214", "gpt-6-luna"]) {
    if (models.some((model) => model.id === preferred)) return preferred
  }
  return (models.find((model) => !model.hidden) ?? models[0])?.id ?? ""
}

function renderTestCard(state) {
  const data = state.data
  const card = el("section", "card")
  const head = el("div", "card-head")
  head.append(el("h2", null, "Test call"))
  card.append(head)

  const row = el("div", "row")
  const select = document.createElement("select")
  select.id = "test-model"
  const current = defaultTestModel(data)
  for (const model of data.models ?? []) {
    const option = document.createElement("option")
    option.value = model.id
    option.textContent = model.hidden ? `${model.name} — ${model.id} (hidden)` : `${model.name} — ${model.id}`
    option.selected = model.id === current
    select.append(option)
  }
  select.addEventListener("change", () => {
    ui.testModel = select.value
    ui.testModelTouched = true
  })
  const running = state.busy === "test"
  row.append(
    select,
    button(running ? "Calling…" : "Run test call", "btn", () => void controller.runTest(select.value), running || !data.models?.length),
  )
  card.append(row)

  const hint = el(
    "p",
    "muted small",
    "Sends one 64-token chat completion (billable — typically a fraction of a cent) and shows what RouterPlus billed and which provider served it.",
  )
  hint.style.margin = "8px 0 0"
  card.append(hint)

  const result = state.testResult
  if (result) {
    const box = el("div", `result ${result.ok ? "good" : "bad"}`)
    if (result.ok) {
      box.append(el("div", "result-title", `Reply: “${result.text || "(empty reply)"}”`))
      const kv = el("dl", "kv")
      const add = (key, value, mono = false) => {
        kv.append(el("dt", null, key))
        const dd = el("dd", mono ? "mono" : null, value)
        kv.append(dd)
      }
      add("Cost", result.costUsd === null ? "not reported" : formatUsd(result.costUsd))
      const tokens =
        result.promptTokens !== null || result.completionTokens !== null
          ? ` · ${result.promptTokens ?? 0} in / ${result.completionTokens ?? 0} out`
          : ""
      add("Model", `${result.model}${tokens}`)
      add(
        "Route",
        `${result.provider ?? "unknown"}${result.attempts !== null ? ` · ${result.attempts} attempt${result.attempts === 1 ? "" : "s"}` : ""}${result.upstreamModel ? ` · ${result.upstreamModel}` : ""}`,
      )
      add("Request id", result.requestId ?? "not returned", true)
      add("Latency", `${result.latencyMs} ms`)
      box.append(kv)
    } else {
      const tag = result.errorType ? ` (${result.errorType})` : result.status ? ` (HTTP ${result.status})` : ""
      box.append(el("div", "result-title", `Test call failed${tag}`))
      box.append(el("div", null, result.error ?? "Unknown error"))
      if (result.errorType === "insufficient_quota") {
        const tip = el("div", "small", "Add credits in RouterPlus Billing (or raise this key's spend cap), then try again.")
        tip.style.marginTop = "4px"
        box.append(tip)
      }
      if (result.requestId) box.append(el("div", "mono small", `request id ${result.requestId}`))
    }
    card.append(box)
  }
  return card
}

function renderModelsCard(state) {
  const data = state.data
  const card = el("section", "card")
  const head = el("div", "card-head")
  head.append(el("h2", null, "Models"))
  const hiddenCount = data.catalog?.hiddenCount ?? 0
  const registeredCount = data.catalog?.registeredCount ?? 0
  head.append(
    el(
      "span",
      "muted small",
      `${data.catalog?.count ?? data.models?.length ?? 0} chat models${hiddenCount ? ` · ${hiddenCount} hidden` : ""} · ${registeredCount} in picker`,
    ),
  )
  card.append(head)

  const scopeOn = data.modelScope === "all"
  const passModelID = data.passModelID ?? "deepseek/deepseek-v4.1-flash-1214"
  const scopeBox = el("div", "scope-box")
  const scopeLabel = el("label", "check")
  const scopeCheck = document.createElement("input")
  scopeCheck.type = "checkbox"
  scopeCheck.id = "scope-all"
  scopeCheck.checked = scopeOn
  scopeCheck.disabled = state.busy === "scope"
  scopeCheck.addEventListener("change", () => {
    void controller.setModelScope(scopeCheck.checked ? "all" : "pass")
  })
  scopeLabel.append(
    scopeCheck,
    el("span", null, "Show all catalog models"),
    el("span", "muted small", "(needs RouterPlus credit)"),
  )
  scopeBox.append(scopeLabel)
  scopeBox.append(
    el(
      "p",
      "muted small",
      scopeOn
        ? `All ${data.catalog?.count ?? 0} chat models (minus hidden) are registered; models outside Pass return 429 insufficient_quota until you add credit.`
        : `Only the Pass model (${passModelID}, $0) is registered in the picker. Turn this on to register all ${data.catalog?.count ?? 0} chat models; the others need RouterPlus credit.`,
    ),
  )
  card.append(scopeBox)

  const tools = el("div", "model-tools")
  const search = document.createElement("input")
  search.type = "text"
  search.id = "model-filter"
  search.placeholder = "Filter by name or id"
  search.value = state.filter
  search.addEventListener("input", () => controller.setFilter(search.value))
  tools.append(search)
  const checkLabel = el("label", "check")
  const check = document.createElement("input")
  check.type = "checkbox"
  check.checked = state.showHidden
  check.addEventListener("change", () => controller.setShowHidden(check.checked))
  checkLabel.append(check, el("span", null, "Show hidden"))
  tools.append(checkLabel)
  tools.append(
    button(
      state.busy === "catalog" ? "Refreshing…" : "Refresh catalog",
      "btn",
      () => void controller.refreshCatalog(),
      state.busy === "catalog",
    ),
  )
  card.append(tools)

  const visible = controller.visibleModels()
  const list = el("div", "model-list")
  if (visible.length === 0) {
    const empty = el("div", "muted small", (data.models ?? []).length === 0 ? "No chat models available." : "No models match this filter.")
    empty.style.padding = "10px"
    list.append(empty)
  }
  for (const model of visible.slice(0, 400)) {
    const rowClass = model.hidden
      ? "model is-hidden"
      : model.registered === false
        ? "model is-unregistered"
        : "model"
    const row = el("div", rowClass)
    const main = el("div", "model-main")
    main.append(el("div", "model-name", model.name), el("div", "model-id", model.id))
    const meta = el("div", "model-meta")
    meta.append(badge(`${fmtTokens(model.context)} ctx`), badge(`${fmtTokens(model.output)} out`))
    if (model.pass) meta.append(badge("Pass · $0", "good"))
    if (model.vision) meta.append(badge("vision", "vision"))
    if (model.reasoning?.length) {
      const levels = badge(
        model.reasoning.length > 1
          ? `thinking: ${model.reasoning[0]}…${model.reasoning[model.reasoning.length - 1]}`
          : `thinking: ${model.reasoning[0]}`,
      )
      levels.title = model.reasoning.join(", ")
      meta.append(levels)
    }
    if (model.registered === false && !model.hidden && model.pass !== true) {
      meta.append(badge("not in picker"))
    }
    if (model.hidden) meta.append(badge("hidden", "warn"))
    if (model.cost) {
      meta.append(badge(`${fmtRate(model.cost.input)} in · ${fmtRate(model.cost.output)} out /1M`))
    }
    main.append(meta)
    const toggle = button(
      model.hidden ? "Show" : "Hide",
      "btn small-btn subtle",
      () => void controller.toggleHidden(model.id, !model.hidden),
      state.busy === `hidden:${model.id}`,
    )
    row.append(main, toggle)
    list.append(row)
  }
  card.append(list)

  const foot = el(
    "p",
    "muted small",
    `Catalog updated ${fmtTime(data.catalog?.fetchedAt)}${data.catalog?.stale ? " · showing cached snapshot" : ""}. Only chat models are registered.`,
  )
  foot.style.margin = "8px 0 0"
  card.append(foot)
  if (data.catalog?.error) {
    const warn = banner("error", `Catalog refresh failed: ${data.catalog.error}`)
    warn.style.margin = "8px 0 0"
    card.append(warn)
  }
  return card
}

function render() {
  const state = controller.snapshot()
  const previousActive = document.activeElement?.id ?? null
  let selection = null
  if (previousActive && typeof document.activeElement?.selectionStart === "number") {
    selection = [document.activeElement.selectionStart, document.activeElement.selectionEnd]
  }
  const previousList = root.querySelector(".model-list")
  const scrollTop = previousList?.scrollTop ?? 0

  const frag = document.createDocumentFragment()
  const hero = el("div", "hero")
  const logo = el("span", "logo")
  logo.innerHTML = LOGO_SVG
  hero.append(logo, el("h1", null, "RouterPlus"))
  frag.append(hero)
  const lede = el(
    "p",
    "lede",
    "One API key for many model providers. Registers the RouterPlus gateway as the OpenCode provider ",
  )
  lede.append(el("code", null, "routerplus"), " with its live chat catalog, prices, and usage.")
  frag.append(lede)

  if (state.loading && !state.data) {
    frag.append(el("p", "muted", "Loading RouterPlus…"))
    root.replaceChildren(frag)
    return
  }

  if (!state.data) {
    frag.append(banner("error", state.error ?? "Could not load RouterPlus state."))
    frag.append(button("Retry", "btn", () => void controller.refresh()))
    root.replaceChildren(frag)
    return
  }

  if (state.notice) frag.append(banner("notice", state.notice))
  if (state.error) frag.append(banner("error", state.error))

  frag.append(renderKeyCard(state))
  if (state.data.key?.present) {
    frag.append(renderUsageCard(state))
    frag.append(renderTestCard(state))
  }
  frag.append(renderModelsCard(state))

  const footer = el("div", "footer")
  footer.append(
    `Provider id ${state.data.providerID} · API base ${state.data.baseURL} · key file ${state.data.key?.path ?? ""}`,
  )
  frag.append(footer)

  root.replaceChildren(frag)

  const newList = root.querySelector(".model-list")
  if (newList && scrollTop) newList.scrollTop = scrollTop
  if (previousActive) {
    const active = document.getElementById(previousActive)
    if (active) {
      active.focus()
      if (selection && typeof active.setSelectionRange === "function") {
        try {
          active.setSelectionRange(selection[0], selection[1])
        } catch {}
      }
    }
  }
}

async function callService(path, options = {}) {
  const result = await host.serviceRequest({
    method: options.method ?? "GET",
    path,
    body: options.body,
  })
  let parsed = null
  try {
    parsed = result.body ? JSON.parse(result.body) : null
  } catch {}
  if (result.status >= 400) {
    throw new Error(parsed?.error ?? `request failed: HTTP ${result.status}`)
  }
  return parsed
}

controller = createPanelController({ call: callService, onChange: render })

host.onReady((payload) => {
  applyHostReady(payload, document.documentElement)
})

render()
void controller.refresh()
