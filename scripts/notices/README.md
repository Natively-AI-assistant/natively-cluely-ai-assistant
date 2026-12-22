# Notice signing keys and signing

Server notices are cards the app shows when the server sends one. The app only
shows a notice if it is signed with a key whose public half is built into the
app. These two scripts make those keys and sign notices. They use only Node, so
they run the same on macOS and Windows.

## Make the two keys

Run each once, on your own machine:

    node scripts/notices/keygen.mjs --rank 1
    node scripts/notices/keygen.mjs --rank 2

Rank 1 is the key you sign with every day. Rank 2 is the next key. Keep it as an
offline backup and do not use it unless rank 1 leaks.

Each run does two things:

1. It writes the private key to `key-<id>.pem` inside `~/.natively-notices`
   (on Windows, the same folder name inside your user profile). It never
   overwrites an existing key file. To use another folder, add `--dir <folder>`.
2. It prints one line such as `{"id":"3f9c...","rank":1,"x":"..."}`. That is the
   public half and it is safe to share.

Paste each line into `NOTICE_PUBLIC_KEYS` in `src/lib/notices/noticeKeys.mjs`
and into the `NOTICE_PUBLIC_KEYS` environment variable of the API. Keys only
take effect in apps released after you add them.

## Where the private keys live

On macOS the folder is created so only you can read it (folder 700, key file
600). Windows ignores those settings, so the key file stays safe only because it
sits inside your own user profile. Do not move it to a shared or synced folder,
and never commit it. Back up the rank 2 key somewhere offline.

## Sign a notice

    node scripts/notices/sign.mjs notice.json --key <id> --out envelope.json

Add `--key-dir <folder>` if the keys are not in the default folder. On Windows
a custom key folder is not permission-checked, so keep it inside your user profile.

The script checks the notice against the same rules the app uses, signs it,
then opens the result the way the app does. If any step fails it stops and says
why.

Pictures: for an entry in `images`, write `"sha256": "auto"` and pass
`--images <folder>`. The script finds the one file named `<image id>.*` in that
folder and fills in its hash. If the url is also `"auto"` it fills in the
bucket address as well, with the extension taken from the picture's bytes
(`png`, `jpg` for any JPEG, or `webp`; other types are refused), which is the
name the server stores an upload under (`<sha256>.<ext>`). The app refuses any
other picture name.

The self-check uses the keys listed in `NOTICE_PUBLIC_KEYS`, plus the signing
key. If the key is not in `NOTICE_PUBLIC_KEYS` yet, the script prints a warning:
apps will reject the envelope until that key is built in. If the key outranks
others in the list, the script says which keys the envelope retires.

## If a key leaks

1. Sign any notice with the rank 2 key and send it to everyone (leave the
   audience empty) so every app receives it. Each app that receives it stops
   trusting rank 1 from then on, even if it cannot show the notice itself.
2. Make a new key with `--rank 3`. Add it to `NOTICE_PUBLIC_KEYS` in
   `src/lib/notices/noticeKeys.mjs` and to the API's `NOTICE_PUBLIC_KEYS`
   environment variable, then ship an app release.
3. From then on sign with the rank 2 key and keep rank 3 as the backup.

If the rank 2 key leaks too, a new release with fresh keys is the only fix.

## Preview a notice

Start the dev server (`npm run dev`) and open `noticeHarness.html` on it, for
example `http://127.0.0.1:5180/noticeHarness.html` (the port is in the Vite
output). Paste the payload (or an envelope: its payload is read, the signature
is not checked) or choose the file, and choose the pictures, named by image id.
It draws the real card in light and dark at full size and shows above it whether
the app would draw it at all. `?file=/path/in/the/repo.json` loads a file the dev
server can serve (files outside the repo are refused by Vite: paste them).
`?images=/path/in/the/repo` reads `<image id>.png|jpg|webp` from a folder the
same way. A picture you did not give is drawn as a grey placeholder. Nothing is
uploaded and the page is dev-only (not part of the build).

Built-in examples (the Example buttons, or `?example=sale|warning|update`): a sale
with a picture panel on the right, a warning with no panel (full width, one
button) and an update with a colour panel on the left and a `dismiss` "Later".

## What a notice can ask for

The exact rules are in `src/lib/notices/noticeSchema.mjs`; a full example is
`src/lib/notices/__tests__/fixtures/samplePayload.mjs`. The layout choices,
all optional (a value outside the list fails at signing):

- `heading.weight`: `light` (default, the large light heading of the other
  launcher toasters) or `bold`. `heading.size`: `md`, `lg` (default) or `xl`;
  light is 24 / 34 / 44 px, bold 19 / 24 / 30 px.
- `eyebrow.caps: true` and `countdown.caps: true`: spaced capitals. Without it
  the eyebrow and the countdown label are a plain small line, as on the other
  toasters.
- `size` on `eyebrow`, `text`, `list`, `price` and `countdown`: `sm`, `md`
  (default, the original look) or `lg`.
- `side_panel.position`: `right` (default) or `left`. Left mirrors the card;
  the close X stays at the card's top right, over the words. No `side_panel`:
  the words use the full width.
- Height: with a picture panel the card is always 440 tall. With a colour
  panel or none it is as tall as its words (260 to 440) and the buttons sit
  34px under the last block. Words past 440 are cut, fading out above the
  buttons.
- Button action `{ "type": "dismiss" }`: closes the card and is recorded as
  closed, like the X ("Not now"). With `retires: true` it is a "Don't show
  again". The other actions are `open_url` (https) and `open_app`.

## The picture bucket (once)

Pictures are served from the Supabase Storage bucket `notice-images`. Create it
once, by hand, in the Supabase dashboard of the project in `NOTICE_IMAGE_BASE`
(`src/lib/notices/noticeKeys.mjs`, project `fvflvlobvwbywjhzifng`): Storage, New
bucket, name `notice-images`, **Public** on. natively-api uploads into the
project its `SUPABASE_URL` names, so Railway's `SUPABASE_URL` must be that same
project. If the two differ, uploads succeed but the app never finds the
pictures. Stored names are `<sha256>.png|jpg|webp` by the picture's real type.

## Send and manage notices

`notice.mjs` talks to the server's admin API. It needs `NATIVELY_ADMIN_SECRET`
in the environment (it never prints it) and uses `NATIVELY_API_URL` (default
`https://api.natively.software`; plain http only for localhost).

    node scripts/notices/notice.mjs upload-image hero.png
    node scripts/notices/notice.mjs create envelope.json audience.json [--test]
    node scripts/notices/notice.mjs update <id> [--envelope f] [--audience f]
    node scripts/notices/notice.mjs status <id> draft|test|live|stopped
    node scripts/notices/notice.mjs list
    node scripts/notices/notice.mjs count <id>
    node scripts/notices/notice.mjs stats <id>
    node scripts/notices/notice.mjs settings [--interval-s n] [--gap-h n]

The step-by-step flow, including Evin's yes before `live`, is in
`send-notice.SKILL.md` (the Claude Code skill).

## Local mock server

    node scripts/notices/mockServer.mjs --envelopes <folder> [--port 0]

Serves `GET /v1/notices` (with ETag and 304) from every `*.json` envelope in the
folder and accepts `POST /v1/notices/events` (printed to stdout). Run the dev app
with `NATIVELY_NOTICES_URL=http://127.0.0.1:<port>/v1/notices`.

Pictures in a local demo: add `--images <folder>` and the server also serves
that folder under `/notice-images/<sha256>.<png|jpg|webp>` (each file is found
by the hash of its bytes, so `hero.png` answers to its own hash). Its ready line
then carries `imageBase`. Sign with `--images <folder> --image-base <imageBase>`
(`sign.mjs` takes an https base, or http on 127.0.0.1 or localhost only) and run
the dev app with `NATIVELY_NOTICES_IMAGE_BASE=<imageBase>` as well. Only an
unpackaged run reads that variable (the same gate as `NATIVELY_NOTICES_URL`): a
packaged app always loads pictures from the one bucket in `NOTICE_IMAGE_BASE`
and refuses such an envelope.
