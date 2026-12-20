# Dispute-proofing purchases: checkout sessions, IP evidence, risky-order alerts

Date: 2026-12-20. Owner: Evin. Approach chosen: **A, our API creates every checkout**.

## Why

On 20 Dec 2026 a fraud chargeback landed on a Pro Lifetime sale (Dodo dispute `dp_ko0f9WQ5BaL8k43WvigX`,
Amex 4540 "card-absent fraud", SEK 804.61, $30 fee kept even if won). The product was delivered and
used, but we could not show that the person who paid was the person who used it:

- no 3-D Secure on the payment (fixed 20 Dec: Dodo Live → Settings → Pricing → 3D Secure is ON for every card payment);
- no record that the buyer accepted our terms (`terms_accepted_at: null`);
- no IP address for the purchase (checkout goes straight to a static Dodo link; Dodo's payment object has no IP);
- no IP for the licence activation (the app activates Dodo licences directly with Dodo);
- nothing linking the website purchase to the device that used the licence, except timing.

Goal: from now on, every purchase carries the evidence a card network asks for in a fraud dispute, and
risky orders reach Evin before they become chargebacks.

## Goals

1. Every checkout (website and app) is a **Dodo checkout session created by natively-api**, with
   **terms acceptance required** (`feature_flags.require_terms_acceptance: true`) and **3-D Secure forced**
   (`force_3ds: true`, belt and braces with the dashboard switch).
2. natively-api records an **evidence row** for each checkout start: IP, user agent, country, product,
   our `checkout_ref`, and the attribution already passed today (install id, surface, web visit, affiliate referral).
3. The purchase webhook links the payment to that row (via `metadata.checkout_ref`), so purchase IP and
   later activation/usage IPs can be compared.
4. natively-api records an **evidence row** each time a Pro licence is activated, and at most once a day
   per install while the app runs with a licence or API key, **whether or not Usage statistics is on**.
5. A **Telegram alert** for risky paid orders, so a suspected stolen-card order can be refunded before a chargeback.
6. **Privacy policy** (app `PRIVACY.md` and the website privacy page) says what is stored, why, and for how long.
7. The support timeline tool shows "purchase IP / activation IP / usage IPs" for a customer, so a dispute
   package can be built in minutes.
8. A written **support rule** for suspected stolen-card orders.

## Non-goals

- No IP-based blocking or automatic refunds (alerts only; Evin decides).
- No change to prices, products, plans, PPP or adaptive currency.
- No Ethoca opt-in in this project (separate decision; revisit after 3-D Secure has run a few weeks).
- No change to how the app verifies licences with Dodo or Gumroad.

## Anti-goals (would make this a failure even if it works)

- **A checkout that fails or is slower for the buyer.** If natively-api is down, slow (>2.5 s) or errors,
  the buyer must land on today's static Dodo link with today's metadata, exactly as now.
- Losing attribution: install id, surface, product, web visit and `metadata_affonso_referral` must reach Dodo
  exactly as they do today (affiliate commissions and funnel reports depend on them).
- Storing IPs anywhere else (no IP in Axiom, PostHog, funnel_events, logs), or keeping them past 180 days.
- Sending the app's licence key in clear text to our server.
- Breaking either platform: the app change must behave identically on macOS and Windows.

## Constraints and facts

- Website checkout redirect: Cloudflare Pages Function `functions/checkout.js` in natively-website
  (`/checkout?to=<Dodo buy link>`). Validates the link (only `https://checkout.dodopayments.com/buy/<id>`),
  adds `metadata_affonso_referral` from the `affonso_referral` cookie, 302s to Dodo.
- The app opens checkout links through `heynatively.com/checkout?to=...` **only when Usage statistics is on**
  (`electron/services/FunnelTelemetry.ts` `tagOutgoingUrl`, adds `metadata_install_id`, `metadata_surface`,
  `metadata_product` via `src/lib/funnel/checkoutLinks.mjs`). With statistics off, and in apps older than
  v3.0.0, the static Dodo link opens directly. Changed by Evin's decision in §8.
- Website Buy buttons link **directly** to Dodo (`PricingSection.tsx`, `public/free-vs-pro.html`, a click
  handler in `index.html` adds the referral; `src/lib/pricingTelemetry.ts` adds `metadata_surface`,
  `metadata_product`, `metadata_web_visit`). These must be routed through `/checkout?to=...`.
- Static links carry `?quantity=1` and possibly other Dodo link parameters (e.g. a discount code). Every
  parameter a link can carry today must map to the session request, or the function falls back to the static link.
- Dodo checkout sessions: `POST /checkouts` (live: `https://live.dodopayments.com`), fields incl.
  `product_cart`, `metadata` (string/number/bool values), `feature_flags.require_terms_acceptance`,
  `force_3ds`, `return_url`. Terms acceptance needs a Terms of Service URL on the brand
  (Dodo Settings → Business, or `PUT /brands/{id}/policies`); the API returns 422 without it.
  Dodo stores the buyer's IP and browser with the acceptance for disputes (not returned by the API).
  Payments then carry `terms_accepted`, `terms_accepted_at`, `accepted_policies`, `three_ds_status`.
- natively-api already: holds `DODO_PAYMENTS_API_KEY`; uses Fastify `req.ip` with a hardened trustProxy
  (`getIP(req)`); has `countryLookup` (DB-IP, local); has `tgAlert`/`tgInfo`; handles `payment.succeeded`
  for Pro (around server.js:16435) and API products (around server.js:17687); Supabase with pg_cron sweeps
  (migration 041 pattern: service_role INSERT only, RLS on, SECURITY DEFINER sweep).
- natively-api: base all work on `origin/main` (f174f02); the local checkout (5537bfb) is behind and lacks
  migrations 041/042, `lib/licenceIdentity.js`, `lib/deviceAccounts.js`.
- Licence hash = SHA-256 of the trimmed key, identical in the app (`electron/services/nativelyIdentityCore.mjs`
  `licenceHash`) and the server (`lib/licenceIdentity.js`).
- Proper-logging work (migrations 041/042) already hashes licence keys into `licence_identities` and links
  devices in `device_accounts`; reuse the same one-way licence hash.
- natively-api tests can touch prod: only run new fake-only test files, never `tests/*.test.mjs` whole.
- Privacy policy today says IPs are **not** stored (only a country code) and the trial keeps a
  "rate-limited IP" anti-abuse signal.
- Website deploys are manual from the Mac (GitHub Actions manual-only); code-only deploys swap asset names
  in the live HTML. Cloudflare Functions deploy with the Pages project.

## Design

### 1. Checkout sessions (server + website)

**natively-api: `POST /v1/checkout/session`** (server-to-server only).
- Auth: header `x-checkout-relay: <CHECKOUT_RELAY_SECRET>` (new env on Railway and on the Cloudflare
  Pages project). Without it: 401. Rate limit per buyer IP.
- Body: `{ to, buyer_ip, user_agent, referral }`. `to` validated with the same rules as `checkoutTarget()`.
- Maps the link to a session: `product_cart: [{ product_id, quantity }]`; every `metadata_*` query
  parameter → `metadata` (same keys, unchanged); `metadata_affonso_referral` from `referral` when the link
  lacks it; adds `metadata.checkout_ref` (new UUID). Any link parameter it does not know → respond
  `409 unsupported_link` so the function falls back.
- Sets `feature_flags.require_terms_acceptance: true`, `force_3ds: true`, `return_url` = today's
  post-purchase destination (builder confirms what static links use).
- Writes one `purchase_evidence` row (kind `checkout_start`, see §3) **before** returning.
- Returns `{ checkout_url }`. Total budget 2.5 s; on Dodo error/timeout returns 502 and writes nothing
  except a Telegram dedup'd warning.
- Kill switch: env `CHECKOUT_SESSIONS=off` → always 503 (function falls back).

**Website `functions/checkout.js`:**
- After validating `to` and reading the referral, POST to the endpoint with the buyer IP from
  `CF-Connecting-IP`, the `User-Agent`, the referral and the secret; `AbortController` at 2.5 s.
- 200 with a `checkout.dodopayments.com` URL → 302 there. Anything else → today's behaviour (302 to the
  static link with the referral added).
- Secret missing in the Pages env → today's behaviour.

**Website buttons (my call, to fit the deploy rule below):** the Buy links stay as they are in the HTML. The
click handling that already tags them (`src/lib/pricingTelemetry.ts` and the `index.html` referral handler)
sends the click to `/checkout?to=<the tagged link>` instead of straight to Dodo. That lives in the JS bundle,
so it ships as an asset swap and covers all ~24 pre-rendered pricing pages and `pro.html` without re-rendering
them. Pages whose Buy link is plain HTML with no bundle (`public/free-vs-pro.html`, `blog/forks-and-alternatives.html`,
any other the builder finds) get their href rewritten in the **live** HTML by a script. If JS fails to load, the
plain link still goes to Dodo (today's behaviour).

**Website deploy (my call):** follow the existing rule: code-only deploy by swapping asset names in the live
HTML, never re-render and overlay pages (a full build lost noindex tags, descriptions and sitemap dates before).
The privacy page text is patched in the live HTML the same way, on top of the proper-logging privacy text
from `/Volumes/ExternalSSD/natively-website-privacy` (written 19 Dec, not yet live), so both go live together.

### 2. Licence activation and daily presence (app, premium, server)

**natively-api: `POST /v1/evidence/presence`**.
- **Identity (my call):** the row is keyed by what the user paid for, not by telemetry. Pro licence users send
  `licence_hash` (proof: the server checks the hash exists in `licence_identities` or matches a Dodo/Gumroad
  licence it has seen; unknown hashes are rate-limited per IP and dropped after N/day). API-key users are
  identified by the request's existing API-key auth (`api_key_id`). `install_id` is always sent (Evin, §8); `x-install-token` is sent when the install has one.
- Body: `{ kind: 'licence_activated' | 'daily', licence_hash?, install_id? }`.
- The raw licence key is never sent.
- Writes a `purchase_evidence` row with IP, user agent (the app's), country, install id, licence hash /
  key id. Dedup `daily` to one row per install per UTC day server-side.
- Always 204; the app ignores the answer and never retries more than once.

**App (both platforms, same code path).** The licence activation hook lives in premium `LicenseManager.ts`;
the install id and the statistics setting live in the main app's `FunnelTelemetry`. The builder wires the
sender in the main process (where the API base URL, install id and setting are) and has `LicenseManager` call
it through an injected callback, so premium stays free of telemetry code.
- After a successful Dodo or Gumroad activation → fire-and-forget `licence_activated`.
- Once per day (first app start of the UTC day, or 24 h of uptime) while a licence or API key is active
  → fire-and-forget `daily`. Not gated by Usage statistics (disclosed in the policy as fraud prevention).
- Platform detection injectable; tests for `darwin` and `win32` branches (no behavioural difference
  expected; the test proves it). Network failure, proxy, or our API down: silently skipped.

### 3. Storage: `purchase_evidence` (Supabase, new migration)

Columns: `id`, `kind` (`checkout_start | licence_activated | daily`), `created_at`, `ip` (inet),
`user_agent` (text, capped 300 chars), `country` (2 letters), `checkout_ref` (uuid, nullable),
`dodo_payment_id` (nullable, filled by the webhook), `product`, `install_id`, `web_visit_id`,
`affonso_referral`, `licence_hash`, `api_key_id`.
- RLS on; service_role INSERT/UPDATE only; no anon/authenticated access.
- pg_cron daily sweep deletes rows older than **180 days**.
- Indexes on `checkout_ref`, `dodo_payment_id`, `licence_hash`, `install_id`, `created_at`.
- **Webhook link:** in both `payment.succeeded` paths (and `subscription.active` for first subscription
  payments), when `metadata.checkout_ref` is present, set `dodo_payment_id` on that row.

### 4. Risky-order alert

In the same webhook paths, for first purchases (not renewals): fetch the payment if the payload lacks the
fields, and `tgAlert` (dedup by payment id) when any of:
- `card_issuing_country` ≠ `billing.country` (both present);
- the product is Pro Lifetime, Pro Yearly or a yearly API plan **and** the checkout IP country (from
  `purchase_evidence`) ≠ `billing.country`;
- the checkout came from a static link fallback (no `checkout_ref`) on Pro Lifetime **and** the payment carries
  no `metadata_install_id`.
Message: product, amount, payment id, countries, `three_ds_status`, link to the Dodo payment. No email
address in the Telegram text (payment id is enough to look it up).

### 5. Privacy policy

App `PRIVACY.md` and the website privacy page:
- Checkout links from the app and licence check-ins carry the install id even with Usage statistics off (§8).
- New row: "Purchase and licence security: the network address and browser/app version when you start a
  checkout, activate a licence, and once a day while a licence or Natively key is active; kept 180 days;
  used only to prevent fraud and to answer payment disputes; not used for analytics or marketing; not shared
  except with our payment provider in a dispute."
- Checkout: "Dodo Payments records your acceptance of our terms, with your network address and browser, when you buy."
- Update "We do not store your IP address" sentences so they are scoped to usage events (still true there).
- Last updated date.

### 6. Support tooling and rule

- `~/natively-support/tools/customer-timeline.mjs`: read `purchase_evidence` for the customer's payments,
  licence hashes and installs; print purchase IP/country vs activation and daily IPs/countries, and Dodo's
  `terms_accepted_at` and `three_ds_status`. Read-only.
- `DIAGNOSE.md` + memory rule: on a risky-order alert or an "move my order to another email" request from a
  different identity, offer/do a full refund before a chargeback (Evin decides), never move an order to a
  third party's address, never name the checkout address in a reply.

## 8. Evin's decision: app checkouts and check-ins carry the install details whatever the setting

Evin, 20 Dec: "we will track those details since those are essentials".
- App checkout links **always** go through `heynatively.com/checkout` with `metadata_install_id`,
  `metadata_surface` and `metadata_product`, whether Usage statistics is on or off. `tagOutgoingUrl` no longer
  returns the bare link when statistics is off; only the `checkout_opened` funnel event stays gated by the setting.
- Presence check-ins (`licence_activated`, `daily`) **always** send `install_id` alongside the licence hash or API key.
- Usage statistics still controls everything else it controls today (funnel events, usage telemetry).
- Privacy policy says so plainly: checkout links and licence check-ins carry the install id even with Usage
  statistics off, for fraud prevention and payment disputes.
- Apps older than v3.0.0 keep opening static links; nothing can change that. The risky-order rule
  "no `checkout_ref` on Pro Lifetime" therefore stays, and will mostly flag old-app buyers.
- Needs an app release; tests cover the statistics-off path on both `darwin` and `win32`.

## Rollout order (each step needs Evin's yes before going live)

1. Dodo: confirm the brand has a Terms of Service URL (and refund/privacy URLs) set.
2. Migration (`purchase_evidence` + sweep).
3. natively-api deploy with `CHECKOUT_SESSIONS=off`, then a live test session in Dodo test mode, then `on`.
4. Website: function + buttons deploy, `CHECKOUT_RELAY_SECRET` set in Pages; verify a real checkout page
   shows the terms checkbox; verify fallback by unsetting the secret on a preview.
5. Privacy page + PRIVACY.md live **before or with** step 3 going `on`.
6. App release (premium change) for licence activation and daily presence.
7. Support tool update.

## Approaches considered

- **A. natively-api creates every checkout (chosen).** One place, holds the Dodo key already, sees app
  traffic, falls back to static links. Biggest build.
- B. Cloudflare Function creates checkouts. Dodo key in two places, IPs in two stores, app path separate. Dropped.
- C. Dashboard switch + IP log only. No terms record, Dodo holds no buyer IP, purchases stay unlinked to devices. Too weak.

## Left to the builder

- Exact Dodo session field names/values beyond those listed (confirm against the live API docs and a
  test-mode call), `return_url`, and how adaptive currency / PPP behave on sessions vs links (must match).
- The full list of static-link query parameters in use today, and their session mapping.
- Code layout inside natively-api (new `lib/checkoutSession.js`, `lib/evidence.js` suggested) and the
  migration number.
- Exact dedup mechanics for `daily` and the rate limits.
- Test design, as long as: website function tests cover success, timeout, non-200, missing secret and
  bad links; server tests are fake-only; premium tests cover darwin and win32.
