// NIP-89's client tag: present on everything in a bundle when the switch is on, absent when it is
// off, and still there after the tag object becomes a command line.
//
// The last part is the one that matters. `bin\amy.bat` re-parses its arguments through cmd.exe,
// which mangles `--tags` JSON; the app avoids it by calling `java.exe` with an argv array. A test
// that stops at the tag object would pass over a publish that loses the tag on the way to the
// signer, so these reach the argv that `src/publish.ts` builds and read it back.

import { describe, expect, test } from "bun:test";
import { merchListing, podcastEpisode, prepareBundle, type BundleDraft } from "../src/lane";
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
    const on = prepareBundle(podcastEpisode, episode({ client: true }), HEX);
    expect(on.errors).toEqual([]);
    expect(on.events.map((e) => e.id)).toEqual(["article", "note"]);
    for (const event of on.events) expect(clientOn(event.tags)).toEqual([CLIENT]);

    const off = prepareBundle(podcastEpisode, episode({ client: false }), HEX);
    for (const event of off.events) expect(clientOn(event.tags)).toEqual([]);
  });

  // A different lane, and the two kinds it publishes: the listing and the note announcing it.
  test("reaches a listing and its announcement, which is a different lane and other kinds", () => {
    const on = prepareBundle(merchListing, merchBundle({ client: true }), HEX);
    expect(on.errors).toEqual([]);
    expect(on.events.map((e) => e.id)).toEqual(["listing", "announcement"]);
    for (const event of on.events) expect(clientOn(event.tags)).toEqual([CLIENT]);

    const off = prepareBundle(merchListing, merchBundle({ client: false }), HEX);
    for (const event of off.events) expect(clientOn(event.tags)).toEqual([]);
  });

  // A draft written before the switch existed has no opinion on it. Reading that as "on" would put
  // a tag into something its author never saw; reading it as the spec default keeps them unchanged.
  test("a draft with no opinion gets the default, which is no tag", () => {
    const untouched = prepareBundle(podcastEpisode, episode(), HEX);
    for (const event of untouched.events) expect(clientOn(event.tags)).toEqual([]);
  });

  test("adds one tag and changes nothing else", () => {
    const on = prepareBundle(podcastEpisode, episode({ client: true }), HEX);
    const off = prepareBundle(podcastEpisode, episode({ client: false }), HEX);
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
    const on = prepareBundle(podcastEpisode, episode({ client: true }), HEX);
    for (const event of on.events) expect(event.summary).toContain(sentence);
    const off = prepareBundle(podcastEpisode, episode({ client: false }), HEX);
    for (const event of off.events) expect(event.summary).not.toContain(sentence);
  });

  // The guard against a lane added later forgetting it. One switch id, declared on every event that
  // can publish, so the page offers it wherever a bundle can carry the tag.
  test("every event in every lane offers the switch, off by default", () => {
    for (const lane of [podcastEpisode, merchListing]) {
      for (const event of lane.events) {
        const toggle = event.toggles?.find((t) => t.id === "client");
        expect({ lane: lane.id, event: event.id, has: Boolean(toggle) }).toEqual({ lane: lane.id, event: event.id, has: true });
        expect(toggle!.defaultOn).toBe(false);
        expect(toggle!.label).toBe("say which app published this");
      }
    }
  });
});

describe("the tag survives the trip to a command line", () => {
  // `--tags` is one JSON string in one argv element. This is the boundary bin\amy.bat breaks, and
  // the reason the whole publish path passes an array rather than a command line.
  test("is inside --tags, intact and as a single argument", () => {
    const on = prepareBundle(podcastEpisode, episode({ client: true }), HEX);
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
    const on = prepareBundle(merchListing, listing({ client: true }), HEX);
    const tag = clientOn(on.events[0]!.tags)[0]!;
    expect(tag).toEqual(CLIENT);
    expect(tag.length).toBe(2);
  });
});
