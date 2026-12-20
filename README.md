# Rolling Papers

Draft and publish podcast notes, articles and shop items to Nostr from a small app on your local
machine. Nothing in it holds a key: each publish is approved by the signer you already use. A show is
not required, and no-casters are supported.

Rolling Papers is a personal tool I built for myself, but I thought other people might be able to use it too.

It is an **outbox**, not a feed client. Drafts live in one SQLite file, and signed events are build
artifacts.

The post office is next to the workshop: this runs on the machine where you assemble the work, and
the counter is built into it. You wrap what you made and ship it, with no account and no upload in
the way.

Nostr clients differ in what they show: some read only the text, some draw a card from a link,
some file a note under a podcast episode. This app presents an editorial workflow that survives all
of them, because how a client shows a post is not ours to decide.
Two defaults do that work: the note's body carries the episode's own page, and its `i` tag carries
NIP-73's optional link hint.

```
browser (plain HTML, no build step)
  → Bun server on 127.0.0.1:8787      drafts, SQLite, lane validation, relay lookup
    → amy (the Amethyst CLI)          signs and publishes
  → stored: bundle, per-event result, per-relay OK/rejection
```

## What it does

- **Episode bundles** — a long-form article (NIP-23, kind 30023) and a note (kind 1), each with
  its own text, both carrying NIP-73 `i` tags so a client can file them under your podcast and
  episode. Either can be left out, and a note can even link the article.
- **A note that still makes sense off the podcast** — podcast clients match the `i` tags and file
  the note under the episode; most other clients only display the text. So the note also puts
  the episode's own page in its body by default, which is what a timeline client turns into a
  preview card, and the `i` tag carries NIP-73's optional link hint. Both are one switch —
  "presents as a comment on the episode" — because the link is text and everyone sees it,
  including the people reading the comments under the episode. Turn it off for a note meant as a
  reply: the ids still travel, so it still lands in the episode's comments.
- **A picture, for the client that previews nothing** — a note takes an image URL (any host, no
  upload), and picking an episode fills in its artwork from the feed. It goes in the note's body, so
  it draws even in a client that will not preview the page — the comments under an episode, for one.
  Clear the field for a note meant as a reply.
- **The note remains as prose** — the tags that file it under your show and episode travel in the
  event, not as `#words` stamped into the text. What you wrote is what the reader sees, and it is
  kinder on the eyes.
- **Shop items** — NIP-99 classified listings (kind 30402) with price, currency, images and
  categories, plus an optional announcement note for an episode's comment thread.
- **Per-relay truth** — a publish reports which relays accepted and which refused, by name and
  reason, and stores it against the draft.
- **Publishing is final** — what a relay accepts is public from the moment it takes it, and this
  app cannot withdraw it. Nostr's delete request (NIP-09) is a request: a relay may honour it,
  ignore it, or keep serving the event out of a cache, which is why there is no delete button here
  and why nothing in this repository promises removal. It matters most for a note written as a
  reply, because the thread it lands in is somebody else's.
- **Relays from the key** — targets are the publishing npub's own NIP-65 write relays, not a
  list baked into the app. Where those are is a different question from where a reader looks: a client
  reads from its own set and yours, so a relay you did not publish to cannot serve the post.
- **An attribution line that is off by default** — a toggle, "made with Rolling Papers", adds a `client` tag
  naming the app. Only a client that reads NIP-89 draws it, it is off by default, and it is your key's
  own word about the tool it used rather than proof the app wrote the event. Nothing already published
  changes.
- **A signer, not a key** — pairing is a QR scan into any NIP-46 signer (Amber, Clave, nsec.app). Nothing signs unless you
  approve it, and the key never touches this machine.

## Requirements

**An Intel Core CPU from 2013 or later (Haswell), or any AMD Ryzen.** One exception: **Pentium- and
Celeron-branded Intel chips never have what amy needs, however recent they are.** The requirement is
AVX2. amy's bundled secp256k1 is built for it, and on a chip without it that library traps with
`SIGILL` in `secp256k1_selftest_sha256` before it signs anything.

This is amy's requirement, not the app's. The app starts and drafts save on such a machine; what
cannot happen is anything that signs, and pairing gets there first. If the app tells you the CPU
cannot sign, it is not your signer and not your pairing.

```sh
grep -c avx2 /proc/cpuinfo        # Linux: 0 means this machine cannot sign
(Get-CimInstance Win32_Processor).Name   # Windows: is it a Pentium, a Celeron, or a pre-2013 Core?
```

If the answer is bad: an older amy (`AMY_ROOT=<path to an amy checkout or unpacked release>`) *may*
not need AVX2, but that is untested here, so treat it as something to try rather than a fix. The
worked alternative is a machine that has it. The real fix is the in-process JS signer parked in
`docs/DESIGN.md`, which needs no native code.

**What has actually been run on Linux.** The 1.0.7 Linux archive was downloaded, checked against its
`SHA256SUMS.txt`, unpacked and started on Ubuntu 26.04 on 18 December 2026, where it answered on
`127.0.0.1:8787`, found the bundled amy and opened a pairing offer. What that does not cover is a
completed pairing, so no note has been signed or published from Linux yet, and nobody has watched the
page in a Linux browser.

## Privacy

What follows was checked against the code on 2026-12-19. If this copy is older than the build you're
running, the code is the newer answer.

The interface is served on `127.0.0.1:8787` and drafts live in one local SQLite file, so nothing you
write reaches anyone until you publish it. This is what the app tells the network, in the order it
tells it.

1. **Your feed.** With a show set up, the app fetches its RSS feed as the setup panel loads, so the
   host of that feed is the first to see your address. Skip the show and this never happens.
2. **Show lookup.** Searching for a show queries `itunes.apple.com`. Pasting a URL fetches that page
   and follows its redirects.
3. **Your signer.** Pairing hands the app a connect string that names a relay, and the signing requests
   travel through it. That relay sees the connection, and its operator can log it like any other.
4. **Your relay list.** Before publishing, the app looks up the key's own NIP-65 list (kind 10002) so
   it knows where to send. That's a relay connection too.
5. **The publish itself.** Each relay on that list opens a connection from your machine and sees the
   address it came from. An operator can log it and you can't audit their logs, so treat each one as
   having your address.
6. **Images stay links.** A note or article carries the picture's URL. The app never uploads it and
   never fetches it, so the host serving the picture sees your readers, not you.

If you'd rather not hand your address to all of those, the order matters more than the settings:

1. Start the VPN before the app, not before pressing publish. Step 1 happens on the first panel you
   open, minutes before you post.
2. Pair from that network, since the grant is made over the connection in step 3.
3. Do the whole session from one network. A post from home and a post from a VPN are two addresses
   tied to one key.
4. Two keys on one machine publish from one address. If two of your keys shouldn't be linkable to each
   other, they need different networks, not different presses.

A VPN changes the address a relay sees when you connect. It doesn't stop a relay from tying two keys
that published from the same exit in the same hour.

The rest depends on things this file can't see: who runs the relays you publish to, whether your feed
host and those relays are the same party, and whether your signer's relay is a third one. Answer those
for your own setup; the list above can't do it for you.

## Install

Grab an archive from the [latest release](../../releases/latest), and the `SHA256SUMS.txt` beside it.
No Bun, no build step, no Java to find, nothing downloaded at runtime — amy travels inside it.

```sh
# Linux: keep the folder structure, the binary looks for vendor/amy beside itself
sha256sum -c SHA256SUMS.txt --ignore-missing
mkdir -p rolling-papers && tar xzf rolling-papers-1.0.11-linux-x64.tar.gz -C rolling-papers
cd rolling-papers && ./rolling-papers
```

```powershell
# Windows: unpack the .tar.gz anywhere, then run rolling-papers.exe
New-Item -ItemType Directory -Force -Path rolling-papers | Out-Null
tar -xf rolling-papers-1.0.11-windows-x64.tar.gz -C rolling-papers
.\rolling-papers\rolling-papers.exe
```

`tar -C` needs the folder to exist, so the `mkdir` line is not decoration: without it the unpack
fails with `rolling-papers: Cannot open: No such file or directory`.

The first run on Windows will warn you about the publisher. `rolling-papers.exe` carries no code
signature, so SmartScreen calls the publisher unknown: choose **More info**, then **Run anyway**.
Signing needs a certificate and there isn't one yet, so that warning is expected rather than a sign
that the download is wrong. The checksum paragraph below is the check that does tell you whether the
file is the one that was built.

A downloader cannot check a compiled binary against the source they can read, so the pair is published
with a checksum file: compare it before you run anything. It is the same number the build printed.

It opens `http://127.0.0.1:8787` itself on Windows. On Linux it makes one attempt with
`xdg-open` and says nothing if that fails, so on a headless machine set `ROLLING_PAPERS_NO_BROWSER=1`
and use the address. `AMY_ROOT`, `ROLLING_PAPERS_DATA_DIR`, `ROLLING_PAPERS_DB`,
`ROLLING_PAPERS_FEED_URL`, `ROLLING_PAPERS_RELAYS` override amy's location, the data folder or
database file, the feed, or the relay fallback.

**If you already have amy**, the app prefers yours: `AMY_ROOT`, then the bundled copy, then whatever
is on `PATH`. That order is about trust — a copy you installed is a copy you chose. The bundled one is
unmodified from Vitor's official release and pinned by sha256 in `packaging/amy-pin.txt`; its MIT
notice is in `vendor/amy/1.22.0/LICENSE`.

## First run

1. **Two answers before the scan** — "Do you have a podcast?" (yes, with its RSS feed, or not yet), and
   whether one key publishes everything or you have a host key and a show key. Neither is permanent:
   the feed can be added later, and the second key can be paired whenever you are ready.
2. **Pair a signer** — click the button and scan the QR with your signer: Amber (Android, desktop),
   Clave (iOS), nsec.app (web), or anything else speaking NIP-46. If you said two keys, it asks which
   one this is before the scan and tells your signer, so the two connections stay tellable apart in
   its list. The name on the key is filled in from your nostr profile as the pairing lands, or
   "My account" when there is no profile, and **Rename** in the bar changes it.
3. **Pick an episode** — the podcast GUID, episode GUID and audio URL come from your RSS feed.
   Nothing to copy by hand.
4. **Write, preview, publish** — the preview says in plain English what each event would contain: one
   line per thing that would be signed, "not included" on anything you switched off, and then the text
   as the reader receives it beside the tags it would carry.

Drafts and publishes live in `~/.local/share/rolling-papers` (`%APPDATA%\rolling-papers` on
Windows). There is no macOS archive; the code has a macOS data path for a from-source run, untested.

## More than one key on one install

This app keeps one show per install: the RSS feed, the drafts and the publish record belong to the
app on this machine — `config.json` and one SQLite file — while a signer answers only "who signs".
Two things follow from that.

**Two keys for the same show is fine.** The feed and its episode list are shared, which is what you
want; each publish is signed by whichever key is selected in the bar at the time, and the Published
table records which npub sent each row instead of implying it was the current one. A draft remembers
the key it was written for, and opening it selects that key again, so a draft written for one key is
never one press away from publishing under another.

**The name on a key is a label, not the key.** A key's name starts as its nostr profile's name, or
"My account" when there is no profile, and the bar shows that name beside the npub rather than
instead of it. The name is yours to change with
**Rename**: because it is only a label, renaming leaves the key, the id a draft records and
everything already published exactly as they were. The show's name is a separate thing and comes
from the feed, so a feed for one show and a key labelled something else is the normal case rather
than a mismatch.

**Two keys for two different shows wants a second data folder.** There is one feed per install, so a
second account would see the first show's episodes and would stamp that show's GUID into what it
publishes — the kind of thing you would not notice until a note was already out. A second copy with
its own folder keeps the two apart, because two data folders are two configurations and two
databases:

```sh
ROLLING_PAPERS_DATA_DIR=~/.local/share/rolling-papers-show2 ./rolling-papers
```

**A signer can leave without the app forgetting.** Logging out removes the signer and nothing else:
the feed stays configured, drafts stay, and the record of what was published stays — deliberately,
since the record of something already published should not vanish along with a key. Rows published
before the app recorded which account sent them read "account not recorded". To empty the compose
fields, remove the feed with "No podcast feed" in the setup panel. The relay list behaves the other way:
it belongs to the npub (NIP-65), so switching key switches the relays posts go to.

## How it fits together

| Seam | What it owns |
|---|---|
| `src/lane.ts` | lanes as data: fields, tag rules, conventions version |
| `src/publish.ts` | validate → sign every included event → publish, per relay |
| `src/amyRunner.ts` | the only place a process is spawned |
| `src/relays.ts` | where an npub publishes (NIP-65), with a labelled fallback |
| `src/verify.ts` | NIP-01 id + text check on everything before it is published |
| `src/pairing.ts` | the `nostrconnect://` offer and its QR |
| `src/db.ts`, `src/server.ts` | one SQLite file, one local HTTP server |

A lane is an object literal in `src/lane.ts` plus one entry in `config.lanes`. Adding a third
lane is data, not code.

## Security model

Three independent gates before anything is signed:

1. **A session token** minted per process and embedded in the page — another web page can send a
   request to `127.0.0.1` but cannot read the token.
2. **Origin and Host checks** — a foreign `Origin` is refused, and `Host` must be loopback so DNS
   rebinding cannot reach the server by name.
3. **`{"confirm": true}`** on publish, plus a draft that passed validation.

And behind all of that, the signer asks (or has been told not to). This program can *ask* for
signatures; it never holds a key.

## Why amy

The CLI ships a finished event well. This app is everything before and after that: the feed, the
drafts, the checks, the record.

Protocol work — signing, event construction, relay auth, the parts that fail silently — belongs
to a maintained implementation rather than to this app. `amy` is Amethyst's CLI, MIT, and speaks
a documented JSON contract.

If you install amy yourself, that's the copy used: `AMY_ROOT`, then `vendor/amy/<version>`, then
`amy` on `PATH`. The page footer says which.

## Development

```sh
bun install
bun test         # 287 tests in 18 files
bun run dev      # http://127.0.0.1:8787
bun run dist     # release archives for linux-x64 and windows-x64
sh scripts/verify-release.sh out/dist/*.tar.gz   # everything a published archive must pass, in one pass
scripts/restart  # after a change: kill the server on 8787 and start a fresh one
```

No native modules, no generated code, no build step for the app itself.

**The suite needs amy as well as `bun install`.** One test signs a real event to prove the client tag
survives the command line, so a checkout with no `vendor/amy/<version>` and no `AMY_ROOT` reports a
failure that reads exactly like broken code. Point `AMY_ROOT` at an unpacked amy, for example
`.cache/amy/<platform>/<version>` in a build checkout, and read the count again.

**Before an archive goes out**, `scripts/verify-release.sh` reads it twice — once for the member
headers, once to unpack — and checks the rest against that one tree: the digest in `SHA256SUMS.txt`,
the gzip header, uid/gid `0/0` and a single mtime on every member, the executable bits, the version in
`README-FIRST.txt`, that amy is bundled at the pinned version, and that nothing carries an identity
shape — a home path, an npub, or an address that is not on the reviewed list in
`scripts/release-emails-allow.txt`. `--run` unpacks it and starts it on the host platform, so the
unpack instructions are proved rather than proofread. It prints counts and file names, never the
strings it matched: a tool that echoes what it found puts the finding in a transcript, which is the
thing being avoided. `sh scripts/verify-release.sh --help` for the rest.

`--published yungdino505/rolling-papers:v1.0.11` adds the one outward check: it compares each
archive with the digest GitHub serves for that tag, by name and digest, in one small API request.
That is the difference between "this file is sound" and "this is the file on the release" — and
the second is the one that was wrong once.

`sh scripts/audit-release.sh v1.0.11` asks the question a stranger can ask, later, with no archive:
does the release page still agree with its own `SHA256SUMS.txt`? It reads the asset list from the API
and the sums file from the release, compares them per tag, and exits 0 only when every archive the
page serves is described and the digests match. Two reads, no build, no 180 MB download, so it runs
from any machine. What a green does not mean is that the upload was the intended bytes: regenerate
`SHA256SUMS.txt` from a bad upload and the page is coherent, wrong, and passes here. That question
is the local gate's, on the built archive. Its own `--self-test` runs five fixtures, and the comparison
has been broken on purpose three times over to prove they catch it: a green self-test over a broken
comparison is the same defect it exists to find in a release, one level up.

**`bun run dist` carries no build time.** Member mtimes are pinned to the commit's own time and the
members are sorted, so building the same commit twice on one machine gives identical archives: a
rebuild is a real check of the tree. It is not a guarantee you can reproduce the bytes of a published
archive elsewhere. The compiled binary came out differently in three different build directories, from
identical sources — 110,307,504, 110,303,408 and 110,307,504 bytes — and the cause is not yet known.
Reproducibility across machines is unsolved, so a published digest is a record of what was uploaded
rather than a recipe you can follow to the byte.

**Restarting after a change.** The page is inlined at server start, so an edit to
`public/index.html` needs a new process before the window can show it — and reopening the window
only refocuses the copy it already has. `scripts/restart.cmd` (or `powershell -File
scripts/restart.ps1`) stops whatever holds the port, starts a fresh server and checks it answers;
then press F5 in the app window.

More: [`docs/DESIGN.md`](docs/DESIGN.md) for the decisions and their reasons,
[`docs/BUILD_LOG.md`](docs/BUILD_LOG.md) for what was built in what order and which amy quirks
were found the hard way.

## Licence

MIT — see [`LICENSE`](LICENSE) and [`THIRD-PARTY.md`](THIRD-PARTY.md). Fork it freely, and keep the
copyright notice so your users can see where the original lives.

Upstream: [this repository](../../).

Maintained by Logues — `logues@hotwax.club`, which is a NIP-05 identifier and a lightning address
rather than a mailbox. Bugs and requests go in [the issue queue](../../issues).
