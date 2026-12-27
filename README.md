# RouterPlus

**RouterPlus for OpenChamber — one API key for many model providers.**

An OpenChamber extension that registers the
[RouterPlus](https://app.routerplus.com/docs/overview) gateway as the OpenCode
provider `routerplus`. It ships a GUI panel, a local host service, and an
OpenCode v2 plugin half: save your `tm_vk_…` key, verify it, browse and hide
chat models from RouterPlus's live catalog, run a billable 64-token test call,
and show your balance and spend in OpenChamber's Usage list.

## Features

- **API key handling**: paste a RouterPlus key in the panel; it is verified
  against `GET /v1/usage` before saving and written only to
  `~/.config/opencode/routerplus-key` (mode `600`). The panel shows a mask, never
  the key.
- **Provider registration**: adds provider `routerplus` on OpenCode's
  OpenAI-compatible runtime at `https://api.routerplus.com/v1`; model metadata
  (context window, output limit, prices, vision input) is refreshed from
  RouterPlus automatically.
- **Live chat catalog**: reads the public
  [`/api/models.json`](https://app.routerplus.com/api/models.json) catalog,
  keeps the 128 chat models, and merges `architecture.input_modalities` from
  `GET /v1/models` (with your key) so vision-capable models get screenshots.
  Image, video, and decision models are not registered as chat models.
  `/v1/models` is not entitlement-filtered: it lists 265 entries (the 247
  catalog ids plus 15 `rp-*` Cursor aliases and `demo-1`, `mock-1`,
  `mock-image-1`), and `/v1/limits` is identical for Pass and credit models.
  Only a call reveals coverage: a Pass key with `$0` credit gets `429
  insufficient_quota` for every model except the Pass model, with no charge.
- **Pass-only picker with a Show all toggle**: RouterPlus Pass covers only
  `deepseek/deepseek-v4.1-flash-1214` (DeepSeek V4.1 Flash 1214, `$0`); every
  other catalog model needs account credit. The provider therefore registers
  only that model by default. **Show all catalog models** in the panel registers
  every non-hidden chat model (128 today) when you have credit.
- **Model hiding**: hide noisy models from the OpenCode picker without editing
  config; hidden ids persist in `~/.config/opencode/routerplus.json`.
- **Thinking levels (reasoning effort)**: reasoning models get OpenCode model
  variants (`none`, `minimal`, `low`, `medium`, `high`, `xhigh`, `max` as the
  family supports) that appear as the composer's **Thinking** menu. Selecting
  one sends `reasoning_effort` on the chat request. The Pass model exposes
  `none`, `low`, `medium`, `high`, and `max` (plus the model default). Verified
  live on the Pass model: `none` returns 0 reasoning tokens, while `max`
  reasoned in an OpenCode session end to end.
- **Stable session ids for sticky routing**: every RouterPlus request carries
  one consistent `x-session-id` per OpenCode session (see
  [Session affinity and caching](#session-affinity-and-caching)).
- **One-shot test call**: sends a 64-token chat completion to the Pass-covered
  model `deepseek/deepseek-v4.1-flash-1214` (falling back to `gpt-6-luna`) and
  reports the reply, `usage.cost`, serving provider, request id, and latency.
  Failures show RouterPlus's `error_type` (e.g. `insufficient_quota`) instead
  of a generic error.
- **Usage row**: answers OpenChamber's quota-provider protocol from
  `GET /v1/usage`. Credit accounts get Balance and Spent windows. On a
  Pass-only account (balance, credited, spent all `$0.00`) the row instead
  shows **Pass (last 20)** — the dollars drawn from the RouterPlus Pass
  allowance by the 20 most recent attempts, read from each attempt's
  `inference_cost_usd`.
- **Rail icon**: `logos/routerplus.svg` is a transparent `currentColor` glyph
  over `viewBox="0 0 24 24"`, so the host can paint it as a theme mask in the
  sidebar rail and provider picker. The panel header keeps its own blue-square
  logo inline.
- **Offline fallback**: the plugin bundles `plugin/models.json`; a cache in
  `~/.cache/routerplus/catalog.json` bridges restarts and outages.
- **No build step on install**: `panel/main.js` is committed as a classic IIFE.

## Requirements

- OpenChamber `>= 2.7.0` (verified on OpenChamber 2.11.x with OpenCode v2)
- A RouterPlus API key (`tm_vk_…` from
  [Console → API keys](https://app.routerplus.com/console/keys)) and either
  RouterPlus Pass or credit.
- Bun only if you rebuild the panel during development.

## Install

### From a local folder

1. Open **Settings → Extensions** in OpenChamber.
2. Add an extension from a folder and select this repository (or run
   `bun node_modules/@openchamber/sdk/scripts/check-guest.ts .` first).
3. Approve the requested capabilities:
   - `service` — the local host service that verifies the key, refreshes the
     catalog, runs the test call, and answers quota reads
   - `filesystem` — `~/.config/opencode/routerplus.json`,
     `~/.config/opencode/routerplus-key`, and `~/.cache/routerplus/**`
   - `opencodePlugin` — registers the `routerplus` provider with OpenCode
4. Open the **RouterPlus** panel, paste your key, and save it.

The service runs as a host process with your user access. The declared
filesystem/service permissions are intent and API boundaries, not an OS
sandbox.

### From GitHub

Install the repository from its Git URL in OpenChamber's extension dialog:
`https://github.com/aaxyat/openchamber-routerplus`.

### From npm

The package is published as
[`openchamber-routerplus`](https://www.npmjs.com/package/openchamber-routerplus):

```bash
npm install openchamber-routerplus
```

Settings and keys are machine-local; after installing on another machine, add
the key there.

## Configuration

| Path | Contents | Mode |
|---|---|---|
| `~/.config/opencode/routerplus-key` | API key, one line | `600` |
| `~/.config/opencode/routerplus.json` | `{ "version": 1, "hiddenModels": ["…"], "modelScope": "pass" \| "all" }` | `600` |
| `~/.cache/routerplus/catalog.json` | Last merged chat catalog | `600` |

The plugin also falls back to the `TM_API_KEY` environment variable when no key
file exists. The service only considers the key file, so the panel reflects
what it can verify.

### What the plugin registers

For provider `routerplus`, on every provider rebuild the plugin:

- sets `package` = `@opencode/ai/providers/openai-compatible`
- sets `settings.baseURL` = `https://api.routerplus.com/v1`
- sets `settings.apiKey` = the key value read at transform time (never a
  `{file:…}` placeholder, which OpenCode does not resolve for providers added
  through `ctx.provider.transform`)
- selects models by `modelScope`:
  - `"pass"` (default): only `deepseek/deepseek-v4.1-flash-1214`, the model
    RouterPlus Pass covers. If a catalog ever stops listing that id, pass scope
    falls back to every visible chat model so the picker is not empty.
  - `"all"`: every non-hidden catalog chat model (128 today). Models outside
    Pass return `429 insufficient_quota` until the account has credit.
  - Hidden ids are excluded in both scopes.
- registers each selected model with:
  - `variants` = one entry per thinking level from `reasoningLevelsFor(id)`:
    `{ id: level, settings: { reasoningEffort: level } }`. OpenCode merges the
    selected variant's settings into the request, and the OpenAI-compatible
    runtime sends them as `reasoning_effort` (see
    [Thinking levels](#thinking-levels)).
  - `limit.context` = catalog `context_length` (fallback `128000`)
  - `limit.output` = catalog `max_output_tokens` (fallback `32768`, RouterPlus's
    documented default when a model declares no maximum)
  - `capabilities.tools` = `true`, `capabilities.input` =
    `["text"]` or `["text", "image"]`, `capabilities.output` = `["text"]`
  - `cost[0]` = `{ input, output, cache.read, cache.write }` USD per million
    tokens from the catalog (absent cache SKUs fall back to the prompt rate,
    never `$0`)
  - `time.released` from the catalog

Changes to the key file, settings, or catalog cache trigger a debounced
provider reload without restarting OpenChamber.

## Thinking levels

OpenChamber shows the **Thinking** menu in the composer when a model declares
variants. The RouterPlus plugin builds them from `reasoningLevelsFor(id)` in
`plugin/core.js`:

```json
{ "id": "max", "settings": { "reasoningEffort": "max" } }
```

Selecting a level merges those settings into the model request; the
OpenAI-compatible runtime translates `reasoningEffort` to the top-level
`reasoning_effort` field that RouterPlus accepts on `/v1/chat/completions`
(verified with a captured request: `"reasoning_effort": "max"`).

RouterPlus's public catalog does not publish reasoning capability or effort
levels, so the extension maps known reasoning families conservatively:

| Family | Levels offered |
|---|---|
| `deepseek/*` (V3.1 hybrid, V4.x) | `none`, `low`, `medium`, `high`, `max` |
| `claude-*` | `low`–`max`; `none` added for Haiku 5.5, Sonnet 5, Opus 5; none for Haiku 4.5 |
| `gpt-5.4`, `gpt-5.5` | `none`, `low`, `medium`, `high`, `xhigh` |
| `gpt-5.6*`, `gpt-6*` | `none`, `low`, `medium`, `high`, `xhigh`, `max` |
| `gpt-5-mini`, `gpt-5-nano` | `minimal`, `low`, `medium`, `high` |
| `openai/gpt-oss-*` | `low`, `medium`, `high` |
| Gemini 2.5 / 3.x | family-specific `minimal`/`low`/`medium`/`high`/`none` sets |
| `z-ai/glm-5.3*`, `glm-5.4` | `low`, `high`, `max` (always-reasoning on some providers) |
| Kimi K3*, K2.x, MiniMax, Grok, Qwen, Muse, and other known reasoning ids | per-family sets |

Clearly non-reasoning models (GPT-4.1/4o, Llama, Gemma 3, Codestral,
Ministral, Qwen VL instruct, Claude Haiku 4.5, and unmatched ids) register no
variants, so no Thinking menu appears for them. RouterPlus clamps an effort to
the nearest level a serving provider declares; on models that always reason
(some GLM 5.3 providers), `none` runs at the lowest level.

Live probe on `deepseek/deepseek-v4.1-flash-1214` (Pass, cost `$0`), reasoning
tokens from the audit ledger:

| `reasoning_effort` | Reasoning tokens |
|---|---|
| `none` | 0 |
| `minimal` | 18 |
| `low` | 17 |
| `medium` | 26 |
| `high` | 36 |
| `max` | 51 |

End to end in an OpenChamber session, choosing **Thinking: None** produced
`reasoning: 0`, and choosing **Thinking: Max** on a 46k-token agent request
produced `reasoning: 33` (both cost `$0`, `output: 2` and `36` respectively).

## Session affinity and caching

RouterPlus keeps prompt caches warm when requests for one conversation reach
the same provider. It accepts a session id from the first valid value among:

1. `session_id` in the request body
2. `x-session-id` header
3. `x-session-affinity` header
4. `x-claude-code-session-id` header

A valid value is 1–256 printable ASCII characters. RouterPlus maps it to
`prompt_cache_key` on OpenAI routes and `x-session-id` on MorphLLM routes.

OpenCode v2 already sends `X-Session-Id` and `x-session-affinity` on every
session model request, set to the session's stable affinity id
(`parentID ?? fork.sessionID ?? id`). That means every turn of a session — and
its subagents and forks — carries one consistent id. This extension adds a
`model.request` session hook for provider `routerplus` as a guarantee: if
`x-session-id` is missing it is filled from `x-session-affinity` (or
`x-opencode-session-id`, then the session id), sanitized to printable ASCII and
256 characters. Existing headers are left untouched.

What the gateway does with it is documented in
[Agent integration → Sessions and caching](https://app.routerplus.com/docs/agent-integration#sessions-and-caching):
values reach OpenAI/MorphLLM unchanged; Anthropic and Bedrock routes have no
session input and rely on identical prompt starts. RouterPlus routing is
deterministic between failures, so a turn only moves provider when the first
route fails, its pool is full, or its 429 pause is active.

To keep cache hits high, also keep the prompt start byte-identical (same system
prompt, same tool order, append-only history) and avoid a second request with
the same `max_tokens` overhead.

## Test call

The panel's **Run test call** sends one non-streamed
`POST /v1/chat/completions` with `max_tokens: 64`:

- default model: `deepseek/deepseek-v4.1-flash-1214`, which RouterPlus Pass
  covers at `$0` (fallback `gpt-6-luna` when absent from the catalog)
- returns reply text, `usage.cost`, `x-tm-provider`, `x-tm-attempts`,
  `x-tm-upstream-model`, `x-request-id`, and latency
- the 64-token budget leaves room for reasoning tokens so the Pass model returns a visible reply; on failure returns RouterPlus's typed error (`insufficient_quota`,
  `rate_limit`, `auth`, …). A zero-balance account sees the gateway's own
  message plus a hint to add credit or raise the key's spend cap.

Test calls are billable on credit accounts; a single 64-token call is
typically a fraction of a cent. They are never automatic.

## Usage rows

`POST /quota` accepts OpenChamber's `usage.read` wire (`v: 1`) and reads
`GET /v1/usage` for the saved key:

- **Balance** — `balance_usd`, e.g. `$2.50`
- **Spent** — `spent_usd` of `credited_usd` (used percent plus
  `{ kind: "spend", spent, limit }`), e.g. `$7.50 of $10.00`
- **Pass (last 20)** — only when the returned attempts include Pass-paid ones:
  `{ kind: "spend", spent: <sum inference_cost_usd>, limit: null }` with label
  `$0.03 drawn`.

A Pass attempt bills `cost_usd: 0` but draws its list price from the monthly
allowance; `recent_attempts[].inference_cost_usd` carries that amount and Pass
price snapshots start with `pass:` (`pass:deepseek-peak-2026-12`). The service
picks those attempts (or the `PASS_MODEL_ID` equivalent with `cost_usd: 0`,
`billing_source: "house"`, positive `inference_cost_usd`) and sums the draw.

Behaviour:

- Credit activity (any of `balance_usd`, `credited_usd`, `spent_usd` above 0)
  keeps the existing Spent and Balance windows; a Pass window is added when
  Pass attempts are present.
- A Pass-only account (all three credit totals 0, Pass attempts > 0) drops the
  three meaningless `$0.00` credit rows and shows only **Pass (last 20)**.
- An account with no credit activity and no Pass attempts keeps the old zero
  Balance/Spent rows. All-null org totals stay `null` (no invented numbers).

**Limit:** RouterPlus's API exposes only the 20 most recent attempts and the
credit balance. There is no documented endpoint for the Pass allowance balance,
used-of-allowance total, current throttle window or renewal date — checked
`GET /v1/usage`, `GET /v1/key` (`label`, `usage`, `usage_in_period` stay
credit-focused), `GET /v1/limits`, and the management/activity docs (which
require a `tm_mk_` management key and report charged spend, not allowance
draw). The console Billing page's `$0.02 of $125 used · $25 is open now · renews
January 27` is server-rendered behind the RouterPlus sign-in. So OpenChamber
shows the exact Pass draw for the 20 returned attempts, labelled `last 20`, not
a fabricated monthly percentage; the full allowance figure stays in RouterPlus
Billing. The panel Usage card says the same and lists the pass request count.

Fields are shown as `null`-safe: a key bound to an explicit workspace or
principal gets `null` org totals from RouterPlus, so the row reports that
instead of inventing numbers. Failed reads surface `RouterPlus usage read
failed (HTTP …): …`. Results are memoized for 10 seconds in the service;
`/verify`, `/key`, and `/quota` force a fresh read.

## Security

- The key is verified before being written, stored only in the mode-`600` key
  file, never returned by the service (only a mask such as
  `tm_vk_…abcd (54 chars)`), and never written to settings or logs.
- Writes are atomic (temp file + rename) and forced to mode `600`.
- The service listens only on `127.0.0.1:${OPENCHAMBER_SERVICE_PORT}` and
  requires `Authorization: Bearer ${OPENCHAMBER_SERVICE_TOKEN}` on every
  request, including `/health`.
- File mode `600` protects the key from other OS users, not from processes
  running as your user. The extension must read the key to send it to
  RouterPlus.

## Development

```bash
npm install
npm run build        # bun scripts/build-panel.mjs → panel/main.js (committed)
npm run models       # regenerate plugin/models.json from the public catalog
npm test             # core + service + plugin + panel tests
bun node_modules/@openchamber/sdk/scripts/check-guest.ts .
```

Layout:

```text
package.json            OpenChamber manifest + scripts
logos/routerplus.svg    provider/extension logo
plugin/
  core.js               settings, key, catalog, API, cache logic
  quota.js              pure USD/quota window helpers (browser-safe)
  index.js              OpenCode v2 plugin (provider.transform + session hook)
  models.json           bundled fallback chat catalog
service/main.js         Host service HTTP API, key verification, quota
panel/
  index.html            Panel iframe shell
  src/controller.js     Panel controller (tested without a browser)
  src/main.js           Panel UI
  main.js               Built IIFE asset (committed)
scripts/                Build, catalog generator, and hermetic tests
```

### Service API (loopback only)

All endpoints require `Authorization: Bearer <OPENCHAMBER_SERVICE_TOKEN>`.

- `GET /health`
- `GET /state` — key state, masked key, usage, `modelScope`, catalog models
  (with `pass`, `hidden`, `vision`, `registered`, and `reasoning` levels),
  catalog status (including `registeredCount`), paths
- `POST /key` — `{ key }`: verify via `GET /v1/usage`, write the key file,
  refresh modalities from `/v1/models`
- `DELETE /key` — remove the key
- `POST /verify` — re-check the saved key (`{ ok, usage, state }` or
  `{ ok: false, error, errorType, status, requestId, state }`)
- `POST /catalog/refresh` — refetch catalog and modalities
- `PUT /models/hidden` — `{ modelId, hidden }`
- `PUT /models/scope` — `{ mode: "pass" | "all" }`; state reports `modelScope`,
  per-model `pass` / `hidden` / `registered`, and `catalog.registeredCount`
- `POST /test` — `{ model? }` one billable 64-token chat completion
- `POST /quota` — OpenChamber quota-provider wire

Environment overrides (used by tests, optional otherwise):
`ROUTERPLUS_API_BASE`, `ROUTERPLUS_CATALOG_URL`, `ROUTERPLUS_TIMEOUT_MS`,
`ROUTERPLUS_TEST_TIMEOUT_MS`.

## Limitations

- Registers chat models only (`output_modalities: ["text"]`). Image, video,
  and decision models in the RouterPlus catalog are not exposed.
- Vision support depends on `GET /v1/models` with a key; without a key or
  offline, models default to text-only input.
- RouterPlus `rp-*` Cursor aliases and non-catalog test models from
  `/v1/models` are ignored; only catalog ids are registered.
- Pass monthly allowance usage (`$0.02 of $125 used`, throttle window, renewal
  date) is not exposed by the RouterPlus API; the usage row reports the Pass
  draw from the 20 most recent attempts only.
- Thinking levels are family heuristics because the public catalog has no
  reasoning metadata and RouterPlus exposes no per-model effort list. A new
  reasoning family that is not in `reasoningLevelsFor()` gets no Thinking
  menu until a rule is added.
- RouterPlus does not provide embeddings, audio, moderation, files, or batches.
- The adapter calls `/v1/chat/completions`, which serves every chat model;
  Claude-specific `/v1/messages` features (e.g. `thinking` blocks) are not
  exposed separately.
- RouterPlus Pass covers `deepseek/deepseek-v4.1-flash-1214`; other models
  require account credit. The default Pass-only picker hides them; turning on
  **Show all catalog models** exposes the full catalog, and a call to a model
  outside Pass reports `insufficient_quota` rather than pretending to work.
- There is no RouterPlus endpoint that reports which models a key is entitled
  to; the extension relies on the documented Pass model id and the gateway's
  admission error, so a future plan change requires updating `PASS_MODEL_ID` in
  `plugin/core.js`.
- Targets OpenChamber 2.10+ with OpenCode v2; legacy v1 config hooks are not
  included.

## License

MIT
