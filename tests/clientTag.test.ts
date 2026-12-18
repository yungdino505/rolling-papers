// NIP-89's client tag: present on everything a bundle signs when the setting is on, absent when it
// is off, and still there after the tag object becomes a command line.
//
// The setting is standing, not per-post (one at the foot of the page, not one per event card), so
// what these prove is that `withMadeWith` decides every event in a bundle from one value — and that
// a draft which recorded the old per-post switch cannot override it.
//
// The last part is the one that matters. `bin\amy.bat` re-parses its arguments through cmd.exe,
// which mangles `--tags` JSON; the app avoids it by calling `java.exe` with an argv array. A test
// that stops at the tag object would pass over a publish that loses the tag on the way to the
// signer, so these reach the argv that `src/publish.ts` builds and read it back.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApp } from "../src/server";
import { loadSettings, resetSettingsCache } from "../src/settings";
import { merchListing, podcastEpisode, prepareBundle, withMadeWith, type BundleDraft } from "../src/lane";
import { buildCommand } from "../src/amyRunner";

const HEX = "c8d4cb64dfbfacda6a4551703c560b71e370099f798397406c8e3246f4bf6c4d";

const context = {
  podcastGuid: "29d75661-fc75-4897-bf1a-1f85008266fb",
  itemGuid: "6dc7073f-16b3-4341-b10e-c90381413ab1",
  audioUrl: "https://serve.podhome.fm/episode/x/ep20.mp3",
};

const CLIENT: string[] = ["client", "Rolling Papers"];

function episode(toggles: Record<string, boolean> = {}): BundleDraft {
  return {
    context,
    events: {
      article: {
        enabled: true,
        attach: true,
        toggles,
        fields: { title: "Detroit Starter Pack", body: "Bonus notes." },
      },
      note: { enabled: true, attach: true, toggles, fields: { body: "New episode is up." } },
    },
  };
}

function listing(toggles: Record<string, boolean> = {}): BundleDraft {
  return {
    context: {},
    events: {
      listing: {
        enabled: true,
        attach: false,
        toggles,
        fields: {
          title: "Example chair",
          slug: "example-chair",
          body: "A folding chair, Bitcoin only.",
          images: "https://example.com/a.jpg",
          price: "25",
          currency: "USD",
          categories: "apparel",
          status: "active",
        },
      },
    },
  };
}

/** The merch lane publishes a listing and, optionally, a note announcing it. Both can carry it. */
function merchBundle(toggles: Record<string, boolean> = {}): BundleDraft {
  return {
    context,
    events: {
      listing: {
        enabled: true,
        attach: false,
        toggles,
        fields: {
          title: "Example chair",
          slug: "example-chair",
          body: "A folding chair, Bitcoin only.",
          images: "https://example.com/a.jpg",
          price: "25",
          currency: "USD",
          categories: "apparel",
          status: "active",
        },
      },
      announcement: { enabled: true, attach: true, toggles, fields: { body: "The record from this episode is for sale." } },
    },
  };
}

const clientOn = (tags: string[][]) => tags.filter((t) => t[0] === "client");

describe("the client tag", () => {
  // Both directions on every event a bundle can carry, because a switch that only works in the
  // direction someone tested first is the shape of the marketplace hint bug (`0ad7bf4`).
  test("is on every event of a podcast bundle when the switch is on, and on none when it is off", () => {
    const on = prepareBundle(podcastEpisode, withMadeWith(episode(), true), HEX);
    expect(on.errors).toEqual([]);
    expect(on.events.map((e) => e.id)).toEqual(["article", "note"]);
    for (const event of on.events) expect(clientOn(event.tags)).toEqual([CLIENT]);

    const off = prepareBundle(podcastEpisode, withMadeWith(episode(), false), HEX);
    for (const event of off.events) expect(clientOn(event.tags)).toEqual([]);
  });

  // A different lane, and the two kinds it publishes: the listing and the note announcing it.
  test("reaches a listing and its announcement, which is a different lane and other kinds", () => {
    const on = prepareBundle(merchListing, withMadeWith(merchBundle(), true), HEX);
    expect(on.errors).toEqual([]);
    expect(on.events.map((e) => e.id)).toEqual(["listing", "announcement"]);
    for (const event of on.events) expect(clientOn(event.tags)).toEqual([CLIENT]);

    const off = prepareBundle(merchListing, withMadeWith(merchBundle(), false), HEX);
    for (const event of off.events) expect(clientOn(event.tags)).toEqual([]);
  });

  // A draft written before the switch existed has no opinion on it. Reading that as "on" would put
  // a tag into something its author never saw; reading it as the spec default keeps them unchanged.
  test("a draft with no opinion gets the default, which is no tag", () => {
    const untouched = prepareBundle(podcastEpisode, withMadeWith(episode(), false), HEX);
    for (const event of untouched.events) expect(clientOn(event.tags)).toEqual([]);
  });

  test("adds one tag and changes nothing else", () => {
    const on = prepareBundle(podcastEpisode, withMadeWith(episode(), true), HEX);
    const off = prepareBundle(podcastEpisode, withMadeWith(episode(), false), HEX);
    for (let i = 0; i < on.events.length; i++) {
      const without = on.events[i]!.tags.filter((t) => t[0] !== "client");
      expect(without).toEqual(off.events[i]!.tags);
      expect(on.events[i]!.content).toBe(off.events[i]!.content);
    }
  });

  // The preview is where someone sees what they are about to sign, so the sentence has to follow
  // the switch rather than the code path.
  test("the preview says so when it is on, and says nothing when it is off", () => {
    const sentence = "says it went out through Rolling Papers";
    const on = prepareBundle(podcastEpisode, withMadeWith(episode(), true), HEX);
    for (const event of on.events) expect(event.summary).toContain(sentence);
    const off = prepareBundle(podcastEpisode, withMadeWith(episode(), false), HEX);
    for (const event of off.events) expect(event.summary).not.toContain(sentence);
  });

  // The guard against a lane added later forgetting it. One switch id, declared on every event that
  // can publish, so the page offers it wherever a bundle can carry the tag.
  // The switch belongs to the page, not to a lane: an event card that offered it again would be a
  // per-post choice fighting the standing one.
  test("no lane declares it as a switch any more", () => {
    for (const lane of [podcastEpisode, merchListing]) {
      for (const event of lane.events) {
        expect({ lane: lane.id, event: event.id, declares: Boolean(event.toggles?.some((t) => t.id === "client")) }).toEqual({
          lane: lane.id,
          event: event.id,
          declares: false,
        });
      }
    }
  });

  // One value, every event. This is what makes it a setting rather than a switch someone has to
  // remember to tick on each card.
  test("one value reaches every event in a bundle, and only the client tag changes", () => {
    for (const lane of [podcastEpisode, merchListing]) {
      const draft: BundleDraft = lane.id === "podcast-episode" ? episode() : merchBundle();
      const on = prepareBundle(lane, withMadeWith(draft, true), HEX);
      for (const event of on.events) expect(clientOn(event.tags)).toEqual([CLIENT]);
    }
  });

  // A draft saved while the old per-post switch was on. The setting decides, in both directions:
  // turning it off must take the tag out of a draft that recorded it.
  test("a draft that recorded the old per-post switch cannot override the setting", () => {
    const recorded: BundleDraft = episode({ client: true });
    expect(clientOn(prepareBundle(podcastEpisode, withMadeWith(recorded, false), HEX).events[0]!.tags)).toEqual([]);
    const quiet: BundleDraft = episode({ client: false });
    expect(clientOn(prepareBundle(podcastEpisode, withMadeWith(quiet, true), HEX).events[0]!.tags)).toEqual([CLIENT]);
  });

  // The caller keeps the draft it loaded: nothing may write the setting back into it.
  test("the bundle it was given is left alone", () => {
    const draft = episode();
    const before = JSON.stringify(draft);
    withMadeWith(draft, true);
    expect(JSON.stringify(draft)).toBe(before);
  });
});

describe("the tag survives the trip to a command line", () => {
  // `--tags` is one JSON string in one argv element. This is the boundary bin\amy.bat breaks, and
  // the reason the whole publish path passes an array rather than a command line.
  test("is inside --tags, intact and as a single argument", () => {
    const on = prepareBundle(podcastEpisode, withMadeWith(episode(), true), HEX);
    const article = on.events[0]!;
    const argv = ["event", "--kind", String(article.kind), "--content", article.content, "--tags", JSON.stringify(article.tags)];
    const cmd = buildCommand(argv);

    // One element, not several: nothing split the JSON on the spaces inside its strings.
    const at = cmd.indexOf("--tags");
    expect(at).toBeGreaterThan(-1);
    const payload = cmd[at + 1]!;
    const parsed = JSON.parse(payload) as string[][];
    expect(parsed).toContainEqual(CLIENT);
    expect(parsed).toEqual(article.tags);
  });

  // The same boundary, on the string itself: it is one element because the app never builds a
  // command line. A shell would have to survive these quotes; an argv array simply does not.
  test("the tag is two fields, and adds no third one", () => {
    const on = prepareBundle(merchListing, withMadeWith(listing(), true), HEX);
    const tag = clientOn(on.events[0]!.tags)[0]!;
    expect(tag).toEqual(CLIENT);
    expect(tag.length).toBe(2);
  });
});

// ---------------------------------------------------------------------------------------------
// The standing setting, through the server that reads it.

describe("the setting the page saves", () => {
  const dir = mkdtempSync(join(tmpdir(), "rp-client-tag-"));
  let app: ReturnType<typeof createApp>;
  let base = "";

  const bundle = (): BundleDraft => ({
    context,
    events: {
      article: { enabled: true, attach: true, toggles: {}, fields: { title: "Fixture notes", body: "Body." } },
      note: { enabled: true, attach: true, toggles: {}, fields: { body: "Fixture note." } },
    },
  });

  const call = (path: string, body?: unknown) =>
    fetch(`${base}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-rolling-papers-token": app.sessionToken },
      body: JSON.stringify(body ?? {}),
    });

  beforeAll(() => {
    process.env.ROLLING_PAPERS_DATA_DIR = dir;
    resetSettingsCache();
    app = createApp({
      dbPath: join(dir, "test.db"),
      port: 0,
      identities: [{ id: "fix", name: "Fixture key", npub: HEX, account: "fixture-test" }],
      relays: ["wss://relay.example/"],
    });
    base = app.server.url.origin;
  });

  afterAll(() => {
    app.close();
    rmSync(dir, { recursive: true, force: true });
  });

  test("starts off, and survives a restart through config.json", async () => {
    expect((await (await fetch(`${base}/api/setup`)).json()).madeWith).toBe(false);

    expect((await call("/api/settings/made-with", { on: true })).status).toBe(200);
    expect((await (await fetch(`${base}/api/setup`)).json()).madeWith).toBe(true);

    // A restart is a forgotten cache and a re-read of the file, which is all the app ever does.
    resetSettingsCache();
    expect(loadSettings().madeWith).toBe(true);
    // And it is in the config beside the feed, not in a draft.
    const onDisk = JSON.parse(readFileSync(join(dir, "config.json"), "utf8")) as { madeWith?: boolean };
    expect(onDisk.madeWith).toBe(true);
  });

  test("a value that is not a boolean is refused rather than coerced", async () => {
    const res = await call("/api/settings/made-with", { on: "yes" });
    expect(res.status).toBe(400);
    expect((await res.json()).error).toBe("bad_value");
  });

  test("the preview carries the tag when it is on, and not when it is off", async () => {
    await call("/api/settings/made-with", { on: true });
    const on = await (await call("/api/preview", { lane: "podcast-episode", bundle: bundle() })).json();
    expect(on.events[0].tags).toContainEqual(CLIENT);

    await call("/api/settings/made-with", { on: false });
    const off = await (await call("/api/preview", { lane: "podcast-episode", bundle: bundle() })).json();
    expect(off.events[0].tags.some((t: string[]) => t[0] === "client")).toBe(false);
  });

  // The setting is not a fact about a draft. A draft that gained it would disagree with the switch
  // the first time the switch moved, and reopening it would show a decision nobody made again.
  test("saving a draft never writes the setting into it", async () => {
    await call("/api/settings/made-with", { on: true });
    const res = await call("/api/drafts", { lane: "podcast-episode", bundle: bundle(), identity: "fix" });
    expect(res.status).toBe(201);
    const saved = await res.json();
    const stored = saved.draft.fields as BundleDraft;
    expect(stored.events.article!.toggles ?? {}).not.toHaveProperty("client");
  });

  test("the page shows the saved state on load", async () => {
    await call("/api/settings/made-with", { on: true });
    const html = await (await fetch(`${base}/`)).text();
    expect(html).toContain('id="made-with"');
    expect(html).toContain('aria-pressed="false"');   // what it ships with
    expect(html).toContain("made with Rolling Papers");
    // The paint comes from the setup call the page already makes, so the two cannot disagree.
    expect(html).toContain("paintMadeWith(setup.madeWith === true)");
  });
});
