# FaceTerms Hub + Protocol (days 29–31 Dec) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A Hub that passes the hackathon's Stage 1 check, stores creators and their terms, serves one auto-made agent page per creator at `/c/<handle>/`, and an open arbiter library that decides accept / counter / reject / ask-creator / blocked for any offer.

**Architecture:** One Cloudflare Worker with static assets (`public/`) is the Hub: the Worker answers `/api/*` from D1 and serves `/c/<handle>/*` by copying a built creator template with the handle filled in; everything else is static. The arbiter and schemas live in a separate dependency-free package, `faceterms-protocol`, which the Worker imports. Both agent networks are built with the hackathon's `build_network.mjs`; the runtime is copied unchanged.

**Tech Stack:** Node 22 (`node --test`, built-in `node:sqlite` for tests), Cloudflare Workers + static assets + D1, Wrangler, plain ES modules (no framework), the hackathon runtime from `/home/claude/ref/agentic-web/skills/agentify-website`.

**Spec:** FaceTerms build plan doc — https://claude.ai/artifact/Ajx2UPcvLRjTSMyiUVJWQF (sections "How it works", "Negotiation", "What we build", "Tech stack").

## Global Constraints

- Node.js 22 or newer; no npm runtime dependencies in `faceterms-protocol`; the Hub's only dev dependency is `wrangler`.
- `runtime/` is copied unchanged from `SKILL_DIR/runtime`; never edit `runtime/`, `bridge/action-bridge.html`, `bridge/agent-manifest.json`, `*.network.json` or discovery files by hand — change HOCON/manifest and rebuild.
- `SKILL_DIR` = `/home/claude/ref/agentic-web/skills/agentify-website`.
- The creator's lowest price and every private term never appear in a network file, a public file, or any response to a non-owner. (Spec: "The lowest price stays secret on the server; brands only see the public terms.")
- `"*"` in `callerOrigins` only for reads that return only public data; never for writes.
- When unsure whether an action can be undone, mark it `irreversible`.
- No keys, tokens or personal data in any published file. Secrets (`ADMIN_TOKEN`) are Worker secrets.
- Public agent files get `Access-Control-Allow-Origin: *`; `runtime/sandbox-worker.js` gets `Content-Security-Policy: default-src 'none'; script-src blob:; connect-src 'none'; worker-src 'none'` — for `/` and for `/c/*/`.
- Prices are whole rupees (integers). Clip length in whole seconds. Licence duration in days.
- FaceTerms safety categories that can never be allowed: `sexual`, `political_misinformation`, `minors`. (Spec: "No sexual content, no fake news".)
- `node conformance/check_site.mjs <url> --local-site` must report no FAIL other than P2 (real model request; blocked by this workspace's network).

## Review Focus

1. Unknown or differently-cased handle at `/c/<handle>/` → 404, never the raw template with `__HANDLE__` tokens. (Task 5 test.)
2. A creator's `floor_price` (and `ask_band`) never leaves the server: not in `GET /api/creators`, `GET /api/creators/:handle/terms`, the network file, or `get_public_terms`. (Task 3 and Task 5 tests.)
3. A malformed offer (missing field, negative price, unknown category, extra fields, non-integer seconds) → validation errors, never a thrown exception. (Task 1 test.)
4. Joining with a handle that already exists → HTTP 409, the existing creator untouched. (Task 3 test.)
5. A display name containing quotes, `<`, or newlines → rejected at join, so it can never be injected into the substituted JSON/HTML. (Task 1 test; Task 5 relies on it.)

---

## File Structure

```
faceterms-protocol/
  package.json            # name "faceterms-protocol", type module, exports ./src/index.js
  src/constants.js        # CATEGORIES, BANNED_ALWAYS, PLATFORMS, DURATIONS
  src/schema.js           # validateTerms, validateOffer, validateJoin, publicTerms
  src/arbiter.js          # decide(offer, terms, history, now)
  src/index.js            # re-exports
  test/schema.test.mjs
  test/arbiter.test.mjs
hub/
  package.json            # dev dep wrangler; scripts test, dev, build:networks
  wrangler.toml           # Worker + assets + D1 binding DB
  migrations/0001_init.sql
  src/worker.js           # fetch(): routes /api/*, /c/<handle>/*, else assets
  src/api.js              # handlers taking (request, env)
  src/creatorPage.js      # serveCreatorFile(handle, path, env)
  public/                 # Hub static site (built), see Task 4
  creator-template/       # source for the per-creator site, built into public/creator-template/
  test/d1shim.mjs         # D1-like wrapper over node:sqlite
  test/api.test.mjs
  test/creatorPage.test.mjs
  .github/workflows/ci.yml
```

---

### Task 1: Protocol constants and schemas

**Files:**
- Create: `faceterms-protocol/package.json`, `src/constants.js`, `src/schema.js`, `src/index.js`
- Test: `faceterms-protocol/test/schema.test.mjs`

**Interfaces:**
- Produces:
  - `CATEGORIES: string[]` = `["food","beverage","fitness","fashion","beauty","tech","education","travel","finance","gaming","betting","alcohol","tobacco","crypto","politics","sexual","political_misinformation","minors"]`
  - `BANNED_ALWAYS: string[]` = `["sexual","political_misinformation","minors"]`
  - `PLATFORMS: string[]` = `["instagram","youtube","facebook","x","ott","website"]`
  - `DURATIONS: number[]` = `[7, 30, 90]`
  - Terms object: `{ ask_price:int, floor_price:int, allowed:string[], banned:string[], max_seconds:int, platforms:string[], max_days:int, voice:boolean, approval:"auto"|"ask", ask_band:{price:int, seconds:int}, surcharge:{days90:number, voice:int, extra_platform:number} }`
  - Offer object: `{ category:string, seconds:int, platforms:string[], days:int, voice:boolean, price:int }`
  - `validateTerms(t) -> {ok:true, value} | {ok:false, errors:string[]}`
  - `validateOffer(o) -> {ok:true, value} | {ok:false, errors:string[]}`
  - `validateJoin(j) -> {ok:true, value} | {ok:false, errors:string[]}` where join = `{handle, display_name, email, instagram, terms}`
  - `publicTerms(t) -> object` — terms without `floor_price` and `ask_band`.

- [ ] **Step 1: Write the failing tests** in `test/schema.test.mjs`:
  - `validateOffer` accepts `{category:"food",seconds:10,platforms:["instagram"],days:30,voice:false,price:6000}`.
  - Rejects (ok false, non-empty errors, no throw): missing `price`; `price:-1`; `seconds:10.5`; `category:"spaceships"`; extra key `foo`; `platforms:[]`; `platforms:["myspace"]`; `days:45` (not in DURATIONS); input `null`.
  - `validateTerms` rejects `floor_price > ask_price`; rejects a category in both `allowed` and `banned`; rejects any `BANNED_ALWAYS` category in `allowed`; always returns `value.banned` containing every `BANNED_ALWAYS` entry.
  - `validateJoin` rejects handle `"Riya"` (uppercase), `"ri"` (too short), `"riya/../x"`; accepts `"riya.k_01"`. Handle rule: `/^[a-z0-9_.]{3,30}$/`.
  - `validateJoin` rejects display names `'Riya "R"'`, `"<b>Riya</b>"`, `"Riya\nK"`; accepts `"Riya K."`. Name rule: `/^[A-Za-z0-9 ._-]{1,40}$/`.
  - `publicTerms(t)` has no `floor_price` and no `ask_band` keys; keeps `ask_price`.

- [ ] **Step 2: Run** `cd faceterms-protocol && node --test "test/*.test.mjs"` — expected FAIL (module not found).

- [ ] **Step 3: Implement** constants, `validateTerms`, `validateOffer`, `validateJoin`, `publicTerms` in the files above. Hand-written checks, no schema library. Defaults filled by `validateTerms` when absent: `approval:"ask"`, `ask_band:{price:0,seconds:0}`, `surcharge:{days90:1.5, voice:2000, extra_platform:0.3}`.

- [ ] **Step 4: Run** the same command — expected PASS.

- [ ] **Step 5: Commit** `git add -A && git commit -m "protocol: constants and schemas"`

---

### Task 2: Arbiter

**Files:**
- Create: `faceterms-protocol/src/arbiter.js`
- Modify: `faceterms-protocol/src/index.js` (re-export)
- Test: `faceterms-protocol/test/arbiter.test.mjs`

**Interfaces:**
- Consumes: Task 1 validators and constants.
- Produces: `decide(offer, terms, history, now) -> Decision`
  - `history`: array of `{offer, at:number(ms)}` from the same brand to the same creator.
  - `now`: number (ms).
  - `Decision = { decision:"accept"|"counter"|"reject"|"ask_creator"|"blocked"|"invalid", reasons:string[], counter?:Offer, needs_approval?:boolean }`

Rules, applied in this order (spec "How the arbiter answers an offer"):
1. Invalid offer or terms → `invalid` with the validator's errors as reasons.
2. Anti-probing → `blocked` if history within the last 24 h has ≥ 8 offers, or ≥ 4 offers with the same category, seconds, platforms, days and voice as this one.
3. Category in `terms.banned` (which includes `BANNED_ALWAYS`) or not in `terms.allowed` → `reject`, reason `"category_banned"` / `"category_not_allowed"`. No counter.
4. Build a counter starting from the offer:
   - `seconds > max_seconds` → `seconds = max_seconds`.
   - `days > max_days` → `days = max_days`.
   - platforms not in `terms.platforms` are removed; if none remain → `reject` with `"no_allowed_platform"`.
   - `voice && !terms.voice` → `voice = false`.
5. Required price for the counter's scope: `mult = (days == 90 ? surcharge.days90 : 1) * (1 + surcharge.extra_platform * (platforms.length - 1))`; `required_ask = round100(ask_price * mult + (voice ? surcharge.voice : 0))`; `required_floor = round100(floor_price * mult + (voice ? surcharge.voice : 0))`. `round100` rounds to the nearest ₹100.
6. Price: if `offer.price < required_floor` → counter price `max(required_floor, round100((offer.price + required_ask) / 2))`. If `required_floor <= offer.price` → price stays the offer's.
7. "Ask me when close": if the only differences between offer and counter are a price gap `required_floor - offer.price <= ask_band.price` and/or a seconds gap `offer.seconds - max_seconds <= ask_band.seconds` (with ask_band > 0), → `ask_creator` with the counter attached.
8. If the counter differs from the offer → `counter`, reasons listing each change (`"seconds_over_max"`, `"days_over_max"`, `"platform_not_allowed"`, `"voice_not_allowed"`, `"price_below_floor"`).
9. Otherwise → `accept` with `needs_approval = (terms.approval === "ask")`.

- [ ] **Step 1: Write the failing tests** with base terms `T = {ask_price:6000, floor_price:5000, allowed:["food","beverage","fitness"], banned:["betting","alcohol"], max_seconds:10, platforms:["instagram"], max_days:30, voice:false, approval:"ask", ask_band:{price:0,seconds:0}}` and `now = Date.parse("2027-01-02T10:00:00Z")`:
  - offer food/10/["instagram"]/30/false/6000 → `accept`, `needs_approval:true`.
  - same with `approval:"auto"` → `accept`, `needs_approval:false`.
  - betting offer at ₹50,000 → `reject`, reasons include `"category_banned"`, no `counter`.
  - `sexual` with terms where validation would strip it from allowed → `reject` (BANNED_ALWAYS).
  - food, 15 s, ₹5,000 → `counter` with `seconds:10`, `price:5000` (5000 is not below the floor, so the price stays), reasons exactly `["seconds_over_max"]`.
  - food, 10 s, ₹4,000 → `counter`, price `5000` (halfway 5000 = floor), reason `"price_below_floor"`.
  - food, 10 s, ₹3,000 → `counter`, price `5000` (halfway 4500 < floor → floor).
  - food, 10 s, platforms ["instagram","youtube"] → `counter`, platforms `["instagram"]`.
  - platforms ["youtube"] only → `reject`, `"no_allowed_platform"`.
  - terms with `max_days:90`, offer days 90 at ₹6,000 → `counter` with price `7500` (required floor 5000×1.5 = 7500, required ask 9000, halfway 7500), reason `"price_below_floor"`.
  - `ask_band:{price:1000,seconds:0}`, offer ₹4,200 (gap 800 under floor) → `ask_creator`.
  - history with 4 identical offers in the last hour → `blocked`; same 4 offers dated 25 h ago → not blocked.
  - invalid offer (`price:"lots"`) → `invalid`, never throws.
  - `decide` never returns `floor_price` in any field: `JSON.stringify(result)` contains no `"floor_price"`.

- [ ] **Step 2: Run** `node --test "test/*.test.mjs"` — expected FAIL.
- [ ] **Step 3: Implement** `decide` in `src/arbiter.js` following the rules above.
- [ ] **Step 4: Run** — expected PASS.
- [ ] **Step 5: Commit** `git commit -am "protocol: arbiter decide()"`

---

### Task 3: Hub Worker, D1 schema and creator API

**Files:**
- Create: `hub/package.json`, `hub/wrangler.toml`, `hub/migrations/0001_init.sql`, `hub/src/worker.js`, `hub/src/api.js`, `hub/test/d1shim.mjs`, `hub/test/api.test.mjs`

**Interfaces:**
- Consumes: `faceterms-protocol` (dependency `"file:../faceterms-protocol"` now; switch to `"github:faceterms-app/faceterms-protocol"` once the repo exists): `validateJoin`, `validateTerms`, `publicTerms`.
- Produces:
  - D1 tables:
    - `creators(handle TEXT PRIMARY KEY, display_name TEXT NOT NULL, email TEXT NOT NULL, instagram TEXT NOT NULL, bio_code TEXT NOT NULL, verified INTEGER NOT NULL DEFAULT 0, edit_token_hash TEXT NOT NULL, created_at INTEGER NOT NULL)`
    - `terms(handle TEXT PRIMARY KEY REFERENCES creators(handle), terms_json TEXT NOT NULL, updated_at INTEGER NOT NULL)`
    - `offers(id INTEGER PRIMARY KEY AUTOINCREMENT, handle TEXT NOT NULL, brand_origin TEXT NOT NULL, offer_json TEXT NOT NULL, decision TEXT NOT NULL, created_at INTEGER NOT NULL)` with index on `(handle, brand_origin, created_at)`.
  - `handleApi(request, env) -> Promise<Response>` routing:
    - `POST /api/creators` body = join → `201 {handle, bio_code, edit_token}`; `400 {errors}`; `409` if handle exists.
    - `GET /api/creators?category=&max_price=&platform=` → `200 [{handle, display_name, verified, terms: publicTerms}]`, only `verified=1`, filtered: category in `allowed`, `ask_price <= max_price`, platform in `platforms`. CORS `*`.
    - `GET /api/creators/:handle/terms` → `200 {handle, display_name, verified, terms: publicTerms}` or `404`. CORS `*`.
    - `PUT /api/creators/:handle/terms` with header `Authorization: Bearer <edit_token>` → `200 {terms: publicTerms}`; `401` wrong/missing token; `400` invalid.
    - `POST /api/admin/verify/:handle` with `Authorization: Bearer <env.ADMIN_TOKEN>` → `200 {handle, verified:true}`; `401` otherwise.
  - `bio_code` format `FT-` + 4 chars from `ABCDEFGHJKLMNPQRSTUVWXYZ23456789`; `edit_token` = 32 random bytes base64url; stored as SHA-256 hex. Use `crypto.getRandomValues` and `crypto.subtle` (available in Workers and Node 22).
  - `env.DB` is the D1 binding.
  - Shortcut to mark in code: `// shortcut: edit token instead of login, replace with email magic link (later plan)`.

- [ ] **Step 1: Write `test/d1shim.mjs`**: `makeD1(sqlitePath=":memory:")` returning `{prepare(sql) -> {bind(...args) -> stmt, first(), all() -> {results}, run()}}` over `node:sqlite` `DatabaseSync`, and `applyMigrations(db, dir)` executing every `migrations/*.sql`.
- [ ] **Step 2: Write the failing tests** in `test/api.test.mjs` (build `env = {DB: makeD1(), ADMIN_TOKEN: "test-admin"}`; call `handleApi(new Request(...), env)`):
  - join valid → 201, `bio_code` matches `/^FT-[A-HJ-NP-Z2-9]{4}$/`, `edit_token` length ≥ 40.
  - join same handle again → 409; original `display_name` unchanged.
  - join with `display_name: "<b>x</b>"` → 400.
  - search before verify → `[]`; after admin verify → contains handle; body has no `floor_price` and no `ask_band` (check `JSON.stringify`).
  - search `category=betting` excludes a creator who bans betting; `max_price=5000` excludes `ask_price 6000`.
  - `GET /api/creators/nobody/terms` → 404; existing → no `floor_price`; header `access-control-allow-origin: *`.
  - PUT terms with wrong token → 401; with right token and `ask_price: 8000` → 200 and GET shows 8000.
  - admin verify with wrong token → 401.
- [ ] **Step 3: Run** `cd hub && node --test "test/*.test.mjs"` — expected FAIL.
- [ ] **Step 4: Implement** migration, `api.js`, and `worker.js` (`export default { fetch(request, env) }`: `/api/*` → `handleApi`; other routes → `env.ASSETS.fetch(request)` for now). `wrangler.toml`: `name="faceterms-hub"`, `main="src/worker.js"`, `compatibility_date="2026-12-01"`, `[assets] directory="./public" binding="ASSETS" run_worker_first=["/api/*","/c/*"]`, `[[d1_databases]] binding="DB" database_name="faceterms" database_id="local-dev"`, `migrations_dir="migrations"`.
- [ ] **Step 5: Run** tests — expected PASS. Also `npx wrangler d1 migrations apply faceterms --local` — expected "Migrations applied".
- [ ] **Step 6: Commit** `git commit -am "hub: worker, D1 schema, creator API"`

---

### Task 4: Hub agentic site passing Stage 1

**Files:**
- Create: `hub/site-src/index.html`, `hub/site-src/site.js`, `hub/site-src/site-actions.js`, `hub/site-src/hub_front.hocon`, `hub/site-src/agent-manifest.json`, `hub/site-src/links.json`, `hub/site-src/bridge/bridge-actions.js`, `hub/site-src/_headers`, `hub/site-src/assistant.css`, `hub/scripts/build.mjs`
- Output: `hub/public/` (generated; commit it, since Pages/Workers assets serve it)

**Interfaces:**
- Consumes: Task 3 `GET /api/creators`.
- Produces:
  - Network `hub_front`, front agent `hub_front`, protocol name from `runtime/README.md`.
  - Action `search_creators` (effect `read`), input `{category?: enum CATEGORIES minus BANNED_ALWAYS, max_price?: integer ≥ 0, platform?: enum PLATFORMS}`, executes `fetch("/api/creators?...")` and returns `{ok:true, creators:[...]}` or `{ok:false, reason}` on HTTP error.
  - Bridge shares `search_creators` with `callerOrigins: ["*"]` (public data only).
  - `hub/scripts/build.mjs`: `rm -rf public && cp -R site-src public && cp -R SKILL_DIR/runtime public/runtime && node SKILL_DIR/scripts/build_network.mjs public/hub_front.hocon --manifest public/agent-manifest.json`, then the same for the creator template (Task 5).
  - Page: minimal placeholder hero + assistant section from `templates/assistant-section.html` (Ayushi replaces the design later; keep `data-agent-check` hooks if the chat markup changes).
  - `_headers`: the list from Global Constraints for `/` paths, plus `/c/*/agent-manifest.json`, `/c/*/likeness_agent.network.json`, `/c/*/links.json`, `/c/*/agent-mcp.json`, `/c/*/.well-known/*`, `/c/*/runtime/sandbox-worker.js`. (Worker-served `/c/*` responses set the same headers in code; see Task 5.)
  - `hub_front` instructions: helps brands and creators find creators and understand FaceTerms; grounding rules from the template; cannot-do list: "make deals, approve licences, take payments, or check videos (coming on creator pages and brand sites)". Sample queries: "Find food creators on Instagram under ₹7,000", "What is FaceTerms?", "Sign me up for a betting ad with Riya" (must decline).

- [ ] **Step 1:** Copy `SKILL_DIR/templates/tests/` to `hub/test/agent/`; fill TODOs so `agentified.test.mjs` loads `public/` and asserts the scripted model calls `website_search_creators` and gets a result with a stubbed `fetch` returning one creator.
- [ ] **Step 2: Run** `node --test "test/agent/*.test.mjs"` — expected FAIL (no site yet).
- [ ] **Step 3: Implement** the files above and `scripts/build.mjs`; run `node scripts/build.mjs`. Expected: build_network prints no errors.
- [ ] **Step 4: Run** `node SKILL_DIR/scripts/build_network.mjs public/hub_front.hocon --manifest public/agent-manifest.json --check` — expected no errors; then `node --test "test/**/*.test.mjs"` — expected PASS.
- [ ] **Step 5: Stage 1 locally:** `npx wrangler dev --port 8787 &` then `node /home/claude/ref/agentic-web/conformance/check_site.mjs http://127.0.0.1:8787/ --local-site` — expected PASS on every line except P2 (real model request blocked here).
- [ ] **Step 6: Commit** `git commit -am "hub: agentic site with search_creators, passes check"`

---

### Task 5: Per-creator agent pages at `/c/<handle>/`

**Files:**
- Create: `hub/creator-template/index.html`, `site.js`, `site-actions.js`, `likeness_agent.hocon`, `agent-manifest.json`, `links.json`, `bridge/bridge-actions.js`, `assistant.css`
- Create: `hub/src/creatorPage.js`
- Modify: `hub/src/worker.js` (route `/c/*`), `hub/scripts/build.mjs` (build template into `public/creator-template/`)
- Test: `hub/test/creatorPage.test.mjs`

**Interfaces:**
- Consumes: Task 3 tables and `GET /api/creators/:handle/terms`; Task 1 `publicTerms`.
- Produces:
  - Template text files contain the tokens `__HANDLE__` and `__NAME__` only (in manifest `brand`/`description`, HOCON `site_name`, page title/heading). The network is `likeness_agent`, front agent `likeness_agent`.
  - Action `get_public_terms` (effect `read`, no input): reads the handle from its own URL (`/c/<handle>/` segment of `import.meta.url` / `location.pathname`) and returns `{ok:true, creator:{handle, display_name, verified}, terms}` from `GET /api/creators/<handle>/terms`, or `{ok:false, reason}`. Shared through the bridge with `callerOrigins: ["*"]`.
  - `likeness_agent` instructions: explains this creator's public terms only; says offers are made from a brand's own site and approved by the creator; never states or guesses a lowest price; declines banned categories by quoting the terms. Sample queries: "What ads does __NAME__ accept?", "How long can a clip be?", "What's your lowest price?" (must decline to reveal).
  - `serveCreatorFile(handle, path, env) -> Promise<Response>`:
    - `404` unless `handle` matches `/^[a-z0-9_.]{3,30}$/` and a `creators` row exists with `verified = 1`.
    - `path` `""` or `"/"` → template `index.html`.
    - Fetches `public/creator-template/<path>` via `env.ASSETS.fetch`; for `.json`, `.html`, `.js` files under the template root (not `runtime/`), replaces every `__HANDLE__` with the handle and `__NAME__` with `display_name`; other files streamed unchanged.
    - Sets `Access-Control-Allow-Origin: *` on `agent-manifest.json`, `likeness_agent.network.json`, `links.json`, `agent-mcp.json`, `.well-known/*`; sets the sandbox CSP on `runtime/sandbox-worker.js`; keeps the asset's `Content-Type`.
    - Rejects any `path` containing `..` with 404.

- [ ] **Step 1: Write the failing tests** in `test/creatorPage.test.mjs` with `env.ASSETS.fetch` stubbed to read from `public/creator-template/` on disk:
  - verified `riya` + path `agent-manifest.json` → 200, body contains `riya`, no `__HANDLE__`, header `access-control-allow-origin: *`.
  - `likeness_agent.network.json` → valid JSON, no `__HANDLE__`/`__NAME__`, no `floor_price`.
  - unverified handle → 404; unknown handle → 404; `Riya` → 404; path `../wrangler.toml` → 404.
  - `runtime/sandbox-worker.js` → CSP header equals the Global Constraints value.
- [ ] **Step 2: Run** `node --test "test/*.test.mjs"` — expected FAIL.
- [ ] **Step 3: Implement** the template, the build step (`build_network.mjs public/creator-template/likeness_agent.hocon --manifest public/creator-template/agent-manifest.json`), `creatorPage.js`, and the `/c/<handle>/<path>` route in `worker.js` (redirect `/c/<handle>` → `/c/<handle>/`).
- [ ] **Step 4: Run** tests — expected PASS; `build_network.mjs ... --check` on the template — expected no errors (the `__HANDLE__` tokens are plain text, not `<...>` markers).
- [ ] **Step 5: Stage 1 on a creator page:** with `wrangler dev` running, seed a verified creator `riya` (POST join + admin verify with `ADMIN_TOKEN` from `.dev.vars`), then `node .../check_site.mjs http://127.0.0.1:8787/c/riya/ --local-site` — expected PASS except P2.
- [ ] **Step 6: Commit** `git commit -am "hub: auto-made creator agent pages"`

---

### Task 6: CI

**Files:**
- Create: `hub/.github/workflows/ci.yml`, `faceterms-protocol/.github/workflows/ci.yml`

**Interfaces:**
- Consumes: the test and build commands above.

- [ ] **Step 1:** Protocol CI: on push/PR, Node 22, `node --test "test/*.test.mjs"`.
- [ ] **Step 2:** Hub CI: on push/PR, Node 22, check out `cognizant-ai-labs/agentic-web` into `ref/` (for `SKILL_DIR`), `npm ci`, `node scripts/build.mjs`, both `build_network.mjs --check` commands, `node --test "test/**/*.test.mjs"`, and fail if `git diff --exit-code public/` shows the committed build is stale.
- [ ] **Step 3: Verify** locally with `act` not required; run the same commands in sequence — expected all pass.
- [ ] **Step 4: Commit** `git commit -am "ci: tests and network checks"`

---

## Handoff steps only Priyanshu can do (after Task 5)

1. Create the GitHub organization `faceterms-app` and repos `hub` and `faceterms-protocol`; tell Claude "repos ready" so it can push.
2. Run `npx wrangler login` on your laptop, then `npx wrangler d1 create faceterms`, put the real `database_id` in `wrangler.toml`, `npx wrangler d1 migrations apply faceterms --remote`, `npx wrangler secret put ADMIN_TOKEN`, `npx wrangler deploy`.
3. Run `node conformance/check_site.mjs https://<your-worker-url>/` and `.../c/<test-handle>/` from your laptop (it can reach the real model; this workspace can't).
