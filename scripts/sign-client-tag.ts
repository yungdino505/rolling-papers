// T7 — the client tag through the real signing path.
//
// Acceptance for the NIP-89 client tag: with the standing setting on, every event kind in a bundle
// signs with `["client", "Rolling Papers"]` attached; with it off, none does — including a draft
// that recorded the older per-post switch as on. The point of
// doing it here rather than in a unit test is the boundary: `binmy.bat` re-parses its arguments
// through cmd.exe and mangles `--tags` JSON, so a test that stops at the tag object passes over a
// publish that loses it. This goes through `signEvent`, which is the app's own path to the bundled
// `java.exe`, and then through `amy verify`.
//
// Offline: nothing is published (signEvent signs only, relays are not used), and the account is the
// throwaway the other scripts use (`--account fixture-test`, plaintext backend), never the
// publishing key. Run: bun run sign-client-tag
import { podcastEpisode, merchListing, prepareBundle, withMadeWith, type BundleDraft } from "../src/lane";
import { signEvent } from "../src/publish";
import { runAmy, AMY_VERSION } from "../src/amyRunner";

const ACCOUNT = "fixture-test";
const flags = ["--secret-backend", "plaintext"];
const HEX = /^[0-9a-f]{64}$/;

const who = await runAmy({ account: ACCOUNT, flags, argv: ["whoami"] });
const payload = who.json as { pubkey?: string; npub?: string } | null;
let hex = payload?.pubkey && HEX.test(payload.pubkey) ? payload.pubkey : "";
if (!hex && payload?.npub) {
  const decoded = await runAmy({ argv: ["decode", payload.npub] });
  hex = (decoded.json as { pubkey?: string } | null)?.pubkey ?? "";
}
if (!hex) {
  console.error("no hex pubkey for the fixture account", who.json, who.stderr);
  process.exit(1);
}
console.log(`amy ${AMY_VERSION} · account ${ACCOUNT} · pubkey ${hex.slice(0, 12)}…`);

const context = {
  podcastGuid: "29d75661-fc75-4897-bf1a-1f85008266fb",
  itemGuid: "6dc7073f-16b3-4341-b10e-c90381413ab1",
  audioUrl: "https://serve.podhome.fm/episode/x/ep20.mp3",
};

const cases: Array<{ lane: typeof podcastEpisode | typeof merchListing; draft: BundleDraft }> = [
  {
    lane: podcastEpisode,
    draft: {
      context,
      events: {
        article: { enabled: true, attach: true, fields: { title: "Fixture notes", body: "Fixture body for the client tag check." } },
        note: { enabled: true, attach: true, fields: { body: "Fixture note for the client tag check." } },
      },
    },
  },
  {
    lane: merchListing,
    draft: {
      context,
      events: {
        listing: {
          enabled: true,
          attach: false,
          fields: { title: "Fixture chair", slug: "fixture-chair", body: "A fixture, not for sale.", images: "https://example.com/a.jpg", price: "25", currency: "USD", categories: "fixture", status: "active" },
        },
        announcement: { enabled: true, attach: true, fields: { body: "Fixture announcement for the client tag check." } },
      },
    },
  },
];

let failures = 0;
for (const { lane, draft } of cases) {
  const built = prepareBundle(lane, withMadeWith(draft, true), hex);
  if (built.errors.length) {
    console.error("prepare failed", lane.id, built.errors);
    failures++;
    continue;
  }
  for (const ev of built.events) {
    const signed = await signEvent(
      { lane, bundle: draft, account: ACCOUNT, pubkeyHex: hex, relays: [], flags, madeWith: true },
      ev,
    );
    if (!signed.ok || !signed.event) {
      console.error(`FAIL ${lane.id}/${ev.id}: ${JSON.stringify(signed.errors)}`);
      failures++;
      continue;
    }
    const tags = signed.event.tags as string[][];
    const client = tags.filter((t) => t[0] === "client");
    const verified = await runAmy({ argv: ["verify", "-"], stdin: JSON.stringify(signed.event) });
    const valid = (verified.json as { valid?: boolean } | null)?.valid === true;
    const ok = client.length === 1 && client[0]!.length === 2 && client[0]![1] === "Rolling Papers" && valid;
    if (!ok) failures++;
    console.log(
      `${ok ? "PASS" : "FAIL"} ${lane.id}/${ev.id} kind ${ev.kind} · client ${JSON.stringify(client)} · amy verify ${valid} · id ${String(signed.event.id).slice(0, 12)}…`,
    );
  }
}

// And the other direction, on the harder input: a draft that recorded the old per-post switch as
// ON, published with the standing setting off. The setting decides, so the tag must not appear.
const offDraft: BundleDraft = {
  context,
  events: {
    article: { enabled: true, attach: true, toggles: { client: true }, fields: { title: "Fixture notes", body: "Fixture body for the client tag check." } },
    note: { enabled: true, attach: true, fields: { body: "Fixture note for the client tag check." } },
  },
};
const offBuilt = prepareBundle(podcastEpisode, withMadeWith(offDraft, false), hex);
const offSigned = await signEvent(
  { lane: podcastEpisode, bundle: offDraft, account: ACCOUNT, pubkeyHex: hex, relays: [], flags, madeWith: false },
  offBuilt.events[0]!,
);
const offTags = (offSigned.event?.tags ?? []) as string[][];
const offHas = offTags.some((t) => t[0] === "client");
console.log(`${offHas ? "FAIL" : "PASS"} setting off, draft recorded it on · client tags ${offHas ? "present" : "absent"}`);
if (offHas || !offSigned.ok) failures++;

console.log(failures === 0 ? "\nALL PASS — tag signed by the real amy, verified, absent when off" : `\n${failures} FAILED`);
process.exit(failures === 0 ? 0 : 1);
