// Scan the commit messages and the git identities in a range, the way tests/privacy.test.ts scans a file.
//
// Nothing read commit messages before this. The pre-push hook printed the ones about to be published
// and left the reading to whoever pushed, and the person who wrote a message is the one least likely
// to notice a name in it. One did reach a public branch that way.
//
//   bun scripts/message-scan.ts 99f24d2..HEAD
//   bun scripts/message-scan.ts HEAD              every commit reachable from HEAD
//
// Two surfaces, because both publish: the message text, and the author/committer identity that git
// writes into the commit header and GitHub shows on the page. The identity is checked twice over —
// every word of it against the blocklist, and the whole `Name <email>` against the identities this
// repo publishes under. A name that is not on the list yet is still refused by the second check, which
// is what makes this one depend on nothing a clone has to remember to seed.
//
// Reads the list through tests/blocklist.ts, the same loader the file scan uses, so the two cannot
// drift apart on how a word is hashed or which list files count.
//
// Prints the short commit and what is wrong with it, never the word and never the identity: a scanner
// that echoes what it found puts the finding in a log, which is the thing being kept out.
//
// Exit 0 clean, 1 on a hit, 2 when nothing could be scanned — no list, a list that is short of what the
// tracked stub declares, no git, an unreadable range. An unreadable answer is never a pass.

import { spawnSync } from "node:child_process";
import { expectedEntries, loadBlocklist, spellings, wordHash } from "../tests/blocklist";

/** Same shape the file scan tokenises with, so a message and a file agree on what a word is. */
const WORD = /[a-z][a-z'’-]{2,}/gi;

/**
 * The identities this repo publishes under: the project, and the account that owns it.
 *
 * Pinned rather than hashed because the failure this closes is an agent's name in `user.name`, which
 * no list will contain on the day it is added. A new identity here is a one-line change to this list.
 *
 * Both fields are checked against it, separately: `%an`/`%ae` and `%cn`/`%ce`. They differ more often
 * than people expect, because a rebase, a cherry-pick or `git am` re-commits with the original author
 * and the local committer. So a commit made on another machine under another `user.name` is refused
 * after being rebased here even when its message is clean, and it should be: the identity travelled
 * with the commit. The fix is to add that identity to this set, not `--reset-author`, which would put
 * the wrong name on the commit rather than the right one on the list.
 */
const PUBLISHED_IDENTITIES = new Set([
  "Rolling Papers <rolling-papers@users.noreply.github.com>",
  "yungdino505 <yungdino505@users.noreply.github.com>",
]);

const range = process.argv[2];
if (!range) {
  console.error("usage: bun scripts/message-scan.ts <range>");
  process.exit(2);
}

const banned = loadBlocklist();
if (banned.size === 0) {
  console.error(
    "message scan: 0 hashes loaded, nothing was checked. scripts/banned-terms.txt is a stub and " +
      "scripts/release-terms.local.txt is absent, so every message would pass against an empty list.",
  );
  process.exit(2);
}
const expected = expectedEntries();
// A floor, not an exact match: a clone with more entries passes, which is right for a list people add
// to locally. The count can therefore only catch a list that is too short, and it knows nothing about
// whether anyone else has run the seeding step.
if (expected !== null && banned.size < expected) {
  console.error(
    `message scan: ${banned.size} of the ${expected} hashes the tracked stub declares are loaded, so ` +
      "this clone is checking a smaller list than the repo has. Copy scripts/release-terms.local.txt " +
      "from a seeded checkout before publishing.",
  );
  process.exit(2);
}

// \x1e between commits and \x1f between fields: a message may contain any newline, and splitting on one
// would silently drop everything after the first paragraph.
const log = spawnSync(
  "git",
  ["log", "--no-color", "--format=%x1e%H%x1f%an%x1f%ae%x1f%cn%x1f%ce%x1f%B", range],
  { encoding: "utf8" },
);

if (log.error || log.status !== 0) {
  const why = (log.stderr || "").trim().split("\n")[0] || "git log failed";
  console.error(`message scan: cannot read ${range}: ${why}`);
  process.exit(2);
}

let commits = 0;
let hits = 0;

const flag = (sha: string, what: string) => {
  hits += 1;
  console.log(`  ${sha.slice(0, 7)}  ${what}`);
};

/** Words of an identity or a message line, hit against the list. */
const carriesBlockedWord = (text: string) =>
  (text.match(WORD) ?? []).some((word) =>
    spellings(word).some((form) => banned.has(wordHash(form))),
  );

for (const record of log.stdout.split("\x1e")) {
  if (!record.trim()) continue;
  const [sha, an = "", ae = "", cn = "", ce = "", ...rest] = record.split("\x1f");
  if (!sha) continue;
  commits += 1;
  const body = rest.join("\x1f");

  // The header surfaces. Printed without the value: the fix is to amend the commit, not to read the
  // name back out of a build log.
  for (const [field, name, email] of [
    ["author", an, ae],
    ["committer", cn, ce],
  ] as const) {
    const identity = `${name} <${email}>`;
    if (!PUBLISHED_IDENTITIES.has(identity)) {
      flag(sha, `${field} identity is not one this repo publishes under`);
    }
    if (carriesBlockedWord(`${name} ${email}`)) {
      flag(sha, `${field} identity carries a blocked word`);
    }
  }

  body.split("\n").forEach((line, index) => {
    if (carriesBlockedWord(line)) flag(sha, `message line ${index + 1} carries a blocked word`);
  });
}

if (hits > 0) {
  console.log(`== message scan: ${hits} problem(s) in ${commits} commit(s)`);
  process.exit(1);
}
console.log(`== message scan: ${commits} commit(s), no blocked word and no foreign identity`);
