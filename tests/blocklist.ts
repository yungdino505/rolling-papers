// The blocklist loader, in one place so that both scans read it the same way.
//
// This lived inside tests/privacy.test.ts until a second reader appeared. A copy of this file's
// hashing logic in a shell function is the kind of second implementation that drifts quietly: the
// list holds lowercase hashes, so the same word capitalised at the start of a sentence and carrying
// a possessive both miss a raw hash, and only `wordHash` plus `spellings` catches them.
//
// Not in src/: that tree is compiled into the archive, and a name list has no business there.

import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

export const ROOT = join(import.meta.dir, "..");
export const RULES = join(ROOT, "scripts", "banned-terms.txt");
export const LOCAL_TERMS = join(ROOT, "scripts", "release-terms.local.txt");

export function hashes(text: string): Set<string> {
  return new Set(
    text
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line.length > 0 && !line.startsWith("#")),
  );
}

export function wordHash(word: string): string {
  return createHash("sha256").update(word.toLowerCase()).digest("hex").slice(0, 16);
}

/**
 * Every spelling of a token that has to be checked, not just the one the regex happened to grab.
 *
 * Hashing whole tokens is not enough, and the gap is easy to miss: a blocked word in the possessive
 * is one token, "<word>'s", and its hash matches nothing. Punctuation and possessive endings are
 * stripped here as well, so the check is about the word, not about how it was typed.
 */
export function spellings(word: string): string[] {
  const raw = word.toLowerCase();
  const bare = raw.replace(/[’']s$/, "").replace(/[^a-z0-9]/g, "");
  const pieces = bare.split(/[^a-z0-9]+/).filter(Boolean);
  return [...new Set([raw, bare, ...pieces])];
}

/**
 * How many entries the tracked stub says the local list should hold.
 *
 * A count is not a confirmation oracle — it says nothing about which words are in the list — so unlike
 * the hashes it can be tracked. It turns "did anything load" into "did everything load": a clone
 * seeded from an older copy passes every check while missing whatever was added since.
 *
 * It is a floor, not an exact size: a clone with more entries passes, because people add words
 * locally. So it can only ever catch a list that is too short, never one that is too long.
 */
export function expectedEntries(root: string = ROOT): number | null {
  const tracked = join(root, "scripts", "banned-terms.txt");
  if (!existsSync(tracked)) return null;
  const found = readFileSync(tracked, "utf8").match(/^#\s*expected-entries:\s*(\d+)\s*$/m);
  return found ? Number(found[1]) : null;
}

/**
 * The tracked stub plus the gitignored list, exactly as the file scan reads them.
 *
 * Both files, because the tracked one is comments only: a reader that picks the wrong one of the
 * two passes everything forever and looks green doing it.
 */
export function loadBlocklist(root: string = ROOT): Set<string> {
  const tracked = join(root, "scripts", "banned-terms.txt");
  const local = join(root, "scripts", "release-terms.local.txt");
  const text =
    (existsSync(tracked) ? readFileSync(tracked, "utf8") : "") +
    "\n" +
    (existsSync(local) ? readFileSync(local, "utf8") : "");
  return hashes(text);
}
