// Scan the commit messages in a range for a blocked word, the way tests/privacy.test.ts scans a file.
//
// Nothing read commit messages before this. The pre-push hook printed the ones about to be published
// and left the reading to whoever pushed, and the person who wrote a message is the one least likely
// to notice a name in it. One did reach a public branch that way.
//
//   bun scripts/message-scan.ts 99f24d2..HEAD
//   bun scripts/message-scan.ts HEAD              every commit reachable from HEAD
//
// Reads the list through tests/blocklist.ts, the same loader the file scan uses, so the two cannot
// drift apart on how a word is hashed or which list files count.
//
// Prints the short commit and the line number, never the word: a scanner that echoes what it found
// puts the finding in a log, which is the thing being kept out.
//
// Exit 0 clean, 1 on a hit, 2 when nothing could be scanned — no list, no git, an unreadable range.
// An unreadable answer is never a pass.

import { spawnSync } from "node:child_process";
import { loadBlocklist, spellings, wordHash } from "../tests/blocklist";

/** Same shape the file scan tokenises with, so a message and a file agree on what a word is. */
const WORD = /[a-z][a-z'’-]{2,}/gi;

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

// \x1e between commits and \x1f between header and body: a message may contain any newline, and
// splitting on one would silently drop everything after the first paragraph.
const log = spawnSync("git", ["log", "--no-color", "--format=%x1e%H%x1f%B", range], {
  encoding: "utf8",
});

if (log.error || log.status !== 0) {
  const why = (log.stderr || "").trim().split("\n")[0] || "git log failed";
  console.error(`message scan: cannot read ${range}: ${why}`);
  process.exit(2);
}

let commits = 0;
let hits = 0;

for (const record of log.stdout.split("\x1e")) {
  if (!record.trim()) continue;
  const [sha, body = ""] = record.split("\x1f");
  if (!sha) continue;
  commits += 1;
  body.split("\n").forEach((line, index) => {
    for (const word of line.match(WORD) ?? []) {
      if (!spellings(word).some((form) => banned.has(wordHash(form)))) continue;
      hits += 1;
      console.log(`  ${sha.slice(0, 7)}  line ${index + 1} carries a blocked word`);
      return; // one hit per line is enough to send the reader there
    }
  });
}

if (hits > 0) {
  console.log(`== message scan: ${hits} blocked word(s) in ${commits} commit(s)`);
  process.exit(1);
}
console.log(`== message scan: ${commits} commit(s), no blocked word`);
