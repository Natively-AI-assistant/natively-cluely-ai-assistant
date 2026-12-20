# Server Notices Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Evin can send a signed, server-targeted card (600 × 440, built from known blocks) that appears in the launcher of exactly the installs he chooses, with results he can query.

**Architecture:** Firebase/Braze pattern. natively-api stores signed campaigns and decides per request which ones a caller qualifies for (`GET /v1/notices`, ETag, server-set check interval). The app checks at most once per interval (launch, launcher shown or focused, identity change, or a changed `x-natively-notices` header on the paid usage call), verifies each Ed25519 signature against keys shipped in the app, holds campaigns until `starts_at`, and shows one through the existing onboarding card queue. All decision logic is pure `.mjs` in `src/lib/notices/` (app) and `lib/notices/` (API); Electron and Fastify files only wire it.

**Tech Stack:** Electron + React 18 + framer-motion (app), Node `node:crypto` Ed25519, Fastify 4 + Supabase (natively-api), `node --test`.

**Spec:** `docs/superpowers/specs/2026-12-20-server-notices-design.md`

## Global Constraints

- Card frame is fixed: 600 × 440, through `GenieModal`, centred, window dimmed, like `src/components/onboarding/PermissionsToaster.tsx` (`CARD_W = '600px'`, `minHeight: '440px'`).
- No HTML, CSS strings, scripts or `eval` from the server. The renderer draws only schema-1 block types; an unknown block type or a failed validation means the whole message is not shown and `render_failed` is reported.
- A message that does not verify against `NOTICE_PUBLIC_KEYS` is never stored or shown; `signature_failed` is reported.
- Default check interval `next_check_after_s = 86400`; the app clamps any server value to `3600 … 604800`.
- Global gap between server notices: `global_gap_hours`, server-set, default `24`.
- Per campaign defaults: `max_shows = 1`, `gap_hours = 24`. Limits and retirements are **per device**.
- A server notice skips the 72-hour promo budget and the day-one rule, keeps the single-slot rule and `CARD_SPACING_MS = 60_000`, never shows while `meetingActive`, and is separated from promo cards by 24 hours in both directions.
- Never brings the launcher forward. Shows only on trigger `launcher_shown`.
- With "Usage statistics" off (`SettingsManager.get('telemetryEnabled') === false`): messages still show; no events are sent and no install id or install token is sent.
- Development and agent launches (`!app.isPackaged`) never call the production `/v1/notices`; they call only `process.env.NATIVELY_NOTICES_URL` when set.
- Pictures: renderer never loads a remote URL. Main downloads from the one allowed origin, checks sha256 against the signed payload, and hands the renderer a `data:` URL.
- Cross-platform (CLAUDE.md): no `process.platform` branches in notice code; any platform input is a parameter. No Unix-only commands in scripts (Node APIs only; paths via `node:path` and `os.homedir()`).
- natively-api tests touch production: run only the new `tests/notices*.test.mjs` files, never `npm test` or the whole `tests/` folder. No deploy, migration apply or push without Evin's go-ahead.
- Land as plain commits on `main` (no merge commit, no PR) unless Evin asks otherwise. Commit messages end with the two attribution lines from the session.
- Copy: few dashes; no emoji; no Sparkles icons; no focus rings.

## Repos and where to work

- **App:** create a worktree from local `main` (it holds the spec commit `95723b4b8`): `git worktree add ~/natively-wt-notices -b feat/server-notices main`. Seed `disableOllamaBootstrap` before any app launch in it (memory: fresh worktree profile starts ollama).
- **natively-api:** the local checkout is 44 commits behind `origin/main` and has unrelated dirty files. Create a worktree from `origin/main`: `cd natively-api && git fetch origin && git worktree add ~/natively-api-wt-notices -b feat/server-notices origin/main`. All server tasks run there. `lib/funnelIdentity.js` on `origin/main` already returns `{ trialId, licenseId, proLicenceId, verified }`; the next free migration number on `origin/main` is `043`.

## Review Focus

1. **A clock set wrong on the user's machine.** Expected: a notice still never shows before `starts_at` or after `ends_at` by the device clock, and a clock set backwards only delays checks and gaps, never makes `nextCheckAt` infinitely far (clamp applies from now). Test in Task 9.
2. **The server answers with garbage** (non-JSON, 500, timeout, an envelope array containing one bad item). Expected: held campaigns are kept (no wipe on error), `nextCheckAt` moves to now + 1 hour, one bad envelope is dropped alone. Test in Task 9.
3. **The user upgrades their plan while a sale notice is held.** Expected: the identity change forces a check; the answer no longer lists the sale; the app drops it before it can show. Test in Task 9 (drop-on-absence) and Task 11 (credentials trigger wiring).
4. **Two launchers in a row / a focus storm.** Expected: launcher focus firing many times a minute makes at most one network request per interval (and at most one forced check per 10 minutes from the header path). Test in Task 9.
5. **A notice with a picture that fails to download or whose bytes do not match.** Expected: that campaign is not shown (never a card with a broken picture), the others are unaffected, retried at the next check. Test in Task 9.

---

### Task 1: Message schema and validation (app, pure)

**Files:**
- Create: `src/lib/notices/noticeSchema.mjs`, `src/lib/notices/noticeSchema.d.mts`
- Test: `src/lib/notices/__tests__/noticeSchema.test.mjs`

**Interfaces:**
- Produces:
  - `RENDERER_SCHEMA_VERSION: 1`
  - `SETTINGS_TAB_IDS: readonly string[]` (copy of `SETTINGS_NAV_ORDER` in `src/components/SettingsOverlay.tsx:460`)
  - `DEFAULT_STYLE: { light: Palette, dark: Palette, align: 'left', spacing: 'normal' }` where `Palette = { background, text, muted, accent }`; light `#F7F8FC / #0B1020 / rgba(11,16,32,0.68) / #6B5BD6`, dark `#1C1C1E / #F2F2F4 / rgba(255,255,255,0.66) / #A99BFF`
  - `validatePayload(payload: unknown, opts?: { maxSchema?: number }): { ok: true, payload: NoticePayload } | { ok: false, error: string }`
  - Types in `.d.mts`: `NoticePayload`, `NoticeMessage`, `NoticeBlock` (union), `NoticeButton`, `NoticeAction`, `NoticeImageRef`, `NoticeStyle`

Payload shape (all of it is signed; see Task 2):

```text
campaign_id   /^[a-z0-9-]{8,64}$/
schema_version integer >= 1   (> maxSchema → error 'schema_too_new')
issued_at, starts_at, ends_at   ISO 8601; ends_at > starts_at; ends_at - starts_at <= 90 days
trigger       'launcher_shown'
priority      int 0..100, default 50 (higher shows first)
max_shows     int 1..10, default 1
gap_hours     int 1..720, default 24
test_install_ids  optional string[] (1..10 entries)
images        [{ id /^[a-z0-9_]{1,24}$/, url https, sha256 64 hex }] (0..4)
message:
  style       { light?: Palette, dark?: Palette, align?: 'left'|'center', spacing?: 'compact'|'normal'|'roomy' }
  side_panel  optional { kind: 'image', image_id } | { kind: 'color', color }
  blocks      1..12 of:
    { type:'eyebrow', text<=40 }
    { type:'heading', text<=80, size?:'md'|'lg'|'xl' }
    { type:'text', text<=400 }            plain text, '\n' allowed, no markup
    { type:'list', items: 1..6 strings<=80 }
    { type:'price', amount<=12, was?<=12, period?<=16 }
    { type:'countdown', to?: ISO (default ends_at), label?<=24 }
    { type:'divider' }
    { type:'spacer', size:'sm'|'md'|'lg' }
    { type:'image', image_id, alt<=120, height?:'sm'|'md'|'lg' }
    { type:'buttons', items: 1..3 of { id /^[a-z0-9_]{1,24}$/, label<=28,
        style:'primary'|'secondary'|'plain', retires?: boolean,
        action: { type:'open_url', url: https<=500 }
              | { type:'open_app', target: 'plans' | 'update' | `settings:${SETTINGS_TAB_IDS}` } } }
Colours: /^#([0-9a-f]{6}|[0-9a-f]{8})$/i or /^rgba\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*(0|1|0?\.\d+)\s*\)$/
```

Rules: unknown block `type` → `{ ok:false, error:'unknown_block:<type>' }`. An invalid **style** value is replaced by the `DEFAULT_STYLE` value (not an error). Any other invalid field is an error naming the path. At least one `heading` or `text` block. Every `image_id` (blocks and side panel) must exist in `images`. Button ids unique.

- [ ] **Step 1: Write the failing tests**

```js
// src/lib/notices/__tests__/noticeSchema.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { validatePayload, RENDERER_SCHEMA_VERSION, SETTINGS_TAB_IDS, DEFAULT_STYLE } from '../noticeSchema.mjs';
import { samplePayload } from './fixtures/samplePayload.mjs'; // a valid sale notice: eyebrow, heading, price, list, countdown, buttons, side_panel image

test('a valid payload passes and gets defaults', () => {
  const r = validatePayload(samplePayload());
  assert.equal(r.ok, true);
  assert.equal(r.payload.max_shows, 1);
  assert.equal(r.payload.gap_hours, 24);
  assert.equal(r.payload.priority, 50);
});
test('unknown block type rejects the whole message', () => {
  const p = samplePayload(); p.message.blocks.push({ type: 'video', src: 'x' });
  assert.deepEqual(validatePayload(p), { ok: false, error: 'unknown_block:video' });
});
test('schema newer than the renderer is refused', () => {
  const p = samplePayload(); p.schema_version = RENDERER_SCHEMA_VERSION + 1;
  assert.equal(validatePayload(p).error, 'schema_too_new');
});
test('a bad colour falls back to the default, not an error', () => {
  const p = samplePayload(); p.message.style = { light: { accent: 'url(javascript:x)' } };
  const r = validatePayload(p);
  assert.equal(r.ok, true);
  assert.equal(r.payload.message.style.light.accent, DEFAULT_STYLE.light.accent);
});
test('http links and unknown app targets are refused', () => {
  const a = samplePayload(); a.message.blocks.at(-1).items[0].action = { type: 'open_url', url: 'http://x.test' };
  assert.equal(validatePayload(a).ok, false);
  const b = samplePayload(); b.message.blocks.at(-1).items[0].action = { type: 'open_app', target: 'settings:nope' };
  assert.equal(validatePayload(b).ok, false);
});
test('image ids must be declared', () => {
  const p = samplePayload(); p.message.side_panel = { kind: 'image', image_id: 'missing' };
  assert.equal(validatePayload(p).ok, false);
});
test('ends_at must be after starts_at and within 90 days', () => {
  const p = samplePayload(); p.ends_at = p.starts_at;
  assert.equal(validatePayload(p).ok, false);
});
test('SETTINGS_TAB_IDS matches SETTINGS_NAV_ORDER in SettingsOverlay.tsx', () => {
  const src = readFileSync(new URL('../../../components/SettingsOverlay.tsx', import.meta.url), 'utf8');
  const block = src.slice(src.indexOf('const SETTINGS_NAV_ORDER'), src.indexOf(']', src.indexOf('const SETTINGS_NAV_ORDER')));
  const ids = [...block.matchAll(/'([a-z-]+)'/g)].map((m) => m[1]);
  assert.deepEqual([...SETTINGS_TAB_IDS], ids);
});
```

Also create `src/lib/notices/__tests__/fixtures/samplePayload.mjs` exporting `samplePayload()` (returns a fresh object each call; `starts_at` = 2027-01-01T00:00:00Z, `ends_at` = 2027-01-03T00:00:00Z, one image `{ id:'hero', url:'https://example.supabase.co/storage/v1/object/public/notice-images/<64 hex>.png', sha256:'<same 64 hex>' }`).

- [ ] **Step 2: Run and see it fail**

Run: `node --experimental-strip-types --test src/lib/notices/__tests__/noticeSchema.test.mjs`
Expected: FAIL, cannot find module `../noticeSchema.mjs`.

- [ ] **Step 3: Implement `validatePayload` and the constants in `noticeSchema.mjs`, types in `noticeSchema.d.mts`**

Return a new normalized object (defaults filled, style merged with `DEFAULT_STYLE`); never mutate the input.

- [ ] **Step 4: Run and see it pass**

Same command. Expected: all pass.

- [ ] **Step 5: Commit**

```bash
git add src/lib/notices
git commit -m "feat(notices): message schema 1 and validation"
```

---

### Task 2: Signed envelope, shipped keys, revocation (app, pure + node crypto)

**Files:**
- Create: `src/lib/notices/noticeEnvelope.mjs` + `.d.mts`, `src/lib/notices/noticeKeys.mjs` + `.d.mts`, `src/lib/notices/ed25519Node.mjs` + `.d.mts`
- Create: `src/lib/notices/__tests__/fixtures/envelope-v1.json` (signed with the test key below; also copied to the API in Task 6)
- Test: `src/lib/notices/__tests__/noticeEnvelope.test.mjs`

**Interfaces:**
- Consumes: `validatePayload` (Task 1)
- Produces:
  - Envelope type: `{ v: 1, key_id: string, payload: string /* JSON text, signed as UTF-8 bytes */, sig: string /* base64url */ }`
  - `NOTICE_PUBLIC_KEYS: readonly { id: string, rank: number, x: string /* base64url raw 32-byte Ed25519 public key (JWK x) */ }[]` in `noticeKeys.mjs` (placeholder entries until Task 3's keygen output is pasted in; ranks 1 = current, 2 = next)
  - `NOTICE_IMAGE_BASE: string` in `noticeKeys.mjs` (`<SUPABASE_URL>/storage/v1/object/public/notice-images/`; take `SUPABASE_URL` from natively-api `.env`)
  - `openEnvelope(envelope: unknown, ctx: { keys: KeyEntry[], revokedKeyIds: string[], verify: VerifyFn, maxSchema: number }): { ok: true, payload: NoticePayload, keyId: string, revokes: string[] } | { ok: false, error: 'shape' | 'unknown_key' | 'revoked_key' | 'bad_signature' | 'bad_json' | string }`
    - `revokes` = ids of every key in `ctx.keys` with a lower `rank` than the signing key (the caller stores them).
    - after signature: `JSON.parse(payload)` then `validatePayload(…, { maxSchema })`; every image `url` must start with `NOTICE_IMAGE_BASE` (error `'image_origin'`).
  - `VerifyFn = (publicKeyX: string, data: string, sigB64url: string) => boolean`
  - `ed25519Node.mjs`: `verifyEd25519: VerifyFn` and `signEd25519(privateKeyPem: string, data: string): string` using `crypto.createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x }, format: 'jwk' })` and `crypto.verify(null, Buffer.from(data, 'utf8'), key, Buffer.from(sig, 'base64url'))`. Never imported by renderer code.

- [ ] **Step 1: Write the failing tests**

Generate a throwaway test keypair inside the test with `crypto.generateKeyPairSync('ed25519')`; export its JWK `x`.

```js
test('a correctly signed envelope opens', ...)                 // ok:true, payload.campaign_id matches
test('one changed byte in payload fails as bad_signature', ...) // flip a char in payload
test('a key not in the list is unknown_key', ...)
test('a revoked key id is revoked_key', ...)
test('signing with rank 2 revokes rank 1', ...)                 // r.revokes deepEqual ['k1']
test('an image outside NOTICE_IMAGE_BASE is image_origin', ...)
test('a payload that fails schema reports the schema error', ...)
test('the shipped fixture envelope opens with the fixture test key', ...) // reads fixtures/envelope-v1.json + fixtures/test-key.json
```

Store the fixture's public key in `fixtures/test-key.json` (`{ id: 'test1', rank: 1, x: '…' }`); never a production key.

- [ ] **Step 2: Run and see it fail**

Run: `node --experimental-strip-types --test src/lib/notices/__tests__/noticeEnvelope.test.mjs`
Expected: FAIL, module not found.

- [ ] **Step 3: Implement `openEnvelope`, `ed25519Node.mjs`, placeholder `noticeKeys.mjs`**

- [ ] **Step 4: Run and see it pass**

Same command, plus Task 1's file. Expected: all pass.

- [ ] **Step 5: Commit**

```bash
git add src/lib/notices
git commit -m "feat(notices): signed envelope with key ranks and revocation"
```

---

### Task 3: Key generation and signing scripts (app repo, Evin's Mac)

**Files:**
- Create: `scripts/notices/keygen.mjs`, `scripts/notices/sign.mjs`, `scripts/notices/README.md`
- Test: `scripts/__tests__/noticesSign.test.mjs`

**Interfaces:**
- Consumes: `validatePayload` (Task 1), `signEd25519`, `openEnvelope` (Task 2)
- Produces:
  - `keygen.mjs --rank <n>`: writes `<os.homedir()>/.natively-notices/key-<id>.pem` (PKCS#8 PEM, file mode `0o600`, refuses to overwrite), prints `{ id, rank, x }` to paste into `NOTICE_PUBLIC_KEYS` and into the API's `NOTICE_PUBLIC_KEYS` env. `id` = first 16 hex chars of sha256(raw public key).
  - `sign.mjs <payload.json> --key <id> [--images <dir>] [--out <envelope.json>]`: fills each `images[].sha256` from the file `<dir>/<image id>.*` when the field is `"auto"`, validates with `validatePayload`, signs, re-opens with `openEnvelope` as a self-check, writes the envelope.
  - Exported for tests: `buildEnvelope({ payload, privateKeyPem, keyId }): Envelope` from `sign.mjs`.
- README: how to make the two keys (rank 1 current, rank 2 next, kept as offline backup), where they live, what to do if one leaks (sign anything with rank 2; it revokes rank 1 in every app that receives it; ship a release with a new rank 3).

- [ ] **Step 1: Write the failing test** `buildEnvelope round-trips through openEnvelope` and `buildEnvelope refuses an invalid payload` (throws with the schema error).
- [ ] **Step 2: Run** `node --test scripts/__tests__/noticesSign.test.mjs`. Expected: FAIL, module not found.
- [ ] **Step 3: Implement** both scripts (Node APIs only; no shell commands; `path.join(os.homedir(), '.natively-notices')`).
- [ ] **Step 4: Run** the same command. Expected: PASS.
- [ ] **Step 5: Commit** `feat(notices): keygen and signing scripts`.

Evin runs `node scripts/notices/keygen.mjs --rank 1` and `--rank 2` himself later (Task 15); the plan never generates production keys.

---

### Task 4: Migration and audience matcher (natively-api worktree)

**Files:**
- Create: `migrations/043_server_notices.sql` (renumbered to `044_server_notices.sql` at the final review: main already holds `043_purchase_evidence.sql`)
- Create: `lib/notices/audience.js`
- Test: `tests/noticesAudience.test.mjs`

**Interfaces:**
- Produces:
  - Tables:
    - `notice_campaigns (id text primary key /* = payload.campaign_id */, status text not null check (status in ('draft','test','live','stopped')), envelope jsonb not null, audience jsonb not null default '{}', schema_version int not null, starts_at timestamptz not null, ends_at timestamptz not null, created_at timestamptz default now(), updated_at timestamptz default now())`, index on `(status, ends_at)`.
    - `notice_events (id bigserial primary key, campaign_id text not null, event text not null check (event in ('received','shown','clicked','closed','retired','render_failed','signature_failed')), button_id text, api_key_id uuid, pro_licence_id uuid, trial_id uuid, install_id uuid, kinds text[] not null default '{}', platform text, app_version text, occurred_at timestamptz not null, received_at timestamptz not null default now())`, indexes on `(campaign_id, event)` and `(campaign_id, received_at)`.
    - `notice_settings (id int primary key default 1 check (id = 1), next_check_after_s int not null default 86400, global_gap_hours int not null default 24, updated_at timestamptz default now())` with the one row inserted.
    - RLS on, no policies (service role only), as other server tables.
  - `validateAudience(a: unknown): { ok: true, audience: Audience } | { ok: false, error: string }`
  - `matchesAudience(audience: Audience, caller: CallerProfile): boolean`
  - `Audience` (all optional):
    ```text
    kinds            ('pro_licence'|'api_plan'|'trial_running'|'trial_ended'|'free')[]
    pro_licence_types ('lifetime'|'yearly')[]
    plans            string[]     canonical plan names (lib/plans.js canonicalPlanName)
    billing_periods  ('monthly'|'yearly'|'pack')[]
    key_status       ('active'|'cancelled'|'expired')[]
    own_keys         boolean
    platforms        ('darwin'|'win32')[]
    app_version      { min?: 'x.y.z', max?: 'x.y.z' }   inclusive
    countries        ISO-3166 alpha-2 uppercase[]
    builds           ('release'|'dev')[]   absent → ['release']
    include          { key_ids?: uuid[], install_ids?: uuid[] }   non-empty → caller must be listed
    exclude          { key_ids?: uuid[], install_ids?: uuid[] }
    ```
  - `CallerProfile` (built in Task 5): `{ kinds: string[], proLicenceType: 'lifetime'|'yearly'|null, plan: string|null, billingPeriod: string|null, keyStatus: 'active'|'cancelled'|'expired'|null, ownKeys: boolean, platform: string|null, appVersion: string|null, country: string|null, build: 'release'|'dev', apiKeyId: string|null, proLicenceId: string|null, trialId: string|null, installId: string|null }`
  - Semantics: AND across fields, OR within a field; `kinds` matches if any caller kind is listed; `plans`/`billing_periods`/`key_status` only match callers with a key; `app_version` compares numerically by segment; a caller with an unknown value for a listed field does not match.

- [ ] **Step 1: Write the failing tests** (one per rule): empty audience matches a free release caller and does not match a dev caller; `kinds:['pro_licence']` matches a caller with kinds `['pro_licence','api_plan']`; `plans:['pro']` does not match a free caller; `app_version {max:'3.3.2'}` matches `3.3.2`, not `3.10.0`; `include.install_ids` excludes everyone else; `exclude.key_ids` wins over every other match; `validateAudience` rejects unknown keys and a bad uuid.
- [ ] **Step 2: Run** `node --test tests/noticesAudience.test.mjs`. Expected: FAIL.
- [ ] **Step 3: Implement** `lib/notices/audience.js` and write the migration (not applied).
- [ ] **Step 4: Run** the same command. Expected: PASS.
- [ ] **Step 5: Commit** `feat(notices): tables and audience matching`.

---

### Task 5: Caller profile (natively-api)

**Files:**
- Create: `lib/notices/callerProfile.js`
- Test: `tests/noticesCallerProfile.test.mjs`

**Interfaces:**
- Consumes: `funnelIdentity.resolve(headers)` (`lib/funnelIdentity.js`), `funnelInstall.verifyToken(token, installId)` (`lib/funnelInstall.js`), `canonicalPlanName`, `isPackPlan` (`lib/plans.js`), a country lookup `(ip) => string|null` (`lib/geoCountry.js` `createCountryLookup`), `productName(id)` (server.js `funnelProductName`)
- Produces: `createCallerProfiler({ supabase, identity, verifyInstallToken, country, productName, now = Date.now, cacheMs = 600_000 }) → { profile(req): Promise<CallerProfile> }`

Rules:
- Request headers read: `x-natively-key`, `x-trial-token`, `x-natively-licence` (via `identity.resolve`), `x-install-id` + `x-install-token` (install id kept only when `verifyInstallToken` is ok), `x-natively-platform` (`darwin`|`win32` else null), `x-natively-app-version` (`/^\d+\.\d+\.\d+/` else null), `x-natively-build` (`release`|`dev`, else `release`), `x-natively-own-keys` (`'1'` → true). Country from `req.ip`.
- `apiKeyId` → one select on `api_keys` (`plan, billing_period, active, subscription_status, sub_period_end`): `plan = canonicalPlanName(plan)`, `billingPeriod = billing_period` (`'pack'` when `isPackPlan(plan)`), `keyStatus` = `'expired'` when `!active` or `sub_period_end < now`, else `'cancelled'` when `subscription_status === 'cancelled'`, else `'active'`. Adds kind `api_plan`.
- `proLicenceId` → one select on `licence_identities.product_id`; `productName(product_id)` `'pro_lifetime'` → `lifetime`, `'pro_yearly'` → `yearly`; adds kind `pro_licence`.
- `trialId` → one select on `free_trials.expires_at`; kind `trial_running` if `expires_at > now` else `trial_ended`.
- No kind found → kinds `['free']`.
- DB answers cached per id for `cacheMs` (bounded map, 50 000 entries). A failed lookup leaves that part null; `profile()` never throws.

- [ ] **Step 1: Write the failing tests** with a fake `supabase` (`from(table).select().eq().maybeSingle()` chain returning canned rows) and a fake identity: free caller; key on pack plan → billingPeriod `pack`; cancelled-but-active subscription → `cancelled`; past `sub_period_end` → `expired`; licence with `pro_yearly` → kinds include `pro_licence`, `proLicenceType: 'yearly'`; expired trial → `trial_ended`; bad install token → `installId: null`; second call within cacheMs does not query again; supabase throwing → profile still returns kinds `['free']`.
- [ ] **Step 2: Run** `node --test tests/noticesCallerProfile.test.mjs`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(notices): caller profile from existing credentials`.

---

### Task 6: Envelope check, campaign cache, eligibility and ETag (natively-api)

**Files:**
- Create: `lib/notices/envelope.js`, `lib/notices/campaigns.js`
- Create: `tests/fixtures/notices/envelope-v1.json`, `tests/fixtures/notices/test-key.json` (byte-identical copies of the app fixtures from Task 2)
- Test: `tests/noticesCampaigns.test.mjs`

**Interfaces:**
- Consumes: `matchesAudience` (Task 4), `CallerProfile` (Task 5)
- Produces:
  - `parsePublicKeys(envValue: string|undefined): KeyEntry[]` (from env `NOTICE_PUBLIC_KEYS`, JSON array `[{id,rank,x}]`; invalid → `[]` and a startup warning)
  - `checkEnvelope(envelope, keys): { ok: true, campaignId, schemaVersion, startsAt: Date, endsAt: Date, testInstallIds: string[] } | { ok:false, error }` (signature via `node:crypto`, same rules as the app's `openEnvelope` minus the block schema: the API trusts the signer for content)
  - `createCampaignCache({ supabase, ttlMs = 30_000, now = Date.now }) → { list(): Promise<Campaign[]>, settings(): Promise<{ nextCheckAfterS, globalGapHours }>, version(): Promise<string>, invalidate(): void }` where `Campaign = { id, status, envelope, audience, schemaVersion, startsAt, endsAt, updatedAt }`, loading only `status in ('test','live') and ends_at > now()`. `version()` = first 16 hex of sha256 over sorted `id:updatedAt` plus the settings row.
  - `eligibleFor(campaigns: Campaign[], caller: CallerProfile, { now, schemaVersion }): Campaign[]` — `endsAt > now`; `schemaVersion <= caller schema`; `status 'live'` → `matchesAudience`; `status 'test'` → only when `caller.installId` is in the envelope's `testInstallIds`. Campaigns before `starts_at` ARE included (sent ahead).
  - `etagFor(eligible: Campaign[], settings): string` → `W/"<16 hex>"` over sorted `id:updatedAt` and the settings.

- [ ] **Step 1: Write the failing tests**: the fixture envelope checks ok with the fixture key; a tampered payload fails; `eligibleFor` includes a future-start live campaign, excludes an ended one, excludes schema 2 for a schema-1 caller, includes a test campaign only for the listed install; `etagFor` is stable across order and changes when one `updatedAt` changes; `version()` changes after `invalidate()` + a changed row (fake supabase).
- [ ] **Step 2: Run** `node --test tests/noticesCampaigns.test.mjs`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(notices): signed campaign checks, cache and eligibility`.

---

### Task 7: Public routes and the version header (natively-api)

**Files:**
- Create: `lib/notices/routes.js`
- Modify: `server.js` (wire once, near the funnel identity wiring around the `createFunnelIdentity` call; extend the existing `onSend` hook at the `x-natively-region` header)
- Test: `tests/noticesRoutes.test.mjs` (builds a bare Fastify instance with fakes; no Supabase, no network)

**Interfaces:**
- Consumes: Tasks 4 to 6
- Produces: `registerNoticePublicRoutes(app, { profiler, cache, now = Date.now })` and `noticeVersionHeader(cache): (req) => Promise<string|null>`

Behaviour:
- `GET /v1/notices`: `caller = await profiler.profile(req)`; schema from `x-natively-notice-schema` (int, default 1); `eligible = eligibleFor(...)`; `etag = etagFor(eligible, settings)`. If `If-None-Match === etag` → `304` with headers `ETag`, `x-next-check-after: <s>`, `x-global-gap-hours: <h>`, no body. Else `200` `{ v: 1, campaigns: eligible.map(c => c.envelope), next_check_after_s, global_gap_hours }` with `ETag` and `Cache-Control: private, no-cache`. Route rate limit `{ max: 30, timeWindow: '1 hour' }` (per IP, the existing `@fastify/rate-limit` registration).
- `POST /v1/notices/events`: body `{ events: [{ campaign_id, event, button_id?, occurred_at }] }`, 1..50 events, unknown event names dropped; identity from `profiler.profile(req)`; rows inserted into `notice_events` with the caller's ids, kinds, platform, app version. Requires a resolved identity or a verified install token, else `202` and nothing stored. Rate limit `{ max: 60, timeWindow: '1 hour' }`. Always `202` on accepted shape.
- `onSend`: when the request carried `x-natively-key` and the status is `< 400`, set `x-natively-notices: <await cache.version()>`. A cache failure sets nothing.

- [ ] **Step 1: Write the failing tests** with `fastify.inject`: 200 then 304 with the returned ETag; 304 carries `x-next-check-after: 86400`; a profile for another audience gets an empty list; events route stores only known events and caps at 50; header present on a keyed request, absent without a key.
- [ ] **Step 2: Run** `node --test tests/noticesRoutes.test.mjs`. Expected: FAIL.
- [ ] **Step 3: Implement** `routes.js`, wire in `server.js`: `const noticeCache = createCampaignCache({ supabase })`, `const noticeProfiler = createCallerProfiler({ supabase, identity: funnelIdentity, verifyInstallToken: (t, i) => funnelInstall.verifyToken(t, i), country: <existing country lookup instance>, productName: funnelProductName })`, `registerNoticePublicRoutes(app, { profiler: noticeProfiler, cache: noticeCache })`.
- [ ] **Step 4: Run** the new test plus `node --check server.js`. Expected: PASS, no syntax error.
- [ ] **Step 5: Commit** `feat(notices): GET /v1/notices, events intake, version header`.

---

### Task 8: Admin routes, pictures, stats (natively-api)

**Files:**
- Modify: `lib/notices/routes.js` (add `registerNoticeAdminRoutes`)
- Modify: `server.js` (one call)
- Test: `tests/noticesAdmin.test.mjs`

**Interfaces:**
- Consumes: `checkAdminSecret(req)` (server.js:7599), `checkEnvelope`, `parsePublicKeys`, `validateAudience`, cache `invalidate()`
- Produces (all `x-admin-secret`, `401` otherwise; every write calls `cache.invalidate()` and, when the cluster bus is available, publishes `notices:invalidate` so other processes invalidate too; if not, the 30 s TTL bounds staleness):
  - `POST /admin/notices` `{ envelope, audience, status?: 'draft'|'test' }` → envelope must pass `checkEnvelope`; id = payload `campaign_id`; `409` if it exists.
  - `PUT /admin/notices/:id` `{ envelope?, audience? }` → replaces; envelope's `campaign_id` must equal `:id`.
  - `POST /admin/notices/:id/status` `{ status: 'draft'|'test'|'live'|'stopped' }`.
  - `GET /admin/notices` → list without envelopes' payload text (id, status, dates, audience, counts of `shown`).
  - `GET /admin/notices/:id/audience-count` → `{ api_keys: n, pro_licences: n, note: 'free installs are not countable' }` (count rows in `api_keys` / `licence_identities` that satisfy the key-based audience fields; installs are not counted).
  - `GET /admin/notices/:id/stats` → `{ by_event: {event: n}, by_button: {id: n}, by_kind: {kind: {event: n}}, by_day: [{day, event, n}] }`, from `notice_events`.
  - `PUT /admin/notices/settings` `{ next_check_after_s?: 3600..604800, global_gap_hours?: 1..720 }`.
  - `POST /admin/notices/images` `{ content_base64, content_type: 'image/png'|'image/jpeg'|'image/webp' }`, decoded size ≤ 1 MiB → uploads to Supabase Storage bucket `notice-images` (public; create it in the migration notes, not in code) at `<sha256>.<ext>` with `cacheControl: '31536000'`, upsert false (an existing object is fine) → `{ url, sha256 }`.

- [ ] **Step 1: Write the failing tests** with `fastify.inject` and fakes: 401 without secret; create with a bad signature → 400 `bad_signature`; create, then status live, then GET /v1/notices (from Task 7 routes on the same instance) lists it; stats aggregates a few fake event rows; settings out of range → 400; image over 1 MiB → 413.
- [ ] **Step 2: Run** `node --test tests/noticesAdmin.test.mjs`. Expected: FAIL.
- [ ] **Step 3: Implement**, wire in `server.js`.
- [ ] **Step 4: Run** Tasks 4 to 8 test files together: `node --test tests/notices*.test.mjs`. Expected: all PASS.
- [ ] **Step 5: Commit** `feat(notices): admin routes, pictures and stats`.

---

### Task 9: Notice client core (app, pure)

**Files:**
- Create: `src/lib/notices/noticeClient.mjs` + `.d.mts`
- Test: `src/lib/notices/__tests__/noticeClient.test.mjs`

**Interfaces:**
- Consumes: `openEnvelope` (Task 2), `RENDERER_SCHEMA_VERSION` (Task 1)
- Produces: `createNoticeClient(deps) → NoticeClient`

```ts
deps: {
  now(): number
  request(opts: { etag: string | null }): Promise<{ status: 200, etag, body } | { status: 304, nextCheckAfterS?: number, globalGapHours?: number } | { status: 'error' }>
  postEvents(events: NoticeEvent[]): Promise<boolean>
  fetchImage(url: string): Promise<Uint8Array | null>
  sha256Hex(bytes: Uint8Array): string
  verify: VerifyFn; keys: KeyEntry[]
  load(): NoticeState | null; save(state: NoticeState): void
  installId(): string | null          // null when Usage statistics is off
  telemetryOn(): boolean
  onChange(): void                    // main broadcasts notices:changed
}
NoticeClient: {
  checkIfDue(reason: 'launch'|'launcher_shown'|'identity_changed'|'server_version', opts?: { force?: boolean }): Promise<void>
  noteServerVersion(version: string): void
  current(nowMs?: number): { campaignId: string, payload: NoticePayload, images: Record<string, Uint8Array> } | null
  record(campaignId: string, event: 'shown'|'clicked'|'closed'|'render_failed', meta?: { buttonId?: string }): void
}
NoticeState: { etag, nextCheckAt, lastForcedAt, serverVersion, globalGapMs, revokedKeyIds: string[],
  held: Record<id, { envelope, payload, receivedAt }>, images: Record<sha256, Uint8Array-as-base64>,
  history: Record<id, { shows, lastShownAt, retired }>, lastServerNoticeAt: number | null, outbox: NoticeEvent[] }
```

Decisions:
- `checkIfDue`: skip when `!force && now < nextCheckAt`; one in-flight request at a time (a second call joins the first). `force` from `server_version` is allowed at most once per 10 minutes (`lastForcedAt`); `identity_changed` force is always allowed.
- `200`: open each envelope (`maxSchema = RENDERER_SCHEMA_VERSION`); bad ones are dropped and queue `signature_failed` (bad signature, unknown or revoked key) or `render_failed` (schema); test envelopes are kept only when `installId()` is in `test_install_ids`; add every `revokes` id to `revokedKeyIds` and drop held campaigns signed by a now revoked key. `held` becomes exactly the opened set (absent → dropped, Review Focus 3). Download images not yet cached; a campaign with any missing or mismatched image is not held this round (Review Focus 5). Queue `received` once per campaign id. `nextCheckAt = now + clamp(next_check_after_s)`; `globalGapMs = global_gap_hours * 3_600_000`; store `etag`.
- `304`: keep `held`; update `nextCheckAt` from `nextCheckAfterS` (clamped) or the previous interval.
- `error`: keep everything; `nextCheckAt = now + 3_600_000` (Review Focus 2).
- `clamp(s) = min(604800, max(3600, s))`, applied from `now`, so a backwards clock never leaves a far-future `nextCheckAt` (Review Focus 1: if stored `nextCheckAt > now + 604800 * 1000`, treat as due).
- `current()`: candidates in `held` with `starts_at <= now < ends_at`, not `retired`, `shows < max_shows`, `lastShownAt` null or `now >= lastShownAt + gap_hours`, global gap passed (`lastServerNoticeAt` null or `now >= lastServerNoticeAt + globalGapMs`), trigger `launcher_shown`; sort by `priority` desc then `ends_at` asc; first one with its image bytes. Ended campaigns are deleted from `held` (and their images when unreferenced) on every `current()` and `checkIfDue()`.
- `record`: `shown` → `shows++`, `lastShownAt`, `lastServerNoticeAt`; `clicked` with a `retires` button → `retired = true` and queue `retired`; `closed` → no counter change; `render_failed` → `retired = true`. Every event goes to `outbox` only when `telemetryOn()`; outbox capped at 500 (oldest dropped). Flush: after each `record` and each `checkIfDue`, `postEvents` batches of ≤ 50; remove on `true`.

- [ ] **Step 1: Write the failing tests** (fake deps, fixed clock, the fixture key from Task 2 to sign test envelopes in-test):
  - `not due → no request`; `due → one request`; `ten launcher_shown calls in a minute → one request` (Review Focus 4)
  - `server_version forces at most once per 10 minutes`; `identity_changed always forces`
  - `200 holds opened campaigns and drops absent ones` (Review Focus 3)
  - `a bad envelope is dropped alone and queues signature_failed`
  - `a held campaign is not current before starts_at nor at ends_at` (Review Focus 1)
  - `a clock set backwards does not stall checks` (stored nextCheckAt far in the future → due)
  - `error keeps held and retries in an hour` (Review Focus 2)
  - `304 keeps held and applies x-next-check-after`; `interval clamps to 3600..604800`
  - `image mismatch → campaign not held, others are` (Review Focus 5)
  - `global gap blocks a second notice for 24 h`; `max_shows 3 / gap 48 h repeats`; `retiring button ends it`
  - `test envelope only for its install id`
  - `rank 2 signature revokes rank 1 and drops campaigns signed by rank 1`
  - `telemetry off → no events posted, still shows`
- [ ] **Step 2: Run** `node --experimental-strip-types --test src/lib/notices/__tests__/noticeClient.test.mjs`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** all `src/lib/notices` tests. Expected: PASS.
- [ ] **Step 5: Commit** `feat(notices): client core (schedule, verify, hold, select, record)`.

---

### Task 10: Card queue integration (app, pure)

**Files:**
- Modify: `src/lib/cards/cardPolicy.mjs` (+ `.d.mts`), `src/lib/onboarding/orchestrator.ts` (+ `.mjs` twin if it mirrors `ToasterId`/`UserState`), `src/lib/onboarding/stageCatalog.ts` (+ `.mjs` twin)
- Test: `src/lib/cards/__tests__/serverNoticeCard2026_12_20.test.mjs`, extend the existing stage catalog test in `src/lib/onboarding/__tests__/` if one covers `STAGE_ORDER`

**Interfaces:**
- Produces:
  - `CARDS.server_notice = { cls: 'server', priority: null }`
  - `SERVER_PROMO_SEPARATION_MS = DAY_MS`
  - Ledger gains `lastServerNoticeShownAt: number | null` (default null in `emptyLedger` and in `CardLedger.ts` load normalisation)
  - `applyOutcome(…, 'server_notice', 'shown')` sets `lastServerNoticeShownAt` and `lastShownAt`; `later`, `never`, `acted` change nothing for cls `server` (per-campaign limits live in the notice client)
  - `msUntilCardAllowed` for cls `server`: waits `lastPromoShownAt + SERVER_PROMO_SEPARATION_MS`; for cls `promo`: additionally waits `lastServerNoticeShownAt + SERVER_PROMO_SEPARATION_MS`; `pickPromotional` returns null while that separation is open
  - `ToasterId` gains `'server_notice'`; `UserState` gains `serverNotice: { campaignId: string } | null` (default null)
  - Stage: `{ id: 'server_notice', order: 1.6, card: 'server_notice', triggers: home(4_000), customPredicate: (ctx) => ctx.userState.serverNotice !== null && !ctx.meetingActive, bypassesLaunchCap: (s) => s.serverNotice !== null }`, inserted in `STAGE_ORDER` after `'auto_answer_free'`

- [ ] **Step 1: Write the failing tests**: server notice shown → promo waits 24 h; promo shown → server notice waits 24 h; three `later` outcomes never retire `server_notice`; onboarding and survey timing unchanged by a server notice; stage predicate false during a meeting and when `serverNotice` is null.
- [ ] **Step 2: Run** `node --test src/lib/cards/__tests__/serverNoticeCard2026_12_20.test.mjs` and the existing `cardPolicy.test.mjs`. Expected: new FAIL, existing PASS.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npm run test:lib`. Expected: PASS (same pre-existing failures as before the change, if any; note them).
- [ ] **Step 5: Commit** `feat(notices): server_notice card class in the card queue`.

---

### Task 11: Main-process wiring, IPC, preload (app)

**Files:**
- Create: `electron/services/notices/NoticeService.ts`
- Modify: `electron/ipcHandlers.ts` (IPC; `fetchKeyUsage` at ~14331 reads the header; `broadcastCredentialsChanged` calls the identity trigger), `electron/preload.ts`, `src/types/electron.d.ts`, `electron/main.ts` (start the service after the identity source is set)
- Test: `electron/services/__tests__/NoticeServiceWiring2026_12_20.test.mjs` (source-level wiring checks, as other `*Wiring` tests do) and the pure tests from Task 9

**Interfaces:**
- Consumes: `createNoticeClient` (Task 9), `verifyEd25519` from `ed25519Node.mjs`, `NOTICE_PUBLIC_KEYS`, `nativelyIdentityHeaders()` (`electron/services/nativelyIdentity.ts`), `CredentialsManager.getInstance().getNativelyApiKey()` / `.getTrialToken()`, `getOrCreateInstallId()` (`electron/services/InstallPingManager.ts`), `funnelTelemetry.installToken(id)` (`electron/services/FunnelTelemetry.ts`), `buildKind()` (`electron/services/telemetry/buildInfo.ts`), `nativelyApiBase()`
- Produces:
  - `NoticeService.getInstance(): { start(): void, checkIfDue(reason, opts?): Promise<void>, noteServerVersion(v: string): void, current(): RendererNotice | null, record(id, event, meta?): void }`
  - `RendererNotice = { campaignId: string, payload: NoticePayload, images: Record<string, string /* data: URL */> }`
  - IPC: `notices:get-current` → `RendererNotice | null`; `notices:check-if-due` (reason `'launcher_shown'`); `notices:record` `(campaignId, event, meta)`; broadcast `notices:changed` to the launcher window.
  - Preload: `noticesGetCurrent()`, `noticesCheckIfDue()`, `noticesRecord(campaignId, event, meta?)`, `onNoticesChanged(cb) => unsubscribe`

Decisions:
- Endpoint: packaged → `${nativelyApiBase()}/v1/notices`; not packaged → `process.env.NATIVELY_NOTICES_URL` or disabled (service does nothing).
- Keys: `NOTICE_PUBLIC_KEYS`; only when `!app.isPackaged`, `process.env.NATIVELY_NOTICES_TEST_KEYS` (path to a JSON key list such as the Task 2 fixture) replaces them, for the dev run in Task 15. A packaged app ignores it (wiring test asserts the `!app.isPackaged` guard).
- Request headers: `nativelyIdentityHeaders()`, plus `x-natively-key` (key) else `x-trial-token`; `x-install-id` + `x-install-token` only when `telemetryEnabled !== false`; `x-natively-app-version: app.getVersion()`, `x-natively-platform: process.platform`, `x-natively-build: buildKind() === 'dev' ? 'dev' : 'release'`, `x-natively-own-keys: '1'` when any provider key other than the Natively key is saved in `CredentialsManager` (the same getters Settings → AI providers reads), `x-natively-notice-schema: String(RENDERER_SCHEMA_VERSION)`, `If-None-Match`.
- Timeouts: 10 s per request, 15 s per image. Image downloads only from `NOTICE_IMAGE_BASE`.
- Storage: `path.join(app.getPath('userData'), 'server-notices.json')`, written atomically (temp file + rename, as `CardLedger.ts` does). Image bytes inside the same file as base64 (≤ 4 images × 1 MiB per campaign; the cap keeps the file small).
- Triggers wired: `start()` → `checkIfDue('launch')`; IPC `notices:check-if-due` → `'launcher_shown'`; `broadcastCredentialsChanged` → `checkIfDue('identity_changed', { force: true })`; in `fetchKeyUsage`, `res.headers.get('x-natively-notices')` → `noteServerVersion`.
- `notices:record` also calls `CardLedger` `record('server_notice', 'shown')` on `shown`, so the 24 h promo separation (Task 10) sees it, and `funnelTelemetry.track('card', { id: 'server_notice', outcome })` like other cards.

- [ ] **Step 1: Write the failing wiring test**: asserts `notices:get-current`, `notices:check-if-due`, `notices:record` are registered in `ipcHandlers.ts`; preload exposes the four functions; `fetchKeyUsage` reads `x-natively-notices`; `broadcastCredentialsChanged` calls `checkIfDue('identity_changed'`; `NoticeService.ts` contains no `process.platform ===` branch and refers to `NATIVELY_NOTICES_URL` under `!app.isPackaged`.
- [ ] **Step 2: Run** `npm run build:electron && node scripts/run-with-env.mjs --set ELECTRON_RUN_AS_NODE=1 -- electron --test electron/services/__tests__/NoticeServiceWiring2026_12_20.test.mjs`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the same, then `npm run typecheck:electron`. Expected: PASS, no type errors.
- [ ] **Step 5: Commit** `feat(notices): main-process service, IPC and triggers`.

---

### Task 12: The card (renderer)

**Files:**
- Create: `src/components/notices/ServerNoticeCard.tsx`, `src/components/notices/noticeBlocks.tsx`
- Modify: `src/components/onboarding/OrchestratedToasterHost.tsx` (render the card), `src/App.tsx` (push `serverNotice` into `setUserState`; call `noticesCheckIfDue()` on launcher mount and on window `focus`)
- Test: `src/components/notices/__tests__/ServerNoticeCard.test.mjs` (source-level checks, in the style of `src/components/onboarding/__tests__/GenieModal.test.mjs`)

**Interfaces:**
- Consumes: `RendererNotice` (Task 11), `validatePayload` (Task 1: re-validated in the renderer before drawing), `GenieModal`, `useResolvedTheme`, preload functions (Task 11)
- Produces: `ServerNoticeCard: React.FC<{ open: boolean, notice: RendererNotice, onAction(button: NoticeButton): void, onClose(): void }>`

Decisions:
- Frame: `GenieModal` with `wrapStyle={{ width: '600px', maxWidth: '92vw' }}` and the card at `height: 440px`; with a `side_panel`, a 60/40 split with the inset panel (`padding: '8px 8px 8px 0'`, `borderRadius: '14px'`) as in PermissionsToaster; without, the text column takes the full width. Content column `overflow: hidden`.
- Text renders as React text nodes only (no `dangerouslySetInnerHTML` anywhere in `src/components/notices/`). Pictures render from the `data:` URLs only.
- `countdown` ticks once a second, stops at zero, shows days/hours/minutes; reduced motion respected for the entrance (GenieModal handles it).
- Close button top-right (as PermissionsToaster), Escape and backdrop → `onClose`. No focus rings.
- Host: when `activeId === 'server_notice'`: on open → `noticesRecord(id, 'shown')`; button → `noticesRecord(id, 'clicked', { buttonId })`, then `open_url` → `window.electronAPI.openExternal(url)` through the existing `open-external` handler (pass `{ surface: 'server_notice' }`), `open_app` `plans` → `onOpenSettings('plans')`, `settings:<id>` → `onOpenSettings(id)`, `update` → the existing update screen opener used by `UpdateBanner.tsx`; then close the card via `orch.markDismissed('server_notice')`. Close → `noticesRecord(id, 'closed')` + `markDismissed`. Re-validation failure → `noticesRecord(id, 'render_failed')` and dismiss without drawing.
- After a dismissal the host asks for `noticesGetCurrent()` again; `setUserState({ serverNotice })` with the next one or null.

- [ ] **Step 1: Write the failing tests**: no `dangerouslySetInnerHTML` and no `<iframe`/`<webview` in `src/components/notices/`; every block type in `noticeSchema.mjs` has a renderer case in `noticeBlocks.tsx` (parse the `type:` list from the schema file and the `case '` list from the blocks file); `OrchestratedToasterHost.tsx` handles `'server_notice'`; the card uses `width: '600px'` and `440`.
- [ ] **Step 2: Run** `node --test src/components/notices/__tests__/ServerNoticeCard.test.mjs`. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** it, `npm run typecheck:ts7`, and `npm run test:lib`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(notices): server notice card and host wiring`.

---

### Task 13: Preview harness, notice CLI, local mock server, skill

**Files:**
- Create: `src/dev/noticeHarness.tsx`, `noticeHarness.html` (repo root, dev server only; not a vite build input)
- Create: `scripts/notices/notice.mjs` (admin CLI), `scripts/notices/mockServer.mjs`
- Create: `.claude/skills/send-notice/SKILL.md`
- Modify: `scripts/notices/README.md`
- Test: `scripts/__tests__/noticesCli.test.mjs`

**Interfaces:**
- Consumes: everything above
- Produces:
  - Harness: `npm run dev` → `http://localhost:<port>/noticeHarness.html?file=/path/to/payload.json` (or paste JSON) renders `ServerNoticeCard` in light and dark side by side at 1:1, with the validation result shown above; uses local image files via `?images=<dir>` for preview only.
  - `notice.mjs <command>` reading `NATIVELY_API_URL` (default `https://api.natively.software`) and `NATIVELY_ADMIN_SECRET` from env: `upload-image <file>`, `create <envelope.json> <audience.json> [--test]`, `update <id> [--envelope f] [--audience f]`, `status <id> draft|test|live|stopped`, `list`, `count <id>`, `stats <id>`, `settings [--interval-s n] [--gap-h n]`. Prints JSON. Exported `buildRequest(command, args, env)` for tests (no network in tests).
  - `mockServer.mjs --envelopes <dir> [--port 0]`: serves `GET /v1/notices` (with ETag/304) and accepts `POST /v1/notices/events` (logs them) for a dev app run with `NATIVELY_NOTICES_URL`.
  - Skill `send-notice`: the 5-step flow from the spec (brief → build payload → upload pictures → sign with rank 1 → create as test for Evin's install id → harness preview light/dark → Evin's yes → status live → stats later), the audience field list, and the rule "never start a campaign without Evin's explicit yes in this conversation".

- [ ] **Step 1: Write the failing test**: `buildRequest('status', ['abc','live'], env)` → `POST /admin/notices/abc/status` with `x-admin-secret` and body `{status:'live'}`; refuses `status abc launched`; refuses when `NATIVELY_ADMIN_SECRET` is unset.
- [ ] **Step 2: Run** `node --test scripts/__tests__/noticesCli.test.mjs`. Expected: FAIL.
- [ ] **Step 3: Implement** the CLI, mock server, harness and skill.
- [ ] **Step 4: Run** the test. Then start `node scripts/notices/mockServer.mjs` with the fixture envelope and check `curl -i` twice: `200` then `304` with the ETag. Expected: as described.
- [ ] **Step 5: Commit** `feat(notices): preview harness, admin CLI, mock server, send-notice skill`.

---

### Task 14: Privacy text

**Files:**
- Modify: `PRIVACY.md` (app repo)
- Modify: the website privacy page source in `natively-website` (find the page that renders the privacy policy; edit the source only, do not deploy)

Add, in the section on what the app sends: "In-app messages: the app asks our server once a day (by default) which messages it should show, sending the same account details it sends for other requests, its version and platform. When Usage statistics is on, we record which messages were sent to, shown to and clicked by your account or install, to measure them. With Usage statistics off, nothing about messages is recorded." Keep the house style of the surrounding text (few dashes).

- [ ] **Step 1: Edit both files.**
- [ ] **Step 2: Check** `git diff` reads correctly in both repos.
- [ ] **Step 3: Commit** in each repo: `docs(privacy): in-app messages`.

Website deploy is manual from the Mac (memory: GitHub Actions manual-only, swap-deploy rule); leave it to Evin, and it must be live before the first live campaign.

---

### Task 15: End-to-end check in a dev app, then hand-off

**Files:** none new.

- [ ] **Step 1: Full test pass**
  - App: `node --experimental-strip-types --test "src/lib/notices/__tests__/*.test.mjs"`, `npm run test:lib`, `node --test scripts/__tests__/notices*.test.mjs`, the wiring test from Task 11, `npm run typecheck:electron`, `npm run typecheck:ts7`.
  - API: `node --test tests/notices*.test.mjs` only.
  Expected: all PASS. Record any pre-existing failures separately.
- [ ] **Step 2: Dev app against the mock server** (background, launcher stays where it is; memory: launch with local models off, seed `disableOllamaBootstrap`): sign `samplePayload` with the fixture key (test-only: point `NOTICE_PUBLIC_KEYS` at the fixture key via a dev-only env override `NATIVELY_NOTICES_TEST_KEYS=<path>` read only when `!app.isPackaged`), run `mockServer.mjs`, start `npm run dev:agent` with `NATIVELY_NOTICES_URL=http://127.0.0.1:<port>/v1/notices`. With agent-browser on the launcher target: the card appears once the launcher is home, 600 × 440; light and dark; clicking a button logs `clicked` at the mock server; reopening the launcher does not show it again; the mock server sees one `GET` then `304`s. Stop the app through the launcher.
  Expected: as described. Screenshot both themes for the hand-off.
- [ ] **Step 3: Cross-platform review**: re-read `NoticeService.ts`, the host wiring and the App.tsx focus listener for Windows (frameless launcher, `WindowControls`) and macOS; confirm no platform branch was added. Mark Windows as `Requires physical Windows verification`.
- [ ] **Step 4: `detect_changes`** (code-review-graph) on the app worktree; fix anything it flags as untested.
- [ ] **Step 5: Hand-off list for Evin (not done by the agent):** generate keys with `keygen.mjs --rank 1` and `--rank 2`, paste the public keys into `noticeKeys.mjs` and the Railway env `NOTICE_PUBLIC_KEYS`; create the public `notice-images` bucket; apply migration `044` (`044_server_notices.sql`, renumbered from 043); `railway up` the API; deploy the privacy page; land the app commits on `main` and include them in the next release; physical Windows check of the card.

---

## Completion report (to fill in at the end)

Use CLAUDE.md's categories: `Tested physically on macOS` (dev app against the mock server only), `Requires physical Windows verification`, `Covered by automated macOS branch tests` / `Windows branch tests` (platform is a data field in audience and headers; the pure tests run both values), `Reviewed but not executed on Windows`. Production server routes are covered by injected-fake tests only until Evin deploys.
