# Build log

What was built, in the order it was built, and the traps found on the way. Kept because the
traps are more useful than the order.

## Order

| Step | State |
|---|---|
| Pin amy 1.22.0 | done — vendored, gitignored, version recorded |
| Sign a fixture offline | done — `bun run sign-fixture` |
| Lane validator before the process | done — became bundles, see `docs/DESIGN.md` |
| Publish, per-relay results | done — `bun run publish-test` |
| Pair a signer by QR | done — in-app, `POST /api/pair` |
| Drafts + server + form | done — `bun run dev` |
| Publish from the UI | done against a throwaway key |
| First real episode | blocked on a real identity signing |

## Traps, all found by running it

**amy writes JSON in the platform charset.** On Windows an em dash came back as U+FFFD, and the
event was signed over the mangled text — `amy verify` then reported `id_ok: false`. Two fixes:
`-Dstdout/-Dstderr/-Dstdin.encoding=UTF-8` in the runner, and `src/verify.ts` re-hashing every
event per NIP-01 and comparing the returned text to what was asked for.

**`bin\amy.bat` mangles arguments.** It passes `%*` through cmd.exe, which destroys the JSON in
`--tags`. Call the bundled `runtime\bin\java.exe` with an argv array instead.

**`event --relay` is documented and rejected.** Relay targeting lives on `publish`, so the flow
is always: sign with `event`, then `publish - --relay …` with the signed event on stdin.
`publish --timeout` is likewise documented and rejected.

**Non-empty stderr means nothing.** The bundled JVM warns about native access on every start.
Exit codes are the contract: 0 ok, 1 error, 2 bad args, 124 timeout.

**A compiled Bun binary has no working directory.** Assets must be imported as text; paths must
resolve from `process.execPath`; SQLite belongs in the per-user data folder.

**`encode nevent` returns `{"nevent": "…"}`,** not a bare string.

**amy needs AVX2.** On a Pentium 4417U the bundled secp256k1 library traps with `SIGILL` in
`secp256k1_selftest_sha256` — before any signing, before any error message a user could act on.
Crypto libraries should detect CPU features at runtime; this one does not. `amy --help` still
works, so the failure looks like "pairing is broken" rather than "this CPU cannot run amy".

Three packaging faults were found by one Linux run and by no test: amy missing from `PATH`
(Debian's `.deb` unpacks to `/opt`), a missing `chmod +x` on the binary (Windows tar cannot
record permission bits), and this CPU one. That is the argument for testing on a real second
machine rather than trusting the build.

**The CPU trap now says so (2026-12-17).** The note above was the diagnosis and the app had no way
to reach it, so the person saw a dead pairing and a signer that was innocent. `runAmy` now
recognises the crash — 132 on Linux, `0xC000001D` on Windows signed or unsigned, or the words a JVM
that survives the trap prints — and puts one sentence in front of amy's silence, which is the line
`firstLine` in `publish.ts` quotes and the line the pairing panel shows. Tested as pure functions in
`tests/amyRunner.test.ts`; nothing there traps a CPU, so the codes are the first claim to re-check if
a real trap is ever seen again.

## Test seams worth keeping

The runner is injected everywhere, so tests can prove that an invalid draft spawns **zero**
processes, that a two-event bundle signs before it publishes, and that a note's `a` address only
exists after the article it points at. Nothing in the test suite signs or publishes for real.
## A logged-out app that could not pair again (2026-12-15)

Two lines of `public/index.html` made logging out a trap: `loadSetup()` wrote "Publishing as X"
only in the branch where an identity exists, so removing one left that sentence on screen, and it
wrote it with `textContent` on the `<p>` that *contained* the Pair button, so the first successful
pair replaced the button and no Pair control existed for the rest of the page's life. Reported from
a real logout: a pause, a stale name, and no way back without a restart.

Fixed by giving the button its own element and setting that paragraph in both branches, by adding
a disabled "Removing…" state (the pause was half the complaint), and by correcting the Remove copy,
which told the person to go delete the connection in their signer when `amy logoff` had already
told it. Verified by rendering the post-logout state against a copy of a real data folder: the
panel returns with a working pair button. The same pass fixed the lane hint claiming "no feed yet"
beside a picker holding twenty episodes — `syncEpisodeBlock()` ran before `feedReady` was known.

## One script for the checks that were run by hand twice (2026-12-16)

The v1.0.0 release was verified four separate ways by hand in one day, and every way walked the whole
182 MB bundle again. `scripts/verify-release.sh` is that work as one command: the digest against
`SHA256SUMS.txt`, the gzip header, uid/gid `0/0` and one mtime across every member, the executable
bits, the version in `README-FIRST.txt`, amy at the pinned version, and one content sweep for identity
shapes. It reads the archive twice — `tar -tvf` for the headers, `tar -xzf` for everything else — and
runs the sweeps over that one unpacked tree. Nine seconds for a 291-member bundle.

Traps found while writing it, all of the same shape: a check that looks like it works.

- **GNU tar's long listing puts the name in field 6, not 9.** Stripping eight fields left every member
  "missing", which reads exactly like a broken release.
- **`printf` in Git Bash eats a backslash-`U` and writes the line without the path.** The injected-leak
  test then passed for the wrong reason — the leak had never been written. Heredoc.
- **`grep -c` returns 1 when the count is zero**, so a substitution that ended `|| echo 0` printed `0`
  twice and `[` answered `integer expected`. `grep -q` inside an `if` instead.
- **The email sweep drowns in third-party noise.** The pinned `vendor/amy/` tree carries CA and OpenSSL
  addresses that are not contacts, and the compiled binary carries the same strings. Fixed by naming
  the trusted tree explicitly — `vendor/amy` is pinned by sha256, so its contents are reported, not
  failed — and by putting the rest in `scripts/release-emails-allow.txt`, which is the record of what
  is knowingly shipped. A new address in a release now fails until someone writes down why it belongs.
- **Minified JS produces fake addresses** (`promise.@resolve.bind`). The address pattern now needs two
  characters of local part and no trailing dot before the `@`.
- **Nothing matched is ever printed.** Counts and file names only, the same rule the privacy test
  follows. `--emit-allowlist` writes the addresses to a file for a one-time review instead of into a
  transcript.
- **A quota of one decompression is achievable but not obvious**: headers come from `tar -tvf` and
  contents from `tar -xzf`, so it is two reads of the archive, not four, and every text sweep runs
  over the extracted tree instead of a fresh `zgrep`.

Three more, found by review rather than by running it here:

- **`tar -tvf` resolves uid 0 to `root` on any host with a passwd entry for it.** The owner check read
  `0/0` on this machine only because Git Bash resolves no names, so it would have gone red on the first
  Linux runner against a perfectly good archive. `tar --numeric-owner -tvf` makes the field numbers on
  every host. A check that depends on the host it runs on is not a check yet.
- **"one mtime" was counted as a pass when nothing can fail it.** Every build has exactly one mtime, so
  the line was `ok` on a property no build can violate. It prints as `measure` now, and the summary
  reports measurements apart from checks, so a green run cannot imply a reproducibility it has not got.
- **A wrong reason in the allowlist.** `scripts/release-emails-allow.txt` said the maintainer address
  also ships inside both binaries because the README is embedded there. It is not: zero hits for the
  address, for `Maintained by` and for `README-FIRST` in either binary, and the 14 email hits in the
  binary are exactly the four certificate strings (9/3/1/1). The address is one occurrence in
  `README.md`. A substring grep for it returns `prologues`/`epilogues` from JavaScriptCore, which is
  where the claim came from. The entry stays; the reason is now true, and the trap is written down.

Proved against bad input, because a check that cannot fail is not a check: it flags an owner/group field naming the build account on
the quarantined 0.1.0 pair, and it catches a home path and an address injected into a rebuilt archive
whose own regenerated `SHA256SUMS.txt` matched — which is exactly why the sums cannot be the only
check. `--run` started the packaged Windows binary from an empty data folder and got an answer on
127.0.0.1:8787.

## Reproducible archives, and a gate that can only mean one thing (2026-12-16)

`dist.sh` stamped every member with the mtime of the file on disk, so one set of sources built
twice hashed differently — which makes a published digest evidence that someone ran the build, not
evidence of what the build contains. Both `tar` calls now carry `--sort=name` and
`--mtime=@$SOURCE_DATE_EPOCH`, defaulting to the commit time of HEAD, with a warning when the
working tree is dirty (the archive is then still checkable, it just is not the commit it is stamped
with).

Proved three ways rather than asserted:

- two consecutive `sh scripts/dist.sh` runs, 45 s each, in one directory produced identical archives —
  linux `0f971289…6dccc1` (181,939,723 B), windows `962628c2…5720e51` (180,135,686 B);
- the staging tree, which is the output *after* the build, copied to another directory with every
  mtime rewritten to 2001-02-03 and re-tarred with the same flags hashed identically. That proves the
  tar layer is content-only. It says nothing about the build step, and it was read as if it did;
- `scripts/verify-release.sh` runs as the last step of the build (`==> verify-release.sh`), so a red
  build means the archive is wrong. It went in after the mtime pin for exactly that reason: a gate
  that can also fail because "the same sources hashed differently" teaches people to ignore it.

Two more after review, both found by walking the script the way a stranger would. A copy of the
script on its own failed a good archive with "15 email hit(s) outside third-party jars" and said
nothing about the allowlist it could not find; and a mistyped `--terms` path returned a green sweep
claiming no term shipped, when no term list had loaded at all. Absent inputs now announce themselves:
a named-but-missing terms file is a failure, a gitignored one that is simply absent is a note, and
the sweep's own line says which of the two it ran.

`--published OWNER/NAME:TAG` closes the last gap: every other check proves the file on disk is sound,
and this one compares it with the digest GitHub serves for that tag, by name and digest, in one API
request. It was run against the published pair — both archives match — and against a fresh build,
where it reports both as not the published bytes. An unreadable digest is a skip, never a pass.

**Corrected the same day, by cutting a release and rebuilding it elsewhere.** Reproducibility holds
inside one directory and nowhere else. The v1.0.1 sources exported from the tag and built in three
different directories gave three different compile results — binaries of 110,307,504, 110,303,408 and
110,307,504 bytes — and so three archive digests (`6206831f…` in the checkout that built the release,
`eb195a52…`, `a721e594…`). Every other member of the archive was byte-identical; the compiled binary
is the only variable. Same directory twice: identical. Different directory: not. Source mtimes and
normalising them to the commit time changed nothing, so the factor is inside `bun build --compile` and
is not yet identified.

The release body said the opposite for about twenty minutes and was corrected. Until the binary is
settled, a published digest is a record of what was uploaded, not a recipe a third party can follow.

The published `v1.0.0` assets are unaffected — they are stamped `2026-12-16 04:07` and no flag
retro-fits them. The guarantee starts with the next build cut from a tag.
