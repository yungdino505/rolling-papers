// tests/privacy.test.ts scans the working tree. It cannot see a commit message, and a message is the
// part of a repo that cannot be corrected after it is public: a revert fixes the code, not the text
// that is already on somebody else's clone. So this checks the other half.
//
// Two things it refuses:
//   * a message that carries a word from scripts/banned-terms.txt — compared by hash, and it reports
//     the commit id rather than the word, for the same reason the blocklist is hashes;
//   * a message written about a person in the third person. A commit says what changed, not who
//     wanted it, so this is reported plainly.
//
//   bun scripts/history-scan.ts            # main..HEAD
//   bun scripts/history-scan.ts HEAD~40..HEAD
//
// Exit 1 with a list of commits to reword. Nothing is rewritten here; rewording is a deliberate act
// on a branch that has not been pushed.

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(import.meta.dir, "..");
const RULES = join(ROOT, "scripts", "banned-terms.txt");
const RANGE = process.argv[2] ?? "main..HEAD";

function wordHash(word: string): string {
  return createHash("sha256").update(word.toLowerCase()).digest("hex").slice(0, 16);
}

/** Same spellings rule as the tree scan: possessive endings and punctuation stripped too. */
function spellings(word: string): string[] {
  const raw = word.toLowerCase();
  const bare = raw.replace(/[’']s$/, "").replace(/[^a-z0-9]/g, "");
  return [...new Set([raw, bare])];
}

const banned = new Set(
  readFileSync(RULES, "utf8")
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => /^[0-9a-f]{16}$/.test(line)),
);

const log = Bun.spawnSync(
  ["git", "log", "--format=%h%x00%B%x01", RANGE],
  { cwd: ROOT, stdout: "pipe", stderr: "pipe" },
);
if (log.exitCode !== 0) {
  console.error(`git log ${RANGE} failed: ${log.stderr.toString().trim()}`);
  process.exit(2);
}

type Hit = { commit: string; kinds: string[] };
const hits: Hit[] = [];
const commits = log.stdout.toString("utf8").split("\x01").filter((c) => c.trim());

for (const record of commits) {
  const [commit, ...rest] = record.replace(/^\n/, "").split("\x00");
  const message = rest.join("\x00");
  const kinds: string[] = [];

  for (const word of message.match(/[a-z][a-z'’-]{2,}/gi) ?? []) {
    if (spellings(word).some((form) => banned.has(wordHash(form)))) {
      kinds.push("a blocked word");
      break;
    }
  }

  const pronouns = [...new Set(message.match(/\b(?:he|his|him)\b/gi) ?? [])];
  if (pronouns.length > 0) kinds.push(`third person (${pronouns.join(", ")})`);

  if (kinds.length > 0) hits.push({ commit, kinds });
}

if (hits.length > 0) {
  console.error(`${hits.length} of ${commits.length} commit messages in ${RANGE} would outlive a revert:\n`);
  for (const hit of hits) console.error(`  ${hit.commit}  carries ${hit.kinds.join(" and ")}`);
  console.error("\nReword them before this branch is pushed, not after.");
  process.exit(1);
}

console.log(`${commits.length} commit messages in ${RANGE}: no blocked word, no third person.`);
