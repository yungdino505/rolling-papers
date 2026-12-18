// The feed, remembered for as long as remembering it is still true.
//
// A podcast feed changes when an episode drops, not per keystroke, so the page's several asks for it
// in one boot are answered once. What that cache must not do is turn one bad minute into ten: an
// unreachable host, a dropped connection or a laptop that has just come out of sleep used to be
// stored as "there is no feed" with the same ten-minute lifetime as a real answer, so the form sat
// there with no GUID and no episodes and no way to ask again short of a restart. Failure is worth
// remembering only long enough to stop a loop of identical requests.

import type { Feed } from "./feed";

/** A good answer is worth ten minutes; a failure, fifteen seconds. */
export const FEED_TTL_OK = 10 * 60 * 1000;
export const FEED_TTL_FAIL = 15 * 1000;

interface Entry {
  at: number;
  url: string;
  feed: Feed | null;
}

export interface FeedCache {
  /** The feed for `url`, or null when it could not be read. `refresh` ignores what is remembered. */
  get(url: string, opts?: { refresh?: boolean }): Promise<Feed | null>;
  /** A feed we already have in hand — a route that just proved one should not fetch it again. */
  set(url: string, feed: Feed): void;
  reset(): void;
}

/**
 * Keyed by URL as well as time: pointing the app at a second show must not be answered with the
 * first show's episodes, which is the same bug in a quieter form.
 */
export function createFeedCache(
  fetchFeed: (url: string) => Promise<Feed>,
  now: () => number = Date.now,
): FeedCache {
  let entry: Entry | null = null;

  return {
    async get(url, opts = {}) {
      if (entry && entry.url === url && !opts.refresh) {
        const ttl = entry.feed ? FEED_TTL_OK : FEED_TTL_FAIL;
        if (now() - entry.at < ttl) return entry.feed;
      }
      try {
        const feed = await fetchFeed(url);
        entry = { at: now(), url, feed };
        return feed;
      } catch {
        entry = { at: now(), url, feed: null };
        return null;
      }
    },
    set(url, feed) {
      entry = { at: now(), url, feed };
    },
    reset() {
      entry = null;
    },
  };
}
