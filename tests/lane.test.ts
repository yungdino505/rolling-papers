// The lane answers three questions: is this bundle valid, what exactly would be signed, and in
// what order. The last one matters because a note can only reference the article once the
// article's address exists.

import { describe, expect, test } from "bun:test";
import { merchListing, podcastEpisode, prepareBundle, addressOf, type BundleDraft } from "../src/lane";
import { encodeNaddr } from "./naddr";

const HEX = "c8d4cb64dfbfacda6a4551703c560b71e370099f798397406c8e3246f4bf6c4d";

const context = {
  podcastGuid: "29d75661-fc75-4897-bf1a-1f85008266fb",
  itemGuid: "6dc7073f-16b3-4341-b10e-c90381413ab1",
  audioUrl: "https://serve.podhome.fm/episode/x/ep20.mp3",
};

function bundle(overrides: Partial<BundleDraft["events"]> = {}): BundleDraft {
  return {
    context,
    events: {
      article: { enabled: true, attach: true, fields: { title: "Detroit Starter Pack", body: "Bonus notes." } },
      note: { enabled: true, attach: true, fields: { body: "New episode is up." } },
      ...overrides,
    },
  };
}

describe("a complete bundle", () => {
  test("validates, and both events carry the two episode ids", () => {
    const b = prepareBundle(podcastEpisode, bundle(), HEX);
    expect(b.errors).toEqual([]);
    expect(b.ok).toBe(true);
    for (const event of b.events) {
      const iTags = event.tags.filter((t) => t[0] === "i").map((t) => t[1]);
      expect(iTags).toContain(`podcast:guid:${context.podcastGuid}`);
      expect(iTags).toContain(`podcast:item:guid:${context.itemGuid}`);
    }
  });

  test("the article is built before the note", () => {
    const b = prepareBundle(podcastEpisode, bundle(), HEX);
    expect(b.events.map((e) => e.id)).toEqual(["article", "note"]);
  });

  test("the note can carry the article's address, which only exists after the article", () => {
    const b = prepareBundle(
      podcastEpisode,
      bundle({ note: { enabled: true, attach: true, reference: true, fields: { body: "New episode, with notes." } } }),
      HEX,
    );
    expect(b.ok).toBe(true);
    const note = b.events.find((e) => e.id === "note")!;
    const address = addressOf(30023, HEX, `episode:${context.itemGuid}`);
    expect(note.tags.find((t) => t[0] === "a")?.[1]).toBe(address);
    expect(note.summary.join(" | ")).toContain("links to the article");
  });

  test("asking for the address when the article is excluded is an error, not a missing tag", () => {
    const b = prepareBundle(
      podcastEpisode,
      bundle({
        article: { enabled: false, attach: true, fields: { title: "x", body: "y" } },
        note: { enabled: true, attach: true, reference: true, fields: { body: "hello" } },
      }),
      HEX,
    );
    expect(b.ok).toBe(false);
    expect(b.errors.some((e) => e.where === "a")).toBe(true);
    // The reference's label is what a reader sees, not a verb. This sentence used to splice one in
    // and read "cannot link the note to the article"; it names the thing that is missing instead.
    expect(b.errors.find((e) => e.where === "a")!.message).toBe(
      "nothing to point at — the article is not included",
    );
  });
});

describe("the attachment switch", () => {
  test("off means no i tags, and the preview says so", () => {
    const b = prepareBundle(
      podcastEpisode,
      bundle({ note: { enabled: true, attach: false, fields: { body: "an aside, nothing to do with the show" } } }),
      HEX,
    );
    const note = b.events.find((e) => e.id === "note")!;
    expect(note.tags.some((t) => t[0] === "i")).toBe(false);
    expect(note.summary.join(" | ")).toContain("not attached to the show");
    // The article is still attached, so the bundle as a whole is valid.
    expect(b.ok).toBe(true);
  });

  test("an attached event missing the episode ids is refused", () => {
    const b = prepareBundle(
      podcastEpisode,
      { context: { ...context, itemGuid: "" }, events: bundle().events },
      HEX,
    );
    expect(b.ok).toBe(false);
    expect(b.errors.some((e) => e.where === "itemGuid")).toBe(true);
  });
});

describe("choosing nothing", () => {
  test("a bundle with no events included says so", () => {
    const b = prepareBundle(
      podcastEpisode,
      bundle({
        article: { enabled: false, attach: true, fields: { title: "", body: "" } },
        note: { enabled: false, attach: true, fields: { body: "" } },
      }),
      HEX,
    );
    expect(b.ok).toBe(false);
    expect(b.empty).toBe(true);
    expect(b.errors[0]?.message).toContain("tick at least one event");
  });
});

describe("per-event validation", () => {
  test("a bad article body is reported against the article, not the bundle", () => {
    const b = prepareBundle(
      podcastEpisode,
      bundle({ article: { enabled: true, attach: true, fields: { title: "t", body: "  " } } }),
      HEX,
    );
    expect(b.ok).toBe(false);
    const err = b.errors.find((e) => e.where === "body")!;
    expect(err.event).toBe("article");
  });

  test("a non-UUID episode id is caught once, at the context level", () => {
    const b = prepareBundle(podcastEpisode, { context: { ...context, itemGuid: "not-a-uuid" }, events: bundle().events }, HEX);
    expect(b.ok).toBe(false);
    expect(b.errors.filter((e) => e.where === "itemGuid").length).toBe(1);
  });
});

describe("discovery tags", () => {
  const withTopics = (topics: string) => ({
    context,
    events: {
      article: { enabled: true, attach: true, fields: { title: "Detroit", body: "Notes.", summary: "A record store crawl.", topics } },
      note: { enabled: true, attach: true, fields: { body: "New episode.", topics } },
    },
  });

  test("topics become one t tag each, on the article and the note", () => {
    const b = prepareBundle(podcastEpisode, withTopics("diy\ncassette\nfield-recording"), HEX);
    for (const id of ["article", "note"]) {
      const tags = b.events.find((e) => e.id === id)!.tags;
      const topics = tags.filter((t) => t[0] === "t").map((t) => t[1]);
      expect(topics).toEqual(["diy", "cassette", "field-recording"]);
    }
    // topics are the only t tags: a house tag would be one install's brand on every note
    const note = b.events.find((e) => e.id === "note")!.tags;
    expect(note.filter((t) => t[0] === "t")).toHaveLength(3);
  });

  test("the article gets a summary tag, and both get published_at", () => {
    const b = prepareBundle(podcastEpisode, withTopics("diy"), HEX, 1796660000);
    const article = b.events.find((e) => e.id === "article")!;
    expect(article.tags.find((t) => t[0] === "summary")?.[1]).toBe("A record store crawl.");
    expect(article.tags.find((t) => t[0] === "published_at")?.[1]).toBe("1796660000");
  });

  // NIP-23: `image` is "a URL pointing to an image to be shown along with the title". That tag is
  // what a client draws as the card, so an article without it has no picture anywhere, however many
  // images sit in its body.
  test("a picture on the article becomes an image tag, and an empty field emits none", () => {
    const withPicture = prepareBundle(
      podcastEpisode,
      bundle({
        article: {
          enabled: true,
          attach: true,
          fields: { title: "Detroit", body: "Notes.", image: "https://blossom.example/abc123.jpg" },
        },
      }),
      HEX,
    );
    const article = withPicture.events.find((e) => e.id === "article")!;
    expect(article.tags.find((t) => t[0] === "image")?.[1]).toBe("https://blossom.example/abc123.jpg");

    const without = prepareBundle(podcastEpisode, withTopics("diy"), HEX);
    const bare = without.events.find((e) => e.id === "article")!;
    expect(bare.tags.some((t) => t[0] === "image")).toBe(false);
  });

  test("more than five topics is a warning, not an error", () => {
    const b = prepareBundle(podcastEpisode, withTopics("a\nb\nc\nd\ne\nf"), HEX);
    expect(b.ok).toBe(true);
    expect(b.warnings.length).toBeGreaterThan(0);
    expect(b.warnings[0]!.message).toContain("more than five");
  });

  test("five topics is fine", () => {
    const b = prepareBundle(podcastEpisode, withTopics("a\nb\nc\nd\ne"), HEX);
    expect(b.warnings).toEqual([]);
  });
});

// Added 2026-12-14: the episode facts are a form rule, not content. Nothing in an unattached
// note's event carries them, so demanding them refused the one thing this app can do for
// someone with no show — post a kind 1.
describe("a note with no podcast behind it", () => {
  const noteOnly = (attach: boolean) => ({
    context: {},
    events: {
      article: { enabled: false, attach: false, fields: {} },
      note: { enabled: true, attach, fields: { body: "just a post, no show" } },
    },
  });

  test("validates with no episode ids at all", () => {
    const b = prepareBundle(podcastEpisode, noteOnly(false), HEX);
    expect(b.errors).toEqual([]);
    expect(b.ok).toBe(true);
  });

  test("publishes only what was typed: the body and nothing that points at a show", () => {
    const b = prepareBundle(podcastEpisode, noteOnly(false), HEX);
    const note = b.events.find((e) => e.id === "note")!;
    expect(note.kind).toBe(1);
    expect(note.content).toBe("just a post, no show");
    expect(note.tags.some((t) => t[0] === "i" || t[0] === "r")).toBe(false);
  });

  test("but attaching to a show still demands the ids", () => {
    const b = prepareBundle(podcastEpisode, noteOnly(true), HEX);
    expect(b.ok).toBe(false);
    expect(b.errors.some((e) => e.where === "podcastGuid")).toBe(true);
    expect(b.errors.some((e) => e.where === "itemGuid")).toBe(true);
    expect(b.errors.some((e) => e.where === "audioUrl")).toBe(true);
  });

  test("a GUID that is typed still has to be a GUID", () => {
    const b = prepareBundle(podcastEpisode, { context: { podcastGuid: "not-a-uuid" }, events: noteOnly(false).events }, HEX);
    expect(b.ok).toBe(false);
    expect(b.errors.some((e) => e.where === "podcastGuid")).toBe(true);
  });
});

describe("NIP-73: an `i` tag never travels without its `k`", () => {
  /**
   * NIP-73 defines an external content id as a pair: `i` names the id, `k` names what kind of
   * id it is, so a client can filter on the type without parsing the string. A client filtering
   * on `k = podcast:item:guid` cannot see an event whose `k` is missing, and a `k` naming the
   * wrong type is worse than none. Both are emitted from one rule, so the contract worth testing
   * is that no event leaves them out of step — in either direction, attached or not.
   */
  const typeOf = (i: string) => i.slice(0, i.lastIndexOf(":"));
  const tagsOf = (tags: string[][], name: string) =>
    tags.filter((t) => t[0] === name).map((t) => t[1]!);

  test("attached events pair each id with its type, in order", () => {
    const b = prepareBundle(podcastEpisode, bundle(), HEX);
    expect(b.errors).toEqual([]);
    for (const event of b.events) {
      const ids = tagsOf(event.tags, "i");
      expect(ids.length).toBe(2);
      expect(tagsOf(event.tags, "k")).toEqual(ids.map(typeOf));
      expect(tagsOf(event.tags, "k")).toEqual(["podcast:guid", "podcast:item:guid"]);
    }
  });

  test("the document event and the note agree, so a type query finds both", () => {
    const kinds = prepareBundle(podcastEpisode, bundle(), HEX).events.map((e) => [e.kind, tagsOf(e.tags, "k")]);
    expect(kinds).toEqual([
      [30023, ["podcast:guid", "podcast:item:guid"]],
      [1, ["podcast:guid", "podcast:item:guid"]],
    ]);
  });

  test("a note that stands on its own carries neither tag, not one of them", () => {
    const b = prepareBundle(
      podcastEpisode,
      {
        context: {},
        events: {
          article: { enabled: false, attach: true, fields: {} },
          note: { enabled: true, attach: false, fields: { body: "just a post" } },
        },
      },
      HEX,
    );
    expect(b.errors).toEqual([]);
    const note = b.events.find((e) => e.id === "note")!;
    expect(tagsOf(note.tags, "i")).toEqual([]);
    expect(tagsOf(note.tags, "k")).toEqual([]);
  });

  test("the merch lane pairs them too, and a plain listing pairs nothing", () => {
    const attached = prepareBundle(
      merchListing,
      {
        context,
        events: {
          listing: {
            enabled: true,
            attach: true,
            fields: {
              title: "Chair",
              slug: "chair",
              body: "A folding chair.",
              images: "https://example.com/a.jpg",
              price: "25",
              currency: "USD",
            },
          },
        },
      },
      HEX,
    );
    expect(attached.errors).toEqual([]);
    const listingTags = attached.events[0]!.tags;
    expect(tagsOf(listingTags, "k")).toEqual(tagsOf(listingTags, "i").map(typeOf));

    const plain = prepareBundle(
      merchListing,
      {
        context: {},
        events: {
          listing: {
            enabled: true,
            attach: false,
            fields: {
              title: "Chair",
              slug: "chair",
              body: "A folding chair.",
              images: "https://example.com/a.jpg",
              price: "25",
              currency: "USD",
            },
          },
        },
      },
      HEX,
    );
    expect(plain.errors).toEqual([]);
    expect(tagsOf(plain.events[0]!.tags, "k")).toEqual([]);
  });
});

// Added 2026-12-15. A note's context has to survive clients that read only the text: Primal and
// Amethyst draw no episode from an `i` tag, so the note carries the episode page in its body and
// the `i` tag carries NIP-73's URL hint. The link is text, visible to everyone, which is why it is
// a switch and not a decision taken on the author's behalf.
const withLink = { ...context, episodeLink: "https://serve.podhome.fm/episodepage/show/ep20" };

describe("the episode link in the note", () => {
  const built = (b: BundleDraft) => prepareBundle(podcastEpisode, b, HEX);
  const noteOf = (b: BundleDraft) => built(b).events.find((e) => e.id === "note")!;
  const itemTag = (tags: string[][]) => tags.find((t) => t[0] === "i" && t[1]!.startsWith("podcast:item:guid:"))!;

  test("the note ends with the episode page, so a timeline client has something to preview", () => {
    const note = noteOf({ ...bundle(), context: withLink });
    expect(note.content).toBe(`New episode is up.\n\n${withLink.episodeLink}`);
    // The summary names the URL that actually went in, not the field it came from.
    expect(note.summary.join(" | ")).toContain(withLink.episodeLink);
  });

  test("the article gets no body link — it is not in anybody's timeline", () => {
    const article = built({ ...bundle(), context: withLink }).events.find((e) => e.id === "article")!;
    expect(article.content).toBe("Bonus notes.");
  });

  test("the episode `i` tag carries the URL hint, and the `k` pair is untouched", () => {
    const note = noteOf({ ...bundle(), context: withLink });
    expect(itemTag(note.tags)[2]).toBe(withLink.episodeLink);
    expect(note.tags.filter((t) => t[0] === "k").map((t) => t[1])).toEqual(["podcast:guid", "podcast:item:guid"]);
  });

  test("no episode page: no hint, and the note falls back to the audio URL — named, not hidden", () => {
    const note = noteOf(bundle());
    expect(itemTag(note.tags)[2]).toBeUndefined();
    expect(note.content).toBe(`New episode is up.\n\n${context.audioUrl}`);
    expect(note.summary.join(" | ")).toContain(context.audioUrl);
  });

  test("switched off: no link in the text, and the ids and hint still go out", () => {
    const note = noteOf({
      ...bundle(),
      context: withLink,
      events: {
        note: {
          enabled: true,
          attach: true,
          toggles: { "link-in-note": false },
          fields: { body: "A comment, not an announcement." },
        },
      },
    });
    expect(note.content).toBe("A comment, not an announcement.");
    expect(itemTag(note.tags)[2]).toBe(withLink.episodeLink);
  });

  test("a link the author already typed is not appended twice", () => {
    const note = noteOf({
      ...bundle(),
      context: withLink,
      events: { note: { enabled: true, attach: true, fields: { body: `New episode: ${withLink.episodeLink}` } } },
    });
    expect(note.content).toBe(`New episode: ${withLink.episodeLink}`);
  });

  test("the audio summary stops claiming a link a reader can see", () => {
    const line = noteOf(bundle()).summary.find((l) => l.includes(context.audioUrl) && l.includes("r` tag"));
    expect(line).toBeDefined();
    expect(noteOf(bundle()).summary.join(" | ")).not.toContain("links the audio at");
  });
});

// Added 2026-12-15, from the evidence log's Check 4: a picture draws in the app's comment view even
// when the note also carries the episode ids. So the note can be findable and look like something at
// once, and the picture is a body line — not a tag — for the same reason the link is.
const ART = "https://assets.example/ep20-cover.jpg";

describe("the picture in the note", () => {
  const noteOf = (b: BundleDraft) => prepareBundle(podcastEpisode, b, HEX).events.find((e) => e.id === "note")!;

  test("the picture goes in the body, before the episode page", () => {
    const note = noteOf({
      ...bundle(),
      context: withLink,
      events: { note: { enabled: true, attach: true, fields: { body: "New episode is up.", image: ART } } },
    });
    expect(note.content).toBe(`New episode is up.\n\n${ART}\n\n${withLink.episodeLink}`);
    // What it promises is a picture a reader sees, in one plain sentence.
    expect(note.summary.join(" | ")).toContain(`shows ${ART} as a picture in the note`);
  });

  test("no picture, no line — and nothing that claims one", () => {
    const note = noteOf(bundle());
    expect(note.content).toBe(`New episode is up.\n\n${context.audioUrl}`);
    expect(note.summary.join(" | ")).not.toContain("picture");
  });

  test("a picture already typed into the note is not appended twice", () => {
    const note = noteOf({
      ...bundle(),
      context: withLink,
      events: { note: { enabled: true, attach: true, fields: { body: `Sleeve:\n\n${ART}`, image: ART } } },
    });
    expect(note.content).toBe(`Sleeve:\n\n${ART}\n\n${withLink.episodeLink}`);
  });

  test("the picture is not tied to the show — a standalone note can carry one", () => {
    const note = noteOf({
      ...bundle(),
      events: { note: { enabled: true, attach: false, fields: { body: "Off-show note.", image: ART } } },
    });
    expect(note.content).toBe(`Off-show note.\n\n${ART}`);
    expect(note.tags.filter((t) => t[0] === "i")).toEqual([]);
  });
});

// Added 2026-12-15. An article that is not an episode's bonus material still needs a `d` — an
// addressable event without one cannot be published at all — and it cannot borrow the episode's key
// without claiming to belong to that episode. So the key comes from the title, and it has to be the
// same key on a rewrite or every edit makes another article.
describe("an article on its own, with no episode", () => {
  const build = (fields: Record<string, string>) =>
    prepareBundle(
      podcastEpisode,
      {
        context: {},
        events: {
          article: { enabled: true, attach: false, fields },
          note: { enabled: false, attach: false, fields: {} },
        },
      },
      HEX,
    );

  test("publishes with a `d` taken from the title, and no show ids", () => {
    const b = build({ title: "What renders where", body: "Body." });
    expect(b.errors).toEqual([]);
    const article = b.events.find((e) => e.id === "article")!;
    expect(article.tags.find((t) => t[0] === "d")).toEqual(["d", "what-renders-where"]);
    expect(article.tags.filter((t) => t[0] === "i")).toEqual([]);
    // Exactly one revision key, never two.
    expect(article.tags.filter((t) => t[0] === "d").length).toBe(1);
    expect(article.summary.join(" | ")).toContain("what-renders-where");
  });

  test("the same title is the same article; a different one is a different article", () => {
    const d = (title: string) => build({ title, body: "Body." }).events.find((e) => e.id === "article")!.tags.find((t) => t[0] === "d")![1];
    expect(d("What renders where")).toBe(d("what renders where?"));
    expect(d("What renders where")).not.toBe(d("Something else entirely"));
  });

  test("a key typed by hand wins over the title", () => {
    const article = build({ title: "What renders where", body: "Body.", revisionKey: "rendering-log" }).events.find(
      (e) => e.id === "article",
    )!;
    expect(article.tags.find((t) => t[0] === "d")).toEqual(["d", "rendering-log"]);
  });

  test("attached to an episode, the article still keys on the episode — the two keys never both appear", () => {
    const b = prepareBundle(podcastEpisode, { ...bundle(), events: { article: { enabled: true, attach: true, fields: { title: "Detroit Starter Pack", body: "Bonus notes." } } } }, HEX);
    const article = b.events.find((e) => e.id === "article")!;
    expect(article.tags.filter((t) => t[0] === "d")).toEqual([["d", `episode:${context.itemGuid}`]]);
  });
});

// Added 2026-12-19: a topic list typed with commas is the same list as one typed line by line, on
// both events; a comma inside a shop image URL is not a separator.
describe("topics separated by commas or new lines", () => {
  const withTopics = (topics: string) => ({
    context,
    events: {
      article: { enabled: true, attach: true, fields: { title: "Detroit", body: "Notes.", topics } },
      note: { enabled: true, attach: true, fields: { body: "New episode.", topics } },
    },
  });
  const topicTags = (topics: string) =>
    prepareBundle(podcastEpisode, withTopics(topics), HEX).events.map((e) =>
      e.tags.filter((t) => t[0] === "t").map((t) => t[1]),
    );

  test("a comma list and the same text on three lines produce the same three t tags", () => {
    const expected = [
      ["nostr", "podcasting", "rollingpapers"],
      ["nostr", "podcasting", "rollingpapers"],
    ];
    expect(topicTags("nostr, podcasting, rollingpapers")).toEqual(expected);
    expect(topicTags("nostr\npodcasting\nrollingpapers")).toEqual(expected);
    expect(topicTags("nostr, podcasting\nrollingpapers")).toEqual(expected);
  });

  test("the over-five warning counts a comma list the same way it counts lines", () => {
    const b = prepareBundle(podcastEpisode, withTopics("a, b, c, d, e, f"), HEX);
    expect(b.ok).toBe(true);
    expect(b.warnings.some((w) => w.message.includes("6 topics"))).toBe(true);
  });

  test("the field says how to separate them, once, in the form's own words", () => {
    for (const event of podcastEpisode.events) {
      const field = event.fields.find((f) => f.key === "topics")!;
      expect(field.label).toBe("Topics (optional — separate with commas or new lines)");
    }
  });

  test("a URL containing a comma stays one image on a listing", () => {
    const url = "https://example.com/img,2.jpg";
    const b = prepareBundle(
      merchListing,
      {
        context: {},
        events: {
          listing: {
            enabled: true,
            attach: false,
            fields: { title: "Chair", slug: "chair", body: "A chair.", images: url, price: "25", currency: "USD" },
          },
        },
      },
      HEX,
    );
    expect(b.errors).toEqual([]);
    expect(b.events[0]!.tags.filter((t) => t[0] === "image").map((t) => t[1])).toEqual([url]);
  });
});

// Added 2026-12-19: a note that links its article shows the article's picture; a picture field on
// the note draws it a second time. And an naddr typed into the note must not point at a revision
// key the article will not publish under.
describe("the two warnings the form can give before the signer is asked", () => {
  const naddr = (key: string, overrides: Partial<{ author: string; kind: number }> = {}) =>
    encodeNaddr({ d: key, author: overrides.author ?? HEX, kind: overrides.kind ?? 30023 });

  const standalone = (fields: Record<string, string>, noteBody: string) => ({
    context: {},
    events: {
      article: { enabled: true, attach: false, fields: { title: "Detroit Starter Pack", body: "Notes.", ...fields } },
      note: {
        enabled: true,
        attach: false,
        reference: true,
        fields: { body: noteBody },
      },
    },
  });

  test("an naddr for this key and kind is refused to be left keyless, and stays a warning", () => {
    const b = prepareBundle(podcastEpisode, standalone({}, `The long read: nostr:${naddr("my-key")}`), HEX);
    expect(b.ok).toBe(true);
    const warning = b.warnings.find((w) => w.event === "article" && w.where === "revisionKey");
    expect(warning).toBeDefined();
    expect(warning!.message).toContain("Revision key");
    expect(warning!.message).toContain("my-key");
    expect(warning!.message).toContain("detroit-starter-pack");
    expect(warning!.message).toContain("fill the Revision key so the two agree");
  });

  test("a revision key typed by hand keeps the naddr in step and raises nothing", () => {
    const b = prepareBundle(
      podcastEpisode,
      standalone({ revisionKey: "my-key" }, `The long read: nostr:${naddr("my-key")}`),
      HEX,
    );
    expect(b.warnings.some((w) => w.event === "article" && w.where === "revisionKey")).toBe(false);
  });

  test("an naddr for another author or another kind is not this article's link", () => {
    const otherAuthor = "a".repeat(64);
    for (const link of [naddr("my-key", { author: otherAuthor }), naddr("my-key", { kind: 1 }), "no address here"]) {
      const b = prepareBundle(podcastEpisode, standalone({}, `Read ${link}`), HEX);
      expect(b.warnings.some((w) => w.where === "revisionKey")).toBe(false);
    }
  });

  test("a note picture on a note that links the pictured article warns about the double draw", () => {
    const b = prepareBundle(
      podcastEpisode,
      bundle({
        article: {
          enabled: true,
          attach: true,
          fields: { title: "Detroit", body: "Notes.", image: "https://assets.example/cover.jpg" },
        },
        note: {
          enabled: true,
          attach: true,
          reference: true,
          fields: { body: "New episode.", image: "https://assets.example/cover.jpg" },
        },
      }),
      HEX,
    );
    const warning = b.warnings.find((w) => w.event === "note" && w.where === "image");
    expect(warning).toBeDefined();
    expect(warning!.message).toContain("twice");
  });

  test("no picture in the note, no link, or no article picture means no warning", () => {
    const warns = (reference: boolean, images: { article: string; note: string }) =>
      prepareBundle(
        podcastEpisode,
        bundle({
          article: {
            enabled: true,
            attach: true,
            fields: { title: "Detroit", body: "Notes.", ...(images.article ? { image: images.article } : {}) },
          },
          note: {
            enabled: true,
            attach: true,
            reference,
            fields: { body: "New episode.", ...(images.note ? { image: images.note } : {}) },
          },
        }),
        HEX,
      ).warnings.some((w) => w.event === "note" && w.where === "image");

    expect(warns(true, { article: "https://assets.example/a.jpg", note: "" })).toBe(false);
    expect(warns(false, { article: "https://assets.example/a.jpg", note: "https://assets.example/a.jpg" })).toBe(false);
    expect(warns(true, { article: "", note: "https://assets.example/a.jpg" })).toBe(false);
    expect(warns(true, { article: "https://assets.example/a.jpg", note: "https://assets.example/a.jpg" })).toBe(true);
  });

  test("the note's Picture hint says that a linked article already shows its own picture", () => {
    const note = podcastEpisode.events.find((e) => e.id === "note")!;
    const field = note.fields.find((f) => f.key === "image")!;
    expect(field.hint).toContain("Picking an episode fills in its artwork");
    expect(field.hint).toMatch(/links an article already shows that article's picture/);
    expect(field.hint).toMatch(/draws it twice/);
  });
});

describe("5a stays quiet when the link already agrees", () => {
  const link = (d: string) => encodeNaddr({ d, author: HEX, kind: 30023 });

  test("a detached article whose blank key was taken from the title matches an naddr with that d", () => {
    const b = prepareBundle(
      podcastEpisode,
      {
        context: {},
        events: {
          article: { enabled: true, attach: false, fields: { title: "Detroit Starter Pack", body: "Notes." } },
          note: {
            enabled: true,
            attach: true,
            reference: true,
            fields: { body: `Read nostr:${link("detroit-starter-pack")}` },
          },
        },
      },
      HEX,
    );
    expect(b.warnings.some((w) => w.where === "revisionKey")).toBe(false);
  });

  test("an attached article warns when the naddr names the title-derived key instead of the episode key", () => {
    const b = prepareBundle(
      podcastEpisode,
      {
        context,
        events: {
          article: { enabled: true, attach: true, fields: { title: "Detroit Starter Pack", body: "Notes." } },
          note: {
            enabled: true,
            attach: true,
            reference: true,
            fields: { body: `Read nostr:${link("detroit-starter-pack")}` },
          },
        },
      },
      HEX,
    );
    expect(b.warnings.some((w) => w.where === "revisionKey")).toBe(true);
    const warning = b.warnings.find((w) => w.where === "revisionKey")!;
    expect(warning.message).toContain("untick attached to the show");
    expect(warning.message).toContain("update the note's link");
    expect(warning.message).not.toContain("fill the Revision key");
  });

  test("an attached article whose naddr names the episode key raises nothing", () => {
    const b = prepareBundle(
      podcastEpisode,
      {
        context,
        events: {
          article: { enabled: true, attach: true, fields: { title: "Detroit Starter Pack", body: "Notes." } },
          note: {
            enabled: true,
            attach: true,
            reference: true,
            fields: { body: `Read nostr:${link(`episode:${context.itemGuid}`)}` },
          },
        },
      },
      HEX,
    );
    expect(b.warnings.some((w) => w.where === "revisionKey")).toBe(false);
  });
});
