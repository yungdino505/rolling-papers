# Third-party notices

This project is MIT (see `LICENSE`). Two things it builds on are other people's work.

## amy — the Amethyst CLI

Signing and publishing are done by `amy`, from the Amethyst project
(https://github.com/vitorpamplona/amethyst), MIT licensed, © Vitor Pamplona and contributors.

- **Every release archive carries it**, at `vendor/amy/<version>` beside the binary, so there is no
  Java to install and no second download. The copy is unmodified from the official release named in
  `packaging/amy-pin.txt`, fetched by `scripts/fetch-amy.sh` and checked against the sha256 GitHub
  publishes for that asset before it is ever packed.
- **It is not rebuilt or patched here.** If it were, it would stop being their build.
- **amy's own archives ship no licence file**, so the upstream MIT text at the same tag travels with
  it as `vendor/amy/<version>/LICENSE` (`packaging/amy-LICENSE.txt` is that copy).
- **A user's own amy wins.** `src/paths.ts` resolves `AMY_ROOT`, then the bundled copy, then `amy` on
  `PATH` — a copy you installed is a copy you chose, and the app says which one it is using.

## Bun

Compiled binaries embed the Bun runtime (https://bun.sh), MIT licensed, © Oven.

## Fonts

One face is bundled: **IM Fell English**, by Igino Marini, under the SIL Open Font License 1.1.
`public/im-fell-english.woff2` and `public/im-fell-english-italic.woff2` are the upstream Google
Fonts latin subsets, unmodified. The licence is `IM-FELL-ENGLISH-OFL.txt` at the repo root and
travels with them.

It is used for display only — headings, buttons and the label casing. Body text is a system
old-style serif stack, so no second download and nothing to license. Everything else uses system
font stacks only.
