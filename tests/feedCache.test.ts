// The cache that answers the page's boot, and the one thing it must not do: turn a bad minute into
// ten silent ones. These tests use a fetch that is counted, so "asked again" is a number rather
// than a hope.

import { describe, expect, test } from "bun:test";
import { createFeedCache, FEED_TTL_FAIL, FEED_TTL_OK } from "../src/feedCache";
import type { Feed } from "../src/feed";

const FEED: Feed = {
  title: "Example Show",
  podcastGuid: "29d75661-fc75-4897-bf1a-1f85008266fb",
  episodes: [
    {
      title: "Ep 20",
      guid: "6dc7073f-16b3-4341-b10e-c90381413ab1",
      audioUrl: "https://example.test/ep20.mp3",
      link: "https://example.test/ep20",
      image: "https://example.test/ep20.jpg",
    },
  ],
};

const URL_A = "https://example.test/rss";
const URL_B = "https://second.test/rss";

function clock(start = 0) {
  let t = start;
  return { now: () => t, advance: (ms: number) => (t += ms) };
}

describe("the feed cache", () => {
  test("a good answer is served from memory for ten minutes, then fetched again", async () => {
    const c = clock();
    let calls = 0;
    const cache = createFeedCache(async () => (calls++, FEED), c.now);

    expect(await cache.get(URL_A)).toBe(FEED);
    expect(await cache.get(URL_A)).toBe(FEED);
    expect(calls).toBe(1);

    c.advance(FEED_TTL_OK - 1);
    expect(await cache.get(URL_A)).toBe(FEED);
    expect(calls).toBe(1);

    c.advance(2);
    await cache.get(URL_A);
    expect(calls).toBe(2);
  });

  // The defect this file exists for: a failed fetch used to be remembered for the same ten minutes
  // as a good one, so a laptop that woke up before the network did showed an empty form until the
  // person restarted the app.
  test("a failure is remembered for seconds, not ten minutes", async () => {
    const c = clock();
    let calls = 0;
    const cache = createFeedCache(async () => {
      calls++;
      if (calls === 1) throw new Error("host unreachable");
      return FEED;
    }, c.now);

    expect(await cache.get(URL_A)).toBe(null);
    expect(FEED_TTL_FAIL).toBeLessThan(FEED_TTL_OK / 10);

    c.advance(FEED_TTL_FAIL - 1);
    expect(await cache.get(URL_A)).toBe(null);
    expect(calls).toBe(1);

    c.advance(2);
    expect(await cache.get(URL_A)).toBe(FEED);
    expect(calls).toBe(2);
  });

  test("refresh asks again even when the last answer was good", async () => {
    const c = clock();
    let calls = 0;
    const cache = createFeedCache(async () => (calls++, FEED), c.now);

    await cache.get(URL_A);
    await cache.get(URL_A, { refresh: true });
    expect(calls).toBe(2);
  });

  test("pointing at a second show does not answer with the first show's episodes", async () => {
    const c = clock();
    const cache = createFeedCache(
      async (url) => (url === URL_A ? FEED : { ...FEED, title: "Second Show", podcastGuid: "other" }),
      c.now,
    );

    expect((await cache.get(URL_A))!.title).toBe("Example Show");
    expect((await cache.get(URL_B))!.title).toBe("Second Show");
  });

  test("a feed just proved by a route is not fetched twice", async () => {
    const c = clock();
    let calls = 0;
    const cache = createFeedCache(async () => (calls++, FEED), c.now);

    cache.set(URL_A, FEED);
    expect(await cache.get(URL_A)).toBe(FEED);
    expect(calls).toBe(0);
  });
});
