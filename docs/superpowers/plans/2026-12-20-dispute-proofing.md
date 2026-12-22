# Dispute-proofing Purchases Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Every purchase carries the evidence a card network asks for in a fraud dispute (terms acceptance, 3-D Secure, purchase IP, activation and usage IPs linked to the payment), and risky orders reach Evin on Telegram before they become chargebacks.

**Architecture:** natively-api gains a `purchase_evidence` table, a server-to-server `POST /v1/checkout/session` that turns a Dodo buy link into a Dodo checkout session (terms required, 3DS forced, `checkout_ref` in metadata), a `POST /v1/evidence/presence` the app calls on licence activation and once a day, and a purchase hook that links the payment to its checkout row and raises risky-order alerts. The website's `/checkout` Cloudflare Function asks for a session and falls back to the static link; the website bundle reroutes Buy clicks through `/checkout`; the app always routes checkout links through `/checkout` and sends presence check-ins.

**Tech Stack:** Node 20 ESM + Fastify 4 + Supabase (natively-api, `node --test`); Cloudflare Pages Functions + Vite/React + vitest (website); Electron main process TS + `.mjs` cores, `electron --test` / `node --test` (app); premium submodule.

**Spec:** `docs/superpowers/specs/2026-12-20-dispute-proofing-design.md` (approved by Evin 2026-12-20).

## Global Constraints

- A checkout must never fail or slow for the buyer: any session error, non-200, or >2.5 s → today's static Dodo link with today's metadata.
- Attribution reaches Dodo unchanged: `install_id`, `surface`, `product`, `web_visit`, `affonso_referral`. Dodo strips the `metadata_` prefix on static links (live payment metadata reads `product`, `web_visit`, `surface`); session metadata uses the same unprefixed keys.
- IPs live only in `purchase_evidence`. Never in Axiom, PostHog, Sentry, funnel_events, Telegram text or log lines. Rows deleted after **180 days**.
- The raw licence key never reaches our server; licence = SHA-256 hex of the trimmed key (`hashLicenceKey` / app `licenceHash`).
- App checkout links and presence check-ins carry the install id **whatever Usage statistics says** (Evin, spec §8). Everything else Usage statistics gates stays gated.
- natively-api work starts from `origin/main` (f174f02), never the stale local checkout. Run only the new or named test files: `tests/*.test.mjs` as a whole touches production.
- Website deploy = code-only: swap asset names in the live HTML, patch live HTML text; never re-render and overlay pages. Manual deploy from the Mac (GitHub Actions is manual-only).
- App code: macOS and Windows share one code path (no platform branch); paths via `app.getPath`. Tests say so and run the shared path.
- Commits: plain commits, straight to each repo's main after review (no merge commits, no PR unless asked), end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. Nothing is pushed, deployed or migrated without Evin's yes (rollout section).
- Feature switches: env `CHECKOUT_SESSIONS` (`on`/`off`, default `off`), `CHECKOUT_RELAY_SECRET` (Railway + Cloudflare Pages), `EVIDENCE_PRESENCE` (`on`/`off`, default `on`).

## Review Focus

1. **A buy link carrying a parameter we never mapped** (a discount code, a Dodo `redirect_url`, an affiliate param): the buyer must still reach a working checkout with that parameter honoured → session refuses with `unsupported_link`, function falls back to the static link. Test in Task 3.
2. **Dodo answers slowly or 5xx while a buyer waits**: buyer lands on the static link within ~2.5 s and no half-written evidence row claims a session existed. Tests in Tasks 3 and 6.
3. **The buyer's IP is an IPv4-mapped IPv6 or junk header value** (`::ffff:1.2.3.4`, `unknown`, two comma-separated values): stored as the plain address or the row is skipped, never a crash or a 500. Test in Task 2.
4. **Someone floods `/v1/evidence/presence` with made-up licence hashes**: no unbounded table growth: unknown hashes rate-limited per IP and daily rows deduped. Test in Task 4.
5. **The app runs for days without restart, or the clock crosses UTC midnight mid-run**: exactly one daily check-in per UTC day, none lost after a restart the same day. Test in Task 9.

---

## Part A: natively-api

Work in a worktree: `git -C ~/natively-cluely-ai-assistant/natively-api worktree add ~/natively-wt-dispute-api -b feat/dispute-proofing origin/main`. Every path below is relative to it.

### Task 1: `purchase_evidence` table (migration 043)

**Files:**
- Create: `migrations/043_purchase_evidence.sql`
- Test: `migrations/__tests__/purchase_evidence_043.test.mjs`

**Interfaces:**
- Produces table `purchase_evidence`: `id uuid pk default gen_random_uuid()`, `kind text not null check (kind in ('checkout_start','licence_activated','daily'))`, `created_at timestamptz not null default now()`, `day date` (UTC day, set only for `daily`), `subject text` (`lic:<hash>` | `key:<api_key_id>` | `inst:<install_id>`, null for `checkout_start`), `ip inet not null`, `user_agent text check (char_length(user_agent) <= 300)`, `country text check (country ~ '^[A-Z]{2}$')`, `checkout_ref uuid unique`, `dodo_payment_id text`, `product text`, `install_id text`, `web_visit_id text`, `affonso_referral text`, `licence_hash text check (licence_hash ~ '^[0-9a-f]{64}$')`, `api_key_id text`. `UNIQUE (subject, day)` (non-partial so PostgREST `on_conflict=subject,day` works; NULLs never collide). Indexes on `dodo_payment_id`, `licence_hash`, `install_id`, `created_at`.
- Produces function `purchase_evidence_retention_sweep()` (SECURITY DEFINER, deletes `created_at < now() - interval '180 days'`) and pg_cron job `purchase-evidence-retention-sweep` daily.

- [ ] **Step 1: Write the failing test**: read the SQL text (pattern of `pro_licenses_unique_payment_id.test.mjs`) and assert:
  - `CREATE TABLE IF NOT EXISTS purchase_evidence` present; each column above with its type and CHECK.
  - `ENABLE ROW LEVEL SECURITY`; `REVOKE ALL ON purchase_evidence FROM anon, authenticated`; grants to `service_role` limited to `SELECT, INSERT, UPDATE`.
  - `UNIQUE (subject, day)` and that it is **not** a partial index (`/WHERE\s+kind/` absent from that constraint).
  - sweep deletes with `interval '180 days'`; `cron.schedule('purchase-evidence-retention-sweep'`.
  - header has a REVERSE block and the words "APPLY THIS BEFORE THE SERVER DEPLOY".
  - every statement idempotent (`IF NOT EXISTS` / `CREATE OR REPLACE` / unschedule-before-schedule).
- [ ] **Step 2: Run** `node --test migrations/__tests__/purchase_evidence_043.test.mjs`. Expected: FAIL (file missing).
- [ ] **Step 3: Write `migrations/043_purchase_evidence.sql`** in the 041 header style (ADDS / APPLY BEFORE / REVERSE / Idempotent / PRIVACY BOUNDARY: "IP addresses are stored here and nowhere else, 180 days, fraud prevention and payment disputes only").
- [ ] **Step 4: Run the test.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(evidence): purchase_evidence table, 180-day sweep (migration 043)`.

### Task 2: Evidence rows and store

**Files:**
- Create: `lib/purchaseEvidence.js`
- Test: `tests/purchaseEvidence.test.mjs`

**Interfaces:**
- Consumes: `isInstallId` from `lib/funnel.js`; `isCountryCode` from `lib/geoCountry.js`.
- Produces:
  - `export const EVIDENCE_TABLE = 'purchase_evidence'`
  - `export function plainIp(value: unknown): string | null`: trims, takes nothing with a comma, unwraps `::ffff:a.b.c.d`, returns only what `net.isIP` accepts.
  - `export function evidenceRow(input, { now = Date.now } = {}): object | null`. `input = { kind, ip, userAgent?, country?, checkoutRef?, product?, installId?, webVisitId?, affonsoReferral?, licenceHash?, apiKeyId? }`. Null when kind unknown or ip invalid. Caps userAgent at 300 chars, drops invalid country / install id / hash / UUIDs (field becomes null, row survives). For `daily`: `day` = UTC `YYYY-MM-DD` of `now()`, `subject` = `lic:<hash>` else `key:<apiKeyId>` else `inst:<installId>`; null row if none. For `licence_activated`: `subject` same rule, `day` null.
  - `export function createEvidenceStore({ supabase, log = console })` → `{ record(row): Promise<boolean>, linkPayment(checkoutRef: string, paymentId: string): Promise<boolean>, checkoutByRef(checkoutRef: string): Promise<object|null> }`. `record` uses `upsert(row, { onConflict: 'subject,day', ignoreDuplicates: true })` for `daily`, plain `insert` otherwise. None of them throws; failures log status/code only (never ip, hash, key).

- [ ] **Step 1: Write failing tests** (fake supabase recording calls):
  - `evidenceRow({kind:'checkout_start', ip:'::ffff:8.8.8.8', userAgent:'x'.repeat(400)})` → `ip === '8.8.8.8'`, `user_agent.length === 300`.
  - `plainIp('unknown') === null`, `plainIp('1.2.3.4, 5.6.7.8') === null`, `plainIp('2001:db8::1') === '2001:db8::1'`.
  - `evidenceRow({kind:'nope', ip:'1.1.1.1'}) === null`; `evidenceRow({kind:'daily', ip:'1.1.1.1'}) === null` (no subject).
  - daily at `now = Date.UTC(2026,11,20,23,59,59)` → `day === '2026-12-20'`; one second later → `'2026-12-21'`.
  - subject precedence: hash and apiKeyId both given → `lic:<hash>`.
  - invalid `country: 'se'` → `country: null`, row kept.
  - `record(daily)` calls upsert with `onConflict:'subject,day', ignoreDuplicates:true`; `record(checkout_start)` calls insert.
  - supabase returning `{ error: { code: '42P01' } }` → `record` resolves `false`, logged line contains `42P01` and not the IP.
  - `linkPayment` issues `update({ dodo_payment_id })` filtered by `checkout_ref` and `dodo_payment_id is null`.
- [ ] **Step 2: Run** `node --test tests/purchaseEvidence.test.mjs`. Expected: FAIL.
- [ ] **Step 3: Implement `lib/purchaseEvidence.js`.**
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(evidence): evidence rows and store`.

### Task 3: Checkout sessions (lib + route)

**Files:**
- Create: `lib/checkoutSession.js`
- Modify: `server.js` (new route after the `/v1/telemetry/web` route, ~line 8890; boot wiring next to `checkoutLinks`, ~line 8789)
- Test: `tests/checkoutSession.test.mjs`

**Interfaces:**
- Consumes: Task 2 `evidenceRow`, `createEvidenceStore`; server `getIP`, `countryLookup.lookup(ip)`, `tgAlert`.
- Produces:
  - `export function parseBuyLink(to: string): { productId, quantity, metadata: Record<string,string> } | { error: 'bad_link' | 'unsupported_link' }`. Same host/path rules as the website's `checkoutTarget` (https, host `checkout.dodopayments.com`, path `/buy/<id>`, no port/credentials). Accepted query params: `quantity` (integer 1–10), `metadata_<key>` (`key` matches `/^[a-z0-9_]{1,40}$/`, value ≤ 500 chars, prefix stripped). Anything else → `unsupported_link`. Before writing, the builder lists every parameter today's links carry (app `src/config/urls.ts`, website `PricingSection.tsx`, `apiPlans`, `index.html`, `public/*.html`) and adds any found to this list **with a mapping to a session field and a test**, or leaves it unsupported (fallback).
  - `export function sessionBody(link, { checkoutRef: string, referral?: string, returnUrl: string }): object` →
    `{ product_cart: [{ product_id, quantity }], metadata: { ...link.metadata, checkout_ref, affonso_referral? }, feature_flags: { require_terms_acceptance: true }, force_3ds: true, return_url }`. `affonso_referral` only when the link lacks it and `referral` matches `/^[A-Za-z0-9_.~-]{1,128}$/`.
  - `export function createCheckoutSessions({ fetch, apiKey, baseUrl, returnUrl, store, country, enabled, timeoutMs = 2000, newRef = randomUUID, log = console })` → `{ create({ to, buyerIp, userAgent, referral }): Promise<{ status: number, body: object }> }`. Statuses: 503 `disabled` when `enabled()` false; 422 `bad_link`; 409 `unsupported_link`; 422 `bad_ip` (`plainIp` null); 502 `dodo_error` (non-2xx, timeout, no `checkout_url` on host `checkout.dodopayments.com` or `test.checkout.dodopayments.com`); 200 `{ checkout_url }`. The evidence row (`kind: 'checkout_start'`, with checkoutRef, product = `metadata.product`, installId, webVisitId, affonsoReferral) is written **only after** Dodo returned a session, and the 200 waits for that write (a failed write still returns 200: the buyer is never blocked).
  - Route `POST /v1/checkout/session`: 401 unless header `x-checkout-relay` equals `process.env.CHECKOUT_RELAY_SECRET` (constant-time compare, and 401 when the env is unset); rate limit 30/min keyed on `normalizeIPForLimit(body.buyer_ip)`; `bodyLimit: 4096`. Body `{ to, buyer_ip, user_agent, referral }`. `enabled = () => process.env.CHECKOUT_SESSIONS === 'on'`. `returnUrl` = env `CHECKOUT_RETURN_URL`; the builder sets its default to whatever a static-link purchase returns to today (check a Dodo test-mode static purchase or the product's settings) and records that value in the commit message.
  - Dodo errors: `tgAlert('⚠️ Checkout session failed (<status|timeout>); buyers fall back to payment links', 'checkout_session_fail')`. No email, IP or link in the text.

- [ ] **Step 1: Write failing tests** (fake fetch, fake store):
  - `parseBuyLink('https://checkout.dodopayments.com/buy/pdt_X?quantity=1&metadata_install_id=abc')` → `{ productId:'pdt_X', quantity:1, metadata:{ install_id:'abc' } }`.
  - `?discount_code=X` → `{ error:'unsupported_link' }`; `http://…`, other host, `/buy/a/b`, port, `user@host` → `bad_link`.
  - `sessionBody` deep-equals the shape above; referral added only when absent and well-formed; `metadata_affonso_referral` on the link wins.
  - `create` with Dodo 200 `{ checkout_url:'https://checkout.dodopayments.com/session/cks_1' }` → 200, request body has `force_3ds:true` and `feature_flags.require_terms_acceptance:true`, store got one `checkout_start` row whose `checkout_ref` equals the request's `metadata.checkout_ref`.
  - Dodo hangs → resolves 502 within `timeoutMs + 100` ms, store untouched. Dodo 500 → 502, store untouched. Dodo 200 with `checkout_url` on another host → 502.
  - `enabled: () => false` → 503, fetch never called.
  - store `record` resolving false → still 200.
- [ ] **Step 2: Run** `node --test tests/checkoutSession.test.mjs`. Expected: FAIL.
- [ ] **Step 3: Implement `lib/checkoutSession.js`; wire `createEvidenceStore`, `createCheckoutSessions` and the route in `server.js`.**
- [ ] **Step 4: Run** the test, then `node --check server.js` and `npm run verify:imports`. Expected: PASS / no output / exit 0.
- [ ] **Step 5: Commit** `feat(checkout): Dodo checkout sessions with terms, 3DS and a checkout_ref`.

### Task 4: Presence endpoint

**Files:**
- Create: `lib/evidencePresence.js`
- Modify: `server.js` (route next to `/v1/telemetry/desktop`)
- Test: `tests/evidencePresence.test.mjs`

**Interfaces:**
- Consumes: Task 2; `funnelIdentity.resolve(req.headers)` → `{ licenseId, proLicenceId, … }` (reads `x-natively-key`, `x-natively-licence`); `parseLicenceHeader`; `isInstallId`.
- Produces:
  - `export function createPresence({ store, identity, country, enabled, unknownPerIpPerDay = 20, now = Date.now })` → `{ handle({ headers, body, ip }): Promise<{ status: 204 | 422 }> }`.
  - Body `{ kind: 'licence_activated' | 'daily', install_id?: string }`. Licence hash from header `x-natively-licence`; API key resolved via `identity.resolve(headers)` (`licenseId` = api_keys.id). 422 only for a bad `kind`; everything else answers 204 (the app ignores the answer).
  - A row is written when there is a subject. A hash that `identity` did not resolve to a known licence (`proLicenceId` null) counts against `unknownPerIpPerDay` per IP (in memory, reset at UTC midnight); over the limit → 204, nothing written. `enabled = () => process.env.EVIDENCE_PRESENCE !== 'off'`.
  - Route `POST /v1/evidence/presence`: rate limit 10/min per IP, `bodyLimit: 1024`, user agent from `user-agent` header.

- [ ] **Step 1: Write failing tests:**
  - known licence hash + `daily` → one row, `subject: 'lic:<hash>'`, `install_id` set.
  - API key header only → `subject: 'key:<id>'`.
  - no licence, no key, install id only, `daily` → row with `subject: 'inst:<id>'`.
  - 21 unknown hashes from one IP in a day → 20 rows, then nothing; a 21st from another IP → written; next UTC day → written again.
  - `kind: 'x'` → 422; `enabled: () => false` → 204, store untouched.
  - store throwing → still 204.
- [ ] **Step 2: Run** `node --test tests/evidencePresence.test.mjs`. Expected: FAIL.
- [ ] **Step 3: Implement and wire the route.**
- [ ] **Step 4: Run** the test and `node --check server.js`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(evidence): presence check-ins on licence activation and daily`.

### Task 5: Purchase hook: link the payment, risky-order alert

**Files:**
- Create: `lib/riskyOrder.js`
- Modify: `server.js` (both webhook wrappers that call `checkoutLinks.afterPurchase`, ~lines 16537 and 17161; boot wiring)
- Test: `tests/riskyOrder.test.mjs`

**Interfaces:**
- Consumes: `isPurchaseEvent` from `lib/checkoutLinks.js`; Task 2 store `linkPayment`, `checkoutByRef`; `tgAlert`; Dodo `GET /payments/{id}` (only when the payload lacks `card_issuing_country` or `billing.country`).
- Produces:
  - `export const HIGH_VALUE_PRODUCTS = new Set(['pro_lifetime','pro_yearly','api_standard_yearly','api_pro_yearly','api_max_yearly','api_ultra_yearly','api_unlimited_yearly'])` (names from `CHECKOUT_PRODUCT_BY_DODO_ID`; product name resolved from the payment's product id via a copy of that map in `lib/riskyOrder.js`).
  - `export function riskyOrderReasons({ payment, product, evidence }): string[]`. Reasons: `card_country_mismatch` (card issuing country ≠ billing country, both present); `checkout_country_mismatch` (product in HIGH_VALUE_PRODUCTS and `evidence.country` ≠ billing country, both present); `no_session_lifetime` (product `pro_lifetime`, no `metadata.checkout_ref`, no `metadata.install_id`).
  - `export function riskyOrderMessage({ paymentId, product, amount, currency, reasons, cardCountry, billingCountry, checkoutCountry, threeDs }): string`. Contains payment id, product, amount, the countries, `three_ds_status`, and `https://app.dodopayments.com/transactions/payments/<id>`; never an email, name or IP.
  - `export function createPurchaseEvidenceHook({ store, fetch, apiKey, baseUrl, alert, log = console })` → `{ afterPurchase({ type, data }): Promise<void> }`. Only for `isPurchaseEvent(type, data)`. Links `metadata.checkout_ref` → payment id, reads the checkout row, computes reasons, alerts with dedup key `risky:<paymentId>`. Never throws, never awaited by the webhook (called with `void`, inside the same `try` as `checkoutLinks.afterPurchase`).

- [ ] **Step 1: Write failing tests:**
  - card `SG`, billing `SE` → `['card_country_mismatch']`.
  - `pro_yearly`, billing `SE`, evidence country `PL` → includes `checkout_country_mismatch`; same for `api_pro` (monthly) → not included.
  - `pro_lifetime` with no checkout_ref and no install_id → `no_session_lifetime`; with `install_id` → not.
  - all consistent → `[]`, `alert` never called.
  - message contains the Dodo link and not the customer email from the payload.
  - `subscription.renewed` → nothing (no link, no alert); `payment.succeeded` with `subscription_id` → nothing.
  - payload missing countries → one `GET /payments/<id>` with the bearer key; fetch failing → no alert, no throw.
- [ ] **Step 2: Run** `node --test tests/riskyOrder.test.mjs`. Expected: FAIL.
- [ ] **Step 3: Implement `lib/riskyOrder.js` and add the hook call beside both `checkoutLinks.afterPurchase` calls.**
- [ ] **Step 4: Run** this test, `tests/checkoutLinks.test.mjs`, and `node --check server.js`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(evidence): link purchases to their checkout and alert on risky orders`.

---

## Part B: Website

Work in a worktree off the website repo's `origin/main` (the repo behind `/Volumes/ExternalSSD/natively-website-*`): branch `feat/checkout-sessions`, folder `/Volumes/ExternalSSD/natively-website-checkout-sessions`.

### Task 6: `/checkout` asks for a session

**Files:**
- Modify: `functions/checkout.js`
- Test: `src/config/affiliateFunctions.test.ts` (extend the `/checkout` describe)

**Interfaces:**
- Consumes: Task 3 route contract: `POST https://api.natively.software/v1/checkout/session`, header `x-checkout-relay`, body `{ to, buyer_ip, user_agent, referral }`, answer 200 `{ checkout_url }`.
- Produces: `export async function onRequestGet({ request, env })` (now async). `env.CHECKOUT_RELAY_SECRET` and optional `env.CHECKOUT_SESSION_URL` (default the production URL). Buyer IP from `CF-Connecting-IP`. `AbortController` at 2500 ms. 302 to `checkout_url` only when it is `https:` on `checkout.dodopayments.com`; every other outcome → today's 302 (static link + referral). Secret unset → no fetch at all.

- [ ] **Step 1: Write failing tests** (`vi.stubGlobal('fetch', …)`):
  - secret set, API 200 with a session URL → 302 to it; fetch got the header, `buyer_ip` from `CF-Connecting-IP`, `referral` from the cookie.
  - API 503 / 409 / network error / never resolves (fake timers past 2500 ms) → 302 to the static link with `metadata_affonso_referral`.
  - API 200 with `checkout_url: 'https://evil.example/x'` → static link.
  - no secret → fetch not called, static link.
  - bad `to` → `/pricing`, fetch not called (unchanged behaviour).
- [ ] **Step 2: Run** `npx vitest run src/config/affiliateFunctions.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(checkout): ask natively-api for a checkout session, fall back to the link`.

### Task 7: Buy clicks go through `/checkout`

**Files:**
- Create: `src/lib/checkoutRoute.ts`
- Modify: `src/main.tsx` (call `installCheckoutRoute()` once, after `installCheckoutTagsHook` has run)
- Test: `src/lib/checkoutRoute.test.ts`

**Interfaces:**
- Produces:
  - `export function viaCheckout(href: string, origin: string): string`: a known Dodo buy link (`https://checkout.dodopayments.com/buy/<id>`) → `${origin}/checkout?to=${encodeURIComponent(href)}`; anything else unchanged.
  - `export function installCheckoutRoute(doc: Document = document): void`: adds capture-phase `click` and `auxclick` listeners on `doc` **after** index.html's inline tagging listener (registration order makes it run second, so the href already carries tags and referral) and rewrites the clicked `a[href*="checkout.dodopayments.com"]` to `viaCheckout(link.href, location.origin)`. Idempotent (a second call adds nothing). No-op while prerendering.
- Static pages without the bundle: the builder lists every live HTML file whose Buy link is a plain `checkout.dodopayments.com/buy/` href with no bundle script (at least `free-vs-pro.html`; check `blog/forks-and-alternatives.html`), and the deploy step (rollout) rewrites those hrefs in the live files to `/checkout?to=<encoded href>`.

- [ ] **Step 1: Write failing tests** (jsdom):
  - `viaCheckout('https://checkout.dodopayments.com/buy/pdt_0NbHo6EnXlNPqNcZ14OTi?metadata_product=pro_lifetime', 'https://heynatively.com')` → `https://heynatively.com/checkout?to=https%3A%2F%2Fcheckout.dodopayments.com%2Fbuy%2Fpdt_0NbHo6EnXlNPqNcZ14OTi%3Fmetadata_product%3Dpro_lifetime`.
  - `viaCheckout('https://heynatively.com/pricing', …)` unchanged; an already-rerouted `/checkout?to=` href unchanged.
  - a listener registered first that appends `metadata_surface=x` + `installCheckoutRoute()` → after a click the href is the `/checkout?to=` form and the decoded `to` contains `metadata_surface=x`.
  - calling `installCheckoutRoute()` twice → still one rewrite (no double wrapping).
- [ ] **Step 2: Run** `npx vitest run src/lib/checkoutRoute.test.ts`. Expected: FAIL.
- [ ] **Step 3: Implement and call it from `src/main.tsx`.**
- [ ] **Step 4: Run** the test and `npm run build` in the worktree (build output is for asset names only; it is **not** deployed as pages). Expected: PASS, build succeeds.
- [ ] **Step 5: Commit** `feat(checkout): Buy clicks go through /checkout`.

### Task 8: Privacy text (website + app)

**Files:**
- Modify: website privacy page source (find with `grep -rl "do not store your IP" src public`) on top of the 19 Dec proper-logging privacy text from branch `privacy/logging-2026-12-17` in `/Volumes/ExternalSSD/natively-website-privacy` (cherry-pick or merge that text first if it is not on main).
- Modify: app `PRIVACY.md` (lines ~31, 77, 120-140, 384).
- Test: none automated beyond the existing website build; a text check in Step 2.

**Interfaces:** none (copy only). Exact copy from the spec §5, plus §8:
- New section **"Purchase and licence security"**: "When you start a checkout, activate a licence, and once a day while a licence or Natively key is active, we store your network (IP) address, your browser or app version, and your country. We keep this for 180 days and use it only to prevent fraud and to answer payment disputes. It is not used for analytics or marketing, and it is not shared, except with our payment provider (Dodo Payments) when a payment is disputed. Checkout links from the app and these licence check-ins carry your install id even when Usage statistics is off."
- Checkout: "Dodo Payments records your acceptance of our terms, with your network address and browser, when you buy."
- Every "We do not store your IP address" sentence is scoped to usage events ("with usage events"); last-updated date set to the release day.

- [ ] **Step 1: Edit both texts.**
- [ ] **Step 2: Check:** `grep -n "do not store your IP" PRIVACY.md <website privacy source>` shows only sentences scoped to usage events; `grep -c "180 days"` ≥ 1 in each.
- [ ] **Step 3: Commit** in each repo: `docs(privacy): purchase and licence security, 180 days`.

---

## Part C: App (macOS and Windows, one code path)

Work in a worktree of the app from local `main` (`~/natively-wt-dispute-app`, branch `feat/dispute-proofing`), premium submodule on its `origin/main`.

### Task 9: Checkout links always through `/checkout`; presence client

**Files:**
- Modify: `electron/services/FunnelTelemetry.ts` (`tagOutgoingUrl`, ~line 870)
- Create: `electron/services/evidencePresenceCore.mjs`
- Modify: `electron/services/nativelyIdentity.ts` (new `licenceActivated` hook)
- Modify: `electron/services/nativelyIdentityWiring.ts` (wire presence, daily timer)
- Modify: `premium/electron/services/LicenseManager.ts` (call `licenceActivated(payload)` right after `storedLicenceChanged(payload)` in the activation path, ~line 762, **not** in `rewriteStoredLicense`)
- Test: `electron/services/__tests__/FunnelTelemetry2026_10_01.test.mjs` (update), `electron/services/__tests__/EvidencePresence2026_12_20.test.mjs` (new)

**Interfaces:**
- Consumes: Task 4 contract (`POST ${nativelyApiBase()}/v1/evidence/presence`, body `{ kind, install_id }`, headers from `nativelyIdentityHeaders()` plus `x-natively-key` for an API key); `getOrCreateInstallId()`; `CredentialsManager.getNativelyApiKey()`.
- Produces:
  - `tagOutgoingUrl(url, surface)`: tags with install id and surface and routes through `viaWebsiteCheckout` **whether or not** `isEnabled()`; `checkout_opened` stays gated (`openOutgoing` tracks only when enabled).
  - `export function createEvidencePresence({ endpoint, fetchImpl, headers, installId, apiKey, store, isEnabled, now = Date.now, timeoutMs = 10_000, log = () => {} })` → `{ licenceActivated(licence: { key?: string, provider?: string }): void, dailyTick(): void }`. `store` = `{ load(): { lastDay?: string } | null, save(read): Promise<boolean> }` (the `createJsonFile` from `telemetry/relayFiles.mjs`). `licenceActivated` posts `kind: 'licence_activated'` with `x-natively-licence` = `licenceHash(key)` for providers `dodo`/`gumroad`, or `x-natively-key` = key for `natively_api`. `dailyTick` posts `kind: 'daily'` at most once per UTC day (persisted `lastDay`), only when a licence header or API key exists. Fire-and-forget, one retry after 60 s on network error, never throws. `isEnabled` = packaged app or `NATIVELY_API_URL` set (same as the Gumroad identifier); **not** Usage statistics.
  - `nativelyIdentity.ts`: `export function licenceActivated(licence: StoredLicence): void` and `NativelyIdentitySource.licenceActivated`.
  - Wiring: `startNativelyIdentity` builds the presence client (store file `path.join(app.getPath('userData'), 'evidence-presence.json')`), calls `dailyTick()` 60 s after `identity.load`, then every hour (`setInterval(...).unref()`).

- [ ] **Step 1: Update the tagging tests**: in `FunnelTelemetry2026_10_01.test.mjs`, the statistics-off cases (around lines 107 and 131) now expect the `/checkout?to=` URL with `metadata_install_id` equal to the install id and `checkout: true`; `openOutgoing` with statistics off opens the routed URL and queues no `checkout_opened`.
- [ ] **Step 2: Write failing presence tests** (fake fetch, fake store, fake clock):
  - `licenceActivated({ key:' K ', provider:'dodo' })` → one POST, header `x-natively-licence` = sha256 of `'K'`, body `{ kind:'licence_activated', install_id }`, raw key nowhere in the request.
  - provider `natively_api` → `x-natively-key: <key>`, no licence header.
  - `dailyTick()` twice on 2026-12-20 → one POST; clock to 2026-12-21 00:00:01 UTC → second POST; a new client with the same store on 2026-12-21 → no POST.
  - no licence and no API key → `dailyTick()` posts nothing.
  - fetch rejects → one retry after 60 s, then silence; no throw.
  - `isEnabled: () => false` → nothing sent.
  - platform note in the file header: no platform branch; the same core runs on `darwin` and `win32`, which is why one suite covers both.
- [ ] **Step 3: Run** `npm run build:electron && ELECTRON_RUN_AS_NODE=1 npx electron --test electron/services/__tests__/EvidencePresence2026_12_20.test.mjs electron/services/__tests__/FunnelTelemetry2026_10_01.test.mjs electron/services/__tests__/NativelyIdentity2026_12_17.test.mjs`. Expected: FAIL on the new and updated cases.
- [ ] **Step 4: Implement** the core, hook, wiring, premium call and the `tagOutgoingUrl` change.
- [ ] **Step 5: Run** the same command plus `npm run typecheck` (or the repo's `tsc --noEmit` script). Expected: PASS, no type errors.
- [ ] **Step 6: Commit** premium first (`feat(licence): report licence activation for purchase evidence`), then the app with the submodule bump (`feat(evidence): checkout links always via /checkout; licence and daily check-ins`).

---

## Part D: Support

### Task 10: Timeline shows evidence; support rule

**Files:**
- Modify: `~/natively-support/tools/customer-timeline.mjs`
- Modify: `~/natively-support/tools/DIAGNOSE.md`
- Memory: new feedback memory + MEMORY.md line.

**Interfaces:**
- Consumes: `purchase_evidence` (service key from `natively-api/.env`), Dodo `GET /payments/{id}`.
- Produces: a "Purchase evidence" section per payment: checkout row (time, IP, country, UA), Dodo `terms_accepted_at`, `three_ds_status`, then activation and daily rows for the payment's licence hashes, API key and install ids, each with IP/country, and a one-line comparison "purchase IP seen again at activation: yes/no; countries: …". Read-only.

- [ ] **Step 1:** Add the section; run against a test-mode payment made during rollout. Expected: checkout row and `terms_accepted_at` printed.
- [ ] **Step 2:** `DIAGNOSE.md` rule: on a risky-order alert, or a request to move an order to an address that is not the buyer's, Evin decides on a full refund before any chargeback; never move an order to a third party's address; never name the checkout address in a reply.
- [ ] **Step 3:** Save the memory; commit `~/natively-support` if it is a repo.

---

## Rollout (each step needs Evin's yes)

1. Dodo dashboard: Business → policies has Terms of Service, Refund and Privacy URLs (`require_terms_acceptance` returns 422 without them).
2. Apply migration 043 in Supabase.
3. natively-api: deploy with `railway up` (`CHECKOUT_SESSIONS=off`, `CHECKOUT_RELAY_SECRET` set). Test against Dodo **test mode** (`DODO_API_BASE_URL=https://test.dodopayments.com` on a local run): a session opens with the terms checkbox, a test card triggers 3DS, the webhook links the row.
4. Privacy page + `PRIVACY.md` live (before step 5).
5. Website: Pages env `CHECKOUT_RELAY_SECRET`; code-only deploy (asset swap, live-HTML href patch for bundle-less pages); then `CHECKOUT_SESSIONS=on`. Check one real checkout page shows the terms checkbox; check the fallback by turning sessions `off` again for a minute.
6. App release (macOS + Windows builds; Evin builds Windows and publishes).
7. Support tool used on the first real purchase.

Validation report at the end uses the CLAUDE.md categories; the presence client and tagging change are **Requires physical Windows verification** unless run on Windows.
