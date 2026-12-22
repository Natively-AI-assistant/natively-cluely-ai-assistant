---
name: send-notice
description: Compose, preview, sign, test, send and measure a server notice (a card the Natively app shows when the server sends one). Use when Evin asks to tell users something inside the app, run an in-app sale or announcement, stop a running notice, or see how one performed.
---

# Send a server notice

A server notice is a signed card the app shows in the launcher. The app shows it
only if it is signed with a key built into the app, and only to the audience the
server picks. Everything here runs with Node, so it is the same on macOS and
Windows. All commands are run from the repo root.

(Installed copy of `scripts/notices/send-notice.SKILL.md`. Keep the two equal.)

## Hard rules

1. **Never set a campaign `live` without Evin's explicit yes in this
   conversation.** A yes for the test, the preview or "looks good" is not a yes
   to go live. Ask, in one line, naming the campaign, the audience count and the
   end time, and wait for the answer. Stopping a campaign (`stopped`) never needs
   a yes: do it at once when Evin asks.
2. **Never generate, copy, move, print or read a production signing key.** Sign
   only with a key that already exists in `~/.natively-notices` (`sign.mjs`
   reads it itself). If the key is missing, stop and tell Evin. Do not run
   `keygen.mjs` on your own, and never put a key in the repo, a payload or chat.
3. **`NATIVELY_ADMIN_SECRET` comes from the environment.** Never print it, echo
   it, write it to a file, or pass it on a command line. `notice.mjs` never
   prints it. If it is not set, ask Evin to export it in the shell that runs
   Claude Code.
4. Only schema 1 blocks. No HTML, no styles as strings, no scripts. If Evin wants
   something the blocks cannot do, say so; do not work around it.
5. Few dashes, no emoji, plain words, like all Natively copy.

## Files

Work in a scratch folder outside the repo, for example
`<os.tmpdir()>/notice-<campaign_id>/` (use `node -e "console.log(require('os').tmpdir())"`
for the path), holding `payload.json`, `images/`, `envelope.json`, `audience.json` (the real
audience), and for the test `payload.test.json`, `envelope.test.json` and
`audience.test.json`. Keep the test audience out of `audience.json`: that file
is what goes live. Nothing in the folder is committed.

## The flow

1. **Brief.** Get from Evin: what to say, to whom, when it starts and ends, how
   often it may show, and the button(s) with where they go. Restate it in two
   lines and fix anything unclear before building.

2. **Build `payload.json`.** Top-level fields: `campaign_id` (lowercase words and
   dashes, unique), `schema_version: 1`, `issued_at`, `starts_at`, `ends_at` (ISO
   UTC; keep `ends_at` short for offers: the audience is not signed), `trigger:
   "launcher_shown"`, optional `priority` (0 to 100, default 50), `max_shows`
   (default 1), `gap_hours` (default 24), `images`, `message`.
   `message` = `style` (light and dark palettes, align, spacing), optional
   `side_panel` (`image` or `color`), `blocks` (1 to 12; needs a `heading` or
   `text`). Each palette must suit its theme, because the buttons and the X
   keep the theme's own inks: the light palette's background needs relative
   luminance 0.40 or more, the dark one's 0.08 or less; `text` and `muted`
   need 4.5:1 on it, `accent` 3:1. sign.mjs refuses a palette that misses,
   naming the field and the number; an app given one draws that theme's
   default palette. A pale grey light background usually needs its own darker
   `accent`. A `side_panel` of kind `color` takes `color` (the light theme) and
   an optional `color_dark` (the dark theme); without `color_dark` the one
   `color` is used in both themes, so then pick one that reads well next to the
   light card and the dark card alike, a mid-tone such as the Natively
   periwinkle, not near-white or near-black. Give `color_dark` whenever the
   light colour is pale (it would glare on the dark card). The close button's
   colour follows the panel colour of each theme. A colour panel without a
   picture shows the permissions card's grid and the Natively mark in its
   middle. Buttons are the other launcher toasters' row (the extension,
   demo-video and support cards): the first `style: "primary"` is the outlined
   button with an arrow, drawn first; every other button (`"secondary"`,
   `"plain"`, a second primary) is a quiet text button such as "Not now". The
   palette never colours a button. Blocks: `eyebrow`, `heading`, `text`, `list`, `price`, `countdown`,
   `divider`, `spacer`, `image`, `buttons`. Button actions: `open_url` (https
   only), `open_app` (a Settings tab id, `plans`, or the update screen) or
   `dismiss` (just closes the card, recorded as closed like the X: use it for
   "Not now"; with `retires: true` it is a "Don't show again").
   `src/lib/notices/noticeSchema.mjs` is the exact rulebook and
   `src/lib/notices/__tests__/fixtures/samplePayload.mjs` a complete example.
   The card is 600 wide. With a picture panel it is always 440 tall; with a
   colour panel or no panel it is as tall as its words, from 260 to 440, the
   buttons 34px under the last block. Copy past 440 gets cut (its last lines
   fade above the buttons), so keep it short.

   **Layout choices** (all optional; a value outside the list fails at signing):

   | Field | Values | Default |
   |---|---|---|
   | `heading.weight` | `light`, `bold` | `light`, the large light heading of the other launcher toasters |
   | `heading.size` | `md`, `lg`, `xl` | `lg`. Light: 24 / 34 / 44 px; bold: 19 / 24 / 30 px |
   | `eyebrow.caps`, `countdown.caps` | `true` | plain small label (12 px), as on the other toasters; `true` = spaced capitals |
   | `eyebrow.size`, `text.size`, `list.size`, `price.size`, `countdown.size` | `sm`, `md`, `lg` | `md` |
   | `side_panel.position` | `right`, `left` | `right` |

   Sizes in px (sm / md / lg): eyebrow 11 / 12 / 13 (caps 10 / 11 / 12), text
   12.5 / 13.5 / 15, list 12 / 13 / 14.5, price amount 24 / 30 / 38, countdown
   13 / 15 / 18. The space between blocks is 12 px (normal spacing), 20 px
   under the eyebrow and 16 px under the heading, like the other toasters;
   `style.spacing` compact or roomy scales all three. With the panel on the left the card is mirrored and the close
   X sits at the card's top right, over the words. Without a `side_panel` the
   words use the full width. Pick by use: a sale keeps a picture panel on the
   right; a warning usually has no panel, one button and a `bold` or `md`
   heading if it is long; an update reads well with a `color` panel on the left
   and "Update now" (`open_app` `update`) plus "Later" (`dismiss`). The
   harness has these three as built-in examples (`?example=sale|warning|update`).

3. **Upload pictures** (only if the payload has `images`). Put each picture in
   `images/` named `<image id>.png|jpg|webp`, at most 1 MiB. PNG, JPEG and WebP
   only; the stored name is `<sha256>.png|jpg|webp` by what the bytes are (a
   JPEG is always `.jpg`). Upload it:

       node scripts/notices/notice.mjs upload-image images/hero.png

   It prints `{url, sha256}`. Put both into the payload's `images` entry (or write
   `"sha256": "auto", "url": "auto"` and let `sign.mjs --images images` fill them
   from the file; the url it fills is the bucket address of the same bytes the
   upload stored, with the extension taken from the bytes, so it matches the
   server's stored name; `sign.mjs` refuses any other picture type).

   The pictures live in the `notice-images` Supabase Storage bucket. It must
   exist, be **public**, and be in the same Supabase project the app loads
   pictures from: `NOTICE_IMAGE_BASE` in `src/lib/notices/noticeKeys.mjs`
   (project `fvflvlobvwbywjhzifng`). Railway's `SUPABASE_URL` for natively-api
   must be that same project, or the upload goes to a bucket the app never
   reads. If `upload-image` fails with a bucket error, stop and tell Evin: the
   bucket is created once by hand in the Supabase dashboard, never from here.

4. **Preview.** Start the dev server (`npm run dev`; it is the Vite page only, not
   the app) and open
   `http://127.0.0.1:5180/noticeHarness.html` (the port may differ; read the
   Vite output). Paste `payload.json` (or choose the file; `?file=` works only
   for files inside the repo) and choose the pictures. The line above the cards
   must say "Valid for the app's renderer". Look at light and dark at 1:1: text
   cut off at the bottom, a heading wrapped to four lines, unreadable contrast,
   buttons missing. Fix and reload until both are clean. Show Evin the result
   (agent-browser screenshot, saved outside the repo). If the harness reports a
   validation error, the app would not show the card at all.

5. **Sign with rank 1.** Find the rank 1 key id: list the file names (names
   only, never the contents) in the key folder (`.natively-notices` in the home
   folder; `%USERPROFILE%\.natively-notices` on Windows). They look like
   `key-<id>.pem`, and the ids with their ranks are in `NOTICE_PUBLIC_KEYS` in
   `src/lib/notices/noticeKeys.mjs`. Then:

       node scripts/notices/sign.mjs payload.json --key <id> --images images --out envelope.json

   Read its warnings aloud to Evin: "key not in NOTICE_PUBLIC_KEYS" means apps
   will reject it.

6. **Create as a test for Evin's install.** A test is a payload that carries
   `test_install_ids: ["<Evin's install id>"]`; the app shows it only on that
   install. Add it to a copy of the payload (`payload.test.json`), sign that
   copy to `envelope.test.json`, write the test audience to
   `audience.test.json` (never to `audience.json`) as
   `{ "include": { "install_ids": ["<Evin's install id>"] } }` (see Audience
   below), then:

       node scripts/notices/notice.mjs create envelope.test.json audience.test.json --test
       node scripts/notices/notice.mjs count <id>

   The app picks up a new or edited test through its next paid usage call
   (it needs a Natively key in use), usually within about 10 minutes; without
   one it waits for its next daily check. Then tell Evin to bring the launcher
   into view: the card shows there. A test needs "Usage
   statistics" on in his app: with it off the app sends no install id, holds
   no test, and stops showing a test it already holds. Evin looks at the real card on his Mac, then says what to change.
   Change the payload, re-sign and `update <id> --envelope envelope.test.json`.
   The test must use Evin's installed (packaged) app: a development or agent run
   (`npm run dev`, `dev:agent`) never calls the production server, whatever the
   audience says.

   A test is counted per signed version, not per campaign id: each version
   Evin's app receives shows on his install up to `max_shows` times (once, by
   default), so every edit shows again for review once it is re-signed. The
   version is the signature, and signing is deterministic: the same payload
   signed again gives the same signature, so an UNCHANGED test that has
   already shown will not show again. To show Evin the same card once more,
   change the payload before re-signing (set `issued_at` to now). A test also skips
   the gap between server notices (`global_gap_hours`) and does not start it, so
   an edit can show minutes after the last one, and a test never holds back a
   live notice. The live version (step 7, no `test_install_ids`) is counted
   under the plain campaign id, so Evin sees the live card once on his device
   too, as everyone else does; the usual gap then applies to it.

   **Evin's install id** is the single line in `install_id.txt` inside the app's
   user-data folder (written by `getOrCreateInstallId` in
   `electron/services/InstallPingManager.ts` as
   `path.join(app.getPath('userData'), 'install_id.txt')`). `userData` is
   Electron's per-app data folder, named after the product, `Natively`:
   - macOS: `~/Library/Application Support/Natively/install_id.txt`
   - Windows: `%APPDATA%\Natively\install_id.txt`
     (`C:\Users\<name>\AppData\Roaming\Natively\install_id.txt`)
   Read that file with the Read tool (it is a UUID). If it is not there, look for
   `install_id.txt` in the sibling folders of `Application Support` (macOS) or
   `Roaming` (Windows): a renamed or development profile has its own folder. A
   development run started with `npm run dev:agent` has its own install id
   under its worktree-local user-data folder, not Evin's.
   The install id is not a secret key, but treat it as personal: do not paste it
   anywhere outside the payload and the CLI.

7. **Prepare the live campaign, count it, then ask for Evin's explicit yes**
   (rule 1). Steps a to d need no yes: while the status is `test` the server
   serves the campaign only to installs in the envelope's signed
   `test_install_ids`, and the live envelope has none, so after step c the
   campaign reaches nobody until step f sets it `live`. Do not expect Evin's app
   to show it before then.
   a. Make the live payload: the tested payload **without** `test_install_ids`
      (same `campaign_id`). It is a different signed message, so sign it again
      (`sign.mjs`) to `envelope.json`. The only change from what Evin saw must be
      the removed test list; if anything else changed, show it and ask again.
   b. Write the real audience from the brief to `audience.json` (see Audience
      below). Never reuse `audience.test.json`: going live with it would send
      the campaign to Evin's install alone.
   c. `node scripts/notices/notice.mjs update <id> --envelope envelope.json --audience audience.json`
   d. `node scripts/notices/notice.mjs count <id>` on that real audience.
   e. Ask Evin in one line, naming the campaign, this count and the end time,
      and wait for his yes. If the count is not what he meant (zero, or
      "everyone" for a group), fix `audience.json`, repeat c and d, and ask
      again. If he says no or asks for changes, go back to step 6 (a new test
      version shows again on his install).
   f. Only after the yes: `node scripts/notices/notice.mjs status <id> live`
   g. Tell Evin it is live, to how many, from when to when.
   Stop it any time with `status <id> stopped`.

8. **Measure later.** `node scripts/notices/notice.mjs stats <id>` gives counts by
   event (`received`, `shown`, `clicked`, `closed`, `retired`, `render_failed`,
   `signature_failed`), by audience field and by day. `received` means an app
   stored the notice (it can still be waiting for its start, the gap or a free
   slot); `shown` is what the user saw. Row counts are events; the `distinct`
   numbers are devices (one per install, key, licence or trial). Events sent
   while the campaign was still in `test` (Evin's own test shows) are left out
   (`test_rows_excluded` says how many); `stats <id> --include-test` counts
   them too. Events from a caller whose plan could not be worked out have no
   kinds (they appear in `by_event` but in no `by_kind` group). The app
   reports `received` once per campaign per device for the whole test phase
   (edits included) and once for the live phase; a test showing does not keep
   promo cards away on Evin's device. Report plainly: how many saw it, how many
   clicked, how many closed it, and any `render_failed` or `signature_failed`
   (those mean a broken card or key: tell Evin first). Limits and retirements are
   per device.

## Audience

`audience.json` is one object; every field is optional, and none at all means
everyone. Fields combine with AND; the values inside a list combine with OR.
`include` and `exclude` lists must be non-empty when present. `exclude` wins over
everything, `include` included.

| Field | Values (exact strings) |
| --- | --- |
| `kinds` | `pro_licence`, `api_plan`, `trial_running`, `trial_ended`, `free` |
| `pro_licence_types` | `lifetime`, `yearly` |
| `plans` | canonical plan names from `natively-api/lib/plans.js`: `standard`, `pro`, `max`, `ultra`, `unlimited`, `developer`, `pack_light`, `pack_heavy` (the old name `starter` is `standard`) |
| `billing_periods` | `monthly`, `yearly`, `pack` (lifetime is a `pro_licence_types` value, not this one) |
| `key_status` | `active`, `cancelled`, `expired` |
| `own_keys` | `true` or `false`: uses own API keys |
| `platforms` | `darwin`, `win32` |
| `app_version` | `{ "min": "3.3.0", "max": "3.4.0" }`: `x.y.z`, both ends inclusive, either may be left out |
| `countries` | uppercase two-letter ISO codes, for example `DE` |
| `builds` | `release`, `dev`, `unofficial`; absent means release builds only. `dev` is a packaged build marked as a development build. `unofficial` is a package built without the premium code (from the public repository alone): no Pro feature works in it, so never send it a Pro or plan offer; list it only for messages that suit it (privacy, an update). Unpackaged runs (`npm run dev`, `dev:agent`) never call the production server at all, so no audience reaches them |
| `include` | `{ "key_ids": [...], "install_ids": [...] }`: only these (each list non-empty if given) |
| `exclude` | `{ "key_ids": [...], "install_ids": [...] }`: never these |

The server checks the exact value names; if `create` or `update` is refused it
says which field. `count` with only `include.install_ids` (no key ids) answers
`count: null`: the count is the listed installs, so read Evin that list's
length instead. Always run `count <id>` and read the number to Evin before
asking for the go: a count of zero or "everyone" when he meant a group is the
usual mistake. Free users with "Usage statistics" off can be reached as a group,
not one by one.

## Other commands

    node scripts/notices/notice.mjs list
    node scripts/notices/notice.mjs settings --interval-s 86400 --gap-h 24

`settings` changes how often apps check (3600 to 604800 seconds) and the gap
between any two server notices on a device (1 to 720 hours). It affects every
campaign: only on Evin's word.

## Running the real app against a local server (development only)

`node scripts/notices/mockServer.mjs --envelopes <folder>` serves every
`*.json` envelope in a folder on 127.0.0.1 and prints its port. Start the dev app
with `NATIVELY_NOTICES_URL=http://127.0.0.1:<port>/v1/notices` and
`NATIVELY_NOTICES_TEST_KEYS=<file>` (a JSON file with the public key entry that
signed the envelopes; a throwaway key made with `keygen.mjs --dir <scratch>`, never
the production key). The mock cannot serve pictures (the app loads them only from
the one allowed bucket), so use a payload without pictures or one with a picture
uploaded for real. Do not launch the app unless Evin asks.
