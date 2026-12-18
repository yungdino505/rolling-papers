Rolling Papers — Windows x64
============================

0. Your CPU needs AVX2 — amy's crypto library is built for it. An Intel Core from 2013 or later
   (Haswell) or any AMD Ryzen has it; Pentium- and Celeron-branded Intel chips never do, however
   recent they are. On a chip without it, amy aborts in a self-test before signing anything. There is
   no build step or separate install here, so if it fails at that point, the machine cannot run amy at
   all.

1. Check it, then unpack it anywhere you like and keep the folder structure:

     (Get-FileHash rolling-papers-@VERSION@-windows-x64.tar.gz -Algorithm SHA256).Hash.ToLower()

   should be the line for that file in `SHA256SUMS.txt`, which came with it. `rolling-papers.exe`
   looks for `vendor\amy\1.22.0` beside itself, and nothing works without it.

2. Run `rolling-papers.exe`. It opens http://127.0.0.1:8787 in your browser. Set
   ROLLING_PAPERS_NO_BROWSER=1 to stop that.

   Windows will warn you about the publisher the first time. The exe carries no code signature, so
   SmartScreen calls the publisher unknown: choose "More info", then "Run anyway". Signing needs a
   certificate and there isn't one yet, so that warning is expected, not a sign that the file is
   wrong. The hash in step 1 is the check that tells you whether it is the build it claims to be.

3. Pair a signer: click "Pair a signer" and scan the QR with any NIP-46 signer (Amber, Clave,
   nsec.app). The key stays in the signer; this program only ever asks it to sign.

amy is bundled, taken from Vitor's official v1.22.0 release and verified against the sha256 published
for it — it is not rebuilt here and not modified. If you already have your own amy (a package, a
checkout), the app prefers yours: set AMY_ROOT, or put amy on PATH. Its licence is
`vendor\amy\1.22.0\LICENSE` (MIT, © Vitor Pamplona).

Your drafts live in %APPDATA%\rolling-papers\rolling-papers.db. Nothing is sent anywhere except to
the relays you publish to.

MIT licence — see LICENSE and THIRD-PARTY.md.
