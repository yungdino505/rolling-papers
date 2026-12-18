// T1 — sign a fixture offline.
//
// Acceptance check (from the V2 handoff): build the argv for a kind 30023 carrying NIP-73
// `i` tags, run it through the bundled amy, and have `amy verify` return valid.
// No relay, no real key, nothing published.
//
// The account used here is a throwaway (`--account fixture-test`, plaintext backend) whose key
// lands in %USERPROFILE%\.amy\fixture-test\. It is never the publishing account. Remove it with
//   amy --account fixture-test logoff --yes
//
// Run: bun run sign-fixture


import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { AMY_VERSION, runAmy } from "../src/amyRunner";

const ACCOUNT = process.env.AMY_FIXTURE_ACCOUNT ?? "fixture-test";
const OUT_DIR = join(import.meta.dir, "..", "out");
const OUT_FILE = join(OUT_DIR, "fixture-event.json");

// Built as data, serialized once. This is the whole reason the runner takes an argv array:
// no shell ever sees these quotes.
const tags = [
  ["d", "ep-fixture"],
  ["title", "Fixture: Detroit Starter Pack"],
  ["i", "podcast:guid:917393e3-1b1e-5cef-ace4-edaa54e1f810", "https://example.com/"],
  ["i", "podcast:item:guid:00000000-0000-0000-0000-000000000001"],
  ["t", "podcast"],
];

function fail(msg: string, extra?: unknown): never {
  console.error(`FAIL  ${msg}`);
  if (extra !== undefined) console.error(extra);
  process.exit(1);
}

console.log(`amy ${AMY_VERSION} · account ${ACCOUNT}`);

// 1. Make sure the throwaway account exists (idempotent — prints the same identity).
const init = await runAmy({
  account: ACCOUNT,
  flags: ["--secret-backend", "plaintext"],
  argv: ["init"],
});
if (init.code !== 0) fail("init failed", init.stderr || init.stdout);
const npub = /npub1[0-9a-z]+/.exec(init.stdout)?.[0] ?? "(npub not found)";
console.log(`identity: ${npub}`);

// 2. Sign a kind 30023 with the lane's tags.
const signed = await runAmy({
  account: ACCOUNT,
  flags: ["--secret-backend", "plaintext"],
  argv: [
    "event",
    "--kind",
    "30023",
    "--content",
    "Fixture body for the amy wrapper smoke test.",
    "--tags",
    JSON.stringify(tags),
  ],
});

if (signed.code !== 0) fail("event failed", signed.stderr || signed.stdout);

const payload = signed.json as { event?: Record<string, unknown>; published?: unknown } | null;
const event = payload?.event;
if (!event) fail("no event in amy's JSON output", signed.json ?? signed.stdout);

if (payload?.published !== false) {
  fail(`refusing to continue: amy reports published=${String(payload?.published)}`);
}

// 3. Assert the tags we asked for actually made it into the signed event.
const eventTags = (event.tags ?? []) as string[][];
for (const [name] of tags) {
  if (!eventTags.some((t) => t[0] === name)) fail(`signed event is missing a \`${name}\` tag`, eventTags);
}

// 4. Local signature check — amy verify, fed the bare event (not the wrapper object).
mkdirSync(OUT_DIR, { recursive: true });
writeFileSync(OUT_FILE, JSON.stringify(event, null, 2));

const verified = await runAmy({ argv: ["verify", "-"], stdin: JSON.stringify(event) });
if (verified.code !== 0) fail("amy verify rejected the event", verified.stderr || verified.stdout);

const v = verified.json as Record<string, unknown> | null;
console.log(`event:   ${String(event.id).slice(0, 16)}…  kind ${String(event.kind)}`);
console.log(`verify:  ${JSON.stringify(v)}`);
console.log(`written: ${OUT_FILE}`);
console.log("PASS  signed offline, tags intact, signature verified");
