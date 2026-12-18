// End-to-end through the real path, without publishing: build a bundle, sign both events with
// the throwaway key, and check each signature with amy verify.
//
// This is the same code the server runs for a publish request; only the relay step is missing.
// NONASCII=1 puts an em dash in the note, which exercises the encoding guard in src/verify.ts.
// Run: bun run sign-draft

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { podcastEpisode, type BundleDraft } from "../src/lane";
import { prepareBundle, signEvent } from "../src/publish";
import { pubkeyHexFor } from "../src/identity";
import { AMY_VERSION, runAmy } from "../src/amyRunner";

const ACCOUNT = process.env.AMY_FIXTURE_ACCOUNT ?? "fixture-test";
// Whose fixture account signs this. Not in the repo on purpose: an npub is an address, and an
// address committed to a public place outlives the reason it was put there.
const NPUB = process.env.FIXTURE_NPUB ?? "";
if (!NPUB) {
  console.error("set FIXTURE_NPUB to the npub of the fixture account that signs this draft");
  process.exit(2);
}
const OUT_DIR = join(import.meta.dir, "..", "out");

const bundle: BundleDraft = {
  context: {
    podcastGuid: "29d75661-fc75-4897-bf1a-1f85008266fb",
    itemGuid: "6dc7073f-16b3-4341-b10e-c90381413ab1",
    audioUrl: "https://serve.podhome.fm/episode/x/ep20.mp3",
  },
  events: {
    article: {
      enabled: true,
      attach: true,
      fields: { title: "Detroit Starter Pack", body: "Bonus notes and links." },
    },
    note: {
      enabled: true,
      attach: true,
      reference: true,
      fields: {
        body: process.env.NONASCII
          ? "New episode is up — show notes in the article."
          : "New episode is up - show notes in the article.",
      },
    },
  },
};

console.log(`amy ${AMY_VERSION} · lane ${podcastEpisode.id} v${podcastEpisode.conventionsVersion}`);

const hex = await pubkeyHexFor(NPUB);
const prepared = prepareBundle(podcastEpisode, bundle, hex);
if (!prepared.ok) {
  console.error("FAIL  bundle rejected:");
  for (const e of prepared.errors) console.error(`  - [${e.event ?? "bundle"} · ${e.where}] ${e.message}`);
  process.exit(1);
}

mkdirSync(OUT_DIR, { recursive: true });
const opts = { lane: podcastEpisode, bundle, account: ACCOUNT, pubkeyHex: hex, relays: [], flags: ["--secret-backend", "plaintext"] };

for (const built of prepared.events) {
  if (!built.enabled) continue;
  const signed = await signEvent(opts, built);
  if (!signed.ok) {
    console.error(`FAIL  ${built.id}:`, signed.errors);
    process.exit(1);
  }
  const event = signed.event!;
  const file = join(OUT_DIR, `bundle-${built.id}.json`);
  writeFileSync(file, JSON.stringify(event, null, 2));

  const verified = await runAmy({ argv: ["verify", "-"], stdin: JSON.stringify(event) });
  if (verified.code !== 0) {
    console.error(`FAIL  ${built.id} failed verification`, verified.stderr);
    process.exit(1);
  }

  console.log(`\n${built.label} (kind ${built.kind})`);
  console.log(`  tags:   ${event.tags.map((t) => t[0]).join(" ")}`);
  if (built.summary.length) for (const line of built.summary) console.log(`  · ${line}`);
  console.log(`  id:     ${event.id.slice(0, 16)}…`);
  console.log(`  verify: ${JSON.stringify(verified.json)}`);
  console.log(`  wrote:  ${file}`);
}

console.log("\nPASS  bundle validated, both events signed and verified (nothing published)");
