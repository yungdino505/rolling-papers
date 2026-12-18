// The NIP-99 listing lane: what a marketplace needs, and what it silently drops.

import { describe, expect, test } from "bun:test";
import { merchListing, prepareBundle, type BundleDraft } from "../src/lane";

const HEX = "c8d4cb64dfbfacda6a4551703c560b71e370099f798397406c8e3246f4bf6c4d";

function listing(overrides: Partial<Record<string, string>> = {}, toggles = {}): BundleDraft {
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
          images: "https://example.com/a.jpg\nhttps://example.com/b.jpg",
          price: "25",
          currency: "USD",
          categories: "apparel\nmusic",
          status: "active",
          ...overrides,
        },
      },
    },
  };
}

describe("a valid listing", () => {
  test("emits the tags NIP-99 asks for", () => {
    const b = prepareBundle(merchListing, listing(), HEX);
    expect(b.errors).toEqual([]);
    const tags = b.events[0]!.tags;
    const get = (k: string) => tags.filter((t) => t[0] === k).map((t) => t[1]);

    expect(get("d")).toEqual(["example-chair"]);
    expect(get("title")).toEqual(["Example chair"]);
    expect(tags.find((t) => t[0] === "price")).toEqual(["price", "25", "USD"]);
    expect(get("image").length).toBe(2);
    expect(get("t")).toEqual(["apparel", "music"]);
    expect(get("status")).toEqual(["active"]);
  });

  test("two images become two tags, not one long one", () => {
    const b = prepareBundle(merchListing, listing(), HEX);
    expect(b.events[0]!.tags.filter((t) => t[0] === "image").map((t) => t[1])).toEqual([
      "https://example.com/a.jpg",
      "https://example.com/b.jpg",
    ]);
  });

  test("the shopstr category only appears when the switch is on", () => {
    const off = prepareBundle(merchListing, listing(), HEX).events[0]!.tags;
    expect(off.some((t) => t[0] === "t" && t[1] === "shopstr")).toBe(false);

    const on = prepareBundle(merchListing, listing({}, { shopstr: true }), HEX).events[0]!.tags;
    expect(on.some((t) => t[0] === "t" && t[1] === "shopstr")).toBe(true);
    // and it does not replace the owner's own categories
    expect(on.filter((t) => t[0] === "t" && t[1] !== "shopstr").length).toBe(2);
  });

  test("status is optional", () => {
    const b = prepareBundle(merchListing, listing({ status: "" }), HEX);
    expect(b.ok).toBe(true);
    expect(b.events[0]!.tags.some((t) => t[0] === "status")).toBe(false);
  });
});

describe("what a marketplace would quietly drop", () => {
  const cases: Array<[string, Partial<Record<string, string>>, string]> = [
    ["no image", { images: "" }, "images"],
    ["image without a scheme", { images: "example.com/a.jpg" }, "images"],
    ["price with a currency symbol", { price: "$25" }, "price"],
    ["zero price", { price: "0" }, "price"],
    ["currency that is a word", { currency: "dollars" }, "currency"],
    ["no listing id", { slug: "" }, "slug"],
    ["no title", { title: " " }, "title"],
  ];

  for (const [name, overrides, where] of cases) {
    test(name, () => {
      const b = prepareBundle(merchListing, listing(overrides), HEX);
      expect(b.ok).toBe(false);
      expect(b.errors.some((e) => e.where === where)).toBe(true);
    });
  }
});

describe("a listing that belongs to an episode", () => {
  const episode = {
    podcastGuid: "29d75661-fc75-4897-bf1a-1f85008266fb",
    itemGuid: "6dc7073f-16b3-4341-b10e-c90381413ab1",
  };

  function attached(overrides = {}): BundleDraft {
    const base = listing(overrides);
    return {
      context: episode,
      events: {
        listing: { ...base.events.listing!, attach: true },
        announcement: {
          enabled: true,
          attach: true,
          reference: true,
          fields: { body: "The record from this episode is for sale." },
        },
      },
    };
  }

  test("the listing carries the episode ids when attached", () => {
    const b = prepareBundle(merchListing, attached(), HEX);
    expect(b.errors).toEqual([]);
    const listingEvent = b.events.find((e) => e.id === "listing")!;
    expect(listingEvent.tags.filter((t) => t[0] === "i").map((t) => t[1])).toEqual([
      `podcast:guid:${episode.podcastGuid}`,
      `podcast:item:guid:${episode.itemGuid}`,
    ]);
  });

  test("the announcement is what lands in the thread, and it links the listing", () => {
    const b = prepareBundle(merchListing, attached(), HEX);
    const announcement = b.events.find((e) => e.id === "announcement")!;
    expect(announcement.kind).toBe(1);
    expect(announcement.tags.filter((t) => t[0] === "i").length).toBe(2);
    expect(announcement.tags.find((t) => t[0] === "a")?.[1]).toBe(`30402:${HEX}:example-chair`);
  });

  test("the listing is built before the announcement that links to it", () => {
    const b = prepareBundle(merchListing, attached(), HEX);
    expect(b.events.map((e) => e.id)).toEqual(["listing", "announcement"]);
  });

  test("attaching without the episode ids is refused at the tag layer", () => {
    const b = prepareBundle(merchListing, attached(), HEX);
    expect(b.ok).toBe(true);

    const broken = attached();
    broken.context = { podcastGuid: episode.podcastGuid };
    const check = prepareBundle(merchListing, broken, HEX);
    expect(check.ok).toBe(false);
    expect(check.errors.some((e) => e.where === "i")).toBe(true);
  });

  test("a plain shop item keeps no episode tags and no announcement", () => {
    const b = prepareBundle(merchListing, listing(), HEX);
    expect(b.events.find((e) => e.id === "listing")!.tags.some((t) => t[0] === "i")).toBe(false);
    expect(b.events.find((e) => e.id === "announcement")!.enabled).toBe(false);
  });
});

// Feed discovery: the parts that can be tested without the network.
import { appleShowId, rssHrefFromHtml, stripJsonNoise } from "../src/discover";

describe("feed discovery", () => {
  test("finds the feed a page advertises, absolute or relative", () => {
    const absolute = '<link rel="alternate" type="application/rss+xml" href="https://www.example.com/rss/">';
    expect(rssHrefFromHtml(absolute, "https://example.com/")).toBe("https://www.example.com/rss/");
    const relative = '<link rel="alternate" type="application/rss+xml" title="x" href="/feed.xml">';
    expect(rssHrefFromHtml(relative, "https://example.com/show")).toBe("https://example.com/feed.xml");
  });

  test("returns nothing when the page does not advertise one", () => {
    expect(rssHrefFromHtml("<html><body>hello</body></html>", "https://example.com")).toBeNull();
  });

  test("pulls the show id out of an Apple podcast URL", () => {
    expect(appleShowId(new URL("https://podcasts.apple.com/us/podcast/hot-wax-club/id1559484927"))).toBe("1559484927");
    expect(appleShowId(new URL("https://podcasts.apple.com/us/podcast/hot-wax-club/id1559484927?i=1000"))).toBe("1559484927");
    expect(appleShowId(new URL("https://example.com/id123"))).toBe("123");
  });

  test("tolerates the blank lines Apple puts before its JSON", () => {
    expect(stripJsonNoise('\n\n {"resultCount":0}')).toBe('{"resultCount":0}');
  });
});
