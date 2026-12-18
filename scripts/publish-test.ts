// T3 evidence — publish one marked kind 1 and report per-relay truth.
//
// Acceptance check (V2 handoff): one live relay + one dead relay reports two different
// results, not one boolean.
//
// Two things this script exists to record, both found the hard way:
//   1. `amy event --relay …` is documented in amy 1.22.0's own help text and rejected by its
//      parser ("unknown flag: --relay"). Relay targeting lives on `publish`, so the flow is
//      always: sign with `event`, then `publish` the signed event from stdin.
//   2. `publish` has no `--timeout` flag either (also documented, also rejected).
//
// The run is idempotent: it reuses out/ev.json if present, so re-running reports on the same
// event instead of minting another note. Pass --new to sign a fresh one.
//
// Run: bun run publish-test

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { AMY_VERSION, runAmy } from "../src/amyRunner";

const ACCOUNT = process.env.AMY_FIXTURE_ACCOUNT ?? "fixture-test";
const OUT_DIR = join(import.meta.dir, "..", "out");
const EVENT_FILE = join(OUT_DIR, "ev.json");

const LIVE = "wss://relay.primal.net/";
const SECOND_LIVE = "wss://nos.lol/";
const DEAD = "wss://relay-does-not-exist.invalid/";

// Test content must never describe the project or what it is for: these events are public
// and permanent-ish. Keep it meaningless on purpose.
const content = "spooky test";

type SignResult = { event: { id: string; pubkey: string; kind: number; tags: string[][] } };
type PublishResult = {
  event_id?: string;
  kind?: number;
  published_to?: string[];
  rejected_by?: Array<{ relay: string; reason: string }>;
};

mkdirSync(OUT_DIR, { recursive: true });

let event: SignResult["event"];
if (existsSync(EVENT_FILE) && !process.argv.includes("--new")) {
  event = (JSON.parse(readFileSync(EVENT_FILE, "utf8")) as SignResult["event"]);
  console.log(`reusing ${EVENT_FILE}`);
} else {
  const signed = await runAmy({
    account: ACCOUNT,
    flags: ["--secret-backend", "plaintext"],
    argv: [
      "event",
      "--kind",
      "1",
      "--content",
      content,
      "--tags",
      JSON.stringify([["t", "amy-smoketest"]]),
    ],
  });
  const payload = signed.json as SignResult | null;
  if (signed.code !== 0 || !payload?.event) {
    console.error("FAIL  signing failed", signed.stderr || signed.stdout);
    process.exit(1);
  }
  event = payload.event;
  writeFileSync(EVENT_FILE, JSON.stringify(event));
  console.log(`signed a new note: ${event.id}`);
}

const eventJson = JSON.stringify(event);

async function publish(relays: string[]): Promise<PublishResult | null> {
  const res = await runAmy({
    account: ACCOUNT,
    flags: ["--secret-backend", "plaintext"],
    argv: ["publish", "-", "--relay", relays.join(",")],
    stdin: eventJson,
  });
  const payload = res.json as PublishResult | null;
  console.log(`\nrelays: ${relays.join(" , ")}`);
  console.log(`exit:   ${res.code}`);
  console.log(`result: ${JSON.stringify(payload)}`);
  return payload;
}

console.log(`amy ${AMY_VERSION} · account ${ACCOUNT} · event ${event.id}`);

// The acceptance case: one relay that works, one that cannot answer. The report must disagree
// with itself, per relay, with a reason.
const mixed = await publish([LIVE, DEAD]);

// The ordinary case: two live relays, both should land.
const both = await publish([LIVE, SECOND_LIVE]);

// An OK means "accepted"; a fetch means "stored". Check the stronger one.
const back = await runAmy({ argv: ["fetch", "--id", event.id, "--relay", LIVE] });
const stored = back.stdout.includes(event.id);
console.log(`\nfetch by id from ${LIVE}: ${stored ? "FOUND" : "NOT FOUND"}`);

const nevent = await runAmy({
  argv: ["encode", "nevent", event.id, "--author", event.pubkey, "--kind", "1", "--relay", LIVE],
});
const neventStr =
  ((nevent.json as { nevent?: string } | null)?.nevent) ?? nevent.stdout.trim();
console.log(`nevent: ${neventStr}`);

writeFileSync(
  join(OUT_DIR, "publish-test.json"),
  JSON.stringify({ at: new Date().toISOString(), event, mixed, both, stored, nevent: neventStr }, null, 2),
);

const mixedOk =
  (mixed?.published_to?.length ?? 0) === 1 && (mixed?.rejected_by?.length ?? 0) === 1;
const bothOk = (both?.published_to?.length ?? 0) === 2;

console.log(
  `\n${mixedOk && bothOk && stored ? "PASS" : "FAIL"}  per-relay reporting: ` +
    `mixed=${mixedOk ? "ok" : "wrong"} both=${bothOk ? "ok" : "wrong"} stored=${stored}`,
);
process.exit(mixedOk && bothOk && stored ? 0 : 1);
