# Design

The decisions this app is built on, and why. If you are changing direction, change this file
first — most of the oddities below are load-bearing.

## What this is

An outbox-shaped publishing tool for one brand. **Read** happens when you connect; **write**
happens only when you publish. One SQLite file holds every draft and every published event.

## Decisions

1. **Local-first.** One SQLite file; no daemons, no open ports, no TLS.
2. **Drafts are the source of truth; signed events are build artifacts.** Re-rendering under
   future conventions must not mean reverse-engineering the past.
3. **Prefer addressable kinds** (30023, 30402) so a later fix is a revision under the same `d`,
   not a duplicate.
4. **NIP-73 `i` tags are the spine** of the podcast lane. A brand is a set of external content
   ids. The merch lane uses them only when a listing is attached to an episode. **An `i` always
   travels with its `k`** — the type of the id — because NIP-73 defines the two as a pair and a
   client that filters on `k = podcast:item:guid` cannot see an id tag alone. One rule in
   `lane.ts` emits both, so the pair cannot drift apart; `tests/lane.test.ts` asserts it on both
   lanes, attached and not.
5. **No feed, ever.** Only the owner's own events and things referencing them. A feed is how this
   kind of project dies.
6. **Signing is NIP-46 through amy — never a local nsec.** Paired once by QR with any NIP-46
   signer (Amber, Clave, nsec.app). The signer must be
   reachable at publish; that failure belongs on the compose screen, not at the deadline.
7. **Platform: local web app on 127.0.0.1, Windows-first, Bun + TypeScript, one process.** Desktop,
   because the two jobs differ. A phone is where you read, and where a thought is captured before it
   is gone; publishing from one suits what you find and send in the same breath. Here, the work
   itself is made somewhere else first, on whatever tools its maker chose, and this app sits on that
   machine as the final step to publishing on the protocol. No uploading the product to a phone or
   website stands between what you made and the relay.
8. **Harden the seams, not the surface.** Hard blocks on signing, publishing and deleting;
   deliberately rough on layout and copy.
9. **Verify by dogfooding** — open the profile in a real client rather than building a preview.
10. **The current episode is the iteration rhythm.**
11. **amy is pinned, and `--json` is the only output parsed.** Its human output has no shape
    promises.
12. **The UI is plain HTML and small JS**, no framework, and no logic in the view: the server
    decides what is valid, the page renders what it says.
13. **Relays follow the identity** — the publishing npub's NIP-65 write set, with a labelled
    fallback. Publishing where your followers don't read is how a note becomes invisible.
14. **Merch is NIP-99 (kind 30402), not NIP-15.** NIP-15 is marked unrecommended; NIP-99 is one
    addressable event, and community markets already read `30402`.
15. **Never trust the signer's output** — every signed event is re-hashed per NIP-01 and its text
    compared with what was asked for, before it can reach a relay. That includes *who* signed it:
    the event's `pubkey` must equal the selected identity's, or the publish is refused. A signer
    whose active account changed signs a valid event under a key nobody chose, and the id and
    content checks alone cannot see it.
16. **Multiple identities are first-class** — a name, an npub and the amy account that signs.
17. **Copy is a public artifact, so it is checked like one.** This repo is public and a commit is
    permanent, which makes placeholder text and test fixtures the easiest way to publish a name
    or a town without meaning to. `tests/privacy.test.ts` hashes every word in every tracked file
    against the sha256 prefixes in `scripts/banned-terms.txt`, and fails with the file and line,
    never with the word. The list holds hashes because a plaintext list of those words is the same
    leak it exists to prevent. Since 2026-12-14 the same test also runs as a `pre-commit` hook
    (`scripts/hooks/pre-commit`, installed by the `prepare` script): a rule you read is advice, a
    refusal is a gate. It is a guard, not a proof — `--no-verify` exists, a fresh clone has no
    hooks until `bun install` runs, and
    commit messages are not scanned.
18. **A first run belongs to whoever installed it.** No show, no brand and no house tag is baked in.
    Setup asks for a name and a feed, both defaults are neutral, and the only `t` tags a note
    carries are the topics its author typed. The constant `t` tag that used to live in the lanes
    was one installation's brand stamped onto every note anybody published.
19. **The masthead plate is an image.** One PNG serves all ten themes, and the light ones darken it to bronze. Nothing in the app depends on what it depicts: replacing it is one file and, if its shape changes, one width in `public/index.html`.
20. **Episode facts are required only when something is attached to the show.** A note with the
    podcast attachment switched off is a plain kind 1 — none of the show's ids reach it, they were
    a form rule with nothing behind them — so demanding a Podcast GUID, an Episode GUID and an
    Audio URL to publish it refused the one thing this app can do for someone with no show.
    Attaching still demands all three, and anything typed is still format-checked; the validator
    decides, per `prepareBundle`, from the bundle in hand rather than from the lane definition, so
    the compose screen keeps loading the feed for the people who do attach.
21. **A note has to survive a client that reads only the text.** An `i` tag is matched by a podcast
    client and invisible to every other one, so a note that only carried tags read as a bare
    sentence in Primal and Amethyst — a post with no context, which looks like the author talking to
    themselves. Since 2026-12-15 (conventions v3) the note therefore puts the episode's own page —
    the feed item's `<link>` — in its body, and the episode `i` tag carries NIP-73's optional URL
    hint. Both are texts a reader sees, so the switch that turns the link off is real: the app is
    not choosing what somebody's note says on their behalf. Two things fell out of this and are
    part of the decision. The lane's plain-English summary is a specification, so no summary may
    claim what a reader sees when only a tag carries it — the audio `r` rule used to say "links the
    audio at …" and nobody's client draws an `r` tag. And the compose preview now shows the built
    content, because a list of what the tags mean is not the same thing as the text a reader gets.
    A `bodyLine` rule was added to the lane schema for this: a tag rule whose value goes into the
    body, keeping the gating, the errors and the summary in one place rather than adding a second
    mechanism beside them.
22. **A picture where the render would have been** (conventions v4, 2026-12-15). Item 21 fixed a
    note everywhere except in the one client that files it: the episode page in the body draws a
    card in the timeline clients and was ignored in the podcast app's comment view, so the surface
    where the social layer actually lives was the surface where a note looked like nothing. An
    image URL in the body is drawn there — measured twice: once on a note carrying no podcast ids,
    and once on a note carrying them, which is the shape that ships (evidence log, Checks 3 and 4).
    So a note has an `image` field, and it is a body line placed before the page link: the reader
    sees what the thing is, then where to go.
    Three things about how it is built. It is a URL and never an upload, because this app hosts
    nothing. It is filled from the feed's `<itunes:image>` — the episode's own art first, the show's
    as the fallback — the moment an episode is picked, because the app already knows the answer and
    should not ask. And it is a field rather than a switch: clearing it is the control, and the
    preview below the card shows exactly what a reader gets either way, which is cheaper than a
    fourth checkbox and says the same thing. No summary line claims a preview: the picture draws in
    the app and is ignored on the podcast's website, and the sentence says only that the picture is
    there.

## Bundles, and why order matters

A publish is one or more events, each with its own body, included or excluded individually. They
are signed in `order`, and only published once every included event has a signature — a signing
failure cannot leave half a bundle on relays.

The order exists because a note may reference the article or listing: the address is
`kind:pubkey:d` and `d` only exists after that event is signed. Ask for the link while the target
is unticked and you get a named error, not a missing tag.

## Open questions

- Does a client render an `i`-tagged kind 1 under an episode, and what does it do with an `a` link
  to a 30402 listing?
- Do community markets show a listing with no `location`?
- Does `["t","shopstr"]` remain sufficient for Shopstr's cache?
- After a second podcast lane, does `src/lane.ts` still read as data rather than a framework?

## Parked, with conditions

- **Signing with a local key instead of a bunker.** amy supports `amy login <nsec|ncryptsec>`, so
  this is UI work, not architecture — but a bunker process can only *ask* for a signature, while
  a pasted key means the process holds a key. If built: ncryptsec only (never a raw nsec in a
  form), passphrase typed per session and never stored or logged, key handed to amy and dropped,
  and the UI says plainly that the app saw the secret once. The free alternative that keeps the
  vault property is telling people to run `amy login <ncryptsec>` in their own terminal.
- **"Break glass": publish without amy.** Needs a signer interface (`sign`, `publish`) above
  `amyRunner`, with an in-process JS implementation (nostr-tools for NIP-01/schnorr, NDK for a
  NIP-46 client). The panel must name the libraries and say that relay handling — retries,
  NIP-42 auth, per-relay reporting — becomes this process's job.
- Media upload (Blossom) and NIP-92 `imeta`; `location` on listings; NIP-15 stalls; checkout
  via market-spec 30405/30406; video kinds 34235/34236; an interactions inbox; more lanes.
