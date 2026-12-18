Rolling Papers — Linux x64
==========================

0. Your CPU needs AVX2 — amy's crypto library is built for it. Check with:

     grep -c avx2 /proc/cpuinfo     # 0 means amy will abort with SIGILL on this machine

   An Intel Core from 2013 or later (Haswell) or any AMD Ryzen has it; Pentium- and
   Celeron-branded Intel chips never do, however recent they are.

1. Check what you downloaded, then unpack and run:

     sha256sum -c SHA256SUMS.txt --ignore-missing
     mkdir -p rolling-papers
     tar xzf rolling-papers-@VERSION@-linux-x64.tar.gz -C rolling-papers
     cd rolling-papers
     ./rolling-papers
     # if that says "Permission denied": chmod +x rolling-papers

   The first line compares this archive against the SHA256SUMS.txt that came with it — keep the two
   files in the same folder for that, and read on if it says OK.

   It opens http://127.0.0.1:8787 in your browser (set ROLLING_PAPERS_NO_BROWSER=1 to stop that).
   Keep the folder structure: `rolling-papers` looks for `vendor/amy/1.22.0` beside itself.

2. Pair a signer: click "Pair a signer" and scan the QR with any NIP-46 signer (Amber, Clave,
   nsec.app). The key stays in the signer; this program only ever asks it to sign.

amy is bundled, taken from Vitor's official v1.22.0 release and verified against the sha256 published
for it — it is not rebuilt here and not modified. If you already have your own amy (a distro package,
a Homebrew install, a checkout), the app prefers yours: set AMY_ROOT, or leave amy on PATH. Its
licence is `vendor/amy/1.22.0/LICENSE` (MIT, © Vitor Pamplona).

Your drafts live in ~/.local/share/rolling-papers/rolling-papers.db (or $XDG_DATA_HOME). Nothing is
sent anywhere except to the relays you publish to.

MIT licence — see LICENSE and THIRD-PARTY.md.
