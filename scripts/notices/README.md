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

Add `--key-dir <folder>` if the keys are not in the default folder.

The script checks the notice against the same rules the app uses, signs it,
then opens the result the way the app does. If any step fails it stops and says
why.

Pictures: for an entry in `images`, write `"sha256": "auto"` and pass
`--images <folder>`. The script finds the one file named `<image id>.*` in that
folder and fills in its hash. If the url is also `"auto"` it fills in the
bucket address as well. The picture must be uploaded to the bucket as
`<sha256>.<extension in lowercase>`, not under its local file name, or the app
cannot load it.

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
