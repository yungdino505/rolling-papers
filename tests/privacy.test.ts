// This repo is public and its copy is permanent, so placeholder text and test fixtures are the
// easiest way to publish a name or a place nobody set out to publish.
//
// This test hashes every word in every tracked file and compares it against the hashes in
// scripts/banned-terms.txt. It fails with the file and line, never with the word — printing the
// word in CI output would undo the point of the blocklist.

import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, sep } from "node:path";

const ROOT = join(import.meta.dir, "..");
const RULES = join(ROOT, "scripts", "banned-terms.txt");

/** Directories that are build output, dependencies or scratch — never shipped, never scanned. */
const SKIP = new Set([".git", "node_modules", "out", "dist", "vendor", ".bun", "coverage", ".cache"]);const MAX_BYTES = 2 * 1024 * 1024;

function hashes(text: string): Set<string> {
  return new Set(
    text
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line.length > 0 && !line.startsWith("#")),
  );
}

function files(dir: string, found: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (SKIP.has(entry.name)) continue;
    if (entry.isDirectory()) {
      files(join(dir, entry.name), found);
      continue;
    }
    if (!entry.isFile()) continue;
    const path = join(dir, entry.name);
    if (statSync(path).size > MAX_BYTES) continue;
    found.push(path);
  }
  return found;
}

function wordHash(word: string): string {
  return createHash("sha256").update(word.toLowerCase()).digest("hex").slice(0, 16);
}

/**
 * Every spelling of a token that has to be checked, not just the one the regex happened to grab.
 *
 * Hashing whole tokens is not enough, and the gap is easy to miss: a blocked word in the possessive
 * is one token, "<word>'s", and its hash matches nothing. Punctuation and possessive endings are
 * stripped here as well, so the check is about the word, not about how it was typed.
 */
function spellings(word: string): string[] {
  const raw = word.toLowerCase();
  const bare = raw.replace(/[’']s$/, "").replace(/[^a-z0-9]/g, "");
  const pieces = bare.split(/[^a-z0-9]+/).filter(Boolean);
  return [...new Set([raw, bare, ...pieces])];
}

/** Words per line, so a hit can name a line number without quoting the text. */
function scan(file: string, banned: Set<string>): number[] {
  const bytes = readFileSync(file);
  // A NUL in the first block means binary: nothing to read as words.
  if (bytes.subarray(0, 4096).includes(0)) return [];
  const lines = bytes.toString("utf8").split("\n");
  const hits: number[] = [];
  lines.forEach((line, index) => {
    for (const word of line.match(/[a-z][a-z'’-]{2,}/gi) ?? []) {
      if (spellings(word).some((form) => banned.has(wordHash(form)))) {
        hits.push(index + 1);
        break;
      }
    }
  });
  return hits;
}

describe("nothing we would not publish", () => {
  // The tracked file is a stub; the real list is gitignored (a tracked list of prefixes of
// guessable words is a confirmation oracle). Read it when this clone has one.
const LOCAL_TERMS = join(ROOT, "scripts", "release-terms.local.txt");
const localTerms = existsSync(LOCAL_TERMS) ? readFileSync(LOCAL_TERMS, "utf8") : "";
const banned = hashes(readFileSync(RULES, "utf8") + "\n" + localTerms);

  test("the blocklist is hashes, not words", () => {
    for (const entry of banned) expect(entry).toMatch(/^[0-9a-f]{16}$/);
  });

  // An empty blocklist makes every test below it green while scanning nothing, so the size is a test
  // of its own rather than an assertion inside another one. It stays red on a fresh clone on purpose:
  // the words live in the gitignored list, and a clone without it cannot check anything. Skipping it
  // instead would hand every clone a privacy guard that reports success from an empty list.
  test("the blocklist loaded something", () => {
    if (banned.size === 0) {
      throw new Error(
        "privacy scan: 0 hashes loaded, nothing was checked. scripts/banned-terms.txt is a stub and " +
          "scripts/release-terms.local.txt is absent, so every file passed against an empty list. " +
          "Copy the real list in before trusting a green run here.",
      );
    }
  });

  // The property that test asserts, on a word nobody has: what the loader takes in, and what it must
  // never hand back. Checkable in any clone, with no real list and nothing to confirm by guessing.
  test("the loader keeps the hash and never the word", () => {
    const invented = "zzqqinvented";
    const loaded = hashes(`# a comment\n${wordHash(invented)}\n\n`);
    expect([...loaded]).toEqual([wordHash(invented)]);
    expect([...loaded].some((entry) => entry.includes(invented))).toBe(false);
  });

  // The two tests above make the loader's input and output honest in any clone. scan() is the piece
  // none of them reach without the real list: every other caller walks the repo and compares against a
  // blocklist, so on a fresh clone it returns [] for a reason that has nothing to do with the file.
  // This one is file in, line numbers out, on a word nobody has.
  test("the scan names the line a blocked word is on, and only that line", () => {
    const invented = "zzqqinvented";
    const banned = new Set([wordHash(invented)]);
    const dir = mkdtempSync(join(tmpdir(), "rp-scan-"));
    try {
      const file = join(dir, "sample.txt");
      writeFileSync(file, `first line\nwe say ${invented} here\nthird line\n`);
      expect(scan(file, banned)).toEqual([2]);
      writeFileSync(file, "ordinary words, nothing on the list\n");
      expect(scan(file, banned)).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("no tracked file carries a blocked word", () => {
    const offenders: string[] = [];
    for (const file of files(ROOT)) {
      for (const line of scan(file, banned)) {
        offenders.push(`${relative(ROOT, file).split(sep).join("/")}:${line}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  test("a possessive does not hide a blocked word", () => {    // The regression that motivated the spellings above: one token, punctuation on the end, a name
    // the blocklist already carried.
    const banned = new Set([wordHash("zzqqblocked")]);
    expect(spellings("zzqqblocked’s")).toContain("zzqqblocked");
    expect(spellings("zzqqblocked's").some((f) => banned.has(wordHash(f)))).toBe(true);
    expect(spellings("ZZQQBlocked’s").some((f) => banned.has(wordHash(f)))).toBe(true);
  });

  test("no real key address is committed", () => {
    // An npub is an address, not a secret, so this is not about leaking a key — it is about not
    // publishing somebody's identity, and not teaching the reader that addresses go in repos. Any
    // fixture that needs one writes it at the call site, short and obviously fake (`npub1fixture`),
    // or reads it from the environment. A real address is 63 characters of bech32; this catches
    // anything that long, and says nothing about which key it was.
    const address = /(?:npub1|nsec1)[02-9ac-hj-np-z]{40,}/g;
    const offenders: string[] = [];
    for (const file of files(ROOT)) {
      const bytes = readFileSync(file);
      if (bytes.subarray(0, 4096).includes(0)) continue;
      bytes
        .toString("utf8")
        .split("\n")
        .forEach((line, index) => {
          if (address.test(line)) offenders.push(`${relative(ROOT, file).split(sep).join("/")}:${index + 1}`);
          address.lastIndex = 0;
        });
    }
    expect(offenders).toEqual([]);
  });
});
