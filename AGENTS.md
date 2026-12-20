# AGENTS.md — Rolling Papers

A local desktop outbox for a podcast: drafts stay on the machine and are published to the Nostr relays
the user chooses. This repository is **public** and its history is permanent.

## Two repositories — read this first

| repo | what it is |
| --- | --- |
| `yungdino505/rolling-papers` | **this one.** Public, orphan history, two commits at the time of writing |
| `yungdino505/rolling-papers-archive` | private. The 139-commit development history, the design log and `OUTSTANDING.md` |

**Nothing from the archive may be pushed here**, and no branch carrying that history may be added. A
push to a public repository is the one operation in this project that cannot be undone.

`scripts/hooks/pre-push` enforces it: it allows `main` only, refuses a non-fast-forward, and refuses a
branch that does not descend from the public root commit. If it fires, that is the rule working — do not
work around it, and do not use `--no-verify` on a push.

## Stack and commands

- Bun 1.4.5, TypeScript, no build step for the app — the page is inlined at server start.
- Run it: `bun run dev` → http://127.0.0.1:8787
- Test it: `bun test` — the whole suite. **This is the check that decides whether work is done.** The
  count is in its own output: read it, and read the number of files, because a fresh worktree that
  ran a third of the suite and passed is the failure this line has already caught once.
- Package it: `bun run dist`, then `sh scripts/verify-release.sh out/dist/*.tar.gz`

## Ground rules

1. **`bun test` decides.** Never report done without it, and say which check ran and what it printed.
2. **One feature per turn.** Small turns are reviewable.
3. **Write the test with the feature.** If it cannot be tested, say so before building it.
4. **Never add a dependency without asking**, and say what it costs in size and supply-chain risk.
5. **Never read, write or print secrets.** No `.env`, no keys, no tokens.
6. **Stay inside this repo.** Do not touch global config or the machine's setup.
7. **Finish requested changes on GitHub.** Commit and push a requested change to the intended repository
   unless asked to keep it local. The pre-push guard still decides what may be published; never bypass it or
   push somewhere else to get around it.
8. **Restate the plan before you build**, and write no code until it is confirmed.
9. **No names.** Not the owner's, not yours. No real names, handles, addresses or emails in code,
   comments, fixtures, commit messages or placeholders. Use `<placeholder>`.
10. **When you are unsure, stop and ask one question.** A wrong guess costs more than the question.

## Commit messages

A commit message is published the moment it lands and survives every later rewrite of the tree.

- The subject says **what changed and why it matters**, one line. Not the decision behind it.
- **Never put the conversation in the commit.** No quotes, no chat phrasing, no design reasoning, no
  note about how the work felt. That belongs in the issue, in a doc, or nowhere.
- The body carries what a stranger needs: what moved, what deliberately did not, the number that was
  checked, what is still unproven.
- **Art lands once per release, in one commit.** Passes stay local.

## Prose, and the owner's wording

`README.md`, `docs/*.md` and `packaging/*.txt` are the places a reader meets this project in words
instead of code, and they are the only files here that a test cannot judge.

When the wording in them came from the project's owner, **his text is the source.** Keep it, and
before anything lands, diff what you are about to commit against what he wrote. Two failures this
exists for, both of which happened:

- His paragraph replaced an older one, and the older one's opening clause came along with it. Nothing
  looked edited; the result simply carried an opinion he did not hold.
- A sentence he wrote was due to land an hour after a change elsewhere in the same file made it
  false. The right move was to say which half could no longer ship, not to improve it quietly.

Report every change that is not mechanical. A wrapped line, an indent or a list marker is mechanical.
A swapped word, a moved clause, an added hedge, a cut sentence or a strengthened claim is not. When
none were made, the commit body says **"your wording, unchanged"**, because that sentence is the
receipt and it is what a reviewer of a prose commit is reading for.

`scripts/hooks/pre-push` prints the prose files in a push and never refuses it. `scripts/prose-check.ts`
holds the list. The rule in full, with the signals that mean the wording matters, is the workspace
guide `GUIDES/WORDING_FIDELITY.md` (private workspace, not this repository).

## The blocklist

Two files, and only one of them is tracked. `scripts/banned-terms.txt` is a stub that declares how many
entries the real list should hold; `scripts/release-terms.local.txt` holds the hashes and is gitignored,
because a published list of 16-hex prefixes of guessable words is a confirmation oracle.

**A fresh clone checks nothing until you seed it.** Copy the local list from a checkout that has one. A
clone that is short of the declared count fails the suite and refuses the push, with a sentence that
says so, rather than passing against a list it believes is complete.

The list covers names of people and of working agents, and it is enforced on three surfaces: every
tracked file, the archive when one is built, and **every commit message and git identity in a push**.
Commit messages are read by `scripts/message-scan.ts` from the pre-push hook, never by eye alone. The
git identity is additionally pinned: only the identities this repo publishes under are accepted, so a
name that is not on the list yet is still refused. A rebase keeps the identity a commit was written
under, so one rebased from another machine is refused until that identity is added to the pinned set.

## Deliberately not here

`OUTSTANDING.md`, and the method paragraph in `docs/DESIGN.md`. The development history and the design
log live in the private archive. Do not copy them in, and do not describe their contents here.

## Reporting

- Say which check passed and paste the actual output.
- If a test fails, say which one first, before proposing a fix.
- Never estimate progress in percent. Name what works and what does not.
- **A blocker names one of three things: a permission you lack, a fact that will not move, or a decision
  that is the owner's.** A note or a log line that describes the past is none of those.
